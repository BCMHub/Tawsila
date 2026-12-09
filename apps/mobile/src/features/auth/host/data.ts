import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ClientRecord, Handle, HostCore } from './state';
import { validSessionShape } from './views';

export type DataClient = Readonly<{ from: SupabaseClient['from']; rpc: SupabaseClient['rpc'] }>;

export type DataModule = {
  dataClient(handle: Handle | null): DataClient;
  accessToken(): Promise<string | null>;
  dataFetch(input: string | URL, init?: RequestInit): Promise<Response>;
  abortIssuer(record: ClientRecord): void;
  teardown(): void;
};

type DataDeps = {
  core: HostCore;
  transport: typeof fetch;
  publishableKey: string | undefined;
  dataUrl: string | undefined;
  restBase: string | undefined;
};

// undefined is the unbound host entry point, while null is the anonymous façade.
type Binding = Handle | null | undefined;

const BEARER = /^[A-Za-z0-9._~+\/-]+=*$/;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE']);
const CREDENTIALS = new Set(['omit', 'same-origin', 'include']);

export function host2Required(): never {
  throw new TypeError('HOST-2 mode required');
}

export async function rejectHost2Required(): Promise<never> {
  return host2Required();
}

export const unavailableData: DataModule = {
  dataClient: host2Required,
  accessToken: rejectHost2Required,
  dataFetch: rejectHost2Required,
  abortIssuer() {},
  teardown() {},
};

export function createData({ core, transport, publishableKey, dataUrl, restBase }: DataDeps): DataModule {
  let anonymous: DataClient | undefined;
  let clients = new WeakMap<Handle, DataClient>();
  const issued = new Map<string, { id: number }>();
  const inflight = new Map<number, Set<AbortController>>();
  const keyAuthorization = `Bearer ${publishableKey}`;

  function guard(): void {
    if (core.disposed) throw new TypeError('host disposed');
    if (core.inTransition || core.inClock > 0) throw new TypeError('host busy');
  }

  function dataClient(binding: Handle | null): DataClient {
    guard();
    const cached = binding === null ? anonymous : clients.get(binding);
    if (cached) return cached;
    if (!dataUrl || !publishableKey) throw new TypeError('dataUrl and publishableKey are required');

    let constructing = true;
    let raw: SupabaseClient;
    try {
      raw = createClient(dataUrl, publishableKey, {
        accessToken: () => constructing || binding === null ? Promise.resolve(null) : accessTokenFor(binding),
        global: { fetch: (input, init) => dataFetchFor(binding, input, init) },
        db: { retry: false },
        realtime: { accessToken: async () => null },
      });
    } finally {
      constructing = false;
    }

    const facade = Object.freeze({ from: raw.from.bind(raw), rpc: raw.rpc.bind(raw) });
    if (binding === null) anonymous = facade;
    else clients.set(binding, facade);
    return facade;
  }

  async function accessTokenFor(binding: Handle | undefined): Promise<string | null> {
    guard();
    if (binding !== undefined && !core.isOwner(binding)) throw new TypeError('session ended');
    const record = core.tokenOwner();
    if (!record) return null;
    if (record.persistFailed) throw new TypeError('session not persisted');

    let result: Awaited<ReturnType<ClientRecord['client']['getSession']>>;
    try {
      result = await record.client.getSession();
    } catch {
      throw new TypeError('session read failed');
    }
    if (core.disposed || core.tokenOwner() !== record || (binding !== undefined && !core.isOwner(binding))
      || record.persistFailed) throw new TypeError('session ended');
    if (result.error) throw new TypeError('session read failed');

    const session = result.data.session;
    if (!validSessionShape(session)) throw new TypeError('no session');
    const token = session.access_token;
    if (!BEARER.test(token) || token === publishableKey) throw new TypeError('bad token');
    const previous = issued.get(token);
    if (previous && previous.id !== record.id) throw new TypeError('bearer reused');
    if (!previous) issued.set(token, { id: record.id });
    return token;
  }

  function register(id: number, controller: AbortController): () => void {
    let controllers = inflight.get(id);
    if (!controllers) {
      controllers = new Set();
      inflight.set(id, controllers);
    }
    const registered = controllers;
    registered.add(controller);
    return () => {
      registered.delete(controller);
      if (registered.size === 0 && inflight.get(id) === registered) inflight.delete(id);
    };
  }

  async function dataFetchFor(binding: Binding, input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    guard();
    if (typeof input !== 'string' && !(input instanceof URL)) throw new TypeError('unsupported request');

    let signal: AbortSignal | null | undefined;
    let onAbort: (() => void) | undefined;
    function detach(): void {
      try {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      } catch {
        // A caller's signal must not replace the request's original refusal.
      }
    }

    try {
      let url: URL;
      let controller: AbortController;
      let headers: Headers;
      let plain: RequestInit;
      let callerAborted = false;
      try {
        url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (typeof method !== 'string') throw new TypeError('invalid method');
        const normalizedMethod = method.toUpperCase();
        if (!METHODS.has(normalizedMethod)) throw new TypeError('invalid method');
        const body = init?.body;
        if (body != null && typeof body !== 'string') throw new TypeError('invalid body');
        headers = new Headers(init?.headers);
        const credentials = init?.credentials;
        if (credentials !== undefined && !CREDENTIALS.has(credentials)) throw new TypeError('invalid credentials');
        controller = new AbortController();
        signal = init?.signal;
        if (signal) {
          callerAborted = signal.aborted;
          if (!callerAborted) {
            onAbort = () => controller.abort();
            signal.addEventListener('abort', onAbort, { once: true });
            callerAborted = signal.aborted;
          }
        }
        plain = { method: normalizedMethod, body, credentials, signal: controller.signal, headers, redirect: 'error' };
      } catch {
        throw new TypeError('bad request');
      }
      if (callerAborted) throw new DOMException('Aborted', 'AbortError');

      guard();
      if (restBase === undefined || !url.href.startsWith(restBase)) throw new TypeError('wrong destination');
      if (headers.has('X-Retry-Count')) throw new TypeError('retry refused');
      const handleBound = binding !== null && binding !== undefined;
      if (handleBound && !core.isOwner(binding)) throw new TypeError('session ended');
      const authorization = headers.get('Authorization');
      if (binding === null && authorization !== null && authorization !== keyAuthorization) throw new TypeError('session ended');
      if (handleBound && (authorization === null || authorization === keyAuthorization)) throw new TypeError('session ended');

      let issuer: ClientRecord | null = null;
      if (authorization !== null) {
        const match = /^Bearer (\S+)$/.exec(authorization);
        if (!match || (match[1] !== publishableKey && !BEARER.test(match[1]))) throw new TypeError('bad authorization');
        if (match[1] !== publishableKey) {
          const entry = issued.get(match[1]);
          const owner = core.tokenOwner();
          if (!entry || !owner || owner.id !== entry.id || owner.persistFailed) throw new TypeError('session ended');
          issuer = owner;
        }
      }

      const unregister = issuer ? register(issuer.id, controller) : undefined;
      try {
        return await transport(url.href, plain);
      } finally {
        unregister?.();
      }
    } catch (error) {
      detach();
      throw error;
    }
  }

  function abortControllers(controllers: Set<AbortController>): void {
    for (const controller of controllers) {
      try {
        controller.abort();
      } catch {
        // Continue aborting the remaining requests if a controller throws.
      }
    }
    controllers.clear();
  }

  function abortIssuer(record: ClientRecord): void {
    const controllers = inflight.get(record.id);
    if (controllers) {
      inflight.delete(record.id);
      abortControllers(controllers);
    }
  }

  function teardown(): void {
    for (const controllers of inflight.values()) abortControllers(controllers);
    inflight.clear();
    issued.clear();
    anonymous = undefined;
    clients = new WeakMap();
  }

  return {
    dataClient,
    accessToken: () => accessTokenFor(undefined),
    dataFetch: (input, init) => dataFetchFor(undefined, input, init),
    abortIssuer,
    teardown,
  };
}
