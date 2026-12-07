import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createCleanupQueue } from '../../../features/auth/host/cleanup';
import { createSignOut } from '../../../features/auth/host/signOut';
import { createStartup } from '../../../features/auth/host/startup';
import { createHostCore } from '../../../features/auth/host/state';
import type { AuthClientInstance, ClientRecord, HostCore, Outcome } from '../../../features/auth/host/state';
import { isValidSession, newDeadClient, newRecord, retireLive, validSessionShape } from '../../../features/auth/host/views';
import { assertNoOpenHolds, INVALID_SESSIONS, sessionJson, settle } from './harness';
import { createTestHost } from './testHost';

const signOutInput = { id: 'run-1', kind: 'signout', phase: 'requested', context: { source: 'settings' } };
const releases: (() => void)[] = [];
const disposals: (() => void)[] = [];

function fixture(...args: Parameters<typeof createTestHost>) {
  const testHost = createTestHost(...args);
  disposals.push(testHost.host.dispose);
  return testHost;
}

function coreFixture(testHost = fixture()) {
  const { deps, probe, storageKey, clock } = testHost;
  const core = createHostCore(deps);
  const queue = createCleanupQueue({ core, raw: probe.adapter, storageKey, clock: clock.clock });
  core.onDispose(() => retireLive(core));
  core.onDispose(queue.onDispose);
  disposals.push(core.dispose);
  return { ...testHost, core, queue };
}

function giveOwner(f: ReturnType<typeof coreFixture>) {
  const record = newRecord(f.core, f.probe.adapter, f.deps.newAuthClient);
  f.core.current = record;
  f.core.state = 'signedIn';
  const handle = f.core.makeOwner(record);
  return { record, handle };
}

function post(core: HostCore, id: string, kind: Outcome['kind'], data?: Outcome['data']) {
  core.post({ id, kind, seq: ++core.nextSeq, notice: null, canRetry: false, data });
}

function attach(core: HostCore, outcomeId: string, kind: 'ended' | 'retry' | 'signout' = 'ended') {
  const seq = ++core.nextSeq;
  core.stageAttach({ seq, tag: { kind }, outcomeId });
  core.commitAttach(seq);
  return seq;
}

function errorFrom(call: () => void): unknown {
  try {
    call();
    return undefined;
  } catch (error) {
    return error;
  }
}

async function readAcrossFailedWrite(fenceFailedReads: boolean) {
  const f = coreFixture();
  if (fenceFailedReads) f.core.fenceFailedReads = true;
  const { record } = giveOwner(f);
  const bytes = sessionJson();
  const userKey = `${f.storageKey}-user`;
  await f.raw.setItem(f.storageKey, bytes);
  await f.raw.setItem(userKey, 'user bytes');
  await expect(record.view.getItem(f.storageKey)).resolves.toBe(bytes);

  const held = f.native.hold(op => op.op === 'set' && op.key === f.storageKey);
  releases.push(held.release);
  const write = record.view.setItem(f.storageKey, sessionJson({ access_token: 'replacement' }));
  await held.arrived;
  const read = record.view.getItem(f.storageKey);
  held.fail();
  await write;
  const value = await read;

  expect(record.persistFailed).toBe(true);
  expect(record.lastMain).toBe('valid');
  expect(record.failures).toEqual({ read: 0, shape: 0, write: 1, remove: 0, suppressedRemove: 0 });
  await expect(record.view.getItem(userKey)).resolves.toBe('user bytes');
  await expect(f.raw.getItem(f.storageKey)).resolves.toBe(bytes);
  return { bytes, value };
}

describe('host1Seams', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
  });

  afterEach(async () => {
    try {
      for (const release of releases.splice(0).reverse()) release();
      assertNoOpenHolds();
    } finally {
      for (const dispose of disposals.splice(0).reverse()) dispose();
      await settle();
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  it('F3_host1Options', async () => {
    let adopted: ClientRecord | undefined;
    const f = fixture({ lifecycle: { adopted: record => { adopted = record; } } });
    await f.toSignedIn();

    expect(f.factory.options).toHaveLength(1);
    const [options] = f.factory.options;
    expect(Object.keys(options).sort()).toEqual([
      'autoRefreshToken', 'detectSessionInUrl', 'persistSession', 'skipAutoInitialize', 'storage', 'storageKey',
    ]);
    expect(options).toEqual({
      storage: adopted!.view,
      storageKey: f.storageKey,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      skipAutoInitialize: true,
    });
    expect(options.storage).toBe(adopted!.view);
    expect(Object.keys(options.storage).sort()).toEqual(['getItem', 'removeItem', 'setItem']);
    const key = `${f.storageKey}-user`;
    await options.storage.setItem(key, 'user bytes');
    await expect(f.raw.getItem(key)).resolves.toBe('user bytes');
    await expect(options.storage.getItem(key)).resolves.toBe('user bytes');
    await options.storage.removeItem(key);
    await expect(f.raw.getItem(key)).resolves.toBeNull();
    expect(f.factory.requests).toEqual([]);
  });

  it('F4_reservedPrefix_post', () => {
    const { core } = coreFixture();
    for (const prefix of ['startup:', 'ended:', 'abandon:']) {
      expect(() => core.postOutcome({ ...signOutInput, id: `${prefix}1` })).toThrow(TypeError);
      expect(core.snapshot().outcome).toBeNull();
    }
    core.postOutcome(signOutInput);
    expect(core.snapshot().outcome).toMatchObject({ id: signOutInput.id, kind: 'signout' });
  });

  it('F4_reservedPrefix_begin', () => {
    const f = coreFixture();
    const { core, queue } = f;
    const { handle } = giveOwner(f);
    const signOut = createSignOut({ core, queue });
    for (const prefix of ['startup:', 'ended:', 'abandon:']) {
      expect(signOut.beginSignOut({ ...signOutInput, id: `${prefix}1` }) === null).toBe(true);
      expect(core.ownerHandle()).toBe(handle);
    }
    expect(signOut.beginSignOut(signOutInput)).not.toBeNull();
    expect(core.snapshot().state).toBe('signingOut');
  });

  it('F4_existingKind', () => {
    const f = coreFixture();
    const { core, queue } = f;
    const { handle } = giveOwner(f);
    const signOut = createSignOut({ core, queue });
    core.commit(() => post(core, 'x', 'startup'));
    const collision = { ...signOutInput, id: 'x' };
    const before = core.snapshot();
    expect(() => core.postOutcome(collision)).toThrow(TypeError);
    expect(core.snapshot()).toBe(before);

    let refusal: unknown;
    const unsubscribe = core.subscribe(() => {
      unsubscribe();
      refusal = errorFrom(() => core.postOutcome(collision));
      core.postOutcome(signOutInput);
    });
    core.commit(() => {});
    expect(refusal).toBeInstanceOf(TypeError);
    expect(core.snapshot().outcome).toMatchObject({ id: signOutInput.id, kind: 'signout' });
    expect(signOut.beginSignOut(collision)).toBeNull();
    expect(core.ownerHandle()).toBe(handle);
    expect(signOut.beginSignOut(signOutInput)).not.toBeNull();
    expect(core.snapshot().state).toBe('signingOut');
  });

  it('F4_recordings', async () => {
    const { core, queue, marker, storageKey, probe, clock, factory } = coreFixture();
    const classify = jest.spyOn(marker, 'classify').mockRejectedValueOnce(new Error('classification rejected'));
    const startup = createStartup({
      core, queue, marker, storageKey, raw: probe.adapter, clock: clock.clock,
      newRecord: () => newRecord(core, probe.adapter, factory.newAuthClient),
      newDeadClient: () => newDeadClient(factory.newAuthClient, storageKey),
    });
    startup.start();
    await settle();
    expect(core.snapshot().state).toBe('startFailed');
    expect(core.lifecycleErrors).toBe(1);

    const restarted = startup.restart();
    expect(restarted).toBeInstanceOf(Promise);
    await restarted;
    expect(core.snapshot().state).toBe('signedOut');
    expect(core.canAdmit()).toBe(true);
    expect(classify).toHaveBeenCalledTimes(2);
    expect(core.lifecycleErrors).toBe(1);
  });

  it('F4_revocation', async () => {
    for (const path of ['fulfilled', 'rejected', 'threw', 'stale'] as const) {
      const calls: jest.SpiedFunction<AuthClientInstance['dispose']>[] = [];
      let submit: jest.SpiedFunction<AuthClientInstance['admin']['signOut']> | undefined;
      let release = () => {};
      const f = fixture({
        markerBytes: 'signed-out-v1',
        wrapAuthClient(client) {
          calls.push(jest.spyOn(client, 'dispose'));
          submit = jest.spyOn(client.admin, 'signOut');
          if (path === 'stale') f.host.dispose();
          if (path === 'threw') submit.mockImplementationOnce(() => { throw new Error('revocation threw'); });
          if (path === 'rejected') {
            const result = new Promise<Awaited<ReturnType<typeof client.admin.signOut>>>((_, reject) => {
              release = () => reject(new Error('revocation rejected'));
            });
            releases.push(release);
            submit.mockImplementationOnce(() => result);
          }
          return client;
        },
      });
      await f.raw.setItem(f.storageKey, sessionJson());
      if (path === 'fulfilled') {
        const logout = f.factory.hold((url, method) => method === 'POST' && url.endsWith('/logout?scope=local'));
        release = () => logout.release(new Response(null, { status: 204 }));
        releases.push(release);
      }

      f.host.start();
      await settle();
      expect(calls).toHaveLength(1);
      if (path === 'stale') {
        expect(submit).not.toHaveBeenCalled();
      } else {
        expect(f.host.snapshot().state).toBe('signedOut');
        f.assertClean();
        expect(submit).toHaveBeenCalledWith('at-1', 'local');
      }
      if (path === 'fulfilled' || path === 'rejected') {
        expect(calls[0]).not.toHaveBeenCalled();
        release();
        await settle();
      }
      f.host.dispose();
      await settle();
      expect(calls[0]).toHaveBeenCalledTimes(1);
    }
  });

  it('F5_claimEligibility', () => {
    const { core } = coreFixture();
    post(core, 'run', 'signout');
    const signOutSeq = attach(core, 'run', 'signout');
    core.publish(signOutSeq, 'deadline', 'incomplete');
    expect(core.claimRetry('run', signOutSeq)).toBe(false);

    post(core, 'alias', 'startup');
    post(core, 'ended:1', 'startup', { predecessor: 'alias' });
    post(core, 'ended:1', 'ended');
    const endedSeq = attach(core, 'ended:1');
    expect(core.claimRetry('ended:1', endedSeq)).toBe(false);
    core.publish(endedSeq, 'deadline', 'incomplete');
    expect(core.head('alias')).toBe('ended:1');
    expect(core.claimRetry('alias', endedSeq)).toBe(false);
    expect(core.claimRetry('ended:1', signOutSeq)).toBe(false);
    expect(core.claimRetry('ended:1', endedSeq)).toBe(true);
    expect(core.claimRetry('ended:1', endedSeq)).toBe(false);
  });

  it('F5_claimBinding', () => {
    const { core } = coreFixture();
    post(core, 'ended:1', 'ended');
    const endedSeq = attach(core, 'ended:1');
    core.publish(endedSeq, 'deadline', 'incomplete');
    post(core, 'ended:other', 'ended');
    const unrelatedSeq = attach(core, 'ended:other');
    expect(core.claimRetry('ended:1', endedSeq)).toBe(true);

    let duringDelivery: unknown;
    const unsubscribe = core.subscribe(() => {
      unsubscribe();
      const pending = core.snapshot().outcome;
      const retrySeq = pending?.request?.seq;
      if (retrySeq === undefined) return;
      core.publish(unrelatedSeq, 'deadline', 'incomplete');
      const unrelatedClaim = core.claimRetry('ended:other', unrelatedSeq);
      core.publish(retrySeq, 'deadline', 'incomplete');
      duringDelivery = {
        pending,
        sameSnapshot: pending === core.snapshot().outcome,
        unrelatedClaim,
        retryClaim: core.claimRetry('ended:1', retrySeq),
        duplicate: core.claimRetry('ended:1', retrySeq),
      };
    });
    const retrySeq = attach(core, 'ended:1', 'retry');
    expect(duringDelivery).toMatchObject({
      pending: { id: 'ended:1', request: { seq: retrySeq }, result: 'pending' },
      sameSnapshot: true,
      unrelatedClaim: false,
      retryClaim: true,
      duplicate: false,
    });
  });

  it('F5_enqueueRefusal', async () => {
    const { core, queue, clock, probe } = coreFixture();
    post(core, 'ended:1', 'ended');
    const seq = attach(core, 'ended:1');
    core.publish(seq, 'deadline', 'incomplete');
    expect(core.claimRetry('ended:1', seq)).toBe(true);
    clock.throwOnNextSetTimeout();
    expect(() => queue.enqueue({ kind: 'retry' }, 'ended:1')).toThrow('clock: setTimeout');
    expect(core.snapshot().outcome).toMatchObject({ request: { seq }, result: 'incomplete' });
    expect(probe.log).toEqual([]);
    core.releaseRetryClaim();

    expect(core.claimRetry('ended:1', seq)).toBe(true);
    await expect(queue.enqueue({ kind: 'retry' }, 'ended:1').result).resolves.toBe('clean');
    expect(core.snapshot().outcome).toMatchObject({ result: 'clean' });
  });

  it('D15_tokenOwner', () => {
    const f = coreFixture();
    const { core } = f;
    expect(core.tokenOwner()).toBeNull();
    const { record } = giveOwner(f);
    const other = newRecord(core, f.probe.adapter, f.deps.newAuthClient);
    core.onDispose(() => { void other.client.dispose(); });

    expect(core.tokenOwner() === record).toBe(true);
    expect(core.isTokenOwner(record)).toBe(true);
    expect(core.isTokenOwner(other)).toBe(false);
    record.retired = true;
    expect(core.tokenOwner()).toBeNull();
    expect(core.isTokenOwner(record)).toBe(false);
    record.retired = false;

    const selector = jest.spyOn(core, 'tokenOwner').mockReturnValue(other);
    expect(core.isTokenOwner(record)).toBe(false);
    expect(core.isTokenOwner(other)).toBe(true);
    selector.mockRestore();
    core.dispose();
    expect(core.tokenOwner()).toBeNull();
  });

  it('D11_sessionShape', () => {
    const valid = { access_token: 'at-1', refresh_token: 'rt-1', expires_at: 1, user: { id: 'u1' } };
    expect(validSessionShape(valid)).toBe(true);
    for (const [, bytes] of INVALID_SESSIONS) {
      expect(isValidSession(bytes)).toBe(false);
      if (bytes !== '{') expect(validSessionShape(JSON.parse(bytes))).toBe(false);
    }
    expect(validSessionShape({ ...valid, expires_at: NaN })).toBe(false);
    expect(validSessionShape({ ...valid, user: { id: 'u1', __isUserNotAvailableProxy: false } })).toBe(false);
  });

  it('E6_pendingEndSelection', () => {
    const { core } = coreFixture();
    core.state = 'signedOut';
    post(core, 'older-run', 'signout');
    const olderSeq = attach(core, 'older-run', 'signout');
    core.mustClean = { since: core.nextSeq };
    post(core, 'ended:1', 'ended');
    const endSeq = attach(core, 'ended:1');

    core.postOutcome(signOutInput);
    expect(core.canAdmit()).toBe(false);
    expect(core.snapshot().outcome).toMatchObject({ id: 'ended:1', request: { seq: endSeq }, result: 'pending' });

    core.publish(olderSeq, 'deadline', 'incomplete');
    expect(core.snapshot().outcome).toMatchObject({ id: 'older-run', obligation: 'incomplete' });
    core.publish(endSeq, 'completion', 'clean');
    expect(core.canAdmit()).toBe(true);
    expect(core.snapshot().outcome).toMatchObject({ id: signOutInput.id });
  });

  it('E6_admissionReopened', () => {
    const { core } = coreFixture();
    core.state = 'signedOut';
    core.mustClean = { since: core.nextSeq };
    post(core, 'ended:1', 'ended');
    const endedSeq = attach(core, 'ended:1');
    core.publish(endedSeq, 'deadline', 'incomplete');
    expect(core.claimRetry('ended:1', endedSeq)).toBe(true);
    const retrySeq = attach(core, 'ended:1', 'retry');
    core.postOutcome(signOutInput);

    expect(core.canAdmit()).toBe(false);
    expect(core.snapshot().outcome).toMatchObject({ id: 'ended:1', request: { seq: retrySeq }, result: 'pending' });
    core.publish(endedSeq, 'completion', 'clean');
    expect(core.canAdmit()).toBe(true);
    expect(core.snapshot().outcome).toMatchObject({ id: signOutInput.id });

    core.publish(retrySeq, 'deadline', 'incomplete');
    expect(core.canAdmit()).toBe(false);
    expect(core.snapshot().outcome).toMatchObject({ id: 'ended:1', request: { seq: retrySeq }, result: 'incomplete' });
    expect(core.claimRetry('ended:1', retrySeq)).toBe(true);
  });

  it('E10_failedReadFence', async () => {
    const { value } = await readAcrossFailedWrite(true);
    expect(value).toBeNull();
  });

  it('E10_host1FailedRead', async () => {
    const { bytes, value } = await readAcrossFailedWrite(false);
    expect(value).toBe(bytes);
  });
});
