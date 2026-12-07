import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { createAuthHost } from '../../../features/auth/host';
import type { AuthHostDeps } from '../../../features/auth/host';
import * as clients from '../../../features/auth/host/clients';
import type { HostEvent } from '../../../features/auth/host/clients';
import * as data from '../../../features/auth/host/data';
import * as session from '../../../features/auth/host/session';
import type { AuthClientInstance, ClientRecord } from '../../../features/auth/host/state';
import {
  assertNoOpenHolds, sessionJson, settle, spyOnView, tokenResponse,
} from './harness';
import {
  createAppStateSource, createClientInterceptor, createRecordingTransport, createSessionFixture, sdkInternals,
} from './host2Harness';
import { createTestHost } from './testHost';

jest.mock('@supabase/supabase-js', () => {
  const actual = jest.requireActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js');
  const createClient: typeof actual.createClient = (...args) => mockClientInterceptor.wrap(actual.createClient)(...args);
  return { ...actual, createClient };
});

type TestHost = ReturnType<typeof createTestHost>;
type TestedHost = TestHost['host'];
type SdkCallback = (event: AuthChangeEvent, session: Session | null) => void | Promise<void>;
type AppStateDouble = ReturnType<typeof createAppStateSource>;

const mockClientInterceptor = createClientInterceptor();
const sdkNow = 1_800_000_000_000;
const signOut = { id: 'run', kind: 'signout', phase: 'requested' };
const refreshGrant = (url: string) => new URL(url).searchParams.get('grant_type') === 'refresh_token';
const hosts: TestedHost[] = [];
const releases: (() => void)[] = [];

function makeHost(options?: Parameters<typeof createTestHost>[0]): TestHost {
  const fixture = createTestHost(options);
  hosts.push(fixture.host);
  return fixture;
}

function compose(deps: AuthHostDeps): TestedHost {
  const host = createAuthHost(deps);
  hosts.push(host);
  return host;
}

function hold() {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  releases.push(released.resolve);
  return {
    arrived: arrived.promise,
    release: () => released.resolve(),
    async enter() {
      arrived.resolve();
      await released.promise;
    },
  };
}

function recordEvents(host: TestedHost): HostEvent[] {
  const events: HostEvent[] = [];
  host.onEvent(event => { events.push(event); });
  return events;
}

function sdkFixture(appState: AppStateDouble = createAppStateSource('background'), configure?: (c: AuthClientInstance) => void) {
  const initial = Promise.withResolvers<Session | null>();
  const callbacks: { event: AuthChangeEvent; session: Session | null; before: number; after: number; result: unknown }[] = [];
  const sdkClients: AuthClientInstance[] = [];
  let bridge: SdkCallback | undefined;
  const fixture = makeHost({
    appState,
    wrapAuthClient(client) {
      sdkClients.push(client);
      const register = client.onAuthStateChange.bind(client);
      jest.spyOn(client, 'onAuthStateChange').mockImplementation(callback => {
        bridge = callback;
        return register((event, session) => {
          const before = fixture.host.sessionEventRev();
          const result = callback(event, session);
          callbacks.push({ event, session, before, after: fixture.host.sessionEventRev(), result });
          if (event === 'INITIAL_SESSION') initial.resolve(session);
          return result;
        });
      });
      configure?.(client);
      return client;
    },
  });
  fixture.factory.respond(refreshGrant, tokenResponse);
  return {
    ...fixture,
    appState,
    sdkClients,
    callbacks,
    async adopt() {
      await fixture.toSignedIn();
      const initialSession = await initial.promise;
      expect(initialSession?.access_token).toBe('at-1');
      expect(fixture.factory.requests).toEqual([]);
      return sdkClients[0];
    },
    invoke(event: AuthChangeEvent, value: Session | null) {
      const before = fixture.host.sessionEventRev();
      const result = bridge!(event, value);
      return { before, after: fixture.host.sessionEventRev(), result };
    },
  };
}

function stopTimers(client: AuthClientInstance) {
  const sdk = sdkInternals(client);
  expect(sdk.autoRefreshTicker).toBeNull();
  expect(sdk.autoRefreshTickTimeout).toBeNull();
}

function sessionDouble() {
  const actual = session.createSession;
  const pending = Promise.withResolvers<session.ReadResult>();
  const release = () => pending.resolve({ kind: 'timeout', deadline: 15_000 });
  releases.push(release);
  const teardown = jest.fn(() => pending.resolve({ kind: 'stale', deadline: 15_000 }));
  jest.spyOn(session, 'createSession').mockImplementation(deps => ({
    ...actual(deps), readSession: () => pending.promise, teardown,
  }));
  return { teardown };
}

describe('clients', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: sdkNow, doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
  });

  afterEach(async () => {
    try {
      for (const release of releases.splice(0).reverse()) release();
      for (const host of hosts.splice(0).reverse()) host.dispose();
      assertNoOpenHolds();
      await settle();
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
      mockClientInterceptor.captures.length = 0;
    }
  });

  it('C1_exclusive', () => {
    const f = makeHost();
    const appState = createAppStateSource('background');
    const adopted = jest.fn();
    const readCoreInput = jest.fn(() => f.clock.clock);
    const both = { ...f.deps, appState, lifecycle: { adopted } };
    Object.defineProperty(both, 'clock', { get: readCoreInput, enumerable: true });
    expect(() => compose(both)).toThrow(new TypeError('lifecycle and appState are exclusive'));
    expect(readCoreInput).not.toHaveBeenCalled();
    expect(appState.calls.add).toBe(0);
    const accepted = compose({ ...f.deps, appState });
    expect(appState.calls.add).toBe(1);
    expect(Object.isFrozen(accepted)).toBe(true);
  });

  it('C1_host1', async () => {
    const adopted = jest.fn<(record: ClientRecord) => void>();
    const f = makeHost({ lifecycle: { adopted } });
    const events = recordEvents(f.host);
    await f.toSignedIn();

    expect(adopted).toHaveBeenCalledTimes(1);
    expect(adopted.mock.calls[0][0].view).toBe(f.factory.options[0].storage);
    expect(f.host.sessionEventRev()).toBe(0);
    expect(events).toEqual([]);

    const handle = f.host.ownerHandle()!;
    const required = new TypeError('HOST-2 mode required');
    expect(() => f.host.dataClient(null)).toThrow(required);
    expect(() => f.host.sessionStatus(handle)).toThrow(required);
    expect(() => f.host.retryCleanup('run', 1)).toThrow(required);
    await expect(f.host.accessToken()).rejects.toThrow(required);
    await expect(f.host.dataFetch('https://tawsila.example/rest/v1/t')).rejects.toThrow(required);
    await expect(f.host.readSession(handle, 'session')).rejects.toThrow(required);
    await expect(f.host.sessionOf(handle)).rejects.toThrow(required);
    await expect(f.host.endSession(handle)).rejects.toThrow(required);

    const control = sdkFixture();
    const delivered = recordEvents(control.host);
    await control.adopt();
    control.invoke('SIGNED_OUT', null);
    jest.runOnlyPendingTimers();
    expect(delivered).toHaveLength(1);
  });

  it('C1_bridgeDispose', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const dispose = jest.spyOn(client, 'dispose');
    expect(client.onAuthStateChange).toHaveBeenCalledTimes(1);
    expect(sdkInternals(client).stateChangeEmitters.size).toBe(1);
    f.host.dispose();
    await settle();
    f.host.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(sdkInternals(client).stateChangeEmitters.size).toBe(0);
  });

  it('PG1_readOnce', () => {
    const f = makeHost();
    const appState = createAppStateSource('background');
    const transport = createRecordingTransport();
    const createData = jest.spyOn(data, 'createData');
    const readFetch = jest.fn(() => transport.fetch);
    const readKey = jest.fn(() => 'test-publishable-key');
    const readUrl = jest.fn(() => 'https://tawsila.example/base');
    const deps = { ...f.deps, appState };
    Object.defineProperties(deps, {
      fetch: { get: readFetch, enumerable: true },
      publishableKey: { get: readKey, enumerable: true },
      dataUrl: { get: readUrl, enumerable: true },
    });
    compose(deps);
    expect([readFetch.mock.calls.length, readKey.mock.calls.length, readUrl.mock.calls.length]).toEqual([1, 1, 1]);
    expect(createData).toHaveBeenCalledWith(expect.objectContaining({
      transport: transport.fetch, publishableKey: 'test-publishable-key',
      dataUrl: 'https://tawsila.example/base', restBase: 'https://tawsila.example/base/rest/v1/',
    }));
  });

  it.each(['fetch', 'publishableKey', 'dataUrl'] as const)('PG32_throwing_%s', field => {
    const f = makeHost();
    const appState = createAppStateSource('background');
    const error = new Error(`read ${field}`);
    const deps = { ...f.deps, appState };
    Object.defineProperty(deps, field, { get() { throw error; }, enumerable: true });
    expect(() => compose(deps)).toThrow(error);
    expect(appState.calls).toEqual({ add: 0, remove: 0 });
    compose({ ...f.deps, appState });
    expect(appState.calls.add).toBe(1);
  });

  it('PG3_disposeSeams', async () => {
    const { teardown } = sessionDouble();
    const actual = data.createData;
    const controller = new AbortController();
    jest.spyOn(data, 'createData').mockImplementation(deps => ({
      ...actual(deps), teardown: () => controller.abort(),
    }));
    const f = sdkFixture();
    await f.adopt();
    let result: session.ReadResult | undefined;
    const read = f.host.readSession(f.host.ownerHandle()!, 'session').then(value => { result = value; });
    await settle();
    expect(result).toBeUndefined();
    expect(controller.signal.aborted).toBe(false);

    f.host.dispose();
    expect(controller.signal.aborted).toBe(true);
    await Promise.resolve();
    expect(result).toEqual({ kind: 'stale', deadline: 15_000 });
    expect(teardown).toHaveBeenCalledTimes(1);
    await read;
  });

  it('PG39_removeThrows', async () => {
    const { teardown } = sessionDouble();
    const appState = createAppStateSource('background');
    const f = sdkFixture(appState);
    await f.adopt();
    const events = recordEvents(f.host);
    f.invoke('SIGNED_OUT', null);
    expect(jest.getTimerCount()).toBe(1);
    let result: session.ReadResult | undefined;
    const read = f.host.readSession(f.host.ownerHandle()!, 'session').then(value => { result = value; });
    await settle();
    expect(result).toBeUndefined();

    appState.faults.remove = true;
    f.host.dispose();
    await Promise.resolve();
    expect(result).toEqual({ kind: 'stale', deadline: 15_000 });
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(f.host.lifecycleErrors).toBe(1);
    expect(appState.calls.remove).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
    expect(events).toEqual([]);
    await read;
  });

  it('F3_host2Options', async () => {
    const createClients = jest.spyOn(clients, 'createClients');
    const f = sdkFixture();
    await f.adopt();
    const built = createClients.mock.results[0].value as ReturnType<typeof clients.createClients>;
    const [record] = built.__records();
    expect(f.factory.options).toHaveLength(1);
    const [options] = f.factory.options;
    expect(options).toEqual({
      storage: record.view,
      storageKey: f.storageKey,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      skipAutoInitialize: true,
    });
    expect(Object.keys(options.storage).sort()).toEqual(['getItem', 'removeItem', 'setItem']);
    const key = `${f.storageKey}-user`;
    await options.storage.setItem(key, 'user bytes');
    await expect(f.raw.getItem(key)).resolves.toBe('user bytes');
    await options.storage.removeItem(key);
    await expect(f.raw.getItem(key)).resolves.toBeNull();
    expect(f.factory.requests).toEqual([]);
  });

  it.each([
    ['C2_nullSample', null],
    ['C2_undefinedSample', undefined],
  ] as const)('%s', async (_id, initial) => {
    const f = sdkFixture(createAppStateSource(initial));
    const client = await f.adopt();
    stopTimers(client);
    const events = recordEvents(f.host);
    f.appState.set('active');
    await settle();
    expect(sdkInternals(client).autoRefreshTicker).not.toBeNull();
    jest.runOnlyPendingTimers();
    expect(events).toEqual([{ kind: 'appActive', activation: 1 }]);
    for (const state of ['inactive', 'background', 'extension', 'unknown', 'other']) {
      f.appState.set('active');
      await settle();
      expect(sdkInternals(client).autoRefreshTicker).not.toBeNull();
      f.appState.set(state);
      await settle();
      stopTimers(client);
    }
    f.host.dispose();
    expect(f.appState.calls.remove).toBe(1);
  });

  it('C2_removeOnce', () => {
    const appState = createAppStateSource('background');
    const f = makeHost({ appState });
    expect(appState.calls).toEqual({ add: 1, remove: 0 });
    f.host.dispose();
    f.host.dispose();
    expect(appState.calls).toEqual({ add: 1, remove: 1 });
  });

  it('C2_replay', async () => {
    const appState = createAppStateSource('background');
    appState.replayOnAdd = 'active';
    Object.defineProperty(appState, 'currentState', { get: () => 'background' });
    const f = sdkFixture(appState);
    const client = await f.adopt();
    await settle();
    expect(sdkInternals(client).autoRefreshTicker).not.toBeNull();
  });

  it.each([
    ['C2_addThrows', true, false],
    ['C2_sampleThrows', false, false],
    ['C2_HG17_removeThrows', false, true],
  ] as const)('%s', async (_id, addThrows, removeThrows) => {
    const appState = createAppStateSource('background');
    appState.faults.add = addThrows;
    appState.faults.currentState = !addThrows;
    appState.faults.remove = removeThrows;
    appState.keepCallbackAfterRemove = removeThrows;
    const f = sdkFixture(appState);
    const client = await f.adopt();
    const events = recordEvents(f.host);
    appState.set('active');
    await settle();
    jest.runOnlyPendingTimers();
    expect(events).toEqual([]);
    stopTimers(client);
    expect(f.host.lifecycleErrors).toBe(removeThrows ? 2 : 1);
    f.host.dispose();
    expect(appState.calls.remove).toBe(addThrows ? 0 : 1);

    const control = sdkFixture();
    const controlClient = await control.adopt();
    const controlEvents = recordEvents(control.host);
    control.appState.set('active');
    await settle();
    jest.runOnlyPendingTimers();
    expect(sdkInternals(controlClient).autoRefreshTicker).not.toBeNull();
    expect(controlEvents).toEqual([{ kind: 'appActive', activation: 1 }]);
  });

  it('C3_a_startStop', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    stopTimers(client);
    const start = jest.spyOn(client, 'startAutoRefresh');
    const stop = jest.spyOn(client, 'stopAutoRefresh');

    f.appState.set('active');
    await settle();
    const sdk = sdkInternals(client);
    const ticker = sdk.autoRefreshTicker;
    expect(ticker).not.toBeNull();
    expect(sdk.autoRefreshTickTimeout).not.toBeNull();
    f.appState.set('active');
    await settle();
    expect(sdk.autoRefreshTicker).toBe(ticker);
    expect(start).toHaveBeenCalledTimes(1);

    f.appState.set('background');
    await settle();
    stopTimers(client);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('C3_b_reversedBurst', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const start = jest.spyOn(client, 'startAutoRefresh');
    f.appState.set('active');
    f.appState.set('background');
    await settle();
    expect(start).not.toHaveBeenCalled();
    stopTimers(client);
    f.appState.set('active');
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['C3_c_backgroundDuringStart', 'background'],
    ['C4_finishDuringStart', 'finish'],
  ] as const)('%s', async (_id, loss) => {
    const f = sdkFixture();
    const client = await f.adopt();
    const sdk = sdkInternals(client);
    const gate = hold();
    const stopRefresh = sdk._stopAutoRefresh.bind(sdk);
    jest.spyOn(sdk, '_stopAutoRefresh').mockImplementationOnce(async () => {
      await gate.enter();
      await stopRefresh();
    });
    const start = jest.spyOn(client, 'startAutoRefresh');
    const stop = jest.spyOn(client, 'stopAutoRefresh');
    const dispose = jest.spyOn(client, 'dispose');
    f.appState.set('active');
    await gate.arrived;
    expect(start).toHaveBeenCalledTimes(1);
    expect(sdk.autoRefreshTicker).toBeNull();

    if (loss === 'background') f.appState.set('background');
    else {
      const ticket = f.host.beginSignOut(signOut);
      expect(ticket).not.toBeNull();
      f.host.finishSignOut(ticket!);
    }
    await settle();
    expect([stop.mock.calls.length, dispose.mock.calls.length]).toEqual([0, 0]);

    gate.release();
    await settle();
    stopTimers(client);
    expect(stop).toHaveBeenCalledTimes(1);
    if (loss === 'background') {
      expect(dispose).not.toHaveBeenCalled();
      f.host.dispose();
      await settle();
    }
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(dispose.mock.invocationCallOrder[0]).toBeGreaterThan(stop.mock.invocationCallOrder[0]);
  });

  it.each([
    ['C3_e_startRejectedBeforeInstall', false],
    ['C3_f_startRejectedAfterInstall', true],
  ] as const)('%s', async (_id, install) => {
    const f = sdkFixture();
    const client = await f.adopt();
    const sdk = sdkInternals(client);
    const realStart = client.startAutoRefresh.bind(client);
    const start = jest.spyOn(client, 'startAutoRefresh').mockImplementationOnce(async () => {
      if (install) await realStart();
      throw new Error('start rejected');
    });
    const stop = jest.spyOn(client, 'stopAutoRefresh');
    f.appState.set('active');
    await settle();
    expect(f.host.lifecycleErrors).toBe(1);
    expect(sdk.autoRefreshTicker !== null).toBe(install);

    f.appState.set('background');
    f.appState.set('active');
    await settle();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(2);
    expect(sdk.autoRefreshTicker).not.toBeNull();
    expect(sdk.autoRefreshTickTimeout).not.toBeNull();
    expect(jest.getTimerCount()).toBe(3);
  });

  it('C3_PG20_recomputeDesired', async () => {
    for (const background of [true, false]) {
      const f = sdkFixture();
      const client = await f.adopt();
      const start = jest.spyOn(client, 'startAutoRefresh').mockRejectedValueOnce(new Error('uncertain'));
      f.appState.set('active');
      await settle();

      const gate = hold();
      const realStop = client.stopAutoRefresh.bind(client);
      jest.spyOn(client, 'stopAutoRefresh').mockImplementationOnce(async () => {
        await gate.enter();
        await realStop();
      });
      f.appState.set('background');
      f.appState.set('active');
      await gate.arrived;
      if (background) f.appState.set('background');
      gate.release();
      await settle();
      expect(start).toHaveBeenCalledTimes(background ? 1 : 2);
      expect(sdkInternals(client).autoRefreshTicker !== null).toBe(!background);
      f.host.dispose();
      jest.runOnlyPendingTimers();
      await settle();
    }
  });

  it('C3_stopRejected', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const start = jest.spyOn(client, 'startAutoRefresh');
    f.appState.set('active');
    await settle();

    const stop = jest.spyOn(client, 'stopAutoRefresh').mockRejectedValueOnce(new Error('stop rejected'));
    f.appState.set('background');
    await settle();
    expect(f.host.lifecycleErrors).toBe(1);
    f.appState.set('active');
    await settle();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(2);
    expect(sdkInternals(client).autoRefreshTicker).not.toBeNull();
  });

  it.each([
    ['C4_signOutAccepted', 'signout'],
    ['C4_disposed', 'dispose'],
  ] as const)('%s', async (_id, loss) => {
    const f = sdkFixture();
    const client = await f.adopt();
    const sdk = sdkInternals(client);
    f.appState.set('active');
    await settle();
    expect(sdk.autoRefreshTicker).not.toBeNull();
    expect(sdk.autoRefreshTickTimeout).not.toBeNull();

    if (loss === 'signout') expect(f.host.beginSignOut(signOut)).not.toBeNull();
    else {
      const gate = hold();
      const dispose = client.dispose.bind(client);
      jest.spyOn(client, 'dispose').mockImplementation(async () => {
        await gate.enter();
        await dispose();
      });
      f.host.dispose();
      await gate.arrived;
      stopTimers(client);
      gate.release();
    }
    await settle();
    stopTimers(client);
    f.appState.set('background');
    f.appState.set('active');
    await settle();
    stopTimers(client);
  });

  it('C4_failedTickerSave', async () => {
    const f = await createSessionFixture('ticker', { refreshReply: tokenResponse });
    hosts.push(f.host);
    const events = recordEvents(f.host);
    const grant = f.factory.hold(refreshGrant);
    releases.push(() => grant.release(tokenResponse()));
    f.appState.set('active');
    await settle();
    expect(sdkInternals(f.client).autoRefreshTicker).not.toBeNull();
    jest.advanceTimersByTime(0);
    await grant.arrived;
    expect(events).toEqual([{ kind: 'appActive', activation: 1 }]);

    const snapshot = f.host.snapshot();
    f.probe.throwSyncNext(op => op.op === 'setItem' && op.key === f.storageKey);
    grant.release(tokenResponse());
    await settle();
    jest.advanceTimersByTime(0);
    expect(f.factory.requests).toHaveLength(1);
    expect(f.host.snapshot()).toBe(snapshot);
    expect(events).toHaveLength(1);
    stopTimers(f.client);
  });

  it('C4_startDeadline', async () => {
    const gate = hold();
    const appState = createAppStateSource('active');
    const f = sdkFixture(appState, client => {
      const initialize = client.initialize.bind(client);
      jest.spyOn(client, 'initialize').mockImplementationOnce(async () => {
        await gate.enter();
        return initialize();
      });
      jest.spyOn(client, 'startAutoRefresh');
      jest.spyOn(client, 'dispose');
    });
    await f.marker.write('verified-v1');
    await f.raw.setItem(f.storageKey, sessionJson());
    f.host.start();
    await gate.arrived;
    const [client] = f.sdkClients;
    expect(f.host.snapshot().state).toBe('starting');
    f.clock.advance(20_000);
    expect(f.host.snapshot().state).toBe('startFailed');
    gate.release();
    await settle();
    expect(client.startAutoRefresh).not.toHaveBeenCalled();
    expect(client.dispose).toHaveBeenCalledTimes(1);
    stopTimers(client);

    const control = sdkFixture(createAppStateSource('active'));
    const owner = await control.adopt();
    await settle();
    expect(sdkInternals(owner).autoRefreshTicker).not.toBeNull();
  });

  it('C5_a_retiredDuringGrant', async () => {
    for (const retire of [true, false]) {
      jest.setSystemTime(sdkNow);
      const f = await createSessionFixture('ticker', { refreshReply: tokenResponse });
      hosts.push(f.host);
      const events = recordEvents(f.host);
      const gate = f.factory.hold(refreshGrant);
      releases.push(() => gate.release(tokenResponse()));
      f.appState.set('active');
      await settle();
      jest.advanceTimersByTime(0);
      await gate.arrived;
      if (retire) f.host.dispose();
      const calls = f.probe.log.length;
      gate.release(tokenResponse());
      await settle();
      jest.advanceTimersByTime(0);
      expect(f.probe.log.length > calls).toBe(!retire);
      expect(events.map(event => event.kind)).toEqual(retire ? ['appActive'] : ['appActive', 'auth']);
      f.host.dispose();
      await settle();
    }
  });

  it('C5_b_retiredBeforeWrite', async () => {
    for (const retire of [true, false]) {
      const f = sdkFixture();
      const client = await f.adopt();
      jest.setSystemTime((f.callbacks[0].session!.expires_at! * 1000) - 95_000);
      const events = recordEvents(f.host);
      const { storage } = f.factory.options[0];
      const view = spyOnView(storage);
      const setItem = storage.setItem.bind(storage);
      const gate = hold();
      jest.spyOn(storage, 'setItem').mockImplementation(async (key, bytes) => {
        if (key === f.storageKey) await gate.enter();
        return setItem(key, bytes);
      });

      const initial = Promise.withResolvers<void>();
      const saved = jest.fn();
      client.onAuthStateChange((event, value) => {
        if (event === 'INITIAL_SESSION') initial.resolve();
        if (event === 'TOKEN_REFRESHED') saved(value);
      });
      await initial.promise;

      const realDispose = client.dispose.bind(client);
      const dispose = hold();
      jest.spyOn(client, 'dispose').mockImplementation(async () => {
        await dispose.enter();
        await realDispose();
      });
      f.appState.set('active');
      await settle();
      jest.advanceTimersByTime(0);
      await gate.arrived;
      const calls = f.probe.log.length;
      const viewWrite = view.onCall(call => call.op === 'setItem' && call.key === f.storageKey);
      if (retire) {
        f.host.dispose();
        await dispose.arrived;
      }
      gate.release();
      await viewWrite;
      await settle();
      jest.advanceTimersByTime(0);

      expect(saved).toHaveBeenCalledWith(expect.objectContaining({ access_token: 'at-2' }));
      expect(f.probe.log.length > calls).toBe(!retire);
      expect(events.map(event => event.kind)).toEqual(retire ? ['appActive'] : ['appActive', 'auth']);
      f.host.dispose();
      dispose.release();
      await settle();
    }
  });

  it('C6_a_initialFiltered', async () => {
    const f = sdkFixture();
    const events = recordEvents(f.host);
    await f.adopt();
    jest.runOnlyPendingTimers();
    expect(events).toEqual([]);
    expect(f.host.sessionEventRev()).toBe(0);
    f.invoke('SIGNED_OUT', null);
    jest.runOnlyPendingTimers();
    expect(events).toHaveLength(1);
  });

  it('C6_b_refreshDelivery', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const events = recordEvents(f.host);
    const handle = f.host.ownerHandle();
    const released = f.factory.hold(refreshGrant);
    releases.push(() => released.release(tokenResponse()));
    const refresh = client.refreshSession();
    await released.arrived;
    let settled = false;
    const joined = client.refreshSession().then(result => {
      settled = true;
      return result;
    });
    await settle();
    const deliveredAfter = jest.fn(() => settled);
    f.host.onEvent(deliveredAfter);
    released.release(tokenResponse());
    const { data: { session } } = await refresh;
    await joined;
    expect(events).toEqual([]);
    jest.runOnlyPendingTimers();
    expect(deliveredAfter).toHaveReturnedWith(true);
    expect(events).toEqual([{ kind: 'auth', handle, event: 'TOKEN_REFRESHED', session, email: null, rev: 1 }]);
    if (events[0]?.kind === 'auth') expect(events[0].session).toBe(f.callbacks.at(-1)?.session);
    expect(Object.isFrozen(events[0])).toBe(true);
    expect(f.factory.requests).toHaveLength(1);
  });

  it('C6_c_platformTimer', async () => {
    const f = sdkFixture();
    await f.adopt();
    const events = recordEvents(f.host);
    f.invoke('SIGNED_OUT', null);
    f.clock.advance(100);
    expect(events).toEqual([]);
    jest.advanceTimersByTime(0);
    expect(events).toEqual([expect.objectContaining({ kind: 'auth', event: 'SIGNED_OUT' })]);
  });

  it('C6_d_fifo', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const events = recordEvents(f.host);
    await client.refreshSession();
    f.factory.respond(refreshGrant, () => tokenResponse({ access_token: 'at-3' }));
    await client.refreshSession();
    expect(events).toEqual([]);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(0);
    expect(events).toEqual([
      expect.objectContaining({ rev: 1, session: expect.objectContaining({ access_token: 'at-2' }) }),
      expect.objectContaining({ rev: 2, session: expect.objectContaining({ access_token: 'at-3' }) }),
    ]);
  });

  it('C6_e_recheck', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const events = recordEvents(f.host);
    await client.refreshSession();
    jest.advanceTimersByTime(0);
    expect(events[0]?.kind).toBe('auth');

    f.factory.respond(refreshGrant, () => Response.json({
      access_token: 'at-malformed', refresh_token: 'rt-malformed', expires_in: 3600, token_type: 'bearer',
    }));
    await client.refreshSession();
    const notification = f.callbacks.at(-1);
    expect(notification).toMatchObject({ event: 'TOKEN_REFRESHED', before: 1, after: 2, result: undefined });
    expect(notification?.session?.user?.id).toBeUndefined();
    jest.advanceTimersByTime(0);
    expect(events[1]).toEqual({ kind: 'recheck', handle: f.host.ownerHandle(), rev: 2 });
    expect(events).toHaveLength(2);
  });

  it('C6_f_email', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const events = recordEvents(f.host);
    for (const email of [42, 'account@example.test']) {
      f.factory.respond(refreshGrant, () => Response.json({
        access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600, token_type: 'bearer',
        user: { id: 'u1', email },
      }));
      await client.refreshSession();
      jest.advanceTimersByTime(0);
      expect(events.at(-1)).toMatchObject({
        kind: 'auth', email: typeof email === 'string' ? email : null, session: { user: { email } },
      });
    }
  });

  it('C7_sameStack', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    await client.refreshSession();
    expect(f.callbacks.map(({ event, before, after, result }) => ({ event, before, after, result }))).toEqual([
      { event: 'INITIAL_SESSION', before: 0, after: 0, result: undefined },
      { event: 'TOKEN_REFRESHED', before: 0, after: 1, result: undefined },
    ]);
    expect(f.invoke('SIGNED_OUT', null)).toEqual({ before: 1, after: 2, result: undefined });
    expect(f.host.beginSignOut(signOut)).not.toBeNull();
    expect(f.invoke('TOKEN_REFRESHED', f.callbacks.at(-1)!.session)).toEqual({ before: 2, after: 2, result: undefined });
  });

  it.each([
    ['C8_queuedThenSignOut', 'signout'],
    ['C8_queuedThenDispose', 'dispose'],
  ] as const)('%s', async (_id, loss) => {
    const f = sdkFixture();
    await f.adopt();
    const events = recordEvents(f.host);
    f.invoke('SIGNED_OUT', null);
    jest.advanceTimersByTime(0);
    expect(events).toHaveLength(1);

    f.invoke('SIGNED_OUT', null);
    expect(jest.getTimerCount()).toBe(1);
    if (loss === 'signout') expect(f.host.beginSignOut(signOut)).not.toBeNull();
    else {
      f.host.dispose();
      expect(jest.getTimerCount()).toBe(0);
    }
    jest.advanceTimersByTime(0);
    expect(events).toHaveLength(1);
  });

  it('C8_b_perListener', async () => {
    const f = sdkFixture();
    await f.adopt();
    let loss = false;
    const first = jest.fn(() => loss ? f.host.beginSignOut(signOut) : undefined);
    const second = jest.fn();
    f.host.onEvent(first);
    f.host.onEvent(second);
    f.invoke('SIGNED_OUT', null);
    jest.advanceTimersByTime(0);
    expect(second).toHaveBeenCalledTimes(1);

    loss = true;
    f.invoke('SIGNED_OUT', null);
    jest.advanceTimersByTime(0);
    expect(first).toHaveLastReturnedWith(expect.any(Object));
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('C8_retainedCallback', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const [subscription] = sdkInternals(client).stateChangeEmitters.values();
    jest.spyOn(subscription, 'unsubscribe').mockImplementationOnce(() => { throw new Error('unsubscribe'); });
    const events = recordEvents(f.host);
    expect(f.invoke('SIGNED_OUT', null)).toEqual({ before: 0, after: 1, result: undefined });
    jest.advanceTimersByTime(0);
    expect(events).toHaveLength(1);
    expect(f.host.beginSignOut(signOut)).not.toBeNull();
    expect(f.host.lifecycleErrors).toBe(1);
    expect(f.invoke('SIGNED_OUT', null)).toEqual({ before: 1, after: 1, result: undefined });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('C8_attachThrows', async () => {
    let retained: SdkCallback | undefined;
    const f = sdkFixture(createAppStateSource('background'), client => {
      jest.mocked(client.onAuthStateChange).mockImplementationOnce(callback => {
        retained = callback;
        throw new Error('attach');
      });
    });
    const events = recordEvents(f.host);
    await f.toSignedIn();
    expect(f.host.lifecycleErrors).toBe(1);
    expect(sdkInternals(f.sdkClients[0]).stateChangeEmitters.size).toBe(0);
    expect(retained).toBeDefined();
    expect(retained?.('SIGNED_OUT', null)).toBeUndefined();
    expect(f.host.sessionEventRev()).toBe(0);
    jest.advanceTimersByTime(0);
    expect(events).toEqual([]);

    const control = sdkFixture();
    const client = await control.adopt();
    expect(sdkInternals(client).stateChangeEmitters.size).toBe(1);
  });

  it('C8_staleArm', async () => {
    const f = sdkFixture();
    await f.adopt();
    const arm = jest.spyOn(globalThis, 'setTimeout');
    const events = recordEvents(f.host);
    f.invoke('SIGNED_OUT', null);
    const stale = arm.mock.calls[0][0] as () => void;
    jest.advanceTimersByTime(0);
    expect(events).toHaveLength(1);
    f.invoke('SIGNED_OUT', null);
    stale();
    expect(events).toHaveLength(1);
    jest.advanceTimersByTime(0);
    expect(events).toHaveLength(2);
  });

  it('C9_a_notEnqueued', async () => {
    const f = sdkFixture();
    const client = await f.adopt();
    const events = recordEvents(f.host);
    const storage = f.factory.options[0].storage;
    await client.refreshSession();
    jest.advanceTimersByTime(0);
    expect(events).toHaveLength(1);

    f.probe.throwSyncNext(op => op.op === 'setItem' && op.key === f.storageKey);
    await storage.setItem(f.storageKey, sessionJson());
    await client.refreshSession({ refresh_token: 'rt-2' });
    expect(f.callbacks.at(-1)).toMatchObject({
      event: 'TOKEN_REFRESHED', before: 1, after: 2, result: undefined,
    });
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(0);
    expect(events).toHaveLength(1);
  });

  it('C9_b_armedTimer', async () => {
    for (const fail of [true, false]) {
      const f = sdkFixture();
      await f.adopt();
      const events = recordEvents(f.host);
      f.invoke('SIGNED_OUT', null);
      expect(jest.getTimerCount()).toBe(1);
      if (fail) {
        f.probe.throwSyncNext(op => op.op === 'setItem' && op.key === f.storageKey);
        await f.factory.options[0].storage.setItem(f.storageKey, sessionJson());
      }
      jest.advanceTimersByTime(0);
      expect(events).toHaveLength(fail ? 0 : 1);
      f.host.dispose();
    }
  });

  it('C10_listenerErrors', async () => {
    const f = sdkFixture();
    await f.adopt();
    f.host.onEvent(() => { throw new Error('listener throw'); });
    f.host.onEvent(async () => { throw new Error('listener rejection'); });
    const healthy = jest.fn();
    f.host.onEvent(healthy);
    f.invoke('SIGNED_OUT', null);
    jest.advanceTimersByTime(0);
    expect(healthy).toHaveBeenCalledTimes(1);
    await settle();
    expect(f.host.lifecycleErrors).toBe(2);
  });

  it('C10_registrationGuard', async () => {
    const f = sdkFixture();
    await f.adopt();
    const before = jest.fn();
    const guarded = jest.fn();
    const after = jest.fn();
    const unsubscribe = f.host.onEvent(before);
    f.host.onOwnershipLost(() => {
      f.host.onEvent(guarded)();
      unsubscribe();
    });
    expect(f.host.beginSignOut(signOut)).not.toBeNull();
    f.appState.set('active');
    jest.advanceTimersByTime(0);
    expect(guarded).not.toHaveBeenCalled();
    expect(before).toHaveBeenCalledTimes(1);
    unsubscribe();
    f.appState.set('background');
    f.appState.set('active');
    jest.advanceTimersByTime(0);
    expect(before).toHaveBeenCalledTimes(1);

    f.host.dispose();
    f.host.onEvent(after)();
    f.appState.set('background');
    f.appState.set('active');
    jest.advanceTimersByTime(0);
    expect(after).not.toHaveBeenCalled();
  });

  it('C10_listenerSnapshot', async () => {
    const f = sdkFixture();
    await f.adopt();
    const removed = jest.fn();
    const added = jest.fn();
    let unsubscribe = () => {};
    f.host.onEvent(() => {
      unsubscribe();
      f.host.onEvent(added);
    });
    unsubscribe = f.host.onEvent(removed);
    f.invoke('SIGNED_OUT', null);
    jest.advanceTimersByTime(0);
    expect(removed).toHaveBeenCalledTimes(1);
    expect(added).not.toHaveBeenCalled();
    f.invoke('SIGNED_OUT', null);
    jest.advanceTimersByTime(0);
    expect(removed).toHaveBeenCalledTimes(1);
    expect(added).toHaveBeenCalledTimes(1);
  });

  it('C11_activation', async () => {
    const f = sdkFixture();
    await f.adopt();
    const events = recordEvents(f.host);
    f.appState.set('active');
    f.appState.set('active');
    jest.advanceTimersByTime(0);
    expect(events).toEqual([{ kind: 'appActive', activation: 1 }]);
    f.appState.set('background');
    f.appState.set('active');
    f.appState.set('background');
    jest.advanceTimersByTime(0);
    expect(events).toHaveLength(1);
    f.appState.set('active');
    f.appState.set('background');
    f.appState.set('active');
    jest.advanceTimersByTime(0);
    expect(events).toEqual([
      { kind: 'appActive', activation: 1 }, { kind: 'appActive', activation: 4 },
    ]);
  });

  it('C12_round', async () => {
    for (const dispose of [true, false]) {
      const f = sdkFixture();
      await f.adopt();
      const events = recordEvents(f.host);
      const round: number[] = [];
      const unsubscribe = f.host.subscribe(() => {
        f.invoke('SIGNED_OUT', null);
        if (dispose) f.host.dispose();
        f.clock.advance(100);
        round.push(events.length);
      });
      f.host.postOutcome(signOut);
      unsubscribe();
      expect(round).toEqual([0]);
      jest.advanceTimersByTime(0);
      expect(events).toHaveLength(dispose ? 0 : 1);
      if (dispose) expect(f.appState.calls.remove).toBe(1);
      f.host.dispose();
      await settle();
    }
  });

  it('C12_nestedActivation', async () => {
    const f = sdkFixture();
    await f.adopt();
    const trace: string[] = [];
    f.host.onEvent(event => {
      trace.push(`first ${event.kind}`);
      if (event.kind === 'auth') f.appState.set('active');
    });
    f.host.onEvent(event => { trace.push(`second ${event.kind}`); });
    f.invoke('SIGNED_OUT', null);
    jest.advanceTimersByTime(0);
    expect(trace).toEqual(['first auth', 'second auth']);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(1);
    expect(trace).toEqual(['first auth', 'second auth', 'first appActive', 'second appActive']);
  });
});
