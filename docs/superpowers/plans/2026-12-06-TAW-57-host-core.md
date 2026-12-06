# TAW-57 (HOST-1) Auth Host Core Implementation Plan

> **For implementers:** Use superpowers:executing-plans and superpowers:test-driven-development. Follow the tasks in order. Each task first adds compiling stubs and its tests, records a **red** run that fails at the intended assertions, implements, records a **green** run of the full checks (Checks below), and commits. Claude authored this plan under TAW-61 (plan round 3); Codex gates it.

LANE: Critical — auth/session. TAW-61 is the Standard docs-only authoring card.

**Goal** — Build the HOST-1 auth host core as library code: host state and owner handles, the ownership-loss hook, per-client storage views, the verified cleanup queue, the outcome channel, the marker queue, start-up and restart, and the sign-out primitives TAW-9 uses. The running app does not change (H1-AC4).

**Architecture** — Six modules under `apps/mobile/src/features/auth/host/`, composed by `createAuthHost(deps)` in `index.ts`, plus an additive marker queue in `features/auth/installGuard.ts`. All shared types and the internal `HostCore` contract live in `state.ts` (created first). Every dependency is injected (auth-client factory, raw storage adapter, marker, clock, lifecycle hooks), so tests drive the real modules against the installed Supabase `AuthClient`, the real `createSecureStorage` adapter over an inspectable native map, a mocked `File`, and a controllable clock. No app module imports the host in this card.

**Tech stack** — TypeScript 6.0.3 (strict), Expo 58 / React Native, `@supabase/supabase-js` and `@supabase/auth-js` 2.118.0, `expo-secure-store` 58.0.2, `expo-file-system` 58.0.10, Jest 30.5.2 with the `jest-expo` preset (`npm test` = `jest --runInBand`).

- Spec: [2026-12-06-TAW-57-host-core-design.md](../specs/2026-12-06-TAW-57-host-core-design.md), blob `2e58db450d6c9c8aff97552144cad6a4b855e32c`, spec gate attempt 12 PASS (`docs/superpowers/gates/TAW-57-spec-gate.md`).
- Criteria: external `.clh/evidence/TAW-61/criteria-TAW-57-rev3.md`, SHA-256 `eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4` (H1-AC1–H1-AC4).
- Contract: external `.clh/evidence/TAW-51/split-drafts-TAW-9.md` §3 (H1–H10), A1–A7, Revision 19, Round 20; split record `.clh/evidence/TAW-58/split-drafts-TAW-57.md`. Consumer: TAW-9 spec `2026-12-03-TAW-9-design.md` §3.2–3.4 and plan `2026-12-05-TAW-9-logout.md`.
- "§n" refers to the spec; "Tn" to the spec's tests (§8). Commands run from `apps/mobile` unless stated.

## Global constraints

- Implement exactly the spec. Any behaviour, signature or assertion that has to differ from the spec stops the work and goes back to a spec revision.
- **No app behaviour change (H1-AC4).** Edit only the allowed paths. No app module imports the host. `installGuard.ts` keeps its first 19 lines (the base file) byte-for-byte; new code is appended after them. The two existing `installGuard.test.ts` cases stay byte-for-byte; new cases are appended.
- **Allowed paths** (spec §5): `src/features/auth/host/{state,views,cleanup,startup,signOut,index}.ts` (new); `src/features/auth/installGuard.ts` (append only); new files under `src/__tests__/auth/host/`; `src/__tests__/auth/installGuard.test.ts` (append only).
- Owner decisions O-1–O-12 (spec §1). O-12 applies only when `text()` fails **and** `exists === false`; residual R12 accepted.
- Constants: `D_start` 20 000 ms absolute; `D_marker` 5 000 ms from `classify` submission; `D_clean` 15 000 ms absolute per request (§3.7).
- The only injected calls that may throw are `clock.setTimeout`, the raw adapter, the marker's native calls and `getFile`, the auth-client factory, and the lifecycle hooks. Everything else the host builds is plain frozen data (G106) and must not throw.
- Not built (O-6): `settleSignOut`, a requester-owned `ResultTracker`. Not in this card: client lifecycle, events, session reads, persist-failure handling, data client (HOST-2); attempts, provider, call sites (HOST-3).

## Checks (run at every green step and before every commit)

```bash
npx --no-install tsc --noEmit
npm test -- --waitForUnhandledRejections
npm run lint
```

All three must exit 0. `--waitForUnhandledRejections` makes Jest Circus fail the run on any unhandled rejection or uncaught exception (T17; verified in Task 1). The full suite runs each time, so no task can be committed with a type error or a regression in an earlier suite. A red run uses `npm test -- --waitForUnhandledRejections <new test files>` and must fail **at the new assertions** (not at module resolution, compilation or a stub exception). Every task first adds its source files as compiling, **behaviour-neutral stubs**: functions return type-correct neutral values (`null`/`undefined`, an empty object of the declared shape, a promise resolving the first allowed literal, a no-op) and never throw, so each test reaches its assertion and fails there; a test that expects a throw fails because the stub does not throw. Record for each red run which assertions failed. **Control mutation (Task 8, and any test of a guard that the stubs cannot exercise):** after the module is implemented, temporarily disable the control under test in the working tree (the exact edit is listed in the step), run the test and record that its intended assertion fails, restore the line, rerun and record green, and verify `git diff` shows no leftover change.

## File and test ownership

| Task | Paths under `apps/mobile/src` | Responsibility |
|---|---|---|
| 0 | `__tests__/auth/host/sdkProbe.test.ts` | Installed-SDK probe (kept as a test) |
| 1 | `__tests__/auth/host/harness.ts`, `__tests__/auth/host/harness.test.ts` | Test doubles; T17 mechanism verified |
| 2 | `features/auth/installGuard.ts`, `__tests__/auth/installGuard.test.ts`, `__tests__/auth/host/marker.test.ts` | Marker queue (§3.10; T9 marker level) |
| 3 | `features/auth/host/state.ts`, `features/auth/host/index.ts`, `__tests__/auth/host/state.test.ts` | Shared types; `HostCore`: transitions, guard, handles, loss hook, delivery rounds, deferred calls, outcome channel, obligation, `canAdmit`, `dispose` (§3.2, §3.5, §3.9; T13, T16 unit, T19 deferred dispose) |
| 4 | `features/auth/host/views.ts`, `__tests__/auth/host/views.test.ts` | Records, views, Shape, read-suspect guard, drain, retirement (§3.3; T1, T2 view part, T6 unit) |
| 5 | `features/auth/host/cleanup.ts`, `__tests__/auth/host/cleanup.test.ts` | Queue, reservation, physical run, deadlines, ordering, fallback, disposal stop (§3.4, §3.9; T3 queue part, T5 queue part, G110 queue part) |
| 6 | `features/auth/host/startup.ts`, `__tests__/auth/host/startup.test.ts`, `__tests__/auth/host/restart.test.ts` | Start-up, classification, pinning, normalization, `mustClean`, restart (§3.6; T2 pre-read, T5 start-up cases, T7, T8, T9 host level, T10 G87, T15, T20, T21, T22 G120) |
| 7 | `features/auth/host/signOut.ts`, `__tests__/auth/host/signOut.test.ts` | `beginSignOut`, `failedSince`, `finishSignOut`, public `cleanup` (§3.8; T3 public refusals, T12, T19 G117, T22 G121) |
| 8 | `__tests__/auth/host/{isolation,disposal,reentry}.test.ts` | Installed-SDK isolation, composed-host disposal and re-entry (§3.9, §4; T4, T6, T10, T11, T16 real restart, T18, T19) |
| 9 | `__tests__/auth/host/noAppChange.test.ts`, `__tests__/auth/host/fixtures/badImport.fixture.ts` | Import-graph guard (T14) and final evidence |

## Review focus

- The §3.2 five-step transition order, ordered delivery rounds and the single delivery rule.
- No ownership, state or adapter effect after `dispose()`, after a stale generation, or past an absolute cutoff.
- Obligation, lineage and `mustClean` (§3.5, §3.6 step 5); `result` vs `obligation` (G107).
- Cleanup registration staged before the tail swap; finish reservation carrying one request through both paths.
- No app module imports the host; base `installGuard.ts` lines and existing tests unchanged.

## Task 0 — Admission, baseline and SDK probe

Operator-run checkpoints (same pattern as TAW-9 plan Task 0), repeated on every resume and before every repair dispatch:

- [ ] **0.1 B1, operator, before `prepareInvocation`** (CLH-Mobile `docs/process/authoring-workflow.md` Checklist B1, all four items, on initial dispatch, on every resume and before every repair): (1) TAW-61 is DONE: its integration passed independent exact-commit review and the regression gates, and `syncPending` is false; (2) the owner approved TAW-57 **after** TAW-61 was DONE, and TAW-57's current scope digest and criteria hash still equal the values recorded at that approval (re-fetch the Notion card; compare the criteria SHA-256 with `.clh/evidence/TAW-61/criteria-TAW-57-rev3.sha256` and the approval's recorded digest), and the latest `Approved:` line in `docs/superpowers/gates/TAW-57-plan-gate.md` on the integration branch still names spec blob `2e58db450d6c9c8aff97552144cad6a4b855e32c` and this plan's approved blob; (3) the invoking checkout is clean (`git status --porcelain` empty), on the integration target branch (`git branch --show-current`), and `git merge-base --is-ancestor "$TAW61_INTEGRATED_COMMIT" HEAD` succeeds; (4) TAW-57's `allowedPaths` equal the Global constraints list and do not overlap `docs/superpowers/**`. Any failure blocks `prepareInvocation`.
- [ ] **0.2 B2, operator, after preparation and before `dispatchInvocation`.** In the prepared worktree, under `set -o pipefail`: `git show "HEAD:docs/superpowers/specs/2026-12-06-TAW-57-host-core-design.md" | git hash-object --stdin` and the same for this plan; both must equal the approved blobs. Verify the TAW-61 integration commit is an ancestor of the prepared HEAD. On the **first** invocation only, record the prepared HEAD as `BASE` in `.clh/evidence/TAW-57/base.txt` (outside the worktree); every resume and repair reuses that recorded `BASE` and never replaces it. On any B2 failure: (1) persist which item failed and the observed vs approved blobs in `.clh/evidence/TAW-57/` outside the worktree; (2) transition the prepared checkpoint to `BLOCKED`; (3) call the prepared invocation's `release()` in a `finally`; (4) leave the worktree untouched; (5) require explicit owner reconciliation before any retry.
- [ ] **0.3 Baseline (first invocation only; recorded in `.clh/evidence/TAW-57/baseline.md` and reused on resume).** In the prepared worktree: run the three Checks; record exit codes, the Jest test count, the list of pre-existing test names (`npm test -- --listTests` and `--json` test names), and `npm ls @supabase/supabase-js @supabase/auth-js expo-secure-store expo-file-system typescript jest`. Versions must equal the Tech stack line; a difference stops the work.
- [ ] **0.4 SDK probe (red → green, committed).** Create `src/__tests__/auth/host/sdkProbe.test.ts`:

```ts
import { describe, expect, it } from '@jest/globals';
import { AuthClient, type SupportedStorage } from '@supabase/supabase-js';
describe('installed AuthClient under jest-expo', () => {
  it('constructs with skipAutoInitialize and makes no storage call (S0)', () => {
    const calls: string[] = [];
    const storage: SupportedStorage = {
      getItem: async k => { calls.push(`get ${k}`); return null; },
      setItem: async k => { calls.push(`set ${k}`); },
      removeItem: async k => { calls.push(`remove ${k}`); },
    };
    const fetchCalls: string[] = [];
    const client = new AuthClient({ url: 'http://127.0.0.1:1/auth/v1', headers: { apikey: 'k', Authorization: 'Bearer k' }, storageKey: 'sb-test-auth-token', storage, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, fetch: async (u: any) => { fetchCalls.push(String(u)); return new Response('{}'); } });
    expect(client).toBeDefined();
    expect(calls).toEqual([]);
    expect(fetchCalls).toEqual([]);
  });
});
```

Red: first commit nothing; run it once with `expect(calls).toEqual(['x'])` to see it fail at the assertion, then restore. Green: the Checks pass. If the import or construction fails under the preset, stop: the spec's test approach needs a revision. Commit: `TAW-57: installed-SDK probe`.

## Task 1 — Test harness and T17 mechanism

**Files:** create `src/__tests__/auth/host/harness.ts`, `src/__tests__/auth/host/harness.test.ts`.

```ts
import type { AuthClient, SupportedStorage } from '@supabase/supabase-js';
import type { StorageAdapter, Clock } from '../../../features/auth/host/state';
// Native secure-store double for createSecureStorage(store): an inspectable map.
export type NativeOp = { op: 'get' | 'set' | 'delete'; key: string; seq: number };
export function createNativeStore(): {
  store: { getItemAsync(k: string): Promise<string | null>; setItemAsync(k: string, v: string): Promise<void>; deleteItemAsync(k: string): Promise<void> };
  map: Map<string, string>; log: NativeOp[];
  hold(match: (o: NativeOp) => boolean): { release(): void; fail(e?: unknown): void; seen(): boolean };
  rejectNext(match: (o: NativeOp) => boolean, e?: unknown): void;
};
// Host-facing adapter probe (PG5): wraps the real createSecureStorage adapter at the StorageAdapter boundary.
// Ordinary calls delegate; throwSyncNext makes the next matching call throw before returning a promise.
export type AdapterOp = { op: 'getItem' | 'setItem' | 'removeItem'; key: string; seq: number };
export function createAdapterProbe(inner: StorageAdapter): {
  adapter: StorageAdapter; log: AdapterOp[];
  throwSyncNext(match: (o: AdapterOp) => boolean): void;
  hold(match: (o: AdapterOp) => boolean): { release(): void; fail(e?: unknown): void; seen(): boolean };
};
export function createClock(start?: number): {
  clock: Clock; advance(ms: number): void; delayTimers(on: boolean): void; throwOnNextSetTimeout(): void;
};
// Mocked expo-file-system File (PG4): distinct synchronous-throw and rejected-promise controls.
export function createFileDouble(initial: string | null): {
  getFile: () => Promise<{ text(): Promise<string>; write(v: string): Promise<void>; readonly exists: boolean }>;
  bytes(): string | null;
  holdNext(op: 'text' | 'write'): { release(): void; fail(e?: unknown, changeBytesTo?: string | null): void };
  throwSyncOnNextWrite(): void;                    // write() throws before returning a promise → submitted: false
  rejectNextWrite(changeBytesTo?: string | null): void;   // write() returns a rejected promise → submitted: true
  failText(times: number): void; existsReturns(v: boolean | 'throw'): void; failGetFile(times: number): void;
  calls: { getFile: number; text: number; write: number; exists: number };
};
// Installed AuthClient factory with intercepted fetch (PG6: typed against SupportedStorage).
export function createAuthClientFactory(): {
  newAuthClient: (storage: SupportedStorage, storageKey: string) => AuthClient;
  requests: { url: string; method: string; body: unknown }[];
  respond(match: (url: string, method: string) => boolean, reply: () => Promise<Response> | Response): void;
  hold(match: (url: string, method: string) => boolean): { release(reply: Response): void };
};
export function sessionJson(o?: Partial<{ access_token: string; refresh_token: string; expires_at: number; user: Record<string, unknown> }>): string;
export const STORAGE_KEY = 'sb-test-auth-token';
```

Task 1 creates `state.ts` as a type-only stub exporting `StorageAdapter` and `Clock` (the definitions shown in Task 3) so the harness compiles; Task 3 fills in the rest.

- [ ] **1.1 Red.** `harness.test.ts` asserts each control: native hold/release/fail and the native log; `throwSyncNext` throws synchronously (`expect(() => probe.adapter.removeItem(k)).toThrow()`) while other calls still delegate to the real adapter; clock timers fire in order, `delayTimers` suppresses firing, `throwOnNextSetTimeout` throws once; File double controls including `throwSyncOnNextWrite` vs `rejectNextWrite`; the factory records requests and serves held replies. Run with stub functions throwing; record failures at the assertions.
- [ ] **1.2 Implement** `harness.ts`.
- [ ] **1.3 T17 mechanism check (not committed).** Create a temporary `src/__tests__/auth/host/zzRejection.test.ts` containing `it('leaks', async () => { Promise.reject(new Error('leak')); await new Promise(r => setTimeout(r, 0)); expect(1).toBe(1); });` and run `npm test -- --waitForUnhandledRejections src/__tests__/auth/host/zzRejection.test.ts`: the Jest invocation must exit non-zero, reporting the rejection. Record the output, delete the file, and confirm `git status --porcelain` shows no trace of it.
- [ ] **1.4 Green.** Checks pass. Commit: `TAW-57: host test harness`.

## Task 2 — Marker queue (§3.10; T9 marker level)

**Files:** append to `src/features/auth/installGuard.ts`; append cases to `src/__tests__/auth/installGuard.test.ts`; create `src/__tests__/auth/host/marker.test.ts`.

```ts
export type MarkerFile = { text(): Promise<string>; write(v: string): Promise<void>; readonly exists: boolean };
export type Classification = { value: string } | { absent: true } | { unreadable: true };
export type MarkerWriteError = Error & { submitted: boolean };
export type Marker = {
  write(value: string): Promise<void>;           // rejects with MarkerWriteError
  queueWrite(value: string): void;               // rejection observed internally
  readAfterWrites(): Promise<string>;            // rejects { code: 'absent-or-unreadable' }
  classify(): Promise<Classification>;           // never rejects
  idle(): Promise<void>;
  known(): 'verified' | 'notVerified' | 'unknown';
};
export function createMarker(getFile: () => Promise<MarkerFile>): Marker;
export const marker: Marker;   // createMarker(async () => { const { File, Paths } = await import('expo-file-system'); return new File(Paths.document, 'install-session-guard'); })
```

- [ ] **2.1 Red.** In `marker.test.ts` (import path `../../../features/auth/installGuard`): FIFO writes, each awaited; a held write delays `readAfterWrites` and `classify`; `rejectNextWrite('x')` → `write` rejects with `submitted: true`, the queue continues and `readAfterWrites` returns `'x'`; `throwSyncOnNextWrite()` → `write` rejects with `submitted: false` and the bytes are unchanged; a rejected `queueWrite` produces no unhandled rejection and the next operation runs; `readAfterWrites` rejects `{ code: 'absent-or-unreadable' }` when `text()` throws and never resolves `null`; `classify` → `{ absent: true }` (text fails, `exists` false), `{ unreadable: true }` (exists true, exists throws, `getFile` fails); a caller timeout (racing a clock timer) does not release the held write; `known()` transitions per §3.10; `idle()` waits for every submitted operation. **G93:** inside `await jest.isolateModulesAsync(async () => { … })` with `jest.doMock('expo-file-system', factory)` where the factory counts its own evaluation and `File` construction: `require('../../../features/auth/installGuard')` → both counts 0; then `await marker.classify()` inside the same isolate → module evaluated once, one `File`; after the isolate, `jest.dontMock('expo-file-system')` restores the module registry; a `getFile` failure fails only that operation and the next operation calls `getFile` again. In `installGuard.test.ts` append one case asserting the same zero counts on import. Run the red command with stub functions; record failures at the assertions.
- [ ] **2.2 Implement** by appending to `installGuard.ts` (lines 1–19 unchanged). One promise-chain FIFO; each operation awaits `getFile()` inside its own queued step; `write` calls `file.write(value)` in a `try` (synchronous throw → reject `submitted: false`), then awaits it (rejection → reject `submitted: true`); `classify` wraps its whole step so it always fulfils; no timers inside the queue.
- [ ] **2.3 Green.** Checks pass (the two existing `installGuard.test.ts` cases unchanged). Commit: `TAW-57: additive marker queue`.

## Task 3 — Shared types and `HostCore` (§3.2, §3.5, §3.9)

**Files:** complete `src/features/auth/host/state.ts`; create `src/features/auth/host/index.ts` (composition skeleton, grown by later tasks); create `src/__tests__/auth/host/state.test.ts`.

All shared contracts are exported from `state.ts` (PG6), so every later module imports them from one already-existing file:

```ts
import type { AuthClient, SupportedStorage } from '@supabase/supabase-js';
import type { Notice } from '../AuthProvider';      // type-only; no runtime import
export type StorageAdapter = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void> };
export type StorageView = SupportedStorage;
export type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
export type HostState = 'starting' | 'startFailed' | 'cleaning' | 'signedOut' | 'signingOut' | 'attempt' | 'signedIn';
export type CleanupTag = Readonly<{ kind: 'startup' | 'signout' | 'preclear' | 'abandon' | 'ended' | 'retry'; run?: string; attempt?: string }>;
export type OutcomeInput = { id: string; kind: 'signout'; phase: string; [extra: string]: unknown };
export type Outcome = Readonly<{ id: string; kind: 'startup' | 'signout' | 'abandon' | 'ended'; seq: number; notice: Notice; canRetry: boolean; phase?: string;
  request?: Readonly<{ seq: number; tag: CleanupTag }>; result?: 'pending' | 'clean' | 'incomplete'; obligation?: 'incomplete'; superseded?: true; data?: Readonly<Record<string, unknown>> }>;
export type Snapshot = Readonly<{ state: HostState; outcome: Outcome | null; startupMarker: string | null }>;
export type Handle = Readonly<Record<string, never>>;
export type Failures = Readonly<{ read: number; shape: number; write: number; remove: number; suppressedRemove: number }>;
export type ClientRecord = { readonly id: number; client: AuthClient; readonly view: StorageView; retired: boolean; readSuspect: boolean; persistFailed: boolean;
  lastMain: 'none' | 'valid' | 'null' | 'failed' | 'shape'; failures: { read: number; shape: number; write: number; remove: number; suppressedRemove: number };
  inflight: Set<Promise<unknown>>; drain: Promise<void> | null; chain: Promise<void> };
export type Lifecycle = { adopted(r: ClientRecord): void; signOutAccepted(r: ClientRecord): void; retired(r: ClientRecord): void; persistFailed(r: ClientRecord): void };
export type CleanupRequest = Readonly<{ seq: number; tag: CleanupTag; result: Promise<'clean' | 'incomplete'> }>;
export type Reservation = Readonly<{ seq: number; outcomeId: string; createdAt: number; deadlineAt: number;   // deadlineAt = createdAt + 15_000, fixed at reservation (PG13)
  prev: Promise<void>; request: CleanupRequest; resolve(r: 'clean' | 'incomplete'): void; releaseBarrier(): void }>;
export interface CleanupQueueApi {                 // implemented in cleanup.ts (Task 5)
  enqueue(tag: CleanupTag, outcomeId: string): CleanupRequest;             // throws = definite refusal
  reserve(tag: CleanupTag, outcomeId: string): Reservation;                // never throws; installs the barrier as tail
  runReserved(res: Reservation, drain: Promise<void> | null, onRegistered: () => void): void;   // throws before submission on registration failure; calls onRegistered after registration state is installed and before delivery
  fallback(res: Reservation, drain: Promise<void> | null, onRegistered: () => void): void;      // never throws; same onRegistered contract
  tail(): Promise<void>; onDispose(): void;
}
export interface HostCore {                        // implemented in state.ts (this task)
  readonly deps: { clock: Clock; lifecycle: Lifecycle; storageKey: string };
  state: HostState; current: ClientRecord | null; leaving: ClientRecord | null;
  inTransition: boolean; disposed: boolean; startGen: number;
  mustNormalize: boolean; mustClean: { since: number } | null; signOutRunId: string | null; finishRegistering: boolean;
  nextSeq: number; lifecycleErrors: number;
  commit(mutate: () => void): void;                // apply synchronously, freeze snapshot, deliver in rounds
  endOwner(mutate: () => void): void;              // §3.2 five-step order around commit
  callHook<K extends keyof Lifecycle>(k: K, r: ClientRecord): void;   // try/catch, counts lifecycleErrors
  makeOwner(r: ClientRecord): Handle;              // fresh frozen handle
  dropOwner(r: ClientRecord): Handle | null;       // invalidates and returns the old handle
  isTokenOwner(r: ClientRecord): boolean;
  inRound(): boolean; defer(call: () => void): void;
  post(o: Outcome): void;                          // internal _post (bypasses guard)
  validateOutcomeInput(o: unknown): OutcomeInput & { data: Readonly<Record<string, unknown>> };   // throws TypeError; runs with inTransition = true
  stageAttach(req: { seq: number; tag: CleanupTag; outcomeId: string }): () => void;   // returns undo; does NOT notify
  commitAttach(seq: number, beforeDelivery?: () => void): void;   // installs the staged attachment, runs beforeDelivery, then delivers
  commitFallback(req: { seq: number; tag: CleanupTag; outcomeId: string }, beforeDelivery?: () => void): void;   // infallible: installs attachment + immediate 'incomplete' deadline publication in one commit (PG14)
  provisional: ClientRecord | null;               // start-up client between construction and hand-off; dispose retires it synchronously (PG15)
  publish(seq: number, kind: 'deadline' | 'completion', result: 'clean' | 'incomplete'): void;   // §3.4 ordering, §3.5 obligation, G107, lineage, mustClean
  head(id: string): string; hasObligation(): boolean;
  pinned: 'unknown' | 'absent' | { value: string }; publishPinned(outcomeId: string): void;
  onDispose(fn: () => void): void;
}
export function createHostCore(deps: { clock: Clock; lifecycle?: Partial<Lifecycle>; storageKey: string }): HostCore;
export function canAdmit(core: HostCore): boolean;
```

Use the exact `Notice` type exported by `src/features/auth/AuthProvider.tsx` (`'cancelled' | 'offline' | 'failed' | 'provider_failed' | 'unavailable' | null`) through a type-only import.

`index.ts` in this task exports `createAuthHost(deps)` returning `{ snapshot, subscribe, ownerHandle, isOwner, onOwnershipLost, canAdmit, postOutcome, dispose, lifecycleErrors }`; Tasks 5–7 add `cleanup`, `start`, `restart`, `beginSignOut`, `failedSince`, `finishSignOut`. `subscribe(fn)` calls `fn()` with no arguments (TAW-9 listeners read `snapshot()`).

- [ ] **3.1 Red.** `state.test.ts` (stub records; no SDK):
  - §3.2 order: a test `endOwner` runs guard → ownership change → listeners → guard clear → one notification; inside a listener `isOwner(old)` is false and `postOutcome` is refused; a throwing listener is caught and later listeners run; a throwing lifecycle hook increments `lifecycleErrors` and skips nothing (G103).
  - Snapshots: identical calls between transitions return the same object; deep `Object.isFrozen` on outcome, `request`, `data` (G106); a retained snapshot is unchanged after a re-post and after a `publish`.
  - Delivery (T16 unit, G113, G114, G97): two subscribers; the first throws → the second still gets the round; during a round `snapshot()` returns the round snapshot; a deferred call made in a round commits only after every subscriber got the round, with its own round; `dispose()` requested in a round is deferred and the remaining subscribers see the round first (T19 part).
  - Outcome channel: `postOutcome` validation (§3.5) — accepts plain JSON; rejects a getter (never invoked), `Map`, `Date`, class instance, function, symbol, depth 9, size > 16 KB, and a Proxy whose traps call `postOutcome` (nested call refused, outer throws `TypeError`, nothing changed) (G106, T18 part); re-post keeps `seq` and every host-owned field (G109); lineage `head()`; obligation set/clear incl. own-deadline replacement, older clean ignored (G77); selection overlay `obligation` vs own `result` in both publication orders (G107); `stageAttach` undo leaves the previous outcome and delivers nothing (PG8).
  - `canAdmit` (T13): false in every state except `signedOut`, with an obligation, with `mustNormalize`, with `mustClean`; true after a later clean.
  - `dispose()`: sets `disposed`, removes subscribers and listeners, runs registered `onDispose` hooks, bumps `startGen`; every public method afterwards returns null or refuses.
  Red command: `npm test -- --waitForUnhandledRejections src/__tests__/auth/host/state.test.ts`, with stubs; failures at the assertions.
- [ ] **3.2 Implement** `state.ts` and the `index.ts` skeleton. `validateOutcomeInput` sets `inTransition = true` in a `try/finally` restoring the previous value, recurses with `Object.getOwnPropertyDescriptors` accepting only data descriptors whose prototype chain is `Object.prototype`/`null` (objects) or `Array.prototype` (arrays), and builds a deep-frozen copy. `commit` appends the frozen snapshot to a queue; if no round is active it delivers rounds in order, then runs deferred calls in order.
- [ ] **3.3 Green.** Checks pass. Commit: `TAW-57: host state core and outcome channel`.

## Task 4 — Records, views and retirement (§3.3)

**Files:** create `src/features/auth/host/views.ts`, `src/__tests__/auth/host/views.test.ts`.

```ts
export function isValidSession(raw: string): boolean;                       // Shape incl. G120
export function newRecord(core: HostCore, raw: StorageAdapter, newAuthClient: (s: StorageView, k: string) => AuthClient): ClientRecord;
export function newDeadClient(newAuthClient: (s: StorageView, k: string) => AuthClient, storageKey: string): AuthClient;   // view dead from construction (§3.6 revocation)
export function retire(core: HostCore, r: ClientRecord): void;             // never throws
export function failuresOf(r: ClientRecord): Failures;                      // frozen copy
export function changed(r: ClientRecord, snap: Failures, op: keyof Failures): boolean;
```

`newRecord` builds the view (closing over `r` and `core`) and then the client with `newAuthClient(view, core.deps.storageKey)` (options of §3.3 are applied inside the factory used by tests; the factory's options are asserted in 4.1). `retire(core, r)` (idempotent): `r.retired = true` (view dead); if `core.current === r` → `core.current = null`; if `core.leaving === r` → `core.leaving = null`; `core.dropOwner(r)`; `r.drain = Promise.allSettled([...r.inflight]).then(() => undefined)` (frozen copy at this moment); `core.callHook('retired', r)` whose default appends `r.client.dispose()` to `r.chain` (caught). It does not commit or notify; callers do that inside their transition.

- [ ] **4.1 Red.** T1, T2 view part, T6 unit cases with the real `createSecureStorage(createNativeStore().store)`: live forward; dead view never touches the adapter; per-record counters; retired counters readable; G84 (adapter `null` → no counter; JSON `null`, malformed, wrong types → `shape++`; rejection → `read++`, `readSuspect`); G88 (held main-key read across `retire` → resolves `null`, still counted; with a rejection → `read++`); G101 (main-key `setItem` rejection on the token owner → `persistFailed`, then the `persistFailed` hook, then the write resolves — order recorded; a throwing hook is counted); read-suspect (every later removal of the four keys suppressed for the record's life, `suppressedRemove++`); T2 Shape table plus G120 (`user.__isUserNotAvailableProxy` → rejected) and `expires_at` 0, negative, `NaN`, `Infinity`; drain resolves exactly when held forwarded calls settle; `retire` clears `current`/`leaving` and invalidates the handle; the factory receives `persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true`. Installed SDK: `signOut` on a record with empty storage leaves `shape` and `read` unchanged. Red command with stubs; failures at the assertions.
- [ ] **4.2 Implement** `views.ts`. **4.3 Green.** Checks pass. Commit: `TAW-57: storage views and retirement`.

## Task 5 — Cleanup queue (§3.4, §3.9 queue part)

**Files:** create `src/features/auth/host/cleanup.ts`, `src/__tests__/auth/host/cleanup.test.ts`; extend `index.ts` with internal wiring (no public `cleanup` yet; Task 7 adds it).

```ts
export function createCleanupQueue(deps: { core: HostCore; raw: StorageAdapter; storageKey: string; clock: Clock }): CleanupQueueApi;
```

Rules (literal from §3.4):
- `enqueue(tag, outcomeId)`: `seq = ++core.nextSeq`; build the frozen request (`result` from a deferred); **stage** attachment with `core.stageAttach` (no notification) and arm `clock.setTimeout(deadline, D_clean)`; on any throw run the undo, clear the timer, and rethrow (definite refusal: no native call, no registered request, no delivery); then swap the tail (`run = tail.then(physicalRun)`, `tail = run.then(noop, noop)`); then `core.commitAttach(seq)` delivers the attachment (PG8).
- `reserve(tag, outcomeId)`: `seq = ++core.nextSeq`; `createdAt = clock.now()`, `deadlineAt = createdAt + 15_000`; create one deferred `result`, one barrier `B`; `prev = tail; tail = B.promise`; return the frozen `Reservation` carrying the single frozen `request`, the binding and the absolute deadline (PG7, PG13). Never throws.
- `runReserved(res, drain, onRegistered)`: stage attachment and arm the timer for the **remaining** time `max(0, res.deadlineAt - clock.now())` (throw = refusal; undo staged attach; the reservation stays valid for `fallback`); then `core.commitAttach(seq, onRegistered)` (registration state installed → `onRegistered()` → delivery); then `prev.then(physicalRun)`, await `drain` (if any), then `res.resolve(r)`, `res.releaseBarrier()` and publish the completion (late-completion rule against `res.deadlineAt`).
- `fallback(res, drain, onRegistered)`: `core.commitFallback({ seq, tag, outcomeId }, onRegistered)` (one infallible commit: attachment + immediate `incomplete`; PG14); then `prev` and `drain` → `directRun` → `res.resolve('incomplete')`, `res.releaseBarrier()`, publish the completion. **`directRun` (PG18):** submits the four `removeItem` then four `getItem` calls to the raw adapter **synchronously one after another without awaiting between them** (the adapter's own FIFO executes them one at a time), attaching a rejection observer to each returned promise and collecting it; a synchronous throw stops further submission; it then awaits `Promise.allSettled` of every collected promise before resolving. If `drain` never settles, nothing resolves (R9).
- **Disposal between notifications (PG15):** every publication path rechecks `core.disposed` before each commit; after disposal no further publication is made (the late-completion rule publishes the deadline, and if a subscriber disposed the host during that delivery, the completion is not published), while the physical `result` and the barrier still settle as §3.9 requires.
- Deadline handler and the late-completion rule (two separate notifications, deadline first) call `core.publish`.
- `onDispose()`: a run in progress stops submitting further calls, waits for those already forwarded (and `drain` for a reserved finish run), resolves `incomplete`, releases its place; a request whose turn comes after disposal resolves `incomplete` with zero native calls (still awaiting `drain` first for a finish run).

- [ ] **5.1 Red.** `cleanup.test.ts` with `createAdapterProbe(createSecureStorage(native.store))` and a test `HostCore`: four-key run with orphan chunks in both banks → `clean`; delete rejection then `null` read → `incomplete`; a write forwarded before retirement settles before the deletes; G91/PG8 — `throwOnNextSetTimeout()` and, separately, `jest.spyOn(core, 'stageAttach')` throwing → synchronous refusal, zero adapter calls, no request registered, previous outcome and tail unchanged, no notification; a held run publishes `incomplete` exactly at `D_clean`; a completion processed after `D_clean` with timers delayed → two notifications, deadline first; T5 queue cases (both timeouts, older clean ignored, own-deadline replacement, strict creation order); reservation identity (PG7: `runReserved` and `fallback` never create a second request or promise — `res.request` is the object later published); fallback: barrier installed synchronously, starts after `prev` and `drain`, `incomplete` published at once, `result` and barrier pending until every submitted call settled; `probe.throwSyncNext` on the first fallback call after drain → `incomplete`, barrier released, a following `enqueue` runs and verifies clean (G100, G108 ii); `throwSyncNext` after one held call was forwarded with a later request queued → the later request starts only after the held call settles (G108); `onDispose` cases (G110 queue part); **PG10/T5 overlap with the real queue and a real `HostCore` in `signedOut` with `mustClean` clear:** request 1 created, request 2 created; 2's deadline publishes `incomplete`; then 1 completes clean → obligation kept, `canAdmit()` false; then 2 completes clean → cleared, `canAdmit()` true; separately, 2 completes clean first and **then** 1's deadline fires → ignored (obsolete deadline after a newer completion); **PG13:** a reserved request whose `retired`-hook stand-in advances the clock by 10 s before `runReserved` → `incomplete` published 5 s later (at `deadlineAt`), and a completion processed after `deadlineAt` publishes the deadline first; **PG18:** with the first fallback `removeItem` held and the second throwing synchronously → the throw is observed while the first is still held, zero further submissions, a public Retry request created meanwhile has made zero adapter calls; after release the fallback resolves `incomplete` and the Retry runs; **PG15:** a subscriber that disposes the host during the late-deadline notification → no completion publication, `result` and barrier still settle. Red command with stubs.
- [ ] **5.2 Implement** `cleanup.ts`. **5.3 Green.** Checks pass. Commit: `TAW-57: cleanup queue`.

## Task 6 — Start-up and restart (§3.6, §3.7)

**Files:** create `src/features/auth/host/startup.ts`, `src/__tests__/auth/host/startup.test.ts`, `src/__tests__/auth/host/restart.test.ts`; extend `index.ts` with `start` and `restart`.

```ts
export function createStartup(deps: { core: HostCore; queue: CleanupQueueApi; marker: Marker; raw: StorageAdapter; storageKey: string; clock: Clock;
  newRecord: () => ClientRecord; newDeadClient: () => AuthClient }): { start(): null | undefined; restart(): undefined | Promise<void> };
```

`start()` returns `undefined` when accepted and `null` when refused (second call, disposed). `restart()` (G116, PG16), checked in this order: called during a delivery round → deferred, returns a `Promise<void>`; a live restart flight exists (its generation in `starting`/`cleaning`) → joins it, returns that flight's `Promise<void>`; `state !== 'startFailed'` → returns `undefined`, nothing changes; otherwise starts a new flight and returns its `Promise<void>`. Every returned promise resolves when its generation reaches a decision and never rejects.

Implementation notes (literal from §3.6): one async continuation per generation; `check()` = `!disposed && gen === startGen && state ∈ {starting, cleaning} && clock.now() < D_start`, called **before every native submission and after every await and every commit that notifies** (G115); arm the `D_start` timer inside the start transition and the `D_marker` timer immediately before `classify` (arming failure → `startFailed` + Retry, nothing submitted; G111); **private recording first (PG17):** the `classify()` promise gets a recording handler attached at submission, before the continuation awaits it; that handler updates `core.pinned` and `core.mustNormalize` for every settled result, whatever the generation or cutoff, and runs before the continuation's authority `check()`; a successor's pre-wait (`marker.idle()`) therefore completes only after every earlier classification has been recorded; the classification result **authorizes** work only if `clock.now() < D_marker` and `check()` passes; `pinned` moves only up and is published only by the current generation after its pre-wait and before cleanup/normalization/adoption (G94, G99, G112: published as text or `null`); step 3 decision table; step 4 ordered conditions incl. `lastMain`, `mustClean` and obligation (G89, G118), with the start-up record registered as `core.provisional` from construction until hand-off or retirement, so `dispose()` retires it synchronously (PG15); step 5 sets `core.mustClean` synchronously before any await (G119); revocation through `newDeadClient()`, not awaited, rejection caught; step 6 deadline; step 7 single-flight rule with successor outcome and `superseded` predecessor; `restart` called during a round is deferred via `core.defer`.

- [ ] **6.1 Red — `startup.test.ts`** (composed host from `createAuthHost`, installed SDK factory, probe adapter, File double, clock): every T7 case (adoption with `adopted` hook once; rejected pre-read; `initialize` read failure; bytes malformed between pre-read and `initialize`; G89; G90 with delayed timer; residue verified; residue removal failure → `incomplete`; non-verified leftover → one `POST /logout` request via the dead client, no refresh; pending classification → intact, then `verified-v1` Retry adopts, then run value Retry normalizes; G83 unreadable with run value; O-12 absent → no write, `startupMarker === null`, `canAdmit()` true; each run value normalizes; G99; G94; rewrite rejected after changing bytes / timing out / mismatch; `mustNormalize` blocks the verified path; `initialize` stalling; result after `D_start` with delayed timer; `enqueue` synchronous refusal → `startFailed` at once; no storage call between construction and `initialize`; pinning visible in a subscriber before the cleanup request is created); **T5 start-up case** (start-up cleanup deadline `incomplete` then clean before `D_start` → `signedOut`, `canAdmit()` true; the overlapping older-clean case is in Task 5, PG10); T2 pre-read Shape cases → cleaning path; **T9 host level (G96):** `failGetFile(1)` on the first `classify` → `startFailed`, zero native secure-store calls, marker bytes unchanged, then `restart()` with the factory working classifies normally; T15; T20; T21; T22 G120 (proxy-user bytes → zero `GET /user`, no handle); T10 G87 (pre-hand-off retirement by deadline, generation change, `initialize` read failure → `ownerHandle()` null throughout, no listener call).
- [ ] **6.2 Red — `restart.test.ts`:** T8 (a)–(d) and G104 through a subscriber; return shapes (PG16: `undefined` in `signedOut`, `signedIn`, `signingOut` and in `starting` when no restart flight is live (initial `start()` generation); a `Promise<void>` that resolves when a live restart flight is joined; deferred during a round; accepted from `startFailed`); **PG17:** generation A's classification held past `D_marker`; Retry starts B; A's read then returns `signed-out-unconfirmed-v1` (recorded privately, nothing published by A); B's own read returns `signed-out-v1` (different bytes) → B still publishes `signed-out-unconfirmed-v1` as `startupMarker` before enqueueing, takes the cleaning path and normalizes (`mustNormalize` was set by A's recording).
  Red command: `npm test -- --waitForUnhandledRejections src/__tests__/auth/host/startup.test.ts src/__tests__/auth/host/restart.test.ts` with stubs.
- [ ] **6.3 Implement** `startup.ts`. **6.4 Green.** Checks pass. Commit: `TAW-57: start-up and restart`.

## Task 7 — Sign-out primitives and public cleanup (§3.8)

**Files:** create `src/features/auth/host/signOut.ts`, `src/__tests__/auth/host/signOut.test.ts`; extend `index.ts` with `beginSignOut`, `failedSince`, `finishSignOut`, `cleanup`.

```ts
export type Ticket = Readonly<{ client: AuthClient; snapshot: Failures }>;
export function createSignOut(deps: { core: HostCore; queue: CleanupQueueApi }): {
  beginSignOut(initial: unknown): Ticket | null;
  failedSince(ticket: Ticket, op: 'read' | 'shape' | 'write' | 'remove'): boolean;   // unknown ticket → TypeError
  finishSignOut(ticket: Ticket, tag?: unknown): CleanupRequest;                      // never throws; tag never inspected
  cleanup(tag: unknown): CleanupRequest;                                             // throws = refusal before submission
};
```

Rules (PG9):
- `beginSignOut`: refuse (null) if disposed, `inTransition`, in a delivery round, or preconditions fail; validate input with `core.validateOutcomeInput` (guard set inside); then one `core.endOwner` transition in which, **before listeners run and before notification**, the ticket is created (`Object.freeze({ client, snapshot: failuresOf(leaving) })`) and registered in a `WeakMap<Ticket, { record, baseline }>`; `signOutRunId = input.id`; `leaving = current`; `current = null`; `state = signingOut`; handle dropped; `signOutAccepted` hook; `post`. Return the ticket.
- `finishSignOut(ticket)`: unknown ticket → a frozen request whose `result` resolves `incomplete`, nothing submitted; cached → the cached request (also from inside the `retired` hook); otherwise, if disposed or `inTransition` → the same refusal request (nothing submitted, no reservation); else `res = queue.reserve({ kind: 'signout', run: signOutRunId }, signOutRunId)`; cache `res.request`; `finishRegistering = true`; `retire(core, leaving)` (hooks may re-enter and receive the cached request); `const done = () => { core.finishRegistering = false; }`; `try { queue.runReserved(res, record.drain, done) } catch { queue.fallback(res, record.drain, done) }`; return `res.request`. `finishRegistering` is therefore cleared after the registration state is installed and **before** the committed snapshot is delivered, so a subscriber's Retry from that delivery is accepted and queues behind the reserved barrier (PG14).
- `cleanup(tag)`, in this order (PG9, PG12): (1) **before reading anything from `tag`**, refuse (throw `TypeError`) if disposed, if `inTransition` (nested), if `state !== 'signingOut'`, if no finish request is cached, or if `finishRegistering`; (2) set `inTransition = true` (restoring the previous value in `finally`) and read `tag.kind`/`tag.run` only via `Object.getOwnPropertyDescriptor`, requiring own data descriptors; refuse if inspection throws, if `kind`'s value is not exactly `'signout'`, or if `run`'s value is not a string equal to `signOutRunId`; (3) `queue.enqueue({ kind: 'signout', run: signOutRunId }, signOutRunId)`.

- [ ] **7.1 Red.** Every T12 case; T3 public refusals (outside `signingOut`; before `finishSignOut`; mismatched run; accessor `run` returning the right value → refused, getter not invoked; Proxy tag whose traps call `cleanup`/`beginSignOut` → nested calls refused, outer refused); T19 G117 (re-entrant `finishSignOut` from the `retired` hook returns `===` the request later returned by the outer call; exactly four deletes and four reads); T22 G121 (`cleanup` from the `retired` hook refused while `finishRegistering`; accepted after return; with normal registration and with the fallback path); public-entry boundaries (PG9: `finishSignOut` on a disposed host → refusal request, zero native calls; an issued, **uncached** ticket passed to `finishSignOut` from inside a `postOutcome` descriptor trap (guard set) → refusal request, no reservation, zero native calls, and a later normal `finishSignOut` with the same ticket proceeds; a Proxy tag whose trap re-enters `cleanup` with the same Proxy → the nested call is refused at step (1) without reading descriptors; G97 through the public API: with two subscribers where the first throws, the second receives the `signingOut` snapshot, the returned ticket's `failedSince` works and `finishSignOut` completes clean); **PG12:** `cleanup({ kind: 'startup', run: <correct run> })` → refused synchronously, zero submissions; **PG14:** a subscriber that calls `cleanup({ kind: 'signout', run })` from the delivery of the finish registration (normal and fallback) → accepted, and its adapter calls start only after the finish request's barrier releases; the same call from the `retired` hook → refused; G106 `beginSignOut` input validation; G103 throwing `signOutAccepted`/`retired` hooks. Red command with stubs.
- [ ] **7.2 Implement** `signOut.ts`. **7.3 Green.** Checks pass. Commit: `TAW-57: sign-out primitives`.

## Task 8 — Installed-SDK isolation, disposal and re-entry (§3.9, §4)

**Files:** create `src/__tests__/auth/host/isolation.test.ts`, `src/__tests__/auth/host/disposal.test.ts`, `src/__tests__/auth/host/reentry.test.ts`. No new source module; fixes found here go into the module that owns them, and the Checks rerun.

- [ ] **8.1 Red/green — `isolation.test.ts` (installed SDK, composed host):** T4 (a) refresh with `refresh_token` from an empty store reaching `setItem` on the dead view, adapter untouched; (b) permanent refresh failure; (c) late `signOut` `_removeSession`; each with the later stored session byte-identical and no adapter call from c1 after retirement; (d) on its separate schedule: held forwarded read, cleanup waiting, release → no session, then clean. T6 with the fault on the post-refresh re-read (refresh request sent, removal attempted and suppressed, session unchanged), reads interleaved between the main and auxiliary deletes, and the expired-session control (removal forwarded, keys removed).
- [ ] **8.2 Red/green — `disposal.test.ts`:** **PG15:** `dispose()` while the start-up client's `initialize()` is held → the provisional record is retired synchronously (dead view; when `initialize` is released its storage calls reach no adapter), no hand-off, no handle; T11 (G110 multi-call run and queued request; listeners removed; continuations silent; held write still settles `marker.idle()` and `result`); T18 G110 (dispose before the finish request's first delete with a leaving write held → no adapter call after disposal; `incomplete` only after the held write settles); T18 G115 (a subscriber disposing the host from the pinned-marker notification → zero further native calls: no pre-read, no snapshot read, no cleanup).
- [ ] **8.3 Red/green — `reentry.test.ts`:** T10 on sign-out acceptance (hook order, `isOwner(old)` false inside, re-entrant `beginSignOut`/`postOutcome`/`cleanup` refused, throwing listener, single notification shows the outcome; G97); T16 with the real `restart()` (two subscribers, the first calls `restart()` on `startFailed`, the second reads `startFailed`, the next round delivers `starting` to both); T18 (nested `beginSignOut` refused during a `signedIn` round; Proxy input; accessor tags; `finishSignOut` with an accessor tag completes with the host-built tag); T19 (restart return shapes; the line `const typed: { restart(): void | Promise<void> } = host;` in the test file so `tsc --noEmit` checks the TAW-9 delegate shape; deferred dispose).
  **Control mutation (PG2)** for each isolation guard, recorded red then restored: T4 — make the dead view forward calls (`views.ts`: skip the `retired` check in `setItem`/`removeItem`/`getItem`); T4(d) — skip the liveness recheck on read settlement; T6 — skip the `readSuspect` suppression; T11/G110 — skip `queue.onDispose`; T18 G115 — skip the post-notification `check()` in start-up. Each mutation must make its named test fail at its intended assertion; restore, rerun green, and confirm `git diff` is empty before committing.
- [ ] **8.4 Green.** Checks pass. Commit: `TAW-57: isolation, disposal and re-entry tests`.

## Task 9 — No app change and final evidence (T14, T17)

**Files:** create `src/__tests__/auth/host/noAppChange.test.ts` and fixtures under `src/__tests__/auth/host/fixtures/`, one per supported import form, each targeting `src/features/auth/host/index.ts` through a relative path or the `@/` alias: `sideEffect.fixture.ts` (`import '…'`), `named.fixture.ts` (`import { createAuthHost } from '…'`), `typeOnly.fixture.ts` (`import type { AuthHost } from '…'`), `reexport.fixture.ts` (`export { createAuthHost } from '…'`), `reexportAll.fixture.ts` (`export * from '…'`), `nsReexport.fixture.ts` (`export * as host from '…'`), `dynamic.fixture.ts` (`void import('…')`), `require.fixture.ts` (`require('…')`), `alias.fixture.ts` (`import { createAuthHost } from '@/features/auth/host'`), and `clean.fixture.ts` (imports only `react`).

- [ ] **9.1 Red.** `noAppChange.test.ts` defines `findHostImports(files)`: parse each file with `ts.createSourceFile` and walk the whole AST, collecting module specifiers from `ImportDeclaration`, `ExportDeclaration` (including `export *` and `export * as ns`), `ImportEqualsDeclaration` with an external module reference, `CallExpression` whose callee is the `import` keyword, and `CallExpression` whose callee is the identifier `require` with a string-literal argument; resolve each with `ts.resolveModuleName` using the `tsconfig.json` parsed by `ts.parseJsonConfigFileContent` (including the `@/*` alias); report targets under `src/features/auth/host/`. Assert: each bad fixture is reported exactly once; `clean.fixture.ts` is not; and the real tree — every `.ts`/`.tsx` under `src/` except `src/__tests__/` and `src/features/auth/host/` — has zero reports. Red: with `findHostImports` stubbed to return `[]`, the fixture assertions fail.
- [ ] **9.2 Implement** the checker inside the test file. **9.3 Green.** Checks pass. Commit: `TAW-57: no-app-change import guard`.
- [ ] **9.4 Operator evidence (after the last commit).** From the repository root, with `BASE` from 0.2:
  - `git status --porcelain` is empty (no untracked or modified files, including no leftover from 1.3);
  - `git diff --name-only "$BASE"..HEAD` lists only allowed paths;
  - `git show "$BASE:apps/mobile/src/features/auth/installGuard.ts"` equals the first 19 lines of the current file byte-for-byte (`head -n 19`), and the current file only adds lines after them;
  - `git diff "$BASE"..HEAD -- apps/mobile/src/__tests__/auth/installGuard.test.ts` shows only added lines after the existing cases;
  - the three Checks pass; every test name in 0.3's recorded inventory is present and passes unmodified, and the Jest count equals 0.3's count plus the new host tests plus the case appended to `installGuard.test.ts`;
  - record base and final SHAs, every task's red and green output, the 1.3 rejection-check output, and the spec test index below with test names, in the TAW-57 evidence folder.

## Spec test index

| Spec test | File | Task |
|---|---|---|
| T1 | `views.test.ts` | 4 |
| T2 | `views.test.ts` (view), `startup.test.ts` (pre-read) | 4, 6 |
| T3 | `cleanup.test.ts` (queue), `signOut.test.ts` (public refusals) | 5, 7 |
| T4 | `isolation.test.ts` | 8 |
| T5 | `cleanup.test.ts` (queue ordering, overlap with real queue + state core, obsolete deadline), `startup.test.ts` (own-deadline replacement through `snapshot`/`canAdmit`) | 5, 6 |
| T6 | `views.test.ts` (unit), `isolation.test.ts` (installed SDK) | 4, 8 |
| T7 | `startup.test.ts` | 6 |
| T8 | `restart.test.ts` | 6 |
| T9 | `marker.test.ts`, `installGuard.test.ts`, `startup.test.ts` (G96 host level) | 2, 6 |
| T10 | `reentry.test.ts`, `startup.test.ts` (G87) | 6, 8 |
| T11 | `disposal.test.ts` (incl. PG15 provisional client), `cleanup.test.ts` (queue part) | 5, 8 |
| T12 | `signOut.test.ts` | 7 |
| T13 | `state.test.ts` | 3 |
| T14 | `noAppChange.test.ts`, 9.4 | 9 |
| T15 | `startup.test.ts` | 6 |
| T16 | `state.test.ts` (unit), `reentry.test.ts` (real restart) | 3, 8 |
| T17 | `--waitForUnhandledRejections` on every recorded run; mechanism check 1.3 | 1–9 |
| T18 | `state.test.ts` (Proxy input), `signOut.test.ts` (Proxy tag), `disposal.test.ts` (G110, G115), `reentry.test.ts` | 3, 7, 8 |
| T19 | `state.test.ts` (deferred dispose), `signOut.test.ts` (G117), `reentry.test.ts` | 3, 7, 8 |
| T20 | `startup.test.ts` | 6 |
| T21 | `startup.test.ts` | 6 |
| T22 | `startup.test.ts` (G120), `signOut.test.ts` (G121) | 6, 7 |

## Acceptance criteria

| Criterion | Evidence |
|---|---|
| H1-AC1 Isolation (storage) | Tasks 1, 4, 5, 8: T1, T3, T4, T6 green |
| H1-AC2 Bounded and recoverable | Tasks 1, 5, 6, 7, 8: T5, T7, T8, T11, T15, T17, T20, T21 green |
| H1-AC3 Contract H1, H3–H6, H9, H10 (HOST-1 part) unit-tested | Tasks 1–9: T1–T22 green; spec §10 table |
| H1-AC4 No app behaviour change | Tasks 0, 2, 9: baseline, unchanged `installGuard` base lines and cases, T14, 9.4 |

## Disposition of plan-gate findings

| Finding | Where |
|---|---|
| PG1 operator admission checkpoints | Task 0.1–0.2 |
| PG2 red at assertions; full Checks at every commit; Task 9 red and commit | Checks; every task; Task 9 |
| PG3 T17 via `--waitForUnhandledRejections`, mechanism verified | Checks; Task 1.3 |
| PG4 marker import path; File double sync/async write controls; `queueWrite` case | Tasks 1, 2.1 |
| PG5 host-facing adapter probe for synchronous faults | Task 1 (`createAdapterProbe`); Tasks 5.1, 7.1 |
| PG6 shared contracts in `state.ts` before first use; `newRecord`/`retire` signatures; factory typed with `SupportedStorage` | Tasks 1, 3, 4 |
| PG7 typed `Reservation` with one request, resolver and barrier | Tasks 3, 5, 7 |
| PG8 staged attachment, rollback, delivery after tail swap; forced-attachment test | Tasks 3, 5 |
| PG9 refusals before reservation; guard through inspection; ticket before notification | Task 7 |
| PG10 G96 host case; T5 start-up cases; disposal cases on the composed host; index and acceptance mapping | Tasks 6, 8; index; acceptance |
| PG11 probe committed in an allowed path; compiler-API import graph; base comparison; clean worktree | Tasks 0.4, 9 |
| PG1 (attempt 2) | full Checklist B1 items 1–4; B2 failure persistence; `BASE` recorded once | Task 0.1–0.2 |
| PG2 (attempt 2) | behaviour-neutral stubs; control mutations for guards | Checks; Task 8.3 |
| PG4 (attempt 2) | `jest.isolateModulesAsync` and mock restore | Task 2.1 |
| PG9 (attempt 2) | `cleanup` refuses nested/disposed before reading descriptors; guarded uncached finish; G97 via public API | Task 7 |
| PG10 (attempt 2) | overlapping-request and obsolete-deadline cases in Task 5 | Tasks 5.1, 6.1; index |
| PG11 (attempt 2) | `BASE` and test inventory recorded once; AST walker with fixtures per form; count delta | Tasks 0.2–0.3, 9 |
| PG12 | `kind` must equal `'signout'` | Task 7 |
| PG13 | reservation carries binding and `deadlineAt`; timer armed for remaining time | Tasks 3, 5 |
| PG14 | infallible `commitFallback`; `finishRegistering` cleared before delivery | Tasks 3, 5, 7 |
| PG15 | provisional start-up record retired by `dispose`; disposal recheck between publications | Tasks 3, 5, 6, 8 |
| PG16 | restart return order: round → live flight → not `startFailed` → new | Task 6 |
| PG17 | classification recorded privately at submission, before authority checks | Task 6 |
| PG18 | fallback submits without awaiting between calls; throw observed with an earlier call held | Task 5 |
