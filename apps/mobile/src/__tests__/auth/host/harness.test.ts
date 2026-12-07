import { afterEach, describe, expect, it } from '@jest/globals';
import type { HostClientOptions, StorageView } from '../../../features/auth/host/state';
import { createSecureStorage } from '../../../features/auth/secureStorage';
import {
  assertNoOpenHolds, createAdapterProbe, createAuthClientFactory, createClock, createFileDouble,
  createNativeStore, invalidGrant, nowSec, sessionJson, settle, spyOnView, STORAGE_KEY, tokenResponse,
} from './harness';

const USER_KEY = STORAGE_KEY + '-user';

function hostOptions(storage: StorageView): HostClientOptions {
  return {
    storage, storageKey: STORAGE_KEY, persistSession: true, autoRefreshToken: false,
    detectSessionInUrl: false, skipAutoInitialize: true,
  };
}

describe('harness', () => {
  afterEach(assertNoOpenHolds);

  it('E8_nativeOps', async () => {
    const { store, map, log } = createNativeStore();
    await store.setItemAsync(STORAGE_KEY, 'session');
    expect(map.get(STORAGE_KEY)).toBe('session');
    await expect(store.getItemAsync(STORAGE_KEY)).resolves.toBe('session');
    await store.deleteItemAsync(STORAGE_KEY);
    expect(map.has(STORAGE_KEY)).toBe(false);
    await expect(store.getItemAsync(STORAGE_KEY)).resolves.toBeNull();
    expect(log).toEqual([
      { op: 'set', key: STORAGE_KEY, seq: 1 },
      { op: 'get', key: STORAGE_KEY, seq: 2 },
      { op: 'delete', key: STORAGE_KEY, seq: 3 },
      { op: 'get', key: STORAGE_KEY, seq: 4 },
    ]);
  });

  // [mutation-red] (a)
  it('SB17_nativeHoldArrival', async () => {
    const native = createNativeStore();
    native.map.set(STORAGE_KEY, 'held');
    const hold = native.hold(op => op.op === 'get' && op.key === STORAGE_KEY);
    try {
      let arrived = false;
      void hold.arrived.then(() => { arrived = true; });
      await native.store.setItemAsync(USER_KEY, 'other');
      await expect(native.store.getItemAsync(USER_KEY)).resolves.toBe('other');
      expect(arrived).toBe(false);

      const read = native.store.getItemAsync(STORAGE_KEY);
      let delivered = false;
      void read.then(() => { delivered = true; });
      await hold.arrived;
      expect(native.log.at(-1)).toMatchObject({ op: 'get', key: STORAGE_KEY });
      await settle();
      expect(delivered).toBe(false);
      hold.release();
      await expect(read).resolves.toBe('held');
    } finally {
      hold.release();
    }
  });

  // [mutation-red] (f)
  it('E8_nativeHoldFailure', async () => {
    const native = createNativeStore();
    native.map.set(STORAGE_KEY, 'session');
    const hold = native.hold(op => op.op === 'delete' && op.key === STORAGE_KEY);
    const deletion = native.store.deleteItemAsync(STORAGE_KEY);
    const observed = deletion.then(() => 'resolved', (error: unknown) => error);
    await hold.arrived;
    const fault = new Error('held delete');
    hold.fail(fault);
    await expect(observed).resolves.toBe(fault);
    expect(native.map.get(STORAGE_KEY)).toBe('session');
    await native.store.deleteItemAsync(STORAGE_KEY);
    expect(native.map.has(STORAGE_KEY)).toBe(false);
  });

  it('E8_nativeRejectOnce', async () => {
    const native = createNativeStore();
    native.map.set(STORAGE_KEY, 'session');
    const fault = new Error('native read');
    native.rejectNext(op => op.op === 'get' && op.key === STORAGE_KEY, fault);
    await native.store.getItemAsync(USER_KEY);
    await expect(native.store.getItemAsync(STORAGE_KEY)).rejects.toBe(fault);
    await expect(native.store.getItemAsync(STORAGE_KEY)).resolves.toBe('session');
  });

  it('PG5_probeSyncThrow', async () => {
    const native = createNativeStore();
    const probe = createAdapterProbe(createSecureStorage(native.store));
    probe.throwSyncNext(op => op.op === 'removeItem' && op.key === STORAGE_KEY);
    expect(() => probe.adapter.removeItem(STORAGE_KEY)).toThrow('probe: sync throw');

    const before = native.log.length;
    await expect(probe.adapter.getItem(USER_KEY)).resolves.toBeNull();
    expect(native.log.length).toBeGreaterThan(before);
    expect(native.log[before]).toMatchObject({ op: 'get', key: USER_KEY });
    expect(probe.log.at(-1)).toMatchObject({ op: 'getItem', key: USER_KEY });
  });

  it('PG5_probeMark', async () => {
    const native = createNativeStore();
    const probe = createAdapterProbe(createSecureStorage(native.store));
    await probe.adapter.setItem(STORAGE_KEY, 'written');
    const mark = probe.mark();
    expect(mark).toBe(1);
    await expect(probe.adapter.getItem(STORAGE_KEY)).resolves.toBe('written');
    expect(probe.since(mark)).toEqual([{ op: 'getItem', key: STORAGE_KEY, seq: 2 }]);
    expect(probe.since(probe.mark())).toEqual([]);
  });

  it('E8_clockDueOrder', () => {
    const { clock, advance, pending } = createClock(100);
    const fired: number[] = [];
    clock.setTimeout(() => fired.push(clock.now()), 20);
    clock.setTimeout(() => fired.push(clock.now()), 10);
    const cleared = clock.setTimeout(() => fired.push(-1), 5);
    expect(pending()).toBe(3);
    clock.clearTimeout(cleared);
    expect(pending()).toBe(2);
    advance(20);
    expect(fired).toEqual([110, 120]);
    expect(clock.now()).toBe(120);
    expect(pending()).toBe(0);
  });

  // [mutation-red] (c)
  it('E8_clockDelay', () => {
    const { clock, advance, delayTimers, pending } = createClock();
    const fired: string[] = [];
    clock.setTimeout(() => fired.push('due'), 10);
    delayTimers(true);
    advance(20);
    expect(fired).toEqual([]);
    expect(pending()).toBe(1);
    delayTimers(false);
    advance(0);
    expect(fired).toEqual(['due']);
    expect(pending()).toBe(0);
  });

  it('E8_clockThrowOnce', () => {
    const { clock, advance, pending, throwOnNextSetTimeout } = createClock();
    const fired: string[] = [];
    throwOnNextSetTimeout();
    expect(() => clock.setTimeout(() => fired.push('fault'), 0)).toThrow('clock: setTimeout');
    expect(pending()).toBe(0);
    clock.setTimeout(() => fired.push('armed'), 1);
    expect(pending()).toBe(1);
    advance(1);
    expect(fired).toEqual(['armed']);
  });

  // [mutation-red] (d)
  it('PG4_fileWriteFaults', async () => {
    const file = createFileDouble('before');
    const handle = await file.getFile();
    file.throwSyncOnNextWrite();
    expect(() => {
      // A returned rejected promise is the mutant and must be observed.
      void handle.write('ignored').catch(() => undefined);
    }).toThrow('file: sync write');
    expect(file.bytes()).toBe('before');

    file.rejectNextWrite('x');
    const rejection = handle.write('ignored');
    await expect(rejection).rejects.toThrow('file: write rejected');
    expect(file.bytes()).toBe('x');
    await expect(handle.write('after')).resolves.toBeUndefined();
    await expect(handle.text()).resolves.toBe('after');
  });

  it('E8_fileGetOnce', async () => {
    const file = createFileDouble('text');
    file.failGetFile(1);
    await expect(file.getFile()).rejects.toThrow('file: getFile');
    const handle = await file.getFile();
    await expect(handle.text()).resolves.toBe('text');
    expect(file.calls.getFile).toBe(2);
  });

  it('PG35_factoryView', async () => {
    const native = createNativeStore();
    const view = createSecureStorage(native.store);
    const spy = spyOnView(view);
    const options = hostOptions(view);
    const factory = createAuthClientFactory();
    const client = factory.newAuthClient(options);
    expect(factory.options[0]).toBe(options);
    await expect(client.initialize()).resolves.toEqual({ error: null });
    expect(spy.calls).toContainEqual({ op: 'getItem', key: STORAGE_KEY, value: null });
  });

  // [mutation-red] (b)
  it('PG26_viewGate', async () => {
    const native = createNativeStore();
    const view = createSecureStorage(native.store);
    await view.setItem(STORAGE_KEY, 'session');
    const spy = spyOnView(view);
    const nativeHold = native.hold(op => op.op === 'get' && op.key === STORAGE_KEY);
    const gate = spy.gate(call => call.op === 'getItem' && call.key === STORAGE_KEY);
    try {
      let gateSettled = false;
      void gate.settled.then(() => { gateSettled = true; });
      const read = view.getItem(STORAGE_KEY);
      let delivered = false;
      void read.then(() => { delivered = true; });

      await nativeHold.arrived;
      await settle();
      expect(gateSettled).toBe(false);
      expect(spy.trace).toEqual([]);

      nativeHold.release();
      await gate.settled;
      expect(spy.trace).toEqual([
        { event: 'settled', op: 'getItem', key: STORAGE_KEY, value: 'session', n: 1 },
      ]);
      await settle();
      expect(delivered).toBe(false);
      expect(spy.calls).toEqual([]);

      gate.release();
      await expect(read).resolves.toBe('session');
      expect(spy.calls).toEqual([{ op: 'getItem', key: STORAGE_KEY, value: 'session' }]);
      expect(spy.trace.at(-1)).toEqual(
        { event: 'delivered', op: 'getItem', key: STORAGE_KEY, value: 'session', n: 2 },
      );
    } finally {
      nativeHold.release();
      gate.release();
    }
  });

  // [mutation-red] (e)
  it('SB5_viewTraceSignal', async () => {
    const view = createSecureStorage(createNativeStore().store);
    const spy = spyOnView(view);
    const next = spy.onCall(call => call.op === 'getItem' && call.key === STORAGE_KEY);
    let signaled = false;
    void next.then(() => { signaled = true; });

    await expect(view.getItem(USER_KEY)).resolves.toBeNull();
    expect(signaled).toBe(false);

    await expect(view.getItem(STORAGE_KEY)).resolves.toBeNull();
    await expect(next).resolves.toEqual({ op: 'getItem', key: STORAGE_KEY, value: null });
    expect(spy.trace.map(({ event, key, n }) => [event, key, n])).toEqual([
      ['settled', USER_KEY, 1], ['delivered', USER_KEY, 2],
      ['settled', STORAGE_KEY, 3], ['delivered', STORAGE_KEY, 4],
    ]);
  });

  // [mutation-red] (g)
  it('E8_factoryReplies', async () => {
    const factory = createAuthClientFactory();
    const client = factory.newAuthClient(hostOptions(createSecureStorage(createNativeStore().store)));
    const match = (url: string, method: string) => new URL(url).pathname === '/auth/v1/admin/users' && method === 'GET';
    factory.respond(match, () => Response.json({ users: [{ id: 'ordinary' }] }));
    const ordinary = await client.admin.listUsers({ page: 1 });
    expect(ordinary.error).toBeNull();
    expect(ordinary.data.users).toEqual([{ id: 'ordinary' }]);

    const hold = factory.hold(match);
    const reply = Response.json({ users: [{ id: 'held' }] });
    try {
      const request = client.admin.listUsers({ page: 2 });
      let replied = false;
      void request.then(() => { replied = true; });
      await hold.arrived;
      expect(factory.requests).toEqual([
        { url: 'http://127.0.0.1:54321/auth/v1/admin/users?page=1&per_page=', method: 'GET', body: undefined },
        { url: 'http://127.0.0.1:54321/auth/v1/admin/users?page=2&per_page=', method: 'GET', body: undefined },
      ]);
      await settle();
      expect(replied).toBe(false);
      hold.release(reply);
      const held = await request;
      expect(held.error).toBeNull();
      expect(held.data.users).toEqual([{ id: 'held' }]);
    } finally {
      hold.release(reply);
    }
  });

  it('PG23_refreshFixture', async () => {
    const response = tokenResponse();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.expires_in).toBeGreaterThan(0);
    expect(body).toMatchObject({ access_token: 'at-2', refresh_token: 'rt-2', token_type: 'bearer', user: { id: 'u1' } });
  });

  it('E1_invalidGrantFixture', async () => {
    const reply = invalidGrant();
    expect(reply.status).toBe(400);
    await expect(reply.json()).resolves.toEqual({
      error: 'invalid_grant',
      error_description: 'Invalid Refresh Token: Refresh Token Not Found',
    });
  });

  it('E3_sessionExpiry', () => {
    const before = Math.floor(Date.now() / 1000);
    const session = JSON.parse(sessionJson());
    expect(Math.abs(session.expires_at - (nowSec() + 3600))).toBeLessThanOrEqual(5);
    expect(nowSec()).toBeGreaterThanOrEqual(before);
  });

  // [mutation-red] (h)
  it('E8_openHoldGuard', async () => {
    const native = createNativeStore();
    native.map.set(STORAGE_KEY, 'session');
    const hold = native.hold(op => op.op === 'get' && op.key === STORAGE_KEY);
    const read = native.store.getItemAsync(STORAGE_KEY);
    await hold.arrived;
    expect(assertNoOpenHolds).toThrow('harness: 1 open hold');
    await expect(read).resolves.toBe('session');

    const released = native.hold(op => op.op === 'get' && op.key === STORAGE_KEY);
    const anotherRead = native.store.getItemAsync(STORAGE_KEY);
    await released.arrived;
    released.release();
    await expect(anotherRead).resolves.toBe('session');
    expect(assertNoOpenHolds).not.toThrow();
  });
});
