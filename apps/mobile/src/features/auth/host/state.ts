import type { AuthClient, SupportedStorage } from '@supabase/supabase-js';
import type { Notice } from '../AuthProvider';

export type StorageAdapter = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void> };
export type StorageView = SupportedStorage;
// Options the HOST supplies for every client (§3.3; PG23, OPG22). The factory adds only url, headers and fetch.
export type HostClientOptions = Readonly<{ storage: StorageView; storageKey: string; persistSession: true; autoRefreshToken: false; detectSessionInUrl: false; skipAutoInitialize: true }>;
export type AuthClientInstance = InstanceType<typeof AuthClient>;
export type NewAuthClient = (options: HostClientOptions) => AuthClientInstance;
export type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
export type HostState = 'starting' | 'startFailed' | 'cleaning' | 'signedOut' | 'signingOut' | 'attempt' | 'signedIn';
export type CleanupTag = Readonly<{ kind: 'startup' | 'signout' | 'preclear' | 'abandon' | 'ended' | 'retry'; run?: string; attempt?: string }>;
export type OutcomeInput = { id: string; kind: 'signout'; phase: string; [extra: string]: unknown };
export type ValidOutcomeInput = Readonly<OutcomeInput & { data: Readonly<Record<string, unknown>> }>;   // deep-frozen validated copy
export type Outcome = Readonly<{ id: string; kind: 'startup' | 'signout' | 'abandon' | 'ended'; seq: number; notice: Notice; canRetry: boolean; phase?: string;
  request?: Readonly<{ seq: number; tag: CleanupTag }>; result?: 'pending' | 'clean' | 'incomplete'; obligation?: 'incomplete'; superseded?: true; data?: Readonly<Record<string, unknown>> }>;
type AttemptSnapshot = Readonly<{ id: string; phase: 'preparing' | 'exchanging' | 'provisioning' | 'held' | 'promoting'; notice: 'failed' | 'offline' | null }>;
export type Snapshot = Readonly<{ state: HostState; outcome: Outcome | null; startupMarker: string | null;
  attempt: AttemptSnapshot | null; committedRev: number | null }>;
export type Handle = Readonly<Record<string, never>>;
export type Failures = Readonly<{ read: number; shape: number; write: number; remove: number; suppressedRemove: number }>;
export type ClientRecord = { readonly id: number; client: AuthClientInstance; readonly view: StorageView; retired: boolean; readSuspect: boolean; persistFailed: boolean;
  lastMain: 'none' | 'valid' | 'null' | 'failed' | 'shape'; failures: { read: number; shape: number; write: number; remove: number; suppressedRemove: number };
  inflight: Set<Promise<unknown>>; drain: Promise<void> | null; chain: Promise<void> };
export type Lifecycle = { adopted(r: ClientRecord): void; signOutAccepted(r: ClientRecord): void; retired(r: ClientRecord): void; persistFailed(r: ClientRecord): void };
export type CleanupRequest = Readonly<{ seq: number; tag: CleanupTag; result: Promise<'clean' | 'incomplete'> }>;
export type Reservation = Readonly<{ seq: number; outcomeId: string; createdAt: number; deadlineAt: number;   // deadlineAt = createdAt + 15_000, fixed at reservation (PG13)
  prev: Promise<void>; request: CleanupRequest; resolve(r: 'clean' | 'incomplete'): void; releaseBarrier(): void }>;
export interface CleanupQueueApi {                 // implemented in cleanup.ts (Task 5)
  enqueue(tag: CleanupTag, outcomeId: string): CleanupRequest;             // throws = definite refusal; deadlineAt fixed at creation (PG21)
  reserve(tag: CleanupTag, outcomeId: string): Reservation;                // never throws; installs the barrier as tail
  runReserved(res: Reservation, drain: Promise<void> | null, onRegistered: () => void): void;   // throws before submission on registration failure; calls onRegistered after registration state is installed and before delivery
  fallback(res: Reservation, drain: Promise<void> | null, onRegistered: () => void): void;      // never throws; same onRegistered contract
  settleDisposed(res: Reservation, drain: Promise<void> | null): void;     // never throws; host disposed before registration (PG15): no timer, no attachment, no publication, no adapter call; after prev and drain → resolve 'incomplete', release barrier
  tail(): Promise<void>; onDispose(): void;        // onDispose clears every request deadline timer and stops runs (§3.9)
}
export interface HostCore {                        // implemented in state.ts (this task)
  readonly deps: { clock: Clock; lifecycle: Lifecycle; storageKey: string };
  // Public operations check disposed/inTransition first (PG20). Queries expose the final state after disposal (O-13).
  snapshot(): Snapshot;                            // round snapshot during delivery; last committed snapshot otherwise and after dispose
  subscribe(fn: () => void): () => void;           // fn is called with no arguments (TAW-9 listeners read snapshot())
  ownerHandle(): Handle | null;
  isOwner(h: unknown): boolean;
  onOwnershipLost(fn: (old: Handle) => void): () => void;
  canAdmit(): boolean;
  postOutcome(o: unknown): void;                   // validate + deep-copy at call time under the guard; commit now, or deferred if in a round (OPG24); throws TypeError
  dispose(): void;                                 // refused under the guard; deferred in a round; else teardown (below)
  // Internal state and operations:
  state: HostState; current: ClientRecord | null; leaving: ClientRecord | null;
  provisional: ClientRecord | null;               // start-up client between construction and hand-off; dispose retires it (PG15)
  attempt: AttemptSnapshot | null;
  committedRev: Readonly<{ handle: Handle; rev: number }> | null;
  attemptRecord(): ClientRecord | null;
  onRecordRetired(record: ClientRecord): void;
  inTransition: boolean; disposed: boolean; startGen: number;
  readonly inClock: number;
  callClock<T>(fn: () => T): T;
  mustNormalize: boolean; mustClean: { since: number } | null; signOutRunId: string | null; finishRegistering: boolean;
  fenceFailedReads: boolean;
  nextSeq: number; lifecycleErrors: number;
  commit(mutate: () => void): void;                // apply synchronously, freeze snapshot, deliver in rounds
  endOwner(mutate: () => void): void;              // §3.2 five-step order around commit
  callHook<K extends keyof Lifecycle>(k: K, r: ClientRecord): void;   // try/catch, counts lifecycleErrors
  makeOwner(r: ClientRecord): Handle;              // fresh frozen handle
  dropOwner(r: ClientRecord): Handle | null;       // invalidates and returns the old handle
  tokenOwner(): ClientRecord | null;
  isTokenOwner(r: ClientRecord): boolean;
  claimRetry(outcomeId: string, requestSeq: number): boolean;
  retryPending(): boolean;
  releaseRetryClaim(): void;                       // release an unbound claim after enqueue refuses
  inRound(): boolean; defer(call: () => void): void;
  post(o: Outcome): void;                          // internal _post (bypasses guard)
  validateOutcomeInput(o: unknown): ValidOutcomeInput;   // throws TypeError; runs with inTransition = true
  stageAttach(req: { seq: number; tag: CleanupTag; outcomeId: string }): () => void;   // returns undo; does NOT notify
  commitAttach(seq: number, beforeDelivery?: () => void): void;   // installs the staged attachment, runs beforeDelivery, then delivers
  commitFallback(req: { seq: number; tag: CleanupTag; outcomeId: string }, beforeDelivery?: () => void): void;   // infallible: attachment + immediate 'incomplete' deadline publication in one commit (PG14)
  publish(seq: number, kind: 'deadline' | 'completion', result: 'clean' | 'incomplete'): void;   // §3.4 ordering, §3.5 obligation, G107, lineage, mustClean; the single publication entry every timer, completion and test uses
  head(id: string): string; hasObligation(): boolean;
  pinned: 'unknown' | 'absent' | { value: string }; publishPinned(outcomeId: string): void;
  onDispose(fn: () => void): void;                 // hooks run by dispose() in registration order, each in try/catch
}

type Attachment = { seq: number; tag: CleanupTag; outcomeId: string };
type PublicationKind = 'deadline' | 'completion';
type CleanupResult = 'clean' | 'incomplete';
type JsonObject = { readonly [key: string]: JsonValue };
type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;

const MAX_OUTCOME_DEPTH = 8;
const MAX_OUTCOME_BYTES = 16 * 1024;
const noop = () => undefined;

function invalidOutcome(): never {
  throw new TypeError('invalid outcome');
}

function copyOutcomeInput(input: unknown): ValidOutcomeInput {
  let remaining = MAX_OUTCOME_BYTES;

  function charge(bytes: number): void {
    remaining -= bytes;
    if (remaining < 0) invalidOutcome();
  }

  function chargeString(value: string): void {
    if (value.length > remaining) invalidOutcome();
    // Count the UTF-8 bytes of the JSON string, including quotes and escapes.
    for (const character of JSON.stringify(value)) {
      const point = character.codePointAt(0)!;
      charge(point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4);
    }
  }

  function copy(value: unknown, depth: number): JsonValue {
    if (depth > MAX_OUTCOME_DEPTH) invalidOutcome();
    if (value === null || typeof value === 'boolean') {
      charge(value === false ? 5 : 4);
      return value;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      charge(String(value).length);
      return value;
    }
    if (typeof value === 'string') {
      chargeString(value);
      return value;
    }
    if (typeof value !== 'object' || value === null) invalidOutcome();

    const array = Array.isArray(value);
    const prototype: unknown = Object.getPrototypeOf(value);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) invalidOutcome();

    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(descriptors);
    function readDataProperty(key: string): unknown {
      const descriptor = descriptors[key];
      if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) invalidOutcome();
      return descriptor.value;
    }

    if (array) {
      const length: unknown = descriptors.length.value;
      if (typeof length !== 'number' || length !== keys.length - 1) invalidOutcome();
      charge(2 + Math.max(0, length - 1));
      const result: JsonValue[] = [];
      for (let i = 0; i < length; i += 1) {
        result.push(copy(readDataProperty(String(i)), depth + 1));
      }
      return Object.freeze(result);
    }

    charge(2 + Math.max(0, keys.length - 1));
    const entries: [string, JsonValue][] = [];
    for (const key of keys) {
      if (typeof key !== 'string') invalidOutcome();
      chargeString(key);
      charge(1);
      entries.push([key, copy(readDataProperty(key), depth + 1)]);
    }
    return Object.freeze(Object.fromEntries(entries));
  }

  if (input === null || typeof input !== 'object' || Array.isArray(input)) invalidOutcome();
  const fields = copy(input, 0) as JsonObject;
  const id: unknown = Object.getOwnPropertyDescriptor(fields, 'id')?.value;
  const kind: unknown = Object.getOwnPropertyDescriptor(fields, 'kind')?.value;
  const phase: unknown = Object.getOwnPropertyDescriptor(fields, 'phase')?.value;
  if (typeof id !== 'string' || id.length === 0 || kind !== 'signout' || typeof phase !== 'string') invalidOutcome();
  const extras = Object.entries(fields).filter(([key]) => key !== 'id' && key !== 'kind' && key !== 'phase');
  const data = Object.freeze(Object.fromEntries(extras));
  return Object.freeze(Object.assign(Object.fromEntries(extras), { id, kind, phase, data } as const));
}

// Internal outcomes contain host-built data. Copy that data without applying
// public input limits to the host's own marker and lineage fields.
function freezeHostData(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeHostData));
  if (typeof value === 'object' && value !== null) {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, freezeHostData(entry)])));
  }
  return value;
}

function freezeOutcome(outcome: Outcome): Outcome {
  const { data, request } = outcome;
  return Object.freeze({
    ...outcome,
    ...(data && { data: freezeHostData(data) as Outcome['data'] }),
    ...(request && { request: Object.freeze({ seq: request.seq, tag: Object.freeze({ ...request.tag }) }) }),
  });
}

export function createHostCore(deps: { clock: Clock; lifecycle?: Partial<Lifecycle>; storageKey: string }): HostCore {
  const lifecycle: Lifecycle = {
    adopted: deps.lifecycle?.adopted ?? noop,
    signOutAccepted: deps.lifecycle?.signOutAccepted ?? noop,
    retired: deps.lifecycle?.retired ?? (record => {
      record.chain = record.chain.then(() => record.client.dispose()).catch(noop);
    }),
    persistFailed: deps.lifecycle?.persistFailed ?? noop,
  };
  const subscribers = new Set<() => void>();
  const listeners = new Set<(old: Handle) => void>();
  const disposeHooks: (() => void)[] = [];
  const handles = new WeakMap<ClientRecord, Handle>();
  const deliveryQueue: Snapshot[] = [];
  const deferred: (() => void)[] = [];
  const outcomes = new Map<string, Outcome>();
  const successors = new Map<string, string>();
  const staged = new Map<number, Attachment>();
  const attached = new Map<number, string>();
  let obligation: { seq: number; outcomeId: string } | null = null;
  let retryClaim: { outcomeId: string; seq: number | null } | null = null;
  let published: { seq: number; kind: PublicationKind } | null = null;
  let startupMarker: string | null = null;
  let attempt: AttemptSnapshot | null = null;
  let committed: Snapshot;
  let round: Snapshot | undefined;
  let mutationDepth = 0;
  let inClock = 0;

  const core: HostCore = {
    deps: { clock: deps.clock, lifecycle, storageKey: deps.storageKey },
    state: 'starting',
    current: null,
    leaving: null,
    provisional: null,
    get attempt() { return attempt; },
    set attempt(value) {
      attempt = value === null ? null : Object.freeze({ id: value.id, phase: value.phase, notice: value.notice });
    },
    committedRev: null,
    attemptRecord: () => null,
    onRecordRetired: noop,
    inTransition: false,
    disposed: false,
    startGen: 0,
    get inClock() { return inClock; },
    mustNormalize: false,
    mustClean: null,
    fenceFailedReads: false,
    signOutRunId: null,
    finishRegistering: false,
    nextSeq: 0,
    lifecycleErrors: 0,
    pinned: 'unknown',
    snapshot: () => round ?? committed,
    subscribe,
    ownerHandle,
    isOwner: handle => handle !== null && ownerHandle() === handle,
    onOwnershipLost,
    canAdmit,
    postOutcome,
    dispose,
    commit,
    endOwner,
    callHook,
    makeOwner,
    dropOwner,
    tokenOwner,
    isTokenOwner,
    claimRetry,
    retryPending: () => retryClaim !== null,
    releaseRetryClaim,
    inRound: () => round !== undefined,
    defer: call => { deferred.push(call); },
    callClock,
    post,
    validateOutcomeInput,
    stageAttach,
    commitAttach,
    commitFallback,
    publish,
    head,
    hasObligation: () => obligation !== null,
    publishPinned,
    onDispose: fn => { if (!core.disposed) disposeHooks.push(fn); },
  };
  committed = buildSnapshot();

  function subscribe(fn: () => void): () => void {
    if (core.disposed || core.inTransition) return noop;
    const subscriber = () => fn();
    subscribers.add(subscriber);
    return () => {
      if (core.disposed || core.inTransition) return;
      subscribers.delete(subscriber);
    };
  }

  function onOwnershipLost(fn: (old: Handle) => void): () => void {
    if (core.disposed || core.inTransition) return noop;
    const listener = (old: Handle) => fn(old);
    listeners.add(listener);
    return () => {
      if (core.disposed || core.inTransition) return;
      listeners.delete(listener);
    };
  }

  function tokenOwner(): ClientRecord | null {
    const record = core.current;
    return !core.disposed && record && !record.retired ? record : null;
  }

  function isTokenOwner(record: ClientRecord): boolean {
    return core.tokenOwner() === record;
  }

  function ownerHandle(): Handle | null {
    const current = core.current;
    return current && isTokenOwner(current) ? handles.get(current) ?? null : null;
  }

  function makeOwner(record: ClientRecord): Handle {
    const handle = Object.freeze({});
    handles.set(record, handle);
    return handle;
  }

  function dropOwner(record: ClientRecord): Handle | null {
    const handle = handles.get(record) ?? null;
    handles.delete(record);
    return handle;
  }

  function canAdmit(): boolean {
    return core.state === 'signedOut'
      && core.current === null
      && core.leaving === null
      && !core.hasObligation()
      && core.mustClean === null
      && !core.mustNormalize
      && !core.disposed;
  }

  function callHook<K extends keyof Lifecycle>(key: K, record: ClientRecord): void {
    try {
      lifecycle[key](record);
    } catch {
      core.lifecycleErrors += 1;
    }
  }

  function callClock<T>(fn: () => T): T {
    inClock += 1;
    try {
      return fn();
    } finally {
      inClock -= 1;
    }
  }

  function deliver(): void {
    if (round || mutationDepth > 0) return;
    try {
      while (deliveryQueue.length || deferred.length) {
        round = deliveryQueue.shift();
        if (round) {
          for (const subscriber of [...subscribers]) {
            try {
              subscriber();
            } catch {
              // A subscriber cannot interrupt the round.
            }
          }
          round = undefined;
        } else {
          deferred.shift()?.();
        }
      }
    } finally {
      round = undefined;
    }
  }

  function mutateState(mutate: () => void): void {
    mutationDepth += 1;
    try {
      mutate();
    } finally {
      mutationDepth -= 1;
    }
  }

  function buildSnapshot(): Snapshot {
    const promotion = core.committedRev;
    const committedRev = promotion && ownerHandle() === promotion.handle ? promotion.rev : null;
    return Object.freeze({ state: core.state, outcome: selectOutcome(), startupMarker, attempt: core.attempt, committedRev });
  }

  function queueCommit(mutate: () => void, beforeDelivery?: () => void): void {
    mutateState(mutate);
    if (mutationDepth > 0) {
      // A nested internal operation belongs to the enclosing transition.
      beforeDelivery?.();
      return;
    }
    committed = buildSnapshot();
    beforeDelivery?.();
    deliveryQueue.push(committed);
  }

  function commitChange(mutate: () => void, beforeDelivery?: () => void): void {
    queueCommit(mutate, beforeDelivery);
    deliver();
  }

  function commit(mutate: () => void): void {
    if (core.disposed) return;
    commitChange(mutate);
  }

  function endOwner(mutate: () => void): void {
    if (core.disposed) return;
    const current = core.current;
    const old = ownerHandle();
    const previous = core.inTransition;
    core.inTransition = true;
    try {
      mutateState(mutate);
      if (current && handles.get(current) === old) dropOwner(current);
      committed = buildSnapshot();
      if (old !== null) {
        for (const listener of [...listeners]) {
          try {
            listener(old);
          } catch {
            // A listener cannot prevent later listeners from observing the loss.
          }
        }
      }
    } finally {
      core.inTransition = previous;
    }
    deliveryQueue.push(committed);
    deliver();
  }

  function head(id: string): string {
    let next = successors.get(id);
    while (next !== undefined) {
      id = next;
      next = successors.get(id);
    }
    return id;
  }

  function selectOutcome(): Outcome | null {
    if (obligation) {
      const outcome = outcomes.get(head(obligation.outcomeId));
      if (outcome) {
        return Object.freeze(outcome.kind === 'signout'
          ? { ...outcome, obligation: 'incomplete' }
          : { ...outcome, obligation: 'incomplete', notice: 'failed', canRetry: true });
      }
    }
    let newest: Outcome | null = null;
    let pendingEnd: Outcome | null = null;
    for (const outcome of outcomes.values()) {
      if (outcome.superseded) continue;
      if (!newest || outcome.seq > newest.seq) newest = outcome;
      if ((outcome.kind === 'ended' || outcome.kind === 'abandon') && outcome.request && outcome.result === 'pending'
        && (!pendingEnd || outcome.seq > pendingEnd.seq)) pendingEnd = outcome;
    }
    return core.mustClean && pendingEnd ? pendingEnd : newest;
  }

  function claimRetry(outcomeId: string, requestSeq: number): boolean {
    if (core.disposed || retryClaim) return false;
    const outcome = selectOutcome();
    if (outcome?.id !== outcomeId || (outcome.kind !== 'ended' && outcome.kind !== 'abandon') || outcome.obligation !== 'incomplete'
      || outcome.request?.seq !== requestSeq || outcome.result !== 'incomplete') return false;
    retryClaim = { outcomeId, seq: null };
    return true;
  }

  function releaseRetryClaim(): void {
    if (retryClaim?.seq === null) retryClaim = null;
  }

  function post(outcome: Outcome): void {
    const predecessor = outcome.kind === 'startup' ? outcome.data?.predecessor : undefined;
    if (typeof predecessor === 'string') {
      const prior = outcomes.get(predecessor);
      if (prior && predecessor !== outcome.id) {
        outcomes.set(predecessor, Object.freeze({ ...prior, superseded: true }));
        successors.set(predecessor, outcome.id);
      }
    }
    // Obligation is an overlay on the selected outcome, never stored on it.
    const { obligation: _obligation, ...stored } = outcome;
    outcomes.set(outcome.id, freezeOutcome(stored));
    core.nextSeq = Math.max(core.nextSeq, outcome.seq);
  }

  function isOutcomeIdAllowed(id: string): boolean {
    if (id.startsWith('startup:') || id.startsWith('ended:') || id.startsWith('abandon:')) return false;
    const prior = outcomes.get(id);
    return prior === undefined || prior.kind === 'signout';
  }

  function validateOutcomeInput(input: unknown): ValidOutcomeInput {
    const previous = core.inTransition;
    core.inTransition = true;
    try {
      const value = copyOutcomeInput(input);
      if (!isOutcomeIdAllowed(value.id)) invalidOutcome();
      return value;
    } catch {
      return invalidOutcome();
    } finally {
      core.inTransition = previous;
    }
  }

  function commitPost(value: ValidOutcomeInput): void {
    if (core.disposed) return;
    const { id, kind, phase, data } = value;
    const prior = outcomes.get(id);
    // Only a sign-out outcome has caller-owned fields.
    if (prior && prior.kind !== kind) return;
    queueCommit(() => {
      if (prior) {
        outcomes.set(id, Object.freeze({ ...prior, phase, data }));
      } else {
        outcomes.set(id, Object.freeze({ id, kind, phase, data, seq: ++core.nextSeq, notice: null, canRetry: false }));
      }
    });
  }

  function postOutcome(input: unknown): void {
    if (core.disposed || core.inTransition || core.inClock > 0) throw new TypeError('postOutcome refused');
    const value = validateOutcomeInput(input);
    if (core.inRound()) {
      core.defer(() => commitPost(value));
    } else {
      commitPost(value);
      deliver();
    }
  }

  function stageAttach(req: Attachment): () => void {
    const entry = { ...req, tag: Object.freeze({ ...req.tag }) };
    staged.set(req.seq, entry);
    return () => {
      if (staged.get(req.seq) === entry) staged.delete(req.seq);
    };
  }

  function installAttachment(req: Attachment): void {
    attached.set(req.seq, req.outcomeId);
    const id = head(req.outcomeId);
    const outcome = outcomes.get(id);
    if (outcome) {
      const request = Object.freeze({ seq: req.seq, tag: req.tag });
      outcomes.set(id, Object.freeze({ ...outcome, request, result: 'pending' }));
    }
  }

  function commitAttach(seq: number, beforeDelivery?: () => void): void {
    if (core.disposed) return;
    const req = staged.get(seq);
    if (!req) return;
    staged.delete(seq);
    commitChange(() => {
      if (req.tag.kind === 'retry' && retryClaim?.outcomeId === req.outcomeId && retryClaim.seq === null) {
        retryClaim.seq = req.seq;
      }
      installAttachment(req);
    }, beforeDelivery);
  }

  function canPublish(seq: number, kind: PublicationKind): boolean {
    return published === null || seq > published.seq
      || (seq === published.seq && kind === 'completion' && published.kind === 'deadline');
  }

  function applyPublication(seq: number, kind: PublicationKind, result: CleanupResult, outcomeId: string): void {
    if (retryClaim !== null && retryClaim.seq !== null && seq >= retryClaim.seq) retryClaim = null;
    published = { seq, kind };
    if (result === 'incomplete') {
      obligation = { seq, outcomeId };
    } else {
      // canPublish already excluded older clean results and duplicate completions.
      obligation = null;
      if (core.mustClean && seq > core.mustClean.since) core.mustClean = null;
    }

    const id = head(outcomeId);
    const outcome = outcomes.get(id);
    if (outcome?.request?.seq === seq) {
      outcomes.set(id, Object.freeze({ ...outcome, result }));
    }
  }

  function publish(seq: number, kind: PublicationKind, result: CleanupResult): void {
    if (core.disposed || !canPublish(seq, kind)) return;
    const outcomeId = attached.get(seq);
    if (outcomeId === undefined) return;
    commitChange(() => applyPublication(seq, kind, kind === 'deadline' ? 'incomplete' : result, outcomeId));
  }

  function commitFallback(req: Attachment, beforeDelivery?: () => void): void {
    if (core.disposed) return;
    commitChange(() => {
      installAttachment({ ...req, tag: Object.freeze({ ...req.tag }) });
      if (canPublish(req.seq, 'deadline')) applyPublication(req.seq, 'deadline', 'incomplete', req.outcomeId);
    }, beforeDelivery);
  }

  function publishPinned(outcomeId: string): void {
    if (core.disposed) return;
    const id = head(outcomeId);
    const outcome = outcomes.get(id);
    const marker = typeof core.pinned === 'object' ? core.pinned.value : null;
    if (!outcome || (startupMarker === marker && outcome.data?.startupMarker === marker)) return;
    commitChange(() => {
      startupMarker = marker;
      const data = Object.freeze({ ...outcome.data, startupMarker: marker });
      outcomes.set(id, Object.freeze({ ...outcome, data }));
    });
  }

  function dispose(): void {
    if (core.disposed || core.inTransition) return;
    if (core.inRound()) {
      core.defer(dispose);
      return;
    }
    core.disposed = true;
    subscribers.clear();
    listeners.clear();
    core.startGen += 1;
    for (const hook of disposeHooks.splice(0)) {
      try {
        hook();
      } catch {
        // A failing teardown hook cannot prevent the remaining hooks.
      }
    }
  }

  return core;
}
