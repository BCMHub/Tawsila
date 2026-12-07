import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { AuthClient, createClient, SupabaseClient } from '@supabase/supabase-js';
import type { AuthClientInstance } from '../../../features/auth/host/state';
import { assertNoOpenHolds, sessionJson, settle, tokenResponse } from './harness';
import {
  createAppStateSource, createClientInterceptor, createExpoLikeTransport, createRecordingTransport,
  createSessionFixture, installWebSocketStub, sdkInternals,
} from './host2Harness';
import { createTestHost } from './testHost';

jest.mock('@supabase/supabase-js', () => {
  const actual = jest.requireActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js');
  const createClient: typeof actual.createClient = (...args) => mockClientInterceptor.wrap(actual.createClient)(...args);
  return { ...actual, createClient };
});

const mockClientInterceptor = createClientInterceptor();
const dataUrl = 'https://host2-harness.example';
const key = 'test-key';
const refreshUrl = 'http://127.0.0.1:54321/auth/v1/token?grant_type=refresh_token';
const sdkNow = 1_800_000_000_000;
const releases: (() => void)[] = [];
const hosts: ReturnType<typeof createTestHost>['host'][] = [];

function makeHost(...args: Parameters<typeof createTestHost>) {
  const testHost = createTestHost(...args);
  hosts.push(testHost.host);
  return testHost;
}

function useSdkClock() {
  jest.useFakeTimers({ now: sdkNow, doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
}

describe('host2Harness', () => {
  afterEach(async () => {
    try {
      for (const release of releases.splice(0).reverse()) release();
      assertNoOpenHolds();
    } finally {
      for (const host of hosts.splice(0)) host.dispose();
      mockClientInterceptor.captures.length = 0;
      jest.restoreAllMocks();
      jest.useRealTimers();
      await settle();
    }
  });

  it('PG13_independentOptions', () => {
    const appState: ReturnType<typeof createAppStateSource> = createAppStateSource('background');
    const fetch: typeof globalThis.fetch = async () => Response.json([]);
    const base = makeHost();
    expect(Object.keys(base.deps)).toEqual(['newAuthClient', 'rawStorage', 'storageKey', 'marker', 'clock', 'lifecycle']);
    expect(base.deps.newAuthClient).toBe(base.factory.newAuthClient);
    expect(Object.keys(base)).toEqual([
      'host', 'deps', 'storageKey', 'native', 'raw', 'probe', 'file', 'marker', 'clock',
      'factory', 'subs', 'assertClean', 'toSignedIn', 'toSigningOut',
    ]);

    const supplied = { appState, dataUrl, publishableKey: key, fetch };
    for (const option of Object.keys(supplied) as (keyof typeof supplied)[]) {
      const { deps, factory } = makeHost({ [option]: supplied[option] });
      expect(deps[option]).toBe(supplied[option]);
      expect(Object.keys(deps).filter(name => name in supplied)).toEqual([option]);
      expect(deps.newAuthClient).toBe(factory.newAuthClient);
    }
  });

  it('PG13_wrapOnlyAuthClient', async () => {
    const dataFetch = jest.fn<typeof fetch>(async () => Response.json([]));
    const wrapAuthClient = jest.fn((client: AuthClientInstance) => new Proxy(client, {}));
    const { deps, factory, storageKey, raw } = makeHost({ wrapAuthClient, fetch: dataFetch });
    const options = {
      storage: raw, storageKey, persistSession: true, autoRefreshToken: false,
      detectSessionInUrl: false, skipAutoInitialize: true,
    } as const;
    const client = deps.newAuthClient(options);
    try {
      expect(factory.options).toEqual([options]);
      expect(wrapAuthClient).toHaveBeenCalledTimes(1);
      expect(wrapAuthClient.mock.calls[0][0]).toBeInstanceOf(AuthClient);
      expect(client).toBe(wrapAuthClient.mock.results[0].value);
      expect(client).toBeInstanceOf(AuthClient);
      factory.respond(url => url === refreshUrl, tokenResponse);
      await raw.setItem(storageKey, sessionJson());
      const { data, error } = await client.refreshSession();
      expect(error).toBeNull();
      expect(data.session?.access_token).toBe('at-2');
      expect(factory.requests.map(request => request.url)).toEqual([refreshUrl]);
      expect(dataFetch).not.toHaveBeenCalled();
    } finally {
      await client.dispose();
    }
  });

  it('PG14_appStateReplay', () => {
    const appState = createAppStateSource(null);
    expect(appState.currentState).toBeNull();

    const delivered: [string, string | null | undefined][] = [];
    appState.replayOnAdd = 'active';
    appState.addEventListener('change', state => delivered.push([state, appState.currentState]));
    expect(delivered).toEqual([['active', 'active']]);
    appState.set('background');
    expect(delivered).toEqual([['active', 'active'], ['background', 'background']]);

    const withoutReplay = createAppStateSource(undefined);
    const listener = jest.fn();
    withoutReplay.addEventListener('change', listener);
    expect(withoutReplay.currentState).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
    withoutReplay.set('active');
    expect(listener).toHaveBeenCalledWith('active');
  });

  it('PG14_appStateFaults', () => {
    const appState = createAppStateSource('background');
    const failedListener = jest.fn();
    appState.faults.add = true;
    expect(() => appState.addEventListener('change', failedListener)).toThrow('app state: add');
    appState.faults.add = false;
    const listener = jest.fn();
    const sub = appState.addEventListener('change', listener);
    appState.set('active');
    expect(failedListener).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledWith('active');

    appState.faults.currentState = true;
    expect(() => appState.currentState).toThrow('app state: currentState');
    appState.faults.currentState = false;
    expect(appState.currentState).toBe('active');

    appState.keepCallbackAfterRemove = true;
    appState.faults.remove = true;
    expect(() => sub.remove()).toThrow('app state: remove');
    expect(appState.calls).toEqual({ add: 2, remove: 1 });
    appState.set('background');
    expect(listener.mock.calls).toEqual([['active'], ['background']]);
  });

  it('PG14_appStateRemove', () => {
    const appState = createAppStateSource('active');
    const removed = jest.fn();
    const retained = jest.fn();
    const removedSub = appState.addEventListener('change', removed);
    const retainedSub = appState.addEventListener('change', retained);
    removedSub.remove();
    appState.keepCallbackAfterRemove = true;
    retainedSub.remove();
    appState.set('background');
    expect(retained).toHaveBeenCalledWith('background');
    expect(removed).not.toHaveBeenCalled();
  });

  it('PG14_sdkInternals', async () => {
    useSdkClock();
    const { factory, raw, storageKey } = makeHost();
    const client = factory.newAuthClient({
      storage: raw, storageKey, persistSession: true, autoRefreshToken: false,
      detectSessionInUrl: false, skipAutoInitialize: true,
    });
    try {
      const internals = sdkInternals(client);
      const { data: { subscription } } = client.onAuthStateChange(() => {});
      expect(internals.stateChangeEmitters.get(subscription.id)).toBe(subscription);
      subscription.unsubscribe();
      expect(internals.stateChangeEmitters.has(subscription.id)).toBe(false);
      expect(internals.initializePromise).toBeNull();

      await client.initialize();
      await expect(internals.initializePromise).resolves.toEqual({ error: null });
      await client.startAutoRefresh();
      expect(internals.autoRefreshTicker).not.toBeNull();
      expect(internals.autoRefreshTickTimeout).not.toBeNull();
      await internals._stopAutoRefresh();
      expect(internals.autoRefreshTicker).toBeNull();
      expect(internals.autoRefreshTickTimeout).toBeNull();
    } finally {
      await client.dispose();
    }
  });

  it('PG14_recordingTransport', async () => {
    const rejected = new Error('transport rejected');
    const transport = createRecordingTransport(input => {
      if (input === dataUrl) return Promise.resolve(Response.json(['seen']));
      throw rejected;
    });
    const init = { method: 'POST', body: 'payload', signal: new AbortController().signal };
    const response = await transport.fetch(dataUrl, init);
    expect(transport.calls).toEqual([{ input: dataUrl, init }]);
    expect(transport.calls[0]?.init).toBe(init);
    await expect(response.json()).resolves.toEqual(['seen']);
    expect(() => transport.fetch(refreshUrl)).toThrow(rejected);
    expect(transport.calls).toEqual([{ input: dataUrl, init }, { input: refreshUrl, init: undefined }]);
  });

  it('PG14_expoAbortBoundary', async () => {
    const { fetch, starts, holdPreparation } = createExpoLikeTransport();
    const abort = new AbortController();
    const reason = new Error('aborted during preparation');
    const init = { signal: abort.signal };

    const blocked = holdPreparation();
    releases.push(blocked.release);
    const outcome = fetch(dataUrl, init).catch((error: unknown) => error);
    await blocked.arrived;
    expect(starts).toEqual([]);
    abort.abort(reason);
    blocked.release();
    const result = await outcome;
    expect(starts).toEqual([]);
    expect(result).toMatchObject({ message: 'fetch failed: The operation was aborted.', cause: reason });

    const allowed = holdPreparation();
    releases.push(allowed.release);
    const activeInit = { signal: new AbortController().signal };
    const pending = fetch(dataUrl, activeInit);
    await allowed.arrived;
    expect(starts).toEqual([]);
    allowed.release();
    expect((await pending).status).toBe(200);
    expect(starts).toEqual([{ input: dataUrl, init: activeInit }]);
  });

  it('PG14_webSocketStub', () => {
    const original = globalThis.WebSocket;
    const stub = installWebSocketStub();
    releases.push(stub.restore);
    expect(globalThis.WebSocket).not.toBe(original);

    const socket = new globalThis.WebSocket('wss://host2-harness.example');
    expect(stub.sockets).toEqual([socket]);
    expect(socket.readyState).toBe(socket.CONNECTING);
    socket.close();
    expect(socket.readyState).toBe(socket.CLOSED);
    stub.restore();
    expect(globalThis.WebSocket).toBe(original);
  });

  it('PG28_interceptClient', async () => {
    const socket = installWebSocketStub();
    releases.push(socket.restore);
    const transport = createRecordingTransport();
    const accessToken = jest.fn(async () => 'original-token');
    const realtimeAccessToken = jest.fn(async () => null);
    const hold = mockClientInterceptor.holdNextToken();
    releases.push(hold.release);
    const client = createClient(dataUrl, key, {
      accessToken, realtime: { accessToken: realtimeAccessToken }, global: { fetch: transport.fetch },
    });
    expect(client).toBeInstanceOf(SupabaseClient);
    expect(mockClientInterceptor.captures).toHaveLength(1);
    const capture = mockClientInterceptor.captures[0];
    expect(capture.client).toBe(client);
    expect(capture.accessToken).toBe(accessToken);
    expect(capture.fetch).toBe(transport.fetch);
    expect(capture.realtimeAccessToken).not.toBe(realtimeAccessToken);
    await expect(capture.realtimeAccessToken?.()).resolves.toBeNull();
    expect(realtimeAccessToken).toHaveBeenCalledTimes(1);
    expect(accessToken).toHaveBeenCalledTimes(1);
    expect(capture.tokenCalls).toEqual(['constructor']);

    const query = client.from('test').select().then(result => result);
    await hold.arrived;
    await settle();
    expect(transport.calls).toEqual([]);
    expect(capture.tokenCalls).toEqual(['constructor', 'request']);
    expect(accessToken).toHaveBeenCalledTimes(2);
    hold.release();
    await expect(query).resolves.toMatchObject({ data: [], error: null });
    expect(transport.calls).toHaveLength(1);
    expect(new Headers(transport.calls[0].init?.headers).get('Authorization')).toBe('Bearer original-token');

    capture.overrideAccessToken(async () => 'override-token');
    await client.rpc('test');
    expect(accessToken).toHaveBeenCalledTimes(2);
    expect(new Headers(transport.calls[1].init?.headers).get('Authorization')).toBe('Bearer override-token');
  });

  it.each([
    ['PG14_sessionExpired', 'expired', sdkNow + 3_601_000],
    ['PG14_sessionTicker', 'ticker', sdkNow + 3_505_000],
  ] as const)('%s', async (_id, phase, target) => {
    useSdkClock();
    const installFaults = jest.fn((fixture: Awaited<ReturnType<typeof createSessionFixture>>) => {
      fixture.probe.throwSyncNext(op => op.key === `${fixture.storageKey}-code-verifier`);
      return Date.now();
    });
    const fixture = await createSessionFixture(phase, { refreshReply: tokenResponse, installFaults });
    hosts.push(fixture.host);
    expect(fixture.factory.requests).toEqual([]);
    expect(fixture.initialSession).toMatchObject({ access_token: 'at-1', expires_at: 1_800_003_600 });
    expect(fixture.appState.currentState).toBe('background');
    expect(fixture.seededExpiryMs).toBe(sdkNow + 3_600_000);
    expect(installFaults).toHaveBeenCalledWith(fixture);
    expect(installFaults.mock.results[0].value).toBe(target);
    expect(Date.now()).toBe(target);
    const faultKey = `${fixture.storageKey}-code-verifier`;
    expect(() => fixture.deps.rawStorage.getItem(faultKey)).toThrow('probe: sync throw');
    await expect(fixture.deps.rawStorage.getItem(faultKey)).resolves.toBeNull();

    const result = await fixture.client.getSession();
    expect(result.error).toBeNull();
    if (phase === 'expired') {
      expect(result.data.session?.access_token).toBe('at-2');
      expect(fixture.factory.requests.map(request => request.url)).toEqual([refreshUrl]);
    } else {
      expect(result.data.session?.access_token).toBe('at-1');
      expect(fixture.factory.requests).toEqual([]);
    }
  });
});
