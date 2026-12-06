import { afterEach, describe, expect, jest, test } from '@jest/globals';
import * as state from '../../../features/auth/host/state';
import type { ClientRecord, HostCore, HostState, Lifecycle, Outcome, Snapshot } from '../../../features/auth/host/state';
import { assertNoOpenHolds, createClock, STORAGE_KEY } from './harness';
import { createTestHost } from './testHost';

const outcomeInput = (id = 'run', phase = 'requested') => ({ id, kind: 'signout' as const, phase });
const invalidOutcome = new TypeError('invalid outcome');
const refusedOutcome = new TypeError('postOutcome refused');

function newCore(lifecycle?: Partial<Lifecycle>) {
  return state.createHostCore({ clock: createClock().clock, storageKey: STORAGE_KEY, lifecycle });
}

function record(id = 1): ClientRecord {
  return {
    id,
    client: { dispose: jest.fn() } as unknown as ClientRecord['client'],
    view: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    retired: false,
    readSuspect: false,
    persistFailed: false,
    lastMain: 'none',
    failures: { read: 0, shape: 0, write: 0, remove: 0, suppressedRemove: 0 },
    inflight: new Set(),
    drain: null,
    chain: Promise.resolve(),
  };
}

function giveOwner(core: HostCore, current = record()) {
  core.commit(() => {
    core.state = 'signedIn';
    core.current = current;
    core.makeOwner(current);
  });
  return current;
}

function endOwner(core: HostCore, current: ClientRecord, hook: () => void = () => undefined) {
  core.endOwner(() => {
    core.current = null;
    core.leaving = current;
    core.dropOwner(current);
    core.state = 'signingOut';
    hook();
    core.post({ id: 'ended', kind: 'signout', seq: ++core.nextSeq, notice: null, canRetry: false, phase: 'leaving' });
  });
}

function attach(core: HostCore, outcomeId = 'run') {
  const seq = ++core.nextSeq;
  core.stageAttach({ seq, tag: { kind: 'signout', run: 'caller-tag' }, outcomeId });
  core.commitAttach(seq);
  return seq;
}

function errorOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

// A trap may be reached during inspection, but always rejects the outer input.
function rejectDuringInspection(call: () => void) {
  return new Proxy(outcomeInput(), {
    ownKeys() {
      call();
      throw new Error('test: descriptor inspection failed');
    },
  });
}

type HostileInput = [id: string, make: (core: HostCore, observed: unknown[]) => unknown];
const hostileInputs: HostileInput[] = [
  ['G106_plainJSON', () => ({
    ...outcomeInput(),
    data: ['caller data'],
    extra: Object.assign(Object.create(null), { nested: [null, false, 3, 'value'] }),
  })],
  ['G106_getter', (_core, observed) => Object.defineProperty(outcomeInput(), 'extra', {
    enumerable: true,
    get() { observed.push('getter'); return 'value'; },
  })],
  ['G106_map', () => ({ ...outcomeInput(), extra: new Map() })],
  ['G106_date', () => ({ ...outcomeInput(), extra: new Date(0) })],
  ['G106_instance', () => ({ ...outcomeInput(), extra: new class Fixture {}() })],
  ['G106_function', () => ({ ...outcomeInput(), extra: () => 1 })],
  ['G106_symbol', () => ({ ...outcomeInput(), extra: Symbol('extra') })],
  ['G106_symbolKey', () => ({ ...outcomeInput(), [Symbol('extra')]: 1 })],
  ['G106_nonFinite', () => ({ ...outcomeInput(), extra: Infinity })],
  ['G106_depth9', () => ({
    ...outcomeInput(),
    extra: Array.from({ length: 8 }).reduce<unknown>(inner => ({ inner }), true),
  })],
  ['G106_size', () => ({ ...outcomeInput(), extra: 'a'.repeat(16 * 1024 + 1) })],
  ['G106_utf8Size', () => ({ ...outcomeInput(), extra: 'é'.repeat(8192) })],
  ['G106_emptyId', () => ({ ...outcomeInput(), id: '' })],
  ['G106_inheritedId', () => Object.assign(Object.create({ id: 'run' }), { kind: 'signout', phase: 'requested' })],
  ['G106_kind', () => ({ ...outcomeInput(), kind: 'startup' })],
  ['G106_phase', () => ({ ...outcomeInput(), phase: null })],
  ['G106_proxy', (core, observed) => rejectDuringInspection(() => {
    const nested = new Proxy(outcomeInput('nested'), {
      ownKeys() { observed.push('nested inspection'); return ['id', 'kind', 'phase']; },
    });
    observed.push(errorOf(() => core.postOutcome(nested)), core.snapshot());
  })],
];

type AdmissionCase = [id: string, block: ((core: HostCore) => void) | undefined];
const otherStates: HostState[] = ['starting', 'startFailed', 'cleaning', 'signingOut', 'attempt', 'signedIn'];
const admissionCases: AdmissionCase[] = [
  ['T13_baseline', undefined],
  ['T13_state', core => {
    for (const state of otherStates) {
      core.commit(() => { core.state = state; });
      expect(core.canAdmit()).toBe(false);
    }
    core.commit(() => { core.state = 'starting'; });
  }],
  ['T13_current', core => core.commit(() => { core.current = record(); })],
  ['T13_leaving', core => core.commit(() => { core.leaving = record(); })],
  ['T13_obligation', core => {
    core.postOutcome(outcomeInput());
    core.publish(attach(core), 'deadline', 'incomplete');
  }],
  ['T13_mustClean', core => core.commit(() => { core.mustClean = { since: core.nextSeq }; })],
  ['T13_mustNormalize', core => core.commit(() => { core.mustNormalize = true; })],
  ['T13_disposed', core => core.dispose()],
];

describe('state', () => {
  afterEach(assertNoOpenHolds);

  test.each(hostileInputs)('%s', (id, make) => {
    const core = newCore();
    const before = core.snapshot();
    const observed: unknown[] = [];
    const input = make(core, observed);

    if (id === 'G106_plainJSON') {
      core.postOutcome(input);
      expect(core.snapshot().outcome ?? {}).toMatchObject({
        ...outcomeInput(),
        notice: null,
        canRetry: false,
        data: { data: ['caller data'], extra: { nested: [null, false, 3, 'value'] } },
      });
      return;
    }

    const error = errorOf(() => core.postOutcome(input));
    if (id === 'G106_proxy') {
      expect(observed).toEqual([outcomeError(refusedOutcome), before]);
      expect(observed[1]).toBe(before);
    } else {
      expect(observed).toEqual([]);
    }
    expect(error).toEqual(outcomeError(invalidOutcome));
    expect(core.snapshot()).toBe(before);
    core.postOutcome(outcomeInput());
    expect(core.snapshot().outcome ?? {}).toMatchObject(outcomeInput());
  });

  test.each(admissionCases)('%s', (_id, block) => {
    const core = newCore();
    core.commit(() => { core.state = 'signedOut'; });
    expect(core.canAdmit()).toBe(true);
    if (block) {
      block(core);
      expect(core.canAdmit()).toBe(false);
    }
  });

  test('T13_laterClean', () => {
    const core = newCore();
    core.commit(() => { core.state = 'signedOut'; });
    expect(core.canAdmit()).toBe(true);
    core.postOutcome(outcomeInput());
    core.publish(attach(core), 'completion', 'incomplete');
    expect(core.canAdmit()).toBe(false);
    core.publish(attach(core), 'completion', 'clean');
    expect(core.canAdmit()).toBe(true);
  });

  test('PG28', () => {
    const core = newCore();
    const guardedSubscriber = jest.fn();
    const guardedListener = jest.fn();
    const liveSubscriber = jest.fn();
    const liveListener = jest.fn();
    const current = giveOwner(core);
    const before = core.snapshot();
    const unsubscribes: (() => void)[] = [];
    const input = rejectDuringInspection(() => {
      unsubscribes.push(core.subscribe(guardedSubscriber), core.onOwnershipLost(guardedListener));
    });

    expect(errorOf(() => core.postOutcome(input))).toEqual(outcomeError(invalidOutcome));
    expect(core.snapshot()).toBe(before);
    expect(unsubscribes).toEqual([expect.any(Function), expect.any(Function)]);
    core.subscribe(liveSubscriber);
    core.onOwnershipLost(liveListener);
    core.postOutcome(outcomeInput());
    endOwner(core, current);

    expect(guardedSubscriber).not.toHaveBeenCalled();
    expect(guardedListener).not.toHaveBeenCalled();
    expect(liveSubscriber).toHaveBeenCalledTimes(2);
    expect(liveListener).toHaveBeenCalledTimes(1);
    for (const unsubscribe of unsubscribes) unsubscribe();
  });

  test('PG32', () => {
    const core = newCore();
    const subscriber = jest.fn();
    const listener = jest.fn();
    const current = giveOwner(core);
    const offSubscriber = core.subscribe(subscriber);
    const offListener = core.onOwnershipLost(listener);
    const input = rejectDuringInspection(() => {
      offSubscriber();
      offListener();
    });

    const before = core.snapshot();
    expect(errorOf(() => core.postOutcome(input))).toEqual(outcomeError(invalidOutcome));
    expect(core.snapshot()).toBe(before);
    core.postOutcome(outcomeInput());
    endOwner(core, current);
    expect(subscriber).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);

    offSubscriber();
    offListener();
    endOwner(core, giveOwner(core, record(2)));
    expect(core.snapshot().state).toBe('signingOut');
    expect(subscriber).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('T10_endOwner', () => {
    const events: unknown[] = [];
    const core = newCore({
      signOutAccepted() {
        events.push('hook');
        throw new Error('test: lifecycle hook failed');
      },
    });
    const current = giveOwner(core);
    const old = core.ownerHandle();
    const recognized = core.isOwner(old);

    core.onOwnershipLost(handle => {
      events.push(['listener', handle, core.inTransition, core.isOwner(handle), core.ownerHandle(), core.snapshot().state]);
      events.push(errorOf(() => core.postOutcome(outcomeInput('nested'))));
      throw new Error('test: loss listener failed');
    });
    core.onOwnershipLost(handle => { events.push(['next listener', handle]); });
    core.subscribe(() => {
      events.push(['subscriber', core.inTransition, core.snapshot().outcome?.id]);
    });

    endOwner(core, current, () => core.callHook('signOutAccepted', current));
    expect(old).not.toBeNull();
    expect(Object.isFrozen(old)).toBe(true);
    expect(recognized).toBe(true);
    expect(events).toEqual([
      'hook',
      ['listener', old, true, false, null, 'signingOut'],
      outcomeError(refusedOutcome),
      ['next listener', old],
      ['subscriber', false, 'ended'],
    ]);
    expect(core.lifecycleErrors).toBe(1);
    core.postOutcome(outcomeInput('nested'));
    expect(core.snapshot().outcome?.id).toBe('nested');
    giveOwner(core, current);
    expect(core.ownerHandle()).not.toBe(old);
    expect(core.isOwner(old)).toBe(false);
    expect(core.isTokenOwner(current)).toBe(true);
    current.retired = true;
    expect(core.isOwner(core.ownerHandle())).toBe(false);
  });

  test('OPG25', () => {
    const build = state.createHostCore;
    const core = build({
      clock: createClock().clock,
      storageKey: STORAGE_KEY,
      lifecycle: { adopted() { throw new Error('test: adopted hook failed'); } },
    });
    const create = jest.spyOn(state, 'createHostCore').mockReturnValueOnce(core);
    try {
      const { host } = createTestHost();
      expect(host.lifecycleErrors).toBe(0);
      core.callHook('adopted', record());
      expect(host.lifecycleErrors).toBe(1);
      expect(Object.isFrozen(host)).toBe(true);
    } finally {
      create.mockRestore();
    }
  });

  test('G106_snapshotCopies', () => {
    const core = newCore();
    const input = { ...outcomeInput(), extra: [{ name: 'first' }] };
    const before = core.snapshot();
    expect(core.snapshot()).toBe(before);
    core.postOutcome(input);
    const seq = attach(core);
    const retained = core.snapshot();
    expect(retained).not.toBe(before);
    expect(core.snapshot()).toBe(retained);
    expect(retained.outcome).toMatchObject({ request: { seq }, result: 'pending', data: { extra: [{ name: 'first' }] } });
    const outcome = retained.outcome!;
    const extra = outcome.data?.extra as readonly { name: string }[];
    for (const frozen of [retained, outcome, outcome.request, outcome.request?.tag, outcome.data, extra, extra[0]]) {
      expect(frozen).toBeDefined();
      expect(Object.isFrozen(frozen)).toBe(true);
    }

    input.extra[0].name = 'changed';
    core.postOutcome({ ...outcomeInput('run', 'finished'), extra: [{ name: 'second' }] });
    expect(core.snapshot().outcome ?? {}).toMatchObject({ request: { seq }, result: 'pending', phase: 'finished' });
    core.publish(seq, 'completion', 'clean');
    expect(core.snapshot().outcome ?? {}).toMatchObject({ request: { seq }, result: 'clean', data: { extra: [{ name: 'second' }] } });
    expect(retained.outcome).toMatchObject({ request: { seq }, result: 'pending', phase: 'requested', data: { extra: [{ name: 'first' }] } });
  });

  test('T16_delivery', () => {
    const core = newCore();
    const rounds: [string, Snapshot][] = [];
    core.subscribe(() => {
      const snapshot = core.snapshot();
      rounds.push(['first', snapshot]);
      if (snapshot.outcome?.id === 'initial') {
        core.postOutcome(outcomeInput('second'));
        core.defer(() => postAndObserve(core, rounds));
        rounds.push(['still first', core.snapshot()]);
      }
      throw new Error('test: subscriber failed');
    });
    core.subscribe(() => { rounds.push(['last', core.snapshot()]); });

    core.postOutcome(outcomeInput('initial'));
    expect(rounds.map(([reader, snapshot]) => [reader, snapshot.outcome?.id])).toEqual([
      ['first', 'initial'], ['still first', 'initial'], ['last', 'initial'],
      ['first', 'second'], ['last', 'second'], ['first', 'third'], ['last', 'third'], ['resumed', 'third'],
    ]);
    expect(rounds[2][1]).toBe(rounds[0][1]);
    expect(rounds[4][1]).toBe(rounds[3][1]);
    expect(core.snapshot()).toBe(rounds[6][1]);
  });

  test('T19_disposeDuringRound', () => {
    const core = newCore();
    const observations: unknown[] = [];
    core.subscribe(() => { core.dispose(); });
    core.subscribe(() => {
      const handle = core.ownerHandle();
      observations.push(core.snapshot(), core.disposed, handle, core.isOwner(handle));
    });

    giveOwner(core);
    expect(observations).toEqual([expect.objectContaining({ state: 'signedIn' }), false, expect.any(Object), true]);
    expect(core.disposed).toBe(true);
    expect(core.ownerHandle()).toBeNull();
    expect(core.snapshot()).toBe(observations[0]);
  });

  test('OPG24', () => {
    const core = newCore();
    const good = { ...outcomeInput('good'), extra: { text: 'at call' } };
    const observed: unknown[] = [];
    const bad = Object.defineProperty(outcomeInput('bad'), 'extra', {
      enumerable: true,
      get() { observed.push('getter'); return 'value'; },
    });
    const rounds: Snapshot[] = [];
    core.subscribe(() => {
      const snapshot = core.snapshot();
      if (snapshot.outcome?.id !== 'initial') return;
      observed.push(errorOf(() => core.postOutcome(bad)));
      core.postOutcome(good);
      good.extra.text = 'changed';
      good.phase = 'changed';
      observed.push(core.snapshot());
    });
    core.subscribe(() => { rounds.push(core.snapshot()); });

    const deliveryError = errorOf(() => core.postOutcome(outcomeInput('initial')));
    expect(observed[0]).toEqual(outcomeError(invalidOutcome));
    expect(deliveryError).toBeUndefined();
    expect(observed).toEqual([invalidOutcome, rounds[0]]);
    expect(observed[1]).toBe(rounds[0]);
    expect(rounds.map(round => round.outcome?.id)).toEqual(['initial', 'good']);
    const outcome = rounds[1].outcome;
    expect(outcome).toMatchObject({ phase: 'requested', data: { extra: { text: 'at call' } } });
    expect(Object.isFrozen(outcome?.data?.extra)).toBe(true);
  });

  test('G109_repost', () => {
    const core = newCore();
    core.postOutcome(outcomeInput());
    const seq = attach(core);
    core.publish(seq, 'deadline', 'incomplete');
    const previous = core.snapshot().outcome;
    expect(previous ?? {}).toMatchObject({ id: 'run', kind: 'signout', request: { seq }, result: 'incomplete', obligation: 'incomplete' });

    core.postOutcome({ ...outcomeInput('run', 'retry'), result: 'clean', seq: 900, extra: true });
    expect(core.snapshot().outcome).toEqual({
      ...previous, phase: 'retry', data: { result: 'clean', seq: 900, extra: true },
    });
    core.publish(seq, 'completion', 'clean');
    expect(core.snapshot().outcome ?? {}).toMatchObject({ id: 'run', request: { seq }, result: 'clean' });
    expect(core.snapshot().outcome?.obligation).toBeUndefined();
  });

  test('G77_lineage', () => {
    const core = newCore();
    const startup = (id: string, data: Outcome['data'] = {}) => {
      const outcome: Outcome = { id, seq: ++core.nextSeq, kind: 'startup', notice: null, canRetry: false, data };
      core.commit(() => core.post(outcome));
    };
    startup('a');
    const first = attach(core, 'a');
    core.publish(first, 'deadline', 'incomplete');
    startup('b', { predecessor: 'a' });
    startup('c', { predecessor: 'b' });
    core.postOutcome(outcomeInput('unrelated'));
    expect(core.head('a')).toBe('c');
    expect(core.snapshot().outcome ?? {}).toMatchObject({ id: 'c', obligation: 'incomplete', notice: 'failed', canRetry: true });
    core.publish(first, 'completion', 'clean');
    expect(core.hasObligation()).toBe(false);
    expect(core.snapshot().outcome?.id).toBe('unrelated');
  });

  test('G77_publishedOrder', () => {
    const core = newCore();
    core.postOutcome(outcomeInput());
    const older = attach(core);
    core.publish(older, 'deadline', 'incomplete');
    expect(core.snapshot().outcome ?? {}).toMatchObject({ request: { seq: older }, result: 'incomplete' });
    const newer = attach(core);
    core.publish(newer, 'deadline', 'incomplete');
    const before = core.snapshot();
    core.publish(older, 'completion', 'clean');
    expect(core.snapshot()).toBe(before);
    expect(core.snapshot().outcome ?? {}).toMatchObject({ request: { seq: newer }, result: 'incomplete', obligation: 'incomplete' });
    core.publish(newer, 'completion', 'clean');
    expect(core.snapshot().outcome ?? {}).toMatchObject({ request: { seq: newer }, result: 'clean' });
    expect(core.snapshot().outcome?.obligation).toBeUndefined();
  });

  test.each([
    ['G107_cleanFirst', 'completion', 'clean'],
    ['G107_incompleteFirst', 'deadline', 'incomplete'],
  ] as const)('%s', (_id, kind, result) => {
    const core = newCore();
    core.postOutcome(outcomeInput());
    const older = attach(core);
    const latest = attach(core);
    const before = core.snapshot();
    core.publish(older, kind, result);
    expect(core.snapshot()).not.toBe(before);
    expect(core.snapshot().outcome ?? {}).toMatchObject({ request: { seq: latest }, result: 'pending' });
    expect(core.snapshot().outcome?.obligation).toBe(result === 'incomplete' ? 'incomplete' : undefined);
    core.publish(latest, 'completion', 'clean');
    expect(core.snapshot().outcome ?? {}).toMatchObject({ request: { seq: latest }, result: 'clean' });
    expect(core.snapshot().outcome?.obligation).toBeUndefined();
  });

  test('PG8_attachmentUndo', () => {
    const core = newCore();
    core.postOutcome(outcomeInput());
    const retained = attach(core);
    const before = core.snapshot();
    const subscriber = jest.fn();
    core.subscribe(subscriber);
    const seq = ++core.nextSeq;
    const undo = core.stageAttach({ seq, tag: { kind: 'signout' }, outcomeId: 'run' });

    expect(core.snapshot()).toBe(before);
    undo();
    core.commitAttach(seq);
    expect(core.snapshot()).toBe(before);
    expect(subscriber).not.toHaveBeenCalled();
    expect(core.snapshot().outcome?.request?.seq).toBe(retained);

    const next = attach(core);
    expect(subscriber).toHaveBeenCalledTimes(1);
    expect(core.snapshot().outcome ?? {}).toMatchObject({ id: 'run', request: { seq: next, tag: { run: 'caller-tag' } }, result: 'pending' });
  });

  test('PG14_fallback', () => {
    const core = newCore();
    const events: unknown[] = [];
    core.postOutcome(outcomeInput());
    core.subscribe(() => { events.push(['delivery', core.snapshot().outcome]); });
    const seq = ++core.nextSeq;
    core.commitFallback({ seq, tag: { kind: 'signout' }, outcomeId: 'run' }, () => { events.push('registered'); });
    expect(events).toEqual([
      'registered',
      ['delivery', expect.objectContaining({ request: { seq, tag: { kind: 'signout' } }, result: 'incomplete', obligation: 'incomplete' })],
    ]);
  });

  test('G112_pinned', () => {
    const core = newCore();
    core.commit(() => core.post({ id: 'boot', kind: 'startup', seq: 1, notice: null, canRetry: false, data: {} }));
    core.pinned = { value: 'signed-out-reload-v1' };
    core.publishPinned('boot');
    const published = core.snapshot();
    expect(published).toMatchObject({ startupMarker: 'signed-out-reload-v1', outcome: { data: { startupMarker: 'signed-out-reload-v1' } } });
    core.publishPinned('boot');
    expect(core.snapshot()).toBe(published);
    core.pinned = 'absent';
    core.publishPinned('boot');
    expect(core.snapshot()).toMatchObject({ startupMarker: null, outcome: { data: { startupMarker: null } } });
  });

  test('G119_cleanAfterRequirement', () => {
    const core = newCore();
    core.commit(() => { core.state = 'signedOut'; });
    core.postOutcome(outcomeInput());
    const older = attach(core);
    const requirement = { since: core.nextSeq };
    core.mustClean = requirement;
    core.publish(older, 'completion', 'clean');
    expect(core.snapshot().outcome?.result).toBe('clean');
    expect(core.mustClean).toBe(requirement);
    expect(core.canAdmit()).toBe(false);
    core.publish(attach(core), 'completion', 'clean');
    expect(core.mustClean).toBeNull();
    expect(core.canAdmit()).toBe(true);
  });

  test('PG20_disposeUnderGuard', () => {
    const core = newCore();
    const create = jest.spyOn(state, 'createHostCore').mockReturnValueOnce(core);
    try {
      const { host, subs } = createTestHost();
      core.commit(() => { core.state = 'signedOut'; });
      const before = host.snapshot();
      const hostile = rejectDuringInspection(() => host.dispose());
      expect(errorOf(() => host.postOutcome(hostile))).toEqual(outcomeError(invalidOutcome));
      expect(core.disposed).toBe(false);
      expect(host.snapshot()).toBe(before);
      expect(host.canAdmit()).toBe(true);

      host.postOutcome(outcomeInput());
      expect(subs.rounds.at(-1)?.outcome?.id).toBe('run');
      const final = host.snapshot();
      const count = subs.rounds.length;
      host.dispose();
      expect(core.disposed).toBe(true);
      expect(errorOf(() => host.postOutcome(outcomeInput('later')))).toEqual(outcomeError(refusedOutcome));
      expect(host.canAdmit()).toBe(false);
      expect(host.snapshot()).toBe(final);
      expect(subs.rounds).toHaveLength(count);
    } finally {
      create.mockRestore();
    }
  });

  test('T11_dispose', () => {
    const core = newCore();
    const current = giveOwner(core);
    const handle = core.ownerHandle();
    const hooks: string[] = [];
    const subscriber = jest.fn();
    const listener = jest.fn();
    core.subscribe(subscriber);
    core.onOwnershipLost(listener);
    core.onDispose(() => {
      hooks.push('first');
      throw new Error('test: disposal hook failed');
    });
    core.onDispose(() => { hooks.push('last'); });
    core.postOutcome(outcomeInput());
    const final = core.snapshot();
    expect(subscriber).toHaveBeenCalledTimes(1);
    expect(core.isOwner(handle)).toBe(true);

    const gen = core.startGen;
    core.dispose();
    core.dispose();
    expect(hooks).toEqual(['first', 'last']);
    expect(core.disposed).toBe(true);
    expect(core.startGen).toBe(gen + 1);
    expect(core.snapshot()).toBe(final);
    expect(core.ownerHandle()).toBeNull();
    expect(core.isOwner(handle)).toBe(false);
    expect(core.canAdmit()).toBe(false);
    expect(errorOf(() => core.postOutcome(outcomeInput('disposed')))).toEqual(outcomeError(refusedOutcome));
    expect(core.snapshot()).toBe(final);

    // Resume only the direct-core fixture to make retained registrations observable.
    core.disposed = false;
    endOwner(core, current);
    core.dispose();
    expect(core.snapshot().outcome?.id).toBe('ended');
    expect(subscriber).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
    expect(hooks).toEqual(['first', 'last']);
  });

  test('SA1_deferredPostAfterDispose', () => {
    const core = newCore();
    const requested: unknown[] = [];
    const seen: Snapshot[] = [];
    core.subscribe(() => {
      if (core.snapshot().outcome?.id !== 'first') return;
      core.postOutcome(outcomeInput('accepted'));
    });
    core.subscribe(() => {
      seen.push(core.snapshot());
      if (core.snapshot().outcome?.id !== 'accepted') return;
      core.dispose();
      requested.push(errorOf(() => core.postOutcome(outcomeInput('refused'))), core.disposed);
    });
    core.postOutcome(outcomeInput('first'));
    expect(requested).toEqual([undefined, false]);
    expect(seen.map(round => round.outcome?.id)).toEqual(['first', 'accepted']);
    expect(core.disposed).toBe(true);
    expect(core.snapshot()).toBe(seen[1]);
  });

  test('SA2_disposedRegistrations', () => {
    const core = newCore();
    const subscriber = jest.fn();
    const listener = jest.fn();
    const offSubscriber = core.subscribe(subscriber);
    const offListener = core.onOwnershipLost(listener);
    endOwner(core, giveOwner(core));
    expect(subscriber).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
    offSubscriber();
    offListener();

    core.dispose();
    const final = core.snapshot();
    const refusedSubscriber = core.subscribe(subscriber);
    const refusedListener = core.onOwnershipLost(listener);
    expect(core.snapshot()).toBe(final);
    expect(refusedSubscriber).toEqual(expect.any(Function));
    expect(refusedListener).toEqual(expect.any(Function));

    // Restore the internal fixture for a probe round and ownership loss.
    core.disposed = false;
    endOwner(core, giveOwner(core, record(2)));
    core.dispose();
    expect(core.snapshot().outcome?.id).toBe('ended');
    expect(subscriber).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
    refusedSubscriber();
    refusedListener();
  });

  test('PG41_clockGuard', () => {
    const core = newCore();
    const before = core.snapshot();
    const subscriber = jest.fn();
    const observations: unknown[] = [];
    const clockFailure = new Error('test: injected clock failed');
    const error = errorOf(() => core.callClock(() => {
      observations.push(core.inClock);
      observations.push(core.callClock(() => core.inClock));
      observations.push(core.inClock);
      observations.push(errorOf(() => core.postOutcome(outcomeInput())));
      observations.push(core.snapshot());
      core.subscribe(subscriber);
      throw clockFailure;
    }));

    expect(error).toBe(clockFailure);
    expect(observations).toEqual([1, 2, 1, outcomeError(refusedOutcome), before]);
    expect(observations[4]).toBe(before);
    expect(core.inClock).toBe(0);
    expect(core.snapshot()).toBe(before);
    core.postOutcome(outcomeInput());
    expect(core.snapshot().outcome?.id).toBe('run');
    expect(subscriber).toHaveBeenCalledTimes(1);
  });
});

function outcomeError(expected: TypeError) {
  return expect.objectContaining({ constructor: TypeError, message: expected.message });
}

function postAndObserve(core: HostCore, rounds: [string, Snapshot][]): void {
  core.postOutcome(outcomeInput('third'));
  rounds.push(['resumed', core.snapshot()]);
}
