import type { Classification, Marker } from '../installGuard';
import type {
  AuthClientInstance, CleanupQueueApi, CleanupRequest, ClientRecord, Clock, HostCore, Outcome, StorageAdapter,
} from './state';
import { changed, failuresOf, isValidSession, retire } from './views';

type StartupDeps = {
  core: HostCore;
  queue: CleanupQueueApi;
  marker: Marker;
  raw: StorageAdapter;
  storageKey: string;
  clock: Clock;
  newRecord: () => ClientRecord;
  newDeadClient: () => AuthClientInstance;
};

type Generation = {
  gen: number;
  outcome: Outcome;
  deadlineAt: number;
  timers: Map<'start' | 'marker', unknown>;
  provisional?: ClientRecord;
  flight?: Promise<void>;
  resolve?: () => void;
};

const START_MS = 20_000;
const MARKER_MS = 5_000;
const VERIFIED = 'verified-v1';
const NEUTRAL = 'signed-out-v1';
const RUN_VALUES = new Set(['signed-out-unconfirmed-v1', 'signed-out-unconfirmed-reload-v1', 'signed-out-reload-v1']);

function accessToken(snapshot: string | null): string | null {
  if (snapshot === null) return null;
  try {
    const token: unknown = JSON.parse(snapshot)?.access_token;
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export function createStartup({ core, queue, marker, raw, storageKey, clock, newRecord, newDeadClient }: StartupDeps):
  { start(): null | undefined; restart(): undefined | Promise<void> } {
  let started = false;
  let generation: Generation | undefined;
  const recordings = new Set<Promise<Classification>>();

  const now = () => core.callClock(() => clock.now());
  const live = (g: Generation) => !core.disposed && core.startGen === g.gen
    && (core.state === 'starting' || core.state === 'cleaning');

  function retireProvisional(g: Generation): void {
    if (!g.provisional) return;
    const record = g.provisional;
    g.provisional = undefined;
    retire(core, record);
  }

  function check(g: Generation): boolean {
    if (live(g) && now() < g.deadlineAt && live(g)) return true;
    retireProvisional(g);
    return false;
  }

  function clearTimer(g: Generation, kind: 'start' | 'marker'): void {
    if (!g.timers.has(kind)) return;
    const handle = g.timers.get(kind);
    g.timers.delete(kind);
    core.callClock(() => clock.clearTimeout(handle));
  }

  function arm(g: Generation, kind: 'start' | 'marker', delay: number): boolean {
    let handle: unknown;
    try {
      handle = core.callClock(() => clock.setTimeout(() => {
        g.timers.delete(kind);
        if (core.inRound()) core.defer(() => fail(g));
        else fail(g);
      }, delay));
    } catch {
      return false;
    }
    g.timers.set(kind, handle);
    // The clock can dispose the host before returning its newly armed handle.
    if (live(g)) return true;
    clearTimer(g, kind);
    return false;
  }

  function finish(
    g: Generation,
    state: 'startFailed' | 'signedOut' | 'signedIn',
    options: { adopted?: ClientRecord; normalized?: true } = {},
  ): void {
    clearTimer(g, 'start');
    clearTimer(g, 'marker');
    if (!live(g)) return;

    const visible = core.snapshot().outcome;
    const latest = visible?.id === g.outcome.id ? visible : g.outcome;
    const failed = state === 'startFailed';
    core.commit(() => {
      core.state = state;
      g.outcome = {
        ...latest,
        notice: failed ? 'failed' : null,
        canRetry: failed,
        ...(!failed && { result: 'clean' }),
      };
      core.post(g.outcome);
      g.resolve?.();
      if (options.normalized) core.mustNormalize = false;
      if (options.adopted) {
        core.provisional = null;
        g.provisional = undefined;
        core.current = options.adopted;
        core.makeOwner(options.adopted);
        core.callHook('adopted', options.adopted);
      }
    });
  }

  function fail(g: Generation): void {
    if (!live(g)) return;
    retireProvisional(g);
    if (!live(g)) return;
    finish(g, 'startFailed');
  }

  core.onDispose(() => {
    if (!generation) return;
    clearTimer(generation, 'start');
    clearTimer(generation, 'marker');
    retireProvisional(generation);
    generation.resolve?.();
  });

  function atStartTime(run: (deadlineAt: number) => void, defer: boolean): void {
    const deadlineAt = now() + START_MS;
    if (defer) core.defer(() => run(deadlineAt));
    else run(deadlineAt);
  }

  function begin(deadlineAt: number, predecessor?: Generation): Promise<void> | undefined {
    if (core.disposed) return undefined;
    let g: Generation | undefined;
    core.commit(() => {
      const seq = ++core.nextSeq;
      const outcome: Outcome = {
        id: `startup:${seq}`,
        kind: 'startup',
        seq,
        notice: null,
        canRetry: false,
        ...(predecessor ? {
          data: { predecessor: predecessor.outcome.id, startupMarker: core.snapshot().startupMarker },
        } : { result: 'pending', data: {} }),
      };
      const next: Generation = { gen: ++core.startGen, deadlineAt, outcome, timers: new Map() };
      if (predecessor) next.flight = new Promise(resolve => { next.resolve = resolve; });
      g = next;
      generation = next;
      core.state = 'starting';
      core.post(outcome);

      const remaining = deadlineAt - now();
      if (!live(next)) return;
      if (remaining <= 0 || !arm(next, 'start', remaining)) fail(next);
    });

    const current = g;
    if (current && check(current)) {
      void run(current).catch(() => {
        if (check(current)) fail(current);
      });
    }
    return current?.flight;
  }

  function start(): null | undefined {
    if (core.disposed || core.inTransition || core.inClock > 0) return null;
    if (started) return null;
    started = true;
    atStartTime(deadlineAt => { begin(deadlineAt); }, core.inRound());
    return undefined;
  }

  function retry(deadlineAt?: number): undefined | Promise<void> {
    if (generation?.flight && live(generation)) return generation.flight;
    if (core.state !== 'startFailed' || !generation) return undefined;
    return begin(deadlineAt ?? now() + START_MS, generation);
  }

  function restart(): undefined | Promise<void> {
    if (core.disposed || core.inTransition || core.inClock > 0) return undefined;
    if (core.inRound()) {
      return new Promise(resolve => atStartTime(deadlineAt => {
        const flight = retry(deadlineAt);
        if (flight) void flight.then(resolve);
        else resolve();
      }, true));
    }
    return retry();
  }

  function record(classification: Classification): Classification {
    const pinned = core.pinned;
    if ('value' in classification) {
      const isRunValue = RUN_VALUES.has(classification.value);
      if (isRunValue) core.mustNormalize = true;
      if (typeof pinned !== 'object' || (isRunValue && !RUN_VALUES.has(pinned.value))) {
        core.pinned = classification;
      }
    } else if ('absent' in classification && pinned === 'unknown') {
      core.pinned = 'absent';
    }
    return classification;
  }

  async function run(g: Generation): Promise<void> {
    await marker.idle();
    if (!check(g)) return;
    await Promise.all([...recordings]);
    if (!check(g)) return;
    await queue.tail();
    if (!check(g)) return;

    const markerDeadline = now() + MARKER_MS;
    if (!live(g)) return;
    if (!arm(g, 'marker', MARKER_MS)) {
      fail(g);
      return;
    }
    if (!check(g)) return;
    const settled = marker.classify();
    const recorded = settled.then(record);
    recordings.add(recorded);
    const remove = () => { recordings.delete(recorded); };
    void recorded.then(remove, () => {
      core.lifecycleErrors += 1;
      remove();
    });

    const classification = await recorded;
    if (!check(g)) return;
    const inTime = now() < markerDeadline;
    if (!check(g)) return;
    clearTimer(g, 'marker');
    if (!check(g)) return;
    if (!inTime) {
      fail(g);
      return;
    }

    const startupMarker = typeof core.pinned === 'object' ? core.pinned.value : null;
    g.outcome = { ...g.outcome, data: { ...g.outcome.data, startupMarker } };
    core.publishPinned(g.outcome.id);
    if (!check(g)) return;

    if ('unreadable' in classification) {
      fail(g);
    } else if ('value' in classification && classification.value === VERIFIED
      && !core.mustNormalize && !core.mustClean && !core.hasObligation()) {
      await verified(g);
    } else {
      await clean(g);
    }
  }

  async function verified(g: Generation): Promise<void> {
    let bytes: string | null;
    try {
      bytes = await raw.getItem(storageKey);
    } catch {
      if (check(g)) fail(g);
      return;
    }
    if (!check(g)) return;
    if (bytes === null) return clean(g);
    if (!isValidSession(bytes)) return clean(g, bytes);

    const record = newRecord();
    g.provisional = record;
    if (live(g)) core.provisional = record;
    if (!check(g)) return;
    const before = failuresOf(record);
    const result = await record.client.initialize();
    if (!check(g)) return;

    if (changed(record, before, 'read')) {
      fail(g);
    } else if (changed(record, before, 'shape') || changed(record, before, 'remove') || record.lastMain !== 'valid') {
      retireProvisional(g);
      if (check(g)) await clean(g);
    } else if (result.error) {
      fail(g);
    } else if (core.mustClean || core.hasObligation()) {
      retireProvisional(g);
      if (check(g)) await clean(g, bytes);
    } else {
      finish(g, 'signedIn', { adopted: record });
    }
  }

  async function clean(g: Generation, snapshot?: string): Promise<void> {
    core.commit(() => {
      core.mustClean ??= { since: core.nextSeq };
      core.state = 'cleaning';
    });
    if (!check(g)) return;

    let bytes: string | null = snapshot ?? null;
    if (snapshot === undefined) {
      try {
        bytes = await raw.getItem(storageKey);
      } catch {
        // Cleanup was already selected. A failed read only prevents revocation.
      }
      if (!check(g)) return;
    }

    let request: CleanupRequest;
    try {
      request = queue.enqueue({ kind: 'startup' }, g.outcome.id);
    } catch {
      fail(g);
      return;
    }
    if (!check(g)) return;
    g.outcome = { ...g.outcome, request: { seq: request.seq, tag: request.tag }, result: 'pending' };
    void revoke(g, accessToken(bytes));

    const result = await request.result;
    if (!check(g)) return;
    g.outcome = { ...g.outcome, result };
    if (result === 'incomplete') {
      finish(g, 'startFailed');
      return;
    }
    if (core.mustNormalize) {
      await marker.write(NEUTRAL);
      if (!check(g)) return;
      const bytesOnDisk = await marker.readAfterWrites();
      if (!check(g)) return;
      if (bytesOnDisk !== NEUTRAL) {
        fail(g);
        return;
      }
      finish(g, 'signedOut', { normalized: true });
    } else {
      finish(g, 'signedOut');
    }
  }

  async function revoke(g: Generation, token: string | null): Promise<void> {
    if (token === null) return;
    let client: AuthClientInstance | undefined;
    try {
      client = newDeadClient();
      if (check(g)) await client.admin.signOut(token, 'local');
    } catch {
      // Best effort. The verified storage cleanup decides the outcome.
    } finally {
      if (client) {
        try {
          await client.dispose();
        } catch {
          // Revocation disposal cannot affect verified cleanup.
        }
      }
    }
  }

  return { start, restart };
}
