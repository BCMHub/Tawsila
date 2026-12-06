import type { CleanupQueueApi, CleanupTag, Clock, HostCore, Reservation, StorageAdapter } from './state';

type RequestRecord = Omit<Reservation, 'prev' | 'releaseBarrier'>;
type Run = RequestRecord & {
  releaseBarrier?: Reservation['releaseBarrier'];
  deadlinePublished: boolean;
};
type Verdict = Awaited<Run['request']['result']>;

const CLEANUP_DEADLINE_MS = 15_000;
const noop = () => undefined;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function refuse(): never {
  throw new TypeError('cleanup refused');
}

export function createCleanupQueue({ core, raw, storageKey, clock }: {
  core: HostCore;
  raw: StorageAdapter;
  storageKey: string;
  clock: Clock;
}): CleanupQueueApi {
  const keys = [storageKey, `${storageKey}-user`, `${storageKey}-code-verifier`, `${storageKey}-flows-code-verifier`];
  const timers = new Map<number, unknown>();
  let tail = Promise.resolve();
  let registering = false;

  const stopped = () => core.disposed;

  function refuseClockReentry(): void {
    if (core.inClock > 0) refuse();
  }

  function makeRequest(seq: number, tag: CleanupTag, outcomeId: string): RequestRecord {
    const createdAt = core.callClock(() => clock.now());
    const result = deferred<Verdict>();
    const request = Object.freeze({ seq, tag: Object.freeze({ ...tag }), result: result.promise });
    return {
      seq, outcomeId, createdAt, deadlineAt: createdAt + CLEANUP_DEADLINE_MS,
      request, resolve: result.resolve,
    };
  }

  function clearTimer(seq: number): void {
    if (!timers.has(seq)) return;
    const handle = timers.get(seq);
    timers.delete(seq);
    core.callClock(() => clock.clearTimeout(handle));
  }

  function publishDeadline(run: Run): void {
    if (stopped() || run.deadlinePublished) return;
    run.deadlinePublished = true;
    core.publish(run.seq, 'deadline', 'incomplete');
  }

  function stageAndArm(run: Run): boolean {
    const undo = core.stageAttach({ seq: run.seq, tag: run.request.tag, outcomeId: run.outcomeId });
    let armFailure: { error: unknown } | undefined;
    try {
      const remaining = Math.max(0, run.deadlineAt - core.callClock(() => clock.now()));
      if (!core.disposed) {
        const handle = core.callClock(() => clock.setTimeout(() => {
          timers.delete(run.seq);
          publishDeadline(run);
        }, remaining));
        timers.set(run.seq, handle);
      }
    } catch (error) {
      armFailure = { error };
    }

    // Disposal during arming cannot clear a handle the clock has yet to return.
    if (core.disposed) {
      undo();
      clearTimer(run.seq);
      return false;
    }
    if (armFailure) {
      undo();
      clearTimer(run.seq);
      throw armFailure.error;
    }
    return true;
  }

  function settleRun(run: Run, verdict: Verdict): void {
    run.resolve(verdict);
    run.releaseBarrier?.();
  }

  function finalize(run: Run, observed: Verdict, opts?: { noDeadline: true }): void {
    clearTimer(run.seq);
    if (stopped()) {
      settleRun(run, 'incomplete');
      return;
    }
    if (!opts?.noDeadline && !run.deadlinePublished) {
      const now = core.callClock(() => clock.now());
      if (stopped()) {
        settleRun(run, 'incomplete');
        return;
      }
      if (now >= run.deadlineAt) {
        publishDeadline(run);
        if (stopped()) {
          settleRun(run, 'incomplete');
          return;
        }
      }
    }
    settleRun(run, observed);
    core.publish(run.seq, 'completion', observed);
  }

  async function physicalRun(): Promise<Verdict> {
    let observed: Verdict = 'clean';
    for (const key of keys) {
      if (stopped()) return 'incomplete';
      try {
        await raw.removeItem(key);
      } catch {
        observed = 'incomplete';
      }
    }
    for (const key of keys) {
      if (stopped()) return 'incomplete';
      try {
        if (await raw.getItem(key) !== null) observed = 'incomplete';
      } catch {
        observed = 'incomplete';
      }
    }
    return observed;
  }

  async function directRun(): Promise<void> {
    const submitted: Promise<unknown>[] = [];
    const operations = [raw.removeItem.bind(raw), raw.getItem.bind(raw)];
    submissions: for (const submit of operations) {
      for (const key of keys) {
        if (stopped()) break submissions;
        try {
          const pending = submit(key);
          void pending.catch(noop);
          submitted.push(pending);
        } catch {
          break submissions;
        }
      }
    }
    await Promise.allSettled(submitted);
  }

  function enqueue(tag: CleanupTag, outcomeId: string) {
    refuseClockReentry();
    if (core.disposed || registering) refuse();
    registering = true;
    let run: Run;
    try {
      run = { ...makeRequest(++core.nextSeq, tag, outcomeId), deadlinePublished: false };
      if (core.disposed || !stageAndArm(run)) refuse();
      const finished = tail.then(physicalRun).then(observed => finalize(run, observed));
      tail = finished.then(noop, noop);
    } finally {
      registering = false;
    }
    core.commitAttach(run.seq);
    return run.request;
  }

  function reserve(tag: CleanupTag, outcomeId: string): Reservation {
    refuseClockReentry();
    registering = true;
    const seq = ++core.nextSeq;
    const barrier = deferred<void>();
    const prev = tail;
    tail = barrier.promise;
    return Object.freeze({ ...makeRequest(seq, tag, outcomeId), prev, releaseBarrier: barrier.resolve });
  }

  function runReserved(res: Reservation, drain: Promise<void> | null, onRegistered: () => void): void {
    const run: Run = { ...res, deadlinePublished: false };
    let armed: boolean;
    try {
      armed = !core.disposed && stageAndArm(run);
    } finally {
      registering = false;
    }
    if (!armed) {
      onRegistered();
      settleDisposed(res, drain);
      return;
    }
    core.commitAttach(res.seq, onRegistered);
    void res.prev.then(async () => {
      const observed = await physicalRun();
      await drain;
      finalize(run, observed);
    }).catch(noop);
  }

  function fallback(res: Reservation, drain: Promise<void> | null, onRegistered: () => void): void {
    const run: Run = { ...res, deadlinePublished: false };
    registering = false;
    core.commitFallback({ seq: res.seq, tag: res.request.tag, outcomeId: res.outcomeId }, onRegistered);
    void res.prev.then(async () => {
      await drain;
      await directRun();
      finalize(run, 'incomplete', { noDeadline: true });
    });
  }

  function settleDisposed(res: Reservation, drain: Promise<void> | null): void {
    registering = false;
    void res.prev.then(async () => {
      await drain;
      res.resolve('incomplete');
      res.releaseBarrier();
    });
  }

  function onDispose(): void {
    for (const handle of timers.values()) core.callClock(() => clock.clearTimeout(handle));
    timers.clear();
  }

  return { enqueue, reserve, runReserved, fallback, settleDisposed, tail: () => tail, onDispose };
}
