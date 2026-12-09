import { AuthApiError, AuthRefreshDiscardedError, AuthRetryableFetchError } from '@supabase/auth-js';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, waitFor } from '@testing-library/react-native';
import type { ProviderHandlers } from '../../features/auth/AuthProvider';
import { createHostProviderFixture, isGrant } from '../helpers/hostProviderFixture';
import { assertNoOpenHolds, expiredAt, invalidGrant, sessionJson, settle, tokenResponse } from './host/harness';

type Fixture = ReturnType<typeof createHostProviderFixture>;
type FixtureOptions = Parameters<typeof createHostProviderFixture>[0];
const fixtures: Fixture[] = [];
const budget = 15_000;

function fixture(options?: FixtureOptions) {
  const f = createHostProviderFixture(options);
  fixtures.push(f);
  return f;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function mount(f: Fixture, providers?: ProviderHandlers) {
  const view = await f.mount({ providers });
  await waitFor(() => expect(f.auth.state).not.toBe('checking'));
  return view;
}

async function signedIn(options?: FixtureOptions) {
  const f = fixture(options);
  await f.toSignedIn();
  return f;
}

async function events(f: Fixture, ...names: Parameters<Fixture['emit']>[0][]) {
  await act(async () => {
    for (const name of names) await f.emit(name);
    await new Promise(resolve => setTimeout(resolve, 0));
    await settle();
  });
}

async function tick(f: Fixture, ms = budget) {
  await act(async () => { f.clock.advance(ms); await settle(); });
}

function grants(f: Fixture) { return f.factory.requests.filter(({ url }) => isGrant(url)); }
function logouts(f: Fixture) { return f.factory.requests.filter(({ url }) => url.includes('/logout')); }
function storedSessions(f: Fixture) { return [...f.native.map.keys()].filter(key => !key.includes('.chunk.')); }
function clears(f: Fixture, mark: number) {
  return f.probe.since(mark).filter(({ op, key }) => op === 'removeItem' && key === f.storageKey);
}
function verificationReads(f: Fixture, mark: number) {
  const operations = f.probe.since(mark);
  const removed = operations.findIndex(({ op, key }) => op === 'removeItem' && key === f.storageKey);
  return operations.slice(removed + 1).filter(({ op, key }) => op === 'getItem' && key === f.storageKey);
}

afterEach(async () => {
  while (fixtures.length) await fixtures.pop()!.teardown();
  assertNoOpenHolds();
});

describe('session authority', () => {
  it('cold start without a session requires sign-in', async () => {
    const f = fixture(); await mount(f); expect(f.auth.state).toBe('signed_out');
  });

  it.each([null, 'completed'])('derives profile state from own row %s', async completed => {
    const f = await signedIn({ fetch: async () => Response.json({ profile_completed_at: completed }) });
    await mount(f); expect(f.auth.state).toBe(completed ? 'ready_to_browse' : 'needs_profile');
  });

  it('missing and failed account reads fail closed with retry', async () => {
    const f = await signedIn({ fetch: async () => Response.json({ message: 'offline' }, { status: 503 }) });
    await mount(f);
    expect(f.auth.state).toBe('account_provision_error'); expect(f.auth.canRetry).toBe(true);
    expect(f.auth.notice).toBe('offline'); expect(logouts(f)).toHaveLength(0);
  });

  it('two taps exchange once and forward the raw nonce', async () => {
    const f = fixture(); await mount(f);
    await act(async () => { await Promise.all([f.auth.signIn('google'), f.auth.signIn('google')]); });
    expect(grants(f)).toHaveLength(1);
    expect(storedSessions(f)).toHaveLength(1);
    expect(grants(f)[0].body).toMatchObject({ provider: 'google', id_token: 'fixture-token', nonce: 'raw' });
    expect(f.auth.state).toBe('needs_profile');
  });

  it.each(['cancelled', 'denied', 'unavailable', 'unexpected'])('provider rejection %s leaves no session', async code => {
    const f = fixture(); await mount(f, { google: async () => { throw { code }; } });
    await act(async () => { await f.auth.signIn('google'); });
    expect(f.auth.state).toBe('signed_out');
    expect(f.auth.notice).toBe(code === 'cancelled' ? 'cancelled' : code === 'unavailable' ? 'unavailable' : 'provider_failed');
    expect(f.native.map.size).toBe(0);
  });

  it('empty and malformed tokens cannot open protected state', async () => {
    const f = fixture(); await mount(f, { google: async () => ({ idToken: '', nonce: 'raw' }) });
    await act(async () => { await f.auth.signIn('google'); }); expect(f.auth.notice).toBe('provider_failed');
    await f.unmount();
    f.factory.respond(isGrant, invalidGrant);
    await mount(f); await act(async () => { await f.auth.signIn('google'); });
    expect(f.auth.state).toBe('signed_out'); expect(f.auth.notice).toBe('provider_failed');
  });

  it('stale termination is ignored; genuine termination uses local scope once', async () => {
    const f = await signedIn(); await mount(f);
    await events(f, 'SIGNED_OUT'); expect(f.auth.state).toBe('needs_profile');
    await f.raw.removeItem(f.storageKey);
    const mark = f.probe.mark();
    await events(f, 'SIGNED_OUT', 'SIGNED_OUT');
    await waitFor(() => expect(f.auth.state).toBe('signed_out'));
    expect(clears(f, mark)).toHaveLength(1);
    expect(verificationReads(f, mark)).toHaveLength(1);
    expect(logouts(f)).toHaveLength(0);
  });

  it('expired offline session on fresh install is forcibly removed', async () => {
    const f = fixture();
    f.factory.respond(url => url.includes('/logout'), () => { throw new TypeError('offline'); });
    await f.raw.setItem(f.storageKey, sessionJson({ expires_at: expiredAt() }));
    await mount(f);
    expect(f.auth.state).toBe('signed_out'); expect(f.native.map.size).toBe(0);
    expect(logouts(f).map(({ url }) => new URL(url).searchParams.get('scope'))).toEqual(['local']);
  });

  it('unmount before provider answer starts no exchange', async () => {
    const d = deferred<{ idToken: string; nonce: string }>();
    const f = fixture(); await mount(f, { google: () => d.promise });
    let pending!: Promise<void>; await act(async () => { pending = f.auth.signIn('google'); });
    await f.unmount(); d.resolve({ idToken: 'fixture', nonce: 'raw' }); await pending;
    expect(grants(f)).toHaveLength(0);
  });

  it('exchange finishing after unmount is compensated without an account read', async () => {
    const f = fixture(); const grant = f.factory.hold(isGrant);
    await mount(f); let pending!: Promise<void>;
    await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
    await f.unmount();
    grant.release(tokenResponse()); await pending;
    await waitFor(() => expect(logouts(f)).toHaveLength(1));
    expect(f.native.map.size).toBe(0);
    expect((await f.clients[0].getSession()).data.session).toBeNull();
    expect(f.requests).toHaveLength(0);
  });

  it.each(['AuthRefreshDiscardedError', 'NetworkError', 'ServerError'])('temporary session read %s clears nothing', async name => {
    const f = await signedIn(); await mount(f);
    const error = name === 'AuthRefreshDiscardedError'
      ? new AuthRefreshDiscardedError()
      : new AuthRetryableFetchError(name, name === 'ServerError' ? 503 : 0);
    jest.spyOn(f.clients[0], 'getSession').mockResolvedValueOnce({ data: { session: null }, error });
    const mark = f.probe.mark();
    await events(f, 'SIGNED_OUT');
    expect(f.auth.state).toBe('needs_profile'); expect(clears(f, mark)).toHaveLength(0);
    expect(logouts(f)).toHaveLength(0); expect(storedSessions(f)).toHaveLength(1);
    expect(f.auth.notice).toBe(name === 'AuthRefreshDiscardedError' ? null : 'offline');
  });

  it('guard failure requires sign-in while a normal update preserves the session', async () => {
    const normal = await signedIn(); await mount(normal); expect(logouts(normal)).toHaveLength(0); await normal.unmount();
    const f = fixture({ markerBytes: 'verified-v1' });
    await f.raw.setItem(f.storageKey, sessionJson());
    const bytes = await f.raw.getItem(f.storageKey);
    f.file.failText(1);
    await mount(f);
    expect(f.auth.state).toBe('signed_out');
    expect(f.auth.notice).toBe('failed');
    expect(f.auth.canRetry).toBe(true);
    expect(await f.raw.getItem(f.storageKey)).toBe(bytes);
    expect(f.host.ownerHandle()).toBeNull();
    expect(f.file.bytes()).toBe('verified-v1');
    await act(async () => { await f.auth.retry(); });
    expect(f.auth.state).toBe('needs_profile');
  });

  it('slow account read stays checking and a timed-out answer cannot open protected state', async () => {
    const row = deferred<Response>();
    const f = await signedIn({ fetch: () => row.promise });
    const view = await f.mount();
    expect(f.auth.state).toBe('checking'); await tick(f);
    await waitFor(() => expect(f.auth.state).toBe('account_provision_error'));
    await act(async () => { row.resolve(Response.json({ profile_completed_at: 'complete' })); await settle(); });
    expect(f.auth.state).toBe('account_provision_error'); expect(logouts(f)).toHaveLength(0); await view.unmount();
  });

  it('INITIAL_SESSION cannot replay a late row answer after the startup timeout', async () => {
    const row = deferred<Response>();
    const initial = deferred<void>();
    let reads = 0;
    const f = await signedIn({
      fetch: () => { reads++; return row.promise; },
      wrapAuthClient(client) {
        const subscribe = client.onAuthStateChange.bind(client);
        client.onAuthStateChange = listener => subscribe((event, session) => {
          if (event === 'INITIAL_SESSION') initial.resolve();
          return listener(event, session);
        });
        return client;
      },
    });
    const credentials = [...f.native.map.entries()];
    const stored = (await f.clients[0].getSession()).data.session;
    const view = await f.mount();
    await initial.promise;
    await waitFor(() => expect(reads).toBe(1));
    await tick(f);
    await waitFor(() => expect(f.auth.state).toBe('account_provision_error'));
    await act(async () => { row.resolve(Response.json({ profile_completed_at: null })); await settle(); });
    expect(f.auth.state).toBe('account_provision_error');
    expect(f.auth.canRetry).toBe(true);
    expect([...f.native.map.entries()]).toEqual(credentials);
    expect((await f.clients[0].getSession()).data.session).toEqual(stored);
    expect(reads).toBe(1);
    await view.unmount();
  });

  it('a later tree waits for abandoned exchange compensation before creating its session', async () => {
    const f = fixture(); const grant = f.factory.hold(isGrant);
    await mount(f); let first!: Promise<void>;
    await act(async () => { first = f.auth.signIn('google'); await grant.arrived; });
    const cleanup = f.native.hold(({ op, key }) => op === 'delete' && key === f.storageKey);
    await f.unmount(); await cleanup.arrived;
    await f.mount();
    let premature!: Promise<void>;
    await act(async () => { premature = f.auth.signIn('google'); });
    expect(f.host.snapshot().attempt).toBeNull();
    expect(grants(f)).toHaveLength(1);
    await act(async () => { cleanup.release(); await Promise.all([first, premature]); });
    await waitFor(() => expect(f.auth.state).toBe('signed_out'));
    await act(async () => { await f.auth.signIn('google'); });
    grant.release(tokenResponse({ access_token: 'abandoned' }));
    await waitFor(() => expect(logouts(f)).toHaveLength(1));
    expect(grants(f)).toHaveLength(2); expect(f.auth.state).toBe('needs_profile'); expect(storedSessions(f)).toHaveLength(1);
  });

  it('provider event alone cannot bypass an own-row read', async () => {
    const f = fixture(); await mount(f);
    const grant = f.factory.hold(isGrant); let pending!: Promise<void>;
    await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
    grant.release(invalidGrant()); await act(async () => { await pending; });
    await events(f, 'SIGNED_IN'); expect(f.auth.state).toBe('signed_out');
  });

  it('a revoked current session is terminated locally exactly once', async () => {
    const f = await signedIn(); await mount(f);
    jest.spyOn(f.clients[0], 'getSession').mockResolvedValueOnce({ data: { session: null }, error: new AuthApiError('revoked', 401, undefined) });
    await events(f, 'SIGNED_OUT');
    expect(f.auth.state).toBe('needs_profile');
    expect(f.auth.notice).toBe('offline');
    await f.raw.removeItem(f.storageKey);
    const mark = f.probe.mark();
    await events(f, 'SIGNED_OUT', 'SIGNED_OUT'); await waitFor(() => expect(f.auth.state).toBe('signed_out'));
    expect(clears(f, mark)).toHaveLength(1);
    expect(verificationReads(f, mark)).toHaveLength(1);
    expect(logouts(f)).toHaveLength(0);
    expect(f.native.map.size).toBe(0);
  });
});

describe('repair regressions', () => {
  it.each(['read-error', 'retry-clear', 'persistent-clear', 'newer-session', 'persistent-newer', 'newer-during-read'])('abandoned compensation: %s', async mode => {
    const f = fixture(); const grant = f.factory.hold(isGrant);
    await mount(f); let pending!: Promise<void>;
    await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
    const mainKey = ({ key }: { key: string }) => key === f.storageKey;
    const deleteGate = mode === 'read-error' ? f.native.hold(op => op.op === 'delete' && mainKey(op)) : undefined;
    if (mode.includes('clear') || mode === 'persistent-newer') f.native.rejectNext(op => op.op === 'delete' && mainKey(op));
    const mark = f.probe.mark();
    await f.unmount(); await pending;
    if (deleteGate) {
      await deleteGate.arrived;
      f.native.rejectNext(op => op.op === 'get' && mainKey(op));
      deleteGate.release();
    }
    if (mode.includes('clear') || mode === 'persistent-newer' || mode === 'read-error') {
      await f.subs.next(s => s.outcome?.kind === 'abandon' && (s.outcome.result === 'clean' || s.outcome.result === 'incomplete'));
      await mount(f);
      expect(f.auth.state).toBe('account_provision_error');
      expect(f.auth.canRetry).toBe(true);
      expect(clears(f, mark)).toHaveLength(1);
      if (mode.startsWith('persistent-')) {
        f.native.rejectNext(op => op.op === 'delete' && mainKey(op));
        await act(async () => { await f.auth.retry(); });
        expect(f.auth.state).toBe('account_provision_error');
      }
      await act(async () => { await f.auth.retry(); });
      expect(f.auth.state).toBe('signed_out');
      expect(f.requests).toHaveLength(0);
    } else {
      await f.subs.next(s => s.outcome?.result === 'clean');
    }
    if (mode.includes('newer')) {
      await mount(f);
      const newer = 'newer-access-token';
      f.factory.respond(isGrant, () => tokenResponse({ access_token: newer }));
      const row = deferred<Response>();
      if (mode === 'newer-during-read') f.respondWith(() => row.promise);
      let second!: Promise<void>;
      await act(async () => { second = f.auth.signIn('google'); });
      await f.subs.next(s => s.attempt?.phase === 'provisioning' || s.state === 'signedIn');
      const newerCredentials = await f.raw.getItem(f.storageKey);
      const newerClearMark = f.probe.mark();
      grant.release(tokenResponse({ access_token: 'abandoned' }));
      await waitFor(() => expect(logouts(f)).toHaveLength(1));
      await act(async () => { row.resolve(Response.json({ profile_completed_at: null })); await second; });
      expect(await f.raw.getItem(f.storageKey)).toBe(newerCredentials);
      expect(JSON.parse(newerCredentials!).access_token).toBe(newer);
      expect(clears(f, newerClearMark)).toHaveLength(0);
      expect(f.auth.state).toBe('needs_profile');
    } else {
      grant.release(tokenResponse({ access_token: 'abandoned' }));
      await waitFor(() => expect(logouts(f)).toHaveLength(1));
      expect(f.native.map.size).toBe(0);
    }
  });

  it('provider sheet can outlive timeout', async () => {
    const provider = deferred<{ idToken: string; nonce: string }>();
    const f = fixture(); await mount(f, { google: () => provider.promise });
    let pending!: Promise<void>; await act(async () => { pending = f.auth.signIn('google'); });
    await tick(f, 2 * budget); expect(f.auth.state).toBe('authenticating');
    await act(async () => { provider.resolve({ idToken: 'fixture', nonce: 'raw' }); await pending; });
    expect(f.auth.state).toBe('needs_profile');
  });

  it.each(['TOKEN_REFRESHED', 'SIGNED_IN'] as const)('%s keeps resolved state during re-derive', async event => {
    const f = await signedIn();
    f.respondWith(async () => Response.json({ profile_completed_at: 'complete' }));
    await mount(f);
    const gate = deferred<Response>(); f.respondWith(() => gate.promise);
    await events(f, event); expect(f.auth.state).toBe('ready_to_browse');
    await act(async () => { gate.resolve(Response.json(null)); await settle(); });
    expect(f.auth.state).toBe('account_provision_error');
  });

  it.each(['clear', 'marker'])('fresh install retries failed %s', async failure => {
    const f = fixture();
    if (failure === 'clear') {
      await f.raw.setItem(f.storageKey, sessionJson());
      f.native.rejectNext(({ op, key }) => op === 'delete' && key === f.storageKey);
      await mount(f);
      expect(f.auth.state).toBe('signed_out'); expect(f.auth.notice).toBe('failed'); expect(f.auth.canRetry).toBe(true);
      await act(async () => f.auth.signIn('google')); expect(grants(f)).toHaveLength(0);
      await act(async () => f.auth.retry()); expect(f.native.map.size).toBe(0);
      await act(async () => f.auth.signIn('google'));
      expect(f.file.bytes()).toBe('verified-v1'); expect(f.auth.state).toBe('needs_profile');
    } else {
      await mount(f);
      f.respondWith(async () => {
        f.file.rejectNextWrite();
        f.respondWith(async () => Response.json({ profile_completed_at: null }));
        return Response.json({ profile_completed_at: null });
      });
      await act(async () => f.auth.signIn('google'));
      expect(f.auth.state).toBe('account_provision_error'); expect(f.auth.notice).toBe('failed'); expect(f.auth.canRetry).toBe(true);
      expect(f.host.snapshot().attempt?.phase).toBe('held');
      await act(async () => f.auth.retry());
      expect(f.auth.state).toBe('needs_profile');
      expect(f.file.bytes()).toBe('verified-v1');

      const normalizing = fixture({ markerBytes: 'signed-out-reload-v1' });
      normalizing.file.rejectNextWrite();
      await mount(normalizing);
      expect(normalizing.auth.state).toBe('signed_out'); expect(normalizing.auth.notice).toBe('failed'); expect(normalizing.auth.canRetry).toBe(true);
      await act(async () => normalizing.auth.signIn('google')); expect(grants(normalizing)).toHaveLength(0);
      await act(async () => normalizing.auth.retry());
      expect(normalizing.file.bytes()).toBe('signed-out-v1');
      expect(normalizing.native.map.size).toBe(0);
      await act(async () => normalizing.auth.signIn('google')); expect(normalizing.auth.state).toBe('needs_profile');
    }
  });
});

describe('post-provider bounds and event snapshots', () => {
  it.each(['exchange', 'row'])('abandons a slow %s after provider completion', async phase => {
    const f = fixture();
    const grant = phase === 'exchange' ? f.factory.hold(isGrant) : undefined;
    const gate = deferred<void>();
    const entered = deferred<void>();
    if (phase === 'row') f.respondWith(async () => { entered.resolve(); await gate.promise; return Response.json({ profile_completed_at: null }); });
    await mount(f);
    let pending!: Promise<void>;
    await act(async () => { pending = f.auth.signIn('google'); await (grant?.arrived ?? entered.promise); });
    await tick(f);
    if (phase === 'row') expect(f.auth.state).toBe('account_provision_error');
    await act(async () => { grant?.release(tokenResponse()); gate.resolve(); await pending; });
    expect(f.auth.state).toBe(phase === 'row' ? 'account_provision_error' : 'signed_out');
    if (phase === 'row') {
      expect(f.auth.canRetry).toBe(true); expect(storedSessions(f)).toHaveLength(1);
      await act(async () => f.auth.retry()); expect(f.auth.state).toBe('needs_profile');
    } else {
      expect(f.auth.notice).toBe('provider_failed');
      expect(f.auth.canRetry).toBe(false);
      expect(f.native.map.size).toBe(0);
    }
  });

  it('exchange and row share one timeout budget', async () => {
    const f = fixture(); const grant = f.factory.hold(isGrant);
    const row = deferred<Response>(); const rowEntered = deferred<void>();
    f.respondWith(() => { rowEntered.resolve(); return row.promise; });
    await mount(f);
    let pending!: Promise<void>;
    await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
    await tick(f, 9_000);
    await act(async () => { grant.release(tokenResponse()); await rowEntered.promise; });
    await tick(f, 6_000); expect(f.auth.state).toBe('account_provision_error');
    await act(async () => { row.resolve(Response.json({ profile_completed_at: 'complete' })); await pending; });
    expect(f.auth.state).toBe('account_provision_error');
  });

  it.each(['TOKEN_REFRESHED', 'SIGNED_IN'] as const)('%s emits no checking or duplicate snapshot', async event => {
    const f = await signedIn({ fetch: async () => Response.json({ profile_completed_at: 'complete' }) });
    await mount(f);
    expect(f.auth.state).toBe('ready_to_browse');
    f.values.length = 0;
    await events(f, event); expect(f.values).toEqual([]);
  });

  it('own-row network failure shows offline without signing out', async () => {
    const f = await signedIn({ fetch: async () => { throw Error('network'); } });
    await mount(f); expect(f.auth.state).toBe('account_provision_error');
    expect(f.auth.notice).toBe('offline'); expect(logouts(f)).toHaveLength(0);
  });
});

it('next exchange recovers pending compensation before creating a session', async () => {
  const f = fixture(); const grant = f.factory.hold(isGrant);
  await mount(f);
  let first!: Promise<void>;
  await act(async () => { first = f.auth.signIn('google'); await grant.arrived; });
  f.native.rejectNext(({ op, key }) => op === 'delete' && key === f.storageKey);
  await tick(f); await first;
  expect(f.auth.state).toBe('account_provision_error'); expect(f.auth.notice).toBe('failed');
  await act(async () => f.auth.signIn('google'));
  expect(grants(f)).toHaveLength(1);
  const mark = f.probe.mark();
  await act(async () => f.auth.retry());
  expect(clears(f, mark)).toHaveLength(1); expect(f.native.map.size).toBe(0);
  await act(async () => f.auth.signIn('google'));
  grant.release(tokenResponse({ access_token: 'abandoned' }));
  await waitFor(() => expect(logouts(f)).toHaveLength(1));
  expect(grants(f)).toHaveLength(2); expect(f.auth.state).toBe('needs_profile'); expect(storedSessions(f)).toHaveLength(1);
});

it.each([undefined, 503, 400])('exchange failure status %s preserves network classification', async status => {
  const f = fixture();
  f.factory.respond(isGrant, () => {
    if (status === undefined) throw new TypeError('offline');
    return status === 400 ? invalidGrant() : Response.json({ message: 'offline' }, { status });
  });
  await mount(f);
  let pending!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); });
  await waitFor(() => expect(f.auth.state).toBe('signed_out'));
  await pending;
  expect(f.auth.state).toBe('signed_out'); expect(f.auth.notice).toBe(status === 400 ? 'provider_failed' : 'offline');
});

it('late abandoned SIGNED_IN never opens protected state', async () => {
  const f = fixture(); const grant = f.factory.hold(isGrant);
  await mount(f); let pending!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
  const clear = f.native.hold(({ op, key }) => op === 'delete' && key === f.storageKey);
  await tick(f); await clear.arrived;
  expect(f.auth.state).toBe('checking');
  await act(async () => { grant.release(tokenResponse()); await pending; await settle(); });
  await waitFor(() => expect(logouts(f)).toHaveLength(1));
  await act(async () => { clear.release(); await settle(); });
  await waitFor(() => expect(f.auth.state).toBe('signed_out'));
  expect(f.auth.notice).toBe('provider_failed'); expect(f.native.map.size).toBe(0);
  const states = f.values.map(({ state }) => state);
  expect(states).not.toContain('needs_profile'); expect(states).not.toContain('ready_to_browse');
});

it('retry refuses an abandoned session until compensation succeeds', async () => {
  const f = fixture(); const grant = f.factory.hold(isGrant);
  const failClear = () => f.native.rejectNext(({ op, key }) => op === 'delete' && key === f.storageKey);
  await mount(f); let pending!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
  failClear(); await tick(f); await pending;
  await act(async () => { grant.release(tokenResponse({ access_token: 'abandoned' })); await settle(); });
  failClear(); await events(f, 'SIGNED_OUT', 'TOKEN_REFRESHED'); await act(async () => f.auth.retry());
  expect(f.auth.state).toBe('account_provision_error'); expect(f.auth.canRetry).toBe(true);
  await act(async () => f.auth.retry());
  expect(f.auth.state).toBe('signed_out'); expect(f.native.map.size).toBe(0);
  await act(async () => f.auth.signIn('google')); expect(f.auth.state).toBe('needs_profile');
  await f.raw.removeItem(f.storageKey);
  const mark = f.probe.mark();
  await events(f, 'SIGNED_OUT', 'SIGNED_OUT');
  expect(f.auth.state).toBe('signed_out'); expect(clears(f, mark)).toHaveLength(1);
});

it('SIGNED_OUT during exchange is checked after settlement', async () => {
  const f = fixture(); const grant = f.factory.hold(isGrant);
  await mount(f); let pending!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
  await f.raw.setItem(f.storageKey, sessionJson());
  const mark = f.probe.mark();
  await events(f, 'SIGNED_OUT');
  expect(f.probe.since(mark)).toEqual([]);
  await act(async () => { grant.release(invalidGrant()); await pending; await settle(); });
  expect(f.auth.state).toBe('signed_out'); expect(f.native.map.size).toBe(0);
  expect(clears(f, mark)).toHaveLength(1);
});

it('uncommitted exchange timeout offers provider retry', async () => {
  const f = fixture(); const grant = f.factory.hold(isGrant);
  await mount(f); let pending!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
  await tick(f);
  await act(async () => { grant.release(tokenResponse()); await pending; await settle(); });
  await waitFor(() => expect(f.auth.state).toBe('signed_out'));
  expect(f.auth.notice).toBe('provider_failed'); expect(f.auth.canRetry).toBe(false);
  expect(f.native.map.size).toBe(0);
});

it('local clear sweeps first-use orphans and uses one verification read per key', async () => {
  const f = fixture(); const suffixes = ['', '-user', '-code-verifier', '-flows-code-verifier'];
  for (const suffix of suffixes) f.native.map.set(`${f.storageKey}${suffix}.chunk.1.127`, 'orphan');
  await mount(f);
  const startup = f.probe.since(0).slice(1); // Startup's separate revocation probe precedes the cleanup.
  expect(f.native.map.size).toBe(0);
  expect(startup.filter(({ op }) => op === 'getItem').map(({ key }) => key)).toEqual(suffixes.map(s => f.storageKey + s));
  expect(f.native.log).toHaveLength(4 * 258 + 2);
  await act(async () => f.auth.signIn('google'));
  await f.raw.removeItem(f.storageKey);
  const mark = f.probe.mark();
  const nativeMark = f.native.log.length;
  await events(f, 'SIGNED_OUT');
  await waitFor(() => expect(f.auth.state).toBe('signed_out'));
  expect(f.native.map.size).toBe(0);
  expect(f.native.log.slice(nativeMark)).toHaveLength(4 * 3 + 2);
  const termination = f.probe.since(mark);
  const cleanup = termination.slice(termination.findIndex(({ op }) => op === 'removeItem'));
  expect(cleanup.filter(({ op }) => op === 'getItem').map(({ key }) => key)).toEqual(suffixes.map(s => f.storageKey + s));
});

it.each([false, true])('own SIGNED_IN causes one derive, including abandoned read: %s', async slow => {
  const f = fixture(); const row = deferred<Response>(); const entered = deferred<void>();
  let reads = 0;
  f.respondWith(async () => { reads++; entered.resolve(); return row.promise; });
  await mount(f);
  let pending!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); await entered.promise; });
  await events(f, 'SIGNED_IN');
  if (slow) { await tick(f); expect(f.auth.state).toBe('account_provision_error'); }
  await act(async () => { row.resolve(Response.json({ profile_completed_at: null })); await pending; });
  expect(f.auth.state).toBe(slow ? 'account_provision_error' : 'needs_profile'); expect(reads).toBe(1);
});

it('compensation SIGNED_OUT preserves the provider failure banner', async () => {
  const f = fixture(); const grant = f.factory.hold(isGrant);
  await mount(f); let pending!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
  const mark = f.probe.mark();
  await tick(f);
  await act(async () => { grant.release(tokenResponse()); await pending; await settle(); });
  await events(f, 'SIGNED_OUT');
  expect(f.auth.state).toBe('signed_out'); expect(f.auth.notice).toBe('provider_failed');
  expect(clears(f, mark)).toHaveLength(1);
});

it('genuine SIGNED_OUT during stale termination is replayed and cleared once', async () => {
  const f = await signedIn(); await mount(f);
  const gate = deferred<void>(); const read = f.clients[0].getSession.bind(f.clients[0]);
  jest.spyOn(f.clients[0], 'getSession').mockImplementationOnce(async () => {
    const snapshot = await read(); await gate.promise; return snapshot;
  });
  await events(f, 'SIGNED_OUT');
  await f.raw.removeItem(f.storageKey);
  const mark = f.probe.mark();
  await events(f, 'SIGNED_OUT');
  await act(async () => { gate.resolve(); await settle(); });
  expect(f.auth.state).toBe('signed_out'); expect(clears(f, mark)).toHaveLength(1); expect(f.native.map.size).toBe(0);
});

it('abandoned retry cannot release the newer retry event guard', async () => {
  const f = await signedIn(); const first = deferred<void>(); const second = deferred<void>(); let reads = 0;
  f.respondWith(async () => {
    const n = ++reads; if (n === 2) await first.promise; if (n >= 3) await second.promise;
    return Response.json({ message: 'offline' }, { status: 503 });
  });
  await mount(f);
  const read = jest.spyOn(f.clients[0], 'getSession');
  let r1!: Promise<void>, r2!: Promise<void>;
  await act(async () => { r1 = f.auth.retry(); }); await tick(f);
  await act(async () => { r2 = f.auth.retry(); });
  await act(async () => { first.resolve(); await r1; });
  const before = read.mock.calls.length;
  await events(f, 'TOKEN_REFRESHED');
  expect(read).toHaveBeenCalledTimes(before);
  await act(async () => { second.resolve(); await r2; });
});

it('retry timeout includes waiting for a stalled exchange queue', async () => {
  const f = fixture(); const grant = f.factory.hold(isGrant);
  await mount(f); let pending!: Promise<void>, retry!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); await grant.arrived; });
  const clear = f.native.hold(({ op, key }) => op === 'delete' && key === f.storageKey);
  await tick(f); await clear.arrived; await tick(f);
  const settled = jest.fn();
  await act(async () => { retry = f.auth.retry(); void retry.then(settled); }); await tick(f);
  expect(f.auth.state).toBe('account_provision_error'); expect(f.auth.canRetry).toBe(true);
  expect(settled).toHaveBeenCalledTimes(1);
  await act(async () => { clear.release(); grant.release(tokenResponse()); await pending; await retry; await settle(); });
});
