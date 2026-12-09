import { URL } from 'node:url';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { AuthUnknownError } from '@supabase/supabase-js';
import type { HostEvent } from '../../../features/auth/host';
import * as cleanupModule from '../../../features/auth/host/cleanup';
import * as stateModule from '../../../features/auth/host/state';
import type { AuthClientInstance, Handle, Snapshot, StorageAdapter } from '../../../features/auth/host/state';
import { assertNoOpenHolds, inRefreshMargin, invalidGrant, sessionJson, settle, tokenResponse } from './harness';
import { createAppStateSource, sdkInternals } from './host2Harness';
import { createTestHost } from './testHost';

const input = { token: 'google-token', nonce: 'google-nonce' };
const deadline = 15_000;
const providerFailed = { kind: 'abandoned', notice: 'provider_failed' };
const reviewOutcome = { id: 'external', kind: 'signout', phase: 'requested' };
const hasGrant = (url: string, type: string) => new URL(url).searchParams.get('grant_type') === type;
const isGrant = (url: string) => hasGrant(url, 'id_token');
const isLogout = (url: string) => new URL(url).pathname.endsWith('/logout');
const hosts: ReturnType<typeof createTestHost>['host'][] = [];

function fixture(markerBytes = 'signed-out-v1') {
  const clients: AuthClientInstance[] = [];
  const appState = createAppStateSource('background');
  const createCore = jest.spyOn(stateModule, 'createHostCore');
  const createQueue = jest.spyOn(cleanupModule, 'createCleanupQueue');
  const f = createTestHost({
    markerBytes, appState,
    wrapAuthClient(client) {
      clients.push(client);
      return client;
    },
  });
  const core = createCore.mock.results[0]?.value as stateModule.HostCore;
  const queue = createQueue.mock.results[0]?.value as stateModule.CleanupQueueApi;
  createCore.mockRestore();
  createQueue.mockRestore();
  hosts.push(f.host);
  f.factory.respond(isGrant, tokenResponse);
  f.factory.respond(isLogout, () => new Response(null, { status: 204 }));
  return {
    ...f, core, queue, clients, appState,
    ready() { core.commit(() => { core.state = 'signedOut'; }); },
    grants: () => f.factory.requests.filter(request => isGrant(request.url)),
    logouts: () => f.factory.requests.filter(request => isLogout(request.url)),
  };
}

type Fixture = ReturnType<typeof fixture>;

function ready(markerBytes?: string) {
  const f = fixture(markerBytes);
  f.ready();
  return f;
}

function admit(f: Fixture) {
  const admission = f.host.beginAttempt(input);
  expect(admission).not.toBeNull();
  return admission!;
}

function advanceAttemptTimerEarly(f: Fixture) {
  jest.spyOn(f.clock.clock, 'now').mockReturnValue(deadline - 1);
  f.clock.advance(deadline);
}

function withinTick<T>(promise: Promise<T>) {
  return Promise.race([promise, settle().then(() => 'still pending' as const)]);
}

function isRecordRead(f: Fixture, phase: 'preparing' | 'exchanging') {
  return f.core.attemptRecord() !== null && f.host.snapshot().attempt?.phase === phase
    && f.probe.log.at(-1)?.op === 'getItem';
}

function heldDeadline(f: Fixture, step: 'marker' | 'preclear' | 'initialize' | 'grant' | 'readback') {
  switch (step) {
    case 'marker': return f.file.holdNext('write');
    case 'preclear': return f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    case 'initialize': return f.native.hold(op => op.op === 'get' && op.key === f.storageKey
      && isRecordRead(f, 'preparing'));
    case 'grant': {
      const grant = f.factory.hold(isGrant);
      return { arrived: grant.arrived, release: () => grant.release(tokenResponse()) };
    }
    case 'readback': return f.native.hold(op => op.op === 'get' && op.key === f.storageKey
      && isRecordRead(f, 'exchanging'));
  }
}

afterEach(async () => {
  for (const host of hosts.splice(0)) host.dispose();
  jest.restoreAllMocks();
  try {
    assertNoOpenHolds();
  } finally {
    await settle();
  }
});

describe('attempt', () => {
  it('A1_admission', () => {
    const f = fixture();
    const before = f.host.snapshot();
    expect(f.host.beginAttempt(input)).toBeNull();
    expect(f.host.snapshot()).toBe(before);
    expect(f.clock.pending()).toBe(0);
    f.ready();

    const signedOut = f.host.snapshot();
    let duringTransition: unknown;
    const trapped = new Proxy(reviewOutcome, {
      ownKeys(target) {
        duringTransition = f.host.beginAttempt(input);
        return Reflect.ownKeys(target);
      },
    });
    f.core.validateOutcomeInput(trapped);
    expect(duringTransition).toBeNull();
    expect(f.core.callClock(() => f.host.beginAttempt(input))).toBeNull();
    expect(f.host.snapshot()).toBe(signedOut);
    expect(f.host.clock).toBe(f.clock.clock);

    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    const preparing = f.host.snapshot();
    expect(preparing).toMatchObject({ state: 'attempt', attempt: { id: admission!.id, phase: 'preparing', notice: null } });
    expect(Object.isFrozen(preparing.attempt)).toBe(true);
    expect(f.clock.pending()).toBe(1);
    expect(f.host.beginAttempt(input)).toBeNull();
    expect(f.host.snapshot()).toBe(preparing);
    expect(f.clock.pending()).toBe(1);
  });

  it('A2_markerBeforeGrant', async () => {
    const f = ready('verified-v1');
    const markerAtGrant: (string | null)[] = [];
    f.factory.respond(isGrant, () => {
      markerAtGrant.push(f.file.bytes());
      return tokenResponse();
    });
    const admission = admit(f);
    await expect(admission.result).resolves.toMatchObject({ kind: 'provisioning' });
    expect(markerAtGrant).toEqual(['signed-out-v1']);
    expect(f.grants()).toEqual([
      expect.objectContaining({ method: 'POST', body: { provider: 'google', id_token: input.token, nonce: input.nonce, gotrue_meta_security: {} } }),
    ]);
  });

  it('A2_markerRejected', async () => {
    const f = ready('verified-v1');
    f.file.rejectNextWrite();
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    await expect(admission!.result).resolves.toEqual(providerFailed);
    expect(f.file.calls.write).toBe(1);
    expect(f.file.bytes()).toBe('verified-v1');
    expect(f.grants()).toHaveLength(0);
  });

  it('A3_waitsForPreclearQueue', async () => {
    const f = ready();
    const previous = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    const first = f.queue.enqueue({ kind: 'preclear', attempt: 'older' }, 'older');
    await previous.arrived;
    const admission = admit(f);
    await f.marker.idle();
    try {
      expect(f.probe.log).toHaveLength(1);
      expect(f.grants()).toHaveLength(0);
    } finally {
      previous.release();
    }
    await expect(first.result).resolves.toBe('clean');
    await expect(admission.result).resolves.toMatchObject({ kind: 'provisioning' });
    expect(f.grants()).toHaveLength(1);
  });

  it('A3_preclearIncomplete', async () => {
    const f = ready();
    f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey);
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    await expect(admission!.result).resolves.toEqual(providerFailed);
    expect(f.grants()).toHaveLength(0);
    expect(f.host.snapshot().outcome).toMatchObject({ kind: 'abandon' });
  });

  it('A3_preclearRefused', async () => {
    const f = ready();
    jest.spyOn(f.queue, 'enqueue').mockImplementationOnce(() => { throw new TypeError('cleanup refused'); });
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    await expect(admission!.result).resolves.toEqual(providerFailed);
    expect(f.grants()).toHaveLength(0);
    expect(f.host.snapshot().outcome).toMatchObject({ kind: 'abandon', request: { tag: { kind: 'abandon' } } });
  });

  it.each([
    ['A4_status500', () => Response.json({}, { status: 500 }), 'offline'],
    ['A4_fetchRejected', async () => { throw new Error('no connection'); }, 'offline'],
    ['A4_status400', invalidGrant, 'provider_failed'],
    ['A4_invalidToken', () => Response.json({}), 'offline'],
    ['A4_jsonNull', () => Response.json(null), 'offline'],
  ] as const)('%s', async (_id, reply, notice) => {
    const f = ready();
    f.factory.respond(isGrant, reply);
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    await expect(admission!.result).resolves.toEqual({ kind: 'abandoned', notice });
    expect(f.grants()).toHaveLength(1);
    expect(f.logouts()).toHaveLength(0);
  });

  it.each([
    ['A4_statusMissing', async () => { throw new Error('statusless'); }, 'offline'],
    ['A4_thrown400', async () => { throw Object.assign(new Error('bad token'), { status: 400 }); }, 'provider_failed'],
    ['A4_noSession', async () => ({ data: { user: null, session: null }, error: null }), 'provider_failed'],
  ] as const)('%s', async (_id, exchange, notice) => {
    const f = ready();
    const factory = f.deps.newAuthClient;
    jest.spyOn(f.deps, 'newAuthClient').mockImplementationOnce(options => {
      const client = factory(options);
      // A fulfilled no-session response is outside the SDK's declared success type.
      jest.spyOn(client, 'signInWithIdToken').mockImplementationOnce(exchange as AuthClientInstance['signInWithIdToken']);
      return client;
    });
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    await expect(admission!.result).resolves.toEqual({ kind: 'abandoned', notice });
    expect(f.clients[0].signInWithIdToken).toHaveBeenCalledWith({ provider: 'google', ...input });
  });

  it('A5_initializeFailed', async () => {
    const f = ready();
    const factory = f.deps.newAuthClient;
    jest.spyOn(f.deps, 'newAuthClient').mockImplementationOnce(options => {
      const client = factory(options);
      jest.spyOn(client, 'initialize').mockResolvedValueOnce({ error: new AuthUnknownError('initialize failed', null) });
      return client;
    });
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    await expect(admission!.result).resolves.toEqual(providerFailed);
    expect(f.clients[0].initialize).toHaveBeenCalledTimes(1);
    expect(f.factory.requests).toEqual([]);
  });

  it.each([
    ['A5_failedRead', 'read'],
    ['A5_badShape', 'shape'],
    ['A5_failedWrite', 'write'],
    ['A5_failedRemove', 'remove'],
    ['A5_differentToken', 'token'],
    ['A5_initializeBaseline', 'baseline'],
  ] as const)('%s', async (_id, failure) => {
    const f = ready();
    if (failure === 'baseline') {
      f.native.rejectNext(op => op.op === 'get' && op.key === f.storageKey && isRecordRead(f, 'preparing'));
    }
    f.factory.respond(isGrant, async () => {
      if (failure === 'write') {
        await f.raw.setItem(f.storageKey, sessionJson({ access_token: 'at-2' }));
        f.native.rejectNext(op => op.op === 'set' && op.key === f.storageKey);
      }
      if (failure === 'remove') {
        f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey + '-user');
        await f.core.attemptRecord()!.view.removeItem(f.storageKey + '-user');
      }
      if (failure === 'read') {
        f.native.rejectNext(op => op.op === 'get' && op.key === f.storageKey && isRecordRead(f, 'exchanging'));
      }
      if (failure === 'shape' || failure === 'token') {
        const view = f.core.attemptRecord()!.view as StorageAdapter;
        const save = view.setItem.bind(view);
        jest.spyOn(view, 'setItem').mockImplementationOnce(async (key, raw) => {
          await save(key, raw);
          await f.raw.setItem(key, failure === 'shape' ? '{}' : sessionJson({ access_token: 'other' }));
        });
      }
      return tokenResponse();
    });
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    await expect(admission!.result).resolves.toEqual(providerFailed);
    expect(f.grants()).toHaveLength(1);
    expect(f.logouts()).toHaveLength(1);
    expect(f.host.ownerHandle()).toBeNull();
  });

  it('A5_noReadbackRefresh', async () => {
    const f = ready();
    f.factory.respond(isGrant, () => Response.json({ ...JSON.parse(sessionJson({
      access_token: 'at-2', expires_at: inRefreshMargin(),
    })), expires_in: 60, token_type: 'bearer' }));
    f.factory.respond(url => hasGrant(url, 'refresh_token'), tokenResponse);
    const tokenGrants = () => f.factory.requests
      .map(request => new URL(request.url).searchParams.get('grant_type'))
      .filter(grant => grant !== null);
    const tokenRequestsAtHandoff: string[][] = [];
    f.host.subscribe(() => {
      if (f.host.snapshot().attempt?.phase === 'provisioning') {
        tokenRequestsAtHandoff.push(tokenGrants());
      }
    });
    const result = await admit(f).result;
    expect(tokenRequestsAtHandoff[0] ?? tokenGrants()).toEqual(['id_token']);
    expect(result.kind).toBe('provisioning');
    expect(tokenRequestsAtHandoff).toEqual([['id_token']]);
  });

  it('A6_handoff', async () => {
    const f = ready();
    f.appState.set('active');
    const readback = heldDeadline(f, 'readback');
    const events: HostEvent[] = [];
    f.host.onEvent(event => { if (event.kind === 'auth') events.push(event); });
    const admission = admit(f);
    await readback.arrived;
    const record = f.core.attemptRecord()!;
    expect(f.host.ownerHandle()).toBeNull();
    expect(sdkInternals(record.client).stateChangeEmitters.size).toBe(0);
    expect(sdkInternals(record.client).autoRefreshTicker).toBeNull();
    expect(events).toEqual([]);
    readback.release();
    const result = await admission.result;
    expect(result).toEqual({ kind: 'provisioning', handle: f.host.ownerHandle() });
    expect(f.host.ownerHandle()).not.toBeNull();
    expect(f.host.snapshot()).toMatchObject({ state: 'attempt', attempt: { id: admission.id, phase: 'provisioning' } });
    expect(sdkInternals(record.client).stateChangeEmitters.size).toBe(1);
    await record.chain;
    expect(sdkInternals(record.client).autoRefreshTicker).not.toBeNull();

    const signOut = f.factory.hold(isLogout);
    const delivered = Promise.withResolvers<HostEvent>();
    f.host.onEvent(event => { if (event.kind === 'auth') delivered.resolve(event); });
    const sessionEnd = record.client.signOut({ scope: 'local' });
    await signOut.arrived;
    signOut.release(new Response(null, { status: 204 }));
    await sessionEnd;
    await expect(delivered.promise).resolves.toMatchObject({ kind: 'auth', event: 'SIGNED_OUT', handle: f.host.ownerHandle() });
  });

  it.each([
    ['A7_heldMarker', 'marker'],
    ['A7_heldPreclear', 'preclear'],
    ['A7_heldInitialize', 'initialize'],
    ['A7_heldGrant', 'grant'],
    ['A7_heldReadback', 'readback'],
  ] as const)('%s', async (_id, phase) => {
    const f = ready();
    const hold = heldDeadline(f, phase);
    const admission = admit(f);
    let result: unknown;
    void admission.result.then(value => { result = value; });
    await hold.arrived;
    f.clock.advance(deadline - 1);
    expect(result).toBeUndefined();
    f.clock.advance(1);
    await Promise.resolve();
    try {
      expect(result).toEqual(providerFailed);
      expect(f.host.snapshot().attempt).toBeNull();
    } finally {
      hold.release();
    }
    await f.queue.tail();
    await settle();
    expect(f.host.ownerHandle()).toBeNull();
    expect(f.host.snapshot().state).toBe('signedOut');
    expect(f.grants()).toHaveLength(phase === 'grant' || phase === 'readback' ? 1 : 0);
  });

  it('A7_resultPastDeadline', async () => {
    const f = ready();
    f.clock.delayTimers(true);
    const grant = f.factory.hold(isGrant);
    const admission = admit(f);
    await grant.arrived;
    f.clock.advance(deadline);
    grant.release(tokenResponse());
    await expect(admission.result).resolves.toEqual(providerFailed);
    expect(f.host.ownerHandle()).toBeNull();
  });

  it('A7_provisioningExpires', async () => {
    const f = ready();
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    const result = await admission!.result;
    expect(result.kind).toBe('provisioning');
    const provisioning = f.host.snapshot();
    f.clock.advance(deadline);
    expect(f.host.snapshot()).toMatchObject({ state: 'attempt', attempt: { id: admission!.id, phase: 'held', notice: 'failed' } });
    expect(f.host.ownerHandle()).toBe((result as { handle: Handle }).handle);
    expect(provisioning.attempt?.phase).toBe('provisioning');
  });

  it('A7_earlyTimerInitial', async () => {
    const f = ready();
    const grant = heldDeadline(f, 'grant');
    const admission = admit(f);
    try {
      await expect(withinTick(grant.arrived)).resolves.toBeUndefined();
      expect(f.host.snapshot().attempt?.phase).toBe('exchanging');
      advanceAttemptTimerEarly(f);
      await expect(withinTick(admission.result)).resolves.toEqual(providerFailed);
      expect(f.host.snapshot()).toMatchObject({
        state: 'signedOut', attempt: null, outcome: { kind: 'abandon', notice: 'provider_failed' },
      });
    } finally {
      grant.release();
    }
    await expect(withinTick(f.queue.tail())).resolves.toBeUndefined();
    expect(f.host.ownerHandle()).toBeNull();
    expect(f.subs.rounds.some(snapshot => snapshot.attempt?.phase === 'provisioning')).toBe(false);
  });

  it('A7_earlyTimerProvisioning', async () => {
    const f = ready();
    const admission = admit(f);
    const result = await withinTick(admission.result);
    const handle = f.host.ownerHandle();
    expect(result).toEqual({ kind: 'provisioning', handle });
    expect(f.host.snapshot().attempt?.phase).toBe('provisioning');
    advanceAttemptTimerEarly(f);
    expect(f.host.snapshot()).toMatchObject({
      state: 'attempt', attempt: { id: admission.id, phase: 'held', notice: 'failed' },
    });
    expect(f.host.ownerHandle()).toBe(handle);
  });

  it('A7_earlyTimerInRound', async () => {
    const f = ready();
    let attemptAfterFire: Snapshot['attempt'] | undefined;
    f.host.subscribe(() => {
      if (f.host.snapshot().attempt?.phase !== 'preparing') return;
      advanceAttemptTimerEarly(f);
      attemptAfterFire = f.core.attempt;
    });
    const admission = admit(f);
    expect(attemptAfterFire).toMatchObject({ id: admission.id, phase: 'preparing' });
    await expect(withinTick(admission.result)).resolves.toEqual(providerFailed);
    expect(f.host.snapshot()).toMatchObject({
      state: 'signedOut', attempt: null, outcome: { kind: 'abandon', notice: 'provider_failed' },
    });
  });

  it('A12_host_abandonAdmission', async () => {
    const f = ready();
    const readback = heldDeadline(f, 'readback');
    const admission = admit(f);
    await readback.arrived;
    const record = f.core.attemptRecord()!;
    const heldCleanup = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    try {
      const outcomeId = admission.id.replace('attempt:', 'abandon:');
      const mark = f.probe.mark();
      const roundsBefore = f.subs.rounds.length;
      const runReserved = jest.spyOn(f.queue, 'runReserved');
      f.host.abandon(admission.id, null);
      const pending = f.host.snapshot();
      expect(f.host.canAdmit()).toBe(false);
      expect(f.host.beginAttempt(input)).toBeNull();
      expect(f.subs.rounds.slice(roundsBefore)).toEqual([pending]);
      expect(pending).toMatchObject({ state: 'signedOut', attempt: null, outcome: {
        id: outcomeId, kind: 'abandon', notice: null, canRetry: false, result: 'pending',
        request: { tag: { kind: 'abandon', attempt: admission.id } },
      } });
      expect(record.retired).toBe(true);
      expect(record.drain).not.toBeNull();
      expect(runReserved).toHaveBeenCalledWith(
        expect.objectContaining({ outcomeId }), record.drain, expect.any(Function),
      );
      expect(f.core.attemptRecord()).toBeNull();
      expect(f.host.ownerHandle()).toBeNull();
      f.host.abandon(admission.id, 'offline');
      expect(f.host.snapshot()).toBe(pending);
      f.host.postOutcome(reviewOutcome);
      expect(f.host.snapshot().outcome?.id).toBe(outcomeId);
      expect(await admission.result).toEqual({ kind: 'abandoned', notice: null });
      await settle();
      expect(f.probe.since(mark)[0]).toMatchObject({ op: 'removeItem', key: f.storageKey });
      expect(f.host.snapshot().outcome?.result).toBe('pending');
      readback.release();
      await heldCleanup.arrived;
      heldCleanup.release();
      await f.queue.tail();
      expect(f.host.canAdmit()).toBe(true);
      f.assertClean();
      expect(f.host.beginAttempt(input)).not.toBeNull();
    } finally {
      readback.release();
      heldCleanup.release();
    }
  });

  it('A12_host_cannotAbandonOwner', async () => {
    const f = ready();
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    const result = await admission!.result;
    expect(result.kind).toBe('provisioning');
    for (const phase of ['provisioning', 'held']) {
      const before = f.host.snapshot();
      expect(before.attempt?.phase).toBe(phase);
      f.host.abandon(admission!.id, null);
      expect(f.host.snapshot()).toBe(before);
      if (phase === 'provisioning') f.clock.advance(deadline);
    }
    expect(f.host.ownerHandle()).toBe((result as { handle: Handle }).handle);
    expect(f.logouts()).toHaveLength(0);
  });

  it('A13_tokenFirst', async () => {
    const f = ready();
    const readback = heldDeadline(f, 'readback');
    const admission = admit(f);
    await readback.arrived;
    f.host.abandon(admission.id, null);
    f.host.abandon(admission.id, null);
    readback.release();
    await f.queue.tail();
    await settle();
    expect(f.logouts()).toHaveLength(1);
    expect(f.logouts()[0]).toMatchObject({ method: 'POST', url: expect.stringMatching(/\/logout\?scope=local$/) });
    expect(f.factory.options).toHaveLength(2);
    const deadStorage = f.factory.options[1].storage;
    const mark = f.probe.mark();
    await deadStorage.setItem(f.storageKey, 'ignored');
    await expect(Promise.resolve(deadStorage.getItem(f.storageKey))).resolves.toBeNull();
    await deadStorage.removeItem(f.storageKey);
    expect(f.probe.since(mark)).toEqual([]);
    f.assertClean();
  });

  it('A13_abandonmentFirst', async () => {
    const f = ready();
    const grant = f.factory.hold(isGrant);
    const admission = admit(f);
    await grant.arrived;
    f.host.abandon(admission.id, null);
    await f.queue.tail();
    expect(f.logouts()).toHaveLength(0);
    const mark = f.probe.mark();
    grant.release(tokenResponse());
    await settle();
    expect(f.logouts()).toHaveLength(1);
    expect(f.probe.since(mark)).toEqual([]);
    f.assertClean();
  });

  it.each([
    ['A13_tokenBeforeDispose', 'readback'],
    ['A13_tokenAfterDispose', 'grant'],
  ] as const)('%s', async (_id, phase) => {
    const f = ready();
    const hold = heldDeadline(f, phase);
    const admission = admit(f);
    await hold.arrived;
    f.host.dispose();
    const mark = f.probe.mark();
    hold.release();
    await settle();
    expect(f.logouts()).toHaveLength(1);
    expect(f.logouts()[0].url).toMatch(/\/logout\?scope=local$/);
    expect(f.probe.since(mark)).toEqual([]);
  });

  it('A14_attempt_retryRefused', async () => {
    const f = ready();
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    const id = 'abandon:seeded';
    const seq = ++f.core.nextSeq;
    f.core.commit(() => f.core.post({ id, seq, kind: 'abandon', notice: null, canRetry: false }));
    f.core.commitFallback({ outcomeId: id, seq, tag: { kind: 'abandon' } });
    const before = f.host.snapshot();
    expect(f.host.retryCleanup(id, seq)).toBeNull();
    expect(f.host.snapshot()).toBe(before);
    f.host.abandon(admission!.id, null);
    await expect(admission!.result).resolves.toEqual({ kind: 'abandoned', notice: null });
    // Before physical cleanup, the seeded obligation is still eligible.
    expect(f.host.retryCleanup(id, seq)).not.toBeNull();
  });

  it('A14_attempt_admissionWhileClaimed', async () => {
    const f = ready();
    const old = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    const admission = admit(f);
    f.host.abandon(admission.id, null);
    await old.arrived;
    const id = f.host.snapshot().outcome!.id;
    const seq = f.host.snapshot().outcome!.request!.seq;
    f.clock.advance(deadline);
    const retry = f.host.retryCleanup(id, seq);
    expect(retry).not.toBeNull();
    const heldRetry = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    old.release();
    await heldRetry.arrived;
    expect(f.host.canAdmit()).toBe(true);
    const pending = f.host.snapshot();
    try {
      expect(f.host.beginAttempt(input)).toBeNull();
      expect(f.host.snapshot()).toBe(pending);
    } finally {
      heldRetry.release();
    }
    await expect(retry!.result).resolves.toBe('clean');
    expect(f.host.beginAttempt(input)).not.toBeNull();
  });

  it('A15_attempt_distinctOutcomeIds', async () => {
    const f = ready();
    f.factory.respond(isGrant, invalidGrant);
    const ids: string[] = [];
    const expectedIds: string[] = [];
    for (let i = 0; i < 2; i++) {
      const admission = admit(f);
      await expect(admission.result).resolves.toEqual(providerFailed);
      await f.queue.tail();
      ids.push(f.host.snapshot().outcome!.id);
      expectedIds.push(admission.id.replace('attempt:', 'abandon:'));
    }
    expect(new Set(ids).size).toBe(2);
    expect(ids).toEqual(expectedIds);
  });

  it.each([
    ['A16_preparing', 'marker'],
    ['A16_exchanging', 'grant'],
  ] as const)('%s', async (_id, phase) => {
    const f = ready();
    const earlier = f.host.snapshot();
    const lost = jest.fn();
    f.host.onOwnershipLost(lost);
    const hold = heldDeadline(f, phase);
    const admission = admit(f);
    await hold.arrived;
    const last = f.host.snapshot();
    const record = f.core.attemptRecord();
    if (phase === 'marker') expect(record).toBeNull();
    else expect(record?.retired).toBe(false);
    f.host.dispose();
    const seq = f.core.nextSeq;
    const tail = f.queue.tail();
    const mark = f.probe.mark();
    try {
      expect(f.core.attempt).toBeNull();
      expect(f.core.attemptRecord()).toBeNull();
      if (record) expect(record.retired).toBe(true);
      await expect(admission.result).resolves.toEqual({ kind: 'stale' });
      expect(f.clock.pending()).toBe(0);
    } finally {
      hold.release();
    }
    await settle();
    expect(f.host.snapshot()).toBe(last);
    expect(last.attempt).toEqual({ id: admission.id, phase: phase === 'marker' ? 'preparing' : 'exchanging', notice: null });
    expect(earlier).toMatchObject({ state: 'signedOut', attempt: null, outcome: null });
    expect(f.core.nextSeq).toBe(seq);
    expect(f.queue.tail()).toBe(tail);
    expect(f.probe.since(mark)).toEqual([]);
    expect(lost).not.toHaveBeenCalled();
  });

  it.each([
    ['A16_provisioning', false],
    ['A16_held', true],
  ] as const)('%s', async (_id, expire) => {
    const f = ready();
    const earlier = f.host.snapshot();
    const lost = jest.fn();
    f.host.onOwnershipLost(lost);
    const admission = f.host.beginAttempt(input);
    expect(admission).not.toBeNull();
    await expect(admission!.result).resolves.toMatchObject({ kind: 'provisioning' });
    if (expire) f.clock.advance(deadline);
    const last = f.host.snapshot();
    const record = f.core.attemptRecord()!;
    const tail = f.queue.tail();
    const seq = f.core.nextSeq;
    f.host.dispose();
    expect(f.core.attempt).toBeNull();
    expect(f.core.attemptRecord()).toBeNull();
    expect(record.retired).toBe(true);
    expect(f.clock.pending()).toBe(0);
    expect(f.host.snapshot()).toBe(last);
    expect(last.attempt?.phase).toBe(expire ? 'held' : 'provisioning');
    expect(earlier).toMatchObject({ state: 'signedOut', attempt: null, outcome: null });
    expect(f.queue.tail()).toBe(tail);
    expect(f.core.nextSeq).toBe(seq);
    expect(f.host.ownerHandle()).toBeNull();
    expect(lost).not.toHaveBeenCalled();
    expect(f.logouts()).toHaveLength(0);
  });

  it('A16_disposeDuringHandoff', async () => {
    const f = ready();
    const earlier = f.host.snapshot();
    const lost = jest.fn();
    f.host.onOwnershipLost(lost);
    let delivered: Snapshot | undefined;
    let handle: Handle | null = null;
    f.host.subscribe(() => {
      const snapshot = f.host.snapshot();
      if (snapshot.attempt?.phase !== 'provisioning') return;
      delivered = snapshot;
      handle = f.host.ownerHandle();
      f.host.dispose();
    });
    const result = await admit(f).result;
    expect(result).toEqual({ kind: 'provisioning', handle });
    expect(delivered).toBeDefined();
    expect(handle).not.toBeNull();
    expect(f.host.isOwner(handle)).toBe(false);
    expect(f.core.attempt).toBeNull();
    expect(f.core.attemptRecord()).toBeNull();
    expect(f.host.snapshot()).toBe(delivered);
    expect(delivered!.attempt?.phase).toBe('provisioning');
    expect(earlier).toMatchObject({ state: 'signedOut', attempt: null, outcome: null });
    expect(f.clock.pending()).toBe(0);
    expect(lost).not.toHaveBeenCalled();
    expect(f.logouts()).toHaveLength(0);
  });

  it('A18_attempt_roundReentry', async () => {
    const f = ready();
    const roundAttempts: unknown[] = [];
    const afterCalls: { snapshot: Snapshot; canAdmit: boolean }[] = [];
    const internalAfterCalls: stateModule.HostCore['attempt'][] = [];
    f.host.subscribe(() => {
      const snapshot = f.host.snapshot();
      if (snapshot.outcome?.id === reviewOutcome.id && snapshot.state === 'signedOut' && f.host.canAdmit()) {
        roundAttempts.push(f.host.beginAttempt(input));
      }
      if (snapshot.attempt?.phase === 'preparing') {
        f.host.abandon('attempt:other', 'offline');
        f.host.abandon(snapshot.attempt.id, null);
        f.host.abandon(snapshot.attempt.id, 'offline');
        afterCalls.push({ snapshot: f.host.snapshot(), canAdmit: f.host.canAdmit() });
        internalAfterCalls.push(f.core.attempt);
      }
    });
    const sampled: { snapshot: Snapshot; canAdmit: boolean }[] = [];
    f.host.subscribe(() => sampled.push({ snapshot: f.host.snapshot(), canAdmit: f.host.canAdmit() }));
    f.host.postOutcome(reviewOutcome);
    expect(roundAttempts).toEqual([null]);
    const admission = admit(f);
    await expect(admission.result).resolves.toEqual({ kind: 'abandoned', notice: null });
    await f.queue.tail();
    expect(sampled.map(row => [row.snapshot.state, row.canAdmit])).toEqual([
      ['signedOut', true], ['attempt', false], ['signedOut', false], ['signedOut', true],
    ]);
    expect(internalAfterCalls).toEqual([sampled[1].snapshot.attempt]);
    expect(afterCalls).toEqual([sampled[1]]);
    expect(afterCalls[0].snapshot).toBe(sampled[1].snapshot);
    expect(f.file.calls.write).toBe(0);
    expect(f.grants()).toHaveLength(0);
  });
});
