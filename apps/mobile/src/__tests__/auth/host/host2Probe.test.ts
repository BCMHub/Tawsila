import { Blob as NodeBlob } from 'node:buffer';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { AuthClient, type SupportedStorage } from '@supabase/auth-js';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { NativeRequest } from 'expo/src/winter/fetch/NativeRequest';

const PROJECT_URL = 'https://host2-probe.example';
const STORAGE_KEY = 'sb-host2-probe-auth-token';

function createProbeAuthClient(storage: SupportedStorage, fetch?: typeof globalThis.fetch) {
  return new AuthClient({
    url: `${PROJECT_URL}/auth/v1`,
    storageKey: STORAGE_KEY,
    storage,
    persistSession: true,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    skipAutoInitialize: true,
    fetch: fetch ?? (async () => {
      throw new Error('Unexpected auth request in probe');
    }),
  });
}

describe('host2Probe', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('P_S2', async () => {
    const readStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<null>();
    const client = createProbeAuthClient({
      getItem: async () => {
        readStarted.resolve();
        return releaseRead.promise;
      },
      setItem: async () => {},
      removeItem: async () => {},
    });
    const order: string[] = [];
    const initialization = client.initialize().then((result) => {
      order.push('initialize');
      return result;
    });
    try {
      await readStarted.promise;
      const initialDelivery = Promise.withResolvers<void>();
      const earlyCallback = jest.fn((event: string, _session: unknown) => {
        order.push(event);
        initialDelivery.resolve();
      });
      const { data: { subscription } } = client.onAuthStateChange(earlyCallback);
      const registeredSynchronously = client['stateChangeEmitters'].get(subscription.id);

      releaseRead.resolve(null);
      expect(await initialization).toEqual({ error: null });
      await initialDelivery.promise;

      const lateDelivery = Promise.withResolvers<void>();
      const lateCallback = jest.fn((_event: string, _session: unknown) => {
        lateDelivery.resolve();
      });
      client.onAuthStateChange(lateCallback);
      await lateDelivery.promise;

      expect(registeredSynchronously?.callback).toBe(earlyCallback);
      expect(order).toEqual(['initialize', 'INITIAL_SESSION']);
      expect(earlyCallback.mock.calls).toEqual([['INITIAL_SESSION', null]]);
      expect(lateCallback.mock.calls).toEqual([['INITIAL_SESSION', null]]);
    } finally {
      releaseRead.resolve(null);
      await initialization;
      await client.dispose();
    }
  });

  it('P_S9', async () => {
    const client = createProbeAuthClient({
      getItem: async () => null,
      setItem: async () => {},
      removeItem: async () => {},
    });
    try {
      await client.initialize();
      const firstInitial = Promise.withResolvers<void>();
      const secondInitial = Promise.withResolvers<void>();
      const signOutCalls: number[] = [];
      client.onAuthStateChange((event) => {
        if (event === 'INITIAL_SESSION') firstInitial.resolve();
        if (event === 'SIGNED_OUT') {
          signOutCalls.push(1);
          second.unsubscribe();
        }
      });
      const { data: { subscription: second } } = client.onAuthStateChange((event) => {
        if (event === 'INITIAL_SESSION') secondInitial.resolve();
        if (event === 'SIGNED_OUT') signOutCalls.push(2);
      });
      await Promise.all([firstInitial.promise, secondInitial.promise]);

      const firstSignOut = await client.signOut({ scope: 'local' });
      expect(firstSignOut).toEqual({ error: null });
      expect(signOutCalls).toEqual([1, 2]);
      expect(client['stateChangeEmitters'].has(second.id)).toBe(false);

      expect(await client.signOut({ scope: 'local' })).toEqual({ error: null });
      expect(signOutCalls).toEqual([1, 2, 1]);
    } finally {
      await client.dispose();
    }
  });

  it('P_S15', async () => {
    const initialTime = 1_800_000_000_000;
    const now = jest.spyOn(Date, 'now').mockReturnValue(initialTime);
    const expiredBytes = JSON.stringify({
      access_token: 'expired-access-token',
      refresh_token: 'retained-refresh-token',
      expires_at: initialTime / 1000 - 1,
    });
    const stored = new Map([[STORAGE_KEY, expiredBytes]]);
    const getItem = jest.fn(async (key: string) => stored.get(key) ?? null);
    const removeItem = jest.fn(async (_key: string) => {});
    const authFetch = jest.fn<typeof globalThis.fetch>(async () => new Response(
      JSON.stringify({ error_code: 'refresh_token_not_found', message: 'Refresh refused' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    ));
    const refreshUrl = `${PROJECT_URL}/auth/v1/token?grant_type=refresh_token`;
    const client = createProbeAuthClient({
      getItem,
      setItem: async (key, value) => { stored.set(key, value); },
      removeItem,
    }, authFetch);
    try {
      expect(await client.initialize()).toEqual({ error: null });
      expect(authFetch).not.toHaveBeenCalled();

      const first = await client.getSession();
      expect(first.data.session).toBeNull();
      expect(first.error).toMatchObject({ status: 400, code: 'refresh_token_not_found' });
      expect(authFetch.mock.calls.map(([url]) => url)).toEqual([refreshUrl]);
      expect(removeItem).toHaveBeenCalledWith(STORAGE_KEY);
      expect(stored.get(STORAGE_KEY)).toBe(expiredBytes);

      now.mockReturnValue(initialTime + 59_999);
      authFetch.mockClear();
      getItem.mockClear();
      removeItem.mockClear();
      const cached = await client.getSession();
      expect(cached.error).toBe(first.error);
      expect(cached.data.session).toBeNull();
      expect(authFetch).not.toHaveBeenCalled();
      // The first read loads the bytes. The second is the outer post-error re-read.
      expect(getItem.mock.calls).toEqual([[STORAGE_KEY], [STORAGE_KEY]]);
      expect(removeItem).not.toHaveBeenCalled();

      now.mockReturnValue(initialTime + 60_001);
      const fresh = await client.getSession();
      expect(authFetch.mock.calls.map(([url]) => url)).toEqual([refreshUrl]);
      expect(fresh.error).toMatchObject({ status: 400, code: 'refresh_token_not_found' });
      expect(fresh.error).not.toBe(first.error);
    } finally {
      await client.dispose();
    }
  });

  it('P_T1', async () => {
    const token = Promise.withResolvers<string>();
    const lookupStarted = Promise.withResolvers<void>();
    const order: string[] = [];
    void token.promise.then(() => { order.push('token resolved'); });
    const accessToken = jest.fn<() => Promise<string | null>>(() => {
      lookupStarted.resolve();
      return token.promise;
    }).mockResolvedValueOnce(null); // The constructor's realtime warm-up call.

    const tokenPrototype = SupabaseClient.prototype as unknown as {
      _getSessionToken(): Promise<string | null>;
    };
    const getSessionToken = tokenPrototype._getSessionToken;
    jest.spyOn(tokenPrototype, '_getSessionToken').mockImplementation(function (this: typeof tokenPrototype) {
      const sessionToken = getSessionToken.call(this);
      // Observe settlement before the SDK's await resumes, without replacing its promise.
      void sessionToken.then(() => {
        order.push('session token resolved');
        queueMicrotask(() => { order.push('next microtask'); });
      });
      return sessionToken;
    });

    const customFetch = jest.fn<typeof globalThis.fetch>(async () => {
      order.push('custom fetch');
      return new Response('[]', { status: 200 });
    });
    const client = createClient(PROJECT_URL, 'probe-key', {
      accessToken,
      db: { retry: false },
      realtime: { accessToken: async () => null },
      global: { fetch: customFetch },
    });
    expect(accessToken).toHaveBeenCalledTimes(1);
    expect(() => client.auth.getSession).toThrow('accessing supabase.auth.getSession is not possible');
    expect(() => client.auth.admin).toThrow('accessing supabase.auth.admin is not possible');

    const query = client.from('probe').select().then((result) => result);
    await lookupStarted.promise;
    const fetchCallsWhileHeld = customFetch.mock.calls.length;
    token.resolve('probe-access-token');
    expect(await query).toMatchObject({ data: [], error: null, status: 200 });

    expect(fetchCallsWhileHeld).toBe(0);
    expect(order).toEqual(['token resolved', 'session token resolved', 'custom fetch', 'next microtask']);
    expect(customFetch).toHaveBeenCalledTimes(1);
    const [input, init] = customFetch.mock.calls[0];
    expect(input).toBe(`${PROJECT_URL}/rest/v1/probe?select=*`);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer probe-access-token');
  });

  it('P_X1', async () => {
    // Expo's package exports resolve to the build by default. Load the installed source explicitly.
    const source = join(dirname(require.resolve('expo/package.json')), 'src/winter/fetch');
    const { fetch: expoFetch } = jest.requireActual<typeof import('expo/fetch')>(join(source, 'fetch.ts'));
    const { ExpoFetchModule } = jest.requireActual<typeof import('expo/src/winter/fetch/ExpoFetchModule')>(
      join(source, 'ExpoFetchModule.ts'),
    );
    const start = jest.spyOn(ExpoFetchModule.NativeRequest.prototype as NativeRequest, 'start');

    const controller = new AbortController();
    const reason = new Error('aborted during body preparation');
    const bytes = Uint8Array.of(7);
    const blob = new NodeBlob([bytes], { type: 'application/octet-stream' });
    const readBody = blob.arrayBuffer.bind(blob);
    const releaseBody = Promise.withResolvers<void>();
    const arrayBuffer = jest.spyOn(blob, 'arrayBuffer').mockImplementation(async () => {
      await releaseBody.promise;
      return readBody();
    });
    // Expo's blob-like branch uses only type and arrayBuffer, which Node's Blob provides.
    const body = blob as unknown as Blob;
    const url = `${PROJECT_URL}/transport`;

    const pending = expoFetch(url, { method: 'POST', body, signal: controller.signal });
    expect(arrayBuffer).toHaveBeenCalledTimes(1);
    controller.abort(reason);
    releaseBody.resolve();

    await expect(pending).rejects.toMatchObject({
      message: 'fetch failed: The operation was aborted.',
      cause: reason,
    });
    expect(start).not.toHaveBeenCalled();

    const response = await expoFetch(url, { method: 'POST', body, signal: new AbortController().signal });
    expect(response).toBeInstanceOf(ExpoFetchModule.NativeResponse);
    expect(arrayBuffer).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'POST' }), bytes);
  });
});
