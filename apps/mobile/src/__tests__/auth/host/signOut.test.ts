import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createAuthHost } from '../../../features/auth/host';
import type { AuthHost } from '../../../features/auth/host';
import * as cleanupModule from '../../../features/auth/host/cleanup';
import { createSignOut } from '../../../features/auth/host/signOut';
import type { Ticket } from '../../../features/auth/host/signOut';
import * as stateModule from '../../../features/auth/host/state';
import type { CleanupRequest, Lifecycle, Reservation, Snapshot } from '../../../features/auth/host/state';
import { newRecord } from '../../../features/auth/host/views';
import { assertNoOpenHolds, sessionJson, settle, STORAGE_KEY } from './harness';
import { createTestHost } from './testHost';

const RUN = 'run';
const TAG = { kind: 'signout', run: RUN } as const;
const INPUT = { id: RUN, kind: 'signout', phase: 'requested' } as const;
const REFUSED = new TypeError('cleanup refused');
const KEYS = [STORAGE_KEY, `${STORAGE_KEY}-user`, `${STORAGE_KEY}-code-verifier`, `${STORAGE_KEY}-flows-code-verifier`];
const RUN_CALLS = [
  ...KEYS.map(key => ({ op: 'removeItem', key })),
  ...KEYS.map(key => ({ op: 'getItem', key })),
];

type Fixture = ReturnType<typeof createTestHost>;

function calls(fixture: Fixture, mark: number) {
  return fixture.probe.since(mark).map(({ op, key }) => ({ op, key }));
}

function status(promise: Promise<unknown>) {
  return Promise.race([promise.then(() => 'settled'), settle().then(() => 'pending')]);
}

function holdDelete(fixture: Fixture, key = STORAGE_KEY) {
  return fixture.native.hold(op => op.op === 'delete' && op.key === key);
}

function setupHeldWrite(fixture: Fixture) {
  const storage = fixture.factory.options.at(-1)!.storage;
  const hold = fixture.native.hold(op => op.op === 'set' && op.key === STORAGE_KEY);
  const write = storage.setItem(STORAGE_KEY, sessionJson());
  return { hold, write };
}

type Call<T> = { ok: true; value: T } | { ok: false; error: unknown };

function capture<T>(fn: () => T): Call<T> {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error };
  }
}

function valueOf<T>(call: Call<T> | undefined): T {
  expect(call).toMatchObject({ ok: true });
  return (call as { ok: true; value: T }).value;
}

// Keep the actual core and queue for tests of the public wiring and reservation boundary.
function retained(lifecycle?: Partial<Lifecycle>, direct = false) {
  const f = createTestHost({ lifecycle });
  const core = stateModule.createHostCore(f.deps);
  const queue = cleanupModule.createCleanupQueue({ core, raw: f.deps.rawStorage, storageKey: f.storageKey, clock: f.deps.clock });
  const coreFactory = jest.spyOn(stateModule, 'createHostCore').mockReturnValueOnce(core);
  const queueFactory = jest.spyOn(cleanupModule, 'createCleanupQueue').mockReturnValueOnce(queue);
  let host: AuthHost;
  try {
    host = createAuthHost(f.deps);
  } finally {
    coreFactory.mockRestore();
    queueFactory.mockRestore();
  }
  const api = direct ? createSignOut({ core, queue }) : host;
  function adopt() {
    const record = newRecord(core, f.deps.rawStorage, f.deps.newAuthClient);
    core.commit(() => {
      core.current = record;
      core.state = 'signedIn';
      core.makeOwner(record);
    });
    return record;
  }
  function issue() {
    const ticket = api.beginSignOut(INPUT);
    expect(ticket).not.toBeNull();
    return ticket!;
  }
  return { ...f, host, core, queue, api, adopt, issue };
}

function rejectDuringInspection(fn: () => void) {
  return new Proxy(INPUT, {
    ownKeys() {
      fn();
      throw new Error('test: reject inspected input');
    },
  });
}

type TagContext = {
  reenter: () => void;
  read: (key: PropertyKey) => void;
  getter: () => string;
};
type HostileTag = [id: string, stage: 'outside' | 'beforeFinish' | 'afterFinish', make: (context: TagContext) => unknown];
const hostileTags: HostileTag[] = [
  ['T3_outsideSigningOut', 'outside', context => new Proxy(TAG, {
    getOwnPropertyDescriptor(target, key) {
      context.read(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  })],
  ['T3_beforeFinish', 'beforeFinish', () => TAG],
  ['G105_wrongRun', 'afterFinish', () => ({ ...TAG, run: 'other' })],
  ['PG12_wrongKind', 'afterFinish', () => ({ ...TAG, kind: 'startup' })],
  ['T3_accessorRun', 'afterFinish', context => ({ kind: 'signout', get run() { return context.getter(); } })],
  ['T3_inheritedRun', 'afterFinish', () => Object.assign(Object.create({ run: RUN }), { kind: 'signout' })],
  ['G106_hostileTag', 'afterFinish', context => new Proxy(TAG, {
    getOwnPropertyDescriptor() {
      context.reenter();
      throw new Error('test: reject inspected tag');
    },
  })],
  ['SB13_proxyReentry', 'afterFinish', context => new Proxy(TAG, {
    getOwnPropertyDescriptor(target, key) {
      context.read(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  })],
];

describe('signOut', () => {
  afterEach(assertNoOpenHolds);

  test('T12_begin', async () => {
    const accepted = jest.fn();
    const f = createTestHost({ lifecycle: { signOutAccepted: accepted } });
    const before = f.host.snapshot();
    expect(f.host.beginSignOut(INPUT)).toBeNull();
    expect(f.host.snapshot()).toBe(before);
    await f.toSignedIn();
    const owner = f.host.ownerHandle();
    const mark = f.subs.rounds.length;
    expect(f.host.beginSignOut(INPUT)).not.toBeNull();
    expect(f.host.snapshot()).toMatchObject({ state: 'signingOut', outcome: INPUT });
    expect(f.host.ownerHandle()).toBeNull();
    expect(f.host.isOwner(owner)).toBe(false);
    expect(f.host.canAdmit()).toBe(false);
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(f.subs.rounds.slice(mark)).toEqual([f.host.snapshot()]);

    const fresh = createTestHost();
    fresh.host.start();
    await fresh.subs.next(snap => snap.state === 'signedOut');
    expect(fresh.host.canAdmit()).toBe(true);
  });

  test('T12_beginUnderGuard', async () => {
    const f = createTestHost();
    await f.toSignedIn();
    const before = f.host.snapshot();
    const observed: (Ticket | Snapshot | null)[] = [];
    expect(() => f.host.postOutcome(rejectDuringInspection(() => {
      observed.push(f.host.beginSignOut(INPUT), f.host.snapshot());
    }))).toThrow(new TypeError('invalid outcome'));
    expect(observed).toEqual([null, before]);
    expect(observed[1]).toBe(before);
    expect(f.host.beginSignOut(INPUT)).not.toBeNull();
  });

  test('G114_beginDuringRound', async () => {
    const accepted = jest.fn();
    const f = createTestHost({ lifecycle: { signOutAccepted: accepted } });
    const observed: (Ticket | null)[] = [];
    const unsubscribe = f.host.subscribe(() => {
      if (f.host.snapshot().state === 'signedIn') observed.push(f.host.beginSignOut(INPUT));
    });
    await f.toSignedIn();
    unsubscribe();
    expect(observed).toEqual([null]);
    expect(f.host.ownerHandle()).not.toBeNull();
    expect(accepted).toHaveBeenCalledTimes(0);
    expect(f.host.beginSignOut(INPUT)).not.toBeNull();
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  test('G106_beginValidation', async () => {
    const f = createTestHost();
    await f.toSignedIn();
    const before = f.host.snapshot();
    const owner = f.host.ownerHandle();
    const getter = jest.fn(() => 'value');
    const nested: unknown[] = [];
    // Use the same input classes exercised in state.test.ts through beginSignOut.
    const inputs = [
      Object.defineProperty({ ...INPUT }, 'extra', { enumerable: true, get: getter }),
      { ...INPUT, extra: new Map() },
      { ...INPUT, extra: new Date(0) },
      { ...INPUT, extra: new class Fixture {}() },
      { ...INPUT, extra: () => 1 },
      { ...INPUT, extra: Symbol('extra') },
      { ...INPUT, [Symbol('extra')]: 1 },
      { ...INPUT, extra: Infinity },
      { ...INPUT, extra: Array.from({ length: 8 }).reduce<unknown>(inner => ({ inner }), true) },
      { ...INPUT, extra: 'a'.repeat(16 * 1024 + 1) },
      { ...INPUT, extra: 'é'.repeat(8192) },
      { ...INPUT, id: '' },
      Object.assign(Object.create({ id: RUN }), { kind: 'signout', phase: 'requested' }),
      { ...INPUT, kind: 'startup' },
      { ...INPUT, phase: null },
      rejectDuringInspection(() => {
        nested.push(f.host.beginSignOut(INPUT), capture(() => f.host.cleanup(TAG)));
      }),
    ];
    for (const input of inputs) {
      expect(f.host.beginSignOut(input)).toBeNull();
      expect(f.host.snapshot()).toBe(before);
      expect(f.host.ownerHandle()).toBe(owner);
    }
    expect(nested).toEqual([null, { ok: false, error: REFUSED }]);
    expect(nested[1]).toMatchObject({ error: expect.any(TypeError) });
    expect(getter).not.toHaveBeenCalled();
    expect(f.host.beginSignOut({
      ...INPUT,
      data: ['caller data'],
      extra: Object.assign(Object.create(null), { nested: [null, false, 3, 'value'] }),
    })).not.toBeNull();
    expect(f.host.snapshot().outcome?.data).toEqual({
      data: ['caller data'], extra: { nested: [null, false, 3, 'value'] },
    });
  });

  test('G103_acceptHookThrows', async () => {
    const f = createTestHost({ lifecycle: { signOutAccepted() { throw new Error('accept hook'); } } });
    await f.toSignedIn();
    const owner = f.host.ownerHandle();
    const lost = jest.fn();
    f.host.onOwnershipLost(lost);
    const ticket = f.host.beginSignOut(INPUT);
    expect(ticket).not.toBeNull();
    expect(lost).toHaveBeenCalledWith(owner);
    expect(f.host.lifecycleErrors).toBe(1);
    expect(() => f.host.postOutcome(INPUT)).not.toThrow();
    await expect(f.host.finishSignOut(ticket!).result).resolves.toBe('clean');
  });

  test.each(hostileTags)('%s', async (id, stage, make) => {
    const f = createTestHost();
    await f.toSignedIn();
    let ticket: Ticket | null = null;
    if (stage !== 'outside') {
      ticket = f.host.beginSignOut(INPUT);
      expect(ticket).not.toBeNull();
    }
    if (stage === 'afterFinish') await expect(f.host.finishSignOut(ticket!).result).resolves.toBe('clean');
    const getter = jest.fn(() => RUN);
    const reads: PropertyKey[] = [];
    const nested: unknown[] = [];
    const before = f.host.snapshot();
    const mark = f.probe.mark();
    const tag: unknown = make({
      getter,
      reenter: () => {
        nested.push(capture(() => f.host.cleanup(TAG)), f.host.beginSignOut(INPUT));
      },
      read: key => {
        reads.push(key);
        if (id === 'SB13_proxyReentry' && reads.length === 1) f.host.cleanup(tag);
      },
    });

    const refusal = capture(() => f.host.cleanup(tag));
    if (id === 'SB13_proxyReentry') expect(reads).toEqual(['kind']);
    if (stage === 'outside') expect(reads).toEqual([]);
    expect(getter).not.toHaveBeenCalled();
    expect(refusal).toEqual({ ok: false, error: REFUSED });
    if (!refusal.ok) expect(refusal.error).toBeInstanceOf(TypeError);
    if (id === 'G106_hostileTag') {
      expect(nested).toEqual([{ ok: false, error: REFUSED }, null]);
    }
    expect(f.host.snapshot()).toBe(before);
    expect(calls(f, mark)).toEqual([]);
    if (stage !== 'afterFinish') {
      ticket ??= f.host.beginSignOut(INPUT);
      expect(ticket).not.toBeNull();
      await expect(f.host.finishSignOut(ticket!).result).resolves.toBe('clean');
    }
    const retryMark = f.probe.mark();
    await expect(f.host.cleanup(TAG).result).resolves.toBe('clean');
    expect(calls(f, retryMark)).toEqual(RUN_CALLS);
  });

  test.each([
    ['T12_failedReadAfterSdkSignOut', 'read', 'shape'],
    ['T12_failedShapeAfterSdkSignOut', 'shape', 'read'],
  ] as const)('%s', async (_id, failed, other) => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    if (failed === 'shape') await f.raw.setItem(STORAGE_KEY, 'malformed');
    else f.native.rejectNext(op => op.op === 'get' && op.key === STORAGE_KEY);
    expect(f.host.failedSince(ticket, failed)).toBe(false);
    await expect(ticket.client.signOut({ scope: 'local' })).resolves.toEqual({ error: null });
    expect(f.host.failedSince(ticket, failed)).toBe(true);
    expect(f.host.failedSince(ticket, other)).toBe(false);
    const finish = f.host.finishSignOut(ticket);
    await expect(finish.result).resolves.toBe('clean');
    expect(f.host.failedSince(ticket, failed)).toBe(true);
  });

  test('G92_ticket', async () => {
    const f = retained();
    f.adopt();
    const ticket = f.issue();
    expect(Object.keys(ticket).sort()).toEqual(['client', 'snapshot']);
    expect(Object.isFrozen(ticket)).toBe(true);
    expect(Object.isFrozen(ticket.snapshot)).toBe(true);
    const storage = f.factory.options.at(-1)!.storage;
    f.probe.throwSyncNext(op => op.op === 'getItem' && op.key === STORAGE_KEY);
    await storage.getItem(STORAGE_KEY);
    expect(Reflect.set(ticket.snapshot, 'read', 1)).toBe(false);
    expect(Reflect.set(ticket, 'snapshot', { ...ticket.snapshot, read: 1 })).toBe(false);
    expect(f.host.failedSince(ticket, 'read')).toBe(true);
    const forged = { ...ticket };
    const unknown = capture(() => f.host.failedSince(forged, 'read'));
    expect(unknown).toEqual({ ok: false, error: new TypeError('unknown ticket') });
    if (!unknown.ok) expect(unknown.error).toBeInstanceOf(TypeError);
    const reserve = jest.spyOn(f.queue, 'reserve');
    const arm = jest.spyOn(f.clock.clock, 'setTimeout');
    const seq = f.core.nextSeq;
    const tail = f.queue.tail();
    const snapshot = f.host.snapshot();
    const mark = f.probe.mark();
    const refusal = f.host.finishSignOut(forged);
    expect(refusal).toMatchObject({ seq: 0, tag: TAG });
    expect(Object.isFrozen(refusal)).toBe(true);
    expect(Object.isFrozen(refusal.tag)).toBe(true);
    await expect(refusal.result).resolves.toBe('incomplete');
    expect(reserve).not.toHaveBeenCalled();
    expect(arm).not.toHaveBeenCalled();
    expect(f.core.nextSeq).toBe(seq);
    expect(f.queue.tail()).toBe(tail);
    expect(f.host.snapshot()).toBe(snapshot);
    expect(calls(f, mark)).toEqual([]);
    await expect(f.host.finishSignOut(ticket).result).resolves.toBe('clean');
    expect(calls(f, mark)).toEqual(RUN_CALLS);
  });

  test('T12_finishWaitsForWrite', async () => {
    const f = retained();
    const record = f.adopt();
    const ticket = f.issue();
    const { hold, write } = setupHeldWrite(f);
    await hold.arrived;
    const mark = f.probe.mark();
    const reserve = jest.spyOn(f.queue, 'reserve');
    const finish = f.host.finishSignOut(ticket);
    const second = f.host.finishSignOut(ticket);
    const pending = await status(finish.result);
    const requestCount = reserve.mock.calls.length;
    const nativeDeletes = f.native.log.filter(op => op.op === 'delete' && op.key === STORAGE_KEY);
    hold.release();
    await write;
    expect(pending).toBe('pending');
    expect(nativeDeletes).toEqual([]);
    expect(second).toBe(finish);
    expect(requestCount).toBe(1);
    expect(record.retired).toBe(true);
    await expect(finish.result).resolves.toBe('clean');
    expect(calls(f, mark)).toEqual(RUN_CALLS);
    expect(f.host.snapshot().state).toBe('signingOut');
    f.assertClean();
  });

  test('G117_retiredHookCache', async () => {
    let ticket!: Ticket;
    let nested: CleanupRequest | undefined;
    const f = retained({ retired() { nested = f.host.finishSignOut(ticket); } });
    f.adopt();
    ticket = f.issue();
    const reserve = jest.spyOn(f.queue, 'reserve');
    const request = f.host.finishSignOut(ticket);
    expect(nested).toBe(request);
    expect(reserve).toHaveBeenCalledTimes(1);
    const reservation = reserve.mock.results[0].value as Reservation;
    expect(request).toBe(reservation.request);
    expect(request.result).toBe(reservation.request.result);
    await expect(request.result).resolves.toBe('clean');
    expect(calls(f, 0)).toEqual(RUN_CALLS);
  });

  test('G103_retiredHookThrows', async () => {
    const f = createTestHost({ lifecycle: { retired() { throw new Error('retired hook'); } } });
    const ticket = await f.toSigningOut();
    const request = valueOf(capture(() => f.host.finishSignOut(ticket)));
    expect(f.host.lifecycleErrors).toBe(1);
    await expect(request.result).resolves.toBe('clean');
  });

  test.each([
    ['G105_mismatchedFinishTag', { kind: 'signout', run: 'other' }],
    ['G106_accessorFinishTag', { kind: 'signout', get run(): string { throw new Error('unexpected getter'); } }],
  ] as const)('%s', async (_id, tag) => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const request = valueOf(capture(() => f.host.finishSignOut(ticket, tag)));
    expect(request.tag).toEqual(TAG);
    expect(request.tag).not.toBe(tag);
    expect(f.host.snapshot().outcome).toMatchObject({ ...INPUT, request: { seq: request.seq, tag: TAG } });
    await expect(request.result).resolves.toBe('clean');
    expect(f.host.snapshot().outcome).toMatchObject({ id: RUN, result: 'clean', request: { seq: request.seq, tag: TAG } });
  });

  test.each([
    ['G121_normalRetired', 'normal', 'retired'],
    ['G121_fallbackRetired', 'fallback', 'retired'],
    ['PG14_normalSubscriber', 'normal', 'subscriber'],
    ['PG14_fallbackSubscriber', 'fallback', 'subscriber'],
    ['G121_normalAfterReturn', 'normal', 'after'],
    ['G121_fallbackAfterReturn', 'fallback', 'after'],
  ] as const)('%s', async (_id, path, caller) => {
    const attempts: ({ caller: string } & Call<CleanupRequest>)[] = [];
    const finishes: ({ caller: string } & Call<CleanupRequest>)[] = [];
    const releaseAtDelete: boolean[] = [];
    let barrierReleased = false;
    let reads = 0;
    const watchedTag = new Proxy(TAG, {
      getOwnPropertyDescriptor(target, key) {
        reads++;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    function retry(at: string, tag: unknown) {
      void f.queue.tail().then(() => { barrierReleased = true; });
      attempts.push({ caller: at, ...capture(() => f.host.cleanup(tag)) });
    }
    let ticket!: Ticket;
    const f = retained({ retired() {
      if (caller === 'retired') {
        finishes.push({ caller, ...capture(() => f.host.finishSignOut(ticket)) });
        retry('retired', watchedTag);
      }
    } });
    const removeItem = f.probe.adapter.removeItem;
    jest.spyOn(f.probe.adapter, 'removeItem').mockImplementation(key => {
      if (key === STORAGE_KEY) releaseAtDelete.push(barrierReleased);
      return removeItem(key);
    });
    f.adopt();
    ticket = f.issue();
    if (caller === 'subscriber') {
      f.host.subscribe(() => {
        if (!attempts.length && f.host.snapshot().outcome?.request) retry('subscriber', TAG);
      });
    }
    if (path === 'fallback') f.clock.throwOnNextSetTimeout();
    const held = holdDelete(f);
    const finish = f.host.finishSignOut(ticket);
    if (caller !== 'subscriber') retry('after', TAG);
    await held.arrived;
    await settle();
    const whileHeld = calls(f, 0);
    held.release();

    expect(attempts.map(attempt => attempt.caller)).toEqual(caller === 'retired' ? ['retired', 'after'] : [caller]);
    if (caller === 'retired') {
      expect(valueOf(finishes[0])).toBe(finish);
      expect(reads).toBe(0);
      expect(attempts[0]).toEqual({ caller: 'retired', ok: false, error: REFUSED });
      expect(attempts[0]).toMatchObject({ error: expect.any(TypeError) });
    }
    const joined = valueOf(attempts.at(-1));
    expect(joined.seq).toBeGreaterThan(finish.seq);
    expect(whileHeld).toEqual(path === 'normal' ? RUN_CALLS.slice(0, 1) : RUN_CALLS);
    await expect(finish.result).resolves.toBe(path === 'normal' ? 'clean' : 'incomplete');
    await expect(joined.result).resolves.toBe('clean');
    expect(releaseAtDelete).toEqual([false, true]);
    expect(calls(f, 0)).toEqual([...RUN_CALLS, ...RUN_CALLS]);
  });

  test('G62_fallbackBehindPredecessor', async () => {
    const f = retained();
    f.adopt();
    const ticket = f.issue();
    const held = holdDelete(f);
    const predecessor = f.queue.enqueue(TAG, RUN);
    await held.arrived;
    f.clock.throwOnNextSetTimeout();
    const finish = f.host.finishSignOut(ticket);
    const retry = f.host.cleanup(TAG);
    const pending = await status(finish.result);
    const beforeRelease = calls(f, 0);
    held.release();

    expect(finish.seq).toBe(predecessor.seq + 1);
    expect(retry.seq).toBe(finish.seq + 1);
    expect(beforeRelease).toEqual(RUN_CALLS.slice(0, 1));
    expect(pending).toBe('pending');
    await expect(predecessor.result).resolves.toBe('clean');
    await expect(finish.result).resolves.toBe('incomplete');
    await expect(retry.result).resolves.toBe('clean');
    expect(calls(f, 0)).toEqual([...RUN_CALLS, ...RUN_CALLS, ...RUN_CALLS]);
  });

  test('G91_fallbackPublishesBeforeDrain', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const { hold, write } = setupHeldWrite(f);
    await hold.arrived;
    const mark = f.probe.mark();
    f.clock.throwOnNextSetTimeout();
    const finish = f.host.finishSignOut(ticket);
    const atReturn = f.subs.rounds.at(-1);
    const retry = f.host.cleanup(TAG);
    const pending = await status(finish.result);
    const retryPending = await status(retry.result);
    const whileHeld = calls(f, mark);
    hold.release();
    await write;

    expect(atReturn?.outcome).toMatchObject({
      id: RUN, request: { seq: finish.seq, tag: TAG }, result: 'incomplete', obligation: 'incomplete',
    });
    expect(pending).toBe('pending');
    expect(retryPending).toBe('pending');
    expect(whileHeld).toEqual([]);
    await expect(finish.result).resolves.toBe('incomplete');
    await expect(retry.result).resolves.toBe('clean');
    expect(calls(f, mark)).toEqual([...RUN_CALLS, ...RUN_CALLS]);
    expect(f.host.snapshot().outcome).toMatchObject({ id: RUN, request: { seq: retry.seq }, result: 'clean' });
    expect(f.host.snapshot().outcome?.obligation).toBeUndefined();
  });

  test('G100_firstFallbackSubmissionThrows', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const mark = f.probe.mark();
    f.clock.throwOnNextSetTimeout();
    f.probe.throwSyncNext(op => op.op === 'removeItem' && op.key === STORAGE_KEY);
    const finish = f.host.finishSignOut(ticket);
    await expect(status(finish.result)).resolves.toBe('settled');
    await expect(finish.result).resolves.toBe('incomplete');
    expect(calls(f, mark)).toEqual(RUN_CALLS.slice(0, 1));
    await expect(f.host.cleanup(TAG).result).resolves.toBe('clean');
    expect(calls(f, mark)).toEqual([...RUN_CALLS.slice(0, 1), ...RUN_CALLS]);
  });

  test('PG18_publicRetry', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const mark = f.probe.mark();
    f.clock.throwOnNextSetTimeout();
    const held = holdDelete(f);
    f.probe.throwSyncNext(op => op.op === 'removeItem' && op.key === KEYS[1]);
    const finish = f.host.finishSignOut(ticket);
    const retry = f.host.cleanup(TAG);
    await held.arrived;
    await settle();
    const whileHeld = calls(f, mark);
    const pending = await status(finish.result);
    held.release();

    expect(whileHeld).toEqual(RUN_CALLS.slice(0, 2));
    expect(pending).toBe('pending');
    await expect(finish.result).resolves.toBe('incomplete');
    await expect(retry.result).resolves.toBe('clean');
    expect(calls(f, mark)).toEqual([...RUN_CALLS.slice(0, 2), ...RUN_CALLS]);
  });

  test.each([
    ['G91_onTimeDeadline', false],
    ['G91_lateCompletion', true],
  ] as const)('%s', async (_id, late) => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const held = holdDelete(f);
    const finish = f.host.finishSignOut(ticket);
    await held.arrived;
    const mark = f.subs.rounds.length;
    f.clock.delayTimers(late);
    f.clock.advance(14_999);
    const beforeDeadline = f.subs.rounds.length;
    f.clock.advance(1);
    const atDeadline = f.subs.rounds.slice(mark).map(round => round.outcome?.result);
    const pending = await status(finish.result);
    held.release();

    expect(beforeDeadline).toBe(mark);
    expect(atDeadline).toEqual(late ? [] : ['incomplete']);
    expect(pending).toBe('pending');
    await expect(finish.result).resolves.toBe('clean');
    expect(f.subs.rounds.slice(mark).map(round => round.outcome?.result)).toEqual(['incomplete', 'clean']);
    expect(f.host.snapshot().outcome?.obligation).toBeUndefined();
  });

  test('G109_repostPreservesAttachment', async () => {
    const f = createTestHost();
    const source = { ...INPUT, extra: { nested: ['before'] } };
    const ticket = await f.toSigningOut(source);
    const held = holdDelete(f);
    const finish = f.host.finishSignOut(ticket);
    await held.arrived;
    const snapshot = f.host.snapshot();
    const outcome = snapshot.outcome!;
    const before = JSON.parse(JSON.stringify(snapshot));
    source.extra.nested[0] = 'mutated';
    f.host.postOutcome({ ...INPUT, phase: 'reloading', extra: { nested: ['after'] } });
    const repost = f.host.snapshot();
    held.release();

    expect(repost.outcome).toMatchObject({
      id: RUN, seq: outcome.seq, phase: 'reloading', request: { seq: finish.seq, tag: TAG }, result: 'pending',
    });
    await expect(finish.result).resolves.toBe('clean');
    expect(f.host.snapshot().outcome).toMatchObject({
      id: RUN, phase: 'reloading', request: { seq: finish.seq, tag: TAG }, result: 'clean',
    });
    expect(snapshot).toEqual(before);
    for (const item of [snapshot, outcome, outcome.request, outcome.data, (outcome.data?.extra as typeof source.extra).nested]) {
      expect(Object.isFrozen(item)).toBe(true);
    }
  });

  test.each([
    ['G107_olderClean', false],
    ['G107_olderDeadline', true],
  ] as const)('%s', async (_id, deadline) => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const firstHold = holdDelete(f);
    const first = f.host.finishSignOut(ticket);
    await firstHold.arrived;
    const secondHold = holdDelete(f);
    f.clock.advance(1);
    const second = f.host.cleanup(TAG);
    if (deadline) f.clock.advance(14_999);
    else firstHold.release();
    if (!deadline) {
      await expect(first.result).resolves.toBe('clean');
      await secondHold.arrived;
    }

    const outcome = f.host.snapshot().outcome;
    firstHold.release();
    secondHold.release();
    expect(outcome).toMatchObject({ id: RUN, request: { seq: second.seq, tag: TAG }, result: 'pending' });
    expect(outcome?.obligation).toBe(deadline ? 'incomplete' : undefined);
    await expect(first.result).resolves.toBe('clean');
    await expect(second.result).resolves.toBe('clean');
    expect(f.host.snapshot().outcome?.result).toBe('clean');
    expect(f.host.snapshot().outcome?.obligation).toBeUndefined();
  });

  test('T12_retryAfterDeadlineKeepsRun', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const held = holdDelete(f);
    f.native.rejectNext(op => op.op === 'delete' && op.key === STORAGE_KEY);
    const finish = f.host.finishSignOut(ticket);
    await held.arrived;
    f.clock.advance(15_000);
    const deadline = f.host.snapshot();
    const retry = f.host.cleanup(TAG);
    const during = f.host.snapshot();
    held.release();

    expect(deadline.outcome).toMatchObject({ id: RUN, result: 'incomplete', obligation: 'incomplete' });
    expect(during.outcome).toMatchObject({ id: RUN, request: { seq: retry.seq }, result: 'pending', obligation: 'incomplete' });
    await expect(finish.result).resolves.toBe('incomplete');
    await expect(retry.result).resolves.toBe('clean');
    expect(f.host.snapshot().outcome).toMatchObject({ id: RUN, request: { seq: retry.seq }, result: 'clean' });
    expect(f.host.snapshot().outcome?.obligation).toBeUndefined();
  });

  test('PG15_disposedFromRetiredHook', async () => {
    for (const disposed of [true, false]) {
      let ticket!: Ticket;
      let nested: CleanupRequest | undefined;
      const f = retained({ retired() {
        nested = f.host.finishSignOut(ticket);
        if (disposed) f.host.dispose();
      } });
      const record = f.adopt();
      ticket = f.issue();
      const { hold, write } = setupHeldWrite(f);
      await hold.arrived;
      const before = f.host.snapshot();
      const timers = f.clock.pending();
      const mark = f.probe.mark();
      const reserve = jest.spyOn(f.queue, 'reserve');
      const settleDisposed = jest.spyOn(f.queue, 'settleDisposed');
      const runReserved = jest.spyOn(f.queue, 'runReserved');
      const fallback = jest.spyOn(f.queue, 'fallback');
      const finish = f.host.finishSignOut(ticket);
      const snapshot = f.host.snapshot();
      const atReturn = f.clock.pending();
      const pending = await status(finish.result);
      const whileHeld = calls(f, mark);
      hold.release();
      await write;

      expect(nested).toBe(finish);
      expect(pending).toBe('pending');
      expect(atReturn).toBe(timers + (disposed ? 0 : 1));
      const reservation = reserve.mock.results[0].value as Reservation;
      if (disposed) {
        expect(snapshot).toBe(before);
        expect(snapshot.outcome?.request).toBe(before.outcome?.request);
        expect(whileHeld).toEqual([]);
        expect(settleDisposed).toHaveBeenCalledTimes(1);
        expect(settleDisposed).toHaveBeenCalledWith(reservation, record.drain);
        expect(runReserved).not.toHaveBeenCalled();
        expect(fallback).not.toHaveBeenCalled();
        await expect(finish.result).resolves.toBe('incomplete');
        expect(calls(f, mark)).toEqual([]);
      } else {
        expect(snapshot.outcome?.request).toEqual({ seq: finish.seq, tag: TAG });
        expect(runReserved).toHaveBeenCalledTimes(1);
        await expect(finish.result).resolves.toBe('clean');
        expect(calls(f, mark)).toEqual(RUN_CALLS);
      }
    }
  });

  test.each([
    ['O13_cachedDisposed', 'disposed', true],
    ['SB8_cachedInTrap', 'trap', true],
    ['O13_uncachedDisposed', 'disposed', false],
    ['PG9_uncachedInTrap', 'trap', false],
  ] as const)('%s', async (_id, boundary, cached) => {
    const f = retained(undefined, true);
    f.adopt();
    const ticket = f.issue();
    const first = cached ? f.api.finishSignOut(ticket) : undefined;
    if (first) await expect(first.result).resolves.toBe('clean');
    const snapshot = f.host.snapshot();
    const seq = f.core.nextSeq;
    const timers = f.clock.pending();
    const tail = f.queue.tail();
    const mark = f.probe.mark();
    const reserve = jest.spyOn(f.queue, 'reserve');
    const stageAttach = jest.spyOn(f.core, 'stageAttach');
    const commitFallback = jest.spyOn(f.core, 'commitFallback');
    const arm = jest.spyOn(f.clock.clock, 'setTimeout');
    let observed: Call<CleanupRequest> | undefined;
    let observedSnapshot: Snapshot | undefined;
    function call() {
      observed = capture(() => f.api.finishSignOut(ticket));
      observedSnapshot = f.host.snapshot();
    }
    if (boundary === 'disposed') {
      f.host.dispose();
      call();
    } else {
      expect(() => f.host.postOutcome(rejectDuringInspection(call))).toThrow(new TypeError('invalid outcome'));
    }

    const request = valueOf(observed);
    if (cached) expect(request).toBe(first);
    expect(reserve).not.toHaveBeenCalled();
    expect(stageAttach).not.toHaveBeenCalled();
    expect(commitFallback).not.toHaveBeenCalled();
    expect(arm).not.toHaveBeenCalled();
    expect(f.queue.tail()).toBe(tail);
    expect(f.core.nextSeq).toBe(seq);
    expect(observedSnapshot).toBe(snapshot);
    expect(f.host.snapshot()).toBe(snapshot);
    expect(f.clock.pending()).toBe(timers);
    expect(calls(f, mark)).toEqual([]);
    if (!cached) {
      expect(request).toMatchObject({ seq: 0, tag: TAG });
      await expect(request.result).resolves.toBe('incomplete');
    }
    if (boundary === 'trap') {
      const live = f.api.finishSignOut(ticket);
      if (cached) expect(live).toBe(first);
      await expect(live.result).resolves.toBe('clean');
    } else if (!cached) {
      const live = retained(undefined, true);
      live.adopt();
      await expect(live.api.finishSignOut(live.issue()).result).resolves.toBe('clean');
    } else {
      expect(first?.seq).toBeGreaterThan(0);
    }
  });

  test('SB10_failedSinceAfterDisposedDrain', async () => {
    let drain: Promise<void> | null = null;
    const f = retained({ retired(record) { drain = record.drain; } }, true);
    await f.raw.setItem(STORAGE_KEY, sessionJson());
    const record = f.adopt();
    const ticket = f.issue();
    const held = f.native.hold(op => op.op === 'get' && op.key === STORAGE_KEY);
    const read = record.view.getItem(STORAGE_KEY);
    await held.arrived;
    const snapshot = f.host.snapshot();
    f.host.dispose();
    const whileHeld = f.api.failedSince(ticket, 'read');
    held.fail();
    await read;
    expect(drain).toBeInstanceOf(Promise);
    await drain;

    expect(f.host.snapshot()).toBe(snapshot);
    expect(f.host.ownerHandle()).toBeNull();
    expect(f.host.canAdmit()).toBe(false);
    expect(whileHeld).toBe(false);
    expect(f.api.failedSince(ticket, 'read')).toBe(true);

    const live = createTestHost();
    live.host.start();
    await live.subs.next(round => round.state === 'signedOut');
    expect(live.host.canAdmit()).toBe(true);
  });

  test.each([
    ['O13_beginDisposed', 'begin'],
    ['O13_cleanupDisposed', 'cleanup'],
    ['O13_postDisposed', 'post'],
    ['O13_startDisposed', 'start'],
    ['O13_restartDisposed', 'restart'],
  ] as const)('%s', async (_id, operation) => {
    for (const dispose of [true, false]) {
      const beginFixture = operation === 'begin' ? retained() : undefined;
      const f = beginFixture ?? createTestHost();
      const { host } = f;
      const inspected = jest.fn();
      let call: () => unknown;
      let expected: unknown;
      switch (operation) {
        case 'begin':
          beginFixture!.adopt();
          call = () => host.beginSignOut(new Proxy(INPUT, {
            ownKeys(target) { inspected(); return Reflect.ownKeys(target); },
          }));
          expected = null;
          break;
        case 'cleanup': {
          const ticket = await f.toSigningOut();
          await expect(f.host.finishSignOut(ticket).result).resolves.toBe('clean');
          call = () => f.host.cleanup(new Proxy(TAG, {
            getOwnPropertyDescriptor(target, key) { inspected(); return Reflect.getOwnPropertyDescriptor(target, key); },
          }));
          expected = REFUSED;
          break;
        }
        case 'post':
          call = () => f.host.postOutcome(INPUT);
          expected = new TypeError('postOutcome refused');
          break;
        case 'start':
          call = () => f.host.start();
          expected = null;
          break;
        case 'restart':
          f.clock.throwOnNextSetTimeout();
          f.host.start();
          await f.subs.next(round => round.state === 'startFailed');
          call = () => f.host.restart();
          expected = undefined;
          break;
      }
      const before = host.snapshot();
      const mark = f.probe.mark();
      if (dispose) {
        host.dispose();
        const clockRead = jest.spyOn(f.clock.clock, 'now');
        if (beginFixture) {
          const current = beginFixture.core.current;
          Object.defineProperty(beginFixture.core, 'current', { get() { inspected(); return current; } });
        }
        const refusal = capture(call);
        expect(inspected).not.toHaveBeenCalled();
        expect(clockRead).not.toHaveBeenCalled();
        expect(refusal).toEqual(expected instanceof TypeError
          ? { ok: false, error: expected }
          : { ok: true, value: expected });
        expect(host.snapshot()).toBe(before);
        expect(calls(f, mark)).toEqual([]);
      } else {
        const value = valueOf(capture(call));
        switch (operation) {
          case 'begin':
            expect(value).not.toBeNull();
            expect(host.snapshot().state).toBe('signingOut');
            break;
          case 'cleanup':
            await expect((value as CleanupRequest).result).resolves.toBe('clean');
            break;
          case 'post':
            expect(f.host.snapshot().outcome).toMatchObject(INPUT);
            break;
          case 'start':
            expect(value).toBeUndefined();
            await f.subs.next(round => round.state === 'signedOut');
            break;
          case 'restart':
            expect(value).toBeInstanceOf(Promise);
            await value;
            expect(f.host.snapshot().state).toBe('signedOut');
            break;
        }
      }
    }
  });

  test.each([
    ['SA4_armingReturns', 'returns'],
    ['SA4_armingThrows', 'throws'],
    ['PG39_disposedCatch', 'queue'],
  ] as const)('%s', async (_id, arming) => {
    const f = retained();
    f.adopt();
    const ticket = f.issue();
    const { hold, write } = setupHeldWrite(f);
    await hold.arrived;
    const before = f.host.snapshot();
    const mark = f.probe.mark();
    const rounds = jest.fn();
    f.host.subscribe(rounds);
    const reserve = jest.spyOn(f.queue, 'reserve');
    const fallback = jest.spyOn(f.queue, 'fallback');
    const settleDisposed = jest.spyOn(f.queue, 'settleDisposed');
    const commitAttach = jest.spyOn(f.core, 'commitAttach');
    if (arming === 'queue') {
      jest.spyOn(f.queue, 'runReserved').mockImplementationOnce(() => {
        f.host.dispose();
        throw REFUSED;
      });
    } else {
      const arm = f.clock.clock.setTimeout;
      jest.spyOn(f.clock.clock, 'setTimeout').mockImplementationOnce((fn, ms) => {
        f.host.dispose();
        if (arming === 'throws') throw new Error('arming after disposal');
        return arm(fn, ms);
      });
    }

    const result = capture(() => f.host.finishSignOut(ticket));
    const pending = result.ok ? await status(result.value.result) : undefined;
    hold.release();
    await write;
    const finish = valueOf(result);
    expect(finish).toBe((reserve.mock.results[0].value as Reservation).request);
    expect(f.host.finishSignOut(ticket)).toBe(finish);
    expect(fallback).not.toHaveBeenCalled();
    expect(settleDisposed).toHaveBeenCalledTimes(arming === 'queue' ? 1 : 0);
    expect(commitAttach).not.toHaveBeenCalled();
    expect(rounds).not.toHaveBeenCalled();
    expect(f.host.snapshot()).toBe(before);
    expect(f.clock.pending()).toBe(0);
    expect(pending).toBe('pending');
    await expect(finish.result).resolves.toBe('incomplete');
    expect(calls(f, mark)).toEqual([]);

    const live = retained();
    live.adopt();
    await expect(live.host.finishSignOut(live.issue()).result).resolves.toBe('clean');
    expect(calls(live, 0)).toEqual(RUN_CALLS);
  });

  test('PG41_uncachedFinishFromNow', async () => {
    const f = retained();
    f.adopt();
    const ticket = f.issue();
    const reserve = jest.spyOn(f.queue, 'reserve');
    const now = f.clock.clock.now;
    let observed: { call: Call<CleanupRequest>; seq: number; tail: Promise<void> } | undefined;
    let beforeSeq = 0;
    let beforeTail: Promise<void> | undefined;
    jest.spyOn(f.clock.clock, 'now').mockImplementationOnce(() => {
      beforeSeq = f.core.nextSeq;
      beforeTail = f.queue.tail();
      const call = capture(() => f.host.finishSignOut(ticket));
      observed = { call, seq: f.core.nextSeq, tail: f.queue.tail() };
      return now();
    });
    const finish = valueOf(capture(() => f.host.finishSignOut(ticket)));
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(observed?.seq).toBe(beforeSeq);
    expect(observed?.tail).toBe(beforeTail);
    const nested = valueOf(observed?.call);
    expect(nested).toMatchObject({ seq: 0, tag: TAG });
    await expect(nested.result).resolves.toBe('incomplete');
    expect(f.host.finishSignOut(ticket)).toBe(finish);
    expect(finish.seq).toBe(beforeSeq);
    await expect(finish.result).resolves.toBe('clean');
    expect(calls(f, 0)).toEqual(RUN_CALLS);
  });

  test('PG42_cleanupFromTimer', async () => {
    const f = retained();
    f.adopt();
    await expect(f.host.finishSignOut(f.issue()).result).resolves.toBe('clean');
    const inspected = jest.fn();
    const tag = new Proxy(TAG, {
      getOwnPropertyDescriptor(target, key) { inspected(); return Reflect.getOwnPropertyDescriptor(target, key); },
    });
    const arm = f.clock.clock.setTimeout;
    const mark = f.probe.mark();
    const priorSeq = f.core.nextSeq;
    let observed: Call<CleanupRequest> | undefined;
    jest.spyOn(f.clock.clock, 'setTimeout').mockImplementationOnce((fn, ms) => {
      observed = capture(() => f.host.cleanup(tag));
      return arm(fn, ms);
    });
    const request = f.host.cleanup(TAG);
    expect(inspected).not.toHaveBeenCalled();
    expect(observed).toEqual({ ok: false, error: REFUSED });
    expect(observed).toMatchObject({ error: expect.any(TypeError) });
    expect(f.core.nextSeq).toBe(priorSeq + 1);
    const retry = f.host.cleanup(tag);
    expect(retry.seq).toBe(request.seq + 1);
    await expect(request.result).resolves.toBe('clean');
    await expect(retry.result).resolves.toBe('clean');
    expect(calls(f, mark)).toEqual([...RUN_CALLS, ...RUN_CALLS]);
  });

  test.each([
    ['PG41_startFromNow', 'now'],
    ['PG41_startFromTimer', 'timer'],
  ] as const)('%s', async (_id, method) => {
    // The retained setup adopts directly, so start has not been called on this host.
    const f = retained();
    f.adopt();
    await expect(f.host.finishSignOut(f.issue()).result).resolves.toBe('clean');
    let observed: { result: unknown; snapshot: Snapshot; after: Snapshot } | undefined;
    function reenter() {
      const snapshot = f.host.snapshot();
      const result = f.host.start();
      observed = { result, snapshot, after: f.host.snapshot() };
    }
    if (method === 'now') {
      const now = f.clock.clock.now;
      jest.spyOn(f.clock.clock, 'now').mockImplementationOnce(() => { reenter(); return now(); });
    } else {
      const arm = f.clock.clock.setTimeout;
      jest.spyOn(f.clock.clock, 'setTimeout').mockImplementationOnce((fn, ms) => { reenter(); return arm(fn, ms); });
    }
    const request = f.host.cleanup(TAG);
    expect(observed?.result).toBeNull();
    expect(observed?.after).toBe(observed?.snapshot);
    await expect(request.result).resolves.toBe('clean');
    expect(f.host.start()).toBeUndefined();
    expect(f.host.snapshot().state).toBe('starting');
  });

  test('PG44_cachedFinishFromTimer', async () => {
    const f = retained();
    f.adopt();
    const ticket = f.issue();
    const reserve = jest.spyOn(f.queue, 'reserve');
    const arm = f.clock.clock.setTimeout;
    let observed: Call<CleanupRequest> | undefined;
    jest.spyOn(f.clock.clock, 'setTimeout').mockImplementationOnce((fn, ms) => {
      observed = capture(() => f.host.finishSignOut(ticket));
      return arm(fn, ms);
    });
    const finish = f.host.finishSignOut(ticket);
    expect(valueOf(observed)).toBe(finish);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(f.host.finishSignOut(ticket)).toBe(finish);
    await expect(finish.result).resolves.toBe('clean');
    expect(calls(f, 0)).toEqual(RUN_CALLS);
  });
});
