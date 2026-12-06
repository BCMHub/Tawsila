import { afterEach, describe, expect, jest, test } from '@jest/globals';
import * as state from '../../../features/auth/host/state';
import type { ClientRecord, HostCore, Lifecycle } from '../../../features/auth/host/state';
import {
  changed, failuresOf, isValidSession, newDeadClient, newRecord, retire, retireLive,
} from '../../../features/auth/host/views';
import { assertNoOpenHolds, INVALID_SESSIONS, sessionJson, settle, STORAGE_KEY } from './harness';
import { createTestHost } from './testHost';

const USER_KEY = `${STORAGE_KEY}-user`;
const SESSION_KEYS = [STORAGE_KEY, USER_KEY, `${STORAGE_KEY}-code-verifier`, `${STORAGE_KEY}-flows-code-verifier`];
const SESSION = sessionJson();
const EMPTY_FAILURES = { read: 0, shape: 0, write: 0, remove: 0, suppressedRemove: 0 };
const CLIENT_OPTIONS = {
  storageKey: STORAGE_KEY,
  persistSession: true,
  autoRefreshToken: false,
  detectSessionInUrl: false,
  skipAutoInitialize: true,
};

function setup(lifecycle?: Partial<Lifecycle>) {
  const fixture = createTestHost({ lifecycle });
  const core = state.createHostCore(fixture.deps);
  const record = () => newRecord(core, fixture.probe.adapter, fixture.factory.newAuthClient);
  return { ...fixture, core, record };
}

function giveOwner(core: HostCore, record: ClientRecord) {
  core.commit(() => {
    core.state = 'signedIn';
    core.current = record;
    core.makeOwner(record);
  });
  return core.ownerHandle();
}

const viewOperations = [
  ['T1_deadGet', 'getItem', (record: ClientRecord) => record.view.getItem(STORAGE_KEY), SESSION, null],
  ['T1_deadSet', 'setItem', (record: ClientRecord) => record.view.setItem(STORAGE_KEY, SESSION), undefined, undefined],
  ['T1_deadRemove', 'removeItem', (record: ClientRecord) => record.view.removeItem(STORAGE_KEY), undefined, undefined],
] as const;

const invalidSessions = INVALID_SESSIONS.map(([name, bytes]) => [
  `T2_${name.replace(/-/g, ' minus ').replace(/[^A-Za-z0-9_]+/g, '_')}`, bytes,
] as const);

describe('views', () => {
  afterEach(assertNoOpenHolds);

  test.each(viewOperations)('%s', async (_id, op, call, liveValue, deadValue) => {
    const { core, raw, probe, record } = setup();
    await raw.setItem(STORAGE_KEY, SESSION);
    const live = record();

    await expect(call(live)).resolves.toBe(liveValue);
    expect(probe.log).toEqual([{ op, key: STORAGE_KEY, seq: 1 }]);

    await raw.setItem(STORAGE_KEY, SESSION);
    retire(core, live);
    const mark = probe.mark();
    await expect(call(live)).resolves.toBe(deadValue);
    expect(probe.since(mark)).toEqual([]);
    expect(await raw.getItem(STORAGE_KEY)).toBe(SESSION);
  });

  test('PG23_record', () => {
    const { record, factory, probe, native } = setup();
    const live = record();
    expect(factory.options[0]).toStrictEqual({ storage: live.view, ...CLIENT_OPTIONS });
    expect(factory.options[0].storage).toBe(live.view);
    expect(Object.getPrototypeOf(live.view)).toBe(Object.prototype);
    expect(Object.keys(live.view).sort()).toEqual(['getItem', 'removeItem', 'setItem']);
    expect(Object.isFrozen(live.view)).toBe(false);
    expect(probe.log).toEqual([]);
    expect(native.log).toEqual([]);
  });

  test('OPG22_deadClient', async () => {
    const { factory, raw, record, probe } = setup();
    await raw.setItem(STORAGE_KEY, SESSION);
    newDeadClient(factory.newAuthClient, STORAGE_KEY);
    const options = factory.options[0];
    expect(options).toStrictEqual({ storage: options?.storage, ...CLIENT_OPTIONS });
    await expect(options.storage.getItem(STORAGE_KEY)).resolves.toBeNull();
    await expect(options.storage.setItem(STORAGE_KEY, sessionJson({ access_token: 'other' }))).resolves.toBeUndefined();
    await expect(options.storage.removeItem(STORAGE_KEY)).resolves.toBeUndefined();
    expect(probe.log).toEqual([]);

    await expect(record().view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
    expect(probe.log).toEqual([{ op: 'getItem', key: STORAGE_KEY, seq: 1 }]);
  });

  test('T2_valid', async () => {
    const { raw, record } = setup();
    await raw.setItem(STORAGE_KEY, SESSION);
    const live = record();
    expect(isValidSession(SESSION)).toBe(true);
    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
    expect(live.lastMain).toBe('valid');
    expect(failuresOf(live)).toEqual(EMPTY_FAILURES);
  });

  test.each(invalidSessions)('%s', async (_id, bytes) => {
    const { raw, record } = setup();
    const live = record();
    await raw.setItem(STORAGE_KEY, bytes);

    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBeNull();
    expect(live.failures.shape).toBe(1);
    expect(live.lastMain).toBe('shape');
    expect(live.failures.read).toBe(0);
    expect(live.readSuspect).toBe(false);
    expect(isValidSession(bytes)).toBe(false);

    await raw.setItem(STORAGE_KEY, SESSION);
    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
    expect(live.lastMain).toBe('valid');
    expect(live.failures.shape).toBe(1);
  });

  test('G84_missing', async () => {
    const { raw, record, probe } = setup();
    const live = record();
    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBeNull();
    expect(live.lastMain).toBe('null');
    expect(live.readSuspect).toBe(false);
    expect(failuresOf(live)).toEqual(EMPTY_FAILURES);
    expect(probe.log).toEqual([{ op: 'getItem', key: STORAGE_KEY, seq: 1 }]);

    await raw.setItem(STORAGE_KEY, SESSION);
    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
  });

  test('T1_auxiliaryRead', async () => {
    const { native, raw, record } = setup();
    const live = record();
    await raw.setItem(STORAGE_KEY, SESSION);
    await raw.setItem(USER_KEY, 'auxiliary bytes');
    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
    await expect(live.view.getItem(USER_KEY)).resolves.toBe('auxiliary bytes');

    native.rejectNext(op => op.op === 'get' && op.key === USER_KEY);
    await expect(live.view.getItem(USER_KEY)).resolves.toBeNull();
    expect(live.lastMain).toBe('valid');
    expect(live.readSuspect).toBe(false);
    expect(failuresOf(live)).toEqual({ ...EMPTY_FAILURES, read: 1 });
    await expect(live.view.removeItem(USER_KEY)).resolves.toBeUndefined();
    expect(await raw.getItem(USER_KEY)).toBeNull();
  });

  test('T1_perRecordFailures', async () => {
    const { core, raw, native, record } = setup();
    const failing = record();
    const healthy = record();
    const before = failuresOf(failing);
    await raw.setItem(STORAGE_KEY, SESSION);

    native.rejectNext(op => op.op === 'get' && op.key === STORAGE_KEY);
    await expect(failing.view.getItem(STORAGE_KEY)).resolves.toBeNull();
    expect(failing.lastMain).toBe('failed');
    expect(failing.readSuspect).toBe(true);

    native.rejectNext(op => op.op === 'set' && op.key === USER_KEY);
    await expect(failing.view.setItem(USER_KEY, 'new user data')).resolves.toBeUndefined();

    native.rejectNext(op => op.op === 'delete' && op.key === USER_KEY);
    await expect(healthy.view.removeItem(USER_KEY)).resolves.toBeUndefined();
    expect(failuresOf(healthy)).toEqual({ ...EMPTY_FAILURES, remove: 1 });
    await expect(healthy.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);

    retire(core, failing);
    const after = failuresOf(failing);
    expect(after).toEqual({ ...EMPTY_FAILURES, read: 1, write: 1 });
    expect(Object.isFrozen(after)).toBe(true);
    expect(after).not.toBe(failing.failures);
    expect(before).toEqual(EMPTY_FAILURES);
    expect(changed(failing, before, 'read')).toBe(true);
    expect(changed(failing, before, 'write')).toBe(true);
    expect(changed(failing, before, 'remove')).toBe(false);
    expect(changed(failing, after, 'read')).toBe(false);
  });

  test('T6_readSuspect', async () => {
    const { raw, probe, native, record } = setup();
    const suspect = record();
    const healthy = record();
    for (const key of SESSION_KEYS) await raw.setItem(key, SESSION);
    native.rejectNext(op => op.op === 'get' && op.key === STORAGE_KEY);
    await expect(suspect.view.getItem(STORAGE_KEY)).resolves.toBeNull();
    expect(suspect.readSuspect).toBe(true);

    const mark = probe.mark();
    for (const key of SESSION_KEYS) {
      await expect(suspect.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
      await expect(suspect.view.removeItem(key)).resolves.toBeUndefined();
      expect(await raw.getItem(key)).toBe(SESSION);
    }
    expect(probe.since(mark).map(({ op, key }) => [op, key]))
      .toEqual(SESSION_KEYS.map(() => ['getItem', STORAGE_KEY]));
    expect(failuresOf(suspect)).toEqual({ ...EMPTY_FAILURES, read: 1, suppressedRemove: 4 });
    expect(suspect.readSuspect).toBe(true);

    const healthyMark = probe.mark();
    for (const key of SESSION_KEYS) {
      await expect(healthy.view.removeItem(key)).resolves.toBeUndefined();
      expect(await raw.getItem(key)).toBeNull();
    }
    expect(probe.since(healthyMark).map(({ op, key }) => [op, key]))
      .toEqual(SESSION_KEYS.map(key => ['removeItem', key]));
    expect(failuresOf(healthy)).toEqual(EMPTY_FAILURES);

    const otherKey = 'unrelated-key';
    await expect(suspect.view.removeItem(otherKey)).resolves.toBeUndefined();
    expect(probe.log.at(-1)).toMatchObject({ op: 'removeItem', key: otherKey });
    expect(failuresOf(suspect)).toEqual({ ...EMPTY_FAILURES, read: 1, remove: 1, suppressedRemove: 4 });
  });

  test.each([
    ['G101_ownerWrite', false],
    ['G101_throwingHook', true],
  ] as const)('%s', async (_id, throws) => {
    const order: string[] = [];
    const persistFailed = jest.fn((owner: ClientRecord) => {
      order.push(owner.persistFailed ? 'flag set at hook' : 'flag missing at hook');
      if (throws) throw new Error('test: persistFailed hook failed');
    });
    const { core, raw, native, record } = setup({ persistFailed });
    const owner = record();
    const unowned = record();
    giveOwner(core, owner);

    native.rejectNext(op => op.op === 'set' && op.key === STORAGE_KEY);
    await Promise.resolve(owner.view.setItem(STORAGE_KEY, SESSION)).then(() => { order.push('write resolved'); });
    expect(order).toEqual(['flag set at hook', 'write resolved']);
    expect(persistFailed).toHaveBeenCalledTimes(1);
    expect(persistFailed).toHaveBeenCalledWith(owner);
    expect(owner.persistFailed).toBe(true);
    expect(owner.failures.write).toBe(1);
    expect(core.lifecycleErrors).toBe(throws ? 1 : 0);

    native.rejectNext(op => op.op === 'set' && op.key === USER_KEY);
    await expect(owner.view.setItem(USER_KEY, 'user data')).resolves.toBeUndefined();
    native.rejectNext(op => op.op === 'set' && op.key === STORAGE_KEY);
    await expect(unowned.view.setItem(STORAGE_KEY, SESSION)).resolves.toBeUndefined();
    expect(owner.failures.write).toBe(2);
    expect(unowned.failures.write).toBe(1);
    expect(unowned.persistFailed).toBe(false);
    expect(persistFailed).toHaveBeenCalledTimes(1);

    await expect(owner.view.setItem(STORAGE_KEY, SESSION)).resolves.toBeUndefined();
    expect(await raw.getItem(STORAGE_KEY)).toBe(SESSION);
  });

  test('PG29_getItem', async () => {
    const { raw, probe, record } = setup();
    const live = record();
    await raw.setItem(STORAGE_KEY, SESSION);

    probe.throwSyncNext(op => op.op === 'getItem' && op.key === STORAGE_KEY);
    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBeNull();
    expect(live.failures.read).toBe(1);
    expect(live.lastMain).toBe('failed');
    expect(live.readSuspect).toBe(true);

    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
    expect(probe.since(1)).toEqual([{ op: 'getItem', key: STORAGE_KEY, seq: 2 }]);
  });

  test('PG29_setItem', async () => {
    const persistFailed = jest.fn<(record: ClientRecord) => void>();
    const { core, raw, probe, record } = setup({ persistFailed });
    const owner = record();
    giveOwner(core, owner);

    probe.throwSyncNext(op => op.op === 'setItem' && op.key === STORAGE_KEY);
    await expect(owner.view.setItem(STORAGE_KEY, SESSION)).resolves.toBeUndefined();
    expect(owner.failures.write).toBe(1);
    expect(owner.persistFailed).toBe(true);
    expect(persistFailed).toHaveBeenCalledTimes(1);
    expect(persistFailed).toHaveBeenCalledWith(owner);

    await expect(owner.view.setItem(STORAGE_KEY, SESSION)).resolves.toBeUndefined();
    expect(await raw.getItem(STORAGE_KEY)).toBe(SESSION);
    expect(probe.since(1)).toEqual([{ op: 'setItem', key: STORAGE_KEY, seq: 2 }]);
  });

  test('PG29_removeItem', async () => {
    const { raw, probe, record } = setup();
    const live = record();
    await raw.setItem(STORAGE_KEY, SESSION);

    probe.throwSyncNext(op => op.op === 'removeItem' && op.key === STORAGE_KEY);
    await expect(live.view.removeItem(STORAGE_KEY)).resolves.toBeUndefined();
    expect(live.failures.remove).toBe(1);
    expect(await raw.getItem(STORAGE_KEY)).toBe(SESSION);

    await expect(live.view.removeItem(STORAGE_KEY)).resolves.toBeUndefined();
    expect(await raw.getItem(STORAGE_KEY)).toBeNull();
    expect(probe.since(1)).toEqual([{ op: 'removeItem', key: STORAGE_KEY, seq: 2 }]);
  });

  test.each([
    ['G88_main', STORAGE_KEY, 'valid'],
    ['G88_auxiliary', USER_KEY, 'none'],
  ] as const)('%s', async (_id, key, lastMain) => {
    const { core, raw, native, record } = setup();
    await raw.setItem(key, SESSION);
    const live = record();
    const retiring = record();

    const heldLive = native.hold(op => op.op === 'get' && op.key === key);
    const liveRead = live.view.getItem(key);
    await heldLive.arrived;
    heldLive.release();
    await expect(liveRead).resolves.toBe(SESSION);

    const heldRetiring = native.hold(op => op.op === 'get' && op.key === key);
    const retiringRead = retiring.view.getItem(key);
    await heldRetiring.arrived;
    retire(core, retiring);
    heldRetiring.release();

    await expect(retiringRead).resolves.toBeNull();
    expect(retiring.lastMain).toBe(lastMain);
    expect(failuresOf(retiring)).toEqual(EMPTY_FAILURES);
  });

  test('T1_retiredReadRejection', async () => {
    const { core, raw, native, record } = setup();
    const live = record();
    const retiring = record();
    await raw.setItem(STORAGE_KEY, SESSION);
    await expect(live.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);

    const held = native.hold(op => op.op === 'get' && op.key === STORAGE_KEY);
    const pending = retiring.view.getItem(STORAGE_KEY);
    await held.arrived;
    retire(core, retiring);
    held.fail();

    await expect(pending).resolves.toBeNull();
    expect(failuresOf(retiring)).toEqual({ ...EMPTY_FAILURES, read: 1 });
    expect(retiring.lastMain).toBe('failed');
    expect(retiring.readSuspect).toBe(true);
    expect(failuresOf(live)).toEqual(EMPTY_FAILURES);
  });

  test('G100_drain', async () => {
    const { core, native, raw, record } = setup();
    const live = record();
    await raw.setItem(STORAGE_KEY, SESSION);
    const readHold = native.hold(op => op.op === 'get' && op.key === STORAGE_KEY);
    const writeHold = native.hold(op => op.op === 'set' && op.key === USER_KEY);
    const read = live.view.getItem(STORAGE_KEY);
    const write = live.view.setItem(USER_KEY, 'user data');
    await readHold.arrived;
    retire(core, live);
    const drain = live.drain!;
    let settled = false;
    void drain.then(() => { settled = true; });

    readHold.release();
    await writeHold.arrived;
    try {
      await settle();
      expect(settled).toBe(false);
      expect(live.inflight.size).toBe(1);
    } finally {
      writeHold.fail();
    }
    await expect(read).resolves.toBeNull();
    await expect(write).resolves.toBeUndefined();
    await expect(drain).resolves.toBeUndefined();
    expect(settled).toBe(true);
    expect(live.inflight.size).toBe(0);
    expect(live.failures.write).toBe(1);
  });

  test('T1_retire', () => {
    const retired = jest.fn<(record: ClientRecord) => void>();
    const { core, record } = setup({ retired });
    const current = record();
    const leaving = record();
    const provisional = record();
    const handle = giveOwner(core, current);
    core.leaving = leaving;
    core.provisional = provisional;
    expect(core.isOwner(handle)).toBe(true);
    const before = core.snapshot();

    retire(core, current);
    expect(core.current).toBeNull();
    expect(core.leaving).toBe(leaving);
    expect(core.provisional).toBe(provisional);
    expect(core.isOwner(handle)).toBe(false);
    expect(core.dropOwner(current)).toBeNull();
    expect(current.retired).toBe(true);
    const drain = current.drain;
    retire(core, current);
    expect(retired).toHaveBeenCalledTimes(1);
    expect(current.drain).toBe(drain);

    retire(core, leaving);
    retire(core, provisional);
    expect(core.leaving).toBeNull();
    expect(core.provisional).toBeNull();
    expect(retired.mock.calls.map(([record]) => record)).toEqual([current, leaving, provisional]);
    expect(core.snapshot()).toBe(before);
  });

  test('retireLive_allSlots', async () => {
    const retireOrder: number[] = [];
    const { core, raw, probe, record } = setup({ retired: retired => { retireOrder.push(retired.id); } });
    const provisional = record();
    const current = record();
    const leaving = record();
    const unrelated = record();
    core.provisional = provisional;
    giveOwner(core, current);
    core.leaving = leaving;
    await raw.setItem(STORAGE_KEY, SESSION);

    retireLive(core);
    expect(current.retired).toBe(true);
    expect(provisional.retired).toBe(true);
    expect(leaving.retired).toBe(true);
    expect(retireOrder).toEqual([provisional.id, current.id, leaving.id]);
    expect([core.provisional, core.current, core.leaving]).toEqual([null, null, null]);
    for (const retired of [provisional, current, leaving]) {
      await expect(retired.view.getItem(STORAGE_KEY)).resolves.toBeNull();
    }
    expect(probe.log).toEqual([]);

    await expect(unrelated.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
    expect(probe.log).toEqual([{ op: 'getItem', key: STORAGE_KEY, seq: 1 }]);
  });

  test('PG15_disposalHook', async () => {
    const retired = jest.fn<(record: ClientRecord) => void>();
    const { core, record, raw, probe } = setup({ retired });
    const provisional = record();
    core.provisional = provisional;
    await raw.setItem(STORAGE_KEY, SESSION);

    const create = jest.spyOn(state, 'createHostCore').mockReturnValueOnce(core);
    try {
      const { host } = createTestHost();
      await expect(provisional.view.getItem(STORAGE_KEY)).resolves.toBe(SESSION);
      const mark = probe.mark();

      host.dispose();
      expect(provisional.retired).toBe(true);
      expect(core.provisional).toBeNull();
      expect(retired).toHaveBeenCalledTimes(1);
      expect(retired).toHaveBeenCalledWith(provisional);
      await expect(provisional.view.getItem(STORAGE_KEY)).resolves.toBeNull();
      expect(probe.since(mark)).toEqual([]);
    } finally {
      create.mockRestore();
    }
  });

  test('T1_sdkEmptySignOut', async () => {
    const { probe, record } = setup();
    const live = record();
    const before = failuresOf(live);
    expect(probe.log).toEqual([]);

    await expect(live.client.signOut({ scope: 'local' })).resolves.toEqual({ error: null });
    expect(probe.log[0]).toEqual({ op: 'getItem', key: STORAGE_KEY, seq: 1 });
    expect(failuresOf(live)).toEqual(before);
    expect(live.lastMain).toBe('null');
    expect(live.readSuspect).toBe(false);
  });
});
