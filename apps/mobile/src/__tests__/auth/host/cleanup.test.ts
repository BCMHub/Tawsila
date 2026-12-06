import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createCleanupQueue } from '../../../features/auth/host/cleanup';
import { createHostCore } from '../../../features/auth/host/state';
import type { CleanupRequest, Snapshot } from '../../../features/auth/host/state';
import { newRecord, retire } from '../../../features/auth/host/views';
import { assertNoOpenHolds, sessionJson, settle, STORAGE_KEY } from './harness';
import { createTestHost } from './testHost';

const OUTCOME_ID = 'cleanup-run';
const TAG = { kind: 'signout', run: OUTCOME_ID } as const;
const KEYS = [STORAGE_KEY, `${STORAGE_KEY}-user`, `${STORAGE_KEY}-code-verifier`, `${STORAGE_KEY}-flows-code-verifier`];
const RUN_CALLS = [
  ...KEYS.map(key => ({ op: 'removeItem', key })),
  ...KEYS.map(key => ({ op: 'getItem', key })),
];
const REFUSED = new TypeError('cleanup refused');
const noop = () => undefined;

function setup() {
  const fixture = createTestHost();
  const core = createHostCore(fixture.deps);
  const queue = createCleanupQueue({
    core,
    raw: fixture.probe.adapter,
    storageKey: fixture.storageKey,
    clock: fixture.clock.clock,
  });
  core.onDispose(queue.onDispose);
  core.commit(() => {
    core.state = 'signedOut';
    core.post({ id: OUTCOME_ID, kind: 'signout', seq: 0, notice: null, canRetry: false });
  });
  const rounds: Snapshot[] = [];
  core.subscribe(() => { rounds.push(core.snapshot()); });
  return {
    ...fixture,
    core,
    queue,
    rounds,
    enqueue: () => queue.enqueue(TAG, OUTCOME_ID),
    reserve: () => queue.reserve(TAG, OUTCOME_ID),
    calls: () => fixture.probe.log.map(({ op, key }) => ({ op, key })),
  };
}

type Fixture = ReturnType<typeof setup>;
type Path = 'ordinary' | 'reserved';

function register(fixture: Fixture, path: Path, drain: Promise<void> | null = null): CleanupRequest {
  if (path === 'ordinary') return fixture.enqueue();
  const res = fixture.reserve();
  fixture.queue.runReserved(res, drain, noop);
  return res.request;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function status(promise: Promise<unknown>) {
  return Promise.race([promise.then(() => 'settled'), settle().then(() => 'pending')]);
}

function holdDelete(fixture: Fixture) {
  return fixture.native.hold(op => op.op === 'delete' && op.key === STORAGE_KEY);
}

function holdFinalRead(fixture: Fixture) {
  return fixture.native.hold(op => op.op === 'get' && op.key === KEYS[3]);
}

function results(rounds: Snapshot[]) {
  return rounds.map(round => round.outcome?.result);
}

describe('cleanup', () => {
  afterEach(assertNoOpenHolds);

  test('T3_orphanChunks', async () => {
    const fixture = setup();
    for (const key of KEYS) {
      fixture.native.map.set(`${key}.chunk.0.3`, 'orphan in bank 0');
      fixture.native.map.set(`${key}.chunk.1.127`, 'orphan in bank 1');
    }
    const request = fixture.enqueue();
    await expect(request.result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual(RUN_CALLS);
    fixture.assertClean();
  });

  test('T3_deleteRejectsReadNull', async () => {
    const fixture = setup();
    fixture.native.rejectNext(op => op.op === 'delete' && op.key === STORAGE_KEY);
    const request = fixture.enqueue();
    await expect(request.result).resolves.toBe('incomplete');
    expect(fixture.calls()).toEqual(RUN_CALLS);
    expect(fixture.native.log).toContainEqual(expect.objectContaining({ op: 'get', key: STORAGE_KEY }));
    fixture.assertClean();

    await expect(fixture.enqueue().result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual([...RUN_CALLS, ...RUN_CALLS]);
  });

  test('T3_forwardedWrite', async () => {
    const fixture = setup();
    const { core, probe, factory, native } = fixture;
    const record = newRecord(core, probe.adapter, factory.newAuthClient);
    const hold = native.hold(op => op.op === 'set' && op.key === STORAGE_KEY);
    const write = record.view.setItem(STORAGE_KEY, sessionJson());
    retire(core, record);
    const request = fixture.enqueue();
    const writeStatus = await status(Promise.resolve(write));
    const requestStatus = await status(request.result);
    const manifestDeleteWhileWriting = native.log.some(op => op.op === 'delete' && op.key === STORAGE_KEY);
    hold.release();
    await write;
    await expect(request.result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual([{ op: 'setItem', key: STORAGE_KEY }, ...RUN_CALLS]);
    expect(writeStatus).toBe('pending');
    expect(requestStatus).toBe('pending');
    expect(manifestDeleteWhileWriting).toBe(false);
    expect(native.log.findIndex(op => op.op === 'set' && op.key === STORAGE_KEY))
      .toBeLessThan(native.log.findIndex(op => op.op === 'delete' && op.key === STORAGE_KEY));
    fixture.assertClean();
  });

  test.each([
    ['G91_stageAttach', 'stage'],
    ['G91_armTimer', 'arm'],
  ] as const)('%s', async (_id, fault) => {
    const fixture = setup();
    const { core, queue, clock, rounds } = fixture;
    const before = core.snapshot();
    const tail = queue.tail();
    const timers = clock.pending();
    if (fault === 'stage') {
      jest.spyOn(core, 'stageAttach').mockImplementationOnce(() => { throw new Error('stage: attach'); });
    } else {
      clock.throwOnNextSetTimeout();
    }

    expect(fixture.enqueue).toThrow(new Error(fault === 'stage' ? 'stage: attach' : 'clock: setTimeout'));
    await settle();
    expect(fixture.calls()).toEqual([]);
    expect(core.snapshot()).toBe(before);
    expect(queue.tail()).toBe(tail);
    expect(rounds).toEqual([]);
    expect(clock.pending()).toBe(timers);
    // A real committed attachment would publish, and a leaked staged entry could still be committed.
    core.publish(core.nextSeq, 'deadline', 'incomplete');
    core.commitAttach(core.nextSeq);
    expect(core.snapshot()).toBe(before);

    const accepted = fixture.enqueue();
    expect(rounds.at(-1)?.outcome).toMatchObject({ request: { seq: accepted.seq, tag: TAG }, result: 'pending' });
    await expect(accepted.result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual(RUN_CALLS);
  });

  test('G91_deadline', async () => {
    const fixture = setup();
    const hold = holdDelete(fixture);
    const request = fixture.enqueue();
    let beforeDeadline: Snapshot;
    let atDeadline: Snapshot;
    try {
      await hold.arrived;
      fixture.clock.advance(14_999);
      beforeDeadline = fixture.core.snapshot();
      fixture.clock.advance(1);
      atDeadline = fixture.core.snapshot();
    } finally {
      hold.release();
    }
    expect(beforeDeadline!.outcome?.result).toBe('pending');
    expect(atDeadline!.outcome?.result).toBe('incomplete');
    await expect(request.result).resolves.toBe('clean');
    expect(results(fixture.rounds)).toEqual(['pending', 'incomplete', 'clean']);
  });

  test.each([
    ['PG21_absoluteTimer', 'ordinary', false, 3_000],
    ['PG21_absoluteLate', 'ordinary', true, 3_000],
    ['PG13_absoluteTimer', 'reserved', false, 10_000],
    ['PG13_absoluteLate', 'reserved', true, 10_000],
  ] as const)('%s', async (_id, path, late, elapsed) => {
    const fixture = setup();
    const { core, queue, clock, rounds } = fixture;
    let request: CleanupRequest;
    if (path === 'reserved') {
      const res = fixture.reserve();
      clock.advance(elapsed);
      queue.runReserved(res, null, noop);
      request = res.request;
    } else {
      const stage = core.stageAttach;
      jest.spyOn(core, 'stageAttach').mockImplementationOnce(attachment => {
        const undo = stage(attachment);
        clock.advance(elapsed);
        return undo;
      });
      request = fixture.enqueue();
    }

    clock.delayTimers(late);
    clock.advance(15_000 - elapsed - 1);
    expect(results(rounds)).toEqual(['pending']);
    expect(clock.pending()).toBe(1);
    clock.advance(1);
    const beforeCompletion = results(rounds);
    await expect(request.result).resolves.toBe('clean');
    expect(beforeCompletion).toEqual(late ? ['pending'] : ['pending', 'incomplete']);
    expect(results(rounds)).toEqual(['pending', 'incomplete', 'clean']);
  });

  test('T5_fifoAndObligation', async () => {
    const fixture = setup();
    const { core, clock, rounds } = fixture;
    const firstDelete = holdDelete(fixture);
    const first = fixture.enqueue();
    // The second hold distinguishes the first run's entire eight calls from the next run.
    const secondDelete = holdDelete(fixture);
    const publication = jest.spyOn(core, 'publish');
    const second = fixture.enqueue();
    let beforeSecondDeadline: Snapshot;
    let afterSecondDeadline: Snapshot;
    let afterFirst: Snapshot;
    let canAdmitAfterFirst: boolean;
    let callsWhenSecondStarts: ReturnType<Fixture['calls']>;
    try {
      await firstDelete.arrived;
      expect(fixture.calls()).toEqual(RUN_CALLS.slice(0, 1));
      expect(core.mustClean).toBeNull();
      clock.advance(15_000);
      beforeSecondDeadline = rounds.at(-2)!;
      afterSecondDeadline = core.snapshot();
      firstDelete.release();
      await expect(first.result).resolves.toBe('clean');
      await secondDelete.arrived;
      afterFirst = core.snapshot();
      canAdmitAfterFirst = core.canAdmit();
      callsWhenSecondStarts = fixture.calls();
    } finally {
      firstDelete.release();
      secondDelete.release();
    }
    expect(publication.mock.calls.slice(0, 2)).toEqual([
      [first.seq, 'deadline', 'incomplete'], [second.seq, 'deadline', 'incomplete'],
    ]);
    expect(beforeSecondDeadline!.outcome).toMatchObject({
      request: { seq: second.seq }, result: 'pending', obligation: 'incomplete',
    });
    expect(afterSecondDeadline!.outcome).toMatchObject({
      request: { seq: second.seq }, result: 'incomplete', obligation: 'incomplete',
    });
    expect(afterFirst!).toBe(afterSecondDeadline!);
    expect(canAdmitAfterFirst!).toBe(false);
    expect(callsWhenSecondStarts!).toEqual([...RUN_CALLS, RUN_CALLS[0]]);
    await expect(second.result).resolves.toBe('clean');
    expect(core.snapshot().outcome?.result).toBe('clean');
    expect(core.snapshot().outcome?.obligation).toBeUndefined();
    expect(core.canAdmit()).toBe(true);
  });

  test('PG10_obsoleteDeadline', async () => {
    const fixture = setup();
    const { core, rounds } = fixture;
    const first = fixture.enqueue();
    const second = fixture.enqueue();
    await expect(second.result).resolves.toBe('clean');
    const before = core.snapshot();
    const count = rounds.length;
    core.publish(first.seq, 'deadline', 'incomplete');
    expect(core.snapshot()).toBe(before);
    expect(core.canAdmit()).toBe(true);
    expect(rounds).toHaveLength(count);

    const third = fixture.enqueue();
    const attached = core.snapshot();
    core.publish(third.seq, 'deadline', 'incomplete');
    expect(core.snapshot()).not.toBe(attached);
    expect(core.snapshot().outcome?.obligation).toBe('incomplete');
    expect(core.canAdmit()).toBe(false);
    await expect(third.result).resolves.toBe('clean');
  });

  test('PG7_reservedRequest', async () => {
    const fixture = setup();
    const { core, queue } = fixture;
    const reserved = jest.spyOn(queue, 'reserve');
    const request = register(fixture, 'reserved');
    const reservation = reserved.mock.results.find(entry => entry.type === 'return')?.value;
    const { result } = request;
    expect(core.snapshot().outcome).toMatchObject({ request: { seq: request.seq, tag: TAG }, result: 'pending' });
    expect(request).toBe(reservation?.request);
    expect(result).toBe(reservation?.request.result);
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(request.tag)).toBe(true);
    await expect(result).resolves.toBe('clean');
    expect(core.snapshot().outcome?.request).toEqual({ seq: reservation?.seq, tag: TAG });
    expect(core.snapshot().outcome?.result).toBe('clean');
  });

  test.each([
    ['SA17_settleDisposed_prevFirst', true],
    ['SA17_settleDisposed_drainFirst', false],
  ] as const)('%s', async (_id, prevFirst) => {
    const fixture = setup();
    const { core, queue, clock, rounds } = fixture;
    const previous = fixture.reserve();
    const res = fixture.reserve();
    const barrier = queue.tail();
    const drain = deferred();
    const before = core.snapshot();
    core.dispose();
    queue.settleDisposed(res, drain.promise);

    await expect(status(res.request.result)).resolves.toBe('pending');
    await expect(status(barrier)).resolves.toBe('pending');
    const releasePrev = () => queue.settleDisposed(previous, null);
    const [releaseFirst, releaseSecond] = prevFirst ? [releasePrev, drain.resolve] : [drain.resolve, releasePrev];
    releaseFirst();
    await expect(status(res.request.result)).resolves.toBe('pending');
    await expect(status(barrier)).resolves.toBe('pending');
    releaseSecond();
    await expect(res.request.result).resolves.toBe('incomplete');
    await expect(barrier).resolves.toBeUndefined();
    expect(fixture.calls()).toEqual([]);
    expect(clock.pending()).toBe(0);
    expect(core.snapshot()).toBe(before);
    expect(rounds).toEqual([]);

    const live = setup();
    const accepted = register(live, 'reserved');
    expect(live.clock.pending()).toBe(1);
    expect(results(live.rounds)).toEqual(['pending']);
    await expect(accepted.result).resolves.toBe('clean');
    expect(live.calls()).toEqual(RUN_CALLS);
  });

  test('G108_fallbackWaits', async () => {
    const fixture = setup();
    const { core, queue, rounds } = fixture;
    const firstDelete = holdDelete(fixture);
    const first = fixture.enqueue();
    const res = fixture.reserve();
    const barrier = queue.tail();
    const drain = deferred();
    let lastRead: ReturnType<typeof holdFinalRead> | undefined;
    let resultBeforeRead: string;
    let tailBeforeRead: string;
    let callsWhileReading: number;
    let sentinel: CleanupRequest;
    try {
      await firstDelete.arrived;
      expect(res.prev).not.toBe(barrier);
      expect(barrier).toBe(queue.tail());
      queue.fallback(res, drain.promise, noop);
      expect(core.snapshot().outcome).toMatchObject({
        request: { seq: res.seq, tag: TAG }, result: 'incomplete', obligation: 'incomplete',
      });
      const beforeRetry = fixture.probe.mark();
      sentinel = fixture.enqueue();
      await settle();
      expect(fixture.probe.since(beforeRetry)).toHaveLength(0);
      firstDelete.release();
      await first.result;
      await settle();
      expect(fixture.calls()).toEqual(RUN_CALLS);
      lastRead = holdFinalRead(fixture);
      drain.resolve();
      await lastRead.arrived;
      resultBeforeRead = await status(res.request.result);
      tailBeforeRead = await status(barrier);
      callsWhileReading = fixture.probe.log.length;
    } finally {
      firstDelete.release();
      drain.resolve();
      lastRead?.release();
    }
    expect(resultBeforeRead!).toBe('pending');
    expect(tailBeforeRead!).toBe('pending');
    expect(callsWhileReading!).toBe(16);
    await expect(res.request.result).resolves.toBe('incomplete');
    await expect(barrier).resolves.toBeUndefined();
    await expect(sentinel!.result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual([...RUN_CALLS, ...RUN_CALLS, ...RUN_CALLS]);
    expect(rounds.some(round => round.outcome?.result === 'incomplete')).toBe(true);
  });

  test('G100_fallbackFirstThrow', async () => {
    const fixture = setup();
    const res = fixture.reserve();
    const barrier = fixture.queue.tail();
    fixture.probe.throwSyncNext(op => op.op === 'removeItem' && op.key === STORAGE_KEY);
    fixture.queue.fallback(res, Promise.resolve(), noop);
    const next = fixture.enqueue();
    await expect(status(res.request.result)).resolves.toBe('settled');
    await expect(res.request.result).resolves.toBe('incomplete');
    await expect(barrier).resolves.toBeUndefined();
    await expect(next.result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual([RUN_CALLS[0], ...RUN_CALLS]);
  });

  test('SA12_fallbackNoSecondDeadline', async () => {
    const fixture = setup();
    const res = fixture.reserve();
    const drain = deferred();
    const publish = jest.spyOn(fixture.core, 'publish');
    fixture.queue.fallback(res, drain.promise, noop);
    expect(results(fixture.rounds)).toEqual(['incomplete']);
    fixture.clock.advance(15_000);
    drain.resolve();
    await expect(res.request.result).resolves.toBe('incomplete');
    expect(publish.mock.calls).toEqual([[res.seq, 'completion', 'incomplete']]);
    expect(results(fixture.rounds)).toEqual(['incomplete', 'incomplete']);
  });

  test('PG18_fallbackSubmitsWithoutAwaiting', async () => {
    const fixture = setup();
    const first = holdDelete(fixture);
    const res = fixture.reserve();
    fixture.probe.throwSyncNext(op => op.op === 'removeItem' && op.key === KEYS[1]);
    fixture.queue.fallback(res, Promise.resolve(), noop);
    let next: CleanupRequest;
    try {
      await first.arrived;
      expect(fixture.calls()).toEqual(RUN_CALLS.slice(0, 2));
      next = fixture.enqueue();
      await settle();
      expect(fixture.calls()).toEqual(RUN_CALLS.slice(0, 2));
      await expect(status(res.request.result)).resolves.toBe('pending');
    } finally {
      first.release();
    }
    await expect(res.request.result).resolves.toBe('incomplete');
    await expect(next!.result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual([...RUN_CALLS.slice(0, 2), ...RUN_CALLS]);
  });

  test('PG15_fallbackDisposal', async () => {
    for (const dispose of [true, false]) {
      const fixture = setup();
      const first = holdDelete(fixture);
      const res = fixture.reserve();
      const barrier = fixture.queue.tail();
      const publish = jest.spyOn(fixture.core, 'publish');
      fixture.queue.fallback(res, null, noop);
      const next = fixture.enqueue();
      let before: Snapshot;
      try {
        await first.arrived;
        before = fixture.core.snapshot();
        if (dispose) fixture.core.dispose();
        await expect(status(res.request.result)).resolves.toBe('pending');
        await expect(status(barrier)).resolves.toBe('pending');
        expect(fixture.calls()).toEqual(RUN_CALLS);
      } finally {
        first.release();
      }
      await expect(res.request.result).resolves.toBe('incomplete');
      await expect(barrier).resolves.toBeUndefined();
      await expect(next.result).resolves.toBe(dispose ? 'incomplete' : 'clean');
      if (dispose) {
        expect(fixture.core.snapshot()).toBe(before!);
        expect(publish).not.toHaveBeenCalled();
        expect(fixture.calls()).toEqual(RUN_CALLS);
      } else {
        expect(fixture.core.snapshot()).not.toBe(before!);
        expect(fixture.calls()).toEqual([...RUN_CALLS, ...RUN_CALLS]);
        expect(fixture.rounds).toHaveLength(4);
      }
    }
  });

  test('G110_stopSubmissions', async () => {
    for (const dispose of [true, false]) {
      const fixture = setup();
      const hold = holdDelete(fixture);
      const first = fixture.enqueue();
      const second = fixture.enqueue();
      try {
        await hold.arrived;
        if (dispose) fixture.core.dispose();
      } finally {
        hold.release();
      }
      await first.result;
      await second.result;
      expect(fixture.calls()).toEqual(dispose ? RUN_CALLS.slice(0, 1) : [...RUN_CALLS, ...RUN_CALLS]);
      await expect(first.result).resolves.toBe(dispose ? 'incomplete' : 'clean');
      await expect(second.result).resolves.toBe(dispose ? 'incomplete' : 'clean');
    }
  });

  test('G110_timers', async () => {
    const fixture = setup();
    const hold = holdDelete(fixture);
    const first = fixture.enqueue();
    const second = fixture.enqueue();
    let armed: number;
    let afterDispose: number;
    const publish = jest.spyOn(fixture.core, 'publish');
    try {
      await hold.arrived;
      armed = fixture.clock.pending();
      fixture.core.dispose();
      afterDispose = fixture.clock.pending();
      fixture.clock.advance(15_001);
    } finally {
      hold.release();
    }
    expect(armed!).toBe(2);
    expect(afterDispose!).toBe(0);
    expect(publish).not.toHaveBeenCalled();
    await expect(first.result).resolves.toBe('incomplete');
    await expect(second.result).resolves.toBe('incomplete');
    const live = setup();
    await expect(live.enqueue().result).resolves.toBe('clean');
    expect(results(live.rounds)).toEqual(['pending', 'clean']);
  });

  test.each([
    ['SA4_ordinaryReturns', 'ordinary', false],
    ['SA4_ordinaryThrows', 'ordinary', true],
    ['SA4_reservedReturns', 'reserved', false],
    ['SA4_reservedThrows', 'reserved', true],
  ] as const)('%s', async (_id, path, throws) => {
    const fixture = setup();
    const { core, queue, clock, rounds } = fixture;
    const before = core.snapshot();
    const timers = clock.pending();
    const arm = clock.clock.setTimeout;
    const commitAttach = jest.spyOn(core, 'commitAttach');
    const stageAttach = core.stageAttach;
    const undo = jest.fn<() => void>();
    jest.spyOn(core, 'stageAttach').mockImplementationOnce(attachment => {
      undo.mockImplementation(stageAttach(attachment));
      return undo;
    });
    jest.spyOn(clock.clock, 'setTimeout').mockImplementationOnce((fn, ms) => {
      core.dispose();
      if (throws) throw new Error('arming after disposal');
      return arm(fn, ms);
    });

    if (path === 'ordinary') {
      const tail = queue.tail();
      expect(fixture.enqueue).toThrow(REFUSED);
      expect(queue.tail()).toBe(tail);
    } else {
      const prev = fixture.reserve();
      const res = fixture.reserve();
      const barrier = queue.tail();
      const drain = deferred();
      const onRegistered = jest.fn();
      expect(() => queue.runReserved(res, drain.promise, onRegistered)).not.toThrow();
      expect(commitAttach).not.toHaveBeenCalled();
      expect(onRegistered).toHaveBeenCalledTimes(1);
      await expect(status(res.request.result)).resolves.toBe('pending');
      await expect(status(barrier)).resolves.toBe('pending');
      drain.resolve();
      await expect(status(res.request.result)).resolves.toBe('pending');
      await expect(status(barrier)).resolves.toBe('pending');
      queue.settleDisposed(prev, null);
      await expect(res.request.result).resolves.toBe('incomplete');
      await expect(barrier).resolves.toBeUndefined();
    }
    await settle();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(commitAttach).not.toHaveBeenCalled();
    expect(core.snapshot()).toBe(before);
    expect(fixture.calls()).toEqual([]);
    expect(rounds).toEqual([]);
    expect(clock.pending()).toBe(timers);

    const live = setup();
    const request = register(live, path);
    expect(live.clock.pending()).toBe(1);
    expect(results(live.rounds)).toEqual(['pending']);
    await expect(request.result).resolves.toBe('clean');
    expect(live.calls()).toEqual(RUN_CALLS);
  });

  test('PG38_registering', async () => {
    const fixture = setup();
    const { core, clock } = fixture;
    // Isolate the registration guard from PG41.
    jest.spyOn(core, 'callClock').mockImplementation(fn => fn());
    const publish = jest.spyOn(core, 'publish');
    const arm = clock.clock.setTimeout;
    let nestedRequest: CleanupRequest | undefined;
    let refusal: unknown;
    let seqDuringArm: number | undefined;
    jest.spyOn(clock.clock, 'setTimeout').mockImplementationOnce((fn, ms) => {
      try {
        nestedRequest = fixture.enqueue();
      } catch (error) {
        refusal = error;
      }
      seqDuringArm = core.nextSeq;
      return arm(fn, ms);
    });
    const outer = fixture.enqueue();
    await outer.result;
    expect(publish.mock.calls.map(([seq]) => seq)).toEqual([outer.seq]);
    expect(refusal).toEqual(REFUSED);
    expect(refusal).toBeInstanceOf(TypeError);
    expect(nestedRequest).toBeUndefined();
    expect(seqDuringArm).toBe(outer.seq);
    expect(fixture.calls()).toEqual(RUN_CALLS);

    const later = fixture.enqueue();
    expect(later.seq).toBe(outer.seq + 1);
    await expect(later.result).resolves.toBe('clean');
    expect(publish.mock.calls.map(([seq]) => seq)).toEqual([outer.seq, later.seq]);
    expect(fixture.calls()).toEqual([...RUN_CALLS, ...RUN_CALLS]);
  });

  test.each([
    ['PG41_reserveDuringNow', 'now', 'reserved'],
    ['PG41_reserveDuringArm', 'setTimeout', 'reserved'],
    ['PG41_enqueueDuringClear', 'clearTimeout', 'ordinary'],
    ['PG41_reserveDuringClear', 'clearTimeout', 'reserved'],
  ] as const)('%s', async (_id, method, nested) => {
    const fixture = setup();
    const { core, queue, clock } = fixture;
    const inner = nested === 'reserved' ? fixture.reserve : fixture.enqueue;
    let refusal: unknown;
    let clockDepth: number | undefined;
    let keptSeq = false;
    let keptTail = false;
    let keptSnapshot = false;
    function reenter() {
      const seq = core.nextSeq;
      const tail = queue.tail();
      const snapshot = core.snapshot();
      clockDepth = core.inClock;
      try {
        inner();
      } catch (error) {
        refusal = error;
      }
      keptSeq = core.nextSeq === seq;
      keptTail = queue.tail() === tail;
      keptSnapshot = core.snapshot() === snapshot;
    }
    if (method === 'now') {
      const now = clock.clock.now;
      jest.spyOn(clock.clock, 'now').mockImplementationOnce(() => { reenter(); return now(); });
    } else if (method === 'setTimeout') {
      const arm = clock.clock.setTimeout;
      jest.spyOn(clock.clock, 'setTimeout').mockImplementationOnce((fn, ms) => { reenter(); return arm(fn, ms); });
    } else {
      const clear = clock.clock.clearTimeout;
      jest.spyOn(clock.clock, 'clearTimeout').mockImplementationOnce(handle => { reenter(); clear(handle); });
    }
    const outer = register(fixture, 'reserved');
    await expect(outer.result).resolves.toBe('clean');
    expect(clockDepth).toBe(1);
    expect(refusal).toEqual(REFUSED);
    expect(refusal).toBeInstanceOf(TypeError);
    expect(keptSeq).toBe(true);
    expect(keptTail).toBe(true);
    expect(keptSnapshot).toBe(true);
    expect(core.inClock).toBe(0);
    expect(fixture.calls()).toEqual(RUN_CALLS);
    const later = register(fixture, nested);
    expect(later.seq).toBe(outer.seq + 1);
    await expect(later.result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual([...RUN_CALLS, ...RUN_CALLS]);
  });

  test.each([
    ['SA11_ordinarySyncRemove', 'ordinary', true],
    ['SA11_reservedSyncRemove', 'reserved', true],
    ['SA11_ordinaryRejectedRead', 'ordinary', false],
    ['SA11_reservedRejectedRead', 'reserved', false],
  ] as const)('%s', async (_id, path, sync) => {
    const fixture = setup();
    if (sync) {
      fixture.probe.throwSyncNext(op => op.op === 'removeItem' && op.key === KEYS[1]);
    } else {
      fixture.native.rejectNext(op => op.op === 'get' && op.key === KEYS[2]);
    }
    const request = register(fixture, path);
    await expect(status(request.result)).resolves.toBe('settled');
    await expect(request.result).resolves.toBe('incomplete');
    expect(fixture.calls()).toEqual(RUN_CALLS);
    if (sync) {
      expect(fixture.native.log).not.toContainEqual(expect.objectContaining({ op: 'delete', key: KEYS[1] }));
    } else {
      expect(fixture.native.log).toContainEqual(expect.objectContaining({ op: 'get', key: KEYS[2] }));
    }

    await expect(fixture.enqueue().result).resolves.toBe('clean');
    expect(fixture.calls()).toEqual([...RUN_CALLS, ...RUN_CALLS]);
  });

  test.each([
    ['PG15_overdueOrdinary', 'ordinary'],
    ['PG15_overdueReserved', 'reserved'],
  ] as const)('%s', async (_id, path) => {
    for (const dispose of [true, false]) {
      const fixture = setup();
      const { core, queue, clock, rounds } = fixture;
      const hold = holdFinalRead(fixture);
      const request = register(fixture, path);
      const position = queue.tail();
      const publish = jest.spyOn(core, 'publish');
      let deadline: Snapshot | undefined;
      core.subscribe(() => {
        const snapshot = core.snapshot();
        if (snapshot.outcome?.request?.seq === request.seq && snapshot.outcome.result === 'incomplete') {
          deadline = snapshot;
          if (dispose) core.dispose();
        }
      });
      try {
        await hold.arrived;
        clock.delayTimers(true);
        clock.advance(15_001);
      } finally {
        hold.release();
      }
      await request.result;
      expect(rounds).toContainEqual(expect.objectContaining({
        outcome: expect.objectContaining({ request: { seq: request.seq, tag: TAG }, result: 'incomplete' }),
      }));
      await expect(request.result).resolves.toBe(dispose ? 'incomplete' : 'clean');
      await expect(position).resolves.toBeUndefined();
      if (dispose) {
        expect(core.snapshot()).toBe(deadline);
        expect(publish.mock.calls).toEqual([[request.seq, 'deadline', 'incomplete']]);
      } else {
        expect(results(rounds)).toEqual(['pending', 'incomplete', 'clean']);
      }
      expect(fixture.calls()).toEqual(RUN_CALLS);
    }
  });

  test.each([
    ['PG15_heldReadOrdinary', 'ordinary'],
    ['PG15_heldReadReserved', 'reserved'],
  ] as const)('%s', async (_id, path) => {
    for (const dispose of [true, false]) {
      const fixture = setup();
      const hold = holdFinalRead(fixture);
      const request = register(fixture, path);
      const position = fixture.queue.tail();
      const next = fixture.enqueue();
      try {
        await hold.arrived;
        await expect(status(request.result)).resolves.toBe('pending');
        await expect(status(position)).resolves.toBe('pending');
        expect(fixture.calls()).toEqual(RUN_CALLS);
        if (dispose) fixture.core.dispose();
      } finally {
        hold.release();
      }
      await expect(request.result).resolves.toBe(dispose ? 'incomplete' : 'clean');
      await expect(position).resolves.toBeUndefined();
      await expect(next.result).resolves.toBe(dispose ? 'incomplete' : 'clean');
      expect(fixture.calls()).toEqual(dispose ? RUN_CALLS : [...RUN_CALLS, ...RUN_CALLS]);
    }
  });
});
