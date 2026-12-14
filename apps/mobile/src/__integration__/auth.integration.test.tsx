import { useEffect } from 'react';
import { afterAll, afterEach, beforeAll, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import { AuthClient, createClient, type Session, type AuthChangeEvent } from '@supabase/supabase-js';
import { AuthProvider, useAuth } from '../features/auth/AuthProvider';
import { createAuthHost, type AuthHostDeps } from '../features/auth/host';
import { createMarker } from '../features/auth/installGuard';
import { createSecureStorage } from '../features/auth/secureStorage';
import { adaptOnboardingClient, createOnboardingApi } from '../features/onboarding/api';
import { createAdapterProbe, createClock, createFileDouble, createNativeStore } from '../__tests__/auth/host/harness';
import { createAppStateSource } from '../__tests__/auth/host/host2Harness';
import { anonKey, serviceKey, url } from './environment';
import { randomUUID } from 'node:crypto';
import { readLogoutFixture, verifyFixturePhone } from './ownerSql';

const network = globalThis.fetch;
// Fixture administration uses the saved transport even while app requests are recorded.
const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: network },
});
const ids: string[] = [];
const cleanups: (() => void)[] = [];
const budget = 15_000;
let email: string;
let password: string;
let exchangeToken: string;
function check(error: unknown) { if (error) { const e = error as {status?:number; name?:string; code?:string}; throw Error(`Local Supabase fixture operation failed: ${e.name}, status ${e.status}, code ${e.code} (response omitted)`); } }
function gate() { let release!: () => void; let entered!: () => void; return { wait: new Promise<void>(r => { release = r; }), entered: new Promise<void>(r => { entered = r; }), release: () => release(), enter: () => entered() }; }
function makeClient() {
  const values = new Map<string, string>();
  const raw = createSecureStorage({
    getItemAsync: async k => values.get(k) ?? null,
    setItemAsync: async (k, v) => { values.set(k, v); },
    deleteItemAsync: async k => { values.delete(k); },
  });
  const probe = createAdapterProbe(raw);
  const storage = probe.adapter;
  const key = 'sb-integration-auth-token';
  const clock = createClock();
  const file = createFileDouble('verified-v1');
  const control: { intercept?: typeof fetch } = {};
  const logouts: string[] = [];
  const transport: typeof fetch = (input, init) => {
    if (String(input).includes('/logout')) logouts.push(String(input));
    return (control.intercept ?? network)(String(input), init);
  };
  const sdk = createClient(url, anonKey, {
    global: { fetch: transport },
    auth: { storage, storageKey: key, autoRefreshToken: false, persistSession: true, detectSessionInUrl: false },
  });
  let ownerSdk: InstanceType<typeof AuthClient> | undefined;
  const host = createAuthHost({
    appState: createAppStateSource('background'),
    dataUrl: url,
    publishableKey: anonKey,
    fetch: transport,
    rawStorage: storage,
    storageKey: key,
    marker: createMarker(file.getFile),
    clock: clock.clock,
    newAuthClient(options) {
      const authUrl = new URL('auth/v1', url.endsWith('/') ? url : url + '/').href;
      const client = new AuthClient({
        ...options, url: authUrl, fetch: transport,
        headers: { apikey: anonKey, Authorization: 'Bearer ' + anonKey },
      });
      const subscribe = client.onAuthStateChange.bind(client);
      client.onAuthStateChange = listener => {
        ownerSdk = client;
        return subscribe(listener);
      };
      return client;
    },
  });
  cleanups.push(() => { control.intercept = undefined; host.dispose(); sdk.auth.stopAutoRefresh(); });
  return {
    sdk, host, values, storage, key, control, clock, probe, logouts,
    ownerSdk: () => {
      if (!ownerSdk) throw Error('Local fixture has no live SDK');
      return ownerSdk;
    },
    file,
  };
}

type Fixture = ReturnType<typeof makeClient>;
// Use the installed SDK to deliver notifications and race the shared storage slot.
type Driver = { _notifyAllSubscribers(event: AuthChangeEvent, session: Session | null): Promise<void>; _callRefreshToken(token: string): Promise<{error: {name: string} | null}> };
const driver = (f: Fixture) => f.ownerSdk() as unknown as Driver;
async function session(f: Fixture) { const r = await f.sdk.auth.getSession(); check(r.error); return r.data.session; }
async function login(f: Pick<Fixture, 'sdk'>) {
  const r = await f.sdk.auth.signInWithPassword({email, password});
  if (!r.error && r.data.session) return r.data.session;
  // Disabled email registration can also reject password grants on some local versions.
  const link = await admin.auth.admin.generateLink({type:'magiclink', email}); check(link.error);
  const verified = await f.sdk.auth.verifyOtp({type:'magiclink', token_hash:link.data.properties!.hashed_token}); check(verified.error);
  if (!verified.data.session) throw Error('Local fixture did not establish a session');
  return verified.data.session;
}
let auth: ReturnType<typeof useAuth>;
const states: string[] = [];
function Probe() {
  const value = useAuth();
  useEffect(() => { auth = value; states.push(value.state); }, [value]);
  return null;
}
const providers = {google: async () => ({idToken: exchangeToken})};
async function mount(f: Fixture, waitForInitialDerive = true) {
  const view = await render(<AuthProvider host={f.host} providers={providers}><Probe /></AuthProvider>);
  if (waitForInitialDerive) await waitFor(() => expect(auth.state).not.toBe('checking'));
  return view;
}
async function expire(f: Fixture) {
  await act(async () => { f.clock.advance(budget); });
}
async function deliver(f: Fixture, event: AuthChangeEvent, value: Session | null) {
  await act(async () => {
    await driver(f)._notifyAllSubscribers(event, value);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

async function same(f: Fixture, expected: Session | null) {
  // Never use token values as matcher inputs: failed assertions must not print them.
  expect((await session(f))?.access_token === expected?.access_token).toBe(true);
  const persisted = await f.storage.getItem(f.key);
  expect((persisted ? JSON.parse(persisted).access_token : undefined) === expected?.access_token).toBe(true);
  if (!expected) expect(f.values.size).toBe(0);
}
function delay(f: Fixture, matches: (s: string) => boolean) {
  const g = gate();
  f.control.intercept = async (input, init) => { const response = await network(input,init); if (matches(String(input))) {g.enter(); await g.wait;} return response; };
  return g;
}
// Translate ONLY the outgoing exchange HTTP request into a real local verification
// grant (email registration stays disabled). signInWithIdToken itself, response processing, storage and events stay real.
function exchangeDriver(f: Fixture, g = gate()) {
  const tokens: string[] = [];
  let grants = 0;
  f.control.intercept = async (input, init) => {
    if (!String(input).includes('grant_type=id_token')) return network(input,init);
    const first = ++grants === 1;
    const link = await admin.auth.admin.generateLink({type:'magiclink',email}); check(link.error);
    const response = await network(`${url}/auth/v1/verify`, {...init, body:JSON.stringify({type:'magiclink',token_hash:link.data.properties!.hashed_token})});
    const body = await response.clone().json();
    if (response.ok) tokens.push(body.access_token);
    if (first) { g.enter(); await g.wait; }
    return response;
  };
  return {...g,tokens};
}
beforeAll(async () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  email = `integration-${suffix}@example.invalid`; password = `Integration-${suffix}-Aa9!`;
  const r = await admin.auth.admin.createUser({email,password,email_confirm:true}); check(r.error);
  if (!r.data.user) throw Error('Local user creation failed'); ids.push(r.data.user.id);
  exchangeToken = (await login(makeClient())).access_token;
});
afterEach(() => { while (cleanups.length) cleanups.pop()!(); states.length = 0; });
afterAll(async () => { for (const id of ids) { const r = await admin.auth.admin.deleteUser(id); check(r.error); } });

it('stale sign-out notification after newer authentication preserves the session', async () => {
  const f = makeClient(); await login(f); await mount(f);
  await act(async () => { await f.sdk.auth.signOut({scope:'local'}); await login(f); });
  await waitFor(() => expect(auth.state).toBe('needs_profile')); const newer = await session(f);
  await deliver(f, 'SIGNED_OUT', null);
  expect(auth.state).toBe('needs_profile'); await same(f,newer);
});
it('delayed refresh discards its response after another client signs out and signs in', async () => {
  const f = makeClient(); const old = await login(f); await mount(f);
  const g = delay(f, s => s.includes('grant_type=refresh_token'));
  const pending = driver(f)._callRefreshToken(old.refresh_token); await g.entered;
  // A second real SDK client shares the persistence slot, as another process would.
  const other = Object.assign(createClient(url,anonKey,{auth:{storage:f.storage,storageKey:f.key,persistSession:true,autoRefreshToken:false,detectSessionInUrl:false}}),{sessionStorage:f.storage,sessionStorageKey:f.key});
  await other.auth.signOut({scope:'local'});
  const newer = await login({...f,sdk:other});
  g.release(); const result = await pending;
  expect(result.error?.name).toBe('AuthRefreshDiscardedError');
  await deliver(f, 'SIGNED_IN', newer);
  await waitFor(() => expect(auth.state).toBe('needs_profile')); await same(f,newer); other.auth.stopAutoRefresh();
});
it('admin revocation signs out exactly once when refresh detects it', async () => {
  const f = makeClient(); const current = await login(f); await mount(f); states.length = 0;
  check((await admin.auth.admin.signOut(current.access_token,'global')).error);
  // Advance local expiry metadata so refresh must observe server revocation now.
  await f.storage.setItem(f.key,JSON.stringify({...current,expires_at:Math.floor(Date.now()/1000)-60}));
  const mark = f.probe.mark();
  await act(async () => { await f.ownerSdk().refreshSession(); });
  await waitFor(() => expect(auth.state).toBe('signed_out'));
  await deliver(f, 'SIGNED_OUT', null);
  expect(states.filter(s => s === 'signed_out')).toHaveLength(1);
  const operations = f.probe.since(mark);
  expect(operations.filter(({ op, key }) => op === 'removeItem' && key === f.key)).toHaveLength(2);
  const verification = operations.slice(operations.findLastIndex(({ op, key }) => op === 'removeItem' && key === f.key) + 1);
  expect(verification.filter(({ op, key }) => op === 'getItem' && key === f.key)).toHaveLength(1);
  expect(f.logouts).toHaveLength(0);
  expect(f.host.snapshot().state).toBe('signedOut');
  await same(f,null);
});
it('temporary failed fetch preserves credentials and shows an offline notice', async () => {
  const f = makeClient(); const current = await login(f); await mount(f);
  f.control.intercept = async () => { throw new TypeError('Synthetic transport failure'); };
  await act(async () => auth.retry()); expect(auth.notice).toBe('offline'); expect(auth.state).toBe('account_provision_error'); await same(f,current);
});
it.each(['timeout','unmount','queued','timeout-queued'] as const)('abandoned exchange: %s leaves no abandoned credentials', async mode => {
  const f = makeClient(); const g = exchangeDriver(f); const view = await mount(f);
  let first!: Promise<void>;
  await act(async () => { first = auth.signIn('google'); }); await g.entered;
  if (mode.startsWith('timeout')) {
    await expire(f);
    await waitFor(() => expect(auth.state).toBe('signed_out'));
  } else {
    await view.unmount();
  }
  await first;
  expect(f.host.snapshot().attempt).toBeNull();
  if (mode.includes('queued')) {
    if (mode === 'queued') await mount(f);
    await act(async () => { await auth.signIn('google'); });
    expect(auth.state).toBe('needs_profile');
    expect(f.host.snapshot().state).toBe('signedIn');
    expect(g.tokens.length).toBe(2);
    g.release();
    await waitFor(() => expect(f.logouts).toHaveLength(1));
    const current = await session(f);
    expect(current?.access_token === g.tokens[1]).toBe(true);
    await same(f,current);
  } else {
    g.release();
    await waitFor(() => expect(f.logouts).toHaveLength(1));
    expect(auth.state).toBe(mode === 'unmount' ? 'authenticating' : 'signed_out');
    await same(f,null);
  }
});
it('abandoned account read arriving after timeout changes no state or credentials', async () => {
  const f = makeClient(); const current = await login(f); const g = delay(f,s => s.includes('/rest/v1/accounts'));
  await mount(f, false); await g.entered; await expire(f); expect(auth.state).toBe('account_provision_error');
  await act(async () => {g.release();}); await new Promise(r => setTimeout(r,50));
  expect(auth.state).toBe('account_provision_error'); await same(f,current);
});
it('two real sessions: local sign-out leaves the other session valid', async () => {
  const a = makeClient(), b = makeClient(); await login(a); const other = await login(b); await mount(a);
  await act(async () => {check((await a.ownerSdk().signOut({scope:'local'})).error);});
  await waitFor(() => expect(auth.state).toBe('signed_out')); await same(a,null);
  check((await b.sdk.auth.getUser()).error); check((await b.sdk.auth.refreshSession()).error);
  const v = await mount(b); expect(auth.state).toBe('needs_profile'); expect((await session(b))?.user.id === other.user.id).toBe(true); await v.unmount();
});
it.each(['invalid','offline','expired-offline'] as const)('fresh install clears real SDK storage despite %s local sign-out', async mode => {
  const f = makeClient(); const current = await login(f);
  if (mode === 'invalid') await f.storage.setItem(f.key,JSON.stringify({...current,access_token:'invalid-test-credential'}));
  if (mode === 'expired-offline') await f.storage.setItem(f.key,JSON.stringify({...current,expires_at:Math.floor(Date.now()/1000)-60}));
  if (mode !== 'invalid') f.control.intercept = async () => {throw new TypeError('Synthetic offline');};
  const observed = await f.sdk.auth.signOut({scope:'local'});
  if (mode !== 'invalid') {expect(observed.error !== null).toBe(true); expect(await f.storage.getItem(f.key) !== null).toBe(mode === 'expired-offline');}
  else {check(observed.error); await same(f,null); await f.storage.setItem(f.key,JSON.stringify({...current,access_token:'invalid-test-credential'}));}
  await (await f.file.getFile()).write('signed-out-v1');
  const mark = f.probe.mark();
  await mount(f); expect(auth.state).toBe('signed_out');
  expect(f.host.ownerHandle()).toBeNull();
  const startup = f.probe.since(mark);
  const removed = startup.findIndex(({ op, key }) => op === 'removeItem' && key === f.key);
  expect(startup.filter(({ op, key }) => op === 'removeItem' && key === f.key)).toHaveLength(1);
  expect(startup.slice(removed + 1).filter(({ op, key }) => op === 'getItem' && key === f.key)).toHaveLength(1);
  await same(f,null);
});

it('failed exchange fetch leaves the SDK and storage signed out', async () => {
  const f = makeClient(); await mount(f);
  f.control.intercept = async (input,init) => {
    if (String(input).includes('grant_type=id_token')) throw new TypeError('Synthetic exchange outage');
    return network(input,init);
  };
  await act(async () => auth.signIn('google'));
  expect(auth.state).toBe('signed_out'); expect(auth.notice).toBe('offline'); await same(f,null);
});

it('rejected exchange token leaves the SDK and storage signed out', async () => {
  const f = makeClient(); await mount(f);
  f.control.intercept = async (input,init) => {
    if (String(input).includes('grant_type=id_token')) return new Response(JSON.stringify({error:'invalid_grant',error_description:'Synthetic rejected token'}), {status:400,headers:{'Content-Type':'application/json'}});
    return network(input,init);
  };
  await act(async () => auth.signIn('google'));
  expect(auth.state).toBe('signed_out'); expect(auth.notice).toBe('provider_failed'); await same(f,null);
});

it('sign-in abandoned account read arriving after timeout changes no state or credentials', async () => {
  const f = makeClient(); const exchange = exchangeDriver(f); const intercept = f.control.intercept!; const row = gate(); let reads = 0;
  f.control.intercept = async (input, init) => {
    const response = await intercept(input, init);
    if (String(input).includes('/rest/v1/accounts')) { reads++; if (reads === 1) { row.enter(); await row.wait; } }
    return response;
  };
  await mount(f); let pending!: Promise<void>;
  await act(async () => { pending = auth.signIn('google'); }); await exchange.entered;
  await act(async () => exchange.release()); await row.entered;
  await expire(f);
  await waitFor(() => expect(auth.state).toBe('account_provision_error'));
  const current = await session(f); states.length = 0;
  await act(async () => { row.release(); await pending; });
  expect(auth.state).toBe('account_provision_error'); expect(states).toEqual([]); expect(reads).toBe(1); await same(f,current);
});

const localSdk = () => createClient(url, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
const l4 = "You’re signed out on this phone. We couldn’t confirm this with Tawsila, but your session was removed here.";

async function verifyLogin(client: ReturnType<typeof localSdk>, fixtureEmail: string) {
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email: fixtureEmail });
  check(link.error);
  const verified = await client.auth.verifyOtp({ type: 'magiclink', token_hash: link.data.properties!.hashed_token });
  check(verified.error);
  if (!verified.data.session) throw Error('Completed-account fixture has no session');
  return verified.data.session;
}

async function makeCompletedAccount() {
  const suffix = randomUUID();
  const fixtureEmail = `ticket-${suffix}@example.invalid`;
  const created = await admin.auth.admin.createUser({ email: fixtureEmail, email_confirm: true });
  check(created.error);
  if (!created.data.user) throw Error('Completed-account fixture has no user');
  const userId = created.data.user.id;
  ids.push(userId);
  const first = localSdk();
  const a = await verifyLogin(first, fixtureEmail);
  const [community, legal] = await Promise.all([
    admin.from('communities').select('id').eq('active', true).limit(1).single(),
    admin.from('legal_documents').select('kind,version').eq('is_current', true),
  ]);
  check(community.error);
  check(legal.error);
  if (!community.data) throw Error('Completed-account fixture has no community');
  const terms = legal.data?.find(row => row.kind === 'terms');
  const privacy = legal.data?.find(row => row.kind === 'privacy');
  if (!terms || !privacy) throw Error('Completed-account fixture has no current legal documents');
  const onboarding = createOnboardingApi(adaptOnboardingClient(first));
  await onboarding.completeProfile({
    firstName: 'Ticket',
    lastName: 'Fixture',
    communityId: community.data.id,
    role: 'rider',
    ageConfirmed: true,
    termsVersion: terms.version,
    privacyVersion: privacy.version,
  });
  verifyFixturePhone(userId);
  const other = localSdk();
  const b = await verifyLogin(other, fixtureEmail);
  return { userId, fixtureEmail, a, b, other };
}

function fixtureSessionId(session: Session): string {
  try {
    const { session_id } = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString());
    if (typeof session_id === 'string') return session_id;
  } catch { /* Do not print the JWT or its decoded claims. */ }
  throw Error('Completed-account fixture JWT has no session ID');
}

const ticketLogoutCases = [
  ['IT-1', 'revokes only A and preserves the completed account'],
  ['IT-2', 'refreshes within the margin before revoking only A'],
  ['IT-3 offline', 'shows L4 and keeps the server session while cleaning the device'],
  ['IT-3 out-of-band', 'uses the real non-204 logout response and shows L4'],
  ['IT-4', 'signs in from a clean device after the reload'],
] as const;

it.each([
  ...ticketLogoutCases.map(([mode, description]) => ({ mode, name: `${mode} ticket logout ${description}` })),
  { mode: 'IT-6' as const, name: 'IT-6 local logout cleans an unpersisted session and preserves the server session' },
])('$name', async ({ mode }) => {
  const fixture = await makeCompletedAccount();
  const sessionIds = [fixtureSessionId(fixture.a), fixtureSessionId(fixture.b)];
  const f = createNativeStore();
  const file = await createFileDouble('verified-v1').getFile();
  const requests: { kind: 'refresh' | 'logout'; status?: number }[] = [];
  let record: ReturnType<typeof readLogoutFixture> | undefined;
  let reloads = 0;

  async function inRuntime(fresh: boolean) {
    await jest.isolateModulesAsync(async () => {
      const saved = {
        url: process.env.EXPO_PUBLIC_SUPABASE_URL,
        key: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
        fetch: globalThis.fetch,
      };
      process.env.EXPO_PUBLIC_SUPABASE_URL = url;
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = anonKey;
      jest.doMock('expo-secure-store', () => f.store);
      jest.doMock('expo-file-system', () => ({ File: function () { return file; }, Paths: { document: 'local-fixture' } }));
      let ownerStorage: Parameters<AuthHostDeps['newAuthClient']>[0]['storage'] | undefined;
      if (mode === 'IT-6') {
        jest.doMock('../features/auth/host', () => {
          const actual = jest.requireActual<typeof import('../features/auth/host')>('../features/auth/host');
          return {
            ...actual,
            createAuthHost(deps: AuthHostDeps) {
              return actual.createAuthHost({
                ...deps,
                newAuthClient(options) {
                  ownerStorage = options.storage;
                  return deps.newAuthClient(options);
                },
              });
            },
          };
        });
      }
      let exchange: { storageLogLength: number; storageSize: number } | undefined;
      const intercept: typeof fetch = async (input, init) => {
        const request = typeof input === 'object' && 'method' in input ? input : undefined;
        const address = new URL(request?.url ?? String(input));
        if (address.origin !== new URL(url).origin) throw Error('Logout fixture transport must stay on loopback');
        if (address.pathname === '/auth/v1/logout') {
          const entry: typeof requests[number] = { kind: 'logout' };
          requests.push(entry);
          if (mode === 'IT-3 offline') throw Error('Local fixture logout offline');
          const response = await network(input, init);
          entry.status = response.status;
          return response;
        }
        if (address.searchParams.get('grant_type') === 'refresh_token') requests.push({ kind: 'refresh' });
        if (mode === 'IT-4' && fresh && address.searchParams.get('grant_type') === 'id_token') {
          exchange ??= { storageLogLength: f.log.length, storageSize: f.map.size };
          const link = await admin.auth.admin.generateLink({ type: 'magiclink', email: fixture.fixtureEmail });
          check(link.error);
          return network(`${url}/auth/v1/verify`, {
            ...init, body: JSON.stringify({ type: 'magiclink', token_hash: link.data.properties!.hashed_token }),
          });
        }
        return network(input, init);
      };
      jest.doMock('expo', () => ({
        ...jest.requireActual<typeof import('expo')>('expo'),
        reloadAppAsync: async () => { reloads += 1; },
      }));

      // eslint-disable-next-line @typescript-eslint/no-require-imports -- Reload uses a fresh registry.
      const React = require('react') as typeof import('react');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ui = require('@testing-library/react-native/pure') as typeof import('@testing-library/react-native/pure');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const provider = require('../features/auth/AuthProvider') as typeof import('../features/auth/AuthProvider');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const lib = require('../lib/supabase') as typeof import('../lib/supabase');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { secureStorage } = require('../features/auth/secureStorage') as typeof import('../features/auth/secureStorage');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { AuthScreen } = require('../components/AuthScreen') as typeof import('../components/AuthScreen');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { SafeAreaInsetsContext } = require('react-native-safe-area-context') as typeof import('react-native-safe-area-context');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { disposeRun } = require('../features/auth/signOutRun') as typeof import('../features/auth/signOutRun');
      const key = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
      globalThis.fetch = intercept;
      const host = lib.getHost();
      const native = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo.modules;
      const expoLinking = native.ExpoLinking;
      native.ExpoLinking = { clearInitialURL() {} };
      type Entry = (owner: NonNullable<ReturnType<typeof host.ownerHandle>>) => 'started' | 'ignored';
      let exposed!: ReturnType<typeof provider.useAuth> & { signOut?: Entry };
      function TicketProbe() {
        const value = provider.useAuth();
        React.useEffect(() => { exposed = value; }, [value]);
        return React.createElement(AuthScreen);
      }
      let view: Awaited<ReturnType<typeof ui.render>> | undefined;

      try {
        if (!fresh) await secureStorage.setItem(key, JSON.stringify(fixture.a));
        view = await ui.render(React.createElement(SafeAreaInsetsContext.Provider, {
          value: { top: 0, right: 0, bottom: 0, left: 0 },
        }, React.createElement(provider.AuthProvider, {
          host, providers: { google: async () => ({ idToken: 'local-exchange-fixture' }) },
        } as React.ComponentProps<typeof provider.AuthProvider>, React.createElement(TicketProbe))));
        globalThis.fetch = intercept;
        if (!fresh) {
          await ui.waitFor(() => expect(exposed.state).toBe('ready_to_browse'), { timeout: 6_000 });
          const owner = host.ownerHandle()!;
          expect(host.sessionStatus(owner)).toBe('ok');
          if (mode === 'IT-6') {
            if (!ownerStorage) throw Error('Local logout fixture has no owner storage view');
            f.rejectNext(op => op.op === 'set' && op.key === key);
            await ownerStorage.setItem(key, JSON.stringify(fixture.a));
            expect(exposed.state).toBe('ready_to_browse');
            expect(host.sessionStatus(owner)).toBe('unpersisted');
          }
          if (mode === 'IT-2') {
            await secureStorage.setItem(key, JSON.stringify({ ...fixture.a, expires_at: Math.floor(Date.now() / 1000) + 60 }));
          }
          if (mode === 'IT-3 out-of-band') {
            expect(fixture.a.expires_at! - Math.floor(Date.now() / 1000)).toBeGreaterThan(90);
            check((await admin.auth.admin.signOut(fixture.a.access_token, 'local')).error);
            expect(readLogoutFixture(fixture.userId, sessionIds).sessions).toEqual([false, true]);
          }
          record = readLogoutFixture(fixture.userId, sessionIds);
          expect([record.user_hash, record.account_hash, record.profile_hash].every(Boolean)).toBe(true);
          let admitted: ReturnType<Entry> | undefined;
          await ui.act(async () => { admitted = exposed.signOut?.(owner); });
          expect(admitted).toBe('started');
          await ui.waitFor(() => expect(reloads).toBe(1), { timeout: 10_000 });
        } else {
          await ui.waitFor(() => expect(exposed.state).toBe('signed_out'), { timeout: 6_000 });
          expect(f.map.size).toBe(0);
          const unconfirmed = mode.startsWith('IT-3') || mode === 'IT-6';
          expect(host.snapshot().startupMarker).toBe(unconfirmed ? 'signed-out-unconfirmed-reload-v1' : 'signed-out-reload-v1');
          expect(ui.screen.queryByText(l4) !== null).toBe(unconfirmed);
          expect(host.canAdmit()).toBe(true);
          expect(await file.text()).toBe('signed-out-v1');
          if (mode === 'IT-4') {
            const attemptStorageStart = f.log.length;
            await ui.act(async () => { await exposed.signIn('google'); });
            await ui.waitFor(() => expect(exposed.state).toBe('ready_to_browse'), { timeout: 6_000 });
            expect(exchange?.storageSize).toBe(0);
            // Exclude startup cleanup and any writes or reads after the exchange began.
            const beforeExchange = f.log.slice(attemptStorageStart, exchange?.storageLogLength);
            const deletedAt = beforeExchange.findIndex(op => op.op === 'delete' && op.key === key);
            expect(deletedAt).toBeGreaterThanOrEqual(0);
            const flowKey = `${key}-flows-code-verifier`;
            const lastDelete = beforeExchange.findLastIndex(op => op.op === 'delete' && op.key === flowKey);
            expect(lastDelete).toBeGreaterThan(deletedAt);
            expect(beforeExchange.slice(lastDelete + 1)).toEqual(expect.arrayContaining([
              expect.objectContaining({ op: 'get', key }),
              expect.objectContaining({ op: 'get', key: flowKey }),
            ]));
          }
        }
      } finally {
        disposeRun();
        await view?.unmount();
        await ui.cleanup();
        host.dispose();
        if (expoLinking === undefined) delete native.ExpoLinking;
        else native.ExpoLinking = expoLinking;
        globalThis.fetch = saved.fetch;
        if (saved.url === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
        else process.env.EXPO_PUBLIC_SUPABASE_URL = saved.url;
        if (saved.key === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
        else process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = saved.key;
        jest.dontMock('expo-secure-store');
        jest.dontMock('expo-file-system');
        jest.dontMock('expo');
        if (mode === 'IT-6') jest.dontMock('../features/auth/host');
      }
    });
  }

  await inRuntime(false);
  await inRuntime(true);
  const logouts = requests.filter(entry => entry.kind === 'logout');
  expect(logouts).toHaveLength(mode === 'IT-6' ? 0 : 1);
  const after = readLogoutFixture(fixture.userId, sessionIds);
  expect(after.sessions).toEqual([mode === 'IT-3 offline' || mode === 'IT-6', true]);
  if (mode === 'IT-1') {
    expect(after.user_hash === record!.user_hash && after.account_hash === record!.account_hash && after.profile_hash === record!.profile_hash).toBe(true);
    const rejected = await localSdk().auth.refreshSession({ refresh_token: fixture.a.refresh_token });
    expect(rejected.error !== null && rejected.data.session === null).toBe(true);
  }
  if (mode === 'IT-1' || mode === 'IT-2') {
    check((await fixture.other.auth.refreshSession({ refresh_token: fixture.b.refresh_token })).error);
  }
  if (mode === 'IT-2') expect(requests.map(entry => entry.kind)).toEqual(['refresh', 'logout']);
  if (mode === 'IT-3 offline') expect(logouts[0].status).toBeUndefined();
  if (mode === 'IT-3 out-of-band') {
    expect(typeof logouts[0].status).toBe('number');
    expect(logouts[0].status).not.toBe(204);
  }
});
