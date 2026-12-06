import type { AuthClientInstance, CleanupQueueApi, CleanupRequest, ClientRecord, Failures, HostCore } from './state';
import { changed, failuresOf, retire } from './views';

export type Ticket = Readonly<{ client: AuthClientInstance; snapshot: Failures }>;
type FailureOp = 'read' | 'shape' | 'write' | 'remove';
type IssuedTicket = { record: ClientRecord; baseline: Failures; request?: CleanupRequest };

function refuseCleanup(): never {
  throw new TypeError('cleanup refused');
}

export function createSignOut({ core, queue }: { core: HostCore; queue: CleanupQueueApi }): {
  beginSignOut(initial: unknown): Ticket | null;
  failedSince(ticket: Ticket, op: FailureOp): boolean;
  finishSignOut(ticket: Ticket, tag?: unknown): CleanupRequest;
  cleanup(tag: unknown): CleanupRequest;
} {
  const tickets = new WeakMap<Ticket, IssuedTicket>();
  let finishRequest: CleanupRequest | undefined;

  function beginSignOut(initial: unknown): Ticket | null {
    if (core.disposed || core.inTransition || core.inClock > 0 || core.inRound()) return null;
    const record = core.current;
    if (core.state !== 'signedIn' || !record) return null;

    let input;
    try {
      input = core.validateOutcomeInput(initial);
    } catch {
      return null;
    }

    let ticket: Ticket | null = null;
    core.endOwner(() => {
      const { id, kind, phase, data } = input;
      core.signOutRunId = id;
      core.leaving = record;
      core.current = null;
      core.state = 'signingOut';
      core.dropOwner(record);
      ticket = Object.freeze({ client: record.client, snapshot: failuresOf(record) });
      tickets.set(ticket, { record, baseline: failuresOf(record) });
      core.callHook('signOutAccepted', record);
      core.post({ id, kind, phase, data, seq: ++core.nextSeq, notice: null, canRetry: false });
    });
    return ticket;
  }

  function failedSince(ticket: Ticket, op: FailureOp): boolean {
    const issued = tickets.get(ticket);
    if (!issued) throw new TypeError('unknown ticket');
    return changed(issued.record, issued.baseline, op);
  }

  function refusedFinish(): CleanupRequest {
    const tag = Object.freeze({ kind: 'signout' as const, run: core.signOutRunId ?? '' });
    return Object.freeze({ seq: 0, tag, result: Promise.resolve('incomplete' as const) });
  }

  function finishSignOut(ticket: Ticket): CleanupRequest {
    const issued = tickets.get(ticket);
    if (issued?.request) return issued.request;
    if (!issued) return refusedFinish();
    if (core.disposed || core.inTransition || core.inClock > 0) return refusedFinish();

    const run = core.signOutRunId!;
    const reservation = queue.reserve({ kind: 'signout', run }, run);
    issued.request = reservation.request;
    finishRequest = reservation.request;
    core.finishRegistering = true;

    const { record } = issued;
    retire(core, record);
    const done = () => { core.finishRegistering = false; };
    if (core.disposed) {
      done();
      queue.settleDisposed(reservation, record.drain);
      return reservation.request;
    }

    try {
      queue.runReserved(reservation, record.drain, done);
    } catch {
      if (core.disposed) {
        done();
        queue.settleDisposed(reservation, record.drain);
      } else {
        queue.fallback(reservation, record.drain, done);
      }
    }
    return reservation.request;
  }

  function cleanup(tag: unknown): CleanupRequest {
    if (core.disposed || core.inTransition || core.inClock > 0) refuseCleanup();
    if (core.state !== 'signingOut' || !finishRequest || core.finishRegistering) refuseCleanup();

    const previous = core.inTransition;
    core.inTransition = true;
    let kind: PropertyDescriptor | undefined;
    let run: PropertyDescriptor | undefined;
    try {
      kind = Object.getOwnPropertyDescriptor(tag, 'kind');
      run = Object.getOwnPropertyDescriptor(tag, 'run');
    } catch {
      refuseCleanup();
    } finally {
      core.inTransition = previous;
    }

    if (!kind || !('value' in kind) || kind.value !== 'signout') refuseCleanup();
    if (!run || !('value' in run) || typeof run.value !== 'string' || run.value !== core.signOutRunId) refuseCleanup();
    return queue.enqueue({ kind: 'signout', run: run.value }, run.value);
  }

  return { beginSignOut, failedSince, finishSignOut, cleanup };
}
