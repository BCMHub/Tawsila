# TAW-57 (HOST-1) Auth Host Core Implementation Plan

> **For implementers:** Use superpowers:executing-plans and superpowers:test-driven-development. Follow the tasks in order. Each task writes its failing tests first, records the red run, implements, records the green run, and commits. Claude authored this plan under TAW-61; Codex gates it.

LANE: Critical — auth/session. TAW-61 is the Standard docs-only authoring card.

**Goal** — Build the HOST-1 auth host core as library code: host state and owner handles, the ownership-loss hook, per-client storage views, the verified cleanup queue, the outcome channel, the marker queue, start-up and restart, and the sign-out primitives TAW-9 uses. The running app does not change (H1-AC4).

**Architecture** — Six small modules under `apps/mobile/src/features/auth/host/`, composed by `createAuthHost(deps)`, plus an additive marker queue in `features/auth/installGuard.ts`. Every dependency (auth-client factory, raw storage, marker, clock, lifecycle hooks) is injected, so tests drive the real modules against the installed Supabase `AuthClient`, the real `secureStorage` adapter over an inspectable map, a mocked `File` and a controllable clock. No module outside the host folder imports the host in this card.

**Tech stack** — TypeScript (strict), React Native 0.88 / Expo 58, `@supabase/supabase-js` and `@supabase/auth-js` 2.118.0, `expo-secure-store` 58.0.2, `expo-file-system` 58.0.10, Jest (`jest-expo` preset, `npm test` = `jest --runInBand`).

- Spec: [2026-12-06-TAW-57-host-core-design.md](../specs/2026-12-06-TAW-57-host-core-design.md), commit `2f2d2b1`, blob `2e58db450d6c9c8aff97552144cad6a4b855e32c`, spec gate attempt 12 PASS (`docs/superpowers/gates/TAW-57-spec-gate.md`).
- Criteria: external `.clh/evidence/TAW-61/criteria-TAW-57-rev3.md`, SHA-256 `eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4` (H1-AC1–H1-AC4).
- Contract: external `.clh/evidence/TAW-51/split-drafts-TAW-9.md` §3 (H1–H10) and amendments A1–A7, Revision 19, Round 20; split record `.clh/evidence/TAW-58/split-drafts-TAW-57.md`. Consumer: TAW-9 spec `2026-12-03-TAW-9-design.md` §3.2–3.4 and plan `2026-12-05-TAW-9-logout.md`.
- Section references "§n" below are to the spec. "Tn" are the spec's tests (§8). Commands run from `apps/mobile` unless stated.

## Global constraints

- Implement exactly the spec. Any behaviour, signature or assertion that has to differ from the spec stops the work and goes back to a spec revision (no spec change is decided during implementation).
- **No app behaviour change (H1-AC4).** Do not edit any file outside the allowed paths. Do not import the host from any app module. `installGuard.ts` keeps `createInstallGuard`, `installGuard` and their behaviour byte-for-byte; only new exports are added.
- **Allowed paths** (spec §5): `src/features/auth/host/{state,views,cleanup,startup,signOut,index}.ts` (new); `src/features/auth/installGuard.ts` (additive exports only); new `src/__tests__/auth/host/**`; `src/__tests__/auth/installGuard.test.ts` (new cases only; the two existing cases unchanged).
- Owner decisions in force: O-1–O-12 (spec §1). O-12 applies only when `text()` fails **and** `exists === false`. Residual R12 is accepted; R6, R9 are not preventable here.
- Constants: `D_start` 20 000 ms absolute; `D_marker` 5 000 ms from `classify` submission; `D_clean` 15 000 ms absolute per request (§3.7).
- Every injected call that may throw is only `clock.setTimeout`, the raw adapter, the marker's native calls, the auth-client factory, and the lifecycle hooks (§3.1, §3.4 step 2). Everything else the host builds is plain frozen data (G106) and must not throw.
- No network effect outside tests. The throwaway revocation client (§3.6 step 5) uses the injected `fetch` of the auth-client factory.
- Not built (O-6): `settleSignOut`, a requester-owned `ResultTracker`. Not in this card: client lifecycle, events, session reads, persist-failure handling, data client (HOST-2); attempts, provider, call sites (HOST-3).

## File and test ownership

| Task | Paths under `apps/mobile/src` | Responsibility |
|---|---|---|
| 1 | `__tests__/auth/host/harness.ts`, `__tests__/auth/host/harness.test.ts` | Test doubles and the no-unhandled-rejection guard (T17) |
| 2 | `features/auth/installGuard.ts`, `__tests__/auth/installGuard.test.ts`, `__tests__/auth/host/marker.test.ts` | Marker queue (§3.10; T9) |
| 3 | `features/auth/host/state.ts`, `__tests__/auth/host/state.test.ts` | Host record, transitions, guard, handles, loss hook, delivery rounds, outcome channel, `canAdmit` (§3.2, §3.5; T10, T13, T16, T19 parts) |
| 4 | `features/auth/host/views.ts`, `__tests__/auth/host/views.test.ts` | Storage views, Shape, read-suspect guard, in-flight drain (§3.3; T1, T2 view part, T6) |
| 5 | `features/auth/host/cleanup.ts`, `__tests__/auth/host/cleanup.test.ts` | Queue, physical run, deadlines, ordering, obligation updates, fallback (§3.4; T3, T5) |
| 6 | `features/auth/host/startup.ts`, `__tests__/auth/host/startup.test.ts`, `__tests__/auth/host/restart.test.ts` | Start-up, classification, pinning, normalization, `mustClean`, restart lineage (§3.6; T2 pre-read part, T7, T8, T15, T20, T21, T22 first half) |
| 7 | `features/auth/host/signOut.ts`, `__tests__/auth/host/signOut.test.ts` | `beginSignOut`, `failedSince`, `finishSignOut`, public `cleanup` (§3.8; T12, T19 parts, T22 second half) |
| 8 | `features/auth/host/index.ts`, `__tests__/auth/host/{isolation,disposal,reentry}.test.ts` | Composition, disposal, installed-SDK isolation and re-entry (§3.9, §4; T4, T11, T18, T19) |
| 9 | `__tests__/auth/host/noAppChange.test.ts` | Source scan and full-suite evidence (T14, T17) |

## Review focus

- Synchronous transitions and the five-step order of §3.2; ordered delivery rounds and the single delivery rule (deferred `restart`/`postOutcome`/`dispose`, refused `beginSignOut`).
- That no ownership, state or adapter effect happens after `dispose()`, after a stale generation, or past an absolute cutoff.
- Obligation, lineage and `mustClean` semantics (§3.5, §3.6 step 5), and `result` vs `obligation` on outcomes (G107).
- Finish reservation order and the fallback barrier (§3.4, §3.8): reservation → cache → retire → register or fallback.
- No app module imports the host; `installGuard.ts` existing exports unchanged.

## Task 0 — Admission and baseline

- [ ] **0.1 Admission.** Verify TAW-61 is DONE with its spec and plan integrated through the normal flow, the owner has approved TAW-57 scope revision 3 and marked TAW-57 READY with these exact allowed paths, and the approval names the spec blob `2e58db450d6c9c8aff97552144cad6a4b855e32c` and this plan's approved blob. Re-fetch the TAW-57 criteria and compare their SHA-256 with `criteria-TAW-57-rev3.sha256`. Any mismatch stops the work.
- [ ] **0.2 Baseline.** In the implementation worktree, from `apps/mobile`: `npx --no-install tsc --noEmit`, `npm test`, `npm run lint`. Record exit codes, test counts and package versions (`npm ls @supabase/supabase-js @supabase/auth-js expo-secure-store expo-file-system`). The versions must equal §2's; a difference stops the work.
- [ ] **0.3 Installed-SDK probe.** Write a throwaway test (not committed) that, under the `jest-expo` preset, imports `AuthClient` from `@supabase/supabase-js`, constructs it with `skipAutoInitialize: true`, a storage object that records calls, and an injected `fetch`, and asserts zero storage calls after construction (S0). Record the result. If the import fails under the preset, stop: the spec's test approach (§8) needs a revision.

## Task 1 — Test harness and unhandled-rejection guard

**Files:** create `src/__tests__/auth/host/harness.ts`, `src/__tests__/auth/host/harness.test.ts`.

- [ ] **1.1 Red.** Write `harness.test.ts` asserting each double's behaviour below; run `npm test -- src/__tests__/auth/host/harness.test.ts` and record the failure (module missing).
- [ ] **1.2 Implement `harness.ts`.** Exports (types shown; implement them fully):

```ts
// Native secure store double for createSecureStorage(store): an inspectable map.
export type NativeOp = { op: 'get' | 'set' | 'delete'; key: string; seq: number };
export function createNativeStore(): {
  store: { getItemAsync(k: string): Promise<string | null>; setItemAsync(k: string, v: string): Promise<void>; deleteItemAsync(k: string): Promise<void> };
  map: Map<string, string>;
  log: NativeOp[];                                   // every native call, in submission order
  hold(match: (o: NativeOp) => boolean): { release(): void; fail(e?: unknown): void; seen(): boolean };
  rejectNext(match: (o: NativeOp) => boolean, e?: unknown): void;
  throwSyncNext(match: (o: NativeOp) => boolean): void; // synchronous throw at submission
};
// Controllable clock. setTimeout can be made to throw on its next call.
export function createClock(start?: number): {
  clock: { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
  advance(ms: number): void;                         // runs due timers in order
  delayTimers(on: boolean): void;                    // when on, due timers do not fire on advance
  throwOnNextSetTimeout(): void;
};
// Mocked expo-file-system File for createMarker(getFile).
export function createFileDouble(initial: string | null): {
  getFile: () => Promise<{ text(): Promise<string>; write(v: string): Promise<void>; readonly exists: boolean }>;
  bytes(): string | null;
  holdNext(op: 'text' | 'write'): { release(): void; fail(e?: unknown, changeBytesTo?: string | null): void };
  failText(times: number): void; existsReturns(v: boolean | 'throw'): void;
  failGetFile(times: number): void; calls: { getFile: number; text: number; write: number; exists: number };
};
// Installed AuthClient factory with intercepted fetch.
export function createAuthClientFactory(): {
  newAuthClient: (storage: unknown, storageKey: string) => import('@supabase/supabase-js').AuthClient;
  requests: { url: string; method: string; body: unknown }[];
  respond(match: (url: string) => boolean, reply: Response | (() => Promise<Response>)): void;
  hold(match: (url: string) => boolean): { release(reply: Response): void };
};
export function sessionJson(o?: Partial<{ access_token: string; refresh_token: string; expires_at: number; user: Record<string, unknown> }>): string;
export const STORAGE_KEY: string;                    // 'sb-test-auth-token'
// T17: fails the current test on any unhandled rejection or uncaught exception.
export function installRejectionGuard(): void;       // call in each host test file's top level
```

`installRejectionGuard` registers `process.on('unhandledRejection')` and `process.on('uncaughtException')` in `beforeEach`, collects events, and in `afterEach` flushes pending microtasks (`await new Promise(r => setImmediate(r))`) and fails the test with the collected reasons, then removes its listeners.
- [ ] **1.3 Green.** Run the same command; all harness tests pass. Commit: `TAW-57: host test harness`.

## Task 2 — Marker queue (§3.10; T9)

**Files:** modify `src/features/auth/installGuard.ts` (append only); add cases to `src/__tests__/auth/installGuard.test.ts`; create `src/__tests__/auth/host/marker.test.ts`.

```ts
export type MarkerFile = { text(): Promise<string>; write(v: string): Promise<void>; readonly exists: boolean };
export type Classification = { value: string } | { absent: true } | { unreadable: true };
export type MarkerWriteError = Error & { submitted: boolean };
export type Marker = {
  write(value: string): Promise<void>;           // rejects with MarkerWriteError
  queueWrite(value: string): void;
  readAfterWrites(): Promise<string>;            // rejects { code: 'absent-or-unreadable' }
  classify(): Promise<Classification>;           // never rejects
  idle(): Promise<void>;
  known(): 'verified' | 'notVerified' | 'unknown';
};
export function createMarker(getFile: () => Promise<MarkerFile>): Marker;
export const marker: Marker;                     // createMarker(lazy expo-file-system File at Paths.document/'install-session-guard')
```

- [ ] **2.1 Red.** In `marker.test.ts` write T9: FIFO order of writes, each awaited; a held write delays `readAfterWrites` and `classify`; a write rejected after changing bytes (`holdNext('write').fail(e, 'x')`) → queue continues and the read returns `'x'`; `readAfterWrites` rejects `{ code: 'absent-or-unreadable' }` when `text()` throws and never resolves `null`; `classify` → `{ absent: true }` when `text()` throws and `exists` is false, `{ unreadable: true }` when `exists` is true or throws, `{ unreadable: true }` when `getFile` fails (G96); a synchronous throw while preparing the native write → `submitted: false`; a native rejection → `submitted: true`; a caller-side timeout (racing a timer) does not release the held write (the next operation still waits); `known()` transitions per §3.10; `idle()` resolves only after every submitted operation settled. **G93:** with `jest.isolateModules`, mock `expo-file-system` with a factory that counts module evaluation and `File` construction; `require('../../features/auth/installGuard')` → both counts 0; the first `marker.classify()` → 1 each; a failing `getFile` fails only that operation and the next operation calls `getFile` again. In `installGuard.test.ts` add one case: importing the module does not construct a `File`. Run `npm test -- src/__tests__/auth/host/marker.test.ts src/__tests__/auth/installGuard.test.ts`; record red.
- [ ] **2.2 Implement.** Append `createMarker` and `marker` to `installGuard.ts`. One promise-chain FIFO; each operation calls `getFile()` inside its own queued step. `write`: call `file.write(value)` inside `try` (synchronous throw → reject `submitted: false`), await it (rejection → reject `submitted: true`). `known()` state per §3.10. No timers inside the queue. Leave `createInstallGuard`/`installGuard` untouched.
- [ ] **2.3 Green.** Same command passes, including the two existing `installGuard.test.ts` cases unchanged. Commit: `TAW-57: additive marker queue`.

## Task 3 — Host state, delivery and outcome channel (§3.2, §3.5)

**Files:** create `src/features/auth/host/state.ts`, `src/__tests__/auth/host/state.test.ts`.

Types (export from `state.ts`):

```ts
export type HostState = 'starting' | 'startFailed' | 'cleaning' | 'signedOut' | 'signingOut' | 'attempt' | 'signedIn';
export type Notice = 'cancelled' | 'unavailable' | 'offline' | 'provider_failed' | 'failed';   // today's AuthProvider Notice values
export type CleanupTag = Readonly<{ kind: 'startup' | 'signout' | 'preclear' | 'abandon' | 'ended' | 'retry'; run?: string; attempt?: string }>;
export type OutcomeInput = { id: string; kind: 'signout'; phase: string; [extra: string]: unknown };
export type Outcome = Readonly<{
  id: string; kind: 'startup' | 'signout' | 'abandon' | 'ended'; seq: number;
  notice: Notice | null; canRetry: boolean; phase?: string;
  request?: Readonly<{ seq: number; tag: CleanupTag }>; result?: 'pending' | 'clean' | 'incomplete';
  obligation?: 'incomplete'; superseded?: true; data?: Readonly<Record<string, unknown>>;
}>;
export type Snapshot = Readonly<{ state: HostState; outcome: Outcome | null; startupMarker: string | null }>;
export type Handle = object;                     // opaque; Object.freeze({}) per owner change
export type Lifecycle = { adopted(r: ClientRecord): void; signOutAccepted(r: ClientRecord): void; retired(r: ClientRecord): void; persistFailed(r: ClientRecord): void };
// Shared injected shapes (also used by Tasks 4–8):
export type StorageAdapter = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void> };   // createSecureStorage(...)
export type StorageView = StorageAdapter;        // what the AuthClient receives as `storage`
export type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
// `HostCore` (internal, this file) and `CleanupQueueApi` (= return type of createCleanupQueue, Task 5) are module-internal types.
// `ClientRecord` is defined in views.ts (Task 4) and imported here as a type only.
```

Verify the `Notice` union against `src/features/auth/AuthProvider.tsx` before writing it; use the exact exported type if one exists (import it as a type only), else copy the literal union.

- [ ] **3.1 Red.** `state.test.ts`, using a minimal record stub (no SDK):
  - **Transition order (§3.2):** a test transition that ends an owner runs guard → ownership change → listeners → guard clear → one notification; inside a listener `isOwner(old)` is false and public operations are refused; a throwing listener is caught and later listeners still run; a throwing lifecycle hook is counted in `lifecycleErrors` and nothing is skipped (G103).
  - **Snapshots:** identical calls between transitions return the same frozen object; deep `Object.isFrozen` on outcome, `request`, `data` (G106).
  - **Delivery (T16, G113, G114, G97):** two subscribers; the first throws → the second still receives the round; on a `startFailed` round the first calls a deferred `restart` stand-in → the second reads `snapshot()` as `startFailed`; the next round delivers the successor; `beginSignOut`-style refusal during a round returns null; a deferred `dispose` commits after the round and the remaining subscribers saw the round (T19 part).
  - **Outcome channel:** `postOutcome` validation (§3.5) — accepted plain JSON; rejected getter (never invoked), `Map`, `Date`, class instance, function, symbol, depth 9, 16 KB + 1, Proxy whose traps call public methods (nested calls refused, outer throws `TypeError`, state unchanged) (G106, T18 part); re-post keeps `seq` and every host-owned field (G109); lineage `head()`; obligation set/clear rules incl. own-deadline replacement and older-clean-ignored (G77); selection with `obligation` overlay vs own `result` (G107).
  - **`canAdmit` (T13):** false in each non-`signedOut` state, with an obligation, with `mustNormalize`, with `mustClean`; true after a later clean.
  Run `npm test -- src/__tests__/auth/host/state.test.ts`; record red.
- [ ] **3.2 Implement `state.ts`.** A `HostCore` object (internal) holding `state`, `current`, `leaving`, handles (`WeakMap<ClientRecord, Handle>`), `inTransition`, `disposed`, outcomes (`Map<id, Outcome>` with posting `seq`), `obligation`, `published`, `mustNormalize`, `mustClean`, `pinned`, `signOutRunId`, `finishRegistering`, the delivery queue and round flag, the deferred-call queue, `listeners`, `subscribers`, `lifecycleErrors`. Provide `commit(mutator)` that applies a mutator synchronously, builds a new frozen snapshot, appends it to the delivery queue, and — if no round is active — delivers rounds in order (each subscriber in `try/catch`; `snapshot()` returns the round snapshot while delivering), then runs deferred calls in order (each committing its own round). Provide `endOwner(kind, mutator)` implementing the five-step order. Provide `_post`, `attach(request)`, `publish(seq, kind: 'deadline' | 'completion', result)` applying §3.4 ordering, §3.5 obligation, G107 pairing and lineage. Provide `validateOutcomeInput(o)` using `Object.getOwnPropertyDescriptors` with data-descriptor-only recursion, run with `inTransition = true` inside `try/finally`. Freeze every built value recursively.
- [ ] **3.3 Green** and commit: `TAW-57: host state, delivery and outcome channel`.

## Task 4 — Storage views (§3.3)

**Files:** create `src/features/auth/host/views.ts`, `src/__tests__/auth/host/views.test.ts`.

```ts
export type Failures = Readonly<{ read: number; shape: number; write: number; remove: number; suppressedRemove: number }>;
export type ClientRecord = {
  readonly id: number; readonly client: AuthClient; readonly view: StorageView;
  retired: boolean; readSuspect: boolean; persistFailed: boolean;
  lastMain: 'none' | 'valid' | 'null' | 'failed' | 'shape';
  drain: Promise<void> | null;                    // set by retire()
};
export function isValidSession(raw: string): boolean;   // Shape (§3.3, G120)
export function failuresOf(r: ClientRecord): Failures;
export function changed(r: ClientRecord, snap: Failures, op: keyof Failures): boolean;
```

`StorageView` implements `getItem/setItem/removeItem` per the §3.3 table and keeps the in-flight set. The view needs from the host only: `isTokenOwner(r)`, `lifecycle` and `storageKey`; pass them in when creating it.

- [ ] **4.1 Red.** T1 and T2 (view part) with the real `createSecureStorage(createNativeStore().store)`:
  - live forward; dead view never touches the adapter; per-record counters; retired counters readable;
  - G84: adapter `null` → no counter; JSON `null`, malformed, wrong types → `shape++`; rejection → `read++`, `readSuspect`;
  - G88: main-key `getItem` held across `retire` → resolves `null`, still counted (also with a rejection → `read++`);
  - G101: main-key `setItem` rejection on the token owner → `persistFailed` then `lifecycle.persistFailed` then the write promise resolves (order recorded); a throwing hook is counted and the write still resolves;
  - read-suspect: after a failed main read, every removal of the four keys is suppressed (`suppressedRemove++`) for the record's life;
  - Shape table of T2 and G120 (`user.__isUserNotAvailableProxy` present → rejected), `expires_at` 0, negative, `NaN`, `Infinity`, `refresh_token` `null`/`''`, missing `user`, empty or non-string `user.id`;
  - drain: `retire` freezes the in-flight set; `drain` resolves exactly when the held forwarded operations settle.
  Through the installed SDK (factory from Task 1): `signOut` on a record with empty storage → `shape` and `read` unchanged. Run `npm test -- src/__tests__/auth/host/views.test.ts`; record red.
- [ ] **4.2 Implement `views.ts`** and **4.3 Green**; commit `TAW-57: storage views`.

## Task 5 — Cleanup queue (§3.4)

**Files:** create `src/features/auth/host/cleanup.ts`, `src/__tests__/auth/host/cleanup.test.ts`.

```ts
export type CleanupRequest = Readonly<{ seq: number; tag: CleanupTag; result: Promise<'clean' | 'incomplete'> }>;
export function createCleanupQueue(deps: { raw: StorageAdapter; storageKey: string; clock: Clock; core: HostCore }): {
  enqueue(tag: CleanupTag, outcomeId: string, seq?: number): CleanupRequest;   // throws = definite refusal (§3.4 steps 1–3)
  reserve(): { seq: number; prev: Promise<void>; release(): void };            // finish reservation (§3.8)
  runReserved(res, req: { outcomeId: string; drain: Promise<void> | null }): CleanupRequest;   // normal path; throws before submission on timer failure
  fallback(res, req: { outcomeId: string; drain: Promise<void> | null }): CleanupRequest;      // never throws
  tail(): Promise<void>;
  onDispose(): void;                                                             // §3.9 run-stop rule
};
```

- [ ] **5.1 Red.** T3 and T5 plus §3.4 details: four-key run with orphan chunks in both banks → `clean`; delete rejection then `null` read → `incomplete`; write forwarded before retirement settles before the deletes; G91 — `throwOnNextSetTimeout()` → synchronous refusal, zero native calls, nothing registered; a held run publishes `incomplete` exactly at `D_clean`; a completion processed after `D_clean` with timers delayed → two notifications, deadline first; T5 ordering cases (incl. completion replacing its own deadline, older clean after newer deadline ignored, strict creation order); fallback: barrier installed synchronously, starts after `prev` and `drain`, publishes `incomplete` at once, `result` and barrier pending until every submitted call settled, first-submission sync throw after drain → `incomplete` and barrier released (G100, G108 ii), sync throw after one held call forwarded with a later request queued → later request waits for the held call (G108); `onDispose` — run in progress stops submitting, waits for forwarded calls and drain, resolves `incomplete`; queued request resolves `incomplete` with zero calls (G110). Run `npm test -- src/__tests__/auth/host/cleanup.test.ts`; record red.
- [ ] **5.2 Implement `cleanup.ts`.** Follow §3.4 literally: registration (record, attach, `clock.setTimeout`) before the tail swap; tail swap as two statements; deadline handler and late-completion rule call `core.publish`; fallback per steps 1–3 and the drain rule.
- [ ] **5.3 Green**; commit `TAW-57: cleanup queue`.

## Task 6 — Start-up and restart (§3.6, §3.7)

**Files:** create `src/features/auth/host/startup.ts`, `src/__tests__/auth/host/startup.test.ts`, `src/__tests__/auth/host/restart.test.ts`.

```ts
export function createStartup(deps: { core: HostCore; queue: CleanupQueueApi; marker: Marker; raw: StorageAdapter; storageKey: string; clock: Clock; newRecord: () => ClientRecord; newRevocationClient: () => AuthClient }): {
  start(): null | void;
  restart(): undefined | Promise<void>;            // G116
};
```

- [ ] **6.1 Red — `startup.test.ts`:** every T7 case (adoption with `lifecycle.adopted` once; rejected pre-read; `initialize` read failure; bytes malformed between pre-read and `initialize`; G89 key vanished; G90 late classification with delayed timer; residue → verified; residue removal failure; non-verified leftover → one revocation request, no refresh; pending classification → intact, later `verified-v1` Retry adopts, later run value Retry normalizes; G83 unreadable with run value; O-12 absent → no write, `startupMarker === null`, `canAdmit()` true; each run value normalizes; G99; G94; rewrite failures; `mustNormalize` blocks verified path; `initialize` stalling; result after `D_start` with delayed timer; `_enqueue` sync refusal; no storage call between construction and `initialize`; pinning visible before enqueue), T2 pre-read part, T15 (timer arming failures), T20, T21, T22 first half (proxy-user bytes → zero `GET /user`, no handle), G87 part of T10 (no handle, no listener on pre-hand-off retirement), G115 part of T18 (dispose from the pinned-marker notification → zero further native calls). Record red.
- [ ] **6.2 Red — `restart.test.ts`:** T8 (a)–(d) and G104, through a subscriber; restart return values (`undefined` outside `startFailed`; `Promise<void>` accepted, joined, deferred). Record red.
- [ ] **6.3 Implement `startup.ts`.** One async continuation per generation; `check()` (§3.6 step 1) before every native submission and after every await or notification; `classify` raced with the `D_marker` cutoff by `clock.now()` comparison as well as the timer; `pinned` order and publication only by the current generation after its pre-wait; decision table of step 3; verified path of step 4 with the ordered conditions; cleaning path of step 5 setting `mustClean` before any await; normalization; `D_start` handler (step 6); `restart` single-flight rule (step 7) with successor outcome and `superseded` predecessor; revocation through `newRevocationClient()` whose view is dead from construction, not awaited, rejection caught.
- [ ] **6.4 Green** both files; commit `TAW-57: start-up and restart`.

## Task 7 — Sign-out primitives (§3.8)

**Files:** create `src/features/auth/host/signOut.ts`, `src/__tests__/auth/host/signOut.test.ts`.

```ts
export type Ticket = Readonly<{ client: AuthClient; snapshot: Failures }>;
export function createSignOut(deps: { core: HostCore; queue: CleanupQueueApi }): {
  beginSignOut(initial: OutcomeInput): Ticket | null;
  failedSince(ticket: Ticket, op: 'read' | 'shape' | 'write' | 'remove'): boolean;   // unknown ticket → TypeError
  finishSignOut(ticket: Ticket, tag?: unknown): CleanupRequest;                      // never throws; tag not inspected
  cleanup(tag: unknown): CleanupRequest;                                             // public; throws = refusal before submission
};
```

- [ ] **7.1 Red.** Every T12 case; T19 G117 (re-entrant finish from the `retired` hook returns the same object; one physical cleanup of four deletes and four reads); T22 second half (cleanup from the `retired` hook refused while `finishRegistering`; accepted after return; both normal and fallback paths); public `cleanup` tag rules (own data descriptors; getter returning the right run → refused, getter not invoked; mismatched run → refused; before finish → refused; outside `signingOut` → refused); G106 `beginSignOut` input validation; G97 throwing subscriber still yields a usable ticket; G103 hook throws. Run `npm test -- src/__tests__/auth/host/signOut.test.ts`; record red.
- [ ] **7.2 Implement `signOut.ts`.** `beginSignOut`: preconditions; validate input under the guard (Task 3); one `endOwner` transition setting `signOutRunId`, `leaving`, `state`, invalidating the handle, calling `signOutAccepted`, `_post`; ticket = `Object.freeze({ client, snapshot: frozen copy })`, kept in a `WeakMap<Ticket, { record, baseline }>`. `finishSignOut`: unknown ticket → request resolving `incomplete`, nothing submitted; cached → return it; else `reserve()` → build and cache request → set `finishRegistering` → `retire(leaving)` → `runReserved` or, on its throw, `fallback` → clear `finishRegistering`. Public `cleanup`: guard, descriptor checks, `signOutRunId`, state and `finishRegistering` checks, then `enqueue({ kind: 'signout', run: signOutRunId }, signOutRunId)`.
- [ ] **7.3 Green**; commit `TAW-57: sign-out primitives`.

## Task 8 — Composition, disposal, isolation and re-entry (§3.9, §4)

**Files:** create `src/features/auth/host/index.ts`, `src/__tests__/auth/host/isolation.test.ts`, `src/__tests__/auth/host/disposal.test.ts`, `src/__tests__/auth/host/reentry.test.ts`.

```ts
export type AuthHostDeps = { newAuthClient: (storage: StorageView, storageKey: string) => AuthClient; rawStorage: StorageAdapter; storageKey: string; marker: Marker; clock: Clock; lifecycle?: Partial<Lifecycle> };
export type AuthHost = {
  start(): null | void; restart(): undefined | Promise<void>; snapshot(): Snapshot; subscribe(fn: () => void): () => void;
  ownerHandle(): Handle | null; isOwner(h: Handle): boolean; onOwnershipLost(fn: (h: Handle) => void): () => void; canAdmit(): boolean;
  postOutcome(o: OutcomeInput): void; cleanup(tag: unknown): CleanupRequest;
  beginSignOut(o: OutcomeInput): Ticket | null; failedSince(t: Ticket, op: 'read' | 'shape' | 'write' | 'remove'): boolean; finishSignOut(t: Ticket, tag?: unknown): CleanupRequest;
  dispose(): void; readonly lifecycleErrors: number;
};
export function createAuthHost(deps: AuthHostDeps): AuthHost;
```

`subscribe(fn)` calls `fn()` with no arguments (TAW-9 uses zero-argument listeners and reads `snapshot()`). Default lifecycle: `retired(r)` appends `r.client.dispose()` (caught); others no-op. No production instance is exported.

- [ ] **8.1 Red — `isolation.test.ts` (installed SDK):** T4 (a)–(c) and (d) on its separate schedule; T6 with the fault on the post-refresh re-read and the expired-session control.
- [ ] **8.2 Red — `disposal.test.ts`:** T11 (G110 multi-call run and queued request; listeners removed; continuations silent; held write still settles `marker.idle()` and `result`), T18 G110 (dispose before finish's first delete with a leaving write held).
- [ ] **8.3 Red — `reentry.test.ts`:** T10 (hook order on sign-out acceptance), T18 (nested `beginSignOut` refused during a `signedIn` round; deferred `restart`; Proxy input; accessor tags), T19 (restart return shapes; `const h: { restart(): void | Promise<void> } = host;` compiles — add the line in the test file so `tsc --noEmit` checks it; deferred dispose; re-entrant finish).
  Run `npm test -- src/__tests__/auth/host/`; record red for the new files.
- [ ] **8.4 Implement `index.ts`** wiring Tasks 3–7 and `dispose()` per §3.9 (set `disposed`, remove subscribers and listeners, clear request timers, retire live records, bump `startGen`, `queue.onDispose()`), deferred when called during a round.
- [ ] **8.5 Green** for `src/__tests__/auth/host/`; commit `TAW-57: host composition, disposal and isolation`.

## Task 9 — No app change, full suite and evidence (T14, T17)

**Files:** create `src/__tests__/auth/host/noAppChange.test.ts`.

- [ ] **9.1 Source scan test.** Walk `src/` with `fs` (excluding `src/__tests__/` and `src/features/auth/host/`) and assert no file imports from `features/auth/host` (any relative path or `@/features/auth/host` alias), and that `installGuard.ts` still exports `createInstallGuard` and `installGuard`. The allowed-path diff is checked by the operator in 9.3, not in the test.
- [ ] **9.2 Full checks.** `npx --no-install tsc --noEmit`, `npm test`, `npm run lint`. All pass; the pre-existing test count from 0.2 is unchanged plus the new tests; every pre-existing test passes without modification (H1-AC4).
- [ ] **9.3 Evidence.** Record base SHA, final SHA, the red and green command output of each task, the 9.2 results, the allowed-path diff (`git diff --name-only <base>..HEAD`), and the spec-test index below with each test name, in the implementation card's evidence folder.

## Spec test index

| Spec test | File | Task |
|---|---|---|
| T1 | `views.test.ts` | 4 |
| T2 | `views.test.ts` (view), `startup.test.ts` (pre-read) | 4, 6 |
| T3 | `cleanup.test.ts` | 5 |
| T4 | `isolation.test.ts` | 8 |
| T5 | `cleanup.test.ts`, `startup.test.ts` (snapshot/`canAdmit` cases) | 5, 6 |
| T6 | `isolation.test.ts`, `views.test.ts` (guard unit cases) | 4, 8 |
| T7 | `startup.test.ts` | 6 |
| T8 | `restart.test.ts` | 6 |
| T9 | `marker.test.ts`, `installGuard.test.ts` | 2 |
| T10 | `reentry.test.ts`, `startup.test.ts` (G87) | 6, 8 |
| T11 | `disposal.test.ts` | 8 |
| T12 | `signOut.test.ts` | 7 |
| T13 | `state.test.ts` | 3 |
| T14 | `noAppChange.test.ts` + 9.2 | 9 |
| T15 | `startup.test.ts` | 6 |
| T16 | `state.test.ts` | 3 |
| T17 | `installRejectionGuard()` in every host test file | 1 |
| T18 | `reentry.test.ts`, `disposal.test.ts`, `startup.test.ts` (G115), `state.test.ts` (Proxy input) | 3, 6, 8 |
| T19 | `reentry.test.ts`, `signOut.test.ts` (G117), `state.test.ts` (deferred dispose) | 3, 7, 8 |
| T20 | `startup.test.ts` | 6 |
| T21 | `startup.test.ts` | 6 |
| T22 | `startup.test.ts` (G120), `signOut.test.ts` (G121) | 6, 7 |

## Acceptance criteria

| Criterion | Evidence |
|---|---|
| H1-AC1 Isolation (storage) | Tasks 4, 5, 8: T1, T3, T4, T6 green |
| H1-AC2 Bounded and recoverable | Tasks 5, 6, 8: T5, T7, T8, T11, T15, T17, T20, T21 green |
| H1-AC3 Contract H1, H3–H6, H9, H10 (HOST-1 part) unit-tested | Tasks 2–8: T1–T22 green; spec §10 table |
| H1-AC4 No app behaviour change | Task 2 (existing `installGuard` cases), Task 9: T14, full suite unchanged, allowed-path diff |
