import { useEffect } from 'react';
import { afterAll, afterEach, beforeAll, expect, it } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import { AuthClient, createClient, type Session, type AuthChangeEvent } from '@supabase/supabase-js';
import { AuthProvider, useAuth } from '../features/auth/AuthProvider';
import { createAuthHost } from '../features/auth/host';
import { createMarker } from '../features/auth/installGuard';
import { createSecureStorage } from '../features/auth/secureStorage';
import { createAdapterProbe, createClock, createFileDouble } from '../__tests__/auth/host/harness';
import { createAppStateSource } from '../__tests__/auth/host/host2Harness';
import { anonKey, serviceKey, url } from './environment';

const network = globalThis.fetch;
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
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
