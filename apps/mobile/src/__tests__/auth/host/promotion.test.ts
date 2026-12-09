import 'react-native-url-polyfill/auto';
import { URL } from 'node:url';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { HostEvent } from '../../../features/auth/host';
import * as cleanupModule from '../../../features/auth/host/cleanup';
import * as stateModule from '../../../features/auth/host/state';
import type { Snapshot } from '../../../features/auth/host/state';
import { assertNoOpenHolds, expiredAt, invalidGrant, sessionJson, settle, tokenResponse } from './harness';
import { createAppStateSource, sdkInternals } from './host2Harness';
import { createTestHost } from './testHost';

const input = { token: 'google-token', nonce: 'google-nonce' };
const budget = 15_000;
const signOut = { id: 'run', kind: 'signout', phase: 'requested' };
const hosts: ReturnType<typeof createTestHost>['host'][] = [];
const grant = (url: string) => new URL(url).searchParams.get('grant_type') === 'id_token';
const refresh = (url: string) => new URL(url).searchParams.get('grant_type') === 'refresh_token';
const logout = (url: string) => new URL(url).pathname.endsWith('/logout');

function fixture(markerBytes: string | null = 'signed-out-v1', fetch?: typeof globalThis.fetch) {
  const appState = createAppStateSource('background');
  const createCore = jest.spyOn(stateModule, 'createHostCore');
  const createQueue = jest.spyOn(cleanupModule, 'createCleanupQueue');
  const f = createTestHost({
    markerBytes, appState, fetch, dataUrl: 'https://tawsila.test', publishableKey: 'public-key',
  });
  const core = createCore.mock.results[0]?.value as stateModule.HostCore;
  const queue = createQueue.mock.results[0]?.value as stateModule.CleanupQueueApi;
  createCore.mockRestore();
  createQueue.mockRestore();
  hosts.push(f.host);
  f.factory.respond(grant, tokenResponse);
  f.factory.respond(logout, () => new Response(null, { status: 204 }));
  return { ...f, core, queue, appState };
}

type Fixture = ReturnType<typeof fixture>;

function ready(fetch?: typeof globalThis.fetch) {
  const f = fixture('signed-out-v1', fetch);
  f.core.commit(() => { f.core.state = 'signedOut'; });
  return f;
}

function admit(f: Fixture) {
  const admission = f.host.beginAttempt(input);
  expect(admission).not.toBeNull();
  return admission!;
}

async function provision(f: Fixture) {
  const admission = admit(f);
  const result = await admission.result;
  expect(result.kind).toBe('provisioning');
  if (result.kind !== 'provisioning') throw new Error('Expected provisioning');
  const record = f.core.attemptRecord();
  expect(record).not.toBeNull();
  // Let the real bridge's initial SDK storage read drain before placing holds.
  await settle();
  return { admission, id: admission.id, handle: result.handle, record: record! };
}

function derive(f: Fixture, id: string) {
  const work = f.host.beginDerive(id);
  expect(work).not.toBeNull();
  return work!;
}

function promote(f: Fixture, id: string) {
  return f.host.promote(id, derive(f, id).seq, 'u1');
}

function watchAuth(f: Fixture) {
  const events: HostEvent[] = [];
  f.host.onEvent(event => { if (event.kind === 'auth') events.push(event); });
  return events;
}

function drainAuthEvents() {
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}

async function restartWith(bytes: string | null, session: string | null, unreadable = false) {
  const f = fixture(bytes);
  if (session !== null) await f.raw.setItem(f.storageKey, session);
  if (unreadable) f.file.failText(1);
  f.host.start();
  await f.subs.next(s => s.state === 'signedIn' || s.state === 'signedOut' || s.state === 'startFailed');
  return f;
}

function heldData() {
  const arrived = Promise.withResolvers<AbortSignal>();
  const reply = Promise.withResolvers<Response>();
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    arrived.resolve(init!.signal!);
    return reply.promise;
  };
  return { arrived: arrived.promise, release: () => reply.resolve(Response.json([{ id: 'row' }])), fetch };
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

describe('promotion', () => {
  it('A8_isDeriveCurrentDuringAdmission', () => {
    const f = ready();
    const { id } = admit(f);
    expect(f.host.beginDerive(id)).toBeNull();
    expect(f.host.isDeriveCurrent(id, 0)).toBe(true);
    expect(f.host.isDeriveCurrent('other', 0)).toBe(false);
  });

  it('A8_deriveSeqAndMissingRow', async () => {
    const f = ready();
    const { id } = await provision(f);
    f.clock.advance(2_000);
    const first = derive(f, id);
    expect(first.deadline).toBe(budget);
    f.host.invalidateDerive(id, first.seq);
    expect(f.host.isDeriveCurrent(id, first.seq)).toBe(false);
    const second = derive(f, id);
    expect(second.seq).toBe(first.seq + 2);
    const before = f.host.snapshot();
    const markerCalls = { ...f.file.calls };
    f.host.hold(id, first.seq, 'failed');
    await expect(f.host.promote(id, first.seq, 'u1')).resolves.toBe('stale');
    expect(f.host.snapshot()).toBe(before);
    expect(f.file.calls).toEqual(markerCalls);
    expect(f.host.isDeriveCurrent(id, second.seq)).toBe(true);

    f.host.hold(id, second.seq, null);
    expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: null });
    expect(f.host.isDeriveCurrent(id, second.seq)).toBe(false);
    expect(f.host.isDeriveCurrent(id, second.seq + 1)).toBe(true);
    const retry = derive(f, id);
    expect(retry.deadline).toBe(17_000);
    f.clock.advance(13_000);
    await expect(f.host.promote(id, retry.seq, 'u1')).resolves.toBe('committed');
  });

  it('A8_holdRefusesExpiredDerive', async () => {
    const f = ready();
    const { id } = await provision(f);
    const work = derive(f, id);
    f.clock.delayTimers(true);
    f.clock.advance(budget);
    const before = f.host.snapshot();
    f.host.hold(id, work.seq, 'offline');
    expect(f.host.snapshot()).toBe(before);
    expect(f.host.isDeriveCurrent(id, work.seq)).toBe(true);
    f.host.expireDerive(id, work.seq);
    expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: 'failed' });
    expect(f.host.isDeriveCurrent(id, work.seq)).toBe(false);
  });

  it('A9_hostIdentity', async () => {
    const transport = heldData();
    const f = ready(transport.fetch);
    const { id, handle, record } = await provision(f);
    f.appState.set('active');
    await record.chain;
    const sdk = sdkInternals(record.client);
    const bridge = [...sdk.stateChangeEmitters.values()];
    const ticker = sdk.autoRefreshTicker;
    expect(bridge).toHaveLength(1);
    expect(ticker).not.toBeNull();
    const facade = f.host.dataClient(handle);
    let completed = false;
    const request = Promise.resolve(facade.from('accounts').select('id')).then(result => {
      completed = true;
      return result;
    });
    try {
      const signal = await transport.arrived;
      const result = await promote(f, id);
      expect(f.host.ownerHandle()).toBe(handle);
      expect(result).toBe('committed');
      expect(f.host.snapshot()).toMatchObject({ state: 'signedIn', attempt: null });
      expect(f.host.dataClient(handle)).toBe(facade);
      expect(completed).toBe(false);
      expect(signal.aborted).toBe(false);
      await record.chain;
      expect([...sdk.stateChangeEmitters.values()]).toEqual(bridge);
      expect([...sdk.stateChangeEmitters.values()][0]).toBe(bridge[0]);
      expect(sdk.autoRefreshTicker).toBe(ticker);
      transport.release();
      await expect(request).resolves.toMatchObject({ data: [{ id: 'row' }], error: null });
    } finally {
      transport.release();
    }
  });

  it('A10_writeRejectsAfterChangingFile', async () => {
    const f = ready();
    const { id } = await provision(f);
    const reads = f.file.calls.text;
    f.file.rejectNextWrite('verified-v1');
    await expect(promote(f, id)).resolves.toBe('committed');
    expect(f.file.calls.text).toBe(reads + 1);
    expect(f.file.bytes()).toBe('verified-v1');
  });

  it.each([
    ['A10_writeRejectsBeforeChangingFile', 'before'],
    ['A10_otherMarkerBytes', 'other'],
    ['A10_rejectedRead', 'read'],
  ] as const)('%s', async (_id, fault) => {
    const f = ready();
    const { id } = await provision(f);
    const reads = f.file.calls.text;
    if (fault === 'before') f.file.rejectNextWrite();
    if (fault === 'other') f.file.rejectNextWrite('unknown-marker');
    if (fault === 'read') f.file.failText(1);
    await expect(promote(f, id)).resolves.toBe('failed');
    expect(f.file.calls.text).toBe(reads + 1);
    expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: 'failed' });
    await expect(promote(f, id)).resolves.toBe('committed');
  });

  it.each([
    ['A10_deadlineDuringWrite', 'write'],
    ['A10_deadlineDuringMarkerRead', 'text'],
  ] as const)('%s', async (_id, op) => {
    const f = ready();
    const { id } = await provision(f);
    const held = f.file.holdNext(op);
    try {
      const promotion = promote(f, id);
      await held.arrived;
      const markerReads = f.file.calls.text;
      const storage = f.probe.mark();
      f.clock.advance(budget);
      await expect(promotion).resolves.toBe('failed');
      const expired = f.host.snapshot();
      expect(expired.attempt).toEqual({ id, phase: 'held', notice: 'failed' });
      held.release();
      await f.marker.idle();
      await settle();
      expect(f.file.bytes()).toBe('verified-v1');
      expect(f.file.calls.text).toBe(markerReads);
      expect(f.probe.since(storage)).toEqual([]);
      expect(f.host.snapshot()).toBe(expired);
      await expect(promote(f, id)).resolves.toBe('committed');
    } finally {
      held.release();
    }
  });

  it('A10_deadlineDuringViewRead', async () => {
    const f = ready();
    const { id } = await provision(f);
    const view = f.native.hold(op => op.op === 'get' && op.key === f.storageKey);
    try {
      const promotion = promote(f, id);
      await view.arrived;
      f.clock.advance(budget);
      await expect(promotion).resolves.toBe('failed');
      const expired = f.host.snapshot();
      expect(expired.attempt).toEqual({ id, phase: 'held', notice: 'failed' });
      view.release();
      await settle();
      expect(f.host.snapshot()).toBe(expired);
    } finally {
      view.release();
    }
  });

  it('A10_deadlineDuringPromotingDelivery', async () => {
    const f = ready();
    const { id } = await provision(f);
    f.clock.delayTimers(true);
    f.host.subscribe(() => {
      if (f.host.snapshot().attempt?.phase === 'promoting') f.clock.advance(budget);
    });
    const calls = { ...f.file.calls };
    const promotion = promote(f, id);
    await f.marker.idle();
    expect(f.file.calls).toEqual(calls);
    f.clock.delayTimers(false);
    f.clock.advance(0);
    await expect(promotion).resolves.toBe('failed');
    expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: 'failed' });
  });

  it('A11_endSessionPromoting', async () => {
    const f = ready();
    const { id, handle } = await provision(f);
    const write = f.file.holdNext('write');
    try {
      const promotion = promote(f, id);
      let result: Awaited<typeof promotion> | undefined;
      void promotion.then(value => { result = value; });
      await write.arrived;
      await f.raw.removeItem(f.storageKey);
      await expect(f.host.endSession(handle)).resolves.toBe('ended');
      expect(result).toBe('stale');
      expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', attempt: null });
      write.release();
      await f.marker.idle();
      expect(f.file.bytes()).toBe('signed-out-v1');
    } finally {
      write.release();
    }
  });

  it('A11_disposeDuringSignedInDelivery', async () => {
    const f = ready();
    const { id, record } = await provision(f);
    let delivered: Snapshot | undefined;
    f.host.subscribe(() => {
      if (f.host.snapshot().state !== 'signedIn') return;
      delivered = f.host.snapshot();
      f.host.dispose();
    });
    await expect(promote(f, id)).resolves.toBe('stale');
    expect(delivered).toMatchObject({ state: 'signedIn', attempt: null });
    expect(f.host.snapshot()).toBe(delivered);
    expect(record.retired).toBe(true);
  });

  it('A11_promotingRefusesDeriveChanges', async () => {
    const f = ready();
    const { id } = await provision(f);
    const work = derive(f, id);
    const write = f.file.holdNext('write');
    try {
      const promotion = f.host.promote(id, work.seq, 'u1');
      await write.arrived;
      const before = f.host.snapshot();
      expect(before.attempt?.phase).toBe('promoting');
      expect(f.host.beginDerive(id)).toBeNull();
      f.host.invalidateDerive(id, work.seq);
      f.host.hold(id, work.seq, 'offline');
      expect(f.host.isDeriveCurrent(id, work.seq)).toBe(true);
      expect(f.host.snapshot()).toBe(before);
      write.release();
      await expect(promotion).resolves.toBe('committed');
    } finally {
      write.release();
    }
  });

  it('A11_unpersisted', async () => {
    const f = ready();
    const { id, handle, record } = await provision(f);
    const write = f.file.holdNext('write');
    try {
      const promotion = promote(f, id);
      await write.arrived;
      f.factory.respond(refresh, () => tokenResponse({ access_token: 'refreshed' }));
      f.native.rejectNext(op => op.op === 'set' && op.key === f.storageKey);
      await record.client.refreshSession();
      expect(f.host.sessionStatus(handle)).toBe('unpersisted');
      write.release();
      await expect(promotion).resolves.toBe('unpersisted');
      const before = f.host.snapshot();
      expect(before.attempt).toEqual({ id, phase: 'held', notice: 'failed' });
      const calls = { ...f.file.calls };
      await expect(promote(f, id)).resolves.toBe('unpersisted');
      expect(f.host.snapshot()).toBe(before);
      expect(f.file.calls).toEqual(calls);
    } finally {
      write.release();
    }
  });

  it('A11_sdkRemovedMainBeforeEvent', async () => {
    const f = ready();
    const { id, handle, record } = await provision(f);
    const events = watchAuth(f);
    const write = f.file.holdNext('write');
    const main = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    const remove = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey + '-user');
    try {
      const promotion = promote(f, id);
      await write.arrived;
      const ending = record.client.signOut({ scope: 'local' });
      await main.arrived;
      const readback = f.probe.mark();
      // Queue promotion's view read behind the main-key removal.
      write.release();
      await settle();
      expect(f.probe.since(readback)).toContainEqual(expect.objectContaining({ op: 'getItem', key: f.storageKey }));
      main.release();
      await remove.arrived;
      expect(f.native.map.has(f.storageKey)).toBe(false);
      expect(f.host.sessionEventRev()).toBe(0);
      await expect(promotion).resolves.toBe('failed');
      expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: 'failed' });
      remove.release();
      await ending;
      await drainAuthEvents();
      expect(events).toEqual([expect.objectContaining({ event: 'SIGNED_OUT', handle })]);
    } finally {
      write.release();
      main.release();
      remove.release();
    }
  });

  it('A11_sameUserRefresh', async () => {
    const f = ready();
    const { id, handle, record } = await provision(f);
    const events = watchAuth(f);
    const write = f.file.holdNext('write');
    try {
      const promotion = promote(f, id);
      await write.arrived;
      f.factory.respond(refresh, () => tokenResponse({ access_token: 'refreshed' }));
      await expect(record.client.refreshSession()).resolves.toMatchObject({ error: null });
      await drainAuthEvents();
      expect(events).toEqual([expect.objectContaining({ event: 'TOKEN_REFRESHED', handle })]);
      write.release();
      await expect(promotion).resolves.toBe('committed');
      expect(f.host.ownerHandle()).toBe(handle);
      expect(f.host.snapshot().committedRev).toBe(1);
    } finally {
      write.release();
    }
  });

  it('A11_differentUserReadback', async () => {
    const f = ready();
    const { id } = await provision(f);
    await f.raw.setItem(f.storageKey, sessionJson({ user: { id: 'other' } }));
    await expect(promote(f, id)).resolves.toBe('failed');
    expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: 'failed' });
  });

  it('A11_expiredAtEntry', async () => {
    const f = ready();
    const { id } = await provision(f);
    const work = derive(f, id);
    f.clock.delayTimers(true);
    f.clock.advance(budget);
    const before = f.host.snapshot();
    const calls = { ...f.file.calls };
    await expect(f.host.promote(id, work.seq, 'u1')).resolves.toBe('stale');
    await f.marker.idle();
    expect(f.host.snapshot()).toBe(before);
    expect(f.file.calls).toEqual(calls);
    f.host.expireDerive(id, work.seq);
    await expect(promote(f, id)).resolves.toBe('committed');
  });

  it('A16_promoting', async () => {
    const f = ready();
    const { id, admission, handle, record } = await provision(f);
    const earlier = f.host.snapshot();
    const lost = jest.fn();
    f.host.onOwnershipLost(lost);
    let delivered: Snapshot | undefined;
    f.host.subscribe(() => {
      if (f.host.snapshot().attempt?.phase !== 'promoting') return;
      delivered = f.host.snapshot();
      f.host.dispose();
    });
    const writes = f.file.calls.write;
    const reads = f.file.calls.text;
    const storage = f.probe.mark();
    const seq = f.core.nextSeq;
    const tail = f.queue.tail();
    await expect(promote(f, id)).resolves.toBe('stale');
    await f.marker.idle();
    expect(f.file.calls.write).toBe(writes);
    expect(f.file.calls.text).toBe(reads);
    expect(f.probe.since(storage)).toEqual([]);
    expect(f.core.attempt).toBeNull();
    expect(f.core.attemptRecord()).toBeNull();
    expect(record.retired).toBe(true);
    expect(f.clock.pending()).toBe(0);
    await expect(admission.result).resolves.toEqual({ kind: 'provisioning', handle });
    expect(f.host.snapshot()).toBe(delivered);
    expect(delivered?.attempt).toEqual({ id, phase: 'promoting', notice: null });
    expect(earlier.attempt).toEqual({ id, phase: 'provisioning', notice: null });
    expect(f.core.nextSeq).toBe(seq);
    expect(f.queue.tail()).toBe(tail);
    expect(lost).not.toHaveBeenCalled();
  });

  it('A17_restartMarkerAndStorage', async () => {
    const f = ready();
    const { id, handle } = await provision(f);
    const saved = await f.raw.getItem(f.storageKey);
    expect(saved).not.toBeNull();
    for (const bytes of [f.file.bytes(), null]) {
      const cleaning = await restartWith(bytes, saved);
      expect(cleaning.subs.rounds.some(s => s.state === 'cleaning')).toBe(true);
      expect(cleaning.host.snapshot().state).toBe('signedOut');
      cleaning.assertClean();
    }
    const unreadable = await restartWith(f.file.bytes(), saved, true);
    expect(unreadable.host.snapshot().state).toBe('startFailed');

    f.file.failText(1);
    await expect(promote(f, id)).resolves.toBe('failed');
    expect(f.file.bytes()).toBe('verified-v1');
    const adopted = await restartWith(f.file.bytes(), await f.raw.getItem(f.storageKey));
    expect(adopted.host.snapshot().state).toBe('signedIn');

    const retry = derive(f, id);
    await f.raw.setItem(f.storageKey, sessionJson({ expires_at: expiredAt() }));
    f.factory.respond(refresh, invalidGrant);
    await expect(f.host.readSession(handle, 'derive', { deadline: retry.deadline }))
      .resolves.toMatchObject({ kind: 'ended', cause: 'refused' });
    expect(await f.raw.getItem(f.storageKey)).toBeNull();
    expect(f.file.bytes()).toBe('verified-v1');
    const noSession = await restartWith(f.file.bytes(), await f.raw.getItem(f.storageKey));
    expect(noSession.subs.rounds.some(s => s.state === 'cleaning')).toBe(true);
    expect(noSession.host.snapshot().state).toBe('signedOut');
  });

  it('A18_deriveReentry', async () => {
    const f = ready();
    const { id } = await provision(f);
    const work = derive(f, id);
    let during: unknown;
    let roundBegin: ReturnType<typeof f.host.beginDerive> | undefined;
    let roundPromotion: ReturnType<typeof f.host.promote> | undefined;
    const observations: [boolean, Snapshot][] = [];
    f.host.subscribe(() => {
      const snapshot = f.host.snapshot();
      observations.push([f.host.canAdmit(), snapshot]);
      if (snapshot.outcome?.id !== signOut.id || snapshot.attempt?.phase !== 'provisioning') return;
      roundBegin = f.host.beginDerive(id);
      roundPromotion = f.host.promote(id, work.seq, 'u1');
      f.host.hold(id, work.seq, null);
      f.host.invalidateDerive(id, work.seq);
      during = [f.core.attempt, f.host.isDeriveCurrent(id, work.seq)];
    });
    const before = f.host.snapshot();
    f.host.postOutcome(signOut);
    expect(roundBegin).toBeNull();
    await expect(roundPromotion).resolves.toBe('stale');
    expect(during).toEqual([before.attempt, true]);
    expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: null });
    expect(f.host.isDeriveCurrent(id, work.seq + 1)).toBe(true);
    expect(observations.map(([admissible, snapshot]) => [admissible, snapshot.attempt?.phase]))
      .toEqual([[false, 'provisioning'], [false, 'held']]);
    const retry = derive(f, id);
    let currentDuringInvalidation: boolean | undefined;
    f.host.subscribe(() => {
      if (f.host.snapshot().outcome?.id !== 'invalidate-round') return;
      f.host.invalidateDerive(id, retry.seq);
      f.host.hold(id, retry.seq, 'offline');
      currentDuringInvalidation = f.host.isDeriveCurrent(id, retry.seq);
    });
    f.host.postOutcome({ ...signOut, id: 'invalidate-round' });
    expect(currentDuringInvalidation).toBe(true);
    expect(f.host.isDeriveCurrent(id, retry.seq)).toBe(false);
    expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: null });
    await expect(promote(f, id)).resolves.toBe('committed');
  });

  it('A18_expireDeriveReentry', async () => {
    const f = ready();
    const { id } = await provision(f);
    const first = derive(f, id);
    f.host.hold(id, first.seq, null);
    const retry = derive(f, id);
    f.clock.advance(budget);
    let during: unknown;
    f.host.subscribe(() => {
      if (f.host.snapshot().outcome?.id !== signOut.id || f.host.snapshot().attempt?.notice !== null) return;
      f.host.expireDerive(id, retry.seq);
      during = [f.core.attempt?.notice, f.host.isDeriveCurrent(id, retry.seq)];
    });
    f.host.postOutcome(signOut);
    expect(during).toEqual([null, true]);
    expect(f.host.snapshot().attempt).toEqual({ id, phase: 'held', notice: 'failed' });
    expect(f.host.isDeriveCurrent(id, retry.seq)).toBe(false);
  });

  it.each(['provisioning', 'held'] as const)('A19_endSessionEndsSlot_%s', async phase => {
    const transport = heldData();
    const f = ready(transport.fetch);
    const { id, admission, handle, record } = await provision(f);
    const sdk = sdkInternals(record.client);
    if (phase === 'held') {
      f.host.hold(id, derive(f, id).seq, null);
      f.appState.set('active');
      await record.chain;
      expect(sdk.autoRefreshTicker).not.toBeNull();
      f.appState.set('background');
      await record.chain;
      expect(sdk.autoRefreshTicker).toBeNull();
    }
    expect(f.host.snapshot().attempt?.phase).toBe(phase);
    expect(sdk.stateChangeEmitters.size).toBe(1);

    let admitted: unknown;
    void admission.result.then(result => { admitted = result; });
    const request = Promise.resolve(f.host.dataClient(handle).from('accounts').select('id'));
    const signal = await transport.arrived;
    const cleanup = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey + '-user');
    try {
      const losses: unknown[] = [];
      f.host.onOwnershipLost(old => losses.push({
        old, attempt: f.core.attempt, inTransition: f.core.inTransition, snapshot: f.host.snapshot().attempt,
        admitted, bridge: sdk.stateChangeEmitters.size, aborted: signal.aborted,
      }));
      await f.raw.removeItem(f.storageKey);
      await expect(f.host.endSession(handle)).resolves.toBe('ended');
      expect(losses).toEqual([{
        old: handle, attempt: null, inTransition: true, snapshot: null,
        admitted: { kind: 'provisioning', handle }, bridge: 0, aborted: true,
      }]);
      expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', attempt: null });
      expect(f.core.attemptRecord()).toBeNull();
      expect(f.host.isDeriveCurrent(id, 0)).toBe(false);
      expect(f.host.beginAttempt(input)).toBeNull();
      await cleanup.arrived;
      cleanup.release();
      await f.queue.tail();
      expect(f.host.canAdmit()).toBe(true);
      expect(f.host.beginAttempt(input)).not.toBeNull();
    } finally {
      transport.release();
      cleanup.release();
      await request;
    }
  });

  it('A20_lateGrantCannotReplaceNewOwner', async () => {
    const f = ready();
    const hold = f.factory.hold(grant);
    try {
      const a = admit(f);
      await hold.arrived;
      f.clock.advance(budget);
      await expect(a.result).resolves.toEqual({ kind: 'abandoned', notice: 'provider_failed' });
      await f.queue.tail();
      const { id, handle } = await provision(f);
      await expect(promote(f, id)).resolves.toBe('committed');
      const stored = await f.raw.getItem(f.storageKey);
      expect(stored).toEqual(expect.stringContaining('"access_token":"at-2"'));
      hold.release(tokenResponse({ access_token: 'late-a', refresh_token: 'late-a-refresh' }));
      await settle();
      expect(f.factory.requests.filter(call => logout(call.url))).toHaveLength(1);
      expect(await f.raw.getItem(f.storageKey)).toBe(stored);
      expect(f.host.ownerHandle()).toBe(handle);
      const adopted = await restartWith(f.file.bytes(), stored);
      expect(adopted.host.snapshot().state).toBe('signedIn');
      await expect(adopted.host.sessionOf(adopted.host.ownerHandle())).resolves.toMatchObject({ accessToken: 'at-2' });
    } finally {
      hold.release(tokenResponse());
    }
  });

  it('PT4_committedRevLifetime', async () => {
    const f = ready();
    const first = await provision(f);
    f.factory.respond(refresh, () => tokenResponse({ access_token: 'refreshed' }));
    await first.record.client.refreshSession();
    const rev = f.host.sessionEventRev();
    expect(rev).toBe(1);
    await expect(promote(f, first.id)).resolves.toBe('committed');
    const promoted = f.host.snapshot();
    expect(promoted.committedRev).toBe(rev);
    const stored = await f.raw.getItem(f.storageKey);

    const restarted = await restartWith(f.file.bytes(), stored);
    expect(restarted.host.ownerHandle()).not.toBeNull();
    expect(restarted.host.snapshot().committedRev).toBeNull();

    const signingOut = ready();
    const leaving = await provision(signingOut);
    await expect(promote(signingOut, leaving.id)).resolves.toBe('committed');
    const ticket = signingOut.host.beginSignOut(signOut);
    expect(ticket).not.toBeNull();
    expect(leaving.record.retired).toBe(false);
    expect(signingOut.host.snapshot()).toMatchObject({ state: 'signingOut', committedRev: null });

    await f.raw.removeItem(f.storageKey);
    await expect(f.host.endSession(first.handle)).resolves.toBe('ended');
    expect(f.host.snapshot().committedRev).toBeNull();
    await f.queue.tail();

    f.factory.respond(grant, () => {
      const response = tokenResponse({ access_token: 'owner-two' });
      return response.json().then(data => Response.json({ ...data, user: { id: 'u2' } }));
    });
    const second = await provision(f);
    expect(second.handle).not.toBe(first.handle);
    expect(f.host.snapshot().committedRev).toBeNull();
    await expect(f.host.promote(second.id, derive(f, second.id).seq, 'u2')).resolves.toBe('committed');
    const switched = f.host.snapshot();
    expect(switched.committedRev).toBe(f.host.sessionEventRev());
    expect(promoted.committedRev).toBe(rev);

    f.host.dispose();
    expect(f.host.snapshot()).toBe(switched);
    expect(f.host.snapshot().committedRev).toBe(switched.committedRev);
  });
});
