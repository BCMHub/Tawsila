/* eslint-disable @typescript-eslint/no-require-imports -- Load React, routes and app modules in the active Jest isolate. */
import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import type { ExpoRootProps } from 'expo-router/build/ExpoRoot';
import type { AuthProvider, useAuth } from '../../features/auth/AuthProvider';
import type { AuthHost, AuthHostDeps } from '../../features/auth/host';

export const signOutBaseUrl = 'https://signout-fixture.example';
export const signOutSessionKey = 'sb-signout-fixture-auth-token';
export const signOutUserId = '10000000-0000-0000-0000-000000000001';
const verified = 'verified-v1';
const appDirectory = resolve(__dirname, '../../app');

type Receipt = { deliveryId: string; uri: string };
type NativeLinks = {
  iosRegistry: string | null;
  androidReceipt: Receipt | null;
  rnInitialURL: string | null;
  expoCache: string | null;
  events: EventEmitter;
};

type StorageOp = { op: 'get' | 'set' | 'delete'; key: string; value?: string };
type FileOp = { op: 'text' | 'write' | 'exists'; value?: string };
type Request = { method: string; url: string; input: Parameters<typeof fetch>[0]; init?: RequestInit };
type Reply = (request: Request) => Response | Promise<Response>;
type TimerHandle = number | NodeJS.Timeout;
type Timer = { handle: TimerHandle; kind: 'timeout' | 'interval'; action: 'add' | 'fire' | 'clear' };
type Listener = { id: number; source: string; action: 'add' | 'remove' };
type Observations = ReturnType<typeof createObservations>;

function createObservations() {
  return {
    storage: [] as StorageOp[],
    file: [] as FileOp[],
    requests: [] as Request[],
    timers: [] as Timer[],
    listeners: [] as Listener[],
    nativeLinks: [] as string[],
    initialRoutes: [] as (string | null | undefined)[],
    linkSubmissions: [] as { path: string; via: 'listener' | 'replace' }[],
    hostCalls: [] as (keyof AuthHost)[],
    navigation: [] as string[],
    reloads: [] as number[],
    reloadReasons: [] as (string | undefined)[],
  };
}

function requestKey(method: string, url: string) {
  return `${method.toUpperCase()} ${url}`;
}

export function createSignOutFixtures() {
  let deliveryId = 0;
  const links: NativeLinks = {
    iosRegistry: null, androidReceipt: null, rnInitialURL: null, expoCache: null, events: new EventEmitter(),
  };
  const routes = new Map<string, Reply>();
  const json = (body: unknown): Reply => () => Response.json(body);
  const respond = (method: string, url: string, reply: Reply) => { routes.set(requestKey(method, url), reply); };
  const accounts = new URLSearchParams({ select: 'profile_completed_at', user_id: `eq.${signOutUserId}` });
  respond('GET', `${signOutBaseUrl}/rest/v1/accounts?${accounts}`, json([{ profile_completed_at: '2026-11-01T00:00:00Z' }]));
  respond('GET', `${signOutBaseUrl}/rest/v1/profiles?select=role`, json([{ role: 'rider' }]));
  const pilotRoutes = new URLSearchParams({
    select: 'id,from:places!routes_place_a_id_fkey!inner(name),to:places!routes_place_b_id_fkey!inner(name)',
    active: 'eq.true', order: 'sort_order.asc,id.asc',
  });
  respond('GET', `${signOutBaseUrl}/rest/v1/routes?${pilotRoutes}`, json([
    { id: '10000000-0000-0000-0000-000000000002', from: { name: 'Maadi' }, to: { name: 'New Cairo' } },
  ]));
  respond('POST', `${signOutBaseUrl}/rest/v1/rpc/list_rides`, json([]));

  return {
    rawStore: new Map<string, string>(),
    markerBytes: null as Uint8Array | null,
    links,
    deliverView(uri: string, launch: 'external' | 'history' = 'external') {
      if (launch === 'history') return null;
      const receipt = { deliveryId: String(++deliveryId), uri };
      links.androidReceipt = receipt;
      links.events.emit('onReceiptAvailable');
      return receipt;
    },
    server: {
      respond,
      fetch(request: Request) {
        const reply = routes.get(requestKey(request.method, request.url));
        if (!reply) throw Error(`Unscripted transport: ${request.method} ${request.url}`);
        return reply(request);
      },
    },
    observations: { first: createObservations(), second: createObservations() },
  };
}

type Fixtures = ReturnType<typeof createSignOutFixtures>;
type Fault = { phase: 'before' | 'after'; error: unknown };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function createBoundary<Operation, Override = never>() {
  type Resolution = { fault?: Fault; override?: Override };
  const queued: { key: string; arrive(operation: Operation): Promise<Resolution> }[] = [];
  const unresolved = new Set<(resolution: Resolution) => void>();
  const releaseAll = () => {
    for (const finish of unresolved) finish({});
    queued.length = 0;
  };

  function hold(key: string) {
    const arrived = deferred<Operation>();
    const result = deferred<Resolution>();
    function finish(resolution: Resolution) {
      unresolved.delete(finish);
      result.resolve(resolution);
    }
    unresolved.add(finish);
    queued.push({ key, arrive(operation) { arrived.resolve(operation); return result.promise; } });
    return {
      arrived: arrived.promise,
      release: (override?: Override) => finish({ override }),
      reject: (phase: Fault['phase'], error: unknown = Error(`Fixture fault: ${key}`)) => finish({ fault: { phase, error } }),
    };
  }

  return {
    hold,
    rejectNext(key: string, phase: Fault['phase'], error?: unknown) { hold(key).reject(phase, error); },
    releaseAll,
    async invoke<T>(key: string, operation: Operation, perform: (override?: Override) => T | Promise<T>) {
      const index = queued.findIndex(entry => entry.key === key);
      const resolution = index < 0 ? {} : await queued.splice(index, 1)[0].arrive(operation);
      if (resolution.fault?.phase === 'before') throw resolution.fault.error;
      const value = await perform(resolution.override);
      if (resolution.fault?.phase === 'after') throw resolution.fault.error;
      return value;
    },
  };
}

function createIO(fixtures: Fixtures, observations: Observations) {
  const storage = createBoundary<StorageOp>();
  const file = createBoundary<FileOp>();
  const transport = createBoundary<Request, Response>();
  const storageKey = (op: StorageOp['op'], key: string) => `${op} ${key}`;

  function rawStorage<T>(call: StorageOp, perform: () => T) {
    observations.storage.push(call);
    return storage.invoke(storageKey(call.op, call.key), call, perform);
  }

  async function intercept(input: Request['input'], init?: RequestInit) {
    const request = typeof input === 'object' && 'method' in input ? input : undefined;
    const url = request?.url ?? String(input);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const call = { method, url, input, init };
    observations.requests.push(call);
    return transport.invoke(requestKey(method, url), call, override => override ?? fixtures.server.fetch(call));
  }

  return {
    store: {
      getItemAsync: (key: string) => rawStorage({ op: 'get', key }, () => fixtures.rawStore.get(key) ?? null),
      setItemAsync: (key: string, value: string) => rawStorage({ op: 'set', key, value }, () => { fixtures.rawStore.set(key, value); }),
      deleteItemAsync: (key: string) => rawStorage({ op: 'delete', key }, () => { fixtures.rawStore.delete(key); }),
    },
    File: class {
      get exists() {
        observations.file.push({ op: 'exists' });
        return fixtures.markerBytes !== null;
      }
      text() {
        const call = { op: 'text' } as const;
        observations.file.push(call);
        return file.invoke(call.op, call, () => {
          if (!fixtures.markerBytes) throw Error('Marker file is absent');
          return new TextDecoder().decode(fixtures.markerBytes);
        });
      }
      write(value: string) {
        const call = { op: 'write', value } as const;
        observations.file.push(call);
        return file.invoke(call.op, call, () => { fixtures.markerBytes = new TextEncoder().encode(value); });
      }
    },
    intercept,
    rawStorage: {
      hold: (op: StorageOp['op'], key: string) => storage.hold(storageKey(op, key)),
      rejectNext: (op: StorageOp['op'], key: string, phase: Fault['phase'], error?: unknown) =>
        storage.rejectNext(storageKey(op, key), phase, error),
    },
    markerFile: {
      hold: (op: 'text' | 'write') => file.hold(op),
      rejectNext: (op: 'text' | 'write', phase: Fault['phase'], error?: unknown) => file.rejectNext(op, phase, error),
    },
    transport: {
      hold: (method: string, url: string) => transport.hold(requestKey(method, url)),
    },
    releaseAll() {
      storage.releaseAll();
      file.releaseAll();
      transport.releaseAll();
    },
  };
}

function trackScheduler(isAlive: () => boolean, log: Timer[]) {
  const originals = { setTimeout, clearTimeout, setInterval, clearInterval };
  const pending = new Map<Timer['handle'], Timer['kind']>();

  function clear(handle: Timer['handle']) {
    const kind = pending.get(handle);
    if (!kind) return;
    pending.delete(handle);
    log.push({ action: 'clear', handle, kind });
  }

  function schedule(kind: Timer['kind'], callback: () => void, ms: number | undefined) {
    const install = kind === 'timeout' ? originals.setTimeout : originals.setInterval;
    const handle = install(() => {
      if (kind === 'timeout') pending.delete(handle);
      if (!isAlive()) return;
      log.push({ action: 'fire', handle, kind });
      callback();
    }, ms);
    log.push({ action: 'add', handle, kind });
    pending.set(handle, kind);
    return handle;
  }

  globalThis.setTimeout = Object.assign(
    (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      schedule('timeout', () => callback(...args), ms),
    originals.setTimeout,
  );
  globalThis.setInterval = Object.assign(
    (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      schedule('interval', () => callback(...args), ms),
    originals.setInterval,
  );
  globalThis.clearTimeout = (handle?: TimerHandle | string | null) => {
    if (handle != null && typeof handle !== 'string') clear(handle);
    originals.clearTimeout(handle ?? undefined);
  };
  globalThis.clearInterval = (handle?: TimerHandle | string | null) => {
    if (handle != null && typeof handle !== 'string') clear(handle);
    originals.clearInterval(handle ?? undefined);
  };

  return {
    pending: () => Array.from(pending.keys()),
    cancel() {
      for (const [handle, kind] of pending) {
        if (kind === 'timeout') originals.clearTimeout(handle);
        else originals.clearInterval(handle);
        clear(handle);
      }
    },
    restore() { Object.assign(globalThis, originals); },
  };
}

function createSources(fixtures: Fixtures, observations: Observations, isAlive: () => boolean, state: string, platform: 'ios' | 'android') {
  let id = 0;
  const added = (source: string) => {
    const listener = { id: ++id, source };
    observations.listeners.push({ ...listener, action: 'add' });
    return () => observations.listeners.push({ ...listener, action: 'remove' });
  };

  const removals = new Set<() => void>();
  const appEvents = new EventEmitter();
  function listen<T>(emitter: EventEmitter, event: string, listener: (value: T) => unknown, source: string) {
    const removed = added(source);
    const gated = (value: T) => isAlive() ? listener(value) : undefined;
    emitter.on(event, gated);
    function remove() {
      if (!removals.delete(remove)) return;
      emitter.off(event, gated);
      removed();
    }
    removals.add(remove);
    return { remove };
  }

  const links = fixtures.links;
  return {
    added,
    appState: {
      get currentState() { return state; },
      addEventListener: (event: 'change', listener: (next: string) => void) =>
        listen(appEvents, event, listener, 'appState'),
    },
    async emitAppState(next: string) {
      state = next;
      await Promise.all(appEvents.listeners('change').map(listener => listener(next)));
    },
    rnLinking: {
      async getInitialURL() { observations.nativeLinks.push('rn:getInitialURL'); return links.rnInitialURL; },
      addEventListener: (event: 'url', listener: (value: { url: string }) => void) =>
        listen(links.events, event, listener, 'rn:url'),
    },
    expoLinking: {
      getLinkingURL() {
        observations.nativeLinks.push('expo:getLinkingURL');
        return platform === 'ios' ? links.iosRegistry : links.expoCache;
      },
      clearInitialURL() {
        observations.nativeLinks.push('expo:clearInitialURL');
        if (platform === 'ios') links.iosRegistry = null;
        else links.expoCache = null;
      },
      addListener: (event: 'onURLReceived', listener: (value: { url: string }) => void) =>
        listen(links.events, event, listener, 'expo:onURLReceived'),
    },
    androidLinking: {
      take() {
        observations.nativeLinks.push('android:take');
        const receipt = links.androidReceipt;
        links.androidReceipt = null;
        return receipt;
      },
      clear() {
        observations.nativeLinks.push('android:clear');
        links.androidReceipt = null;
      },
      addListener: (event: 'onReceiptAvailable', listener: () => void) =>
        listen(links.events, event, listener, 'android:onReceiptAvailable'),
    },
    detach() { for (const remove of removals) remove(); },
  };
}

function observeHost(host: AuthHost, log: Observations['hostCalls'], added: (source: string) => () => void) {
  const methods = new Map<PropertyKey, (...args: unknown[]) => unknown>();
  const subscriptions = new Set<() => void>();
  // The production host is frozen. Use a separate target to preserve method identity and its live getters.
  return new Proxy({ ...host }, {
    get(_target, key) {
      const member = Reflect.get(host, key);
      if (typeof member !== 'function') return member;
      if (!methods.has(key)) {
        methods.set(key, (...args) => {
          log.push(key as keyof AuthHost);
          const result = Reflect.apply(member, host, args);
          if (key === 'dispose') {
            // The host clears its own listeners on disposal.
            for (const remove of subscriptions) remove();
          }
          if (key !== 'subscribe' && key !== 'onEvent' && key !== 'onOwnershipLost') return result;
          const removed = added(`host:${key}`);
          const markRemoved = () => { if (subscriptions.delete(markRemoved)) removed(); };
          subscriptions.add(markRemoved);
          return () => { (result as () => void)(); markRemoved(); };
        });
      }
      return methods.get(key);
    },
  });
}

type Sources = ReturnType<typeof createSources>;
type LinkSources = Pick<Sources, 'expoLinking' | 'androidLinking' | 'rnLinking'>;
const expoLinkingAdapter = resolve(require.resolve('expo-linking/package.json'), '../build/ExpoLinking.js');
type Options = {
  platform?: 'ios' | 'android';
  appState?: string;
  hostFactory?: (createHost: (deps: AuthHostDeps) => AuthHost, deps: AuthHostDeps) => AuthHost;
  providerFactory?: (Provider: typeof AuthProvider) => typeof AuthProvider;
  linkIntake?: (sources: LinkSources) => Omit<LinkSources, 'expoLinking'> & {
    expoLinking: Omit<LinkSources['expoLinking'], 'clearInitialURL'> & { clearInitialURL?: () => void };
  };
  traceLinks?: boolean;
  holdStack?: boolean;
  holdLinkListener?: boolean;
  beforeInitialRedirect?: () => void;
  disposeRun?: () => void | Promise<void>;
  reload?: () => Promise<void>;
};

function restoreValue<T extends object, Key extends keyof T>(object: T, key: Key, value: T[Key]) {
  const old = object[key];
  object[key] = value;
  return () => { if (old === undefined) delete object[key]; else object[key] = old; };
}

export function installIOSLinkEvents() {
  require('expo');
  const modules = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo.modules;
  const events = new EventEmitter();
  const restore = restoreValue(modules, 'ExpoLinking', {
    getLinkingURL: () => null,
    clearInitialURL: () => {},
    addListener(event: 'onURLReceived', listener: (value: { url: string }) => void) {
      events.on(event, listener);
      return { remove: () => { events.off(event, listener); } };
    },
  });
  return {
    deliver: (url: string) => { events.emit('onURLReceived', { url }); },
    restore,
  };
}

function createRuntime(fixtures: Fixtures, observations: Observations, options: Options) {
  const React = require('react') as typeof import('react');
  // The pure renderer otherwise reinstalls the clock during module initialization.
  // Keep setImmediate real so its async act and waitFor can flush tasks.
  const restoreDetection = restoreValue(process.env, 'RNTL_SKIP_AUTO_DETECT_FAKE_TIMERS', '1');
  let ui: typeof import('@testing-library/react-native/pure');
  try { ui = require('@testing-library/react-native/pure'); } finally { restoreDetection(); }
  let alive = true;
  const platform = options.platform ?? 'ios';
  const io = createIO(fixtures, observations);
  const sources = createSources(fixtures, observations, () => alive, options.appState ?? 'background', platform);
  const native = options.linkIntake?.(sources) ?? sources;
  const scheduler = trackScheduler(() => alive, observations.timers);
  const restoreFetch = restoreValue(globalThis, 'fetch', io.intercept);
  const restoreUrl = restoreValue(process.env, 'EXPO_PUBLIC_SUPABASE_URL', signOutBaseUrl);
  const restoreKey = restoreValue(process.env, 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'fixture-publishable-key');
  let timersAtDispose: TimerHandle[] = [];
  let appStateAtDispose: Listener[] = [];
  let hostSubscriptionsAtRunDispose: Listener[] = [];
  let ownershipListenersAtRunDispose: Listener[] = [];
  let auth: ReturnType<typeof useAuth> | undefined;
  let view: Awaited<ReturnType<typeof ui.render>> | undefined;
  let host: AuthHost | undefined;
  let showStack = !options.holdStack;
  let registerLinkListener: (() => void) | undefined;
  const stackListeners = new Set<() => void>();
  const subscribeStack = (listener: () => void) => {
    stackListeners.add(listener);
    return () => { stackListeners.delete(listener); };
  };
  let stopNavigation: (() => void) | undefined;
  const reload = async (reason?: string) => {
    observations.reloads.push(Date.now());
    observations.reloadReasons.push(reason);
    await options.reload?.();
  };

  function outstandingListeners(source: string) {
    return observations.listeners.filter(event => event.source === source
      && event.action === 'add' && !observations.listeners.some(removal =>
        removal.id === event.id && removal.action === 'remove'));
  }

  jest.doMock('react-native', () => {
    const rn = jest.requireActual<typeof import('react-native')>('react-native');
    const descriptors = Object.getOwnPropertyDescriptors(rn);
    return Object.defineProperties({}, {
      ...descriptors,
      AppState: { enumerable: true, value: sources.appState },
      Linking: { enumerable: true, value: Object.assign(Object.create(rn.Linking), native.rnLinking) },
      Platform: { enumerable: true, value: { ...rn.Platform, OS: platform } },
    });
  });
  jest.doMock('expo-secure-store', () => io.store);
  jest.doMock('expo-file-system', () => ({ File: io.File, Paths: { document: 'fixture-document' } }));
  jest.doMock('expo', () => ({ ...jest.requireActual<typeof import('expo')>('expo'), reloadAppAsync: reload }));
  if (options.traceLinks) {
    const linkingConfig = 'expo-router/build/getLinkingConfig';
    jest.doMock(linkingConfig, () => {
      const actual = jest.requireActual<typeof import('expo-router/build/getLinkingConfig')>(linkingConfig);
      const getLinkingConfig: typeof actual.getLinkingConfig = (...args) => {
        const config = actual.getLinkingConfig(...args);
        let observed = false;
        return {
          ...config,
          getInitialURL() {
            const result = config.getInitialURL?.();
            if (!observed) {
              observed = true;
              void Promise.resolve(result).then(path => observations.initialRoutes.push(path));
            }
            return result;
          },
          subscribe(listener) {
            let unsubscribe: void | (() => void);
            const register = () => {
              unsubscribe = config.subscribe?.(path => {
                observations.linkSubmissions.push({ path, via: 'listener' });
                listener(path);
              });
            };
            if (options.holdLinkListener) registerLinkListener = register;
            else register();
            return () => { registerLinkListener = undefined; unsubscribe?.(); };
          },
        };
      };
      return { ...actual, getLinkingConfig };
    });
    jest.doMock('expo-router', () => {
      const actual = jest.requireActual<typeof import('expo-router')>('expo-router');
      // The Router bridge rebinds the actual router in place. Delegate to its
      // current method so the recorder survives both binding and unbinding.
      const replace: typeof actual.router.replace = (href, options) => {
        if (typeof href === 'string') observations.linkSubmissions.push({ path: href, via: 'replace' });
        return actual.router.replace(href, options);
      };
      const router: typeof actual.router = Object.create(actual.router, { replace: { value: replace } });
      function HeldStack(props: React.ComponentProps<typeof actual.Stack>) {
        const committed = React.useSyncExternalStore(subscribeStack, () => showStack);
        return committed ? React.createElement(actual.Stack, props) : null;
      }
      return { ...actual, router, Stack: Object.assign(HeldStack, actual.Stack) };
    });
  }
  jest.doMock('../../features/auth/host', () => {
    const actual = jest.requireActual<typeof import('../../features/auth/host')>('../../features/auth/host');
    return {
      ...actual,
      createAuthHost(deps: AuthHostDeps) {
        const created = options.hostFactory
          ? options.hostFactory(actual.createAuthHost, deps)
          : actual.createAuthHost(deps);
        return observeHost(created, observations.hostCalls, sources.added);
      },
    };
  });
  jest.doMock('../../features/auth/AuthProvider', () => {
    const actual = jest.requireActual<typeof import('../../features/auth/AuthProvider')>('../../features/auth/AuthProvider');
    const Provider = options.providerFactory?.(actual.AuthProvider) ?? actual.AuthProvider;
    function Probe() {
      const value = actual.useAuth();
      React.useEffect(() => { auth = value; }, [value]);
      return null;
    }
    return {
      ...actual,
      AuthProvider({ children, ...props }: React.ComponentProps<typeof AuthProvider>) {
        return React.createElement(Provider, props, children, React.createElement(Probe));
      },
    };
  });

  // Install process-like native link fixtures using the Expo preset's native-module lookup.
  const modules = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo.modules;
  const restoreExpoLink = restoreValue(modules, 'ExpoLinking', native.expoLinking);
  const restoreAndroidLink = restoreValue(modules, 'RideLinkIntake', native.androidLinking);
  if (options.traceLinks) {
    // jest-expo's auto-mock for the package returns a constant null registry.
    // Supply the same native instance to the real expo-linking JS wrapper.
    jest.doMock(expoLinkingAdapter, () => ({ __esModule: true, default: native.expoLinking }));
  }

  function getRuntimeHost() {
    const { getHost } = require('../../lib/supabase') as typeof import('../../lib/supabase');
    return host ??= getHost();
  }

  async function unmount() {
    const mounted = view;
    view = undefined;
    await mounted?.unmount();
  }

  return {
    React, ui, observations,
    get auth() { return auth; },
    get host() { return getRuntimeHost(); },
    get marker() { return (require('../../features/auth/installGuard') as typeof import('../../features/auth/installGuard')).marker; },
    get secureStorage() { return (require('../../features/auth/secureStorage') as typeof import('../../features/auth/secureStorage')).secureStorage; },
    get pendingRide() { return require('../../features/rides/pendingSharedRide') as typeof import('../../features/rides/pendingSharedRide'); },
    get pendingSeat() { return require('../../features/requests/pendingAttempt') as typeof import('../../features/requests/pendingAttempt'); },
    rawStorage: io.rawStorage,
    markerFile: io.markerFile,
    transport: io.transport,
    isAlive: () => alive,
    pendingTimers: scheduler.pending,
    leakedAtDispose: () => timersAtDispose,
    leakedAppStateAtDispose: () => appStateAtDispose,
    leakedHostSubscriptionsAtRunDispose: () => hostSubscriptionsAtRunDispose,
    leakedOwnershipListenersAtRunDispose: () => ownershipListenersAtRunDispose,
    outstandingListeners,
    currentRoute() {
      const { navigationRef } = require('expo-router/build/global-state/navigationRef') as
        typeof import('expo-router/build/global-state/navigationRef');
      return navigationRef.getCurrentRoute() as { name: string; params?: object } | undefined;
    },
    committedStackRoute() {
      const { navigationRef } = require('expo-router/build/global-state/navigationRef') as
        typeof import('expo-router/build/global-state/navigationRef');
      const root = navigationRef.getRootState();
      const stack = root?.routes[root.index]?.state;
      return stack?.routes[stack.index ?? 0]?.name;
    },
    releaseLinkListener() {
      const register = registerLinkListener;
      registerLinkListener = undefined;
      register?.();
    },
    releaseStack() {
      showStack = true;
      stackListeners.forEach(listener => listener());
    },
    emitAppState: sources.emitAppState,
    reload: () => (require('expo') as typeof import('expo')).reloadAppAsync(),
    async seedSignedIn() {
      const { sessionJson } = require('./host/harness') as typeof import('./host/harness');
      const { createSecureStorage } = require('../../features/auth/secureStorage') as typeof import('../../features/auth/secureStorage');
      await createSecureStorage(io.store).setItem(signOutSessionKey, sessionJson({
        user: { id: signOutUserId, email: 'rider@example.test' },
      }));
      fixtures.markerBytes = new TextEncoder().encode(verified);
    },
    async mount(props?: Omit<ExpoRootProps, 'context'>) {
      getRuntimeHost();
      const { ExpoRoot } = require('expo-router') as typeof import('expo-router');
      const { navigationRef } = require('expo-router/build/global-state/navigationRef') as
        typeof import('expo-router/build/global-state/navigationRef');
      const { default: requireContext } = require('expo-router/build/testing-library/require-context-ponyfill') as
        typeof import('expo-router/build/testing-library/require-context-ponyfill');
      const app = requireContext(appDirectory);
      const context = options.beforeInitialRedirect ? Object.assign((key: string) => {
        const route = app(key);
        if (key !== './+native-intent.tsx') return route;
        const intent = route as typeof import('../../app/+native-intent');
        return {
          ...intent,
          redirectSystemPath(input: Parameters<typeof intent.redirectSystemPath>[0]) {
            if (input.initial) options.beforeInitialRedirect?.();
            return intent.redirectSystemPath(input);
          },
        };
      }, { keys: app.keys, resolve: app.resolve, id: app.id }) : app;
      if (!stopNavigation) {
        const removed = sources.added('navigation:state');
        const unsubscribe = navigationRef.addListener('state', () => {
          const route = navigationRef.getCurrentRoute() as { name: string } | undefined;
          observations.navigation.push(route?.name ?? '');
        });
        stopNavigation = () => { unsubscribe(); removed(); };
      }
      view = await ui.render(React.createElement(ExpoRoot, { context, ...props }));
      return view;
    },
    unmount,
    activity() {
      return {
        writes: observations.storage.filter(call => call.op !== 'get').length
          + observations.file.filter(call => call.op === 'write').length,
        navigation: observations.navigation.length,
        hostCalls: observations.hostCalls.length,
        reloads: observations.reloads.length,
        requests: observations.requests.length,
      };
    },
    async dispose() {
      // Invalidate outgoing JS sources before unmounting. Raw operations already
      // submitted to native may still settle under the test's control.
      alive = false;
      try {
        try {
          if (options.disposeRun) await options.disposeRun();
          else if (view) (require('../../features/auth/signOutRun') as typeof import('../../features/auth/signOutRun')).disposeRun();
        } finally {
          hostSubscriptionsAtRunDispose = outstandingListeners('host:subscribe');
          ownershipListenersAtRunDispose = outstandingListeners('host:onOwnershipLost');
          try { await unmount(); } finally { await ui.cleanup(); }
        }
      } finally {
        stopNavigation?.();
        host?.dispose();
        await Promise.resolve();
        timersAtDispose = scheduler.pending();
        appStateAtDispose = outstandingListeners('appState');
        scheduler.cancel();
      }
    },
    restore() {
      io.releaseAll();
      sources.detach();
      scheduler.restore();
      restoreAndroidLink();
      restoreExpoLink();
      restoreKey();
      restoreUrl();
      restoreFetch();
      jest.dontMock('react-native');
      jest.dontMock('expo-secure-store');
      jest.dontMock('expo-file-system');
      jest.dontMock('expo');
      if (options.traceLinks) {
        jest.dontMock(expoLinkingAdapter);
        jest.dontMock('expo-router');
        jest.dontMock('expo-router/build/getLinkingConfig');
      }
      jest.dontMock('../../features/auth/host');
      jest.dontMock('../../features/auth/AuthProvider');
    },
  };
}

type Runtime = ReturnType<typeof createRuntime>;
type RuntimeSteps = {
  first: (runtime: Runtime) => Promise<void>;
  afterFirst?: (runtime: Runtime) => Promise<void>;
  second: (runtime: Runtime) => Promise<void>;
};

export async function withSignOutRuntimes(fixtures: Fixtures, steps: RuntimeSteps, options: Options = {}) {
  async function run(
    step: RuntimeSteps['first'], observations: Observations, after?: RuntimeSteps['afterFirst'],
  ) {
    const runtime = createRuntime(fixtures, observations, options);
    try {
      try { await step(runtime); } finally { await runtime.dispose(); }
      await after?.(runtime);
    } finally {
      runtime.restore();
    }
  }

  jest.useFakeTimers({ doNotFake: ['setImmediate', 'clearImmediate'] });
  try {
    await jest.isolateModulesAsync(() => run(steps.first, fixtures.observations.first, steps.afterFirst));
    await jest.isolateModulesAsync(() => run(steps.second, fixtures.observations.second));
  } finally {
    jest.useRealTimers();
  }
}
