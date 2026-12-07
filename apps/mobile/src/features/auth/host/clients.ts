import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import type { ClientRecord, Handle, HostCore, Lifecycle } from './state';
import { validSessionShape } from './views';

export type AppStateSource = {
  currentState: string | null | undefined;
  addEventListener(type: 'change', fn: (state: string) => void): { remove(): void };
};

export type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

export type HostEvent =
  | { kind: 'auth'; handle: Handle; event: AuthChangeEvent; session: DeepReadonly<Session> | null; email: string | null; rev: number }
  | { kind: 'recheck'; handle: Handle; rev: number }
  | { kind: 'appActive'; activation: number }
  | { kind: 'sessionConfirmed'; handle: Handle; rev: number };

export type QueueEntry =
  | { kind: 'auth'; record: ClientRecord; event: AuthChangeEvent; session: Session | null; rev: number }
  | { kind: 'recheck'; record: ClientRecord; rev: number }
  | { kind: 'appActive'; activation: number }
  | { kind: 'sessionConfirmed'; handle: Handle; rev: number; canDeliver(): boolean };

export type ClientsModule = {
  lifecycle: Lifecycle;
  onEvent(fn: (event: HostEvent) => void): () => void;
  sessionEventRev(): number;
  enqueue(entry: QueueEntry): void;
  abortIssuer(record: ClientRecord): void;
  teardowns: (() => void)[];
  __records(): readonly ClientRecord[];
};

type Bridge = { attached: boolean; sub: { unsubscribe(): void } | null };
type RecordState = {
  ticker: 'stopped' | 'running' | 'uncertain';
  disposeQueued: boolean;
  bridge: Bridge | null;
};

const noop = () => undefined;

export function createClients({ core, appState }: { core: HostCore; appState: AppStateSource }): ClientsModule {
  const records = new WeakMap<ClientRecord, RecordState>();
  const listeners = new Set<(event: HostEvent) => void>();
  let queue: QueueEntry[] = [];
  let revision = 0;
  let activation = 0;
  let appActive = false;
  let installing = true;
  let installFailed = false;
  let replay: string | undefined;
  let sub: { remove(): void } | undefined;
  let draining = false;
  let armSeq = 0;
  let armed: { id: number; handle: ReturnType<typeof setTimeout> } | null = null;

  const clients: ClientsModule = {
    lifecycle: { adopted, signOutAccepted, retired, persistFailed },
    onEvent,
    sessionEventRev: () => revision,
    enqueue,
    abortIssuer: noop,
    teardowns: [],
    __records: () => [core.provisional, core.current, core.leaving].filter(record => record !== null),
  };

  function count(): void {
    core.lifecycleErrors += 1;
  }

  function h2(record: ClientRecord): RecordState {
    let state = records.get(record);
    if (!state) {
      state = { ticker: 'stopped', disposeQueued: false, bridge: null };
      records.set(record, state);
    }
    return state;
  }

  function removeAppState(): void {
    const subscription = sub;
    sub = undefined;
    try {
      subscription?.remove();
    } catch {
      count();
    }
  }

  function onAppState(state: string): void {
    try {
      if (installFailed) return;
      if (installing) {
        replay = state;
        return;
      }
      if (core.disposed) return;
      const active = state === 'active';
      if (active === appActive) return;
      appActive = active;
      const owner = core.tokenOwner();
      if (owner) reconcile(owner);
      if (appActive) enqueue({ kind: 'appActive', activation: ++activation });
    } catch {
      count();
    }
  }

  function append(record: ClientRecord, step: () => Promise<void>): void {
    if (h2(record).disposeQueued) return;
    record.chain = record.chain.then(step).catch(count);
  }

  function reconcile(record: ClientRecord): void {
    const state = h2(record);
    const desired = () => !record.retired && core.isTokenOwner(record)
      && appActive && !record.persistFailed && !core.disposed;
    append(record, async () => {
      let shouldRun = desired();
      if (state.ticker !== 'stopped' && (!shouldRun || state.ticker === 'uncertain')) {
        try {
          await record.client.stopAutoRefresh();
          state.ticker = 'stopped';
        } catch (error) {
          state.ticker = 'uncertain';
          throw error;
        }
      }
      shouldRun = desired();
      if (shouldRun && state.ticker === 'stopped') {
        try {
          await record.client.startAutoRefresh();
          state.ticker = 'running';
        } catch (error) {
          state.ticker = 'uncertain';
          throw error;
        }
      }
    });
  }

  function attach(record: ClientRecord): void {
    const state = h2(record);
    if (state.bridge || record.retired) return;
    const bridge: Bridge = { attached: true, sub: null };
    state.bridge = bridge;
    try {
      bridge.sub = record.client.onAuthStateChange((event, session) => {
        try {
          if (event === 'INITIAL_SESSION') return;
          if (!bridge.attached) return;
          const rev = ++revision;
          if (record.persistFailed) return;
          if (session !== null && !validSessionShape(session)) {
            enqueue({ kind: 'recheck', record, rev });
            return;
          }
          enqueue({ kind: 'auth', record, event, session, rev });
        } catch {
          count();
        }
      }).data.subscription;
    } catch {
      bridge.attached = false;
      count();
    }
  }

  function detach(record: ClientRecord): void {
    const bridge = h2(record).bridge;
    if (!bridge) return;
    bridge.attached = false;
    const subscription = bridge.sub;
    bridge.sub = null;
    try {
      subscription?.unsubscribe();
    } catch {
      count();
    }
  }

  function adopted(record: ClientRecord): void {
    attach(record);
    reconcile(record);
  }

  function signOutAccepted(record: ClientRecord): void {
    detach(record);
    clients.abortIssuer(record);
    reconcile(record);
  }

  function persistFailed(record: ClientRecord): void {
    clients.abortIssuer(record);
    reconcile(record);
  }

  function retired(record: ClientRecord): void {
    detach(record);
    clients.abortIssuer(record);
    reconcile(record);
    append(record, () => record.client.dispose());
    h2(record).disposeQueued = true;
  }

  function onEvent(fn: (event: HostEvent) => void): () => void {
    if (core.disposed || core.inTransition) return noop;
    const listener = (event: HostEvent) => fn(event);
    listeners.add(listener);
    return () => {
      if (core.disposed || core.inTransition) return;
      listeners.delete(listener);
    };
  }

  function enqueue(entry: QueueEntry): void {
    queue.push(entry);
    arm();
  }

  function arm(): void {
    if (armed || draining || core.disposed) return;
    const id = ++armSeq;
    armed = { id, handle: setTimeout(() => drain(id), 0) };
  }

  function canDeliver(entry: QueueEntry): boolean {
    if (core.disposed) return false;
    if (entry.kind === 'appActive') return appActive && entry.activation === activation;
    if (entry.kind === 'sessionConfirmed') return entry.canDeliver();
    const { record } = entry;
    return h2(record).bridge?.attached === true && core.isTokenOwner(record) && !record.persistFailed;
  }

  function envelope(entry: QueueEntry): HostEvent {
    switch (entry.kind) {
      case 'appActive':
        return Object.freeze({ kind: entry.kind, activation: entry.activation });
      case 'sessionConfirmed':
        return Object.freeze({ kind: entry.kind, handle: entry.handle, rev: entry.rev });
      case 'recheck':
        return Object.freeze({ kind: entry.kind, handle: core.ownerHandle()!, rev: entry.rev });
      case 'auth': {
        const { kind, event, session, rev } = entry;
        const email = session?.user?.email;
        return Object.freeze({
          kind, handle: core.ownerHandle()!, event, session, email: typeof email === 'string' ? email : null, rev,
        });
      }
    }
  }

  function drain(id: number): void {
    if (core.disposed || armed?.id !== id) return;
    armed = null;
    draining = true;
    const batch = queue;
    queue = [];
    try {
      for (const entry of batch) {
        for (const listener of [...listeners]) {
          if (!canDeliver(entry)) break;
          try {
            const result = listener(envelope(entry)) as PromiseLike<unknown> | undefined;
            if (typeof result?.then === 'function') result.then(undefined, count);
          } catch {
            count();
          }
        }
      }
    } finally {
      draining = false;
      if (queue.length) arm();
    }
  }

  core.onDispose(() => {
    removeAppState();
    listeners.clear();
    queue = [];
    const timer = armed;
    armed = null;
    if (timer) clearTimeout(timer.handle);
    for (const teardown of clients.teardowns) {
      try {
        teardown();
      } catch {
        count();
      }
    }
  });

  try {
    sub = appState.addEventListener('change', onAppState);
    installing = false;
    appActive = (replay ?? appState.currentState) === 'active';
  } catch {
    count();
    installFailed = true;
    installing = false;
    removeAppState();
    appActive = false;
  }

  return clients;
}
