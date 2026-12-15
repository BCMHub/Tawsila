import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { secureStorage } from '../../features/auth/secureStorage';
import { getHost, logoutObserver, setHostForTests, type AuthHost } from '../../lib/supabase';
import { createFileDouble, createNativeStore, sessionJson, tokenResponse } from './host/harness';

let mockNative: ReturnType<typeof createNativeStore>;
let mockMarker: Awaited<ReturnType<ReturnType<typeof createFileDouble>['getFile']>>;

jest.mock('expo-secure-store', () => ({
  getItemAsync: (key: string) => mockNative.store.getItemAsync(key),
  setItemAsync: (key: string, value: string) => mockNative.store.setItemAsync(key, value),
  deleteItemAsync: (key: string) => mockNative.store.deleteItemAsync(key),
}));
jest.mock('expo-file-system', () => ({
  File: function () { return mockMarker; },
  Paths: { document: 'document' },
}));

type Client = NonNullable<ReturnType<AuthHost['beginSignOut']>>['client'];
const projectUrl = 'https://logout-observation.example';
const logoutUrl = projectUrl + '/auth/v1/logout?scope=local';
const refreshUrl = projectUrl + '/auth/v1/token?grant_type=refresh_token';
const storageKey = 'sb-logout-observation-auth-token';
const sdkMs = 8000;
const originalUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const originalKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const hosts: AuthHost[] = [];
let transport: jest.SpiedFunction<typeof fetch>;

function reply204(url = logoutUrl, redirected = false): Response {
  return Object.defineProperties(new Response(null, { status: 204 }), {
    url: { value: url },
    redirected: { value: redirected },
  });
}

function holdResponse() {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  let arrived!: () => void;
  const dispatched = new Promise<void>(resolve => { arrived = resolve; });
  transport.mockImplementationOnce(() => {
    arrived();
    return pending;
  });
  return { dispatched, release: () => release(reply204()) };
}

async function ticketClient(id = 'run'): Promise<Client> {
  setHostForTests();
  await secureStorage.setItem(storageKey, sessionJson());
  const host = getHost();
  hosts.push(host);
  await new Promise<void>((resolve, reject) => {
    const unsubscribe = host.subscribe(() => {
      const { state } = host.snapshot();
      if (state === 'starting' || state === 'cleaning') return;
      unsubscribe();
      if (state === 'signedIn') resolve();
      else reject(new Error(`Expected a signed-in fixture, got ${state}`));
    });
    host.start();
  });
  const ticket = host.beginSignOut({ id, kind: 'signout', phase: 'running' });
  if (ticket === null) throw new Error('Expected a sign-out ticket');
  return ticket.client;
}

// Access the pinned SDK's configured fetch for explicit passthrough calls and
// to observe the raw TypeError before GoTrue translates it to an auth error.
function sdkTransport(client: Client) {
  return client as unknown as { fetch: typeof fetch };
}

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'clearImmediate'] });
  process.env.EXPO_PUBLIC_SUPABASE_URL = projectUrl;
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'fixture-publishable-key';
  mockNative = createNativeStore();
  mockMarker = await createFileDouble('verified-v1').getFile();
  transport = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => reply204());
});

afterEach(() => {
  for (const host of hosts.splice(0)) host.dispose();
  setHostForTests();
  if (originalUrl === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
  else process.env.EXPO_PUBLIC_SUPABASE_URL = originalUrl;
  if (originalKey === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  else process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = originalKey;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('attributes a local logout only to the armed ticket client', async () => {
  const client = await ticketClient();
  const other = await ticketClient('other');
  logoutObserver.arm(client, 'run', Date.now() + sdkMs);

  expect(await other.admin.signOut('other-token', 'local')).toEqual({ data: null, error: null });
  expect(logoutObserver.result(client)).toEqual({ dispatches: 0, responses: [], rejections: 0 });
  expect(await client.signOut({ scope: 'local' })).toEqual({ error: null });
  logoutObserver.close(client);

  expect(logoutObserver.result(client)).toEqual({
    dispatches: 1, responses: [{ status: 204, redirected: false, url: logoutUrl }], rejections: 0,
  });
  expect(transport).toHaveBeenCalledTimes(2);
});

it('observes no logout when the SDK finds no stored token', async () => {
  const client = await ticketClient();
  await secureStorage.removeItem(storageKey);
  logoutObserver.arm(client, 'run', Date.now() + sdkMs);

  expect(await client.signOut({ scope: 'local' })).toEqual({ error: null });
  expect(transport).not.toHaveBeenCalled();
  expect(logoutObserver.result(client)).toEqual({ dispatches: 0, responses: [], rejections: 0 });

  // A positive control proves the same observer was armed during the zero-dispatch case.
  await client.admin.signOut('explicit-token', 'local');
  logoutObserver.close(client);
  expect(logoutObserver.result(client).dispatches).toBe(1);
});

it('ignores a 204 that settles after disarm', async () => {
  const client = await ticketClient();
  const held = holdResponse();
  logoutObserver.arm(client, 'run', Date.now() + sdkMs);
  const signingOut = client.signOut({ scope: 'local' });
  await held.dispatched;
  logoutObserver.close(client);
  held.release();

  expect(await signingOut).toEqual({ error: null });
  expect(logoutObserver.result(client)).toEqual({ dispatches: 1, responses: [], rejections: 0 });
});

it('sets redirect error only for the attributed POST and passes other requests through', async () => {
  const client = await ticketClient();
  const other = await ticketClient('other');
  const passthrough = { method: 'POST', redirect: 'manual', body: '{}' } as const;
  const get = { method: 'GET', redirect: 'follow' } as const;
  const globalLogoutUrl = projectUrl + '/auth/v1/logout?scope=global';

  await client.admin.signOut('before-arm', 'local');
  logoutObserver.arm(client, 'run', Date.now() + sdkMs);
  await sdkTransport(client).fetch(refreshUrl, passthrough);
  await sdkTransport(client).fetch(logoutUrl, get);
  await sdkTransport(client).fetch(globalLogoutUrl, passthrough);
  await client.admin.signOut('ticket-token', 'local');
  logoutObserver.close(client);
  await other.admin.signOut('other-token', 'local');

  expect(transport.mock.calls.map(([url, init]) => [url, init?.redirect])).toEqual([
    [logoutUrl, undefined],
    [refreshUrl, 'manual'],
    [logoutUrl, 'follow'],
    [globalLogoutUrl, 'manual'],
    [logoutUrl, 'error'],
    [logoutUrl, undefined],
  ]);
  expect(transport.mock.calls[1][1]).toBe(passthrough);
  expect(transport.mock.calls[2][1]).toBe(get);
  expect(transport.mock.calls[3][1]).toBe(passthrough);
  expect(logoutObserver.result(client).dispatches).toBe(1);
});

it('freezes two dispatches and one response when the second logout is pending at close', async () => {
  const client = await ticketClient();
  logoutObserver.arm(client, 'run', Date.now() + sdkMs);
  await client.admin.signOut('first-token', 'local');

  const held = holdResponse();
  const second = client.admin.signOut('second-token', 'local');
  await held.dispatched;
  logoutObserver.close(client);
  const frozen = logoutObserver.result(client);
  held.release();
  await second;
  logoutObserver.close(client);

  expect(frozen).toEqual({
    dispatches: 2, responses: [{ status: 204, redirected: false, url: logoutUrl }], rejections: 0,
  });
  expect(logoutObserver.result(client)).toBe(frozen);
  expect(Object.isFrozen(frozen)).toBe(true);
  expect(Object.isFrozen(frozen.responses)).toBe(true);
  expect(Object.isFrozen(frozen.responses[0])).toBe(true);
});

it.each([
  { name: 'a mismatched URL', url: projectUrl + '/auth/v1/wrong', redirected: false },
  { name: 'redirected true', url: logoutUrl, redirected: true },
])('reports $name on a 204 for the verdict', async ({ url, redirected }) => {
  const client = await ticketClient();
  transport.mockResolvedValueOnce(reply204(url, redirected));
  logoutObserver.arm(client, 'run', Date.now() + sdkMs);

  expect(await client.signOut({ scope: 'local' })).toEqual({ error: null });
  logoutObserver.close(client);
  expect(logoutObserver.result(client)).toEqual({
    dispatches: 1, responses: [{ status: 204, url, redirected }], rejections: 0,
  });
});

it('records a 302 as a fetch rejection with zero requests to the redirect target', async () => {
  const client = await ticketClient();
  const target = projectUrl + '/redirect-target';
  const redirect = new Response(null, { status: 302, headers: { location: target } });
  transport.mockImplementation(async (input, init) => {
    if (input === target) return new Response('{}', { status: 200 });
    if (input !== logoutUrl) throw new Error(`Unexpected fetch: ${String(input)}`);
    if (init?.redirect === 'error') throw new TypeError('Redirect blocked');
    return globalThis.fetch(redirect.headers.get('location')!);
  });
  logoutObserver.arm(client, 'run', Date.now() + sdkMs);

  const result = await client.signOut({ scope: 'local' });
  logoutObserver.close(client);
  expect(transport.mock.calls.map(([url]) => url)).toEqual([logoutUrl]);
  expect(result.error).toBeInstanceOf(AuthRetryableFetchError);
  expect(logoutObserver.result(client)).toEqual({ dispatches: 1, responses: [], rejections: 1 });
});

it.each(['disarm', 'the deadline with its callback held'] as const)(
  'fences an SDK token retry before transport after %s',
  async (boundary) => {
    const client = await ticketClient();
    const sdkFetch = jest.spyOn(sdkTransport(client), 'fetch');
    const deadlineAt = Date.now() + sdkMs;
    const deadlineCallback = jest.fn(() => logoutObserver.close(client));
    const deadlineTimer = setTimeout(deadlineCallback, sdkMs);
    logoutObserver.arm(client, 'run', deadlineAt);
    transport.mockResolvedValueOnce(new Response(null, { status: 503 }));
    transport.mockResolvedValue(tokenResponse());

    const refreshing = client.refreshSession({ refresh_token: 'rt-1' });
    await jest.advanceTimersByTimeAsync(0);
    if (boundary === 'disarm') logoutObserver.close(client);
    else jest.setSystemTime(deadlineAt + 1);
    await jest.advanceTimersByTimeAsync(200);
    clearTimeout(deadlineTimer);
    await jest.runAllTimersAsync();
    await refreshing;

    expect(deadlineCallback).not.toHaveBeenCalled();
    expect(sdkFetch.mock.calls.slice(0, 2).map(([url]) => url)).toEqual([refreshUrl, refreshUrl]);
    expect(transport.mock.calls.map(([url]) => url)).toEqual([refreshUrl]);
    await expect(sdkFetch.mock.results[1].value).rejects.toBeInstanceOf(TypeError);
  },
);

it('ignores a 204 settling past the deadline before the deadline callback runs', async () => {
  const client = await ticketClient();
  const held = holdResponse();
  const deadlineAt = Date.now() + sdkMs;
  const deadlineCallback = jest.fn(() => logoutObserver.close(client));
  const deadlineTimer = setTimeout(deadlineCallback, sdkMs);
  logoutObserver.arm(client, 'run', deadlineAt);

  const signingOut = client.signOut({ scope: 'local' });
  await held.dispatched;
  jest.setSystemTime(deadlineAt + 1);
  held.release();
  expect(await signingOut).toEqual({ error: null });

  clearTimeout(deadlineTimer);
  expect(deadlineCallback).not.toHaveBeenCalled();
  expect(logoutObserver.result(client)).toEqual({ dispatches: 1, responses: [], rejections: 0 });
});
