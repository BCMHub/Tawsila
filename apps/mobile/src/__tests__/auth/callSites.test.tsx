import 'react-native-url-polyfill/auto';
import { AuthClient, type AuthChangeEvent, type Session } from '@supabase/supabase-js';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { PropsWithChildren } from 'react';
import { Text } from 'react-native';
import RootLayout from '../../app/_layout';
import { useSessionEmail } from '../../features/onboarding/useSessionEmail';
import { getAttemptSession } from '../../features/requests/attemptSession';
import { clearPendingAttempts, getPendingAttempt, savePendingAttempt } from '../../features/requests/pendingAttempt';
import { secureStorage } from '../../features/auth/secureStorage';
import { getHost, getSupabase, setHostForTests, type AuthHost } from '../../lib/supabase';
import { strings } from '../../strings';
import { createHostProviderFixture, isGrant } from '../helpers/hostProviderFixture';
import { assertNoOpenHolds, createFileDouble, createNativeStore, sessionJson, settle, tokenResponse } from './host/harness';
import { sdkInternals } from './host/host2Harness';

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
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Stack: Object.assign(({ children }: PropsWithChildren) => children, {
      Protected: ({ guard, children }: PropsWithChildren<{ guard: boolean }>) => guard ? children : null,
      Screen: ({ name }: { name: string }) => <Text>{name}</Text>,
    }),
  };
});
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));

type Fixture = ReturnType<typeof createHostProviderFixture>;
type Owner = NonNullable<ReturnType<AuthHost['ownerHandle']>>;
type Fields = NonNullable<Awaited<ReturnType<AuthHost['sessionOf']>>>;
const projectUrl = 'https://call-sites.example';
const productionKey = 'sb-call-sites-auth-token';
const publishable = 'call-sites-key';
const readyRow = { profile_completed_at: '2026-12-08T00:00:00Z' };
const signOut = { id: 'run', kind: 'signout', phase: 'requested' };
const pending = { clientRequestId: 'attempt', rideId: 'ride', seats: 1, pickupText: null, message: null };
const originalEnv = {
  EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL,
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
};
const cleanups: (() => void | Promise<void>)[] = [];

function testFixture(options?: Parameters<typeof createHostProviderFixture>[0]) {
  const fixture = createHostProviderFixture(options);
  cleanups.push(fixture.teardown);
  return fixture;
}

function setEnvironment(url?: string, key?: string) {
  if (url === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
  else process.env.EXPO_PUBLIC_SUPABASE_URL = url;
  if (key === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  else process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = key;
}

async function production(url = projectUrl) {
  setEnvironment(url, publishable);
  mockNative = createNativeStore();
  mockMarker = await createFileDouble('verified-v1').getFile();
  await secureStorage.setItem(productionKey, sessionJson());
  const clients: InstanceType<typeof AuthClient>[] = [];
  const initialize = AuthClient.prototype.initialize;
  jest.spyOn(AuthClient.prototype, 'initialize').mockImplementation(function (this: InstanceType<typeof AuthClient>) {
    clients.push(this);
    return initialize.call(this);
  });
  const transport = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    if (String(input).includes('/token?')) return tokenResponse();
    return Response.json(readyRow);
  });
  const host = getHost();
  cleanups.push(() => host.dispose());
  return { host, clients, transport };
}

function currentOwner(host: AuthHost): Owner {
  const owner = host.ownerHandle();
  if (owner === null) throw new Error('Expected an owner');
  return owner;
}

async function startSignedOut(f: Fixture) {
  f.host.start();
  await f.subs.next(snapshot => snapshot.state === 'signedOut' && f.host.canAdmit());
}

async function commitAttempt(host: AuthHost, userId: string) {
  const attempt = host.beginAttempt({ token: 'new-owner' })!;
  expect(await attempt.result).toMatchObject({ kind: 'provisioning' });
  const derive = host.beginDerive(attempt.id)!;
  expect(await host.promote(attempt.id, derive.seq, userId)).toBe('committed');
}

async function failSave(f: Fixture) {
  f.native.rejectNext(op => op.op === 'set' && op.key === f.storageKey);
  const { storage } = f.factory.options.at(-1)!;
  await storage.setItem(f.storageKey, sessionJson({ access_token: 'unpersisted' }));
  expect(f.host.sessionStatus(currentOwner(f.host))).toBe('unpersisted');
}

function authorization(init: RequestInit | undefined) {
  return new Headers(init?.headers).get('authorization');
}

function table() {
  return getSupabase().from('accounts').select();
}

function Email() {
  return <Text testID="email">{useSessionEmail()}</Text>;
}

function displayedEmail() {
  return screen.getByTestId('email').props.children;
}

type Event = Parameters<Parameters<AuthHost['onEvent']>[0]>[0];

async function emit(f: Fixture, event: 'TOKEN_REFRESHED' | 'SIGNED_OUT', session: Session | null) {
  await act(async () => {
    const sdk = f.clients.at(-1)!;
    await Promise.all([...sdkInternals(sdk).stateChangeEmitters.values()].map(listener => listener.callback(event, session)));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  clearPendingAttempts();
  setHostForTests();
  setEnvironment(originalEnv.EXPO_PUBLIC_SUPABASE_URL, originalEnv.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  jest.restoreAllMocks();
  assertNoOpenHolds();
});

describe('callSites', () => {
  it('C1', async () => {
    for (const [url, key] of [[undefined, publishable], [projectUrl, undefined]]) {
      setEnvironment(url, key);
      const invalid = await render(<RootLayout />);
      expect(screen.getByRole('header').props.children).toBe(strings.auth.configuration);
      expect(screen.getByRole('alert').props.children).toBe(strings.auth.configurationBody);
      await invalid.unmount();
    }

    for (const url of [projectUrl, projectUrl + '/']) {
      const { host, transport, clients } = await production(url);
      expect(getHost()).toBe(host);
      const root = await render(<RootLayout />);
      await waitFor(() => expect(screen.getByText('(tabs)')).toBeOnTheScreen());
      expect(host.snapshot().state).toBe('signedIn');
      expect(mockNative.log.some(op => op.op === 'get' && op.key === productionKey)).toBe(true);
      expect(await getAttemptSession()).toEqual({ userId: 'u1', owner: currentOwner(host) });
      expect(transport).toHaveBeenCalledWith(
        expect.stringMatching(/\/rest\/v1\/accounts\?/),
        expect.objectContaining({ method: 'GET', redirect: 'error' }),
      );
      await act(async () => { await clients.at(-1)!.refreshSession(); });
      expect(transport).toHaveBeenCalledWith(
        projectUrl + '/auth/v1/token?grant_type=refresh_token',
        expect.objectContaining({ method: 'POST' }),
      );
      await root.unmount();
      host.dispose();
      setHostForTests();
      jest.restoreAllMocks();
    }
  });

  it('C2', async () => {
    const attempts = testFixture();
    const shim = getSupabase();
    await startSignedOut(attempts);
    expect(await shim.from('accounts').select()).toMatchObject({ status: 200 });
    expect(await shim.rpc('test_rpc')).toMatchObject({ status: 200 });
    expect(attempts.requests.map(([, init]) => authorization(init))).toEqual([
      'Bearer provider-fixture-key', 'Bearer provider-fixture-key',
    ]);
    const preparing = attempts.host.beginAttempt({ token: 'attempt' })!;
    const preparingTable = shim.from('accounts').select();
    expect(await preparing.result).toMatchObject({ kind: 'provisioning' });
    const inAttemptRpc = shim.rpc('test_rpc');
    const derive = attempts.host.beginDerive(preparing.id)!;
    expect(await attempts.host.promote(preparing.id, derive.seq, 'u1')).toBe('committed');
    expect(await preparingTable).toMatchObject({ status: 0 });
    expect(await inAttemptRpc).toMatchObject({ status: 0 });
    expect(attempts.requests).toHaveLength(2);
    expect(await shim.from('accounts').select()).toMatchObject({ status: 200 });
    expect(await shim.rpc('test_rpc')).toMatchObject({ status: 200 });
    expect(attempts.requests.slice(2).map(([, init]) => authorization(init))).toEqual(['Bearer at-2', 'Bearer at-2']);

    for (const respond of [
      async () => new Response(null, { status: 503 }),
      async () => new Response(null, { status: 520 }),
      async () => { throw new Error('connection dropped'); },
    ]) {
      attempts.respondWith(respond);
      const count = attempts.requests.length;
      expect((await table()).error).not.toBeNull();
      expect(attempts.requests).toHaveLength(count + 1);
    }
    attempts.respondWith(async () => Response.json([]));
    const owned = table();
    expect(attempts.host.beginSignOut(signOut)).not.toBeNull();
    const duringSignOut = await table();
    expect(duringSignOut).toMatchObject({ status: 0 });
    expect(await shim.rpc('test_rpc')).toMatchObject({ status: 0 });
    expect(await owned).toMatchObject({ status: 0 });
    expect(attempts.requests).toHaveLength(7);

    for (const stage of ['entry', 'beforeDispatch', 'beforeHeaders', 'body'] as const) {
      const f = testFixture();
      await f.toSignedIn();
      const owner = currentOwner(f.host);
      const sent = Promise.withResolvers<AbortSignal>();
      const body = Promise.withResolvers<string>();
      const response = Response.json([]);
      const sameUserRows = [{ id: 'u1' }];
      f.respondWith(async (_input, init) => {
        if (stage === 'beforeHeaders') {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            sent.resolve(init?.signal as AbortSignal);
          });
        }
        jest.spyOn(response, 'text').mockImplementation(() => {
          sent.resolve(init?.signal as AbortSignal);
          return body.promise;
        });
        return response;
      });

      const builder = stage === 'entry' ? null : table();
      const dispatched = stage === 'beforeHeaders' || stage === 'body' ? Promise.resolve(builder!) : null;
      const signal = dispatched && await sent.promise;
      try {
        await failSave(f);
        if (stage === 'beforeDispatch') expect(await builder).toMatchObject({ status: 0 });
        if (stage === 'beforeHeaders') {
          expect(signal?.aborted).toBe(true);
          expect(await dispatched).toMatchObject({ status: 0 });
        }
        if (stage === 'body') {
          expect(signal?.aborted).toBe(false);
          body.resolve(JSON.stringify(sameUserRows));
          expect(await dispatched).toMatchObject({ status: 200, data: sameUserRows });
          expect(authorization(f.requests[0][1])).toBe('Bearer at-1');
        }
        expect(f.host.isOwner(owner)).toBe(true);
        const observed = table();
        expect(await observed).toMatchObject({ status: 0 });
        await f.subs.next(snapshot => snapshot.state === 'signedOut');
        expect(f.host.isOwner(owner)).toBe(false);
        expect(f.requests).toHaveLength(dispatched ? 1 : 0);
      } finally {
        body.resolve('[]');
      }
    }
  });

  it('C3', async () => {
    const empty = testFixture();
    await startSignedOut(empty);
    expect(await getAttemptSession()).toBeNull();
    const attempt = empty.host.beginAttempt({ token: 'attempt' })!;
    expect(await attempt.result).toMatchObject({ kind: 'provisioning' });
    expect(empty.host.ownerHandle()).not.toBeNull();
    expect(await getAttemptSession()).toBeNull();

    for (const disposition of ['loss', 'failedEntry', 'failedRead', 'rejectedRead'] as const) {
      const f = testFixture();
      await f.toSignedIn();
      const owner = currentOwner(f.host);
      const end = jest.fn(f.host.endSession);
      const settled = Promise.withResolvers<Fields | null>();
      const arrived = Promise.withResolvers<void>();
      let hold = false;
      setHostForTests({
        ...f.host, endSession: end,
        async sessionOf(handle) {
          const result = await f.host.sessionOf(handle);
          if (!hold) return result;
          arrived.resolve();
          return settled.promise;
        },
      });
      expect(await getAttemptSession()).toEqual({ userId: 'u1', owner });
      if (disposition === 'failedEntry') {
        await failSave(f);
        expect(await getAttemptSession()).toBeNull();
      } else {
        hold = true;
        const session = getAttemptSession();
        await arrived.promise;
        if (disposition === 'loss') expect(f.host.beginSignOut(signOut)).not.toBeNull();
        else await failSave(f);
        if (disposition === 'rejectedRead') settled.reject(new Error('read rejected'));
        else settled.resolve({ userId: 'u1', accessToken: 'at-1', email: null });
        expect(await session).toBeNull();
      }
      if (disposition === 'loss') expect(end).not.toHaveBeenCalled();
      else {
        expect(end).toHaveBeenCalledWith(owner);
        expect(end).toHaveBeenCalledTimes(1);
        await f.subs.next(snapshot => snapshot.state === 'signedOut');
      }
    }
  });

  it('C4', async () => {
    const f = testFixture();
    await f.toSignedIn();
    const emailSession = (email?: string) => JSON.parse(sessionJson({ user: { id: 'u1', email } })) as Session;
    await f.raw.setItem(f.storageKey, JSON.stringify(emailSession('mounted@example.test')));
    let held: ReturnType<typeof Promise.withResolvers<Fields | null>> | undefined;
    let settledRead: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    let sessionReads = 0;
    const unsubscribes: ReturnType<typeof jest.fn<() => void>>[] = [];
    const track = (unsubscribe: () => void) => {
      const tracked = jest.fn(unsubscribe);
      unsubscribes.push(tracked);
      return tracked;
    };
    const end = jest.fn(f.host.endSession);
    setHostForTests({
      ...f.host, endSession: end,
      subscribe: listener => track(f.host.subscribe(listener)),
      onOwnershipLost: listener => track(f.host.onOwnershipLost(listener)),
      onEvent: listener => track(f.host.onEvent((event: Event) => {
        if (event.kind !== 'auth') return listener(event);
        const envelope = { ...event };
        Object.defineProperty(envelope, 'session', { get() { sessionReads += 1; throw Error('use normalized email'); } });
        listener(envelope);
      })),
      async sessionOf(handle) {
        const gate = held;
        held = undefined;
        const result = await f.host.sessionOf(handle);
        if (!gate) return result;
        settledRead?.resolve();
        return gate.promise;
      },
    });
    const registrationsBeforeMount = unsubscribes.length;
    const view = await render(<Email />);
    await waitFor(() => expect(displayedEmail()).toBe('mounted@example.test'));
    await emit(f, 'TOKEN_REFRESHED', emailSession());
    expect(displayedEmail()).toBe('');
    await emit(f, 'TOKEN_REFRESHED', {} as Session);
    await waitFor(() => expect(displayedEmail()).toBe('mounted@example.test'));

    for (const event of ['TOKEN_REFRESHED', 'SIGNED_OUT', 'loss'] as const) {
      if (event === 'loss') {
        await emit(f, 'TOKEN_REFRESHED', emailSession('before-loss@example.test'));
        expect(displayedEmail()).toBe('before-loss@example.test');
      }
      const older = Promise.withResolvers<Fields | null>();
      held = older;
      settledRead = Promise.withResolvers<void>();
      await emit(f, 'TOKEN_REFRESHED', {} as Session);
      await settledRead.promise;
      if (event === 'loss') {
        await act(async () => {
          await f.raw.removeItem(f.storageKey);
          await expect(f.host.endSession(currentOwner(f.host))).resolves.toBe('ended');
        });
      } else {
        await emit(f, event, event === 'SIGNED_OUT' ? null : emailSession('event@example.test'));
        expect(f.host.snapshot().state).toBe('signedIn');
      }
      const expected = event === 'TOKEN_REFRESHED' ? 'event@example.test' : '';
      expect(displayedEmail()).toBe(expected);
      await act(async () => {
        older.resolve({ userId: 'u1', accessToken: 'at-1', email: 'older@example.test' });
        await settle();
      });
      expect(displayedEmail()).toBe(expected);
    }
    await f.subs.next(snapshot => snapshot.state === 'signedOut' && f.host.canAdmit());
    f.factory.respond(isGrant, () => Response.json({
      ...JSON.parse(sessionJson({ user: { id: 'u2', email: 'next-owner@example.test' } })),
      expires_in: 3600,
    }));
    const replacement = f.host.beginAttempt({ token: 'next-owner' })!;
    await expect(replacement.result).resolves.toMatchObject({ kind: 'provisioning' });
    const replacementEmail = JSON.parse(sessionJson({ user: { id: 'u2', email: 'next-owner@example.test' } })) as Session;
    await emit(f, 'TOKEN_REFRESHED', replacementEmail);
    expect(displayedEmail()).toBe('');
    await act(async () => {
      const derive = f.host.beginDerive(replacement.id)!;
      await expect(f.host.promote(replacement.id, derive.seq, 'u2')).resolves.toBe('committed');
    });
    await waitFor(() => expect(displayedEmail()).toBe('next-owner@example.test'));

    const failedOwner = currentOwner(f.host);
    held = Promise.withResolvers<Fields | null>();
    const failedRead = held;
    settledRead = Promise.withResolvers<void>();
    await emit(f, 'TOKEN_REFRESHED', {} as Session);
    await settledRead.promise;
    await act(async () => {
      await failSave(f);
      failedRead.reject(new Error('read rejected'));
    });
    expect(end).toHaveBeenCalledWith(failedOwner);
    await waitFor(() => expect(displayedEmail()).toBe(''));
    expect(sessionReads).toBe(0);

    await view.unmount();
    expect(unsubscribes.slice(registrationsBeforeMount)).toHaveLength(3);
    for (const unsubscribe of unsubscribes.slice(registrationsBeforeMount)) expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('C5', async () => {
    const { host, clients } = await production();
    const root = await render(<RootLayout />);
    await waitFor(() => expect(screen.getByText('(tabs)')).toBeOnTheScreen());
    await root.unmount();

    const onLoss = jest.fn((old: Owner) => ({
      old, owner: host.ownerHandle(), pending: getPendingAttempt({ userId: 'u1', owner: old }, pending.rideId),
    }));
    cleanups.push(host.onOwnershipLost(onLoss));
    for (const reason of ['ordinary', 'unpersisted', 'switch'] as const) {
      const owner = currentOwner(host);
      const session = await getAttemptSession();
      expect(session?.userId).toBe('u1');
      savePendingAttempt(pending, session!);
      expect(getPendingAttempt(session!, pending.rideId)).not.toBeNull();
      onLoss.mockClear();
      const events: AuthChangeEvent[] = [];

      if (reason === 'unpersisted') {
        const sdk = clients.at(-1)!;
        const { data: { subscription } } = sdk.onAuthStateChange(event => { events.push(event); });
        cleanups.push(() => subscription.unsubscribe());
        mockNative.rejectNext(op => op.op === 'set' && op.key === productionKey);
        await sdk.refreshSession().catch(() => undefined);
        expect(host.sessionStatus(owner)).toBe('unpersisted');
      } else {
        await secureStorage.removeItem(productionKey);
      }
      await expect(host.endSession(owner)).resolves.toBe('ended');
      expect(onLoss).toHaveReturnedTimes(1);
      expect(onLoss).toHaveReturnedWith({ old: owner, owner: null, pending: null });
      expect(host.isOwner(owner)).toBe(false);
      await waitFor(() => expect(host.canAdmit()).toBe(true));
      if (reason === 'unpersisted') {
        expect(events).not.toContain('SIGNED_OUT');
      }

      if (reason === 'switch') {
        jest.mocked(globalThis.fetch).mockImplementation(async () => Response.json({
          ...JSON.parse(sessionJson({ user: { id: 'u2' }, access_token: 'at-next' })),
          expires_in: 3600,
        }));
      }
      await commitAttempt(host, reason === 'switch' ? 'u2' : 'u1');
    }
    expect(getPendingAttempt({ userId: 'u1', owner: currentOwner(host) }, pending.rideId)).toBeNull();
    expect(await getAttemptSession()).toEqual({ userId: 'u2', owner: currentOwner(host) });
  });
});
