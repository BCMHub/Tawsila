import { afterEach, expect, test, jest } from '@jest/globals';
import { act, waitFor } from '@testing-library/react-native';
import type { AuthHost } from '../../lib/supabase';
import { createHostProviderFixture, isGrant } from '../helpers/hostProviderFixture';
import { settle } from './host/harness';

type Fixture = ReturnType<typeof createHostProviderFixture>;
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
let fixture: Fixture | undefined;

afterEach(async () => {
 await fixture?.teardown();
 fixture = undefined;
});

async function setup(initial = true, google = async () => ({ idToken: 'synthetic' })) {
 const f = fixture = createHostProviderFixture({ providers: { google } });
 let completed: string | null = null;
 let error: { status?: number } | null = null;
 let gate: Promise<void> | undefined;
 let terminationGate: Promise<void> | undefined;
 const read = jest.fn(async () => {
  await gate;
  return error
   ? Response.json({ message: 'account read failed' }, { status: error.status ?? 500 })
   : Response.json({ profile_completed_at: completed });
 });
 f.respondWith(read);
 const readSession = jest.fn<AuthHost['readSession']>(async (...args) => {
  if (args[1] === 'termination') await terminationGate;
  return f.host.readSession(...args);
 });
 const dataClient: AuthHost['dataClient'] = handle => {
  const client = f.host.dataClient(handle);
  if (error?.status !== 400) return client;
  // PostgREST does not attach the numeric HTTP status to the error envelope.
  return { ...client, from: (() => ({ select: () => ({ eq: () => ({ abortSignal: () => ({
   maybeSingle: async () => ({ data: null, error: { status: 400 } }),
  }) }) }) })) as unknown as typeof client.from };
 };
 if (initial) await f.toSignedIn();
 const view = await f.mount({ host: { ...f.host, dataClient, readSession } });
 await waitFor(() => expect(f.auth.state).not.toBe('checking'));
 return {
  f, view, read, readSession,
  complete: () => { completed = 'completed'; },
  error: (e: typeof error) => { error = e; },
  gate: (p: typeof gate) => { gate = p; },
  holdTermination: (p: Promise<void>) => { terminationGate = p; },
 };
}

async function signedOutEvent(f: Fixture) {
 await act(async () => {
  await f.emit('SIGNED_OUT');
  await new Promise(resolve => setTimeout(resolve, 0));
  await settle();
 });
}

function logoutRequests(f: Fixture) {
 return f.factory.requests.filter(({ url }) => url.includes('/logout'));
}

test('refresh confirms completion through the account read without auth writes', async () => {
 const { f, complete } = await setup(); expect(f.auth.state).toBe('needs_profile'); complete();
 const mark = f.probe.mark();
 await act(async () => { await f.auth.refresh(); }); expect(f.auth.state).toBe('ready_to_browse');
 expect(f.factory.requests.filter(({ url }) => isGrant(url))).toHaveLength(0);
 expect(logoutRequests(f)).toHaveLength(0);
 expect(f.probe.since(mark).filter(({ op }) => op !== 'getItem')).toEqual([]);
});
test('incomplete account stays needs_profile', async () => {
 const { f } = await setup(); await act(async () => { await f.auth.refresh(); }); expect(f.auth.state).toBe('needs_profile');
});
test.each([[503, 'offline'], [400, 'failed'], [undefined, 'offline']] as const)('read error %s fails closed with %s', async (status, notice) => {
 const s = await setup(); s.error({ status }); await act(async () => { await s.f.auth.refresh(); });
 expect(s.f.auth.state).toBe('account_provision_error'); expect(s.f.auth.notice).toBe(notice); expect(s.f.auth.canRetry).toBe(true);
 expect(logoutRequests(s.f)).toHaveLength(0);
});
test('no session is a no-op', async () => {
 const s = await setup(false); const reads = s.readSession.mock.calls.length;
 await act(async () => { await s.f.auth.refresh(); });
 expect(s.f.auth.state).toBe('signed_out'); expect(s.readSession).toHaveBeenCalledTimes(reads); expect(s.read).not.toHaveBeenCalled();
});
test('refresh during provider sign-in is deferred', async () => {
 const d = deferred<{ idToken: string }>(); const s = await setup(false, () => d.promise);
 let signing!: Promise<void>; await act(async () => { signing = s.f.auth.signIn('google'); });
 await act(async () => { await s.f.auth.refresh(); }); expect(s.read).not.toHaveBeenCalled(); expect(s.f.auth.state).toBe('authenticating');
 s.complete(); await act(async () => { d.resolve({ idToken: 'synthetic' }); await signing; });
 expect(s.f.auth.state).toBe('ready_to_browse'); expect(s.f.factory.requests.filter(({ url }) => isGrant(url))).toHaveLength(1);
});
test('refresh during termination waits for it to settle', async () => {
 const s = await setup(); const d = deferred<void>(); s.holdTermination(d.promise);
 await signedOutEvent(s.f);
 const count = s.read.mock.calls.length; s.complete();
 let refreshing!: Promise<void>;
 await act(async () => { refreshing = s.f.auth.refresh(); }); expect(s.read).toHaveBeenCalledTimes(count);
 await act(async () => { d.resolve(); await refreshing; }); await waitFor(() => expect(s.f.auth.state).toBe('ready_to_browse'));
 expect(logoutRequests(s.f)).toHaveLength(0);
});
test('refresh during genuine termination never restores the old session', async () => {
 const s = await setup(); const d = deferred<void>();
 await s.f.raw.removeItem(s.f.storageKey);
 s.holdTermination(d.promise);
 await signedOutEvent(s.f);
 let refreshing!: Promise<void>;
 await act(async () => { refreshing = s.f.auth.refresh(); }); expect(s.read).toHaveBeenCalledTimes(1);
 await act(async () => { d.resolve(); await refreshing; });
 await waitFor(() => expect(s.f.auth.state).toBe('signed_out')); expect(s.read).toHaveBeenCalledTimes(1);
});
test('concurrent refresh requests coalesce without overlapping derives', async () => {
 const s = await setup(); const d = deferred<void>(); s.gate(d.promise);
 let first!: Promise<void>, second!: Promise<void>, third!: Promise<void>;
 await act(async () => { first = s.f.auth.refresh(); }); expect(s.read).toHaveBeenCalledTimes(2);
 await act(async () => { second = s.f.auth.refresh(); third = s.f.auth.refresh(); }); expect(s.read).toHaveBeenCalledTimes(2);
 s.complete(); await act(async () => { d.resolve(); await Promise.all([first, second, third]); });
 await waitFor(() => expect(s.f.auth.state).toBe('ready_to_browse'));
 expect(s.read).toHaveBeenCalledTimes(3);
});
test('pending refresh and retained callback cannot update after unmount', async () => {
 const s = await setup(); const d = deferred<void>(); s.gate(d.promise); const refresh = s.f.auth.refresh;
 let pending!: Promise<void>; await act(async () => { pending = refresh(); }); await s.view.unmount(); const reads = s.read.mock.calls.length;
 s.complete(); d.resolve(); await pending; await refresh(); expect(s.read).toHaveBeenCalledTimes(reads);
});

test('deferred SIGNED_OUT is processed when a silent refresh times out', async () => {
 const s = await setup(); const d = deferred<void>(); s.gate(d.promise);
 let refreshing!: Promise<void>;
 await act(async () => { refreshing = s.f.auth.refresh(); });
 expect(s.read).toHaveBeenCalledTimes(2);
 await s.f.raw.removeItem(s.f.storageKey);
 const mark = s.f.probe.mark();
 s.readSession.mockClear();
 let followup!: Promise<void>;
 await act(async () => { followup = s.f.auth.refresh(); });
 await signedOutEvent(s.f);
 expect(s.f.auth.state).toBe('needs_profile');
 await act(async () => { s.f.clock.advance(15_000); await Promise.all([refreshing, followup]); await settle(); });
 expect(s.f.auth.state).toBe('signed_out');
 expect(s.readSession.mock.calls.map(([, purpose]) => purpose)).toEqual(['termination']);
 const clear = s.f.probe.since(mark);
 expect(clear.filter(({ op, key }) => op === 'removeItem' && key === s.f.storageKey)).toHaveLength(1);
 const removed = clear.findIndex(({ op, key }) => op === 'removeItem' && key === s.f.storageKey);
 expect(clear.slice(removed + 1).filter(({ op, key }) => op === 'getItem' && key === s.f.storageKey)).toHaveLength(1);
 expect(logoutRequests(s.f)).toHaveLength(0);
 await act(async () => { d.resolve(); });
 expect(s.f.auth.state).toBe('signed_out');
});
