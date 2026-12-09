import React, { createContext, useContext, useMemo, useState } from 'react';
import { getHost, type AuthHost } from '../../lib/supabase';
import type { ProviderName } from './providers';

export type ProviderResult = { idToken: string; nonce?: string };
export type ProviderHandlers = Record<ProviderName, () => Promise<ProviderResult>>;
export type InstallGuard = { isFreshInstall(): Promise<boolean>; markVerified?(): Promise<void> };
export type Session = { access_token: string; user: { id: string } };
type Failure = { status?: number; name?: string; message?: string };
type Result<T> = { data: T; error: Failure | null };
export type AuthClient = {
  sessionStorageKey: string;
  sessionStorage: { getItem(k: string): Promise<string | null>; removeItem(k: string): Promise<void>; setItem(k: string,v: string): Promise<void> };
  auth: {
    getSession(): Promise<Result<{ session: Session | null }>>;
    signOut(input: { scope: 'local' }): Promise<{ error: Failure | null }>;
    signInWithIdToken(input: { provider: ProviderName; token: string; nonce?: string }): Promise<Result<{ session: Session | null }>>;
    onAuthStateChange(cb: (event: string) => void): { data: { subscription: { unsubscribe(): void } } };
    startAutoRefresh?(): void; stopAutoRefresh?(): void;
  };
  from(table: 'accounts'): { select(columns: string): { eq(column: string,value: string): { maybeSingle(): Promise<Result<{ profile_completed_at: string | null } | null>> } } };
};
export type AuthState = 'checking' | 'signed_out' | 'authenticating' | 'account_provision_error' | 'needs_profile' | 'ready_to_browse';
export type Notice = 'cancelled' | 'offline' | 'failed' | 'provider_failed' | 'unavailable' | null;
type Value = { state: AuthState; canRetry: boolean; notice: Notice; signIn(p: ProviderName): Promise<void>; retry(): Promise<void>; refresh(): Promise<void> };
const Context = createContext<Value | null>(null);

type Props = React.PropsWithChildren<{ host?: AuthHost; providers: ProviderHandlers }>;
type Snapshot = ReturnType<AuthHost['snapshot']>;
type Handle = NonNullable<ReturnType<AuthHost['ownerHandle']>>;
type HostEvent = Parameters<Parameters<AuthHost['onEvent']>[0]>[0];
type Read = Awaited<ReturnType<AuthHost['readSession']>>;
type Display = Pick<Value, 'state' | 'notice'>;
type Route = 'needs_profile' | 'ready_to_browse';
type HeldNotice = 'offline' | 'failed' | null;

type Origin =
  | { kind: 'owner'; handle: Handle }
  | { kind: 'attempt'; handle: Handle; id: string }
  | { kind: 'cleanup'; id: string; seq: number }
  | { kind: 'restart' };
type Waiter = () => void;
type Work = { kind: 'terminate' | 'derive' | 'retry'; origin: Origin; explicit: boolean; waiters: Waiter[] };
type Invocation = {
  kind: 'signIn' | 'derive' | 'terminate' | 'restart';
  origin?: Origin;
  waiters: Waiter[];
  controller?: AbortController;
  timer?: { handle: unknown };
  attemptId?: string;
  deriveSeq?: number;
  explicit?: boolean;
  sheet?: 'open' | 'admitting' | 'finalized';
};

const budget = 15_000;
const noop = () => undefined;
const idle = () => Promise.resolve();
const checking: Display = { state: 'checking', notice: null };
const signedOut: Display = { state: 'signed_out', notice: null };
const authenticating: Display = { state: 'authenticating', notice: null };
const provisionError = (notice: HeldNotice): Display => ({ state: 'account_provision_error', notice });

function snapshotDisplay(
  snapshot: Snapshot,
  canAdmit: () => boolean,
  sheetNotice?: { notice: Notice },
  ownerDisplay?: Display,
): Display {
  const { state, outcome, attempt } = snapshot;
  switch (state) {
    case 'starting':
    case 'cleaning':
    case 'signingOut':
      return checking;
    case 'startFailed':
      return { state: 'signed_out', notice: 'failed' };
    case 'signedOut':
      if (outcome?.obligation) {
        if (outcome.result === 'pending') return checking;
        return outcome.kind === 'abandon' ? provisionError('failed') : { state: 'signed_out', notice: 'failed' };
      }
      if (outcome?.result === 'pending' && !canAdmit()) return checking;
      return { ...signedOut, notice: sheetNotice ? sheetNotice.notice : outcome?.notice ?? null };
    case 'attempt':
      if (attempt?.phase === 'preparing' || attempt?.phase === 'exchanging') return authenticating;
      return attempt?.phase === 'held' ? provisionError(attempt.notice) : checking;
    case 'signedIn':
      return ownerDisplay ?? checking;
  }
}

function canRetry({ state, notice }: Display): boolean {
  return state === 'account_provision_error' || (state === 'signed_out' && notice === 'failed');
}

function firstDisplay(host: AuthHost): Display {
  try {
    const snapshot = host.snapshot();
    if (snapshot.state === 'attempt' && snapshot.attempt?.phase === 'held') return checking;
    return snapshotDisplay(snapshot, () => host.canAdmit());
  } catch {
    return checking;
  }
}

function sameOrigin(left: Origin, right: Origin): boolean {
  switch (left.kind) {
    case 'owner': return right.kind === 'owner' && left.handle === right.handle;
    case 'attempt': return right.kind === 'attempt' && left.handle === right.handle && left.id === right.id;
    case 'cleanup': return right.kind === 'cleanup' && left.id === right.id && left.seq === right.seq;
    case 'restart': return right.kind === 'restart';
  }
}

function ownerOf(origin?: Origin): Handle | null {
  return origin && 'handle' in origin ? origin.handle : null;
}

function sheetFailure(error: unknown): Notice {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'cancelled':
    case 'unavailable':
    case 'offline':
      return code;
    default:
      return 'provider_failed';
  }
}

function mountProvider(host: AuthHost, providers: ProviderHandlers, publish: (value: Value) => void) {
  const { clock } = host;
  let live = true;
  let scheduled = false;
  let running: Invocation | undefined;
  let sheet: Invocation | undefined;
  let sheetNotice: { notice: Notice; outcomeSeq: number } | undefined;
  let shown: { handle: Handle; display: Display } | undefined;
  let terminationNotice: Handle | undefined;
  let owed: Handle | undefined;
  let cleanup: { origin: Origin; seq: number; waiters: Waiter[]; timer?: unknown } | undefined;
  let initialHeld: string | undefined;
  let latest: Snapshot | undefined;
  let latestHandle: Handle | null = null;
  let lastFrame: { snapshot: Snapshot | undefined; handle: Handle | null; display: Display } | undefined;
  const attempted = new Set<string>();
  const ending = new Set<Handle>();
  const queue: Work[] = [];

  function authoritative(invocation: Invocation): boolean {
    return live && running === invocation;
  }

  function statusEnds(handle: Handle | null): boolean {
    if (!handle || !host.isOwner(handle) || host.sessionStatus(handle) !== 'unpersisted') return false;
    if (!ending.has(handle)) {
      ending.add(handle);
      try {
        void host.endSession(handle).catch(noop).finally(() => { ending.delete(handle); });
      } catch {
        ending.delete(handle);
      }
    }
    return true;
  }

  function statusAfterFault(handle = latestHandle): void {
    if (!live) return;
    try { statusEnds(handle); } catch { /* The status could not be checked. */ }
  }

  function sample(): Snapshot | undefined {
    try {
      latest = host.snapshot();
    } catch {
      statusAfterFault();
    }
    return latest;
  }

  function sampleOwner(): Handle | null {
    try {
      latestHandle = host.ownerHandle();
    } catch {
      statusAfterFault();
      latestHandle = null;
    }
    return latestHandle;
  }

  function canAdmit(): boolean {
    try {
      return host.canAdmit();
    } catch {
      statusAfterFault();
      return false;
    }
  }

  function finishSheet(invocation: Invocation): void {
    if (invocation.sheet === 'finalized') return;
    invocation.sheet = 'finalized';
    if (sheet === invocation) {
      sheet = undefined;
      writeFrame();
    }
  }

  function writeFrame(snapshot = sample(), handle = sampleOwner()): void {
    if (!live) return;
    let display = checking;
    if (snapshot) {
      const { outcome, attempt } = snapshot;
      if (sheetNotice && outcome && outcome.seq > sheetNotice.outcomeSeq) sheetNotice = undefined;
      if (sheet && snapshot.state === 'signedOut' && canAdmit()) {
        display = authenticating;
      } else if (running?.kind === 'derive' && running.explicit && ownerOf(running.origin) === handle
        && (snapshot.state === 'signedIn' || attempt?.phase === 'held')) {
        display = checking;
      } else if (attempt?.phase === 'held' && attempt.id === initialHeld) {
        display = checking;
      } else {
        const displayForOwner = shown?.handle === handle ? shown?.display : undefined;
        const ownerDisplay = handle && terminationNotice === handle
          ? { ...(displayForOwner ?? checking), notice: 'offline' as const } : displayForOwner;
        display = snapshotDisplay(snapshot, canAdmit, sheetNotice, ownerDisplay);
      }
    }
    if (lastFrame?.snapshot === snapshot && lastFrame?.handle === handle
      && lastFrame.display.state === display.state && lastFrame.display.notice === display.notice) return;
    const frame = { snapshot, handle, display };
    lastFrame = frame;
    publish({ ...display, canRetry: canRetry(display), signIn, retry: () => retry(frame), refresh });
  }

  function schedule(): void {
    if (!live || scheduled) return;
    scheduled = true;
    void Promise.resolve().then(() => {
      scheduled = false;
      flush();
    }).catch(noop);
  }

  function enqueue(work: Work): void {
    const pending = queue.find(item => item.kind === work.kind && sameOrigin(item.origin, work.origin));
    if (pending) {
      pending.explicit ||= work.explicit;
      pending.waiters.push(...work.waiters);
    } else {
      queue.push(work);
    }
    schedule();
  }

  function finish(invocation: Invocation, transfer = false): void {
    if (running !== invocation) return;
    running = undefined;
    if (invocation.kind === 'signIn') finishSheet(invocation);
    clearTimer(invocation);
    if (!transfer) invocation.waiters.splice(0).forEach(resolve => resolve());
    writeFrame();
    schedule();
  }

  function clearTimer(invocation: Invocation): void {
    if (!invocation.timer) return;
    const { handle } = invocation.timer;
    invocation.timer = undefined;
    try { clock.clearTimeout(handle); } catch { statusAfterFault(ownerOf(invocation.origin)); }
  }

  function invalidate(invocation: Invocation): void {
    if (running !== invocation) return;
    const { origin, attemptId, deriveSeq, controller } = invocation;
    // Release authority before abort or host delivery can re-enter the provider.
    finish(invocation);
    try { controller?.abort(); } catch { statusAfterFault(ownerOf(origin)); }
    if (origin?.kind === 'attempt' && deriveSeq !== undefined) {
      try { host.invalidateDerive(origin.id, deriveSeq); } catch { statusAfterFault(origin.handle); }
    }
    if (invocation.kind === 'signIn' && attemptId) abandon(attemptId);
  }

  function abandon(id: string): void {
    try { host.abandon(id, null); } catch { statusAfterFault(); }
  }

  function validOrigin(origin: Origin, snapshot = sample(), handle = sampleOwner()): boolean {
    if (!snapshot) return false;
    switch (origin.kind) {
      case 'owner': return snapshot.state === 'signedIn' && handle === origin.handle;
      case 'attempt':
        return handle === origin.handle && snapshot.attempt?.id === origin.id
          && (snapshot.attempt.phase === 'provisioning' || snapshot.attempt.phase === 'held');
      case 'restart': return snapshot.state === 'startFailed';
      case 'cleanup':
        return snapshot.state === 'signedOut' && snapshot.outcome?.id === origin.id
          && snapshot.outcome.request?.seq === origin.seq && snapshot.outcome.result === 'incomplete'
          && !!snapshot.outcome.obligation;
    }
  }

  function settleCleanup(): void {
    if (!cleanup) return;
    const completed = cleanup;
    cleanup = undefined;
    try {
      if (completed.timer !== undefined) clock.clearTimeout(completed.timer);
    } catch {
      statusAfterFault();
    }
    completed.waiters.forEach(resolve => resolve());
  }

  function onSnapshot(): void {
    if (!live) return;
    const snapshot = sample();
    const handle = sampleOwner();
    const bound = ownerOf(running?.origin);
    if (running && bound && bound !== handle) invalidate(running);
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const candidate = ownerOf(queue[index].origin);
      if (candidate && candidate !== handle) queue.splice(index, 1)[0].waiters.forEach(resolve => resolve());
    }
    if (shown && shown.handle !== handle) shown = undefined;
    if (terminationNotice !== handle) terminationNotice = undefined;
    if (owed !== handle) owed = undefined;

    if (sheet?.sheet === 'open' && (snapshot?.state !== 'signedOut' || !canAdmit())) invalidate(sheet);
    const outcome = snapshot?.outcome;
    if (cleanup && cleanup.origin.kind === 'cleanup'
      && (snapshot?.state !== 'signedOut' || outcome?.id !== cleanup.origin.id
        || (outcome.request?.seq === cleanup.seq && outcome.result !== 'pending'))) settleCleanup();
    statusAfterFault(handle);
    writeFrame(snapshot, handle);
    schedule();
  }

  function triggerBlocked(handle: Handle, snapshot: Snapshot | undefined, kind: 'derive' | 'terminate'): boolean {
    try {
      return statusEnds(handle);
    } catch {
      try {
        if (statusEnds(handle)) return true;
      } catch { /* The status could not be checked. */ }
      if (snapshot?.state === 'signedIn' && live) {
        if (kind === 'terminate') {
          owed = handle;
          terminationNotice = handle;
        } else {
          publishOwner(handle, provisionError('offline'));
        }
        writeFrame(snapshot, handle);
      }
      return true;
    }
  }

  function onEvent(event: HostEvent): void {
    if (!live || event.kind === 'sessionConfirmed') return;
    const snapshot = sample();
    const handle = sampleOwner();
    if (!handle || (event.kind !== 'appActive' && event.handle !== handle)) return;
    const terminates = event.kind === 'appActive' || (event.kind === 'auth' && event.event === 'SIGNED_OUT');
    if (triggerBlocked(handle, snapshot, terminates ? 'terminate' : 'derive') || snapshot?.state !== 'signedIn') return;
    if (event.kind !== 'appActive' && snapshot.committedRev !== null && event.rev <= snapshot.committedRev) return;
    const origin: Origin = { kind: 'owner', handle };
    if (terminates) {
      enqueue({ kind: 'terminate', origin, explicit: false, waiters: [] });
    } else {
      queueSilent(origin, []);
    }
  }

  function queueSilent(origin: Extract<Origin, { kind: 'owner' }>, waiters: Waiter[]): void {
    if (owed === origin.handle) enqueue({ kind: 'terminate', origin, explicit: false, waiters: [] });
    enqueue({ kind: 'derive', origin, explicit: false, waiters });
  }

  function observe(waiters: Waiter[] = []): void {
    const snapshot = sample();
    const handle = sampleOwner();
    if (handle && snapshot?.state === 'signedIn' && shown?.handle !== handle) {
      const origin: Origin = { kind: 'owner', handle };
      if (running?.kind === 'derive' && ownerOf(running.origin) === handle) {
        running.waiters.push(...waiters);
        return;
      }
      enqueue({ kind: 'derive', origin, explicit: true, waiters });
      return;
    }
    const attempt = snapshot?.attempt;
    if (handle && attempt && !attempted.has(attempt.id)
      && (attempt.phase === 'provisioning' || (attempt.phase === 'held' && initialHeld === attempt.id))) {
      enqueue({ kind: 'derive', origin: { kind: 'attempt', handle, id: attempt.id }, explicit: true, waiters });
      return;
    }
    waiters.forEach(resolve => resolve());
  }

  function flush(): void {
    if (!live || running) return;
    observe();
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (!validOrigin(queue[index].origin)) queue.splice(index, 1)[0].waiters.forEach(resolve => resolve());
    }
    if (queue.length === 0) return;
    const termination = queue.findIndex(item => item.kind === 'terminate');
    const [work] = queue.splice(termination < 0 ? 0 : termination, 1);
    if (work.kind === 'terminate' && work.origin.kind === 'owner') {
      void terminate(work, work.origin.handle).catch(noop);
    } else if (work.origin.kind === 'restart' || work.origin.kind === 'cleanup') {
      retryHost(work);
    } else {
      void derive(work, work.origin).catch(noop);
    }
  }

  function signIn(provider: ProviderName): Promise<void> {
    if (!live || running || lastFrame?.display.state !== 'signed_out'
      || sample()?.state !== 'signedOut' || !canAdmit()) return idle();
    return new Promise(resolve => {
      const invocation: Invocation = { kind: 'signIn', sheet: 'open', waiters: [resolve] };
      running = invocation;
      sheet = invocation;
      sheetNotice = undefined;
      writeFrame();
      void signInWork(invocation, provider).catch(() => {
        statusAfterFault();
        finish(invocation);
      });
    });
  }

  async function signInWork(invocation: Invocation, provider: ProviderName): Promise<void> {
    let result: ProviderResult;
    try {
      result = await providers[provider]();
    } catch (error) {
      if (authoritative(invocation)) {
        statusAfterFault();
        sheetNotice = { notice: sheetFailure(error), outcomeSeq: sample()?.outcome?.seq ?? 0 };
      }
      finishSheet(invocation);
      finish(invocation);
      return;
    }
    if (!authoritative(invocation) || sample()?.state !== 'signedOut' || !canAdmit()) {
      finishSheet(invocation);
      finish(invocation);
      return;
    }
    if (!result?.idToken?.trim()) {
      sheetNotice = { notice: 'provider_failed', outcomeSeq: sample()?.outcome?.seq ?? 0 };
      finish(invocation);
      return;
    }

    invocation.sheet = 'admitting';
    let admission: ReturnType<AuthHost['beginAttempt']>;
    try {
      admission = host.beginAttempt({ token: result.idToken, nonce: result.nonce });
    } catch {
      statusAfterFault();
      admission = null;
    }
    finishSheet(invocation);
    if (!admission) {
      finish(invocation);
      return;
    }

    invocation.attemptId = admission.id;
    if (!authoritative(invocation)) abandon(admission.id);
    writeFrame();
    try {
      const result = await admission.result;
      if (!authoritative(invocation)) return;
      if (result.kind === 'provisioning' && !statusEnds(result.handle)) {
        const attempt = sample()?.attempt;
        if (attempt?.id === admission.id && attempt.phase === 'provisioning') {
          const waiters = invocation.waiters.splice(0);
          finish(invocation, true);
          observe(waiters);
        }
      }
    } catch {
      if (authoritative(invocation)) {
        statusAfterFault();
        abandon(admission.id);
      }
    } finally {
      finish(invocation);
    }
  }

  function refresh(): Promise<void> {
    if (!live) return idle();
    const snapshot = sample();
    const handle = sampleOwner();
    if (!handle || triggerBlocked(handle, snapshot, 'derive') || snapshot?.state !== 'signedIn') return idle();
    return new Promise(resolve => queueSilent({ kind: 'owner', handle }, [resolve]));
  }

  function retry(frame: NonNullable<typeof lastFrame>): Promise<void> {
    if (!live || cleanup || running?.explicit || running?.kind === 'restart'
      || queue.some(item => item.explicit) || frame.display.state === 'checking'
      || frame.display.state === 'authenticating') return idle();
    const { snapshot, handle } = frame;
    if (handle && triggerBlocked(handle, sample(), 'derive')) return idle();
    const outcome = snapshot?.outcome;
    let origin: Origin;
    if (snapshot?.state === 'startFailed') {
      origin = { kind: 'restart' };
    } else if (snapshot?.state === 'signedOut' && outcome?.obligation
      && outcome.result === 'incomplete' && outcome.request) {
      origin = { kind: 'cleanup', id: outcome.id, seq: outcome.request.seq };
    } else if (snapshot?.attempt?.phase === 'held' && handle) {
      origin = { kind: 'attempt', handle, id: snapshot.attempt.id };
    } else if (snapshot?.state === 'signedIn' && handle) {
      origin = { kind: 'owner', handle };
    } else {
      return idle();
    }
    const kind = origin.kind === 'owner' || origin.kind === 'attempt' ? 'derive' : 'retry';
    return new Promise(resolve => enqueue({ kind, origin, explicit: true, waiters: [resolve] }));
  }

  function retryHost(work: Work): void {
    if (work.origin.kind === 'restart') {
      const invocation: Invocation = { kind: 'restart', waiters: work.waiters };
      running = invocation;
      void Promise.resolve().then(() => authoritative(invocation) ? host.restart() : undefined).then(() => {
        if (!authoritative(invocation)) return;
        const waiters = invocation.waiters.splice(0);
        finish(invocation, true);
        observe(waiters);
      }).catch(() => {
        statusAfterFault();
        finish(invocation);
      });
      return;
    }
    const origin = work.origin;
    if (origin.kind !== 'cleanup') return;
    try {
      const request = host.retryCleanup(origin.id, origin.seq);
      if (request) {
        void request.result.catch(noop);
        cleanup = { origin, seq: request.seq, waiters: work.waiters };
        // Attachment and the deadline publication can both happen before the call returns.
        onSnapshot();
        if (cleanup) cleanup.timer = clock.setTimeout(settleCleanup, budget);
        return;
      }
    } catch {
      statusAfterFault();
      settleCleanup();
    }
    work.waiters.forEach(resolve => resolve());
    writeFrame();
  }

  function arm(invocation: Invocation, deadline: number, timeout: () => void): void {
    const fire = () => {
      invocation.timer = undefined;
      if (!authoritative(invocation)) return;
      try {
        const remaining = deadline - clock.now();
        if (remaining > 0) {
          invocation.timer = { handle: clock.setTimeout(fire, remaining) };
        } else {
          timeout();
        }
      } catch {
        timeout();
      }
    };
    invocation.timer = { handle: clock.setTimeout(fire, Math.max(0, deadline - clock.now())) };
  }

  function publishOwner(handle: Handle, display: Display): void {
    shown = { handle, display };
    terminationNotice = undefined;
  }

  async function derive(work: Work, origin: Extract<Origin, { kind: 'owner' | 'attempt' }>): Promise<void> {
    const { handle } = origin;
    const invocation: Invocation = {
      kind: 'derive',
      origin,
      waiters: work.waiters,
      explicit: work.explicit,
      controller: new AbortController(),
    };
    running = invocation;
    const attempt = origin.kind === 'attempt' ? origin : undefined;
    let deadline: number;
    let seq: number | undefined;

    function binding(): boolean {
      if (!authoritative(invocation) || statusEnds(handle) || !host.isOwner(handle)) return false;
      if (!attempt) return host.snapshot().state === 'signedIn';
      if (seq === undefined) return false;
      const view = host.snapshot().attempt;
      return view?.id === attempt.id && (view.phase === 'provisioning' || view.phase === 'held')
        && host.isDeriveCurrent(attempt.id, seq);
    }

    function timeout(): void {
      try {
        if (!binding()) return;
        invocation.controller?.abort();
        if (attempt && seq !== undefined) host.expireDerive(attempt.id, seq);
        else publishOwner(handle, provisionError('failed'));
      } catch {
        deriveFault();
      } finally {
        finish(invocation);
      }
    }

    function current(): boolean {
      if (!binding()) return false;
      if (clock.now() < deadline) return true;
      timeout();
      return false;
    }

    function fail(notice: HeldNotice): void {
      if (!current()) return;
      if (attempt && seq !== undefined) host.hold(attempt.id, seq, notice);
      else publishOwner(handle, provisionError(notice));
    }

    function deriveFault(): void {
      if (!authoritative(invocation)) return;
      try {
        if (statusEnds(handle)) return;
      } catch { /* The failing step may be the status check itself. */ }
      if (!attempt) {
        publishOwner(handle, provisionError('offline'));
      }
    }

    async function step<T>(submit: () => PromiseLike<T>): Promise<{ value: T } | null> {
      try {
        return { value: await submit() };
      } catch {
        if (attempt) fail('offline');
        else deriveFault();
        return null;
      }
    }

    function publishRoute(route: Route, committed: boolean): void {
      if (!authoritative(invocation) || statusEnds(handle)) return;
      if (!host.isOwner(handle) || host.sessionStatus(handle) !== 'ok') return;
      if (!committed && clock.now() >= deadline) {
        timeout();
        return;
      }
      publishOwner(handle, { state: route, notice: null });
    }

    async function noSession(result: Exclude<Read, { kind: 'session' }>, postQuery: boolean): Promise<boolean> {
      switch (result.kind) {
        case 'ended':
          if (result.cause === 'refused') {
            fail(postQuery ? 'offline' : 'failed');
            break;
          }
          if (!current()) break;
          const end = await step(() => host.endSession(handle, { deadline }));
          if (!end) break;
          const ended = end.value;
          if (ended === 'timeout') timeout();
          else if (current()) {
            if (ended === 'live') return true;
            if (ended === 'transient') fail('offline');
          }
          break;
        case 'timeout':
          timeout();
          break;
        case 'transient':
          fail(postQuery || result.reason === 'fault' ? 'offline' : 'failed');
          break;
        case 'stale':
        case 'unpersisted':
          break;
      }
      return false;
    }

    if (attempt) {
      attempted.add(attempt.id);
      if (initialHeld === attempt.id) initialHeld = undefined;
    }
    try {
      if (statusEnds(handle) || !host.isOwner(handle)) return;
      if (attempt) {
        const derive = host.beginDerive(attempt.id);
        if (!derive) return;
        seq = invocation.deriveSeq = derive.seq;
        deadline = derive.deadline;
      } else {
        deadline = clock.now() + budget;
      }
      writeFrame();
      arm(invocation, deadline, timeout);
      while (current()) {
        const read = await step(() => host.readSession(handle, 'derive', { deadline }));
        if (!read || !current()) return;
        const first = read.value;
        if (first.kind !== 'session') {
          if (await noSession(first, false)) continue;
          return;
        }

        const signal = invocation.controller!.signal;
        const query = await step(() => host.dataClient(handle).from('accounts').select('profile_completed_at')
          .eq('user_id', first.userId).abortSignal(signal).maybeSingle());
        if (!query || !current()) return;
        const confirmed = await step(() => host.readSession(handle, 'derive', { deadline }));
        if (!confirmed || !current()) return;
        const result = query.value;
        const last = confirmed.value;
        if (last.kind !== 'session') {
          if (await noSession(last, true)) continue;
          return;
        }
        if (last.accessToken !== first.accessToken) continue;

        if (result.error) {
          const { status } = result.error as typeof result.error & { status?: number };
          fail(!status || status >= 500 ? 'offline' : 'failed');
        } else if (!result.data) {
          fail(null);
        } else {
          const route: Route = result.data.profile_completed_at ? 'ready_to_browse' : 'needs_profile';
          if (!current()) return;
          if (attempt && seq !== undefined) {
            // The host owns the promotion deadline and may commit before the promise resumes.
            clearTimer(invocation);
            const deriveSeq = seq;
            const promoted = await step(() => host.promote(attempt.id, deriveSeq, first.userId));
            if (!authoritative(invocation) || statusEnds(handle)) return;
            if (promoted?.value === 'committed') publishRoute(route, true);
          } else {
            publishRoute(route, false);
          }
        }
        return;
      }
    } catch {
      deriveFault();
    } finally {
      finish(invocation);
    }
  }

  async function terminate(work: Work, handle: Handle): Promise<void> {
    const invocation: Invocation = { kind: 'terminate', origin: work.origin, waiters: work.waiters };
    running = invocation;
    let deadline: number;

    function current(): boolean {
      return authoritative(invocation) && !statusEnds(handle) && host.isOwner(handle) && host.snapshot().state === 'signedIn';
    }

    function fault(): void {
      if (!authoritative(invocation)) return;
      try {
        if (statusEnds(handle)) return;
      } catch { /* The failing step may be the status check itself. */ }
      owed = handle;
      terminationNotice = handle;
    }

    function timeout(): void {
      try { if (current()) fault(); } catch { fault(); }
      finish(invocation);
    }

    function keep(): void {
      owed = undefined;
      terminationNotice = undefined;
    }

    try {
      if (!current()) return;
      deadline = clock.now() + budget;
      arm(invocation, deadline, timeout);
      const result = await host.readSession(handle, 'termination', { deadline });
      if (!current()) return;
      if (clock.now() >= deadline || result.kind === 'timeout') return timeout();
      if (result.kind === 'session') {
        keep();
      } else if (result.kind === 'ended' && result.cause === 'absent') {
        const ended = await host.endSession(handle, { deadline: result.deadline });
        if (!current()) return;
        if (clock.now() >= deadline || ended === 'timeout') return timeout();
        if (ended === 'live') keep();
        else if (ended !== 'ended') fault();
      } else if (result.kind === 'ended' || (result.kind === 'transient' && result.reason !== 'discard')) {
        fault();
      }
    } catch {
      fault();
    } finally {
      finish(invocation);
    }
  }

  const start = sample();
  if (start?.attempt?.phase === 'held') initialHeld = start.attempt.id;
  const handle = sampleOwner();
  statusAfterFault(handle);
  writeFrame(start, handle);
  let unsubscribe = noop as () => void;
  let stopEvents = noop as () => void;
  try { unsubscribe = host.subscribe(onSnapshot); } catch { statusAfterFault(); }
  try {
    stopEvents = host.onEvent(event => {
      try { onEvent(event); } catch { statusAfterFault(); }
    });
  } catch { statusAfterFault(); }
  try { host.start(); } catch { statusAfterFault(); }
  onSnapshot();

  return () => {
    live = false;
    if (running) invalidate(running);
    queue.splice(0).forEach(item => item.waiters.forEach(resolve => resolve()));
    settleCleanup();
    try { unsubscribe(); } catch { /* The mount is already invalidated. */ }
    try { stopEvents(); } catch { /* The mount is already invalidated. */ }
  };
}

export function AuthProvider({ host = getHost(), providers, children }: Props) {
  const revision = useMemo(() => {
    const display = firstDisplay(host);
    return { display: { ...display, canRetry: canRetry(display), signIn: idle, retry: idle, refresh: idle } };
  }, [host, providers]);
  const [published, setPublished] = useState<{ revision: typeof revision; value: Value }>();

  React.useLayoutEffect(() => mountProvider(host, providers, value => { setPublished({ revision, value }); }),
    [host, providers, revision]);

  return <Context.Provider value={published?.revision === revision ? published.value : revision.display}>{children}</Context.Provider>;
}

export function useAuth() {
  const value = useContext(Context);
  if (!value) throw Error('useAuth requires AuthProvider');
  return value;
}
