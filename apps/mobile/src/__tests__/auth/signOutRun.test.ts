/* eslint-disable @typescript-eslint/no-require-imports -- Each runtime loads its own app modules. */
import { expect, jest, test } from '@jest/globals';
import type { AppStateStatus } from 'react-native';
import type { AuthHost, AuthHostDeps } from '../../features/auth/host';
import type { Marker } from '../../features/auth/installGuard';
import type { SignOutRunOptions } from '../../features/auth/signOutRun';
import { sessionJson, expiredAt, tokenResponse } from './host/harness';
import { createSignOutFixtures, signOutBaseUrl, signOutSessionKey, withSignOutRuntimes } from './signOutHarness';

type Runtime = Parameters<Parameters<typeof withSignOutRuntimes>[1]['first']>[0];
type Client = NonNullable<ReturnType<AuthHost['beginSignOut']>>['client'];
type Result = ReturnType<AuthHost['finishSignOut']>;
const logout = signOutBaseUrl + '/auth/v1/logout?scope=local';
const refresh = signOutBaseUrl + '/auth/v1/token?grant_type=refresh_token';
const confirmed = 'signed-out-reload-v1';
const provisional = 'signed-out-unconfirmed-v1';
const unconfirmed = 'signed-out-unconfirmed-reload-v1';
const neutral = 'signed-out-v1';
const bytes = (value: string) => new TextEncoder().encode(value);
const tick = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
const moduleOfRun = () => require('../../features/auth/signOutRun') as typeof import('../../features/auth/signOutRun');
const supabase = () => require('../../lib/supabase') as typeof import('../../lib/supabase');
const reply204 = () => new Response(null, { status: 204 });
const refused = (): Result => ({ seq: 0, tag: { kind: 'signout', run: 'fixture' }, result: Promise.resolve('incomplete') });

async function startHost(runtime: Runtime) {
  const host = runtime.host;
  host.start();
  await tick();
  return host.snapshot();
}

function assertRetirement(results: Result[], count: 0 | 1) {
  expect(results.filter(result => result.seq > 0)).toHaveLength(count);
}

function exercise(options: {
  before?: (runtime: Runtime, f: ReturnType<typeof createSignOutFixtures>, client: Client) => Promise<void> | void;
  finish?: (host: AuthHost, ticket: Parameters<AuthHost['finishSignOut']>[0]) => Result;
  cleanup?: (host: AuthHost, tag: unknown) => Result;
  clock?: (clock: AuthHostDeps['clock']) => AuthHostDeps['clock'];
  scheduler?: SignOutRunOptions['scheduler'];
  marker?: (marker: Marker) => Marker;
  clearNative?: () => void;
  reload?: SignOutRunOptions['reload'];
  appState?: string;
  startLocal?: SignOutRunOptions['startLocal'];
  sdk?: (client: Client, signOut: Client['signOut']) => Client['signOut'];
  assert?: (context: Context) => Promise<void> | void;
  fresh?: (runtime: Runtime, f: ReturnType<typeof createSignOutFixtures>) => Promise<void>;
  disposed?: (runtime: Runtime) => Promise<void> | void;
  startupDelete?: string;
} = {}) {
  const f = createSignOutFixtures();
  f.server.respond('POST', logout, reply204);
  const trace: string[] = [];
  const results: Result[] = [];
  const tickets: (ReturnType<AuthHost['beginSignOut']>)[] = [];
  const cleanupTags: unknown[] = [];
  const sdkResults: string[] = [];
  let client!: Client;
  let run: ReturnType<typeof moduleOfRun>['signOutRun'] | undefined;

  return withSignOutRuntimes(f, {
    async first(runtime) {
      await runtime.seedSignedIn();
      expect((await startHost(runtime)).state).toBe('signedIn');
      const host = runtime.host;
      const owner = host.ownerHandle()!;
      await options.before?.(runtime, f, client);
      const base = options.marker?.(runtime.marker) ?? runtime.marker;
      const marker: Marker = {
        ...base,
        write(value) {
          trace.push('enqueue ' + value);
          const physical = base.write(value);
          if (value === provisional) void physical.then(
            () => { trace.push('provisional settled'); },
            () => { trace.push('provisional rejected'); },
          );
          return physical;
        },
        readAfterWrites() {
          trace.push('ordered read');
          return base.readAfterWrites();
        },
      };
      const { logoutObserver } = supabase();
      const clear = runtime.pendingRide as typeof runtime.pendingRide & { clearNativeRideDelivery?: () => void };
      run = moduleOfRun().createSignOutRun({
        getHost: () => host, marker,
        scheduler: options.scheduler,
        clearNative() {
          trace.push('native clear');
          (options.clearNative ?? clear.clearNativeRideDelivery)?.();
        },
        reload(reason) {
          trace.push('reload ' + reason);
          return options.reload?.(reason) ?? runtime.reload();
        },
        observer: {
          ...logoutObserver,
          arm(...args) {
            const [armedClient, id, deadline] = args;
            const snapshot = run?.getSnapshot();
            trace.push(armedClient === tickets[0]?.client && snapshot
              && id === snapshot.id && deadline === snapshot.t0 + 8_000 ? 'arm' : 'arm mismatch');
            logoutObserver.arm(...args);
          },
          close(client) {
            trace.push('close');
            logoutObserver.close(client);
          },
          result(client) {
            trace.push('observation');
            return logoutObserver.result(client);
          },
        },
        startLocal: options.startLocal,
      });
      await options.assert?.({
        runtime, f, host, owner, run, trace, results, tickets, cleanupTags, sdkResults, client,
        tap: () => { trace.push('tap'); return run!.start(owner); },
        writes: () => trace.filter(event => event.startsWith('enqueue ')).map(event => event.slice(8)),
        sent: () => runtime.observations.requests.filter(request => request.url === logout),
      });
    },
    async afterFirst(runtime) { await options.disposed?.(runtime); },
    async second(runtime) {
      if (options.startupDelete) {
        runtime.rawStorage.rejectNext('delete', options.startupDelete, 'before');
      }
      if (options.fresh) await options.fresh(runtime, f);
    },
  }, {
    appState: options.appState ?? 'background',
    disposeRun: () => { run?.dispose(); run = undefined; },
    hostFactory(createHost, deps) {
      const host = createHost({
        ...deps,
        clock: options.clock?.(deps.clock) ?? deps.clock,
        newAuthClient(sdkOptions) {
          const created = deps.newAuthClient(sdkOptions);
          const subscribe = created.onAuthStateChange.bind(created);
          created.onAuthStateChange = listener => { client = created; return subscribe(listener); };
          const signOut = created.signOut.bind(created);
          const invoke = options.sdk?.(created, signOut) ?? signOut;
          created.signOut = (...args) => {
            trace.push('SDK');
            const pending = invoke(...args);
            void pending.then(
              ({ error }) => { sdkResults.push(error?.name ?? 'null'); },
              () => { sdkResults.push('rejected'); },
            );
            return pending;
          };
          return created;
        },
      });
      return {
        ...host,
        beginSignOut(initial) {
          const ticket = host.beginSignOut(initial);
          tickets.push(ticket);
          return ticket;
        },
        finishSignOut(ticket) {
          const result = options.finish ? options.finish(host, ticket) : host.finishSignOut(ticket);
          results.push(result);
          if (result.seq > 0) {
            trace.push('retire');
            void result.result.then(value => { trace.push('drain ' + value); });
          }
          return result;
        },
        cleanup(tag) {
          cleanupTags.push(tag);
          return options.cleanup ? options.cleanup(host, tag) : host.cleanup(tag);
        },
      };
    },
  });
}

type Context = {
  runtime: Runtime;
  f: ReturnType<typeof createSignOutFixtures>;
  host: AuthHost;
  owner: NonNullable<ReturnType<AuthHost['ownerHandle']>>;
  run: ReturnType<typeof moduleOfRun>['signOutRun'];
  trace: string[];
  results: Result[];
  tickets: ReturnType<AuthHost['beginSignOut']>[];
  cleanupTags: unknown[];
  sdkResults: string[];
  client: Client;
  tap: () => 'started' | 'ignored';
  writes: () => string[];
  sent: () => Runtime['observations']['requests'];
};

async function freshResult(runtime: Runtime, f: Context['f'], input: string) {
  const state = await startHost(runtime);
  expect(state).toMatchObject({ state: 'signedOut', startupMarker: input });
  expect(runtime.host.canAdmit()).toBe(true);
  expect(f.rawStore.size).toBe(0);
  expect(new TextDecoder().decode(f.markerBytes!)).toBe(neutral);
}

test('5.2 T5 a synchronous host subscriber reads the matching immutable W1 before acceptance returns', () =>
  exercise({
    async assert({ host, run, tap, runtime, f }) {
      const snapshots: (ReturnType<typeof run.getSnapshot>)[] = [];
      let outcome: string | undefined;
      let state: string | undefined;
      const stop = host.subscribe(() => {
        state = host.snapshot().state;
        outcome = host.snapshot().outcome?.id;
        snapshots.push(run.getSnapshot());
      });
      const listener = jest.fn();
      run.subscribe(listener);
      runtime.pendingRide.storePendingSharedRide('CODE1234');
      f.links.iosRegistry = 'tawsila://ride/CODE1234';
      const returned = tap();
      stop();
      expect(returned).toBe('started');
      expect(state).toBe('signingOut');
      expect(snapshots).toEqual([expect.objectContaining({ id: outcome, display: 'W1', busy: true })]);
      expect(run.getSnapshot()).toBe(snapshots[0]);
      expect(Object.isFrozen(snapshots[0])).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(host.ownerHandle()).toBeNull();
      expect(host.beginAttempt({ token: 'fixture' })).toBeNull();
      expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
      runtime.pendingRide.storePendingSharedRide('RIDE5678');
      expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
      expect(f.links.iosRegistry).toBe('tawsila://ride/CODE1234');
    },
  }));

test.each(['transition', 'round', 'clock', 'retained owner'] as const)(
  '5.2 T5/R-T0-2(a) %s tap is ignored, then a current tap is accepted',
  mode => {
    let reenter: (() => void) | undefined;
    return exercise({
      clock: clock => ({
        ...clock,
        now() {
          const call = reenter;
          reenter = undefined;
          call?.();
          return clock.now();
        },
      }),
      async assert({ f, runtime, host, run, tap, owner, client, tickets }) {
        let rejected: string | undefined;
        let staged: ReturnType<typeof run.getSnapshot> | undefined;
        let clockTicketCalls = 0;
        let clockTap = false;
        const doTap = () => {
          const attempts = runtime.observations.hostCalls.filter(call => call === 'beginSignOut').length;
          rejected = tap();
          staged = run.getSnapshot();
          if (mode === 'clock') {
            clockTicketCalls = runtime.observations.hostCalls.filter(call => call === 'beginSignOut').length - attempts;
          }
        };
        const observation = () => ({
          file: runtime.observations.file.length,
          storage: runtime.observations.storage.length,
          request: runtime.observations.requests.length,
          timers: runtime.pendingTimers(),
          native: runtime.observations.nativeLinks.length,
        });
        const listener = jest.fn();
        run.subscribe(listener);
        runtime.pendingRide.storePendingSharedRide('CODE1234');
        f.links.iosRegistry = 'tawsila://ride/CODE1234';
        let before = observation();
        if (mode === 'transition') {
          host.postOutcome(new Proxy({ id: 'trigger', kind: 'signout', phase: 'running' }, {
            getOwnPropertyDescriptor(target, key) {
              if (key === 'id') doTap();
              return Reflect.getOwnPropertyDescriptor(target, key);
            },
          }));
        } else if (mode === 'round') {
          const stop = host.subscribe(doTap);
          host.postOutcome({ id: 'trigger', kind: 'signout', phase: 'running' });
          stop();
        } else if (mode === 'clock') {
          // readSession asks the host's injected clock for a deadline. Its reentrant
          // callback runs inside the real host's callClock guard.
          reenter = () => {
            clockTap = true;
            before = observation();
            doTap();
            expect(observation()).toEqual(before);
          };
          await host.readSession(owner, 'session');
          expect(clockTap).toBe(true);
        } else {
          runtime.rawStorage.rejectNext('set', signOutSessionKey, 'before');
          await tracked(client).setItem(signOutSessionKey, sessionJson());
          expect(await host.endSession(owner)).toBe('ended');
          await tick();
          f.server.respond('POST', signOutBaseUrl + '/auth/v1/token?grant_type=id_token', () => tokenResponse());
          const attempt = host.beginAttempt({ token: 'replacement-fixture' })!;
          expect((await attempt.result).kind).toBe('provisioning');
          const derive = host.beginDerive(attempt.id)!;
          expect(await host.promote(attempt.id, derive.seq, 'u1')).toBe('committed');
          const replacement = host.ownerHandle()!;
          expect(replacement).not.toBe(owner);
          const attempts = runtime.observations.hostCalls.filter(call => call === 'beginSignOut').length;
          expect(tap()).toBe('ignored');
          expect(run.getSnapshot()).toBeNull();
          expect(runtime.observations.hostCalls.filter(call => call === 'beginSignOut')).toHaveLength(attempts);
          expect(run.start(replacement)).toBe('started');
          return;
        }
        expect(rejected).toBe('ignored');
        expect(staged).toBeNull();
        expect(listener).not.toHaveBeenCalled();
        if (mode !== 'clock') expect(observation()).toEqual(before);
        expect(runtime.pendingRide.takePendingSharedRide()).toBe('CODE1234');
        expect(f.links.iosRegistry).toBe('tawsila://ride/CODE1234');
        expect(host.ownerHandle()).toBe(owner);
        expect(tap()).toBe('started');
        expect(tickets[0]).toBeNull();
        if (mode === 'clock') expect(clockTicketCalls).toBe(1);
      },
    });
  },
);

test('5.2 R-T5-0 unpersisted owner goes to the local entry without beginSignOut', () => {
  const startLocal = jest.fn<NonNullable<SignOutRunOptions['startLocal']>>(() => 'started');
  return exercise({
    startLocal,
    async assert({ runtime, host, client, owner, tap }) {
      runtime.rawStorage.rejectNext('set', signOutSessionKey, 'before');
      await tracked(client).setItem(signOutSessionKey, sessionJson());
      expect(host.sessionStatus(owner)).toBe('unpersisted');
      tap();
      expect(startLocal).toHaveBeenCalledWith(owner);
      expect(runtime.observations.hostCalls).not.toContain('beginSignOut');
      expect(host.ownerHandle()).toBe(owner);
    },
  });
});

function tracked(client: Client) {
  return (client as unknown as { storage: AuthHostDeps['rawStorage'] }).storage;
}

test('5.2 the absolute tap clock publishes busy V1 at 15 seconds', () =>
  exercise({
    before(runtime) { runtime.transport.hold('POST', logout); },
    async assert({ run, tap }) {
      const listener = jest.fn();
      run.subscribe(listener);
      const t0 = Date.now();
      tap();
      await tick(14_999);
      expect(run.getSnapshot()).toMatchObject({ t0, display: 'W1', busy: true });
      const before = listener.mock.calls.length;
      await tick(1);
      expect(run.getSnapshot()).toMatchObject({ t0, display: 'V1', busy: true });
      expect(listener.mock.calls.length).toBeGreaterThan(before);
    },
  }));

test('5.2 PG12 replacing the host in place disposes the run, its subscribers and the deadline timers', async () => {
  const f = createSignOutFixtures();
  f.server.respond('POST', logout, reply204);
  await withSignOutRuntimes(f, {
    async first(runtime) {
      await runtime.seedSignedIn();
      await startHost(runtime);
      const lib = supabase();
      const { signOutRun } = moduleOfRun();
      const oldHost = runtime.host;
      const observer = jest.fn();
      signOutRun.subscribe(observer);
      const before = runtime.pendingTimers();
      runtime.transport.hold('POST', logout);
      expect(signOutRun.start(oldHost.ownerHandle()!)).toBe('started');
      expect(runtime.pendingTimers().length).toBeGreaterThan(before.length);
      const runOwned = runtime.pendingTimers().filter(handle => !before.includes(handle));
      lib.setHostForTests();
      const replacement = lib.getHost();
      try {
        expect(replacement).not.toBe(oldHost);
        expect(signOutRun.getSnapshot()).toBeNull();
        expect(runtime.pendingTimers().some(handle => runOwned.includes(handle))).toBe(false);
        const count = observer.mock.calls.length;
        await tick(30_000);
        await runtime.emitAppState('active');
        expect(observer).toHaveBeenCalledTimes(count);
        expect(runtime.observations.reloads).toEqual([]);
      } finally { replacement.dispose(); }
    },
    async afterFirst(runtime) { expect(runtime.leakedAtDispose()).toEqual([]); },
    async second() {},
  }, { appState: 'background' });
});

test('5.2 disposal invalidates captured deadlines even when invoked with a new run active', () =>
  exercise({
    async assert({ runtime, host, owner }) {
      const oldLogout = runtime.transport.hold('POST', logout);
      const newLogout = runtime.transport.hold('POST', logout);
      const observed = supabase().logoutObserver;
      const close = jest.fn(observed.close);
      let current = host;
      const deadlines: { callback: () => void; handle: ReturnType<typeof setTimeout> }[] = [];
      const clock: AuthHost['clock'] = {
        now: Date.now,
        setTimeout(callback, ms) {
          const handle = setTimeout(callback, ms);
          deadlines.push({ callback, handle });
          return handle;
        },
        clearTimeout(handle) { clearTimeout(handle as ReturnType<typeof setTimeout>); },
      };
      const live = moduleOfRun().createSignOutRun({
        getHost: () => current, scheduler: clock, observer: { ...observed, close },
      });
      try {
        expect(live.start(owner)).toBe('started');
        expect(deadlines).toHaveLength(2);
        const stale = deadlines.slice();
        await tick();
        expect(runtime.observations.requests.filter(call => call.url === logout)).toHaveLength(1);
        live.dispose();
        host.dispose();
        expect(runtime.pendingTimers().some(handle => stale.some(item => item.handle === handle))).toBe(false);
        await runtime.marker.write('verified-v1');
        supabase().setHostForTests();
        current = supabase().getHost();
        current.start();
        await tick();
        expect(current.snapshot().state).toBe('signedIn');
        expect(live.start(current.ownerHandle()!)).toBe('started');
        const snapshot = live.getSnapshot();
        const callback = jest.fn();
        live.subscribe(callback);
        for (const deadline of stale) deadline.callback();
        oldLogout.release(reply204());
        await tick();
        expect(live.getSnapshot()).toBe(snapshot);
        expect(callback).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        live.dispose();
        newLogout.release(reply204());
        if (current !== host) current.dispose();
      }
    },
    disposed(runtime) { expect(runtime.leakedAtDispose()).toEqual([]); },
  }));

test('5.2 P3-2 harness detects a deadline whose clear operation was dropped', () => {
  const f = createSignOutFixtures();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let run: ReturnType<typeof moduleOfRun>['signOutRun'];
  return withSignOutRuntimes(f, {
    async first(runtime) {
      await runtime.seedSignedIn();
      await startHost(runtime);
      runtime.transport.hold('POST', logout);
      run = moduleOfRun().createSignOutRun({
        scheduler: {
          now: Date.now,
          setTimeout(fn, ms) {
            const handle = setTimeout(fn, ms);
            if (ms === 15_000) deadline = handle;
            return handle;
          },
          clearTimeout(handle) {
            // Mutation control: leave the real run's Welcome deadline pending.
            if (handle !== deadline) clearTimeout(handle as ReturnType<typeof setTimeout>);
          },
        },
      });
      run.start(runtime.host.ownerHandle()!);
      expect(deadline).toBeDefined();
    },
    async afterFirst(runtime) {
      const assertNoLeak = () => expect(runtime.leakedAtDispose()).toEqual([]);
      expect(assertNoLeak).toThrow();
      expect(runtime.leakedAtDispose()).toEqual([deadline]);
      expect(runtime.pendingTimers()).toEqual([]);
    },
    async second() {},
  }, { appState: 'background', disposeRun: () => run.dispose() });
});

test('T1 tap, enqueue, observer, SDK, retirement, physical drain, read, native clear and reload occur in order', () =>
  exercise({
    async assert({ tap, trace, runtime, results, client, run, sent }) {
      tap();
      await tick();
      expect(trace.filter(event => !event.startsWith('provisional '))).toEqual([
        'tap', 'enqueue ' + provisional, 'arm', 'SDK', 'close', 'observation', 'retire', 'drain clean',
        'enqueue ' + confirmed, 'ordered read', 'native clear', 'reload signout',
      ]);
      expect(trace).toContain('provisional settled');
      assertRetirement(results, 1);
      expect(runtime.observations.nativeLinks).toContain('expo:clearInitialURL');
      expect(runtime.observations.reloads).toHaveLength(1);
      const fetch = (client as unknown as { fetch: typeof globalThis.fetch }).fetch;
      await expect(fetch(logout, { method: 'POST' })).rejects.toThrow('Sign-out client is fenced');
      run.dispose();
      await expect(fetch(logout, { method: 'POST' })).rejects.toThrow('Sign-out client is fenced');
      expect(sent()).toHaveLength(1);
    },
    fresh: (runtime, f) => freshResult(runtime, f, confirmed),
  }));

const version = '2024-01-01';
const cases = [
  ['204 empty', 204, null, undefined, 'null'],
  ['401 bad_jwt [v]', 401, '{"code":"bad_jwt","msg":"x"}', version, 'null'],
  ['403 legacy bad_jwt', 403, '{"error_code":"bad_jwt","msg":"x"}', undefined, 'null'],
  ['404 user_not_found [v]', 404, '{"code":"user_not_found","msg":"x"}', version, 'null'],
  ['400 session_not_found [v]', 400, '{"code":"session_not_found","msg":"x"}', version, 'null'],
  ['400 legacy session_not_found', 400, '{"error_code":"session_not_found","msg":"x"}', undefined, 'null'],
  ['400 numeric code with legacy session_not_found [v]', 400, '{"code":42,"error_code":"session_not_found","msg":"x"}', version, 'null'],
  ['401 empty weak-password reasons', 401, '{"msg":"x","weak_password":{"reasons":[]}}', undefined, 'null'],
  ['200 empty object', 200, '{}', undefined, 'null'],
  ['401 empty code with weak-password reasons [v]', 401, '{"code":"","error_code":"bad_jwt","msg":"x","weak_password":{"reasons":["length"]}}', version, 'AuthWeakPasswordError'],
  ['401 weak_password [v]', 401, '{"code":"weak_password","msg":"x"}', version, 'AuthWeakPasswordError'],
  ['401 weak-password reasons', 401, '{"msg":"x","weak_password":{"reasons":["length"]}}', undefined, 'AuthWeakPasswordError'],
  ['401 legacy weak_password overrides unversioned code', 401, '{"code":"bad_jwt","error_code":"weak_password","msg":"x"}', undefined, 'AuthWeakPasswordError'],
  ['401 timestamp version is invalid', 401, '{"code":"bad_jwt","error_code":"weak_password","msg":"x"}', '2024-01-01T00:00:00Z', 'AuthWeakPasswordError'],
  ['400 unversioned session_not_found', 400, '{"code":"session_not_found","msg":"x"}', undefined, 'AuthApiError'],
  ['401 empty', 401, null, undefined, 'AuthUnknownError'],
  ['403 text', 403, 'not json', undefined, 'AuthUnknownError'],
  ['503 session_not_found [v]', 503, '{"code":"session_not_found"}', version, 'AuthRetryableFetchError'],
  ['500 empty', 500, null, undefined, 'AuthRetryableFetchError'],
  ['429 over_request_rate_limit [v]', 429, '{"code":"over_request_rate_limit"}', version, 'AuthApiError'],
  ['400 validation_failed [v]', 400, '{"code":"validation_failed"}', version, 'AuthApiError'],
] as const;

test.each(cases)('T2 HTTP %s produces its installed SDK result and only 204 certifies L5', (label, status, body, apiVersion, sdk) => {
  const expected = status === 204 ? confirmed : unconfirmed;
  return exercise({
    before(_runtime, f) {
      const headers = new Headers();
      if (body !== null) headers.set('content-type', label === '403 text' ? 'text/plain' : 'application/json');
      if (apiVersion) headers.set('X-Supabase-Api-Version', apiVersion);
      f.server.respond('POST', logout, () => new Response(body, { status, headers }));
    },
    async assert({ tap, sdkResults, sent, writes }) {
      tap();
      await tick();
      expect(sdkResults).toEqual([sdk]);
      expect(sent()).toHaveLength(1);
      expect(writes()).toEqual([provisional, expected]);
    },
    fresh: (runtime, f) => freshResult(runtime, f, expected),
  });
});

test.each(['offline', 'redirect rejection'] as const)('T2 rejected fetch %s stays L4', mode => {
  const target = signOutBaseUrl + '/redirect-target';
  return exercise({
    before(_runtime, f) {
      f.server.respond('POST', logout, request => {
        if (mode === 'redirect rejection') {
          const response = new Response(null, { status: 302, headers: { Location: target } });
          if (request.init?.redirect !== 'error') {
            return globalThis.fetch(response.headers.get('location')!);
          }
        }
        throw new TypeError('fixture fetch rejected');
      });
      f.server.respond('GET', target, () => Response.json({}));
    },
    async assert({ tap, sdkResults, sent, writes, runtime }) {
      tap();
      await tick();
      expect(sdkResults).toEqual(['AuthRetryableFetchError']);
      expect(sent()).toHaveLength(1);
      expect(runtime.observations.requests.some(request => request.url === target)).toBe(false);
      expect(writes()).toEqual([provisional, unconfirmed]);
    },
    fresh: (runtime, f) => freshResult(runtime, f, unconfirmed),
  });
});

test.each(['no session', 'tracked read failure', 'shape failure'] as const)(
  'T2 zero dispatch with %s returns SDK success with an L4 result',
  mode => exercise({
    async before(runtime) {
      if (mode === 'no session') await runtime.secureStorage.removeItem(signOutSessionKey);
      if (mode === 'tracked read failure') runtime.rawStorage.rejectNext('get', signOutSessionKey, 'before');
      if (mode === 'shape failure') await runtime.secureStorage.setItem(signOutSessionKey, '{"access_token":null}');
    },
    async assert({ tap, sdkResults, sent, host, writes }) {
      tap();
      await tick();
      expect(sdkResults).toEqual(['null']);
      expect(sent()).toEqual([]);
      const finish = host.snapshot().outcome;
      expect(finish).toMatchObject({ kind: 'signout' });
      expect(writes()).toEqual([provisional, unconfirmed]);
    },
    fresh: (runtime, f) => freshResult(runtime, f, unconfirmed),
  }),
);

test.each(['dual dispatch', 'mismatched URL', 'redirected response', 'unrelated 204'] as const)(
  'T18 observer fixture %s reaches L4',
  mode => exercise({
    sdk(client, installed) {
      if (mode === 'dual dispatch') return async args => {
        await client.admin.signOut('fixture-extra-token', 'local');
        return installed(args);
      };
      return installed;
    },
    async before(runtime, f) {
      if (mode === 'unrelated 204') {
        await runtime.secureStorage.removeItem(signOutSessionKey);
        return;
      }
      f.server.respond('POST', logout, () => Object.defineProperties(reply204(), {
        redirected: { value: mode === 'redirected response' },
        url: { value: mode === 'mismatched URL' ? logout + '&other=true' : logout },
      }));
    },
    async assert({ tap, sdkResults, runtime, sent, writes }) {
      const { AuthClient } = require('@supabase/supabase-js') as typeof import('@supabase/supabase-js');
      const other = new AuthClient({ url: signOutBaseUrl + '/auth/v1', storageKey: 'unrelated-fixture', persistSession: false, autoRefreshToken: false });
      tap();
      if (mode === 'unrelated 204') await other.admin.signOut('fixture-other-token', 'local');
      await tick();
      expect(sdkResults).toEqual(['null']);
      expect(sent()).toHaveLength(mode === 'dual dispatch' ? 2 : 1);
      expect(writes()).toEqual([provisional, unconfirmed]);
      expect(runtime.observations.reloads).toHaveLength(1);
    },
    fresh: (runtime, f) => freshResult(runtime, f, unconfirmed),
  }),
);

test('T18 a second dispatch held at SDK settlement still reaches L4', () => {
  let dispatchSecond!: () => void;
  return exercise({
    sdk: (_client, installed) => async options => {
      const result = await installed(options);
      dispatchSecond();
      return result;
    },
    async assert({ tap, client, runtime, writes, sent }) {
      let held: ReturnType<Runtime['transport']['hold']> | undefined;
      dispatchSecond = () => {
        held = runtime.transport.hold('POST', logout);
        void client.admin.signOut('fixture-extra-token', 'local');
      };
      tap();
      await tick();
      expect(sent()).toHaveLength(2);
      const observed = supabase().logoutObserver.result(client);
      expect(observed.dispatches).toBe(2);
      expect(observed.responses).toHaveLength(1);
      expect(writes()).toEqual([provisional, unconfirmed]);
      held?.release(reply204());
      await tick();
      expect(supabase().logoutObserver.result(client)).toBe(observed);
    },
    fresh: (runtime, fixtures) => freshResult(runtime, fixtures, unconfirmed),
  });
});

test('T2 an observed 204 with an SDK error stays L4', () =>
  exercise({
    sdk: (_client, installed) => async options => {
      const { AuthApiError } = require('@supabase/supabase-js') as typeof import('@supabase/supabase-js');
      await installed(options);
      return { error: new AuthApiError('fixture SDK failure', 500, undefined) };
    },
    async assert({ tap, client, sdkResults, writes }) {
      tap();
      await tick();
      expect(supabase().logoutObserver.result(client).responses).toEqual([expect.objectContaining({ status: 204 })]);
      expect(sdkResults).toEqual(['AuthApiError']);
      expect(writes()).toEqual([provisional, unconfirmed]);
    },
    fresh: (runtime, f) => freshResult(runtime, f, unconfirmed),
  }));

test('T2/T4 a held 204 crossing 8 seconds cannot upgrade the verdict', () =>
  exercise({
    async assert({ tap, runtime, sdkResults, sent, writes, trace }) {
      const held = runtime.transport.hold('POST', logout);
      tap();
      await tick();
      expect(sent()).toHaveLength(1);
      expect(trace).not.toContain('close');
      await tick(8_000);
      expect(sdkResults).toEqual([]);
      expect(trace.filter(event => event === 'close')).toHaveLength(1);
      expect(writes()).toEqual([provisional, unconfirmed]);
      held.release(reply204());
      await tick();
      expect(sdkResults).toEqual(['null']);
      expect(trace.filter(event => event === 'close')).toHaveLength(1);
      expect(writes()).not.toContain(confirmed);
      expect(runtime.observations.reloads).toHaveLength(1);
    },
    fresh: (runtime, f) => freshResult(runtime, f, unconfirmed),
  }));

test('T4 an overdue SDK settlement closes the observer before consulting any result', () => {
  let offset = 0;
  let resolveSdk!: (result: { error: null }) => void;
  return exercise({
    scheduler: {
      now: () => Date.now() + offset,
      setTimeout: (callback, delay) => setTimeout(callback, delay),
      clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    sdk: (_client, installed) => async options => {
      await installed(options);
      return new Promise(resolve => { resolveSdk = resolve; });
    },
    async assert({ tap, trace, sent, writes }) {
      tap();
      await tick();
      expect(sent()).toHaveLength(1);
      expect(trace).not.toContain('close');
      offset = 8_000;
      resolveSdk({ error: null });
      await tick();
      expect(trace.filter(event => event === 'close')).toHaveLength(1);
      expect(trace).not.toContain('observation');
      expect(writes()).toEqual([provisional, unconfirmed]);
    },
  });
});

test('T3 expired session refresh offline never dispatches logout and hands off L4', () =>
  exercise({
    async before(runtime, f) {
      await runtime.secureStorage.setItem(signOutSessionKey, sessionJson({ expires_at: expiredAt() }));
      f.server.respond('POST', refresh, () => { throw new TypeError('fixture offline refresh'); });
    },
    async assert({ tap, sent, writes, runtime }) {
      tap();
      await tick(8_001);
      expect(runtime.observations.requests).toContainEqual(expect.objectContaining({ url: refresh }));
      expect(sent()).toEqual([]);
      expect(writes()).toEqual([provisional, unconfirmed]);
    },
    fresh: (runtime, f) => freshResult(runtime, f, unconfirmed),
  }));

test.each(['cleanup', 'provisional write', 'final write', 'queued read', 'reload'] as const)(
  'T4 hold %s through the original 15-second Welcome deadline',
  location => {
    let releaseReload!: () => void;
    let holdCleanup: (() => void) | undefined;
    const pending = new Promise<void>(resolve => { releaseReload = resolve; });
    return exercise({
      reload: location === 'reload' ? () => pending : undefined,
      finish(host, ticket) {
        holdCleanup?.();
        return host.finishSignOut(ticket);
      },
      async assert({ runtime, tap, run, trace }) {
        if (location === 'provisional write') runtime.markerFile.hold('write');
        if (location === 'cleanup') {
          holdCleanup = () => { runtime.rawStorage.hold('delete', signOutSessionKey + '-user'); };
        }
        if (location === 'queued read') runtime.markerFile.hold('text');
        tap();
        if (location === 'final write') {
          // The provisional write has entered the queue before the held SDK response resumes.
          const sdkHold = runtime.transport.hold('POST', logout);
          await tick();
          runtime.markerFile.hold('write');
          sdkHold.release(reply204());
        }
        await tick();
        const boundary = {
          cleanup: 'retire',
          'provisional write': 'retire',
          'final write': 'enqueue ' + confirmed,
          'queued read': 'ordered read',
          reload: 'reload signout',
        } as const;
        expect(trace).toContain(boundary[location]);
        if (location !== 'reload') expect(trace).not.toContain('reload signout');
        await tick(14_999);
        expect(run.getSnapshot()).toMatchObject({ display: 'W1', busy: true });
        expect(runtime.host.beginAttempt({ token: 'fixture' })).toBeNull();
        await tick(1);
        expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: true });
        releaseReload();
      },
    });
  },
);

test('T4 PG22 marker timeout at 16.9 seconds waits for physical write and read before one handoff', () =>
  exercise({
    async assert({ runtime, tap, run, trace }) {
      const cleanup = runtime.rawStorage.hold('delete', signOutSessionKey + '-user');
      tap();
      await tick(14_900);
      expect(trace).toContain('retire');
      const write = runtime.markerFile.hold('write');
      const read = runtime.markerFile.hold('text');
      cleanup.release();
      await tick(100);
      expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: true });
      await tick(1_899);
      expect(trace).not.toContain('ordered read');
      await tick(1);
      expect(trace).toContain('ordered read');
      expect(runtime.observations.reloads).toEqual([]);
      write.release();
      await tick();
      expect(trace).toContain('ordered read');
      expect(runtime.observations.reloads).toEqual([]);
      read.release();
      await tick();
      expect(runtime.observations.reloads).toHaveLength(1);
    },
  }));

test('T4 early incomplete cleanup with a verified conservative marker hands off immediately', () =>
  exercise({
    sdk: () => async () => { throw new Error('fixture SDK failure'); },
    before(runtime) { runtime.rawStorage.rejectNext('delete', signOutSessionKey + '-user', 'before'); },
    async assert({ tap, trace, runtime }) {
      const started = Date.now();
      tap();
      await tick();
      expect(trace).toContain('drain incomplete');
      expect(runtime.observations.reloads).toHaveLength(1);
      expect(runtime.observations.reloads[0] - started).toBeLessThan(15_000);
    },
    fresh: (runtime, f) => freshResult(runtime, f, unconfirmed),
  }));

test.each(['unsafe read', 'native clear failure', 'missing iOS method'] as const)(
  'T4 early %s gives enabled V1, then a claim is busy before 15 seconds',
  fault => {
    let clearFails = true;
    return exercise({
      marker: marker => ({
        ...marker,
        readAfterWrites: () => fault === 'unsafe read' && clearFails ? Promise.resolve(neutral) : marker.readAfterWrites(),
      }),
      clearNative: fault === 'native clear failure' ? () => {
        if (clearFails) throw Error('fixture native clear failure');
      } : undefined,
      async assert({ tap, runtime, run }) {
        const modules = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo.modules;
        const original = modules.ExpoLinking;
        if (fault === 'missing iOS method') modules.ExpoLinking = {};
        try {
          const t0 = Date.now();
          tap();
          await tick();
          expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: false });
          expect(Date.now() - t0).toBeLessThan(15_000);
          expect(runtime.observations.reloads).toEqual([]);
          clearFails = false;
          modules.ExpoLinking = original;
          const { id, cycle } = run.getSnapshot()!;
          run.retry(id, cycle);
          expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: true });
        } finally { modules.ExpoLinking = original; }
      },
    });
  },
);

const compoundCases = ['reject final', 'hold then reject final', 'hold then commit final', 'erase on failure',
  'partial overwrite on failure', 'stale confirmed', 'provisional rejects', 'neutral read'] as const;
const compoundFailures = ['SDK', 'shape'] as const;
test.each(compoundCases.flatMap(fault => compoundFailures.map(failure => [fault, failure] as const)))(
  'T2 G51 %s with %s failure stays conservative',
  compoundFault,
);

async function compoundFault(
  fault: 'reject final' | 'hold then reject final' | 'hold then commit final' | 'erase on failure'
    | 'partial overwrite on failure' | 'stale confirmed' | 'provisional rejects' | 'neutral read',
  failure: 'SDK' | 'shape',
) {
  const unsafe = ['erase on failure', 'partial overwrite on failure', 'stale confirmed', 'neutral read'].includes(fault);
  let final: ReturnType<Runtime['markerFile']['hold']> | undefined;
  let damage = true;
  let fixtures: Context['f'];
  await exercise({
    async before(runtime, f) {
      fixtures = f;
      if (failure === 'shape') await runtime.secureStorage.setItem(signOutSessionKey, '[]');
      else f.server.respond('POST', logout, () => new Response(null, { status: 500 }));
    },
    marker: marker => ({
      ...marker,
      write(value) {
        if (value === provisional && fault === 'provisional rejects') return Promise.reject(Error('fixture provisional failure'));
        if (value === unconfirmed && damage && ['erase on failure', 'partial overwrite on failure', 'stale confirmed'].includes(fault)) {
          // Order the simulated failed native write behind the provisional write.
          return marker.idle().then(() => {
            fixtures.markerBytes = fault === 'erase on failure' ? null : bytes(fault === 'stale confirmed' ? confirmed : 'partial');
            throw Error('fixture final write damaged bytes');
          });
        }
        return marker.write(value);
      },
      readAfterWrites() {
        if (fault === 'neutral read' && damage) return marker.write(neutral).then(() => marker.readAfterWrites());
        return marker.readAfterWrites();
      },
    }),
    async assert({ tap, runtime, run, writes }) {
      // Claim a physical write after the provisional write has finished.
      if (fault.includes(' final')) {
        if (failure === 'SDK') {
          const sdk = runtime.transport.hold('POST', logout);
          tap();
          await tick();
          final = runtime.markerFile.hold('write');
          sdk.release(new Response(null, { status: 500 }));
        } else {
          const provisionalWrite = runtime.markerFile.hold('write');
          tap();
          await tick();
          final = runtime.markerFile.hold('write');
          provisionalWrite.release();
        }
      } else {
        tap();
      }
      await tick();
      expect(writes()).toEqual([provisional, unconfirmed]);
      if (fault.startsWith('hold')) {
        await tick(2_001);
        expect(runtime.observations.reloads).toEqual([]);
      }
      if (fault === 'hold then commit final') final?.release();
      else final?.reject('before');
      await tick();
      expect(runtime.observations.reloads).toHaveLength(unsafe ? 0 : 1);
      if (unsafe) {
        expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: false });
        damage = false;
        const { id, cycle } = run.getSnapshot()!;
        run.retry(id, cycle);
        await tick();
        expect(runtime.observations.reloads).toHaveLength(1);
        expect(writes()).not.toContain(confirmed);
      }
    },
    fresh: (runtime, f) => freshResult(runtime, f,
      fault === 'reject final' || fault === 'hold then reject final' ? provisional : unconfirmed),
  });
}

test('T2 G51 physical neutral read-back after SDK success leaves enabled V1 and zero reloads', () =>
  exercise({
    marker: marker => ({
      ...marker,
      readAfterWrites: () => marker.write(neutral).then(() => marker.readAfterWrites()),
    }),
    async assert({ tap, runtime, run, sdkResults }) {
      tap();
      await tick();
      expect(sdkResults).toEqual(['null']);
      expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: false });
      expect(runtime.observations.reloads).toEqual([]);
    },
  }));

test('T9 a synchronous provisional enqueue throw still invokes the SDK exactly once', () =>
  exercise({
    marker: marker => ({
      ...marker,
      write(value) {
        if (value === provisional) throw Error('fixture pre-enqueue failure');
        return marker.write(value);
      },
    }),
    async assert({ tap, trace, sdkResults, writes }) {
      tap();
      await tick();
      expect(trace.filter(event => event === 'SDK')).toHaveLength(1);
      expect(sdkResults).toEqual(['null']);
      expect(writes()).toEqual([provisional, confirmed]);
    },
    fresh: (runtime, f) => freshResult(runtime, f, confirmed),
  }));

test('T9 observes provisional rejection while the SDK is still pending', () => {
  let provisionalWrite: Promise<void>;
  return exercise({
    before(runtime) { runtime.transport.hold('POST', logout); },
    marker: marker => ({
      ...marker,
      write(value) {
        if (value !== provisional) return marker.write(value);
        provisionalWrite = Promise.reject(Error('fixture provisional rejection'));
        jest.spyOn(provisionalWrite, 'catch');
        return provisionalWrite;
      },
    }),
    async assert({ tap, trace }) {
      tap();
      await tick();
      expect(trace).not.toContain('close');
      expect(provisionalWrite.catch).toHaveBeenCalledTimes(1);
    },
  });
});

test('T9 a synchronous final enqueue throw reads back the provisional marker', () =>
  exercise({
    marker: marker => ({
      ...marker,
      write(value) {
        if (value !== provisional) throw Error('fixture final enqueue failure');
        return marker.write(value);
      },
    }),
    async assert({ tap, trace, runtime }) {
      tap();
      await tick();
      expect(trace).toContain('ordered read');
      expect(runtime.observations.reloads).toHaveLength(1);
    },
    fresh: (runtime, f) => freshResult(runtime, f, provisional),
  }));

test.each(['synchronous SDK throw', 'SDK rejection', 'late SDK rejection', 'physical marker read rejection'] as const)(
  'T9 %s is observed and leaves the specified result',
  failure => {
    let rejectSdk!: (error: Error) => void;
    return exercise({
      sdk(_client, call) {
        if (failure === 'synchronous SDK throw') return () => { throw Error('fixture SDK throw'); };
        if (failure === 'SDK rejection') return async () => { throw Error('fixture SDK rejection'); };
        if (failure === 'late SDK rejection') return () => new Promise((_resolve, reject) => { rejectSdk = reject; });
        return call;
      },
      async assert({ tap, writes, run, runtime, trace, sdkResults }) {
        if (failure === 'physical marker read rejection') runtime.markerFile.rejectNext('text', 'before');
        tap();
        if (failure === 'synchronous SDK throw') expect(trace).toContain('close');
        await tick();
        expect(trace.filter(event => event === 'SDK')).toHaveLength(1);
        if (failure === 'SDK rejection') {
          expect(trace.filter(event => event === 'close')).toHaveLength(1);
          expect(sdkResults).toEqual(['rejected']);
        }
        if (failure === 'late SDK rejection') {
          await tick(8_000);
          rejectSdk(Error('fixture late SDK rejection'));
          await tick();
          expect(sdkResults).toEqual(['rejected']);
        }
        if (failure === 'physical marker read rejection') {
          expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: false });
          expect(runtime.observations.reloads).toEqual([]);
        } else {
          expect(writes()).toEqual([provisional, unconfirmed]);
          expect(runtime.observations.reloads).toHaveLength(1);
        }
      },
    });
  },
);

test('T9 a rejected reload stays reloading after one native clear and trigger', () =>
  exercise({
    reload: async () => { throw Error('fixture reload rejection'); },
    async assert({ tap, trace, run }) {
      tap();
      await tick();
      expect(trace.slice(-2)).toEqual(['native clear', 'reload signout']);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reloading', display: 'W1', busy: true });
    },
  }));

test('T9 an internal cleanup error still waits for a held forwarded write before reloading', () => {
  let failArm = false;
  let held!: ReturnType<Runtime['rawStorage']['hold']>;
  let forwarded: Promise<void> | void;
  const aux = signOutSessionKey + '-user';
  return exercise({
    clock: clock => ({
      ...clock,
      setTimeout(callback, ms) {
        if (failArm && ms === 15_000) {
          failArm = false;
          throw Error('fixture cleanup clock registration fault');
        }
        return clock.setTimeout(callback, ms);
      },
    }),
    sdk: (client, call) => async options => {
      const result = await call(options);
      forwarded = tracked(client).setItem(aux, 'fixture-forwarded');
      return result;
    },
    async assert({ runtime, tap, trace }) {
      failArm = true;
      held = runtime.rawStorage.hold('set', aux + '.chunk.0.0');
      tap();
      await tick();
      expect(trace).toContain('retire');
      expect(runtime.observations.storage).toContainEqual(expect.objectContaining({ op: 'set', key: aux + '.chunk.0.0' }));
      expect(trace).not.toContain('drain incomplete');
      expect(runtime.observations.reloads).toEqual([]);
      held.release();
      await forwarded;
      await tick();
      expect(trace).toContain('drain incomplete');
      expect(runtime.observations.reloads).toHaveLength(1);
    },
  });
});

test('T18/PG24 a tracked read fault during physical drain downgrades a tentative 204', () => {
  let read: Promise<string | null> | undefined;
  const aux = signOutSessionKey + '-user';
  return exercise({
    sdk: (client, call) => async options => {
      const result = await call(options);
      read = tracked(client).getItem(aux);
      return result;
    },
    async assert({ runtime, tap, writes, trace, sdkResults }) {
      const sdk = runtime.transport.hold('POST', logout);
      tap();
      await tick();
      expect(trace).toContain('SDK');
      // Hold the SDK's remove path upstream, then hold the subsequent forwarded read.
      const removed = runtime.rawStorage.hold('delete', aux);
      sdk.release(reply204());
      await tick();
      const pending = runtime.rawStorage.hold('get', aux);
      removed.release();
      await tick();
      expect(sdkResults).toEqual(['null']);
      expect(trace).toContain('retire');
      expect(trace).not.toContain('drain clean');
      expect(writes()).toEqual([provisional]);
      pending.reject('before');
      await read;
      await tick();
      expect(writes()).toEqual([provisional, unconfirmed]);
      expect(writes()).not.toContain(confirmed);
    },
    fresh: (runtime, f) => freshResult(runtime, f, unconfirmed),
  });
});

test('T20 seq:0 resubmissions on macrotasks yield only one positive retirement', () => {
  let refusals = 2;
  return exercise({
    finish: (host, ticket) => refusals-- > 0 ? refused() : host.finishSignOut(ticket),
    async assert({ tap, results, runtime, trace }) {
      tap();
      await tick();
      expect(results.map(result => result.seq)).toEqual([0]);
      expect(trace).not.toContain('reload signout');
      expect(runtime.observations.hostCalls).not.toContain('cleanup');
      await tick(1);
      expect(results.map(result => result.seq)).toEqual([0, 0]);
      await tick(1);
      assertRetirement(results, 1);
      await tick(15_000);
      expect(results).toHaveLength(3);
      expect(trace).toContain('drain clean');
    },
  });
});

test('T20/T21(e) permanent finish refusal stops at D_total and each current press calls finish once', () =>
  exercise({
    finish: () => refused(),
    async assert({ tap, results, run, trace, runtime }) {
      tap();
      await tick(14_999);
      expect(results.length).toBeGreaterThan(1);
      assertRetirement(results, 0);
      expect(run.getSnapshot()).toMatchObject({ display: 'W1', busy: true });
      await tick(1);
      expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: false });
      expect(runtime.observations.hostCalls).not.toContain('cleanup');
      expect(trace).not.toContain('reload signout');
      const before = results.length;
      await tick(100);
      expect(results).toHaveLength(before);
      const { id, cycle } = run.getSnapshot()!;
      run.retry(id, cycle);
      run.retry(id, cycle);
      await tick(100);
      expect(results).toHaveLength(before + 1);
      assertRetirement(results, 0);
    },
  }));

test('T20 disposed real host returns seq:0 and explicit disposeRun prevents resubmission and leaks', () => {
  const f = createSignOutFixtures();
  f.server.respond('POST', logout, reply204);
  const results: Result[] = [];
  return withSignOutRuntimes(f, {
    async first(runtime) {
      await runtime.seedSignedIn();
      await startHost(runtime);
      const { signOutRun, disposeRun } = moduleOfRun();
      const update = jest.fn();
      signOutRun.subscribe(update);
      signOutRun.start(runtime.host.ownerHandle()!);
      await tick();
      expect(results.map(result => result.seq)).toEqual([0]);
      assertRetirement(results, 0);
      expect(runtime.observations.hostCalls).not.toContain('cleanup');
      expect(runtime.observations.reloads).toEqual([]);

      runtime.host.dispose();
      disposeRun();
      const updates = update.mock.calls.length;
      const baseline = runtime.activity();
      await tick(30_000);
      await runtime.emitAppState('active');
      expect(runtime.activity()).toEqual(baseline);
      expect(update).toHaveBeenCalledTimes(updates);
      expect(signOutRun.getSnapshot()).toBeNull();
      const removals = runtime.observations.listeners.filter(event => event.action === 'remove');
      expect(runtime.observations.listeners.filter(event => event.action === 'add' &&
        !removals.some(removal => removal.id === event.id))).toEqual([]);
      expect(results).toHaveLength(1);
    },
    async afterFirst(runtime) {
      expect(runtime.leakedAtDispose()).toEqual([]);
      expect(results).toHaveLength(1);
    },
    async second() {},
  }, {
    appState: 'background',
    disposeRun: () => moduleOfRun().disposeRun(),
    hostFactory(create, deps) {
      const host = create(deps);
      return {
        ...host,
        finishSignOut(ticket) {
          host.dispose();
          const request = host.finishSignOut(ticket);
          results.push(request);
          return request;
        },
      };
    },
  });
});

test('PG26/PG39 a second positive result of the real host fails the once-only assertion', () =>
  exercise({
    async assert({ host, owner, trace }) {
      // Use the real host's idempotent result as the mutation fixture. Repeating
      // the call is still a regression even when the same positive seq comes back.
      expect(host.sessionStatus(owner)).toBe('ok');
      const ticket = host.beginSignOut({ id: 'mutant', kind: 'signout', phase: 'running' })!;
      const first = host.finishSignOut(ticket);
      expect(first.seq).toBeGreaterThan(0);
      expect(() => assertRetirement([first, host.finishSignOut(ticket)], 1)).toThrow();
      assertRetirement([refused(), refused(), first], 1);
      await first.result;
      expect(trace.filter(event => event === 'retire')).toHaveLength(2);
    },
  }));

test('T21(g) a rejected marker read changes busy V1 to enabled V1 without a host update', () =>
  exercise({
    async assert({ runtime, tap, run, host, trace }) {
      const read = runtime.markerFile.hold('text');
      const updates = jest.fn();
      run.subscribe(updates);
      tap();
      await tick(15_000);
      expect(trace).toContain('ordered read');
      expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: true });
      const snapshot = host.snapshot();
      const count = updates.mock.calls.length;
      read.reject('before');
      await tick();
      expect(host.snapshot()).toBe(snapshot);
      expect(run.getSnapshot()).toMatchObject({ display: 'V1', busy: false });
      expect(updates).toHaveBeenCalledTimes(count + 1);
    },
  }));

test.each(['empty store', 'retained token and fresh retry'] as const)(
  'T10 %s limits network work to the ticket and one optional revocation per startup generation',
  mode => exercise({
    before(runtime) {
      if (mode === 'retained token and fresh retry') {
        // Fail both the SDK removal and the host drain's main-key removal.
        runtime.rawStorage.rejectNext('delete', signOutSessionKey, 'before');
        runtime.rawStorage.rejectNext('delete', signOutSessionKey, 'before');
      }
    },
    async assert({ runtime, tap, sent, host, client, f }) {
      const adminSignOut = jest.spyOn(client.admin, 'signOut');
      const dataCalls = runtime.observations.hostCalls.length;
      const mark = runtime.observations.requests.length;
      tap();
      await tick();
      expect(runtime.observations.requests.slice(mark).map(({ method, url }) => ({ method, url }))).toEqual([
        { method: 'POST', url: logout },
      ]);
      expect(adminSignOut).toHaveBeenCalledTimes(1);
      expect(runtime.observations.hostCalls.slice(dataCalls)).not.toContain('dataClient');
      expect(sent()).toHaveLength(1);
      expect(host.canAdmit()).toBe(false);
      expect(runtime.observations.reloads).toHaveLength(1);
      if (mode === 'retained token and fresh retry') {
        expect(f.rawStore.has(signOutSessionKey)).toBe(true);
        expect(await runtime.secureStorage.getItem(signOutSessionKey)).not.toBeNull();
      }
    },
    startupDelete: mode === 'retained token and fresh retry' ? signOutSessionKey : undefined,
    async fresh(runtime, f) {
      const count = () => runtime.observations.requests.filter(({ url }) => url === logout).length;
      const result = await startHost(runtime);
      if (mode === 'empty store') {
        expect(result.state).toBe('signedOut');
        expect(count()).toBe(0);
      } else {
        expect(result.state).toBe('startFailed');
        expect(count()).toBe(1);
        expect(f.rawStore.has(signOutSessionKey)).toBe(true);
        await runtime.host.restart();
        expect(count()).toBe(2);
        expect(runtime.host.snapshot().state).toBe('signedOut');
        expect(f.rawStore.size).toBe(0);
      }
    },
  }),
);

test.each(['ios', 'android'] as const)('5.2 %s clears its native delivery and throws when the method is unavailable', platform => {
  const f = createSignOutFixtures();
  return withSignOutRuntimes(f, {
    async first(runtime) {
      const native = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo.modules;
      f.links.iosRegistry = 'tawsila://r/CODE1234';
      f.links.androidReceipt = { deliveryId: 'ride-delivery', uri: 'tawsila://r/CODE1234' };
      const clear = (runtime.pendingRide as { clearNativeRideDelivery?: () => void }).clearNativeRideDelivery;
      clear?.();
      expect(runtime.observations.nativeLinks).toEqual([platform === 'ios' ? 'expo:clearInitialURL' : 'android:clear']);
      expect(f.links.iosRegistry === null).toBe(platform === 'ios');
      expect(f.links.androidReceipt === null).toBe(platform === 'android');
      const name = platform === 'ios' ? 'ExpoLinking' : 'RideLinkIntake';
      const installed = native[name];
      try {
        native[name] = {};
        expect(() => clear?.()).toThrow(/unavailable/);
      } finally { native[name] = installed; }
    },
    async second() {},
  }, { platform });
});

function v1Press(run: Context['run']) {
  const { id, cycle } = run.getSnapshot()!;
  return () => run.retry(id, cycle);
}

function assertTicketOnce({ tickets, results, trace }: Context) {
  expect(tickets).toHaveLength(1);
  assertRetirement(results, 1);
  expect(trace.filter(event => event === 'SDK')).toHaveLength(1);
}

function handoffEvents(trace: string[]) {
  return trace.filter(event => event === 'native clear' || event === 'reload signout');
}

async function exhaustReloads({ tap, runtime }: Context) {
  tap();
  await tick(22_000);
  return runtime.observations.reloads;
}

test.each(['resolves without replacement', 'rejects with MissingActivity'] as const)(
  '6.1 T4 reload %s and stays reloading through the first watchdog trigger',
  outcome => exercise({
    appState: 'active',
    reload: outcome === 'rejects with MissingActivity' ? async () => { throw Error('MissingActivity'); } : undefined,
    async assert(context) {
      const { tap, trace, run, host, cleanupTags } = context;
      tap();
      await tick();
      expect(run.getSnapshot()).toMatchObject({ phase: 'reloading', display: 'W1', busy: true });
      expect(handoffEvents(trace)).toEqual(['native clear', 'reload signout']);
      await tick(1_999);
      expect(handoffEvents(trace)).toHaveLength(2);
      await tick(1);
      expect(handoffEvents(trace)).toEqual(['native clear', 'reload signout', 'native clear', 'reload signout']);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reloading', display: 'W1', busy: true });
      expect(host.canAdmit()).toBe(false);
      expect(cleanupTags).toEqual([]);
      assertTicketOnce(context);
    },
  }),
);

test('6.1 T7/T21(f) exact foreground cadence ends at six automatic triggers and enables V1', () =>
  exercise({
    appState: 'active',
    async assert(context) {
      const { tap, runtime, trace, run, cleanupTags } = context;
      const t0 = Date.now();
      tap();
      await tick();
      const triggers = runtime.observations.reloads;
      expect(triggers).toHaveLength(1);
      for (const [wait, count] of [[2_000, 2], [5_000, 3], [5_000, 4]]) {
        await tick(wait - 1);
        expect(triggers).toHaveLength(count - 1);
        await tick(1);
        expect(triggers).toHaveLength(count);
      }
      await tick(3_000);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reloading', display: 'V1', busy: true });
      v1Press(run)();
      expect(triggers).toHaveLength(4);
      await tick(1_999);
      expect(triggers).toHaveLength(4);
      await tick(1);
      expect(triggers).toHaveLength(5);
      await tick(4_999);
      expect(triggers).toHaveLength(5);
      await tick(1);
      expect(triggers).toHaveLength(6);
      await tick(5_000);
      expect(triggers).toHaveLength(6);
      expect(triggers.map(at => at - t0)).toEqual([0, 2_000, 7_000, 12_000, 17_000, 22_000]);
      expect(handoffEvents(trace)).toEqual(Array.from({ length: 6 }, () => ['native clear', 'reload signout']).flat());
      expect(run.getSnapshot()).toMatchObject({ phase: 'reload-exhausted', display: 'V1', busy: false });
      await runtime.emitAppState('background');
      await runtime.emitAppState('active');
      expect(triggers).toHaveLength(6);
      expect(cleanupTags).toEqual([]);
      assertTicketOnce(context);
    },
  }));

test.each(['tick first', 'activation first'] as const)(
  '6.1 T7 %s coalesces an activation and watchdog tick before continuing the cadence',
  order => exercise({
    appState: 'active',
    async assert(context) {
      const { tap, runtime, run } = context;
      const triggers = runtime.observations.reloads;
      if (order === 'activation first') {
        setTimeout(() => {
          void runtime.emitAppState('background');
          void runtime.emitAppState('active');
        }, 2_000);
      }
      tap();
      await tick(2_000);
      expect(triggers).toHaveLength(2);
      if (order === 'tick first') {
        await runtime.emitAppState('background');
        await runtime.emitAppState('active');
        expect(triggers).toHaveLength(2);
      }
      await tick(4_999);
      expect(triggers).toHaveLength(2);
      await tick(1);
      expect(triggers).toHaveLength(3);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reloading', busy: true });
      assertTicketOnce(context);
    },
  }),
);

test('6.1 T7 background pauses automatic reloads and activation triggers one immediately', () =>
  exercise({
    async assert(context) {
      const { tap, runtime } = context;
      const triggers = runtime.observations.reloads;
      tap();
      await tick(17_000);
      expect(triggers).toHaveLength(1);
      await runtime.emitAppState('active');
      expect(triggers).toHaveLength(2);
      await runtime.emitAppState('active');
      expect(triggers).toHaveLength(2);
      await tick(4_999);
      expect(triggers).toHaveLength(2);
      await tick(1);
      expect(triggers).toHaveLength(3);
      await runtime.emitAppState('background');
      await tick(20_000);
      expect(triggers).toHaveLength(3);
      await runtime.emitAppState('active');
      expect(triggers).toHaveLength(4);
      assertTicketOnce(context);
    },
  }));

test('6.1 T7/P3-2 disposeRun clears the watchdog timer and subscription and invalidates retained sources', () => {
  const f = createSignOutFixtures();
  f.server.respond('POST', logout, reply204);
  const results: Result[] = [];
  const callbacks: (() => void)[] = [];
  let onState: ((state: AppStateStatus) => void) | undefined;
  return withSignOutRuntimes(f, {
    async first(runtime) {
      await runtime.seedSignedIn();
      await startHost(runtime);
      const { signOutRun } = moduleOfRun();
      const { AppState } = require('react-native') as typeof import('react-native');
      const add = AppState.addEventListener.bind(AppState);
      const stateSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation((event, listener) => {
        onState = listener;
        return add(event, listener);
      });
      const schedule = globalThis.setTimeout;
      const timerSpy = jest.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => {
        if (ms === 2_000) callbacks.push(() => callback(...args));
        return schedule(callback, ms, ...args);
      });
      try {
        expect(signOutRun.start(runtime.host.ownerHandle()!)).toBe('started');
        await tick();
      } finally {
        timerSpy.mockRestore();
        stateSpy.mockRestore();
      }
      expect(runtime.observations.reloads).toHaveLength(1);
      expect(onState).toBeDefined();
      expect(callbacks).toHaveLength(2);
      // The marker observation timer has settled. The 15 s display timer and one watchdog timer remain.
      expect(runtime.pendingTimers()).toHaveLength(2);
      assertRetirement(results, 1);
    },
    async afterFirst(runtime) {
      expect(runtime.leakedAtDispose()).toEqual([]);
      expect(runtime.leakedAppStateAtDispose()).toEqual([]);
      const before = runtime.activity();
      // Invoke the captured continuations directly, bypassing the fixture's dead-source checks.
      for (const callback of callbacks) callback();
      onState?.('background');
      onState?.('active');
      await tick(30_000);
      expect(runtime.activity()).toEqual(before);
    },
    async second() {},
  }, {
    appState: 'active',
    disposeRun: () => moduleOfRun().disposeRun(),
    hostFactory(createHost, deps) {
      const host = createHost(deps);
      return {
        ...host,
        finishSignOut(ticket) {
          const result = host.finishSignOut(ticket);
          results.push(result);
          return result;
        },
      };
    },
  });
});

test('6.1 T21(f)/PG10 two eligible reload-exhausted presses each clear and trigger once', () =>
  exercise({
    appState: 'active',
    async assert(context) {
      const { runtime, run, trace, writes, cleanupTags } = context;
      const triggers = await exhaustReloads(context);
      const autoEvents = handoffEvents(trace).length;
      const first = v1Press(run);
      first();
      first();
      expect(handoffEvents(trace).slice(autoEvents)).toEqual(['native clear', 'reload signout']);
      expect(triggers).toHaveLength(7);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reload-exhausted', display: 'V1', busy: true });
      const fromBusy = v1Press(run);
      await tick(1_999);
      fromBusy();
      expect(runtime.observations.reloads).toHaveLength(7);
      await tick(1);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reload-exhausted', display: 'V1', busy: false });
      first();
      fromBusy();
      expect(runtime.observations.reloads).toHaveLength(7);
      v1Press(run)();
      expect(runtime.observations.reloads).toHaveLength(8);
      await tick(20_000);
      await runtime.emitAppState('background');
      await runtime.emitAppState('active');
      expect(runtime.observations.reloads).toHaveLength(8);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reload-exhausted', display: 'V1', busy: false });
      expect(handoffEvents(trace).slice(12)).toEqual(['native clear', 'reload signout', 'native clear', 'reload signout']);
      expect(writes()).toEqual([provisional, confirmed]);
      expect(cleanupTags).toEqual([]);
      assertTicketOnce(context);
    },
  }));

test('6.1 T21(f) manual clear failure immediately releases the claim and stays reload-exhausted', () => {
  let failClear = false;
  return exercise({
    appState: 'active',
    clearNative() { if (failClear) throw Error('fixture manual clear failure'); },
    async assert(context) {
      const { runtime, run, trace, writes, cleanupTags } = context;
      const triggers = await exhaustReloads(context);
      const autoEvents = handoffEvents(trace).length;
      failClear = true;
      const failed = v1Press(run);
      failed();
      expect(handoffEvents(trace).slice(autoEvents)).toEqual(['native clear']);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reload-exhausted', display: 'V1', busy: false });
      expect(triggers).toHaveLength(6);
      failClear = false;
      failed();
      expect(runtime.observations.reloads).toHaveLength(6);
      v1Press(run)();
      expect(runtime.observations.reloads).toHaveLength(7);
      expect(handoffEvents(trace).slice(12)).toEqual(['native clear', 'native clear', 'reload signout']);
      await tick(20_000);
      expect(runtime.observations.reloads).toHaveLength(7);
      expect(writes()).toEqual([provisional, confirmed]);
      expect(cleanupTags).toEqual([]);
      assertTicketOnce(context);
    },
  });
});

const cleanupKey = signOutSessionKey + '-user';
const incompleteCleanup = {
  before(runtime: Runtime) { runtime.rawStorage.rejectNext('delete', cleanupKey, 'before'); },
  sdk: () => async () => { throw Error('fixture SDK failure before deletion'); },
};

test.each(['marker missing', 'clear failed'] as const)(
  '6.1 T16 double press after incomplete cleanup and %s submits one H5 and repeats only missing work',
  fault => {
    let clearFails = fault === 'clear failed';
    return exercise({
      ...incompleteCleanup,
      clearNative() { if (clearFails) throw Error('fixture initial clear failure'); },
      async assert(context) {
        const { tap, runtime, trace, run, writes, cleanupTags } = context;
        if (fault === 'marker missing') runtime.markerFile.rejectNext('text', 'before');
        tap();
        await tick();
        expect(trace).toContain('drain incomplete');
        expect(run.getSnapshot()).toMatchObject({ phase: 'stuck', display: 'V1', busy: false });
        clearFails = false;
        const { id } = run.getSnapshot()!;
        const press = v1Press(run);
        press();
        press();
        expect(cleanupTags).toEqual([{ kind: 'signout', run: id }]);
        await tick();
        expect(writes()).toEqual(fault === 'marker missing'
          ? [provisional, unconfirmed, unconfirmed] : [provisional, unconfirmed]);
        expect(trace.filter(event => event === 'ordered read')).toHaveLength(fault === 'marker missing' ? 2 : 1);
        expect(runtime.observations.reloads).toHaveLength(1);
        assertTicketOnce(context);
      },
    });
  },
);

test('6.1 T16 a physically held H5 stays busy after its host deadline without a parallel request', () =>
  exercise({
    ...incompleteCleanup,
    async assert(context) {
      const { tap, runtime, run, trace, host, cleanupTags } = context;
      runtime.markerFile.rejectNext('text', 'before');
      tap();
      await tick();
      expect(trace).toContain('drain incomplete');
      const { id } = run.getSnapshot()!;
      const hold = runtime.rawStorage.hold('delete', cleanupKey);
      const press = v1Press(run);
      press();
      expect(cleanupTags).toEqual([{ kind: 'signout', run: id }]);
      expect(host.snapshot().outcome).toMatchObject({ result: 'pending' });
      const busy = v1Press(run);
      await tick(16_000);
      expect(host.snapshot().outcome).toMatchObject({ result: 'incomplete' });
      expect(run.getSnapshot()).toMatchObject({ phase: 'running', display: 'V1', busy: true });
      press();
      busy();
      expect(cleanupTags).toEqual([{ kind: 'signout', run: id }]);
      expect(trace.filter(event => event === 'ordered read')).toHaveLength(1);
      expect(runtime.observations.reloads).toHaveLength(0);
      hold.release();
      await tick();
      expect(runtime.observations.reloads).toHaveLength(1);
      assertTicketOnce(context);
    },
  }));

test.each(['marker missing', 'clear failed'] as const)(
  '6.1 T16 clean cleanup and %s reuses cleanup and starts the watchdog after recovery',
  fault => {
    let clearFails = fault === 'clear failed';
    return exercise({
      appState: 'active',
      clearNative() { if (clearFails) throw Error('fixture initial clear failure'); },
      async assert(context) {
        const { tap, runtime, run, trace, writes, cleanupTags } = context;
        if (fault === 'marker missing') runtime.markerFile.rejectNext('text', 'before');
        tap();
        await tick();
        expect(trace).toContain('drain clean');
        expect(run.getSnapshot()).toMatchObject({ phase: 'stuck', display: 'V1', busy: false });
        clearFails = false;
        v1Press(run)();
        await tick();
        expect(runtime.observations.reloads).toHaveLength(1);
        expect(writes()).toEqual(fault === 'marker missing'
          ? [provisional, confirmed, confirmed] : [provisional, confirmed]);
        expect(trace.filter(event => event === 'ordered read')).toHaveLength(fault === 'marker missing' ? 2 : 1);
        await tick(2_000);
        expect(runtime.observations.reloads).toHaveLength(2);
        expect(cleanupTags).toEqual([]);
        assertTicketOnce(context);
      },
    });
  },
);

test('6.1 T16 an automatic clear failure stops the watchdog and a current V1 press retries only the handoff', () => {
  let failClear = false;
  return exercise({
    appState: 'active',
    clearNative() { if (failClear) throw Error('fixture watchdog clear failure'); },
    async assert(context) {
      const { tap, run, runtime, trace, cleanupTags, writes } = context;
      tap();
      await tick();
      failClear = true;
      await tick(2_000);
      expect(run.getSnapshot()).toMatchObject({ phase: 'stuck', display: 'V1', busy: false });
      await tick(30_000);
      expect(handoffEvents(trace)).toEqual(['native clear', 'reload signout', 'native clear']);
      expect(runtime.observations.reloads).toHaveLength(1);
      failClear = false;
      v1Press(run)();
      expect(runtime.observations.reloads).toHaveLength(2);
      expect(cleanupTags).toEqual([]);
      expect(writes()).toEqual([provisional, confirmed]);
      assertTicketOnce(context);
    },
  });
});

test('6.1 T16 an H5 throw returns to stuck and old callbacks stay inert across cycles and replacement', () => {
  let refuse = true;
  let stale: (() => void) | undefined;
  let last: (() => void) | undefined;
  let afterReplacement: (() => void) | undefined;
  return exercise({
    ...incompleteCleanup,
    cleanup(host, tag) {
      if (refuse) throw TypeError('fixture H5 refusal');
      return host.cleanup(tag);
    },
    async assert(context) {
      const { tap, runtime, run, cleanupTags, writes } = context;
      runtime.markerFile.rejectNext('text', 'before');
      tap();
      await tick();
      const { id } = run.getSnapshot()!;
      run.retry('different-run', run.getSnapshot()!.cycle);
      expect(cleanupTags).toEqual([]);
      stale = v1Press(run);
      stale();
      expect(run.getSnapshot()).toMatchObject({ phase: 'stuck', display: 'V1', busy: false });
      expect(cleanupTags).toEqual([{ kind: 'signout', run: id }]);
      expect(writes()).toEqual([provisional, unconfirmed]);
      expect(runtime.observations.reloads).toHaveLength(0);
      refuse = false;
      stale();
      expect(cleanupTags).toHaveLength(1);
      last = v1Press(run);
      last();
      stale();
      await tick();
      expect(cleanupTags).toEqual([{ kind: 'signout', run: id }, { kind: 'signout', run: id }]);
      expect(runtime.observations.reloads).toHaveLength(1);
      expect(run.getSnapshot()).toMatchObject({ phase: 'reloading', busy: true });
      stale();
      last();
      expect(cleanupTags).toHaveLength(2);
      afterReplacement = () => {
        stale?.();
        last?.();
        expect(cleanupTags).toHaveLength(2);
        assertTicketOnce(context);
      };
      assertTicketOnce(context);
    },
    async fresh(runtime) {
      expect((await startHost(runtime)).state).toBe('signedOut');
      afterReplacement?.();
      expect(runtime.observations.reloads).toHaveLength(0);
    },
  });
});
