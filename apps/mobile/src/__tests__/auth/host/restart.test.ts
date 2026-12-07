import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { createCleanupQueue } from '../../../features/auth/host/cleanup';
import { createStartup } from '../../../features/auth/host/startup';
import { createHostCore } from '../../../features/auth/host/state';
import type { HostCore, Snapshot } from '../../../features/auth/host/state';
import { newDeadClient, newRecord, retireLive } from '../../../features/auth/host/views';
import { assertNoOpenHolds, sessionJson, settle } from './harness';
import { createTestHost } from './testHost';

const RUN = 'signed-out-unconfirmed-v1';
const VERIFIED = 'verified-v1';
const NEUTRAL = 'signed-out-v1';
const START_MS = 20_000;
const MARKER_MS = 5_000;
const POST = { id: 'posted', kind: 'signout', phase: 'pending' };

type Fixture = ReturnType<typeof createTestHost>;

function isFailed(s: Snapshot) {
  return s.state === 'startFailed';
}

function expectFailure(snapshot: Snapshot) {
  expect(snapshot).toMatchObject({ state: 'startFailed', outcome: { kind: 'startup', notice: 'failed', canRetry: true } });
}

function failureWithObligation(f: Fixture) {
  f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey);
  f.host.start();
  return f.subs.next(s => s.state === 'startFailed' || s.state === 'signedOut' || s.state === 'signedIn');
}

function holdFirstDelete(f: Fixture) {
  return f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
}

function directFixture(f: Fixture, marker = f.marker) {
  const core = createHostCore(f.deps);
  const queue = createCleanupQueue({ core, raw: f.probe.adapter, storageKey: f.storageKey, clock: f.clock.clock });
  core.onDispose(() => retireLive(core));
  core.onDispose(queue.onDispose);
  const startup = createStartup({
    core, queue, marker, raw: f.probe.adapter, storageKey: f.storageKey, clock: f.clock.clock,
    newRecord: () => newRecord(core, f.probe.adapter, f.deps.newAuthClient),
    newDeadClient: () => newDeadClient(f.deps.newAuthClient, f.storageKey),
  });
  const rounds: Snapshot[] = [];
  core.subscribe(() => { rounds.push(core.snapshot()); });
  return { core, queue, rounds, ...startup };
}

describe('restart', () => {
  afterEach(assertNoOpenHolds);

  it('T19_deferredReturn', async () => {
    const f = createTestHost();
    let deferredRestart: void | Promise<void>;
    f.host.subscribe(() => { deferredRestart = f.host.restart(); });
    f.host.postOutcome(POST);
    expect(deferredRestart!).toBeInstanceOf(Promise);
    await expect(deferredRestart!).resolves.toBeUndefined();
    expect(f.host.restart()).toBeUndefined();
  });

  it('T8_a_inheritedObligation', async () => {
    const f = createTestHost({ markerBytes: RUN });
    const first = await failureWithObligation(f);
    expect(first).toMatchObject({ state: 'startFailed', outcome: { obligation: 'incomplete', result: 'incomplete' } });
    const a = first.outcome?.id;
    const oldCallback = () => f.host.snapshot().outcome?.id === a;
    const classification = f.file.holdNext('text');
    const successor = f.host.restart();
    await classification.arrived;
    const next = f.host.snapshot();
    f.clock.advance(MARKER_MS);
    const failed = f.host.snapshot();
    classification.release();

    expect(next).toMatchObject({ state: 'starting', outcome: { obligation: 'incomplete', data: { predecessor: a } } });
    expect(next.outcome?.id).not.toBe(a);
    expect(next.outcome?.request).toBeUndefined();
    expect(oldCallback()).toBe(false);
    await successor;
    expect(failed).toMatchObject({ state: 'startFailed', outcome: { id: next.outcome?.id, obligation: 'incomplete', notice: 'failed', canRetry: true } });
    expect(f.subs.rounds.slice(f.subs.rounds.indexOf(next)).some(s => s.outcome?.id === a)).toBe(false);
  });

  it('T8_b_latePredecessor', async () => {
    const f = createTestHost({ markerBytes: RUN });
    const read = f.native.hold(op => op.op === 'get' && op.key === f.storageKey);
    const remove = holdFirstDelete(f);
    f.host.start();
    await read.arrived;
    // Start cleanup late enough that D_start precedes its D_clean.
    f.clock.advance(10_000);
    read.release();
    await remove.arrived;
    f.clock.advance(10_000);
    const a = f.host.snapshot();
    const classify = f.file.holdNext('text');
    const successor = f.host.restart();
    const b = f.host.snapshot();
    remove.fail();
    await classify.arrived;
    const late = f.subs.rounds.find(s => s.outcome?.obligation === 'incomplete');
    f.clock.advance(MARKER_MS);
    const failed = f.host.snapshot();
    classify.release();

    expectFailure(a);
    expect(a.outcome).toMatchObject({ result: 'pending' });
    expect(a.outcome?.obligation).toBeUndefined();
    expect(late).toMatchObject({ state: 'starting', outcome: { id: b.outcome?.id, obligation: 'incomplete' } });
    expect(b).toMatchObject({ state: 'starting', outcome: { data: { predecessor: a.outcome?.id } } });
    expect(b.outcome?.id).not.toBe(a.outcome?.id);
    await successor;
    expect(failed).toMatchObject({ state: 'startFailed', outcome: { id: b.outcome?.id, obligation: 'incomplete' } });
  });

  it('T8_c_pendingAttachment', async () => {
    const f = createTestHost({ markerBytes: RUN });
    const a = await failureWithObligation(f);
    const remove = holdFirstDelete(f);
    const successor = f.host.restart();
    await remove.arrived;
    const b = f.host.snapshot();
    remove.release();

    expect(b).toMatchObject({
      state: 'cleaning',
      outcome: { data: { predecessor: a.outcome?.id }, result: 'pending', obligation: 'incomplete', request: { tag: { kind: 'startup' } } },
    });
    expect(b.outcome?.request?.seq).toBeGreaterThan(a.outcome!.request!.seq);
    await successor;
    expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', outcome: { id: b.outcome?.id, result: 'clean' } });
    expect(f.host.snapshot().outcome?.obligation).toBeUndefined();
    expect(f.host.canAdmit()).toBe(true);
  });

  it('G104_expiredFlight', async () => {
    const f = createTestHost({ markerBytes: RUN });
    const remove = holdFirstDelete(f);
    f.host.start();
    await remove.arrived;
    f.clock.advance(START_MS);
    const a = f.host.snapshot();
    const b = f.host.restart();
    const bId = f.host.snapshot().outcome?.id;
    f.clock.advance(START_MS);
    const bFailed = f.host.snapshot();
    const c = f.host.restart();
    const cStarting = f.host.snapshot();
    const cJoined = f.host.restart();
    const textReads = f.file.calls.text;
    remove.release();

    expectFailure(bFailed);
    expect(bFailed.outcome).toMatchObject({ id: bId, data: { predecessor: a.outcome?.id } });
    expect(c).toBeInstanceOf(Promise);
    expect(c).not.toBe(b);
    expect(cJoined).toBe(c);
    expect(cStarting).toMatchObject({ state: 'starting', outcome: { data: { predecessor: bId } } });
    expect(cStarting.outcome?.id).not.toBe(bId);
    const decisions = f.subs.rounds.slice(f.subs.rounds.indexOf(a), f.subs.rounds.indexOf(cStarting) + 1);
    expect(decisions.map(s => [s.state, s.outcome?.id])).toEqual([
      ['startFailed', a.outcome?.id], ['starting', bId], ['startFailed', bId], ['starting', cStarting.outcome?.id],
    ]);
    expect(textReads).toBe(1);
    await expect(b).resolves.toBeUndefined();
    await expect(c).resolves.toBeUndefined();
    expect(f.host.snapshot()).toMatchObject({ state: 'signedOut', outcome: { id: cStarting.outcome?.id } });
  });

  it('T8_d_finalSuccessor', async () => {
    const f = createTestHost({ markerBytes: RUN });
    const a = await failureWithObligation(f);
    f.file.failText(1);
    await f.host.restart();
    const b = f.host.snapshot();
    f.file.failText(1);
    await f.host.restart();
    const c = f.host.snapshot();

    expectFailure(b);
    expectFailure(c);
    expect(b.outcome?.data?.predecessor).toBe(a.outcome?.id);
    expect(c.outcome?.data?.predecessor).toBe(b.outcome?.id);
    expect(c.outcome?.obligation).toBe('incomplete');
    await f.host.restart();
    const d = f.host.snapshot();
    expect(d).toMatchObject({
      state: 'signedOut', startupMarker: RUN,
      outcome: { data: { predecessor: c.outcome?.id, startupMarker: RUN }, result: 'clean', notice: null },
    });
    expect(new Set([a.outcome?.id, b.outcome?.id, c.outcome?.id, d.outcome?.id]).size).toBe(4);
    expect(d.outcome?.obligation).toBeUndefined();
    expect(f.host.canAdmit()).toBe(true);
    expect(f.file.bytes()).toBe(NEUTRAL);
    f.assertClean();
  });

  it.each([
    ['T19_signedOutReturn', 'signedOut'],
    ['T19_signedInReturn', 'signedIn'],
    ['T19_signingOutReturn', 'signingOut'],
    ['T19_initialStartingReturn', 'starting'],
  ] as const)('%s', async (_id, state) => {
    const f = createTestHost({ markerBytes: VERIFIED });
    let snapshot = f.host.snapshot;
    let restart = f.host.restart;
    if (state === 'signedIn') {
      await f.toSignedIn();
    } else if (state === 'signedOut') {
      f.host.start();
      await f.subs.next(s => s.state === 'signedOut');
    } else if (state === 'signingOut') {
      // Public sign-out is introduced in Task 7. Establish its state on the real core.
      const direct = directFixture(f);
      await f.raw.setItem(f.storageKey, sessionJson());
      await new Promise<void>(resolve => {
        direct.core.subscribe(() => { if (direct.core.state === 'signedIn') resolve(); });
        direct.start();
      });
      direct.core.endOwner(() => {
        const record = direct.core.current!;
        direct.core.dropOwner(record);
        direct.core.leaving = record;
        direct.core.current = null;
        direct.core.state = 'signingOut';
      });
      snapshot = direct.core.snapshot;
      restart = direct.restart;
    } else {
      f.host.start();
    }

    const before = snapshot();
    expect(before.state).toBe(state);
    expect(restart()).toBeUndefined();
    expect(snapshot()).toBe(before);

    const failed = createTestHost({ markerBytes: VERIFIED });
    failed.clock.throwOnNextSetTimeout();
    failed.host.start();
    const accepted = failed.host.restart();
    expect(accepted).toBeInstanceOf(Promise);
    expect(failed.host.restart()).toBe(accepted);
    await expect(accepted).resolves.toBeUndefined();
    expect(failed.host.snapshot().state).toBe('signedOut');
    f.host.dispose();
  });

  it('T19_joinWhileCleaning', async () => {
    const f = createTestHost({ markerBytes: VERIFIED });
    f.clock.throwOnNextSetTimeout();
    f.host.start();
    const remove = holdFirstDelete(f);
    const accepted = f.host.restart();
    await remove.arrived;
    const joined = f.host.restart();
    let fulfilled = false;
    void joined?.then(() => { fulfilled = true; });
    await settle(); // A joined caller cannot finish while the cleanup is held.
    const stillPending = !fulfilled;
    remove.release();

    expect(accepted).toBeInstanceOf(Promise);
    expect(joined).toBe(accepted);
    expect(stillPending).toBe(true);
    await expect(joined).resolves.toBeUndefined();
    expect(f.host.snapshot().state).toBe('signedOut');
  });

  it('PG20_restartGuard', async () => {
    const f = createTestHost({ markerBytes: VERIFIED });
    const { core, start, restart } = directFixture(f);
    f.clock.throwOnNextSetTimeout();
    start();
    const generation = core.startGen;
    const original = core.snapshot();
    let nested: ReturnType<typeof restart>;
    let inTrap: Snapshot | undefined;
    core.postOutcome(new Proxy(POST, {
      ownKeys(target) {
        nested = restart();
        inTrap = core.snapshot();
        return Reflect.ownKeys(target);
      },
    }));
    expect(nested!).toBeUndefined();
    expect(inTrap).toBe(original);
    expect(core.startGen).toBe(generation);
    expect(f.file.calls).toEqual({ getFile: 0, text: 0, write: 0, exists: 0 });

    const successor = restart();
    expect(successor).toBeInstanceOf(Promise);
    expect(core.snapshot().outcome).toMatchObject({ kind: 'startup', data: { predecessor: original.outcome?.id } });
    await successor;
    expect(core.snapshot().state).toBe('signedOut');
  });

  it('PG17_recordBeforeSuccessor', async () => {
    const f = createTestHost({ markerBytes: RUN });
    const marker = f.marker;
    const submissions: Pick<HostCore, 'pinned' | 'mustNormalize'>[] = [];
    const wrapped = {
      ...marker,
      classify() {
        submissions.push({ pinned: core.pinned, mustNormalize: core.mustNormalize });
        return marker.classify().then(async classification => {
          await new Promise<void>(resolve => setImmediate(resolve));
          return classification;
        });
      },
    };
    const { core, start, restart, rounds } = directFixture(f, wrapped);
    const firstRead = f.file.holdNext('text');
    start();
    await firstRead.arrived;
    f.clock.advance(MARKER_MS);
    const a = core.snapshot().outcome?.id;
    const interveningWrite = marker.write(NEUTRAL);
    const successor = restart();
    firstRead.release();
    await interveningWrite;
    await successor;

    expect(submissions).toEqual([
      { pinned: 'unknown', mustNormalize: false },
      { pinned: { value: RUN }, mustNormalize: true },
    ]);
    expect(rounds.find(s => s.startupMarker === RUN)).toMatchObject({
      state: 'starting', outcome: { data: { predecessor: a, startupMarker: RUN } },
    });
    expect(rounds.find(s => s.startupMarker === RUN)?.outcome?.request).toBeUndefined();
    expect(core.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: RUN });
    expect(f.file.calls.write).toBe(2);
  });

  it.each([
    ['PG43_remaining', 7_000, 13_000],
    ['PG43_expired', 25_000, 0],
  ])('%s', async (_id, spent, remaining) => {
    const f = createTestHost({ markerBytes: VERIFIED });
    const arm = jest.spyOn(f.clock.clock, 'setTimeout');
    const classify = jest.spyOn(f.marker, 'classify');
    const order: [string, string][] = [];
    let successor: ReturnType<Fixture['host']['restart']>;
    f.host.subscribe(() => {
      const s = f.host.snapshot();
      order.push(['first', s.state]);
      if (isFailed(s) && successor === undefined) successor = f.host.restart();
    });
    f.host.subscribe(() => {
      const s = f.host.snapshot();
      order.push(['second', s.state]);
      if (order.length === 2) f.clock.advance(spent);
    });
    f.clock.throwOnNextSetTimeout();
    f.host.start();
    expect(successor!).toBeInstanceOf(Promise);
    expect(order.slice(0, 4)).toEqual([
      ['first', 'startFailed'], ['second', 'startFailed'],
      ['first', remaining ? 'starting' : 'startFailed'], ['second', remaining ? 'starting' : 'startFailed'],
    ]);
    if (remaining) {
      expect(arm.mock.calls[1]?.[1]).toBe(remaining);
      f.clock.advance(remaining - 1);
      expect(f.host.snapshot().state).toBe('starting');
      f.clock.advance(1);
      expect(f.clock.clock.now()).toBe(START_MS);
    } else {
      expect(arm).toHaveBeenCalledTimes(1);
    }
    expectFailure(f.host.snapshot());
    expect(classify).not.toHaveBeenCalled();
    expect(f.probe.log).toEqual([]);
    await expect(successor!).resolves.toBeUndefined();

    const immediate = createTestHost();
    immediate.clock.throwOnNextSetTimeout();
    immediate.host.start();
    const retry = immediate.host.restart();
    expect(retry).toBeInstanceOf(Promise);
    expect(immediate.host.snapshot().state).toBe('starting');
    await retry;
    expect(immediate.host.snapshot().state).toBe('signedOut');
  });

  it('SA1_deferredRestartAfterDispose', async () => {
    for (const disposes of [true, false]) {
      const f = createTestHost({ markerBytes: VERIFIED });
      const { core, start, restart } = directFixture(f);
      const commit = jest.spyOn(core, 'commit');
      const observed: Snapshot[] = [];
      let retry: ReturnType<typeof restart>;
      core.subscribe(() => {
        if (isFailed(core.snapshot()) && retry === undefined) {
          if (disposes) core.dispose();
          retry = restart();
        }
      });
      core.subscribe(() => { observed.push(core.snapshot()); });
      f.clock.throwOnNextSetTimeout();
      start();

      expect(retry!).toBeInstanceOf(Promise);
      await expect(retry!).resolves.toBeUndefined();
      expect(observed[0]?.state).toBe('startFailed');
      if (disposes) {
        expect(core.startGen).toBe(2); // One start generation and its disposal.
        expect(commit).toHaveBeenCalledTimes(2); // The start transition and its timer-arming failure.
        expect(observed.map(s => s.state)).toEqual(['startFailed']);
        expect(core.snapshot()).toBe(observed[0]);
        expect(f.file.calls.getFile).toBe(0);
        expect(f.probe.log).toEqual([]);
      } else {
        expect(observed[1]?.state).toBe('starting');
        expect(core.snapshot().state).toBe('signedOut');
      }
    }
  });
});
