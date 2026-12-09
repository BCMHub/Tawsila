import { AppState } from 'react-native';
import { getHost, logoutObserver, type AuthHost } from '../../lib/supabase';
import { clearNativeRideDelivery, closeSharedRideIntake } from '../rides/pendingSharedRide';
import { marker, type Marker } from './installGuard';

export type SignOutOwner = NonNullable<ReturnType<AuthHost['ownerHandle']>>;
export type SignOutStart = 'started' | 'ignored';
export type SignOutSnapshot = Readonly<{
  id: string;
  t0: number;
  cycle: number;
  revision: number;
  phase: 'running' | 'stuck' | 'reloading' | 'reload-exhausted';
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
type ActiveRun = StagedRun & {
  ticket: Ticket;
  effects: Effects;
  timers: Set<unknown>;
  sdkOpen: boolean;
  provisional?: Promise<void>;
  verdict: Verdict;
  finishRetry?: unknown;
  retirement?: Retirement;
  cleanup?: Awaited<Retirement['result']>;
  cleanupRefusal?: unknown;
  markerAuthorized?: boolean;
  automaticReloads: number;
  stopWatchdog?: () => void;
};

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
  let staged: StagedRun | undefined;
  let active: ActiveRun | undefined;
  let generation = 0;

  function isCurrent(run: ActiveRun) {
    return generation === run.generation;
  }

  function publish(run: ActiveRun) {
    for (const listener of [...listeners]) {
      if (!isCurrent(run)) return;
      try { listener.notify(); } catch { /* A subscriber cannot interrupt sign-out. */ }
    }
  }

  function update(run: ActiveRun, change: Partial<Pick<SignOutSnapshot, 'phase' | 'display' | 'busy' | 'cycle'>>) {
    run.snapshot = Object.freeze({ ...run.snapshot, ...change, revision: run.snapshot.revision + 1 });
  }

  function cancelTimer(run: ActiveRun, handle: unknown) {
    if (run.timers.delete(handle)) scheduler.clearTimeout(handle);
  }

  function applyDeadline(run: ActiveRun) {
    if (run.finishRetry !== undefined) {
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

  function scheduleAt(run: ActiveRun, deadline: number, continuation: () => void) {
    const handle = scheduler.setTimeout(() => {
      if (!isCurrent(run)) return;
      run.timers.delete(handle);
      continuation();
    }, Math.max(0, deadline - scheduler.now()));
    if (isCurrent(run)) run.timers.add(handle);
    else scheduler.clearTimeout(handle);
    return handle;
  }

  function enableV1(run: ActiveRun, phase: 'stuck' | 'reload-exhausted') {
    update(run, { phase, display: 'V1', busy: false, cycle: run.snapshot.cycle + 1 });
    publish(run);
  }

  function stuck(run: ActiveRun) {
    run.stopWatchdog?.();
    enableV1(run, 'stuck');
  }

  function clearForReload(run: ActiveRun) {
    try {
      run.effects.clearNative();
    } catch {
      return false;
    }
    return isCurrent(run);
  }

  function triggerReload(run: ActiveRun) {
    try {
      void run.effects.reload('signout').catch(() => undefined);
    } catch {
      // A failed trigger leaves the current runtime in reloading.
    }
  }

  function exhaustReload(run: ActiveRun) {
    run.stopWatchdog?.();
    enableV1(run, 'reload-exhausted');
  }

  function watchReload(run: ActiveRun, firstTrigger: number) {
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
        if (watching()) stuck(run);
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

  function handoff(run: ActiveRun) {
    if (!clearForReload(run)) {
      if (isCurrent(run)) stuck(run);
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

  async function persistResult(run: ActiveRun) {
    const { marker } = run.effects;
    let write: Promise<void> | undefined;
    try {
      write = marker.write(run.verdict === 'confirmed'
        ? 'signed-out-reload-v1' : 'signed-out-unconfirmed-reload-v1');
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
    const [observed] = await Promise.allSettled([read, run.provisional, write]);
    if (!isCurrent(run)) return;

    const value = observed.status === 'fulfilled' ? observed.value : undefined;
    if (value === 'signed-out-unconfirmed-v1' || value === 'signed-out-unconfirmed-reload-v1'
      || (value === 'signed-out-reload-v1' && run.verdict === 'confirmed')) {
      run.markerAuthorized = true;
      handoff(run);
    } else {
      stuck(run);
    }
  }

  function failedReadOrShape(run: ActiveRun) {
    return run.host.failedSince(run.ticket, 'read') || run.host.failedSince(run.ticket, 'shape');
  }

  async function drain(run: ActiveRun, request: Retirement) {
    const cleanup = await request.result;
    if (!isCurrent(run)) return;
    run.cleanup = cleanup;
    if (failedReadOrShape(run)) run.verdict = 'unconfirmed';
    await persistResult(run);
  }

  function submitFinish(run: ActiveRun, resubmit: boolean) {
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

  function claimRetry(id: string, cycle: number, phase: 'stuck' | 'reload-exhausted') {
    const run = active;
    if (!run || run.snapshot.phase !== phase || run.snapshot.busy
      || run.snapshot.id !== id || run.snapshot.cycle !== cycle) return;
    const { state, outcome } = run.host.snapshot();
    if (!isCurrent(run) || state !== 'signingOut' || outcome?.kind !== 'signout' || outcome.id !== id) return;
    update(run, { phase: phase === 'stuck' ? 'running' : phase, busy: true, cycle: cycle + 1 });
    publish(run);
    return isCurrent(run) ? run : undefined;
  }

  async function recoverOld(run: ActiveRun) {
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
    const run = claimRetry(id, cycle, 'stuck');
    if (!run) return;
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

  function askSdk(run: ActiveRun) {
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

  function start(owner: SignOutOwner): SignOutStart {
    if (staged || active) return 'ignored';
    const host = resolveHost();
    if (host.snapshot().state !== 'signedIn' || !host.isOwner(owner)) return 'ignored';
    const status = host.sessionStatus(owner);
    if (status === 'none') return 'ignored';
    if (status === 'unpersisted') return options.startLocal?.(owner) ?? 'ignored';

    const t0 = scheduler.now();
    const id = `signout:${t0}:${++nextId}`;
    const candidate: StagedRun = {
      host,
      generation: ++generation,
      snapshot: Object.freeze({ id, t0, cycle: 0, revision: 0, phase: 'running', display: 'W1', busy: true }),
    };
    staged = candidate;
    const ticket = host.beginSignOut({ id, kind: 'signout', phase: 'running' });
    if (staged !== candidate) return ticket ? 'started' : 'ignored';
    staged = undefined;
    if (!ticket) return 'ignored';

    closeSharedRideIntake();
    const run: ActiveRun = {
      ...candidate, ticket, timers: new Set(), sdkOpen: false, verdict: 'unconfirmed', automaticReloads: 0,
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
    active = run;
    scheduleAt(run, t0 + totalMs, () => { applyDeadline(run); publish(run); });
    askSdk(run);
    publish(run);
    return 'started';
  }

  function dispose() {
    ++generation;
    const outgoing = active;
    active = undefined;
    staged = undefined;
    listeners.clear();
    if (!outgoing) return;
    outgoing.stopWatchdog?.();
    for (const handle of outgoing.timers) scheduler.clearTimeout(handle);
    outgoing.timers.clear();
    if (outgoing.sdkOpen) outgoing.effects.observer.close(outgoing.ticket.client);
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
    retry(id, cycle) {
      if (active?.snapshot.phase === 'reload-exhausted') retryReload(id, cycle);
      else retryOld(id, cycle);
    },
    dispose,
  };
}

export const signOutRun = createSignOutRun();
export function disposeRun(): void { signOutRun.dispose(); }
