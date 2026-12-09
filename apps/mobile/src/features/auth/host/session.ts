import { isAuthRefreshDiscardedError, isAuthRetryableFetchError } from '@supabase/auth-js';
import type { Marker } from '../installGuard';
import type { ClientsModule } from './clients';
import { host2Required, rejectHost2Required } from './data';
import type { CleanupQueueApi, CleanupRequest, ClientRecord, Clock, Handle, HostCore, StorageAdapter } from './state';
import { changed, failuresOf, retire, validSessionShape } from './views';

type SessionFields = { userId: string; email: string | null; accessToken: string };
type SessionVerdict = { kind: 'session' } & SessionFields;
type NoSessionVerdict = { kind: 'ended'; cause: 'refused' | 'absent' }
  | { kind: 'transient'; reason: 'fault' | 'discard' }
  | { kind: 'unpersisted' | 'stale' | 'timeout' };
type ReadVerdict = SessionVerdict | NoSessionVerdict;

export type ReadResult = (NoSessionVerdict | (SessionVerdict & { rev: number })) & { deadline: number };
type EndResult = 'ended' | 'live' | 'transient' | 'stale' | 'timeout';

export type SessionModule = {
  readSession(handle: Handle, purpose: 'derive' | 'termination' | 'session', opts?: { deadline?: number }): Promise<ReadResult>;
  sessionOf(handle: Handle | null): Promise<SessionFields | null>;
  sessionStatus(handle: Handle | null): 'ok' | 'unpersisted' | 'none';
  endSession(handle: Handle, opts?: { deadline?: number }): Promise<EndResult>;
  retryCleanup(outcomeId: string, requestSeq: number): CleanupRequest | null;
  teardown(): void;
};

type SessionDeps = {
  core: HostCore;
  clients: ClientsModule;
  rawStorage: StorageAdapter;
  storageKey: string;
  clock: Clock;
  queue: CleanupQueueApi;
  marker: Marker;
};

export const unavailableSession: SessionModule = {
  readSession: rejectHost2Required,
  sessionOf: rejectHost2Required,
  sessionStatus: host2Required,
  endSession: rejectHost2Required,
  retryCleanup: host2Required,
  teardown() {},
};

const READ_MS = 15_000;
const fault = { kind: 'transient', reason: 'fault' } as const;
const stale = { kind: 'stale' } as const;
const timeout = { kind: 'timeout' } as const;
const unpersisted = { kind: 'unpersisted' } as const;

type Operation = {
  settled: boolean;
  deadline: number;
  handle: unknown;
  resolve(verdict: ReadVerdict): void;
};

type CompleteRead = (op: Operation, verdict: ReadVerdict) => void;

function carriedDeadline(opts?: { deadline?: number }): number | undefined {
  let carried: number | undefined;
  try {
    carried = opts?.deadline;
  } catch {
    throw new TypeError('bad deadline');
  }
  if (carried !== undefined && !Number.isFinite(carried)) throw new TypeError('bad deadline');
  return carried;
}

export function createSession({ core, clients, rawStorage, storageKey, clock, queue, marker }: SessionDeps): SessionModule {
  const pending = new Set<Operation>();

  function busy(): boolean {
    return core.inTransition || core.inClock > 0;
  }

  function guard(): void {
    if (busy()) throw new TypeError('host busy');
  }

  function owner(handle: Handle | null): ClientRecord | null {
    return core.isOwner(handle) ? core.tokenOwner() : null;
  }

  function sampleClock(): number {
    try {
      return core.callClock(() => clock.now());
    } catch {
      return NaN;
    }
  }

  function clearTimer(handle: unknown): void {
    try {
      core.callClock(() => clock.clearTimeout(handle));
    } catch {
      core.lifecycleErrors += 1;
    }
  }

  function makeInert(op: Operation): void {
    op.settled = true;
    pending.delete(op);
  }

  function settle(op: Operation, verdict: ReadVerdict): void {
    if (op.settled) return;
    makeInert(op);
    if (op.handle !== null) clearTimer(op.handle);
    op.resolve(core.disposed ? stale : verdict);
  }

  function withinBudget(op: Operation): boolean {
    if (op.settled) return false;
    const t = sampleClock();
    if (!Number.isFinite(t)) settle(op, fault);
    if (op.settled) return false;
    if (t < op.deadline) return true;
    settle(op, timeout);
    return false;
  }

  function startRead<T>(
    handle: Handle,
    record: ClientRecord,
    carried: number | undefined,
    project: (verdict: ReadVerdict, deadline: number) => T,
    complete: CompleteRead,
  ): Promise<T> {
    return new Promise(resolve => {
      const op: Operation = {
        settled: false,
        deadline: 0,
        handle: null,
        resolve: verdict => resolve(project(verdict, op.deadline)),
      };
      pending.add(op);
      const now = sampleClock();
      if (!Number.isFinite(now)) {
        settle(op, fault);
        return;
      }

      op.deadline = Math.min(now + READ_MS, carried ?? Infinity);
      if (op.settled) return;
      if (now >= op.deadline) {
        settle(op, timeout);
        return;
      }

      let timer: unknown;
      try {
        timer = core.callClock(() => clock.setTimeout(() => settle(op, timeout), op.deadline - now));
      } catch {
        settle(op, fault);
        return;
      }
      if (op.settled) {
        clearTimer(timer);
        return;
      }
      op.handle = timer;
      if (!withinBudget(op)) return;
      if (owner(handle) !== record) {
        settle(op, stale);
        return;
      }
      void classify(op, handle, record, complete).catch(() => {
        core.lifecycleErrors += 1;
        settle(op, fault);
      });
    });
  }

  async function classify(op: Operation, handle: Handle, record: ClientRecord, complete: CompleteRead): Promise<void> {
    const before = failuresOf(record);
    let response: Awaited<ReturnType<ClientRecord['client']['getSession']>> | undefined;
    try {
      response = await record.client.getSession();
    } catch {
      // An SDK throw is a fault unless ownership, persistence or time has changed.
    }
    if (!withinBudget(op)) return;
    if (owner(handle) !== record) return complete(op, stale);
    if (record.persistFailed) return complete(op, unpersisted);
    if (response === undefined) return complete(op, fault);

    const { data: { session }, error } = response;
    if (validSessionShape(session)) {
      const email = session.user.email;
      return complete(op, {
        kind: 'session',
        userId: session.user.id,
        email: typeof email === 'string' ? email : null,
        accessToken: session.access_token,
      });
    }
    if (changed(record, before, 'read')) return complete(op, fault);
    if (isAuthRefreshDiscardedError(error)) return complete(op, { kind: 'transient', reason: 'discard' });
    if (isAuthRetryableFetchError(error)) return complete(op, fault);

    if (record.readSuspect) {
      let raw: string | null | undefined;
      try {
        raw = await rawStorage.getItem(storageKey);
      } catch {
        // A failed raw read is no evidence that the session is gone.
      }
      if (!withinBudget(op)) return;
      if (owner(handle) !== record) return complete(op, stale);
      if (record.persistFailed) return complete(op, unpersisted);
      if (!freshEvidence(raw)) return complete(op, fault);
    }

    complete(op, { kind: 'ended', cause: error ? 'refused' : 'absent' });
  }

  function freshEvidence(raw: string | null | undefined): boolean {
    if (raw === undefined) return false;
    if (raw === null) return true;
    let session: unknown;
    try {
      session = JSON.parse(raw);
    } catch {
      return true;
    }
    return !validSessionShape(session) || session.expires_at * 1000 <= Date.now();
  }

  async function readSession(
    handle: Handle, purpose: 'derive' | 'termination' | 'session', opts?: { deadline?: number },
  ): Promise<ReadResult> {
    guard();
    if (purpose !== 'derive' && purpose !== 'termination' && purpose !== 'session') throw new TypeError('bad purpose');
    const carried = carriedDeadline(opts);
    const record = owner(handle);
    if (!record) return { ...stale, deadline: carried ?? 0 };
    if (record.persistFailed) return { ...unpersisted, deadline: carried ?? 0 };

    const rev = clients.sessionEventRev();
    const canDeliver = () => owner(handle) === record && clients.sessionEventRev() === rev && !record.persistFailed;
    return startRead<ReadResult>(handle, record, carried, (verdict, deadline) => {
      if (verdict.kind !== 'session') return { ...verdict, deadline };
      if (purpose === 'termination' && canDeliver()) {
        clients.enqueue({ kind: 'sessionConfirmed', handle, rev, canDeliver });
      }
      return { ...verdict, rev, deadline };
    }, settle);
  }

  function sessionStatus(handle: Handle | null): 'ok' | 'unpersisted' | 'none' {
    const record = owner(handle);
    if (!record) return 'none';
    return record.persistFailed ? 'unpersisted' : 'ok';
  }

  async function sessionOf(handle: Handle | null): Promise<SessionFields | null> {
    guard();
    if (handle === null) return null;
    const result = await readSession(handle, 'session');
    if (result.kind !== 'session' || sessionStatus(handle) !== 'ok') return null;
    const { userId, email, accessToken } = result;
    return { userId, email, accessToken };
  }

  function endOwner(record: ClientRecord): void {
    core.endOwner(() => {
      core.mustClean ??= { since: core.nextSeq };
      marker.queueWrite('signed-out-v1');
      retire(core, record);
      core.state = 'signedOut';
      const seq = ++core.nextSeq;
      const id = 'ended:' + seq;
      const tag = { kind: 'ended' } as const;
      core.post({ id, kind: 'ended', seq, notice: null, canRetry: false });
      try {
        queue.enqueue(tag, id);
      } catch {
        core.commitFallback({ seq, tag, outcomeId: id });
      }
    });
  }

  function commitEnd(op: Operation, handle: Handle, record: ClientRecord, verdict: ReadVerdict): void {
    // Disable timer settlement before clearing the handle or notifying listeners.
    makeInert(op);
    if (op.handle !== null) clearTimer(op.handle);
    let result: ReadVerdict = fault;
    try {
      const t = sampleClock();
      if (!Number.isFinite(t) || t >= op.deadline) {
        result = timeout;
      } else if (core.disposed || owner(handle) !== record) {
        result = stale;
      } else {
        endOwner(record);
        result = verdict;
      }
    } catch {
      core.lifecycleErrors += 1;
      if (owner(handle) !== record) result = verdict;
    } finally {
      op.resolve(result);
    }
  }

  async function endSession(handle: Handle, opts?: { deadline?: number }): Promise<EndResult> {
    guard();
    const carried = carriedDeadline(opts);
    if (!owner(handle)) return 'stale';
    await null;
    const record = owner(handle);
    if (!record) return 'stale';
    if (record.persistFailed) {
      endOwner(record);
      return 'ended';
    }

    return startRead<EndResult>(handle, record, carried, verdict => {
      if (verdict.kind === 'session') return 'live';
      if (verdict.kind === 'unpersisted') return 'ended';
      return verdict.kind;
    }, (op, verdict) => {
      if (verdict.kind === 'ended' || verdict.kind === 'unpersisted') {
        commitEnd(op, handle, record, verdict);
      } else {
        settle(op, verdict);
      }
    });
  }

  function retryCleanup(outcomeId: string, requestSeq: number): CleanupRequest | null {
    if (core.disposed || busy() || core.attempt !== null || !core.claimRetry(outcomeId, requestSeq)) return null;
    try {
      return queue.enqueue({ kind: 'retry' }, outcomeId);
    } catch {
      core.releaseRetryClaim();
      return null;
    }
  }

  function teardown(): void {
    for (const op of pending) settle(op, stale);
  }

  return { readSession, sessionOf, sessionStatus, endSession, retryCleanup, teardown };
}
