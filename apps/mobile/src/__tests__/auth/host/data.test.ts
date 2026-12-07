import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Session } from '@supabase/supabase-js';
import { createAuthHost } from '../../../features/auth/host';
import type { AuthHostDeps } from '../../../features/auth/host';
import * as data from '../../../features/auth/host/data';
import { createHostCore, type AuthClientInstance, type StorageView } from '../../../features/auth/host/state';
import { newRecord, retireLive } from '../../../features/auth/host/views';
import { assertNoOpenHolds, inRefreshMargin, sessionJson, settle, spyOnView, tokenResponse } from './harness';
import {
  createAppStateSource, createClientInterceptor, createExpoLikeTransport, createRecordingTransport,
  createSessionFixture, installWebSocketStub,
} from './host2Harness';
import { createTestHost } from './testHost';

jest.mock('@supabase/supabase-js', () => {
  const actual = jest.requireActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js');
  const createClient: typeof actual.createClient = (...args) => mockClientInterceptor.wrap(actual.createClient)(...args);
  return { ...actual, createClient };
});

const mockClientInterceptor = createClientInterceptor();
const dataUrl = 'https://project.example/base';
const restBase = `${dataUrl}/rest/v1/`;
const target = `${restBase}items`;
const publishableKey = 'test-key';
const userToken = 'at-1';
const signOut = { id: 'run', kind: 'signout', phase: 'requested' };
const refreshGrant = (url: string) => new URL(url).searchParams.get('grant_type') === 'refresh_token';
const hosts: ReturnType<typeof createAuthHost>[] = [];
const releases: (() => void)[] = [];
const disposals: (() => void)[] = [];
let socket: ReturnType<typeof installWebSocketStub>;

function makeHost(options: Parameters<typeof createTestHost>[0] = {}) {
  const transport = createRecordingTransport();
  const sdks: AuthClientInstance[] = [];
  const initial = Promise.withResolvers<void>();
  const fixture = createTestHost({
    appState: createAppStateSource('background'), dataUrl, publishableKey, fetch: transport.fetch,
    ...options,
    wrapAuthClient(client) {
      const register = client.onAuthStateChange.bind(client);
      client.onAuthStateChange = callback => register((event, session) => {
        const result = callback(event, session);
        if (event === 'INITIAL_SESSION') initial.resolve();
        return result;
      });
      const wrapped = options.wrapAuthClient?.(client) ?? client;
      sdks.push(wrapped);
      return wrapped;
    },
  });
  hosts.push(fixture.host);
  return {
    ...fixture, transport,
    async adopt() {
      await fixture.toSignedIn();
      await initial.promise;
      return { handle: fixture.host.ownerHandle()!, client: sdks[0], view: fixture.factory.options[0].storage };
    },
  };
}

function capture() {
  return mockClientInterceptor.captures.at(-1)!;
}

function authorization(call: { init?: RequestInit }) {
  return new Headers(call.init?.headers).get('Authorization');
}

function bearer(token: string) {
  return { headers: { Authorization: `Bearer ${token}` } };
}

function useNativeHeaders() {
  const { Headers: nativeHeaders } = jest.requireActual<{ Headers: typeof Headers }>('whatwg-fetch');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Headers')!;
  Object.defineProperty(globalThis, 'Headers', { configurable: true, writable: true, value: nativeHeaders });
  disposals.push(() => Object.defineProperty(globalThis, 'Headers', descriptor));
}

async function failSave(fixture: ReturnType<typeof makeHost>, view: StorageView) {
  fixture.native.rejectNext(op => op.op === 'set');
  await view.setItem(fixture.storageKey, sessionJson());
}

function isolatedData() {
  const f = makeHost();
  const core = createHostCore(f.deps);
  const module = data.createData({ core, transport: f.transport.fetch, dataUrl, publishableKey, restBase });
  disposals.push(() => {
    module.teardown();
    retireLive(core);
  });
  return { ...f, core, module };
}

describe('data', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: 1_800_000_000_000, doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
    socket = installWebSocketStub();
  });

  afterEach(async () => {
    try {
      for (const release of releases.splice(0).reverse()) release();
      for (const host of hosts.splice(0).reverse()) host.dispose();
      for (const dispose of disposals.splice(0).reverse()) dispose();
      assertNoOpenHolds();
      await settle();
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
      socket.restore();
      mockClientInterceptor.captures.length = 0;
    }
  });

  it('D1_missingConfig', () => {
    const valid = makeHost();
    expect(() => valid.host.dataClient(null)).not.toThrow();
    const before = mockClientInterceptor.captures.length;
    for (const options of [{ dataUrl: undefined }, { publishableKey: undefined }]) {
      const { host } = makeHost(options);
      expect(() => host.dataClient(null)).toThrow(TypeError);
    }
    expect(mockClientInterceptor.captures).toHaveLength(before);
  });

  it('D1_modeAndFacade', async () => {
    const { host: legacy } = makeHost({ appState: undefined });
    const { host, factory, probe, raw, storageKey, adopt } = makeHost();
    const { handle, client } = await adopt();
    const read = jest.spyOn(client, 'getSession');
    const listener = jest.fn();
    host.onEvent(listener);
    await raw.setItem(storageKey, sessionJson({ expires_at: inRefreshMargin() }));
    factory.respond(refreshGrant, tokenResponse);
    const mark = probe.mark();
    const rev = host.sessionEventRev();

    const anonymous = host.dataClient(null);
    const owner = host.dataClient(handle);
    expect(Object.isFrozen(owner)).toBe(true);
    expect(host.dataClient(null)).toBe(anonymous);
    expect(host.dataClient(handle)).toBe(owner);
    expect(owner).not.toBe(anonymous);
    for (const facade of [anonymous, owner]) {
      expect(Object.keys(facade).sort()).toEqual(['from', 'rpc']);
      expect('auth' in facade).toBe(false);
    }
    expect(mockClientInterceptor.captures).toHaveLength(2);
    for (const { client: rawClient, realtimeAccessToken } of mockClientInterceptor.captures) {
      expect(() => rawClient.auth.getSession).toThrow('accessing supabase.auth.getSession is not possible');
      expect(() => rawClient.auth.admin).toThrow('accessing supabase.auth.admin is not possible');
      await expect(realtimeAccessToken?.()).resolves.toBeNull();
    }
    await settle();
    expect(read).not.toHaveBeenCalled();
    expect(probe.since(mark)).toEqual([]);
    expect(factory.requests).toEqual([]);
    expect(host.sessionEventRev()).toBe(rev);
    expect(listener).not.toHaveBeenCalled();

    const mode = new TypeError('HOST-2 mode required');
    expect(() => legacy.dataClient(null)).toThrow(mode);
    await expect(legacy.accessToken()).rejects.toThrow(mode);
    await expect(legacy.dataFetch(target)).rejects.toThrow(mode);
  });

  it('D2_anonymousStates', async () => {
    const f = makeHost({ markerBytes: 'verified-v1' });
    f.file.failText(1);
    f.host.start();
    await f.subs.next(snapshot => snapshot.state === 'startFailed');
    const signingOut = makeHost({ storageKey: 'sb-signing-out-auth-token' });
    await signingOut.adopt();
    expect(signingOut.host.beginSignOut(signOut)).not.toBeNull();
    expect(signingOut.host.snapshot().state).toBe('signingOut');

    for (const fixture of [makeHost(), f, signingOut]) {
      expect(fixture.host.ownerHandle()).toBeNull();
      await expect(fixture.host.accessToken()).resolves.toBeNull();
      const facade = fixture.host.dataClient(null);
      expect(await facade.from('items').select()).toMatchObject({ status: 200, error: null });
      expect(await facade.rpc('items_rpc')).toMatchObject({ status: 200, error: null });
      expect(fixture.transport.calls.map(authorization)).toEqual([
        `Bearer ${publishableKey}`, `Bearer ${publishableKey}`,
      ]);
    }
  });

  it('D3_owner', async () => {
    const f = makeHost();
    const { handle, client } = await f.adopt();
    const read = jest.spyOn(client, 'getSession');
    const facade = f.host.dataClient(handle);
    expect(await facade.from('items').select()).toMatchObject({ status: 200, error: null });
    expect(await facade.rpc('items_rpc')).toMatchObject({ status: 200, error: null });
    expect(read).toHaveBeenCalledTimes(2);
    expect(f.transport.calls.map(authorization)).toEqual([`Bearer ${userToken}`, `Bearer ${userToken}`]);
    await expect(f.host.dataFetch(target, bearer(userToken))).resolves.toMatchObject({ status: 200 });
  });

  it('D4_noRetry', async () => {
    const networkFailure = new Error('transport failed');
    const transport = createRecordingTransport(jest.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message: 'unavailable' }, { status: 503, headers: { 'Retry-After': '0' } }))
      .mockRejectedValueOnce(networkFailure));
    const f = makeHost({ fetch: transport.fetch });
    const { handle, client } = await f.adopt();
    const read = jest.spyOn(client, 'getSession');
    const facade = f.host.dataClient(handle);
    const unavailable = facade.from('items').select().then(result => result);
    await jest.runAllTimersAsync();
    expect(await unavailable).toMatchObject({ status: 503 });
    expect(read).toHaveBeenCalledTimes(1);
    expect(transport.calls).toHaveLength(1);

    const failed = facade.from('items').select().then(result => result);
    await jest.runAllTimersAsync();
    expect(await failed).toMatchObject({ status: 0, error: { message: expect.stringContaining(networkFailure.message) } });
    expect(read).toHaveBeenCalledTimes(2);
    expect(transport.calls).toHaveLength(2);
  });

  it('D4_explicitRetry', async () => {
    const transport = createRecordingTransport(async () => Response.json(
      { message: 'unavailable' }, { status: 503, headers: { 'Retry-After': '0' } },
    ));
    const f = makeHost({ fetch: transport.fetch });
    const { handle, client } = await f.adopt();
    const read = jest.spyOn(client, 'getSession');
    const facade = f.host.dataClient(handle);
    const builder = facade.from('items').select();
    builder.retry(true);
    const query = builder.then(result => result);
    await jest.runAllTimersAsync();
    expect(await query).toMatchObject({ status: 0, error: { message: 'TypeError: retry refused' } });
    expect(transport.calls).toHaveLength(1);
    expect(read.mock.results.length).toBeGreaterThan(1);
    for (const result of read.mock.results) {
      await expect(result.value).resolves.toMatchObject({ data: { session: { access_token: userToken } } });
    }

    transport.calls.length = 0;
    read.mockClear();
    const acrossSignOut = facade.from('items').select().retry(true).then(result => result);
    await settle();
    expect(transport.calls).toHaveLength(1);
    expect(f.host.beginSignOut(signOut)).not.toBeNull();
    await jest.runAllTimersAsync();
    expect(await acrossSignOut).toMatchObject({ status: 0, error: { message: 'TypeError: session ended' } });
    expect(read).toHaveBeenCalledTimes(1);
    expect(transport.calls).toHaveLength(1);
  });

  it('D5_lossBeforeIssue', async () => {
    const f = makeHost();
    const { handle, view } = await f.adopt();
    const facade = f.host.dataClient(handle);
    expect(await facade.from('items').select()).toMatchObject({ status: 200 });
    f.transport.calls.length = 0;
    const captured = capture();
    const lookup = jest.fn(captured.accessToken!);
    captured.overrideAccessToken(lookup);
    const held = spyOnView(view).gate(call => call.op === 'getItem' && call.key === f.storageKey);
    releases.push(held.release);
    const request = facade.from('items').select().then(result => result);
    await held.settled;
    expect(f.host.beginSignOut(signOut)).not.toBeNull();
    held.release();

    await expect(lookup.mock.results[0].value).rejects.toThrow(new TypeError('session ended'));
    expect(await request).toMatchObject({ status: 0, error: { message: 'TypeError: session ended' } });
    expect(f.transport.calls).toEqual([]);
    expect(await f.host.dataClient(null).from('items').select()).toMatchObject({ status: 200 });
  });

  it.each([
    ['D6_signOut', 'signOut'],
    ['D6_dispose', 'dispose'],
    ['D14_gatedRpc', 'rpc'],
  ] as const)('%s', async (_id, loss) => {
    const f = makeHost();
    const { handle } = await f.adopt();
    const facade = f.host.dataClient(handle);
    expect(await facade.from('items').select()).toMatchObject({ status: 200 });
    f.transport.calls.length = 0;
    const held = mockClientInterceptor.holdNextToken();
    releases.push(held.release);
    const builder = loss === 'rpc' ? facade.rpc('items_rpc') : facade.from('items').select();
    const pending = builder.then(result => result);
    await held.arrived;
    if (loss === 'dispose') f.host.dispose();
    else expect(f.host.beginSignOut(signOut)).not.toBeNull();
    held.release();

    const message = loss === 'dispose' ? 'TypeError: host disposed' : 'TypeError: session ended';
    expect(await pending).toMatchObject({ status: 0, error: { message } });
    expect(f.transport.calls).toEqual([]);
  });

  it('D7_persistFailed', async () => {
    const f = makeHost();
    const { handle, client, view } = await f.adopt();
    const facade = f.host.dataClient(handle);
    const read = jest.spyOn(client, 'getSession');
    await expect(f.host.accessToken()).resolves.toBe(userToken);
    await expect(f.host.dataFetch(target, bearer(userToken))).resolves.toMatchObject({ status: 200 });
    f.transport.calls.length = 0;
    read.mockClear();
    await failSave(f, view);

    expect(await facade.from('items').select()).toMatchObject({
      status: 0, error: { message: 'TypeError: session not persisted' },
    });
    expect(read).not.toHaveBeenCalled();
    await expect(f.host.dataFetch(target, bearer(userToken))).rejects.toThrow(new TypeError('session ended'));
    expect(f.transport.calls).toEqual([]);
    await expect(f.host.dataFetch(target, bearer(publishableKey))).resolves.toMatchObject({ status: 200 });
  });

  it('D7_persistFailedDuringRead', async () => {
    const f = makeHost();
    const { handle, view } = await f.adopt();
    const facade = f.host.dataClient(handle);
    expect(await facade.from('items').select()).toMatchObject({ status: 200 });
    f.transport.calls.length = 0;
    const captured = capture();
    const lookup = jest.fn(captured.accessToken!);
    captured.overrideAccessToken(lookup);
    const held = spyOnView(view).gate(call => call.op === 'getItem' && call.key === f.storageKey);
    releases.push(held.release);
    const pending = facade.from('items').select().then(result => result);
    await held.settled;
    await failSave(f, view);
    held.release();
    await expect(lookup.mock.results[0].value).rejects.toThrow(new TypeError('session ended'));
    expect(await pending).toMatchObject({ status: 0, error: { message: 'TypeError: session ended' } });
    expect(f.transport.calls).toEqual([]);
  });

  it('D8_bearerReuse', async () => {
    const { core, module, factory, raw, transport } = isolatedData();
    const first = newRecord(core, raw, factory.newAuthClient);
    const second = newRecord(core, raw, factory.newAuthClient);
    disposals.push(() => { void first.client.dispose(); void second.client.dispose(); });
    const session = JSON.parse(sessionJson()) as Session;
    for (const record of [first, second]) {
      jest.spyOn(record.client, 'getSession').mockResolvedValue({ data: { session }, error: null });
    }
    core.current = first;
    await expect(module.accessToken()).resolves.toBe(userToken);
    await expect(module.dataFetch(target, bearer(userToken))).resolves.toMatchObject({ status: 200 });
    transport.calls.length = 0;

    core.current = second;
    await expect(module.accessToken()).rejects.toThrow(new TypeError('bearer reused'));
    await expect(module.dataFetch(target, bearer(userToken))).rejects.toThrow(new TypeError('session ended'));
    expect(transport.calls).toEqual([]);
  });

  it('D9_transportInputs', async () => {
    useNativeHeaders();
    const { host, transport } = makeHost();
    await expect(host.dataFetch(new Request(target) as unknown as URL)).rejects.toThrow(new TypeError('unsupported request'));
    await expect(host.dataFetch(target, bearer('unknown'))).rejects.toThrow(new TypeError('session ended'));
    await expect(host.dataFetch(target, { headers: { Authorization: 'Basic key' } }))
      .rejects.toThrow(new TypeError('bad authorization'));
    expect(transport.calls).toEqual([]);

    const supplied = new Headers({ 'X-Checked': 'yes' });
    await expect(host.dataFetch(new URL(target), { headers: supplied })).resolves.toMatchObject({ status: 200 });
    expect(transport.calls).toHaveLength(1);
    const [{ input, init }] = transport.calls;
    expect(input).toBe(target);
    expect(init?.headers).toBeInstanceOf(Headers);
    expect(init?.headers).not.toBe(supplied);
    expect(new Headers(init?.headers).get('X-Checked')).toBe('yes');
    expect(authorization({ init })).toBeNull();
    expect(init?.redirect).toBe('error');
  });

  it('D9_syncTransportThrow', async () => {
    const failure = new Error('synchronous transport');
    const reply = jest.fn<typeof fetch>().mockImplementationOnce(() => { throw failure; })
      .mockResolvedValueOnce(Response.json([]));
    const { host } = makeHost({ fetch: reply });
    const signal = new AbortController().signal;
    const detach = jest.spyOn(signal, 'removeEventListener');
    await expect(host.dataFetch(target, { signal })).rejects.toBe(failure);
    expect(detach).toHaveBeenCalledTimes(1);
    await expect(host.dataFetch(target)).resolves.toMatchObject({ status: 200 });
  });

  it('D9_emptySdkToken', async () => {
    useNativeHeaders();
    const { host, transport } = makeHost();
    const facade = host.dataClient(null);
    expect(await facade.from('items').select()).toMatchObject({ status: 200 });
    capture().overrideAccessToken(async () => '');
    expect(await facade.from('items').select()).toMatchObject({ status: 200 });
    expect(transport.calls.map(authorization)).toEqual([`Bearer ${publishableKey}`, null]);
  });

  it('D10_busy', async () => {
    const f = makeHost();
    const { host } = f;
    const { handle, client } = await f.adopt();
    const read = jest.spyOn(client, 'getSession');
    const core = createHostCore(f.deps);
    const module = data.createData({ core, transport: f.transport.fetch, dataUrl, publishableKey, restBase });
    disposals.push(module.teardown);
    const observations: { clients: unknown[]; fetch: Promise<unknown>; token: Promise<unknown> }[] = [];
    function callDuringGuard(api: typeof module | typeof host) {
      const clients = [null, handle].map(binding => {
        try { return api.dataClient(binding); } catch (error) { return error; }
      });
      observations.push({
        clients,
        fetch: api.dataFetch(target).catch(error => error),
        token: api.accessToken().catch(error => error),
      });
    }

    const checkProxy = new Proxy(signOut, {
      ownKeys(input) {
        callDuringGuard(host);
        return Reflect.ownKeys(input);
      },
    });
    host.onOwnershipLost(() => callDuringGuard(host));
    host.postOutcome(checkProxy);
    jest.spyOn(f.clock.clock, 'now').mockImplementationOnce(() => {
      callDuringGuard(module);
      return 0;
    });
    core.callClock(core.deps.clock.now);
    expect(host.beginSignOut(signOut)).not.toBeNull();

    const busy = new TypeError('host busy');
    expect(observations).toHaveLength(3);
    for (const observation of observations) {
      for (const refusal of [...observation.clients, await observation.fetch, await observation.token]) {
        expect(refusal).toBeInstanceOf(TypeError);
        expect(refusal).toEqual(busy);
      }
    }
    expect(read).not.toHaveBeenCalled();
    expect(mockClientInterceptor.captures).toEqual([]);
    expect(f.transport.calls).toEqual([]);
    expect(await host.dataClient(null).from('items').select()).toMatchObject({ status: 200 });
    await expect(module.dataFetch(target)).resolves.toMatchObject({ status: 200 });
  });

  it('D10_disposed', async () => {
    const f = makeHost();
    const { host } = f;
    const { handle, client } = await f.adopt();
    const facade = host.dataClient(handle);
    const read = jest.spyOn(client, 'getSession');
    expect(await facade.from('items').select()).toMatchObject({ status: 200 });
    f.transport.calls.length = 0;
    read.mockClear();
    host.dispose();

    const disposed = new TypeError('host disposed');
    expect(() => host.dataClient(null)).toThrow(disposed);
    expect(() => host.dataClient(handle)).toThrow(disposed);
    await expect(host.accessToken()).rejects.toThrow(disposed);
    await expect(host.dataFetch(target)).rejects.toThrow(disposed);
    expect(await facade.from('items').select()).toMatchObject({
      status: 0, error: { message: 'TypeError: host disposed' },
    });
    expect(read).not.toHaveBeenCalled();
    expect(f.transport.calls).toEqual([]);
  });

  it('D10_teardown', async () => {
    const { core, module, factory, raw } = isolatedData();
    const record = newRecord(core, raw, factory.newAuthClient);
    disposals.push(() => { void record.client.dispose(); });
    core.current = record;
    const handle = core.makeOwner(record);
    const transport = createExpoLikeTransport();
    const signals: AbortSignal[] = [];
    const pendingModule = data.createData({
      core, dataUrl, publishableKey, restBase,
      transport(input, init) {
        if (init?.signal) signals.push(init.signal);
        return transport.fetch(input, init);
      },
    });
    disposals.push(pendingModule.teardown);
    jest.spyOn(record.client, 'getSession').mockResolvedValue({
      data: { session: JSON.parse(sessionJson()) as Session }, error: null,
    });
    const anon = pendingModule.dataClient(null);
    const owner = pendingModule.dataClient(handle);
    const entries = jest.spyOn(Map.prototype, 'set');
    await expect(pendingModule.accessToken()).resolves.toBe(userToken);
    const held = transport.holdPreparation();
    releases.push(held.release);
    const pending = pendingModule.dataFetch(target, bearer(userToken)).catch(error => error);
    await held.arrived;
    const issuedMap = entries.mock.contexts[entries.mock.calls.findIndex(([key]) => key === userToken)] as Map<unknown, unknown>;
    const inflightMap = entries.mock.contexts[entries.mock.calls.findIndex(([key, value]) => (
      key === record.id && value instanceof Set && value.size === 1
    ))] as Map<unknown, unknown>;
    entries.mockRestore();
    expect(issuedMap.get(userToken)).toEqual({ id: record.id });
    expect(inflightMap.has(record.id)).toBe(true);

    pendingModule.teardown();
    expect(signals[0].aborted).toBe(true);
    expect(issuedMap.size).toBe(0);
    expect(inflightMap.size).toBe(0);
    expect(pendingModule.dataClient(null)).not.toBe(anon);
    expect(pendingModule.dataClient(handle)).not.toBe(owner);
    held.release();
    expect(await pending).toMatchObject({ message: 'fetch failed: The operation was aborted.' });
    expect(transport.starts).toEqual([]);
    await expect(module.dataFetch(target)).resolves.toMatchObject({ status: 200 });
  });

  it('D11_shapeAfterRefresh', async () => {
    const transport = createRecordingTransport();
    const actual = data.createData;
    jest.spyOn(data, 'createData').mockImplementationOnce(deps => actual({
      ...deps, dataUrl, publishableKey, restBase, transport: transport.fetch,
    }));
    const f = await createSessionFixture('expired', {
      refreshReply: () => Response.json({
        access_token: 'malformed', refresh_token: 'new-refresh', expires_in: 3600, user: {},
      }),
    });
    hosts.push(f.host);
    jest.setSystemTime(f.seededExpiryMs - 60_000);
    const handle = f.host.ownerHandle()!;
    const facade = f.host.dataClient(handle);
    expect(await facade.from('items').select()).toMatchObject({ status: 0, error: { message: 'TypeError: no session' } });
    expect(f.factory.requests.map(({ url }) => refreshGrant(url))).toEqual([true]);
    await expect(f.host.dataFetch(target, bearer('malformed'))).rejects.toThrow(new TypeError('session ended'));
    expect(transport.calls).toEqual([]);
    await f.raw.setItem(f.storageKey, sessionJson());
    expect(await facade.from('items').select()).toMatchObject({ status: 200 });
  });

  it('D13_arguments', async () => {
    const { host, transport } = makeHost();
    const method = { toUpperCase: jest.fn(() => 'GET') };
    for (const init of [
      { method: method as unknown as string }, { method: 'OPTIONS' }, { body: new URLSearchParams('x=1') },
      { credentials: 'bad' as RequestCredentials },
    ]) {
      await expect(host.dataFetch(target, init)).rejects.toThrow(new TypeError('bad request'));
    }
    expect(method.toUpperCase).not.toHaveBeenCalled();
    expect(transport.calls).toEqual([]);
    await expect(host.dataFetch(target, { method: 'PUT', body: null, credentials: 'omit' }))
      .resolves.toMatchObject({ status: 200 });
  });

  it('D13_PG32_patch', async () => {
    const { host, transport } = makeHost();
    await expect(host.dataFetch(target, { method: 'patch', body: '{}', credentials: 'include' }))
      .resolves.toMatchObject({ status: 200 });
    expect(transport.calls[0].init).toMatchObject({ method: 'PATCH', body: '{}', credentials: 'include', redirect: 'error' });
  });

  it('D13_PG21_methodDisposes', async () => {
    const { host, transport } = makeHost();
    await expect(host.dataFetch(target)).resolves.toMatchObject({ status: 200 });
    transport.calls.length = 0;

    await expect(host.dataFetch(target, {
      get method() { host.dispose(); return 'GET'; },
    })).rejects.toThrow(new TypeError('host disposed'));
    expect(transport.calls).toEqual([]);
  });

  it('D13_headerPreparationSignOut', async () => {
    useNativeHeaders();
    const f = makeHost();
    await f.adopt();
    await expect(f.host.accessToken()).resolves.toBe(userToken);
    await expect(f.host.dataFetch(target, bearer(userToken))).resolves.toMatchObject({ status: 200 });
    f.transport.calls.length = 0;
    const headers = new Headers(bearer(userToken).headers);
    const forEach = headers.forEach.bind(headers);
    headers.forEach = (callback, receiver) => {
      f.host.beginSignOut(signOut);
      forEach(callback, receiver);
    };
    await expect(f.host.dataFetch(target, { headers })).rejects.toThrow(new TypeError('session ended'));
    expect(f.transport.calls).toEqual([]);
  });

  it('D13_signalPreparationDisposes', async () => {
    const { host, transport } = makeHost();
    const signal = new AbortController().signal;
    const detach = jest.spyOn(signal, 'removeEventListener');
    await expect(host.dataFetch(target)).resolves.toMatchObject({ status: 200 });
    transport.calls.length = 0;
    await expect(host.dataFetch(target, {
      get signal() { host.dispose(); return signal; },
    })).rejects.toThrow(new TypeError('host disposed'));
    expect(detach).toHaveBeenCalledTimes(1);
    expect(transport.calls).toEqual([]);
  });

  it('D14_bindingAfterLoss', async () => {
    const f = makeHost();
    const { host, transport } = f;
    const { handle, client } = await f.adopt();
    const read = jest.spyOn(client, 'getSession');
    const owner = host.dataClient(handle);
    const anonymous = host.dataClient(null);
    expect(await owner.from('items').select()).toMatchObject({ status: 200 });
    expect(await anonymous.from('items').select()).toMatchObject({ status: 200 });
    expect(transport.calls.map(authorization)).toEqual([`Bearer ${userToken}`, `Bearer ${publishableKey}`]);
    expect(read).toHaveBeenCalledTimes(1);
    transport.calls.length = 0;
    read.mockClear();

    const userOnAnonymous = anonymous.from('items').select().setHeader('Authorization', `Bearer ${userToken}`);
    expect(await userOnAnonymous).toMatchObject({ status: 0, error: { message: 'TypeError: session ended' } });
    expect(host.beginSignOut(signOut)).not.toBeNull();
    expect(await owner.from('items').select()).toMatchObject({ status: 0, error: { message: 'TypeError: session ended' } });
    expect(read).not.toHaveBeenCalled();
    expect(transport.calls).toEqual([]);
  });

  it('D15_sharedSelector', async () => {
    const { core, module, factory, raw } = isolatedData();
    const current = newRecord(core, raw, factory.newAuthClient);
    const selected = newRecord(core, raw, factory.newAuthClient);
    disposals.push(() => { void current.client.dispose(); void selected.client.dispose(); });
    core.current = current;
    core.tokenOwner = () => selected;
    const noRead = jest.spyOn(current.client, 'getSession');
    const read = jest.spyOn(selected.client, 'getSession').mockResolvedValue({
      data: { session: JSON.parse(sessionJson()) as Session }, error: null,
    });
    expect(core.isTokenOwner(selected)).toBe(true);
    expect(core.isTokenOwner(current)).toBe(false);
    await expect(module.accessToken()).resolves.toBe(userToken);
    expect(read).toHaveBeenCalledTimes(1);
    expect(noRead).not.toHaveBeenCalled();
    await expect(module.dataFetch(target, bearer(userToken))).resolves.toMatchObject({ status: 200 });
  });

  it.each([
    ['D16_signOut', 'signOut'],
    ['D16_persistFailure', 'persistFailure'],
    ['D16_dispose', 'dispose'],
  ] as const)('%s', async (_id, loss) => {
    const transport = createExpoLikeTransport();
    const handedOff: AbortSignal[] = [];
    let abortedInPersistHook: boolean | undefined;
    const actual = data.createData;
    jest.spyOn(data, 'createData').mockImplementationOnce(deps => {
      const { core } = deps;
      const callHook = core.callHook;
      core.callHook = (hook, record) => {
        callHook(hook, record);
        if (hook === 'persistFailed') abortedInPersistHook = handedOff[1].aborted;
      };
      return actual(deps);
    });
    const f = makeHost({
      fetch(input, init) {
        if (init?.signal) handedOff.push(init.signal);
        return transport.fetch(input, init);
      },
    });
    const { host } = f;
    const { view } = await f.adopt();
    await expect(host.accessToken()).resolves.toBe(userToken);
    await expect(host.dataFetch(target, bearer(userToken))).resolves.toMatchObject({ status: 200 });
    expect(transport.starts).toHaveLength(1);
    transport.starts.length = 0;

    const userHold = transport.holdPreparation();
    const anonHold = transport.holdPreparation();
    releases.push(userHold.release, anonHold.release);
    const user = host.dataFetch(target, bearer(userToken)).catch(error => error);
    const anon = host.dataFetch(target, bearer(publishableKey));
    await Promise.all([userHold.arrived, anonHold.arrived]);
    const [, userSignal, anonymousSignal] = handedOff;
    expect(userSignal.aborted).toBe(false);
    expect(transport.starts).toEqual([]);

    if (loss === 'signOut') {
      expect(host.beginSignOut(signOut)).not.toBeNull();
      expect(userSignal.aborted).toBe(true);
    } else if (loss === 'dispose') {
      host.dispose();
      expect(userSignal.aborted).toBe(true);
    } else {
      await failSave(f, view);
      expect(abortedInPersistHook).toBe(true);
    }

    expect(anonymousSignal.aborted).toBe(false);
    userHold.release();
    expect(await user).toMatchObject({ message: 'fetch failed: The operation was aborted.' });
    expect(transport.starts).toEqual([]);
    anonHold.release();
    await expect(anon).resolves.toMatchObject({ status: 200 });
    expect(transport.starts).toHaveLength(1);
    expect(authorization(transport.starts[0])).toBe(`Bearer ${publishableKey}`);
  });

  it('D16_endSession', async () => {
    const transport = createExpoLikeTransport();
    const signals: AbortSignal[] = [];
    const f = makeHost({
      fetch(input, init) {
        if (init?.signal) signals.push(init.signal);
        return transport.fetch(input, init);
      },
    });
    const { host } = f;
    const { handle } = await f.adopt();
    await expect(host.accessToken()).resolves.toBe(userToken);
    await expect(host.dataFetch(target, bearer(userToken))).resolves.toMatchObject({ status: 200 });
    expect(transport.starts).toHaveLength(1);
    transport.starts.length = 0;

    const userHold = transport.holdPreparation();
    const anonymousHold = transport.holdPreparation();
    releases.push(userHold.release, anonymousHold.release);
    const user = host.dataFetch(target, bearer(userToken)).catch(error => error);
    const anonymous = host.dataFetch(target, bearer(publishableKey));
    await Promise.all([userHold.arrived, anonymousHold.arrived]);
    const [, userSignal, anonymousSignal] = signals;
    expect(userSignal.aborted).toBe(false);
    const atLoss = jest.fn(() => userSignal.aborted);
    host.onOwnershipLost(atLoss);

    await f.raw.removeItem(f.storageKey);
    await expect(host.endSession(handle)).resolves.toBe('ended');
    expect(atLoss).toHaveReturnedWith(true);
    expect(anonymousSignal.aborted).toBe(false);
    userHold.release();
    expect(await user).toMatchObject({ message: 'fetch failed: The operation was aborted.' });
    expect(transport.starts).toEqual([]);
    anonymousHold.release();
    await expect(anonymous).resolves.toMatchObject({ status: 200 });
    expect(transport.starts).toHaveLength(1);
    expect(authorization(transport.starts[0])).toBe(`Bearer ${publishableKey}`);
  });

  it('D17_destinations', async () => {
    const f = makeHost();
    const { host, transport } = f;
    const { handle } = await f.adopt();
    const anonymous = host.dataClient(null);
    const anonymousFetch = capture().fetch!;
    const owner = host.dataClient(handle);
    const ownerFetch = capture().fetch!;

    expect(await anonymous.from('items').select()).toMatchObject({ status: 200 });
    expect(await owner.from('items').select()).toMatchObject({ status: 200 });
    await expect(host.dataFetch(target)).resolves.toMatchObject({ status: 200 });
    expect(transport.calls.map(call => call.input)).toEqual([`${target}?select=*`, `${target}?select=*`, target]);
    transport.calls.length = 0;

    for (const destination of ['https://other.example/base/rest/v1/items', 'https://project.example/rest/v1/items']) {
      await expect(anonymousFetch(destination, bearer(publishableKey))).rejects.toThrow(new TypeError('wrong destination'));
      await expect(ownerFetch(destination, bearer(userToken))).rejects.toThrow(new TypeError('wrong destination'));
      await expect(host.dataFetch(destination)).rejects.toThrow(new TypeError('wrong destination'));
    }
    expect(transport.calls).toEqual([]);
  });

  it('D17_transportCapture', async () => {
    const f = makeHost();
    const read = jest.fn(() => f.transport.fetch);
    const deps: AuthHostDeps = { ...f.deps, get fetch() { return read(); } };
    const configured = createAuthHost(deps);
    hosts.push(configured);
    expect(read).toHaveBeenCalledTimes(1);
    const originalGlobal = createRecordingTransport();
    const replacement = createRecordingTransport();
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch')!;
    disposals.push(() => Object.defineProperty(globalThis, 'fetch', descriptor));
    Object.defineProperty(globalThis, 'fetch', { ...descriptor, value: originalGlobal.fetch });
    const fallback = createAuthHost({ ...f.deps, fetch: undefined });
    hosts.push(fallback);
    Object.defineProperty(globalThis, 'fetch', { ...descriptor, value: replacement.fetch });

    await expect(configured.dataFetch(target)).resolves.toMatchObject({ status: 200 });
    await expect(fallback.dataFetch(target)).resolves.toMatchObject({ status: 200 });
    expect(read).toHaveBeenCalledTimes(1);
    expect(f.transport.calls).toHaveLength(1);
    expect(originalGlobal.calls).toHaveLength(1);
    expect(replacement.calls).toEqual([]);
  });

  it('D18_abortAfterHeaders', async () => {
    const { host, transport } = makeHost();
    const caller = new AbortController();
    await expect(host.dataFetch(target, { signal: caller.signal })).resolves.toMatchObject({ status: 200 });
    const sent = transport.calls[0].init?.signal;
    expect(sent).toBeDefined();
    expect(sent).not.toBe(caller.signal);
    expect(sent?.aborted).toBe(false);
    caller.abort();
    expect(sent?.aborted).toBe(true);
  });

  it('D18_registrationAndRefusal', async () => {
    const { host, transport } = makeHost();
    const controller = new AbortController();
    const { signal } = controller;
    const add = signal.addEventListener.bind(signal);
    const register = jest.spyOn(signal, 'addEventListener').mockImplementationOnce((...args) => {
      controller.abort();
      add(...args);
    });
    const remove = jest.spyOn(signal, 'removeEventListener');
    await expect(host.dataFetch(target, { signal })).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' });
    expect(remove).toHaveBeenCalledWith('abort', register.mock.calls[0][1]);
    await expect(host.dataFetch(target, { signal })).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' });
    expect(register).toHaveBeenCalledTimes(1);

    const active = new AbortController();
    const cleanup = jest.spyOn(active.signal, 'removeEventListener');
    await expect(host.dataFetch(target, { ...bearer('unknown'), signal: active.signal }))
      .rejects.toThrow(new TypeError('session ended'));
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(transport.calls).toEqual([]);
    await expect(host.dataFetch(target, { signal: active.signal })).resolves.toMatchObject({ status: 200 });
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('D18_transportRejection', async () => {
    const failure = new Error('rejected transport');
    const reply = jest.fn<typeof fetch>().mockRejectedValueOnce(failure).mockResolvedValueOnce(Response.json([]));
    const { host } = makeHost({ fetch: reply });
    const { signal } = new AbortController();
    const cleanup = jest.spyOn(signal, 'removeEventListener');
    await expect(host.dataFetch(target, { signal })).rejects.toBe(failure);
    expect(cleanup).toHaveBeenCalledTimes(1);
    await expect(host.dataFetch(target, { signal })).resolves.toMatchObject({ status: 200 });
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['D19_whitespace', `${userToken} `, 'bad token'],
    ['D19_keyAtIssue', publishableKey, 'bad token'],
    ['D9_emptyOwnerToken', '', 'no session'],
  ])('%s', async (_id, invalidToken, message) => {
    useNativeHeaders();
    const f = makeHost();
    const { handle, client } = await f.adopt();
    const facade = f.host.dataClient(handle);
    const ordinary = await client.getSession();
    const valid = ordinary.data.session!;
    jest.spyOn(client, 'getSession').mockResolvedValueOnce({
      data: { session: { ...valid, access_token: invalidToken } }, error: null,
    });
    const entries = jest.spyOn(Map.prototype, 'set');
    expect(await facade.from('items').select()).toMatchObject({ status: 0, error: { message: `TypeError: ${message}` } });
    expect(entries.mock.calls.some(([key, value]) => key === invalidToken && typeof value?.id === 'number')).toBe(false);
    entries.mockRestore();
    expect(f.transport.calls).toEqual([]);
    if (invalidToken === publishableKey) {
      await expect(capture().fetch!(target, bearer(invalidToken))).rejects.toThrow(new TypeError('session ended'));
    }
    expect(await facade.from('items').select()).toMatchObject({ status: 200 });
    expect(f.transport.calls.map(authorization)).toEqual([`Bearer ${userToken}`]);
  });

  it('D19_canonicalHeader', async () => {
    useNativeHeaders();
    const f = makeHost();
    await f.adopt();
    await expect(f.host.accessToken()).resolves.toBe(userToken);
    for (const Authorization of [`Bearer ${userToken} `, `bearer ${userToken}`]) {
      await expect(f.host.dataFetch(target, { headers: { Authorization } })).rejects.toThrow(new TypeError('bad authorization'));
    }
    expect(f.transport.calls).toEqual([]);
    await expect(f.host.dataFetch(target, bearer(userToken))).resolves.toMatchObject({ status: 200 });
  });

  it('D19_handleKeyOrMissing', async () => {
    useNativeHeaders();
    const f = makeHost();
    const { handle } = await f.adopt();
    const owner = f.host.dataClient(handle);
    const boundFetch = capture().fetch!;
    const anonymous = f.host.dataClient(null);
    const anonymousFetch = capture().fetch!;
    expect(await owner.from('items').select().setHeader('Authorization', `Bearer ${publishableKey}`))
      .toMatchObject({ status: 0, error: { message: 'TypeError: session ended' } });
    await expect(boundFetch(target)).rejects.toThrow(new TypeError('session ended'));
    expect(f.transport.calls).toEqual([]);

    expect(await anonymous.from('items').select().setHeader('Authorization', `Bearer ${publishableKey}`))
      .toMatchObject({ status: 200 });
    await expect(anonymousFetch(target)).resolves.toMatchObject({ status: 200 });
    expect(f.transport.calls.map(authorization)).toEqual([`Bearer ${publishableKey}`, null]);
  });

  it('D20_installedSdkReuse', async () => {
    const { core, module, factory, raw, storageKey, transport } = isolatedData();
    const other = makeHost();
    const first = newRecord(core, raw, factory.newAuthClient);
    const second = newRecord(core, other.raw, other.factory.newAuthClient);
    disposals.push(() => { void first.client.dispose(); void second.client.dispose(); });
    await raw.setItem(storageKey, sessionJson());
    await other.raw.setItem(storageKey, sessionJson({ refresh_token: 'other-refresh', user: { id: 'u2' } }));
    await Promise.all([first.client.initialize(), second.client.initialize()]);
    core.current = first;
    const firstHandle = core.makeOwner(first);
    const firstFacade = module.dataClient(firstHandle);
    expect(await firstFacade.from('items').select()).toMatchObject({ status: 200 });
    transport.calls.length = 0;

    core.dropOwner(first);
    core.current = second;
    const secondHandle = core.makeOwner(second);
    const secondFacade = module.dataClient(secondHandle);
    expect(await secondFacade.from('items').select()).toMatchObject({ status: 0, error: { message: 'TypeError: bearer reused' } });
    await expect(module.dataFetch(target, bearer(userToken))).rejects.toThrow(new TypeError('session ended'));
    expect(transport.calls).toEqual([]);
  });

  it('D13_retrySourceCheck', () => {
    const { readdirSync, readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
    const { join, relative, resolve } = jest.requireActual<typeof import('node:path')>('node:path');
    const sourceRoot = resolve(__dirname, '../../..');
    const retryCall = /\.retry\s*\(\s*[^\s)]/;
    expect(retryCall.test('builder.retry(true)')).toBe(true);
    expect(retryCall.test('builder.retry \n(true)')).toBe(true);
    expect(retryCall.test('controller.current?.retry()')).toBe(false);

    function findRetryCalls(directory: string): string[] {
      return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        if (directory === sourceRoot && (entry.name === '__tests__' || entry.name === '__integration__')) return [];
        const file = join(directory, entry.name);
        if (entry.isDirectory()) return findRetryCalls(file);
        if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) return [];
        return retryCall.test(readFileSync(file, 'utf8')) ? [relative(sourceRoot, file)] : [];
      });
    }

    expect(findRetryCalls(sourceRoot)).toEqual([]);
  });
});
