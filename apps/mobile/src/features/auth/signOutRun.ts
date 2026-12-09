import { AppState } from 'react-native';
import { getHost, logoutObserver, type AuthHost } from '../../lib/supabase';
import { clearNativeRideDelivery, closeSharedRideIntake } from '../rides/pendingSharedRide';
import { marker, type Marker } from './installGuard';

export type SignOutOwner = NonNullable<ReturnType<AuthHost['ownerHandle']>>;
export type SignOutStart = 'started' | 'ignored';
export type SignOutSnapshot = Readonly<{
  id: string;
  mode: 'ticket' | 'local' | 'loss';
  t0: number;
  cycle: number;
  revision: number;
  phase: 'running' | 'stuck' | 'cleanup' | 'handoff' | 'reloading' | 'reload-exhausted';
  display: 'W1' | 'V1';
  busy: boolean;
}>;

export type SignOutRunOptions = {
  getHost?: () => AuthHost;
  marker?: Marker;
  scheduler?: AuthHost['clock'];
  appState?: {
    readonly currentState: string | null | undefined;
    addEventListener(event: 'change', listener: (state: string) => void): { remove(): void };
  };
  clearNative?: () => void;
  reload?: (reason: string) => Promise<void>;
  observer?: typeof logoutObserver;
  startLocal?: (owner: SignOutOwner) => SignOutStart;
};

export type SignOutRun = {
  getSnapshot(): SignOutSnapshot | null;
  subscribe(listener: () => void): () => void;
  start(owner: SignOutOwner): SignOutStart;
  retryOld(id: string, cycle: number): void;
  retryReload(id: string, cycle: number): void;
  installLossMode(host: AuthHost): void;
  /**
   * Call during loss/cleanup with the frame's ended outcome ID and request sequence.
   * The host guards stale requests. Every accepted result gates the handoff.
   */
  lossRetryCleanup(outcomeId: string, seq: number): ReturnType<AuthHost['retryCleanup']>;
  /** Claim enabled loss V1 in handoff or reload-exhausted using the frame's run ID and cycle. */
  retryLoss(id: string, cycle: number): void;
  /** Try again with the run ID and cycle from the current enabled V1 snapshot. */
  retry(id: string, cycle: number): void;
  dispose(): void;
};

type Ticket = NonNullable<ReturnType<AuthHost['beginSignOut']>>;
type Retirement = ReturnType<AuthHost['finishSignOut']>;
type Verdict = 'confirmed' | 'unconfirmed';
type Effects = Required<Pick<SignOutRunOptions, 'marker' | 'appState' | 'clearNative' | 'reload' | 'observer'>>;
type StagedRun = {
  host: AuthHost;
  generation: number;
  snapshot: SignOutSnapshot;
};
type HandoffRun = StagedRun & {
  effects: Effects;
  timers: Set<unknown>;
  markerAuthorized?: boolean;
  automaticReloads: number;
  stopWatchdog?: () => void;
};
type TicketRun = HandoffRun & {
  mode: 'ticket';
  ticket: Ticket;
  sdkOpen: boolean;
  provisional?: Promise<void>;
  verdict: Verdict;
  finishRetry?: unknown;
  retirement?: Retirement;
  cleanup?: Awaited<Retirement['result']>;
  cleanupRefusal?: unknown;
};
type LocalRun = HandoffRun & {
  mode: 'local';
  sheetOwner: SignOutOwner;
  outcomeAtTap: string | undefined;
  sawLoss: boolean;
  endedId?: string;
  reference?: { id: string; latestSeq: number };
  operation: 'ending' | 'first-cleanup' | 'retry-cleanup' | 'marker' | 'idle';
  cleanupSettled: boolean;
  endInFlight?: boolean;
  recoveringReference?: boolean;
  conservativeVerified: boolean;
  stopHost?: () => void;
};
type LossRun = HandoffRun & {
  mode: 'loss';
  outcomeId: string | undefined;
  retries: Set<Promise<unknown>>;
  progressQueued: boolean;
};
type ActiveRun = TicketRun | LocalRun | LossRun;
type Outcome = NonNullable<ReturnType<AuthHost['snapshot']>['outcome']>;

const localResult = 'signed-out-unconfirmed-reload-v1';
const conservativeResult = 'signed-out-unconfirmed-v1';

const sdkMs = 8_000;
const totalMs = 15_000;
const markerMs = 2_000;
const firstReloadRetryMs = 2_000;
const reloadIntervalMs = 5_000;
const manualReloadClaimMs = 2_000;
const automaticReloadLimit = 6;
const defaultScheduler: AuthHost['clock'] = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
let nextId = 0;

export function createSignOutRun(options: SignOutRunOptions = {}): SignOutRun {
  const scheduler = options.scheduler ?? defaultScheduler;
  const resolveHost = options.getHost ?? (() => getHost());
  const listeners = new Set<{ notify: () => void }>();
  let staged: (StagedRun & { owner: SignOutOwner }) | undefined;
  let stopLossMode: (() => void) | undefined;
  let active: ActiveRun | undefined;
  let generation = 0;

  function isCurrent(run: HandoffRun) {
    return generation === run.generation;
  }

  function publish(run: HandoffRun) {
    for (const listener of [...listeners]) {
      if (!isCurrent(run)) return;
      try { listener.notify(); } catch { /* A subscriber cannot interrupt sign-out. */ }
    }
  }

  function update(run: HandoffRun, change: Partial<Pick<SignOutSnapshot, 'phase' | 'display' | 'busy' | 'cycle'>>) {
    run.snapshot = Object.freeze({ ...run.snapshot, ...change, revision: run.snapshot.revision + 1 });
  }

  function cancelTimer(run: HandoffRun, handle: unknown) {
    if (run.timers.delete(handle)) scheduler.clearTimeout(handle);
  }

  function applyDeadline(run: ActiveRun) {
    if (run.mode === 'local' && run.operation === 'first-cleanup' && run.snapshot.phase === 'running') {
      update(run, { phase: 'stuck', display: 'V1', busy: false, cycle: run.snapshot.cycle + 1 });
    } else if (run.mode === 'ticket' && run.finishRetry !== undefined) {
      cancelTimer(run, run.finishRetry);
      run.finishRetry = undefined;
      update(run, { phase: 'stuck', display: 'V1', busy: false, cycle: run.snapshot.cycle + 1 });
    } else if (run.snapshot.display === 'W1') {
      update(run, { display: 'V1' });
    }
  }

  function getSnapshot() {
    const run = active;
    if (run) {
      // The first read after suspension can precede the queued timer callback.
      const elapsed = scheduler.now() >= run.snapshot.t0 + totalMs;
      if (!isCurrent(run)) return null;
      if (elapsed) applyDeadline(run);
      return run.snapshot;
    }
    if (!staged) return null;
    const { state, outcome } = staged.host.snapshot();
    return state === 'signingOut' && outcome?.kind === 'signout' && outcome.id === staged.snapshot.id
      ? staged.snapshot
      : null;
  }

  function scheduleAt(run: HandoffRun, deadline: number, continuation: () => void) {
    const handle = scheduler.setTimeout(() => {
      if (!isCurrent(run)) return;
      run.timers.delete(handle);
      continuation();
    }, Math.max(0, deadline - scheduler.now()));
    if (isCurrent(run)) run.timers.add(handle);
    else scheduler.clearTimeout(handle);
    return handle;
  }

  function enableV1(run: HandoffRun, phase: 'stuck' | 'handoff' | 'reload-exhausted') {
    update(run, { phase, display: 'V1', busy: false, cycle: run.snapshot.cycle + 1 });
    publish(run);
  }

  function stuck(run: HandoffRun) {
    run.stopWatchdog?.();
    enableV1(run, 'stuck');
  }

  function clearFailed(run: HandoffRun) {
    if (run.snapshot.mode === 'loss') {
      run.stopWatchdog?.();
      enableV1(run, 'handoff');
    } else {
      stuck(run);
    }
  }

  function clearForReload(run: HandoffRun) {
    try {
      run.effects.clearNative();
    } catch {
      return false;
    }
    return isCurrent(run);
  }

  function triggerReload(run: HandoffRun) {
    try {
      void run.effects.reload(run.snapshot.mode === 'loss' ? 'ended' : 'signout').catch(() => undefined);
    } catch {
      // A failed trigger leaves the current runtime in reloading.
    }
  }

  function exhaustReload(run: HandoffRun) {
    run.stopWatchdog?.();
    enableV1(run, 'reload-exhausted');
  }

  function watchReload(run: HandoffRun, firstTrigger: number) {
    const { appState } = run.effects;
    const firstRetry = firstTrigger + firstReloadRetryMs;
    let foreground = appState.currentState === 'active';
    let lastTrigger = firstTrigger;
    let claimed = false;
    let timer: unknown;
    let subscription: ReturnType<Effects['appState']['addEventListener']> | undefined;

    function watching() {
      return isCurrent(run) && run.stopWatchdog === stop;
    }

    function cancelTick() {
      if (timer === undefined) return;
      scheduler.clearTimeout(timer);
      timer = undefined;
    }

    function stop() {
      run.stopWatchdog = undefined;
      cancelTick();
      subscription?.remove();
    }

    function arm(deadline: number) {
      const handle = scheduler.setTimeout(() => {
        if (timer !== handle || !watching()) return;
        timer = undefined;
        retry();
      }, Math.max(0, deadline - scheduler.now()));
      if (watching()) timer = handle;
      else scheduler.clearTimeout(handle);
    }

    function retry() {
      if (!watching() || !foreground || claimed) return;
      const now = scheduler.now();
      // An activation delivered with the foreground tick shares its trigger.
      if (now < firstRetry || now === lastTrigger) return;
      claimed = true;
      cancelTick();
      if (!clearForReload(run)) {
        if (watching()) clearFailed(run);
        return;
      }
      lastTrigger = now;
      run.automaticReloads += 1;
      triggerReload(run);
      claimed = false;
      if (!watching()) return;
      if (run.automaticReloads >= automaticReloadLimit) exhaustReload(run);
      else arm(now + reloadIntervalMs);
    }

    run.stopWatchdog = stop;
    subscription = appState.addEventListener('change', state => {
      if (!watching()) return;
      const becameActive = !foreground && state === 'active';
      foreground = state === 'active';
      if (becameActive) retry();
    });
    if (watching()) arm(firstRetry);
    else subscription.remove();
  }

  function handoff(run: HandoffRun) {
    if (!clearForReload(run)) {
      if (isCurrent(run)) clearFailed(run);
      return;
    }
    update(run, { phase: 'reloading' });
    const now = scheduler.now();
    run.automaticReloads += 1;
    triggerReload(run);
    if (!isCurrent(run)) return;
    if (run.automaticReloads >= automaticReloadLimit) {
      exhaustReload(run);
      return;
    }
    watchReload(run, now);
    publish(run);
  }

  async function writeAndRead(run: HandoffRun, value: string, previousWrite?: Promise<void>) {
    const { marker } = run.effects;
    let write: Promise<void> | undefined;
    try {
      write = marker.write(value);
    } catch {
      // The ordered read can still certify a previous write.
    }

    if (write) {
      let timer: unknown;
      const timeout = new Promise<void>(resolve => {
        timer = scheduleAt(run, scheduler.now() + markerMs, resolve);
      });
      await Promise.race([write.catch(() => undefined), timeout]);
      cancelTimer(run, timer);
    }
    if (!isCurrent(run)) return;

    // The FIFO orders the physical read even when the final-write timer won.
    const read = (async () => marker.readAfterWrites())();
    const [observed] = await Promise.allSettled([read, previousWrite, write]);
    return observed.status === 'fulfilled' ? observed.value : undefined;
  }

  async function persistResult(run: TicketRun) {
    const value = await writeAndRead(run, run.verdict === 'confirmed' ? 'signed-out-reload-v1' : localResult, run.provisional);
    if (!isCurrent(run)) return;
    if (value === 'signed-out-unconfirmed-v1' || value === 'signed-out-unconfirmed-reload-v1'
      || (value === 'signed-out-reload-v1' && run.verdict === 'confirmed')) {
      run.markerAuthorized = true;
      handoff(run);
    } else {
      stuck(run);
    }
  }

  function failedReadOrShape(run: TicketRun) {
    return run.host.failedSince(run.ticket, 'read') || run.host.failedSince(run.ticket, 'shape');
  }

  async function drain(run: TicketRun, request: Retirement) {
    const cleanup = await request.result;
    if (!isCurrent(run)) return;
    run.cleanup = cleanup;
    if (failedReadOrShape(run)) run.verdict = 'unconfirmed';
    await persistResult(run);
  }

  function submitFinish(run: TicketRun, resubmit: boolean) {
    if (!isCurrent(run) || run.retirement) return;
    const request = run.host.finishSignOut(run.ticket);
    if (!isCurrent(run)) return;
    if (request.seq > 0) {
      run.retirement = request;
      void drain(run, request);
      return;
    }

    const deadline = run.snapshot.t0 + totalMs;
    if (!resubmit || scheduler.now() >= deadline) {
      stuck(run);
      return;
    }
    run.finishRetry = scheduleAt(run, scheduler.now() + 1, () => {
      run.finishRetry = undefined;
      if (scheduler.now() >= deadline) stuck(run);
      else submitFinish(run, true);
    });
  }

  function claimRetry(id: string, cycle: number, phase: 'stuck' | 'handoff' | 'reload-exhausted') {
    const run = active;
    if (!run || run.snapshot.phase !== phase || run.snapshot.busy
      || run.snapshot.id !== id || run.snapshot.cycle !== cycle) return;
    const { state, outcome } = run.host.snapshot();
    if (!isCurrent(run)) return;
    if (run.mode === 'ticket') {
      if (state !== 'signingOut' || outcome?.kind !== 'signout' || outcome.id !== id) return;
    } else if (run.mode === 'loss') {
      if (state !== 'signedOut' || outcome?.id !== run.outcomeId || !run.host.canAdmit()) return;
    } else if (phase === 'reload-exhausted') {
      if (state !== 'signedOut' || outcome?.id !== run.reference?.id) return;
    } else if (state !== 'signedOut' && (state !== 'signedIn' || !run.host.isOwner(run.sheetOwner))) {
      return;
    }
    update(run, { phase: phase === 'stuck' ? 'running' : phase, busy: true, cycle: cycle + 1 });
    publish(run);
    return isCurrent(run) ? run : undefined;
  }

  async function recoverOld(run: TicketRun) {
    if (run.cleanup === 'incomplete') {
      let request: ReturnType<AuthHost['cleanup']>;
      try {
        request = run.host.cleanup({ kind: 'signout', run: run.snapshot.id });
      } catch (error) {
        if (isCurrent(run)) {
          run.cleanupRefusal = error;
          stuck(run);
        }
        return;
      }
      const cleanup = await request.result;
      if (!isCurrent(run)) return;
      run.cleanup = cleanup;
    }
    if (run.markerAuthorized) handoff(run);
    else await persistResult(run);
  }

  function retryOld(id: string, cycle: number) {
    if (active?.mode !== 'ticket') return;
    const run = claimRetry(id, cycle, 'stuck');
    if (run?.mode !== 'ticket') return;
    if (!run.retirement) submitFinish(run, false);
    else void recoverOld(run);
  }

  function retryReload(id: string, cycle: number) {
    const run = claimRetry(id, cycle, 'reload-exhausted');
    if (!run) return;
    if (!clearForReload(run)) {
      if (isCurrent(run)) enableV1(run, 'reload-exhausted');
      return;
    }
    const releaseAt = scheduler.now() + manualReloadClaimMs;
    triggerReload(run);
    if (isCurrent(run)) scheduleAt(run, releaseAt, () => enableV1(run, 'reload-exhausted'));
  }

  function askSdk(run: TicketRun) {
    const { ticket, effects } = run;
    const { client } = ticket;
    const deadline = run.snapshot.t0 + sdkMs;
    const observe = effects.observer;

    try {
      run.provisional = effects.marker.write('signed-out-unconfirmed-v1');
      void run.provisional.catch(() => undefined);
    } catch {
      // A pre-enqueue failure does not preclude the SDK call.
    }
    if (!isCurrent(run)) return;

    run.sdkOpen = true;
    const timer = scheduleAt(run, deadline, () => close());
    function close(result?: Awaited<ReturnType<typeof client.signOut>>) {
      if (!isCurrent(run) || !run.sdkOpen) return;
      const withinDeadline = scheduler.now() < deadline;
      run.sdkOpen = false;
      cancelTimer(run, timer);
      observe.close(client);

      if (withinDeadline && result?.error === null) {
        // GoTrue's configured auth URL is fixed for this client.
        const { url } = client as unknown as { url: string };
        const { dispatches, responses } = observe.result(client);
        const [response] = responses;
        if (dispatches === 1 && responses.length === 1
          && response.status === 204 && response.redirected === false
          && (!response.url || response.url === `${url}/logout?scope=local`)
          && !failedReadOrShape(run)) {
          run.verdict = 'confirmed';
        }
      }
      submitFinish(run, true);
    }

    try {
      observe.arm(client, run.snapshot.id, deadline);
      if (!isCurrent(run)) return;
      const completion = client.signOut({ scope: 'local' });
      void completion.then(close, () => close());
    } catch {
      close();
    }
  }

  function localOutcome(run: LocalRun, outcome: Outcome | null = run.host.snapshot().outcome) {
    if (outcome?.kind !== 'ended' || outcome.id !== run.endedId || !outcome.request) return;
    run.reference ??= { id: outcome.id, latestSeq: outcome.request.seq };
    return outcome.request.seq === run.reference.latestSeq ? { outcome, reference: run.reference } : undefined;
  }

  function localStuck(run: LocalRun) {
    run.operation = 'idle';
    stuck(run);
  }

  function beginLocalMarker(run: LocalRun) {
    run.operation = 'marker';
    if (!run.snapshot.busy) {
      update(run, { phase: 'running', busy: true, cycle: run.snapshot.cycle + 1 });
      publish(run);
    }
    return isCurrent(run);
  }

  async function recoverWithoutReference(run: LocalRun) {
    run.recoveringReference = true;
    if (!run.conservativeVerified) {
      if (!beginLocalMarker(run)) return;
      run.markerAuthorized = false;
      const value = await writeAndRead(run, conservativeResult);
      if (!isCurrent(run)) return;
      run.conservativeVerified = value === conservativeResult;
    }
    localStuck(run);
  }

  async function persistLocalResult(run: LocalRun) {
    if (!beginLocalMarker(run)) return;
    run.conservativeVerified = false;
    const value = await writeAndRead(run, localResult);
    if (!isCurrent(run)) return;
    if (!localOutcome(run)) {
      await recoverWithoutReference(run);
    } else if (value === localResult) {
      run.markerAuthorized = true;
      run.operation = 'idle';
      handoff(run);
    } else {
      localStuck(run);
    }
  }

  function settleLocalCleanup(run: LocalRun) {
    if (run.cleanupSettled) return;
    run.cleanupSettled = true;
    void persistLocalResult(run);
  }

  function observeLocal(run: LocalRun) {
    if (!isCurrent(run)) return;
    const { outcome } = run.host.snapshot();
    if (!run.sawLoss && !run.host.isOwner(run.sheetOwner)) {
      run.sawLoss = true;
      // Only the delivery that lost this owner can establish the end's identity.
      if (outcome?.kind === 'ended' && outcome.id !== run.outcomeAtTap) run.endedId = outcome.id;
    }
    if (run.recoveringReference || run.operation === 'marker' || run.cleanupSettled) return;
    const current = localOutcome(run, outcome);
    if (run.operation === 'ending') return;
    if (current?.outcome.result === 'clean') settleLocalCleanup(run);
    else if (!current && run.operation === 'first-cleanup') void recoverWithoutReference(run);
  }

  async function endLocal(run: LocalRun) {
    run.operation = 'ending';
    run.stopHost ??= run.host.subscribe(() => observeLocal(run));
    try {
      run.endInFlight = true;
      await run.host.endSession(run.sheetOwner);
    } catch {
      // A refusal with the owner still current leaves only the local end to retry.
    } finally {
      run.endInFlight = false;
    }
    if (!isCurrent(run)) return;
    if (run.host.isOwner(run.sheetOwner)) {
      // The transition guard can refuse the subscription as well as the end.
      run.stopHost?.();
      run.stopHost = undefined;
      localStuck(run);
      return;
    }
    const current = localOutcome(run);
    if (!current) {
      await recoverWithoutReference(run);
    } else if (current.outcome.result === 'clean') {
      settleLocalCleanup(run);
    } else {
      run.operation = 'first-cleanup';
      if (scheduler.now() >= run.snapshot.t0 + totalMs) {
        applyDeadline(run);
        publish(run);
      }
    }
  }

  async function retryLocalCleanup(run: LocalRun, reference: NonNullable<LocalRun['reference']>) {
    run.operation = 'retry-cleanup';
    const request = run.host.retryCleanup(reference.id, reference.latestSeq);
    if (!isCurrent(run)) return;
    if (!request) {
      localStuck(run);
      return;
    }
    reference.latestSeq = request.seq;
    const result = await request.result;
    if (!isCurrent(run)) return;
    if (result === 'clean') {
      if (localOutcome(run)) settleLocalCleanup(run);
      else if (!run.cleanupSettled) await recoverWithoutReference(run);
    } else if (!run.cleanupSettled) {
      if (localOutcome(run)) localStuck(run);
      else await recoverWithoutReference(run);
    }
  }

  function retryLocal(id: string, cycle: number) {
    const run = claimRetry(id, cycle, 'stuck');
    if (run?.mode !== 'local' || run.operation === 'marker') return;
    if (run.host.isOwner(run.sheetOwner)) {
      void endLocal(run);
      return;
    }
    const current = run.recoveringReference && !run.conservativeVerified ? undefined : localOutcome(run);
    if (!current) {
      void recoverWithoutReference(run);
    } else if (run.recoveringReference) {
      run.recoveringReference = false;
      localStuck(run);
    } else if (!run.cleanupSettled) {
      if (current.outcome.result === 'clean') settleLocalCleanup(run);
      else void retryLocalCleanup(run, current.reference);
    } else if (!run.markerAuthorized) {
      void persistLocalResult(run);
    } else {
      handoff(run);
    }
  }

  function stage(host: AuthHost, mode: SignOutSnapshot['mode']): StagedRun {
    const t0 = scheduler.now();
    const id = `signout:${t0}:${++nextId}`;
    return {
      host,
      generation: ++generation,
      snapshot: Object.freeze({
        id, mode, t0, cycle: 0, revision: 0, phase: mode === 'loss' ? 'cleanup' : 'running', display: 'W1', busy: true,
      }),
    };
  }

  function setupRun(candidate: StagedRun): HandoffRun {
    return {
      ...candidate, timers: new Set(), automaticReloads: 0,
      effects: {
        marker: options.marker ?? marker,
        appState: options.appState ?? AppState,
        clearNative: options.clearNative ?? clearNativeRideDelivery,
        // Resolve Expo only at handoff, in the same turn as the platform clear.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        reload: options.reload ?? (reason => (require('expo') as typeof import('expo')).reloadAppAsync(reason)),
        observer: options.observer ?? logoutObserver,
      },
    };
  }

  function armDisplayDeadline(run: ActiveRun) {
    scheduleAt(run, run.snapshot.t0 + totalMs, () => { applyDeadline(run); publish(run); });
  }

  function startLocal(host: AuthHost, sheetOwner: SignOutOwner): SignOutStart {
    const outcomeAtTap = host.snapshot().outcome?.id;
    const run: LocalRun = {
      ...setupRun(stage(host, 'local')), mode: 'local', sheetOwner, outcomeAtTap,
      sawLoss: false, operation: 'ending', cleanupSettled: false, conservativeVerified: false,
    };
    active = run;
    closeSharedRideIntake();
    armDisplayDeadline(run);
    publish(run);
    if (isCurrent(run)) void endLocal(run);
    return 'started';
  }

  function start(owner: SignOutOwner): SignOutStart {
    if (staged || active) return 'ignored';
    const host = resolveHost();
    if (host.snapshot().state !== 'signedIn' || !host.isOwner(owner)) return 'ignored';
    const status = host.sessionStatus(owner);
    if (status === 'none') return 'ignored';
    if (status === 'unpersisted') return options.startLocal?.(owner) ?? startLocal(host, owner);

    const candidate = { ...stage(host, 'ticket'), owner };
    staged = candidate;
    const ticket = host.beginSignOut({ id: candidate.snapshot.id, kind: 'signout', phase: 'running' });
    if (staged !== candidate) return ticket ? 'started' : 'ignored';
    staged = undefined;
    if (!ticket) return 'ignored';

    closeSharedRideIntake();
    const run: TicketRun = { ...setupRun(candidate), mode: 'ticket', ticket, sdkOpen: false, verdict: 'unconfirmed' };
    active = run;
    armDisplayDeadline(run);
    askSdk(run);
    publish(run);
    return 'started';
  }

  function queueLossProgress(run: LossRun) {
    if (run.progressQueued || run.snapshot.phase !== 'cleanup') return;
    run.progressQueued = true;
    // Host subscriptions can fire before retryCleanup returns its result handle.
    // Check eligibility after that stack (including onOwnershipLost) has unwound.
    void Promise.resolve().then(async () => {
      run.progressQueued = false;
      if (!isCurrent(run) || run.retries.size !== 0 || !run.host.canAdmit()) return;
      update(run, { phase: 'handoff' });
      publish(run);
      if (!isCurrent(run)) return;
      await run.effects.marker.idle();
      if (isCurrent(run)) handoff(run);
    });
  }

  function lossRetryCleanup(outcomeId: string, seq: number): ReturnType<AuthHost['retryCleanup']> {
    const run = active;
    if (run?.mode !== 'loss' || run.snapshot.phase !== 'cleanup' || outcomeId !== run.outcomeId) return null;
    const request = run.host.retryCleanup(outcomeId, seq);
    if (!request || !isCurrent(run)) return request;
    const { result } = request;
    run.retries.add(result);
    const settled = () => {
      if (!isCurrent(run)) return;
      run.retries.delete(result);
      queueLossProgress(run);
    };
    void result.then(settled, settled);
    return request;
  }

  function retryLoss(id: string, cycle: number) {
    if (active?.mode !== 'loss') return;
    if (active.snapshot.phase === 'reload-exhausted') {
      retryReload(id, cycle);
      return;
    }
    const run = claimRetry(id, cycle, 'handoff');
    if (run) handoff(run);
  }

  function installLossMode(host: AuthHost) {
    if (stopLossMode) return;
    const committedOwner = () => host.snapshot().state === 'signedIn' ? host.ownerHandle() : null;
    let lastOwner = committedOwner();
    const stopTracking = host.subscribe(() => {
      lastOwner = committedOwner();
      if (active?.mode === 'loss' && active.host === host) queueLossProgress(active);
    });
    const stopLoss = host.onOwnershipLost(old => {
      if (old !== lastOwner) return;
      lastOwner = null;
      const { state, outcome } = host.snapshot();
      if (state === 'signingOut' && staged?.host === host && staged.owner === old && outcome?.id === staged.snapshot.id) return;
      if (active?.mode === 'local' && active.host === host && active.sheetOwner === old && active.endInFlight) return;
      if (active?.mode === 'loss') return;

      const previous = active;
      const run: LossRun = {
        ...setupRun(stage(host, 'loss')), mode: 'loss',
        outcomeId: outcome?.kind === 'ended' ? outcome.id : undefined,
        retries: new Set(), progressQueued: false,
      };
      active = run;
      closeSharedRideIntake();
      armDisplayDeadline(run);
      publish(run);
      // The host ignores listener removals during the loss transition.
      if (previous) void Promise.resolve().then(() => releaseRun(previous));
      if (isCurrent(run)) queueLossProgress(run);
    });
    stopLossMode = () => { stopTracking(); stopLoss(); };
  }

  function releaseRun(run: ActiveRun) {
    run.stopWatchdog?.();
    for (const handle of run.timers) scheduler.clearTimeout(handle);
    run.timers.clear();
    if (run.mode === 'local') run.stopHost?.();
    else if (run.mode === 'ticket' && run.sdkOpen) run.effects.observer.close(run.ticket.client);
    else if (run.mode === 'loss') run.retries.clear();
  }

  function dispose() {
    ++generation;
    const outgoing = active;
    active = undefined;
    staged = undefined;
    listeners.clear();
    stopLossMode?.();
    stopLossMode = undefined;
    if (outgoing) releaseRun(outgoing);
  }

  return {
    getSnapshot,
    subscribe(listener) {
      const subscription = { notify: listener };
      listeners.add(subscription);
      return () => { listeners.delete(subscription); };
    },
    start,
    retryOld,
    retryReload,
    installLossMode,
    lossRetryCleanup,
    retryLoss,
    retry(id, cycle) {
      if (active?.mode === 'loss') retryLoss(id, cycle);
      else if (active?.snapshot.phase === 'reload-exhausted') retryReload(id, cycle);
      else if (active?.mode === 'local') retryLocal(id, cycle);
      else retryOld(id, cycle);
    },
    dispose,
  };
}

export const signOutRun = createSignOutRun();
/** Observe committed-owner loss for the lifetime of this runtime's host. */
export function installLossMode(host: AuthHost): void { signOutRun.installLossMode(host); }
export function disposeRun(): void { signOutRun.dispose(); }
