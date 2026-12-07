import { AuthClient } from '@supabase/supabase-js';
import type { StorageAdapter, StorageView, Clock, NewAuthClient, HostClientOptions } from '../../../features/auth/host/state';

export type Hold = { arrived: Promise<void>; release(): void; fail(e?: unknown): void };
export type NativeOp = { op: 'get' | 'set' | 'delete'; key: string; seq: number };
export type AdapterOp = { op: 'getItem' | 'setItem' | 'removeItem'; key: string; seq: number };

type NativeStoreDouble = {
  store: {
    getItemAsync(k: string): Promise<string | null>;
    setItemAsync(k: string, v: string): Promise<void>;
    deleteItemAsync(k: string): Promise<void>;
  };
  map: Map<string, string>;
  log: NativeOp[];
  hold(match: (o: NativeOp) => boolean): Hold;
  rejectNext(match: (o: NativeOp) => boolean, e?: unknown): void;
};

type AdapterProbe = {
  adapter: StorageAdapter;
  log: AdapterOp[];
  throwSyncNext(match: (o: AdapterOp) => boolean): void;
  mark(): number;
  since(mark: number): AdapterOp[];
};

type ClockDouble = {
  clock: Clock;
  advance(ms: number): void;
  delayTimers(on: boolean): void;
  throwOnNextSetTimeout(): void;
  pending(): number;
};

type FileOp = 'text' | 'write';
type FileHold = Hold & { fail(e?: unknown, changeBytesTo?: string | null): void };
type FileDouble = {
  getFile: () => Promise<{ text(): Promise<string>; write(v: string): Promise<void>; readonly exists: boolean }>;
  bytes(): string | null;
  holdNext(op: FileOp): FileHold;
  throwSyncOnNextWrite(): void;
  rejectNextWrite(changeBytesTo?: string | null): void;
  failText(times: number): void;
  existsReturns(v: boolean | 'throw'): void;
  failGetFile(times: number): void;
  calls: { getFile: number; text: number; write: number; exists: number };
};

type FetchMatch = (url: string, method: string) => boolean;
type AuthClientFactory = {
  newAuthClient: NewAuthClient;
  options: HostClientOptions[];
  requests: { url: string; method: string; body: unknown }[];
  respond(match: FetchMatch, reply: () => Promise<Response> | Response): void;
  hold(match: FetchMatch): { arrived: Promise<void>; release(reply: Response): void };
};

type ViewCall = { op: AdapterOp['op']; key: string; value?: string | null };
type ViewSpy = {
  calls: ViewCall[];
  trace: ({ event: 'settled' | 'delivered'; n: number } & ViewCall)[];
  onCall(match: (c: { op: string; key: string; value?: string | null }) => boolean): Promise<{ op: string; key: string; value?: string | null }>;
  gate(match: (c: { op: string; key: string }) => boolean): { settled: Promise<void>; release(): void };
};

type SessionFixture = { access_token: string; refresh_token: string; expires_at: number; user: Record<string, unknown> };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const openHolds = new Set<{ reached: boolean; release(): void }>();

function createHoldControl<T>(fallback: () => T) {
  const arrival = deferred<void>();
  const result = deferred<T>();
  const tracked = { reached: false, release: () => release(fallback()) };
  openHolds.add(tracked);

  function release(value: T) {
    openHolds.delete(tracked);
    result.resolve(value);
  }

  return {
    arrived: arrival.promise,
    arrive() {
      tracked.reached = true;
      arrival.resolve();
      return result.promise;
    },
    release,
  };
}

function takeMatching<T>(controls: T[], match: (entry: T) => boolean): T | undefined {
  const index = controls.findIndex(match);
  return index < 0 ? undefined : controls.splice(index, 1)[0];
}

type Fault = { error: unknown };

export function createNativeStore(): NativeStoreDouble {
  const map = new Map<string, string>();
  const log: NativeOp[] = [];
  const holds: { match(op: NativeOp): boolean; control: ReturnType<typeof createHoldControl<Fault | undefined>> }[] = [];
  const faults: ({ match(op: NativeOp): boolean } & Fault)[] = [];

  async function run<T>(op: NativeOp['op'], key: string, perform: () => T): Promise<T> {
    const call = { op, key, seq: log.length + 1 };
    log.push(call);
    const hold = takeMatching(holds, entry => entry.match(call));
    const fault = takeMatching(faults, entry => entry.match(call));
    if (hold) {
      const failure = await hold.control.arrive();
      if (failure) throw failure.error;
    }
    if (fault) throw fault.error;
    return perform();
  }

  return {
    store: {
      getItemAsync: key => run('get', key, () => map.get(key) ?? null),
      setItemAsync: (key, value) => run('set', key, () => { map.set(key, value); }),
      deleteItemAsync: key => run('delete', key, () => { map.delete(key); }),
    },
    map,
    log,
    hold(match) {
      const control = createHoldControl<Fault | undefined>(() => undefined);
      holds.push({ match, control });
      return {
        arrived: control.arrived,
        release: () => control.release(undefined),
        fail: (error = new Error('native: held operation failed')) => control.release({ error }),
      };
    },
    rejectNext(match, error = new Error('native: operation rejected')) {
      faults.push({ match, error });
    },
  };
}

export function createAdapterProbe(inner: StorageAdapter): AdapterProbe {
  const log: AdapterOp[] = [];
  const syncFaults: ((op: AdapterOp) => boolean)[] = [];

  function record(op: AdapterOp['op'], key: string) {
    const call = { op, key, seq: log.length + 1 };
    log.push(call);
    if (takeMatching(syncFaults, match => match(call))) throw new Error('probe: sync throw');
  }

  return {
    adapter: {
      getItem(key) {
        record('getItem', key);
        return inner.getItem(key);
      },
      setItem(key, value) {
        record('setItem', key);
        return inner.setItem(key, value);
      },
      removeItem(key) {
        record('removeItem', key);
        return inner.removeItem(key);
      },
    },
    log,
    throwSyncNext: match => { syncFaults.push(match); },
    mark: () => log.length,
    since: mark => log.slice(mark),
  };
}

type Timer = { due: number; fn: () => void };

export function createClock(start = 0): ClockDouble {
  let now = start;
  let delayed = false;
  let failNextArm = false;
  const timers = new Map<unknown, Timer>();

  return {
    clock: {
      now: () => now,
      setTimeout(fn, ms) {
        if (failNextArm) {
          failNextArm = false;
          throw new Error('clock: setTimeout');
        }
        const handle = Symbol();
        timers.set(handle, { due: now + Math.max(0, ms), fn });
        return handle;
      },
      clearTimeout: handle => { timers.delete(handle); },
    },
    advance(ms) {
      const target = now + Math.max(0, ms);
      while (!delayed) {
        let next: [unknown, Timer] | undefined;
        for (const timer of timers) {
          if (timer[1].due <= target && (!next || timer[1].due < next[1].due)) next = timer;
        }
        if (!next) break;
        const [handle, timer] = next;
        timers.delete(handle);
        now = Math.max(now, timer.due);
        timer.fn();
      }
      now = Math.max(now, target);
    },
    delayTimers: on => { delayed = on; },
    throwOnNextSetTimeout: () => { failNextArm = true; },
    pending: () => timers.size,
  };
}

type FileFault = Fault & { changeBytesTo?: string | null };

export function createFileDouble(initial: string | null): FileDouble {
  let bytes = initial;
  let syncWriteFault = false;
  let writeFault: FileFault | undefined;
  let remainingTextFaults = 0;
  let remainingGetFileFaults = 0;
  let existsOverride: boolean | 'throw' | undefined;
  const calls = { getFile: 0, text: 0, write: 0, exists: 0 };
  const holds: { op: FileOp; control: ReturnType<typeof createHoldControl<FileFault | undefined>> }[] = [];

  function throwFileFault(fault: FileFault): never {
    if (fault.changeBytesTo !== undefined) bytes = fault.changeBytesTo;
    throw fault.error;
  }

  async function waitForHold(op: FileOp) {
    const hold = takeMatching(holds, entry => entry.op === op);
    const fault = await hold?.control.arrive();
    if (fault) throwFileFault(fault);
  }

  async function finishWrite(value: string, fault: FileFault | undefined) {
    await waitForHold('write');
    if (fault) throwFileFault(fault);
    bytes = value;
  }

  const file = {
    async text() {
      calls.text += 1;
      const fail = remainingTextFaults > 0;
      if (fail) remainingTextFaults -= 1;
      await waitForHold('text');
      if (fail || bytes === null) throw new Error('file: text');
      return bytes;
    },
    write(value: string) {
      calls.write += 1;
      if (syncWriteFault) {
        syncWriteFault = false;
        throw new Error('file: sync write');
      }
      const fault = writeFault;
      writeFault = undefined;
      return finishWrite(value, fault);
    },
    get exists() {
      calls.exists += 1;
      if (existsOverride === 'throw') throw new Error('file: exists');
      return existsOverride ?? (bytes !== null);
    },
  };

  return {
    async getFile() {
      calls.getFile += 1;
      if (remainingGetFileFaults > 0) {
        remainingGetFileFaults -= 1;
        throw new Error('file: getFile');
      }
      return file;
    },
    bytes: () => bytes,
    holdNext(op) {
      const control = createHoldControl<FileFault | undefined>(() => undefined);
      holds.push({ op, control });
      return {
        arrived: control.arrived,
        release: () => control.release(undefined),
        fail: (error = new Error('file: held operation failed'), changeBytesTo?: string | null) => {
          control.release({ error, changeBytesTo });
        },
      };
    },
    throwSyncOnNextWrite: () => { syncWriteFault = true; },
    rejectNextWrite: changeBytesTo => { writeFault = { error: new Error('file: write rejected'), changeBytesTo }; },
    failText: times => { remainingTextFaults = times; },
    existsReturns: value => { existsOverride = value; },
    failGetFile: times => { remainingGetFileFaults = times; },
    calls,
  };
}

export function createAuthClientFactory(): AuthClientFactory {
  const options: HostClientOptions[] = [];
  const requests: AuthClientFactory['requests'] = [];
  const responses: { match: FetchMatch; reply: () => Promise<Response> | Response }[] = [];
  const holds: { match: FetchMatch; control: ReturnType<typeof createHoldControl<Response>> }[] = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    requests.push({ url, method, body });

    const held = takeMatching(holds, entry => entry.match(url, method));
    if (held) return held.control.arrive();
    const response = responses.find(entry => entry.match(url, method));
    if (response) return response.reply();
    throw new Error(`harness: unexpected fetch ${method} ${url}`);
  };

  return {
    newAuthClient(option) {
      options.push(option);
      return new AuthClient({
        ...option,
        url: 'http://127.0.0.1:54321/auth/v1',
        headers: { apikey: 'k', Authorization: 'Bearer k' },
        fetch,
      });
    },
    options,
    requests,
    respond(match, reply) {
      responses.unshift({ match, reply });
    },
    hold(match) {
      const control = createHoldControl(() => Response.json({}));
      holds.push({ match, control });
      return { arrived: control.arrived, release: control.release };
    },
  };
}

// The SDK looks up these methods on the same object for every call (helpers.js 132–157).
export function spyOnView(view: StorageView): ViewSpy {
  const calls: ViewCall[] = [];
  const trace: ViewSpy['trace'] = [];
  const gates: { match(call: ViewCall): boolean; control: ReturnType<typeof createHoldControl<void>> }[] = [];
  const listeners = new Set<{ match(call: ViewCall): boolean; resolve(call: ViewCall): void }>();
  const getItem = view.getItem.bind(view);
  const setItem = view.setItem.bind(view);
  const removeItem = view.removeItem.bind(view);

  function record(event: 'settled' | 'delivered', call: ViewCall) {
    trace.push({ ...call, event, n: trace.length + 1 });
  }

  async function observe<T>(call: ViewCall, invoke: () => T | Promise<T>): Promise<T> {
    const gate = takeMatching(gates, entry => entry.match(call));
    try {
      return await invoke();
    } finally {
      record('settled', call);
      if (gate) await gate.control.arrive();
      calls.push(call);
      record('delivered', call);
      for (const listener of listeners) {
        if (!listener.match(call)) continue;
        listeners.delete(listener);
        listener.resolve(call);
      }
    }
  }

  view.getItem = key => {
    const call: ViewCall = { op: 'getItem', key };
    return observe(call, async () => {
      const value = await getItem(key);
      call.value = value;
      return value;
    });
  };
  view.setItem = (key, value) => observe({ op: 'setItem', key, value }, () => setItem(key, value));
  view.removeItem = key => observe({ op: 'removeItem', key }, () => removeItem(key));

  return {
    calls,
    trace,
    onCall(match) {
      const signal = deferred<ViewCall>();
      listeners.add({ match, resolve: signal.resolve });
      return signal.promise;
    },
    gate(match) {
      const control = createHoldControl<void>(() => undefined);
      gates.push({ match, control });
      return { settled: control.arrived, release: () => control.release() };
    },
  };
}

export const STORAGE_KEY = 'sb-test-auth-token';
// SDK expiry checks use Date.now() and a 90-second refresh margin.
export const nowSec: () => number = () => Math.floor(Date.now() / 1000);
export const inRefreshMargin: () => number = () => nowSec() + 60;
export const expiredAt: () => number = () => nowSec() - 60;

export function sessionJson(overrides?: Partial<SessionFixture>): string {
  return JSON.stringify({
    access_token: 'at-1',
    refresh_token: 'rt-1',
    expires_at: nowSec() + 3600,
    user: { id: 'u1' },
    ...overrides,
  });
}

export function tokenResponse(overrides?: Partial<Pick<SessionFixture, 'access_token' | 'refresh_token'>>): Response {
  // A truthy expires_in is required by the SDK's session response parser.
  return Response.json({
    access_token: 'at-2',
    refresh_token: 'rt-2',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: nowSec() + 3600,
    user: { id: 'u1' },
    ...overrides,
  });
}

// The SDK treats HTTP 500–504, 520–530, and fetch rejections as retryable.
export function invalidGrant(): Response {
  return Response.json({
    error: 'invalid_grant',
    error_description: 'Invalid Refresh Token: Refresh Token Not Found',
  }, { status: 400 });
}

export const INVALID_SESSIONS: readonly (readonly [name: string, raw: string])[] = [
  ['not JSON', '{'],
  ['JSON null', 'null'],
  ['array', '[]'],
  ['expires_at 0', sessionJson({ expires_at: 0 })],
  ['expires_at negative', sessionJson({ expires_at: -1 })],
  ['expires_at 1e999', '{"access_token":"at-1","refresh_token":"rt-1","expires_at":1e999,"user":{"id":"u1"}}'],
  ['expires_at -1e999', '{"access_token":"at-1","refresh_token":"rt-1","expires_at":-1e999,"user":{"id":"u1"}}'],
  ['expires_at string', '{"access_token":"at-1","refresh_token":"rt-1","expires_at":"4102444800","user":{"id":"u1"}}'],
  ['access_token empty', sessionJson({ access_token: '' })],
  ['access_token missing', sessionJson({ access_token: undefined })],
  ['refresh_token null', '{"access_token":"at-1","refresh_token":null,"expires_at":4102444800,"user":{"id":"u1"}}'],
  ['refresh_token empty', sessionJson({ refresh_token: '' })],
  ['user missing', sessionJson({ user: undefined })],
  ['user.id empty', sessionJson({ user: { id: '' } })],
  ['user.id number', sessionJson({ user: { id: 1 } })],
  ['G120 user.__isUserNotAvailableProxy', sessionJson({ user: { id: 'u1', __isUserNotAvailableProxy: true } })],
];

export function settle(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

export function assertNoOpenHolds(): void {
  let open = 0;
  for (const hold of openHolds) {
    if (hold.reached) open += 1;
    hold.release();
  }
  if (open > 0) throw new Error(`harness: ${open} open hold${open === 1 ? '' : 's'}`);
}
