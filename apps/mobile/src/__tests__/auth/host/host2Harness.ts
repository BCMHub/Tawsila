import { jest } from '@jest/globals';
import type { createClient, InitializeResult, Session, Subscription, SupabaseClient } from '@supabase/supabase-js';
import type { AuthClientInstance } from '../../../features/auth/host/state';
import { nowSec } from './harness';
import { createTestHost } from './testHost';

export type AppStateSource = {
  readonly currentState: string | null | undefined;
  addEventListener(type: 'change', fn: (state: string) => void): { remove(): void };
};

type AppStateDouble = AppStateSource & {
  set(state: string): void;
  replayOnAdd: string | undefined;
  keepCallbackAfterRemove: boolean;
  faults: { add: boolean; currentState: boolean; remove: boolean };
  calls: { add: number; remove: number };
};

type SdkInternals = {
  readonly stateChangeEmitters: ReadonlyMap<Subscription['id'], Subscription>;
  readonly initializePromise: Promise<InitializeResult> | null;
  readonly autoRefreshTicker: ReturnType<typeof setInterval> | null;
  readonly autoRefreshTickTimeout: ReturnType<typeof setTimeout> | null;
  _stopAutoRefresh(): Promise<void>;
};

type TransportCall = { input: Parameters<typeof fetch>[0]; init?: RequestInit };
type PreparationHold = { arrived: Promise<void>; release(): void };
type AccessToken = () => Promise<string | null>;
type ClientCapture = {
  client: Pick<SupabaseClient, 'auth' | 'realtime'>;
  accessToken: AccessToken | undefined;
  realtimeAccessToken: AccessToken | undefined;
  fetch: typeof fetch | undefined;
  tokenCalls: ('constructor' | 'request')[];
  overrideAccessToken(callback: AccessToken): void;
};

type SessionFixture = ReturnType<typeof createTestHost> & {
  appState: AppStateDouble;
  client: AuthClientInstance;
  initialSession: Session | null;
  seededExpiryMs: number;
};
type SessionFixtureOptions = {
  refreshReply?: () => Response;
  installFaults?(fixture: SessionFixture): void;
};

function createPreparationHold() {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    arrived: arrived.promise,
    release: () => released.resolve(),
    arrive() {
      arrived.resolve();
      return released.promise;
    },
  };
}

export function createAppStateSource(initial: AppStateSource['currentState']): AppStateDouble {
  type Listener = Parameters<AppStateSource['addEventListener']>[1];
  let state = initial;
  const listeners = new Set<{ notify: Listener }>();
  const source: AppStateDouble = {
    get currentState() {
      if (source.faults.currentState) throw new Error('app state: currentState');
      return state;
    },
    set(next) {
      state = next;
      for (const listener of [...listeners]) listener.notify(next);
    },
    replayOnAdd: undefined,
    keepCallbackAfterRemove: false,
    faults: { add: false, currentState: false, remove: false },
    calls: { add: 0, remove: 0 },
    addEventListener(_type, notify) {
      source.calls.add += 1;
      if (source.faults.add) throw new Error('app state: add');
      const listener = { notify };
      listeners.add(listener);
      if (source.replayOnAdd !== undefined) {
        state = source.replayOnAdd;
        notify(state);
      }
      return {
        remove() {
          source.calls.remove += 1;
          if (!source.keepCallbackAfterRemove) listeners.delete(listener);
          if (source.faults.remove) throw new Error('app state: remove');
        },
      };
    },
  };
  return source;
}

export function sdkInternals(client: AuthClientInstance): SdkInternals {
  return client as unknown as SdkInternals;
}

export function createRecordingTransport(reply: typeof fetch = async () => Response.json([])): {
  fetch: typeof fetch;
  calls: TransportCall[];
} {
  const calls: TransportCall[] = [];
  return {
    calls,
    fetch(input, init) {
      calls.push({ input, init });
      return reply(input, init);
    },
  };
}

export function createExpoLikeTransport(): {
  fetch: typeof fetch;
  starts: TransportCall[];
  holdPreparation(): PreparationHold;
} {
  const { fetch: nativeStart, calls: starts } = createRecordingTransport();
  const holds: ReturnType<typeof createPreparationHold>[] = [];
  return {
    starts,
    holdPreparation() {
      const hold = createPreparationHold();
      holds.push(hold);
      return hold;
    },
    async fetch(input, init) {
      await holds.shift()?.arrive();
      const signal = init?.signal;
      if (signal?.aborted) {
        throw new Error('fetch failed: The operation was aborted.', { cause: signal.reason });
      }
      return nativeStart(input, init);
    },
  };
}

export function createClientInterceptor(): {
  captures: ClientCapture[];
  wrap(real: typeof createClient): typeof createClient;
  holdNextToken(): PreparationHold;
} {
  const captures: ClientCapture[] = [];
  const holds: ReturnType<typeof createPreparationHold>[] = [];
  return {
    captures,
    holdNextToken() {
      const hold = createPreparationHold();
      holds.push(hold);
      return hold;
    },
    wrap: real => (url, key, options) => {
      const accessToken = options?.accessToken;
      const realtime = options?.realtime;
      const realtimeToken = realtime?.accessToken;
      const tokenCalls: ClientCapture['tokenCalls'] = [];
      let constructing = true;
      let override: AccessToken | undefined;
      const wrappedAccessToken = accessToken && (async () => {
        if (constructing) {
          tokenCalls.push('constructor');
          return accessToken();
        }
        tokenCalls.push('request');
        const hold = holds.shift();
        const token = await (override ?? accessToken)();
        if (hold) await hold.arrive();
        return token;
      });
      const wrappedRealtimeToken = realtimeToken && (() => realtimeToken());
      const client = real(url, key, {
        ...options,
        ...(wrappedAccessToken && { accessToken: wrappedAccessToken }),
        ...(wrappedRealtimeToken && { realtime: { ...realtime, accessToken: wrappedRealtimeToken } }),
      });
      constructing = false;
      captures.push({
        client,
        accessToken,
        realtimeAccessToken: wrappedRealtimeToken,
        fetch: options?.global?.fetch,
        tokenCalls,
        overrideAccessToken(callback) { override = callback; },
      });
      return client;
    },
  };
}

export function installWebSocketStub(): { sockets: { url: string; readyState: number }[]; restore(): void } {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  const sockets: SocketStub[] = [];
  class SocketStub extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = SocketStub.CONNECTING;
    readonly OPEN = SocketStub.OPEN;
    readonly CLOSING = SocketStub.CLOSING;
    readonly CLOSED = SocketStub.CLOSED;
    readonly url: string;
    readonly protocol = '';
    readyState: number = this.CONNECTING;
    onopen = null;
    onmessage = null;
    onclose = null;
    onerror = null;

    constructor(url: string | URL) {
      super();
      this.url = String(url);
      sockets.push(this);
    }

    close() { this.readyState = this.CLOSED; }
    send() {}
  }

  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, writable: true, value: SocketStub });
  return {
    sockets,
    restore() {
      if (descriptor) Object.defineProperty(globalThis, 'WebSocket', descriptor);
      else Reflect.deleteProperty(globalThis, 'WebSocket');
    },
  };
}

export async function createSessionFixture(
  phase: 'expired' | 'ticker', { refreshReply, installFaults }: SessionFixtureOptions = {},
): Promise<SessionFixture> {
  const appState = createAppStateSource('background');
  const clients: AuthClientInstance[] = [];
  const initial = Promise.withResolvers<Session | null>();
  const testHost = createTestHost({
    appState,
    wrapAuthClient(client) {
      clients.push(client);
      const register = client.onAuthStateChange.bind(client);
      client.onAuthStateChange = callback => register((event, session) => {
        const result = callback(event, session);
        if (event === 'INITIAL_SESSION') initial.resolve(session);
        return result;
      });
      return client;
    },
  });
  const { factory, host } = testHost;
  if (refreshReply) factory.respond(url => new URL(url).searchParams.get('grant_type') === 'refresh_token', refreshReply);

  try {
    // toSignedIn seeds a session one hour out. Keep that expiry when moving the SDK clock.
    const seededExpiryMs = (nowSec() + 3600) * 1000;
    await testHost.toSignedIn();
    const client = clients.at(-1);
    if (!client) throw new Error('session fixture: no adopted SDK client');

    const initialSession = await initial.promise;
    jest.setSystemTime(seededExpiryMs + (phase === 'expired' ? 1_000 : -95_000));
    const fixture = { ...testHost, appState, client, initialSession, seededExpiryMs };
    installFaults?.(fixture);
    return fixture;
  } catch (error) {
    host.dispose();
    throw error;
  }
}
