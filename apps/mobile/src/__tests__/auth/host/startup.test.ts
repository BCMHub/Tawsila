import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { createCleanupQueue } from '../../../features/auth/host/cleanup';
import { createStartup } from '../../../features/auth/host/startup';
import { createHostCore } from '../../../features/auth/host/state';
import type { AuthClientInstance, ClientRecord, Lifecycle, Snapshot } from '../../../features/auth/host/state';
import { newDeadClient, newRecord, retireLive } from '../../../features/auth/host/views';
import { assertNoOpenHolds, INVALID_SESSIONS, sessionJson, settle } from './harness';
import { createTestHost } from './testHost';

const VERIFIED = 'verified-v1';
const NEUTRAL = 'signed-out-v1';
const RUN = 'signed-out-unconfirmed-v1';
const START_MS = 20_000;
const MARKER_MS = 5_000;
const CLEAN_MS = 15_000;
const POST = { id: 'early', kind: 'signout', phase: 'pending' };

type Fixture = ReturnType<typeof createTestHost>;

function fixture(markerBytes: string | null, lifecycle?: Partial<Lifecycle>) {
  const f = createTestHost({ markerBytes, lifecycle });
  f.factory.respond((url, method) => method === 'POST' && url.endsWith('/logout?scope=local'), () => new Response(null, { status: 204 }));
  return f;
}

function decided(s: Snapshot) {
  return s.state === 'startFailed' || s.state === 'signedOut' || s.state === 'signedIn';
}

function decision(f: Fixture) {
  return f.subs.next(decided);
}

function expectFailed(snapshot: Snapshot) {
  expect(snapshot).toMatchObject({ state: 'startFailed', outcome: { kind: 'startup', notice: 'failed', canRetry: true } });
}

function expectCleanup(f: Fixture, snapshotReads: number, mark = 0) {
  const keys = [f.storageKey, ...['user', 'code-verifier', 'flows-code-verifier'].map(suffix => `${f.storageKey}-${suffix}`)];
  expect(f.probe.since(mark).map(({ op, key }) => [op, key])).toEqual([
    ...Array.from({ length: snapshotReads }, () => ['getItem', f.storageKey]),
    ...keys.map(key => ['removeItem', key]),
    ...keys.map(key => ['getItem', key]),
  ]);
}

function observeOwners(f: Fixture) {
  const owners: ReturnType<Fixture['host']['ownerHandle']>[] = [];
  const lost = jest.fn();
  f.host.subscribe(() => { owners.push(f.host.ownerHandle()); });
  f.host.onOwnershipLost(lost);
  return { owners, lost };
}

// Inject a fault or hold immediately before the installed SDK's initialize call.
function beforeInitialize(f: Fixture, prepare: () => void | Promise<void>) {
  const construct = f.deps.newAuthClient;
  return jest.spyOn(f.deps, 'newAuthClient').mockImplementationOnce(options => {
    const client = construct(options);
    const initialize = client.initialize.bind(client);
    jest.spyOn(client, 'initialize').mockImplementationOnce(async () => {
      await prepare();
      return initialize();
    });
    return client;
  });
}

function holdInitialize(f: Fixture) {
  return f.native.hold(op => op.op === 'get' && op.key === f.storageKey && f.probe.log.length === 2);
}

function trackInitialize(f: Fixture) {
  const construct = f.deps.newAuthClient;
  let finished: ReturnType<AuthClientInstance['initialize']>;
  jest.spyOn(f.deps, 'newAuthClient').mockImplementationOnce(options => {
    const client = construct(options);
    const initialize = client.initialize.bind(client);
    jest.spyOn(client, 'initialize').mockImplementationOnce(() => {
      finished = initialize();
      return finished;
    });
    return client;
  });
  return () => finished;
}

function directFixture(f: Fixture) {
  const core = createHostCore(f.deps);
  const queue = createCleanupQueue({ core, raw: f.probe.adapter, storageKey: f.storageKey, clock: f.clock.clock });
  core.onDispose(() => retireLive(core));
  core.onDispose(queue.onDispose);
  const records: ClientRecord[] = [];
  const startup = createStartup({
    core, queue, marker: f.marker, raw: f.probe.adapter, storageKey: f.storageKey, clock: f.clock.clock,
    newRecord: () => {
      const record = newRecord(core, f.probe.adapter, f.deps.newAuthClient);
      records.push(record);
      return record;
    },
    newDeadClient: () => newDeadClient(f.deps.newAuthClient, f.storageKey),
  });
  return { core, queue, records, ...startup };
}

describe('startup', () => {
  afterEach(assertNoOpenHolds);

  it('T7_startOnce', () => {
    const f = fixture(null);
    expect(f.host.start()).toBeUndefined();
    expect(f.host.start()).toBeNull();
    f.host.dispose();
  });

  it('T7_adopt', async () => {
    const adopted = jest.fn();
    const f = fixture(VERIFIED, { adopted });
    await f.raw.setItem(f.storageKey, sessionJson());
    f.host.start();
    expect(await decision(f)).toMatchObject({ state: 'signedIn', outcome: { result: 'clean', notice: null } });
    const handle = f.host.ownerHandle();
    expect(handle).not.toBeNull();
    expect(f.host.isOwner(handle)).toBe(true);
    expect(adopted).toHaveBeenCalledTimes(1);
    expect(f.probe.log.map(op => op.op)).toEqual(['getItem', 'getItem']);
  });

  it('T7_preReadFailure', async () => {
    const f = fixture(VERIFIED);
    const session = sessionJson();
    await f.raw.setItem(f.storageKey, session);
    f.native.rejectNext(op => op.op === 'get' && op.key === f.storageKey);
    f.host.start();
    expectFailed(await decision(f));
    expect(f.probe.log.map(op => op.op)).toEqual(['getItem']);
    expect(f.factory.requests).toEqual([]);
    expect(await f.raw.getItem(f.storageKey)).toBe(session);

    await f.host.restart();
    expect(f.host.snapshot().state).toBe('signedIn');
    expect(f.host.ownerHandle()).not.toBeNull();
  });

  it('G87_initializeReadFailure', async () => {
    const retired = jest.fn();
    const f = fixture(VERIFIED, { retired });
    await f.raw.setItem(f.storageKey, sessionJson());
    beforeInitialize(f, () => f.native.rejectNext(op => op.op === 'get' && op.key === f.storageKey));
    const { owners, lost } = observeOwners(f);
    f.host.start();
    expectFailed(await decision(f));
    expect(retired).toHaveBeenCalledTimes(1);
    expect(owners.every(owner => owner === null)).toBe(true);
    expect(lost).not.toHaveBeenCalled();
    expect(f.probe.log.map(op => op.op)).toEqual(['getItem', 'getItem']);

    await f.host.restart();
    expect(f.host.snapshot().state).toBe('signedIn');
    expect(f.host.ownerHandle()).not.toBeNull();
  });

  it.each([
    ['T7_changedShape', 'malformed'],
    ['G89_vanishedMain', null],
  ])('%s', async (_id, bytes) => {
    const f = fixture(VERIFIED);
    await f.raw.setItem(f.storageKey, sessionJson());
    await f.raw.setItem(`${f.storageKey}-user`, 'residue');
    beforeInitialize(f, () => bytes === null ? f.raw.removeItem(f.storageKey) : f.raw.setItem(f.storageKey, bytes));
    const { owners } = observeOwners(f);
    f.host.start();
    expect((await decision(f)).state).toBe('signedOut');
    expectCleanup(f, 3);
    expect(owners.every(owner => owner === null)).toBe(true);
    f.assertClean();
  });

  it('G90_lateClassification', async () => {
    const f = fixture(VERIFIED);
    await f.raw.setItem(f.storageKey, sessionJson());
    const hold = f.file.holdNext('text');
    f.host.start();
    await hold.arrived;
    f.clock.delayTimers(true);
    f.clock.advance(MARKER_MS);
    hold.release();

    expectFailed(await decision(f));
    expect(f.probe.log).toEqual([]);
    expect(f.host.ownerHandle()).toBeNull();
    f.clock.delayTimers(false);
    await f.host.restart();
    expect(f.host.snapshot()).toMatchObject({ state: 'signedIn', startupMarker: VERIFIED });
  });

  it.each([
    ['T7_residueClean', false],
    ['T7_residueIncomplete', true],
  ])('%s', async (_id, rejectDelete) => {
    const f = fixture(VERIFIED);
    const residue = `${f.storageKey}-user`;
    await f.raw.setItem(residue, 'residue');
    if (rejectDelete) f.native.rejectNext(op => op.op === 'delete' && op.key === residue);
    f.host.start();
    const snapshot = await decision(f);
    expectCleanup(f, 2);
    if (rejectDelete) {
      expectFailed(snapshot);
      expect(snapshot.outcome).toMatchObject({ result: 'incomplete', obligation: 'incomplete' });
      expect(f.host.canAdmit()).toBe(false);
      await f.host.restart();
    } else {
      expect(snapshot.state).toBe('signedOut');
    }
    expect(f.host.canAdmit()).toBe(true);
    f.assertClean();
  });

  it('T7_revocation', async () => {
    const f = fixture(NEUTRAL);
    await f.raw.setItem(f.storageKey, sessionJson());
    const logout = f.factory.hold((url, method) => method === 'POST' && url.endsWith('/logout?scope=local'));
    f.host.start();
    const snapshot = await decision(f);
    logout.release(new Response(null, { status: 204 }));
    expect(snapshot.state).toBe('signedOut');
    expect(f.factory.requests.map(({ method, url }) => [method, new URL(url).pathname, new URL(url).search])).toEqual([
      ['POST', '/auth/v1/logout', '?scope=local'],
    ]);
    expectCleanup(f, 1);
    f.assertClean();
  });

  it.each([
    ['T7_pendingVerified', VERIFIED, 'signedIn'],
    ['T7_pendingRun', RUN, 'signedOut'],
  ])('%s', async (_id, markerBytes, state) => {
    const f = fixture(markerBytes);
    await f.raw.setItem(f.storageKey, sessionJson());
    const hold = f.file.holdNext('text');
    f.host.start();
    await hold.arrived;
    f.clock.advance(MARKER_MS);
    const failed = f.host.snapshot();
    const operations = f.probe.log.slice();
    const failedBytes = f.file.bytes();
    const writes = f.file.calls.write;
    hold.release();

    expectFailed(failed);
    expect(operations).toEqual([]);
    expect(failedBytes).toBe(markerBytes);
    expect(writes).toBe(0);
    await f.host.restart();
    expect(f.host.snapshot()).toMatchObject({ state, startupMarker: markerBytes });
    if (state === 'signedOut') {
      expect(f.file.bytes()).toBe(NEUTRAL);
      f.assertClean();
    } else {
      expect(f.host.ownerHandle()).not.toBeNull();
    }
  });

  it.each([
    ['G83_unreadable', 'text'],
    ['G96_getFile', 'file'],
  ])('%s', async (_id, fault) => {
    const f = fixture(RUN);
    await f.raw.setItem(f.storageKey, sessionJson());
    const nativeMark = f.native.log.length;
    if (fault === 'text') f.file.failText(1);
    else f.file.failGetFile(1);
    f.host.start();
    expectFailed(await decision(f));
    expect(f.probe.log).toEqual([]);
    expect(f.native.log.slice(nativeMark)).toEqual([]);
    expect(f.file.bytes()).toBe(RUN);
    expect(f.file.calls.write).toBe(0);

    await f.host.restart();
    expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: RUN });
    expect(f.file.bytes()).toBe(NEUTRAL);
    expect(f.file.calls.getFile).toBe(4);
    f.assertClean();
  });

  it('O12_absent', async () => {
    const f = fixture(null);
    await f.raw.setItem(f.storageKey, sessionJson());
    f.host.start();
    expect(await decision(f)).toMatchObject({ state: 'signedOut', startupMarker: null });
    expect(f.file.calls.write).toBe(0);
    expect(f.file.bytes()).toBeNull();
    expect(f.host.canAdmit()).toBe(true);
    expectCleanup(f, 1);
    f.assertClean();
  });

  it.each([
    ['T7_normalizeUnconfirmed', RUN],
    ['T7_normalizeUnconfirmedReload', 'signed-out-unconfirmed-reload-v1'],
    ['T7_normalizeReload', 'signed-out-reload-v1'],
  ])('%s', async (_id, markerBytes) => {
    const f = fixture(markerBytes);
    f.host.start();
    expect(await decision(f)).toMatchObject({ state: 'signedOut', startupMarker: markerBytes, outcome: { result: 'clean' } });
    expect(f.file.bytes()).toBe(NEUTRAL);
    expect(f.file.calls).toEqual({ getFile: 3, text: 2, write: 1, exists: 0 });
    expect(f.host.canAdmit()).toBe(true);
    expectCleanup(f, 1);
    f.assertClean();
  });

  it('G99_stalePin', async () => {
    const f = fixture(RUN);
    const hold = f.file.holdNext('text');
    f.host.start();
    await hold.arrived;
    f.clock.advance(MARKER_MS);
    const oldId = f.host.snapshot().outcome?.id;
    const nextRead = f.file.holdNext('text');
    const successor = f.host.restart();
    hold.release();
    await nextRead.arrived;
    const beforeNextClassification = f.host.snapshot();
    nextRead.release();

    await successor;
    expect(beforeNextClassification.startupMarker).toBeNull();
    expect(f.subs.rounds.filter(s => s.outcome?.id === oldId).map(s => s.startupMarker)).toEqual([null, null]);
    const pinned = f.subs.rounds.find(s => s.startupMarker === RUN);
    expect(pinned).toMatchObject({ state: 'starting', outcome: { data: { predecessor: oldId, startupMarker: RUN } } });
    expect(pinned?.outcome?.request).toBeUndefined();
    expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: RUN });
    expect(f.file.bytes()).toBe(NEUTRAL);
  });

  it.each([
    ['G94_rejectedRewrite', NEUTRAL],
    ['T7_verifiedAfterRejectedRewrite', VERIFIED],
  ])('%s', async (_id, replacement) => {
    const f = fixture(RUN);
    f.file.rejectNextWrite(replacement);
    f.host.start();
    expectFailed(await decision(f));
    expect(f.host.canAdmit()).toBe(false);
    expect(f.file.bytes()).toBe(replacement);
    await f.raw.setItem(f.storageKey, sessionJson());
    const mark = f.probe.mark();

    await f.host.restart();
    expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: RUN, outcome: { data: { startupMarker: RUN } } });
    expect(f.file.bytes()).toBe(NEUTRAL);
    expect(f.file.calls.write).toBe(2);
    expect(f.host.canAdmit()).toBe(true);
    expectCleanup(f, 1, mark);
    f.assertClean();
  });

  it('T7_rewriteTimeout', async () => {
    const f = fixture(RUN);
    const write = f.file.holdNext('write');
    f.host.start();
    await write.arrived;
    f.clock.advance(START_MS);
    const failed = f.host.snapshot();
    const canAdmit = f.host.canAdmit();
    const before = { ...f.file.calls };
    const successor = f.host.restart();
    await settle(); // Retry cannot get past the write that is still held.
    const during = { ...f.file.calls };
    write.release();

    expectFailed(failed);
    expect(canAdmit).toBe(false);
    expect(during).toEqual(before);
    await successor;
    expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: RUN });
    expect(f.file.calls.write).toBe(2);
    expect(f.host.canAdmit()).toBe(true);
  });

  it('T7_rewriteMismatch', async () => {
    const f = fixture(RUN);
    const read = f.marker.readAfterWrites.bind(f.marker);
    const write = f.marker.write.bind(f.marker);
    jest.spyOn(f.marker, 'readAfterWrites').mockImplementationOnce(async () => {
      await write('torn');
      return read();
    });
    f.host.start();
    expectFailed(await decision(f));
    expect(f.host.canAdmit()).toBe(false);
    expect(f.file.bytes()).toBe('torn');

    await f.host.restart();
    expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: RUN });
    expect(f.file.bytes()).toBe(NEUTRAL);
    expect(f.host.canAdmit()).toBe(true);
  });

  it.each([
    ['G87_deadline', false],
    ['G87_generationChange', true],
  ])('%s', async (_id, retryWhileHeld) => {
    const retired = jest.fn();
    const f = fixture(VERIFIED, { retired });
    await f.raw.setItem(f.storageKey, sessionJson());
    const { owners, lost } = observeOwners(f);
    const initialize = trackInitialize(f);
    const hold = holdInitialize(f);
    f.host.start();
    await hold.arrived;
    f.clock.advance(START_MS);
    const failed = f.host.snapshot();
    const allUnowned = owners.every(owner => owner === null);
    const retirements = retired.mock.calls.length;
    const restart = retryWhileHeld ? f.host.restart() : undefined;
    hold.release();

    expectFailed(failed);
    expect(allUnowned).toBe(true);
    expect(retirements).toBe(1);
    await initialize();
    if (retryWhileHeld) {
      await restart;
      expect(f.host.snapshot().state).toBe('signedIn');
      expect(f.host.ownerHandle()).not.toBeNull();
      expect(f.factory.options).toHaveLength(2);
    } else {
      await settle(); // The retired initialize cannot publish a late hand-off.
      expect(f.host.snapshot()).toBe(failed);
      await f.host.restart();
      expect(f.host.snapshot().state).toBe('signedIn');
    }
    expect(lost).not.toHaveBeenCalled();
  });

  it('T7_delayedStartTimer', async () => {
    const f = fixture(VERIFIED);
    await f.raw.setItem(f.storageKey, sessionJson());
    const initialize = trackInitialize(f);
    const hold = holdInitialize(f);
    f.host.start();
    await hold.arrived;
    f.clock.delayTimers(true);
    f.clock.advance(START_MS);
    hold.release();
    await initialize();
    await settle(); // Refuse the late result even though the timer has not run.
    expect(f.host.snapshot().state).toBe('starting');
    expect(f.host.ownerHandle()).toBeNull();
    f.clock.delayTimers(false);
    f.clock.advance(0);
    expectFailed(f.host.snapshot());

    await f.host.restart();
    expect(f.host.snapshot().state).toBe('signedIn');
  });

  it('T7_enqueueRefusal', async () => {
    const f = fixture(NEUTRAL);
    const original = f.clock.clock.setTimeout.bind(f.clock.clock);
    jest.spyOn(f.clock.clock, 'setTimeout').mockImplementation((fn, ms) => {
      if (ms === CLEAN_MS) throw new TypeError('cleanup refused');
      return original(fn, ms);
    });
    f.host.start();
    expectFailed(await decision(f));
    expect(f.host.snapshot().outcome?.request).toBeUndefined();
    expect(f.probe.log.map(op => op.op)).toEqual(['getItem']);
    expect(f.clock.clock.now()).toBe(0);

    jest.restoreAllMocks();
    const mark = f.probe.mark();
    await f.host.restart();
    expect(f.host.snapshot().state).toBe('signedOut');
    expectCleanup(f, 1, mark);
  });

  it('T7_constructionIsIdle', async () => {
    const f = fixture(VERIFIED);
    await f.raw.setItem(f.storageKey, sessionJson());
    let before = 0;
    let whenInitialize = 0;
    const construct = f.deps.newAuthClient;
    jest.spyOn(f.deps, 'newAuthClient').mockImplementationOnce(options => {
      before = f.probe.mark();
      const client = construct(options);
      const initialize = client.initialize.bind(client);
      jest.spyOn(client, 'initialize').mockImplementation(() => {
        whenInitialize = f.probe.mark();
        return initialize();
      });
      return client;
    });
    f.host.start();
    expect((await decision(f)).state).toBe('signedIn');
    expect(before).toBe(1);
    expect(whenInitialize).toBe(before);
    expect(f.probe.log.map(op => op.op)).toEqual(['getItem', 'getItem']);
  });

  it('T7_pinBeforeEnqueue', async () => {
    const f = fixture(RUN);
    const atPin: number[] = [];
    f.host.subscribe(() => {
      if (f.host.snapshot().startupMarker === RUN && atPin.length === 0) atPin.push(f.probe.log.length);
    });
    f.host.start();
    expect((await decision(f)).state).toBe('signedOut');
    const first = f.subs.rounds[0];
    expect(first).toMatchObject({ state: 'starting', startupMarker: null, outcome: { kind: 'startup', result: 'pending', data: {} } });
    expect(first?.outcome?.id).toEqual(expect.any(String));
    const pinned = f.subs.rounds.find(s => s.outcome?.data?.startupMarker === RUN);
    expect(pinned?.outcome?.request).toBeUndefined();
    expect(atPin).toEqual([0]);
    expect(f.subs.rounds.some(s => s.outcome?.request?.tag.kind === 'startup')).toBe(true);
  });

  it('T5_ownDeadlineReplaced', async () => {
    const f = fixture(NEUTRAL);
    const remove = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    f.host.start();
    await remove.arrived;
    f.clock.advance(CLEAN_MS);
    const deadline = f.host.snapshot();
    const before = f.host.canAdmit();
    remove.release();

    expect(deadline).toMatchObject({ state: 'cleaning', outcome: { result: 'incomplete', obligation: 'incomplete' } });
    expect(before).toBe(false);
    expect(await decision(f)).toMatchObject({ state: 'signedOut', outcome: { request: deadline.outcome?.request, result: 'clean' } });
    expect(f.host.snapshot().outcome?.obligation).toBeUndefined();
    expect(f.host.canAdmit()).toBe(true);
    expectCleanup(f, 1);
  });

  it.each(INVALID_SESSIONS.map(([name, raw], i) => [
    name.startsWith('G120') ? 'G120_proxyUser' : `T2_preRead_${i + 1}`, raw,
  ] as const))('%s', async (_id, raw) => {
    const f = fixture(VERIFIED);
    const construct = f.deps.newAuthClient;
    const initialize = jest.fn();
    jest.spyOn(f.deps, 'newAuthClient').mockImplementation(options => {
      const client = construct(options);
      const installed = client.initialize.bind(client);
      jest.spyOn(client, 'initialize').mockImplementation(() => {
        initialize();
        return installed();
      });
      return client;
    });
    await f.raw.setItem(f.storageKey, raw);
    const { owners } = observeOwners(f);
    f.host.start();
    expect((await decision(f)).state).toBe('signedOut');
    expect(initialize).not.toHaveBeenCalled();
    expect(f.factory.requests.filter(request => request.method === 'GET')).toEqual([]);
    expect(owners.every(owner => owner === null)).toBe(true);
    expectCleanup(f, 1);
    f.assertClean();
  });

  it.each([
    ['T15_startArm', START_MS],
    ['T15_markerArm', MARKER_MS],
  ])('%s', async (_id, failingDelay) => {
    const f = fixture(VERIFIED);
    await f.raw.setItem(f.storageKey, sessionJson());
    const original = f.clock.clock.setTimeout.bind(f.clock.clock);
    jest.spyOn(f.clock.clock, 'setTimeout').mockImplementation((fn, ms) => {
      if (ms === failingDelay) throw new Error('clock: setTimeout');
      return original(fn, ms);
    });
    f.host.start();
    expectFailed(await decision(f));
    expect(f.file.calls).toEqual({ getFile: 0, text: 0, write: 0, exists: 0 });
    expect(f.probe.log).toEqual([]);
    expect(f.file.bytes()).toBe(VERIFIED);
    expect(f.clock.pending()).toBe(0);

    jest.restoreAllMocks();
    await f.host.restart();
    expect(f.host.snapshot().state).toBe('signedIn');
  });

  it('T20_verifiedWithObligation', async () => {
    const f = fixture(null);
    await f.raw.setItem(f.storageKey, sessionJson());
    f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey);
    const { owners } = observeOwners(f);
    f.host.start();
    expectFailed(await decision(f));
    expect(f.host.snapshot().outcome?.obligation).toBe('incomplete');
    await f.marker.write(VERIFIED);
    const mark = f.probe.mark();

    await f.host.restart();
    expect(f.host.snapshot().state).toBe('signedOut');
    expect(f.host.snapshot().outcome?.obligation).toBeUndefined();
    expect(f.host.canAdmit()).toBe(true);
    expect(owners.every(owner => owner === null)).toBe(true);
    expectCleanup(f, 1, mark);
    f.assertClean();
  });

  it('T21_requirementBeforeSnapshot', async () => {
    const f = fixture(VERIFIED);
    f.file.failText(1);
    f.file.existsReturns(false);
    await f.raw.setItem(f.storageKey, sessionJson());
    const read = f.native.hold(op => op.op === 'get' && op.key === f.storageKey);
    const { owners } = observeOwners(f);
    f.host.start();
    await read.arrived;
    f.clock.advance(START_MS);
    const failed = f.host.snapshot();
    const mark = f.probe.mark();
    read.release();

    expectFailed(failed);
    expect(failed.outcome?.request).toBeUndefined();
    await f.host.restart();
    expect(f.host.snapshot().state).toBe('signedOut');
    expect(f.host.snapshot().startupMarker).toBe(VERIFIED);
    expect(f.host.canAdmit()).toBe(true);
    expect(owners.every(owner => owner === null)).toBe(true);
    expectCleanup(f, 1, mark);
    f.assertClean();
  });

  it('PG20_startGuard', async () => {
    const f = fixture(VERIFIED);
    await f.raw.setItem(f.storageKey, sessionJson());
    let nested: ReturnType<Fixture['host']['start']>;
    const before = f.host.snapshot();
    const value = new Proxy(POST, {
      ownKeys(target) {
        nested = f.host.start();
        return Reflect.ownKeys(target);
      },
    });
    f.host.postOutcome(value);
    expect(nested!).toBeNull();
    expect(f.host.snapshot().state).toBe(before.state);
    expect(f.file.calls).toEqual({ getFile: 0, text: 0, write: 0, exists: 0 });
    expect(f.probe.log).toEqual([]);

    let classify!: ReturnType<Fixture['marker']['classify']>;
    const submitted = new Promise<void>(resolve => {
      const original = f.marker.classify.bind(f.marker);
      jest.spyOn(f.marker, 'classify').mockImplementation(() => {
        const result = original();
        classify = result;
        resolve();
        return result;
      });
    });
    expect(f.host.start()).toBeUndefined();
    await submitted;
    await classify;
    expect(f.file.calls.getFile).toBe(1);
    expect((await decision(f)).state).toBe('signedIn');
  });

  it.each([
    ['PG33_remaining', 7_000, 13_000],
    ['PG33_expired', 25_000, 0],
  ])('%s', async (_id, spent, remaining) => {
    const f = fixture(VERIFIED);
    const arm = jest.spyOn(f.clock.clock, 'setTimeout');
    const classify = jest.spyOn(f.marker, 'classify');
    const deliveries: [string, string | undefined, string][] = [];
    let accepted: null | undefined;
    let repeated: null | undefined;
    let armsInRound = -1;
    f.host.subscribe(() => {
      const s = f.host.snapshot();
      deliveries.push(['first', s.outcome?.kind, s.state]);
      if (s.outcome?.id === POST.id) {
        accepted = f.host.start();
        repeated = f.host.start();
        armsInRound = arm.mock.calls.length;
      }
    });
    f.host.subscribe(() => {
      const s = f.host.snapshot();
      deliveries.push(['second', s.outcome?.kind, s.state]);
      if (s.outcome?.id === POST.id) f.clock.advance(spent);
    });
    f.host.postOutcome(POST);
    expect(accepted).toBeUndefined();
    expect(repeated!).toBeNull();
    expect(armsInRound).toBe(0);
    expect(deliveries.slice(0, 4)).toEqual([
      ['first', 'signout', 'starting'], ['second', 'signout', 'starting'],
      ['first', 'startup', remaining ? 'starting' : 'startFailed'], ['second', 'startup', remaining ? 'starting' : 'startFailed'],
    ]);
    if (remaining) {
      expect(arm.mock.calls[0]?.[1]).toBe(remaining);
      f.clock.advance(remaining - 1);
      expect(f.host.snapshot().state).toBe('starting');
      f.clock.advance(1);
      expect(f.clock.clock.now()).toBe(START_MS);
    } else {
      expect(arm).not.toHaveBeenCalled();
    }
    expectFailed(f.host.snapshot());
    expect(classify).not.toHaveBeenCalled();
    expect(f.probe.log).toEqual([]);

    const immediate = fixture(VERIFIED);
    expect(immediate.host.start()).toBeUndefined();
    expect(immediate.host.snapshot()).toMatchObject({ state: 'starting', outcome: { kind: 'startup' } });
    expect((await decision(immediate)).state).toBe('signedOut');
  });

  it.each([
    ['PG34_revocationFactory', 'factory'],
    ['PG34_revocationCall', 'call'],
  ])('%s', async (_id, fault) => {
    const run = async (broken: boolean) => {
      const f = fixture(NEUTRAL);
      await f.raw.setItem(f.storageKey, sessionJson());
      if (broken) {
        const construct = f.deps.newAuthClient;
        jest.spyOn(f.deps, 'newAuthClient').mockImplementationOnce(options => {
          if (fault === 'factory') throw new Error('revocation factory');
          const client = construct(options);
          jest.spyOn(client.admin, 'signOut').mockImplementationOnce(() => { throw new Error('revocation call'); });
          return client;
        });
      }
      f.host.start();
      const snapshot = await f.subs.next(s => decided(s) || (s.state === 'cleaning' && s.outcome?.result === 'clean'));
      if (snapshot.state === 'cleaning') await settle(); // All physical work completed. Startup should have reached its decision.
      return f;
    };
    const broken = await run(true);
    expect(broken.host.snapshot().state).toBe('signedOut');
    expect(broken.clock.clock.now()).toBe(0);
    expect(broken.factory.requests).toEqual([]);
    broken.assertClean();
    const normal = await run(false);
    expect(normal.host.snapshot().state).toBe('signedOut');
    expect(normal.factory.requests).toHaveLength(1);
    normal.assertClean();
  });

  it('PG22_obligationAtHandOff', async () => {
    for (const publishes of [true, false]) {
      const f = fixture(VERIFIED);
      await f.raw.setItem(f.storageKey, sessionJson());
      const { core, records, start, restart } = directFixture(f);
      const owners: ReturnType<typeof core.ownerHandle>[] = [];
      const cleaning: { required: boolean; snapshot: Snapshot }[] = [];
      core.subscribe(() => {
        const snapshot = core.snapshot();
        owners.push(core.ownerHandle());
        if (snapshot.state === 'cleaning') cleaning.push({ required: core.mustClean !== null, snapshot });
      });
      const classify = f.file.holdNext('text');
      start();
      await classify.arrived;
      f.clock.advance(MARKER_MS);
      const a = core.snapshot().outcome!.id;
      const seq = ++core.nextSeq;
      core.stageAttach({ seq, tag: { kind: 'startup' }, outcomeId: a });
      core.commitAttach(seq);
      classify.release();
      const read = holdInitialize(f);
      const successor = restart();
      await read.arrived;
      const b = core.snapshot().outcome!.id;
      expect(core.head(a)).toBe(b);
      if (publishes) core.publish(seq, 'deadline', 'incomplete');
      const during = core.snapshot();
      read.release();

      if (publishes) expect(during.outcome).toMatchObject({ id: b, obligation: 'incomplete' });
      await successor;
      if (publishes) {
        expect(records[0]?.retired).toBe(true);
        expect(core.state).toBe('signedOut');
        expect(owners.every(owner => owner === null)).toBe(true);
        expect(cleaning[0]?.required).toBe(true);
        expect(cleaning.some(({ snapshot }) => snapshot.outcome?.id === b && snapshot.outcome.request?.tag.kind === 'startup')).toBe(true);
        expect(core.snapshot().outcome?.request?.tag).toEqual({ kind: 'startup' });
        const mark = f.probe.mark();
        expect(await records[0]?.view.getItem(f.storageKey)).toBeNull();
        expect(f.probe.mark()).toBe(mark);
        f.assertClean();
      } else {
        expect(records[0]?.retired).toBe(false);
        expect(core.state).toBe('signedIn');
        expect(core.ownerHandle()).not.toBeNull();
      }
    }
  });

  it.each([
    ['SA3_readFailureDispose', false],
    ['SA3_deadlineDispose', true],
  ])('%s', async (_id, deadline) => {
    for (const disposes of [true, false]) {
      const retired = jest.fn(() => { if (disposes) f.host.dispose(); });
      const f = fixture(VERIFIED, { retired });
      await f.raw.setItem(f.storageKey, sessionJson());
      const initialize = trackInitialize(f);
      const read = holdInitialize(f);
      f.host.start();
      await read.arrived;
      const beforeRetirement = f.host.snapshot();
      if (deadline) {
        f.clock.advance(START_MS);
        read.release();
      } else {
        read.fail();
      }
      await initialize();
      await settle(); // Nothing further can publish after the retirement hook's disposal.
      expect(retired).toHaveBeenCalledTimes(1);
      if (disposes) {
        expect(f.host.snapshot()).toBe(beforeRetirement);
        expect(() => f.host.postOutcome(POST)).toThrow(new TypeError('postOutcome refused'));
      } else {
        expectFailed(f.host.snapshot());
      }
      expect(f.probe.log.map(op => op.op)).toEqual(['getItem', 'getItem']);
    }
  });
});
