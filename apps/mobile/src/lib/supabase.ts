import 'react-native-url-polyfill/auto';
import { AuthClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';
import { createAuthHost, type AuthHost } from '../features/auth/host';
import { marker } from '../features/auth/installGuard';
import { disposeRun } from '../features/auth/signOutRun';
import { secureStorage } from '../features/auth/secureStorage';
import { clearPendingAttempts } from '../features/requests/pendingAttempt';

export type { AuthHost } from '../features/auth/host';

type AuthClientInstance = InstanceType<typeof AuthClient>;
type LogoutResponse = Readonly<Pick<Response, 'status' | 'redirected' | 'url'>>;
type LogoutObservation = Readonly<{
  dispatches: number;
  responses: readonly LogoutResponse[];
  rejections: number;
}>;

type ArmedLogout = {
  readonly runId: string;
  readonly deadlineAt: number;
  dispatches: number;
  responses: LogoutResponse[];
  rejections: number;
};
type ClientObserver = { run?: ArmedLogout; closed?: LogoutObservation };
const clientObservers = new WeakMap<AuthClientInstance, ClientObserver>();
const emptyObservation: LogoutObservation = Object.freeze({
  dispatches: 0, responses: Object.freeze([]), rejections: 0,
});

function observationOf(run: ArmedLogout | undefined): LogoutObservation {
  if (!run) return emptyObservation;
  return Object.freeze({
    dispatches: run.dispatches,
    responses: Object.freeze(run.responses.slice()),
    rejections: run.rejections,
  });
}

export const logoutObserver: {
  arm(client: AuthClientInstance, runId: string, deadlineAt: number): void;
  close(client: AuthClientInstance): void;
  result(client: AuthClientInstance): LogoutObservation;
} = {
  arm(client, runId, deadlineAt) {
    const observer = clientObservers.get(client);
    if (!observer || observer.run || observer.closed) return;
    observer.run = { runId, deadlineAt, dispatches: 0, responses: [], rejections: 0 };
  },
  close(client) {
    const observer = clientObservers.get(client);
    if (observer && !observer.closed) observer.closed = observationOf(observer.run);
  },
  result(client) {
    const observer = clientObservers.get(client);
    return observer?.closed ?? observationOf(observer?.run);
  },
};

function isLocalLogout(logoutUrl: string, input: Parameters<typeof fetch>[0], init?: RequestInit): boolean {
  const request = typeof input === 'object' && 'method' in input ? input : undefined;
  const method = init?.method ?? request?.method;
  return method?.toUpperCase() === 'POST' && (request?.url ?? String(input)) === logoutUrl;
}

function clientFetch(observer: ClientObserver, logoutUrl: string): typeof fetch {
  return async (input, init) => {
    const run = observer.run;
    if (observer.closed || (run && Date.now() >= run.deadlineAt)) {
      throw new TypeError('Sign-out client is fenced');
    }
    if (!run || !isLocalLogout(logoutUrl, input, init)) return globalThis.fetch(input, init);

    run.dispatches += 1;
    const canRecord = () => !observer.closed && observer.run === run && Date.now() < run.deadlineAt;
    let response: Response;
    try {
      response = await globalThis.fetch(input, { ...init, redirect: 'error' });
    } catch (error) {
      if (canRecord()) run.rejections += 1;
      throw error;
    }
    if (canRecord()) {
      const { status, redirected, url } = response;
      run.responses.push(Object.freeze({ status, redirected, url }));
    }
    return response;
  };
}

let singleton: AuthHost | undefined;
const registered = new WeakSet<AuthHost>();
const refusedHandle = Object.freeze({});
const noop = () => undefined;

function installHost(host: AuthHost): AuthHost {
  if (!registered.has(host)) {
    host.onOwnershipLost(clearPendingAttempts);
    registered.add(host);
  }
  return host;
}

export function getHost(): AuthHost {
  if (singleton) return singleton;
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw Error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY before using authentication');
  const sessionStorageKey = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
  const trimmed = url.trim();
  const base = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  const authUrl = new URL('auth/v1', base).href;

  singleton = installHost(createAuthHost({
    newAuthClient: options => {
      const observer: ClientObserver = {};
      const client = new AuthClient({
        ...options,
        url: authUrl,
        headers: { apikey: key, Authorization: 'Bearer ' + key },
        fetch: clientFetch(observer, `${authUrl}/logout?scope=local`),
      });
      clientObservers.set(client, observer);
      return client;
    },
    rawStorage: secureStorage,
    storageKey: sessionStorageKey,
    marker,
    clock: { now: Date.now, setTimeout, clearTimeout },
    appState: AppState,
    dataUrl: url,
    publishableKey: key,
    fetch: globalThis.fetch,
  }));
  return singleton;
}

/** With no argument, the next getHost() creates a fresh production host. */
export function setHostForTests(host?: AuthHost): void {
  disposeRun();
  singleton = host === undefined ? undefined : installHost(host);
}

function dataFacade() {
  const host = getHost();
  let owner: ReturnType<AuthHost['ownerHandle']> = null;
  let binding: Parameters<AuthHost['dataClient']>[0] = refusedHandle;

  function endFailedOwner(): void {
    if (owner && host.isOwner(owner) && host.sessionStatus(owner) === 'unpersisted') {
      void host.endSession(owner).catch(noop);
    }
  }

  try {
    owner = host.ownerHandle();
    const snapshot = host.snapshot();
    endFailedOwner();
    if (snapshot.state === 'signedIn') binding = owner ?? refusedHandle;
    else if (snapshot.state === 'signedOut' || snapshot.state === 'startFailed') binding = null;
  } catch {
    try { endFailedOwner(); } catch { /* A refused build carries no owner or anonymous access. */ }
  }
  return host.dataClient(binding);
}

const shim: { from: SupabaseClient['from']; rpc: SupabaseClient['rpc'] } = {
  from: (table => dataFacade().from(table)) as SupabaseClient['from'],
  rpc: (...args) => dataFacade().rpc(...args),
};

export function getSupabase() {
  return shim;
}
