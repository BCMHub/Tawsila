import 'react-native-url-polyfill/auto';
import { AuthClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';
import { createAuthHost, type AuthHost } from '../features/auth/host';
import { marker } from '../features/auth/installGuard';
import { secureStorage } from '../features/auth/secureStorage';
import { clearPendingAttempts } from '../features/requests/pendingAttempt';

export type { AuthHost } from '../features/auth/host';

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
    newAuthClient: options => new AuthClient({
      ...options,
      url: authUrl,
      headers: { apikey: key, Authorization: 'Bearer ' + key },
    }),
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
