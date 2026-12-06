# TAW-57 (HOST-1) Auth Host Core Implementation Plan

> **For implementers:** Use superpowers:executing-plans and superpowers:test-driven-development. Follow the tasks in order. Each task first adds compiling stubs and its tests, records a **red** run that fails at the intended assertions, implements, runs its listed control mutations, records a **green** run of the full checks (Checks below), and commits. Claude authored this plan under TAW-61 (plan round 4: Fable repair under a one-off owner exception); Codex gates it.

LANE: Critical — auth/session. TAW-61 is the Standard docs-only authoring card.

**Goal** — Build the HOST-1 auth host core as library code: host state and owner handles, the ownership-loss hook, per-client storage views, the verified cleanup queue, the outcome channel, the marker queue, start-up and restart, and the sign-out primitives TAW-9 uses. The running app does not change (H1-AC4).

**Architecture** — Six modules under `apps/mobile/src/features/auth/host/`, composed by `createAuthHost(deps)` in `index.ts`, plus an additive marker queue in `features/auth/installGuard.ts`. All shared types and the internal `HostCore` contract live in `state.ts` (created first); the public `AuthHost` and `AuthHostDeps` types live in `index.ts` from Task 3. Every dependency is injected (auth-client factory, raw storage adapter, marker, clock, lifecycle hooks), so tests drive the real modules against the installed Supabase `AuthClient`, the real `createSecureStorage` adapter over an inspectable native map, a mocked `File`, and a controllable clock. No app module imports the host in this card.

**Tech stack** — TypeScript 6.0.3 (strict), Expo 58 / React Native, `@supabase/supabase-js` and `@supabase/auth-js` 2.118.0, `expo-secure-store` 58.0.2, `expo-file-system` 58.0.10, Jest 30.5.2 with the `jest-expo` preset (`npm test` = `jest --runInBand`).

- Spec: [2026-12-06-TAW-57-host-core-design.md](../specs/2026-12-06-TAW-57-host-core-design.md), blob `2e58db450d6c9c8aff97552144cad6a4b855e32c`, spec gate attempt 12 PASS (`docs/superpowers/gates/TAW-57-spec-gate.md`).
- Criteria: external `.clh/evidence/TAW-61/criteria-TAW-57-rev3.md`, SHA-256 `eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4` (H1-AC1–H1-AC4).
- Contract: external `.clh/evidence/TAW-51/split-drafts-TAW-9.md` §3 (H1–H10), A1–A7, Revision 19, Round 20; split record `.clh/evidence/TAW-58/split-drafts-TAW-57.md`. Consumer: TAW-9 spec `2026-12-03-TAW-9-design.md` §3.2–3.4 and plan `2026-12-05-TAW-9-logout.md` (its `LogoutHost` type: `snapshot()` non-null, `restart(): void | Promise<void>`).
- "§n" refers to the spec; "Tn" to the spec's tests (§8). Commands run from `apps/mobile` unless stated.

## Global constraints

- Implement exactly the spec. Any behaviour, signature or assertion that has to differ from the spec stops the work and goes back to a spec revision.
- **No app behaviour change (H1-AC4).** Edit only the allowed paths. No app module imports the host. `installGuard.ts` keeps its first 19 lines (the base file) byte-for-byte; new code is appended after them. `installGuard.test.ts` stays byte-for-byte unchanged (OPG23: the lazy-import probe lives in `marker.test.ts`).
- **Allowed paths** (spec §5): `src/features/auth/host/{state,views,cleanup,startup,signOut,index}.ts` (new); `src/features/auth/installGuard.ts` (append only); new files under `src/__tests__/auth/host/`; `src/__tests__/auth/installGuard.test.ts` (in scope as append-only, but this plan appends nothing, so it must remain unchanged).
- Owner decisions O-1–O-12 (spec §1). O-12 applies only when `text()` fails **and** `exists === false`; residual R12 accepted.
- Constants: `D_start` 20 000 ms absolute; `D_marker` 5 000 ms from `classify` submission; `D_clean` 15 000 ms absolute per request from its creation (§3.7).
- The only injected calls that may throw are `clock.setTimeout`, the raw adapter, the marker's native calls and `getFile`, the auth-client factory, and the lifecycle hooks. Everything else the host builds is plain frozen data (G106) and must not throw.
- **Public entry guard (PG20).** Every public operation — `start`, `restart`, `dispose`, `postOutcome`, `beginSignOut`, `cleanup` — checks `disposed` and `inTransition` **first**, before any round deferral, state read of its argument, commit or submission. Under the guard: `start()` → `null`; `restart()` → `undefined`; `dispose()` returns without disposing; `postOutcome` throws `TypeError`; `beginSignOut` → `null`; `cleanup` throws `TypeError`. **`finishSignOut` is cache-first (the single exception, SA9/SB8):** it first looks up its ticket; an already-cached ticket returns its cached request — a request that is already **reserved** (it may never have been registered or submitted if a `retired` hook disposed the host, in which case it settles through `settleDisposed`) — whether the host is live, under the guard or disposed, and no new state change, reservation, registration or submission happens; an unknown ticket returns its unknown-ticket request; only an issued, uncached ticket then reaches the `disposed`/`inTransition` check, which returns its refusal request. Queries (`snapshot`, `ownerHandle`, `isOwner`, `canAdmit`, `failedSince`) answer from the current state; after `dispose()` they answer from the final state (`ownerHandle()` null, `isOwner` false, `canAdmit()` false, `snapshot()` the last committed snapshot, so TAW-9's non-null `snapshot()` type holds). **Decision O-13 (PG25; owner-delegated technical decision 2026-12-06):** spec §3.9's "every public operation on a disposed host returns null or refuses" applies to operations, not to read-only queries, following spec §3.2, which distinguishes refused public operations from queries that "answer from the updated state". After `dispose()`: every operation that could commit, defer, reserve, register or submit refuses as listed above; queries answer read-only from the final state and change nothing; `finishSignOut` with an already **cached** ticket returns that same cached, already-reserved request (spec §3.8 "a second call returns the first request"; nothing new is reserved, registered or submitted), and with an uncached ticket returns its refusal request.
- **Deferred to implementation by owner decision O-14 (2026-12-06, "Option 1"; Sprint A findings SA1–SA4).** `dispose()` is a test seam (spec §3.9). Its re-entry from inside host callbacks — a deferred `restart()`/`postOutcome()` queued in the same delivery round as `dispose()` (SA1), `subscribe`/`onOwnershipLost` registrations after disposal (SA2), start-up continuing after a `retired` hook disposed the host on the initialization-failure or `D_start` path (SA3), and `dispose()` called from inside `clock.setTimeout` during registration (SA4) — is not specified case by case in this plan. The implementer applies the general rule "every deferred call, registration, continuation and registration step rechecks `disposed` immediately before acting, and a refused deferred `restart()` fulfils its promise without creating a generation", and adds one test per case; these items do not block the plan gate.
- Not built (O-6): `settleSignOut`, a requester-owned `ResultTracker`. Not in this card: client lifecycle, events, session reads, persist-failure handling, data client (HOST-2); attempts, provider, call sites (HOST-3).

## Checks (run at every green step and before every commit)

```bash
npx --no-install tsc --noEmit
npm test -- --waitForUnhandledRejections
npm run lint
```

All three must exit 0. `--waitForUnhandledRejections` makes Jest Circus fail the run on any unhandled rejection or uncaught exception (T17; verified in Task 1). The full suite runs once per task at its green step (after every control mutation of the task is restored), so no task can be committed with a type error or a regression in an earlier suite.

**Red runs.** A red run uses `npm test -- --waitForUnhandledRejections <new test files>` and must fail **at the new assertions** (not at module resolution, compilation or a stub exception). Every task first adds its source files as compiling, **behaviour-neutral stubs**: functions return type-correct neutral values (`null`/`undefined`, `false`, an empty object of the declared shape, a promise resolving the first allowed literal, a no-op) and never throw, so each test reaches its assertion and fails there; a test that expects a throw asserts the specific error (class and message) and fails because the stub does not throw. Record for each red run which assertions failed. Test names start with the spec-test or finding ID they cover (for example `T13 canAdmit conjuncts`, `PG10 obsolete deadline`), so `-t` can select them. **Working-fixture reds (SA5):** a test whose setup needs real behaviour of the module under test (a held final read inside a real run, an overdue deadline delivery, an issued sign-out ticket from `toSigningOut()`, a direct-core fixture with `queue.onDispose()` wired) cannot reach its assertion against neutral stubs. For such tests the stub run is skipped; their red is the task's control mutation for that behaviour, run after implementation with every other behaviour working, and it must fail at the named assertion. Each such test is marked `[mutation-red]` in its task and has a listed mutation.

**No vacuous refusals (PG2, OPG20).** A neutral stub already returns the refusal value (`null`, `undefined`, `false`, a request resolving `incomplete`, zero adapter calls). So every test whose assertion is a refusal, a `false`, an `incomplete` or "zero calls" also contains, **in the same `it`**, a **positive sibling** on the same setup that must be accepted (a non-null ticket, `true`, `clean`, the expected adapter calls, the expected commit); against the stubs the sibling fails, so the test is red at an assertion. A refusal is asserted by its specific effect (a `TypeError`, the unchanged snapshot object via `toBe`, an adapter-probe log of exactly the stated length, `clock.pending()` unchanged), never only by "nothing happened".

**Control mutations (PG2, OPG20, E7).** Each task lists its *Mutations*. For each one, after the task's modules are implemented and its tests are green: (1) save the working-tree state, `{ git diff HEAD; git ls-files --others --exclude-standard -z | xargs -0 shasum -a 256; } > "$MUT/<task>-<id>.pre.diff"` (tracked changes **and** new untracked files, PG2) (`MUT` = `.clh/evidence/TAW-57/mutations/`, outside the worktree); (2) apply exactly the listed edit; (3) run the scoped command `npm test -- --waitForUnhandledRejections <file> -t '<test name>'` and record that the named assertion fails (red) — **test names contain no regex metacharacters** (use IDs such as `T4d`, `PG15-heldRead`, never parentheses, brackets, dots or `+`), and the recorded Jest output must show exactly the intended test selected (its full name in the output and `Tests: 1 failed` for red, `1 passed` for green; PG2); (4) undo the edit; (5) rerun the same scoped command and record green; (6) `{ git diff HEAD; git ls-files --others --exclude-standard -z | xargs -0 shasum -a 256; } | diff - "$MUT/<task>-<id>.pre.diff"` must print nothing (intended task changes made before the mutation stay; nothing of the mutation remains). Jest's Babel transform does not type-check, so a mutation that breaks a literal type still runs; `tsc` runs only in the task's full Checks. A mutation that does not turn its test red is a plan failure: stop and report, do not weaken the mutation.

## File and test ownership

| Task | Paths under `apps/mobile/src` | Responsibility |
|---|---|---|
| 0 | `__tests__/auth/host/sdkProbe.test.ts` | Installed-SDK probe (kept as a test) |
| 1 | `__tests__/auth/host/harness.ts`, `__tests__/auth/host/harness.test.ts`, `features/auth/host/state.ts` (type-only stub) | Test doubles and fixtures; T17 mechanism verified |
| 2 | `features/auth/installGuard.ts`, `__tests__/auth/host/marker.test.ts` | Marker queue (§3.10; T9 marker level, G93, PG24) |
| 3 | `features/auth/host/state.ts`, `features/auth/host/index.ts`, `__tests__/auth/host/testHost.ts`, `__tests__/auth/host/state.test.ts` | Shared types; `HostCore` incl. public state operations; `AuthHost`/`AuthHostDeps`; transitions, guard, handles, loss hook, delivery rounds, deferred calls, outcome channel, obligation, `canAdmit`, `dispose` (§3.2, §3.5, §3.9; T13, T16 unit, T19 deferred dispose) |
| 4 | `features/auth/host/views.ts`, `__tests__/auth/host/views.test.ts` | Records, views, Shape, read-suspect guard, drain, retirement, `retireLive`, host-supplied client options (§3.3; T1, T2 view part, T6 unit) |
| 5 | `features/auth/host/cleanup.ts`, `__tests__/auth/host/cleanup.test.ts` | Queue, reservation, physical run, deadlines, ordering, fallback, disposal stop (§3.4, §3.9; T3 queue part, T5 queue part, G110 queue part) |
| 6 | `features/auth/host/startup.ts`, `__tests__/auth/host/startup.test.ts`, `__tests__/auth/host/restart.test.ts` | Start-up, classification and recording, pinning, normalization, `mustClean`, restart (§3.6; T2 pre-read, T5 start-up cases, T7, T8, T9 host level, T10 G87, T15, T20, T21, T22 G120) |
| 7 | `features/auth/host/signOut.ts`, `__tests__/auth/host/signOut.test.ts` | `beginSignOut`, `failedSince`, `finishSignOut`, public `cleanup` (§3.8; T3 public refusals, T11 dispose from the `retired` hook, T12, T19 G117, T22 G121) |
| 8 | `__tests__/auth/host/{isolation,disposal,reentry}.test.ts` | Installed-SDK isolation, composed-host disposal and re-entry (§3.9, §4; T4, T6, T10, T11, T16 real restart, T18, T19) |
| 9 | `__tests__/auth/host/noAppChange.test.ts`, `__tests__/auth/host/fixtures/*.fixture.ts` (the twelve fixtures listed in Task 9) | Import-graph guard (T14) and final evidence |

## Review focus

- The §3.2 five-step transition order, ordered delivery rounds and the single delivery rule.
- No ownership, state or adapter effect after `dispose()`, after a stale generation, or past an absolute cutoff; `dispose()` retires `provisional`, `current` and `leaving` and clears every request timer.
- Obligation, lineage and `mustClean` (§3.5, §3.6 step 5); `result` vs `obligation` (G107).
- Cleanup registration staged before the tail swap; finish reservation carrying one request through both paths and through disposal.
- No app module imports the host; base `installGuard.ts` lines and `installGuard.test.ts` unchanged.
- Every refusal test has a positive sibling; every listed control has a recorded mutation.

## Task 0 — Admission, baseline and SDK probe

Operator-run checkpoints (same pattern as TAW-9 plan Task 0), repeated on every resume and before every repair dispatch:

- [ ] **0.1 B1, operator, before `prepareInvocation`** (CLH-Mobile `docs/process/authoring-workflow.md` Checklist B1, all four items, on initial dispatch, on every resume and before every repair): (1) TAW-61 is DONE: its integration passed independent exact-commit review and the regression gates, and `syncPending` is false; (2) the owner approved TAW-57 **after** TAW-61 was DONE, and TAW-57's current scope digest and criteria hash still equal the values recorded at that implementation approval (re-fetch the Notion card; recompute the criteria SHA-256 and compare it with `.clh/evidence/TAW-61/criteria-TAW-57-rev3.sha256`), **and the complete authoring approval record still matches (PG1):** take the latest `Approved:` line of `docs/superpowers/gates/TAW-57-plan-gate.md` on the integration branch and compare **every** field with its current value — `authoringCard=TAW-61`; `implCard=TAW-57`; `spec=2e58db450d6c9c8aff97552144cad6a4b855e32c`; `plan=` the blob of this plan on the integration branch (`git rev-parse HEAD:docs/superpowers/plans/2026-12-06-TAW-57-host-core.md`); `authoringScopeDigest=` TAW-61's current scope digest (re-fetched from its Notion card); `implCriteriaHash=` TAW-57's current criteria hash (recomputed above); `figma=n/a`. A missing, extra or differing field voids the approval. Write the observed and recorded value of every field, and of TAW-57's own digest and hash, to `.clh/evidence/TAW-57/admission-<UTC timestamp>.md` (outside the worktree) on initial dispatch, on every resume and before every repair; (3) the invoking checkout is clean (`git status --porcelain` empty), on the integration target branch (`git branch --show-current`), and `git merge-base --is-ancestor "$TAW61_INTEGRATED_COMMIT" HEAD` succeeds; (4) TAW-57's `allowedPaths` equal the Global constraints list and do not overlap `docs/superpowers/**`. Any failure blocks `prepareInvocation`.
- [ ] **0.2 B2, operator, after preparation and before `dispatchInvocation`.** In the prepared worktree, under `set -o pipefail`: `git show "HEAD:docs/superpowers/specs/2026-12-06-TAW-57-host-core-design.md" | git hash-object --stdin` and the same for this plan; both must equal the approved blobs (the `spec=` and `plan=` fields compared in 0.1). Verify the TAW-61 integration commit is an ancestor of the prepared HEAD. On the **first** invocation only, record the prepared HEAD as `BASE` in `.clh/evidence/TAW-57/base.txt` (outside the worktree); every resume and repair reuses that recorded `BASE` and never replaces it. On any B2 failure: (1) persist which item failed and the observed vs approved blobs in `.clh/evidence/TAW-57/` outside the worktree; (2) transition the prepared checkpoint to `BLOCKED`; (3) call the prepared invocation's `release()` in a `finally`; (4) leave the worktree untouched; (5) require explicit owner reconciliation before any retry.
- [ ] **0.3 Baseline (first invocation only; recorded in `.clh/evidence/TAW-57/baseline.md` and reused on resume).** In the prepared worktree: run the three Checks; record exit codes, the Jest test count, the list of pre-existing test names (`npm test -- --listTests` and `--json` test names), and `npm ls @supabase/supabase-js @supabase/auth-js expo-secure-store expo-file-system typescript jest`. Versions must equal the Tech stack line; a difference stops the work.
- [ ] **0.4 SDK probe (control mutation red → green, committed).** Create `src/__tests__/auth/host/sdkProbe.test.ts`:

```ts
import { describe, expect, it } from '@jest/globals';
import { AuthClient, type SupportedStorage } from '@supabase/supabase-js';
describe('installed AuthClient under jest-expo', () => {
  it('S0 construction with skipAutoInitialize makes no storage call; initialize() does', async () => {
    const calls: string[] = [];
    const storage: SupportedStorage = {
      getItem: async k => { calls.push(`get ${k}`); return null; },
      setItem: async k => { calls.push(`set ${k}`); },
      removeItem: async k => { calls.push(`remove ${k}`); },
    };
    const fetchCalls: string[] = [];
    const client = new AuthClient({ url: 'http://127.0.0.1:1/auth/v1', headers: { apikey: 'k', Authorization: 'Bearer k' }, storageKey: 'sb-test-auth-token', storage, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, fetch: async (u: any) => { fetchCalls.push(String(u)); return new Response('{}'); } });
    await new Promise(r => setImmediate(r));          // let any constructor-started work reach storage
    expect(calls).toEqual([]);                         // control under test (S0)
    expect(fetchCalls).toEqual([]);
    await client.initialize();                         // positive sibling: the spy does see SDK storage reads
    expect(calls).toContain('get sb-test-auth-token');
  });
});
```

Red (a real control, not an edited expectation): change `skipAutoInitialize: true` to `false` in the probe, run `npm test -- --waitForUnhandledRejections src/__tests__/auth/host/sdkProbe.test.ts`, and record the failure at `expect(calls).toEqual([])` (the constructor's own `initialize()` reads storage); undo, rerun green, and check `git diff` per the mutation protocol. If the mutation does not turn the assertion red under the preset, record in the evidence that the probe is a **smoke test with no red** (it still proves construction, the S0 property and spy wiring) and continue. If the import or construction fails under the preset, stop: the spec's test approach needs a revision. Green: the Checks pass. Commit: `TAW-57: installed-SDK probe`.

## Task 1 — Test harness and T17 mechanism

**Files:** create `src/__tests__/auth/host/harness.ts`, `src/__tests__/auth/host/harness.test.ts`; create `src/features/auth/host/state.ts` as a type-only stub exporting `StorageAdapter`, `StorageView`, `Clock`, `HostClientOptions` and `NewAuthClient` (the definitions shown in Task 3) so the harness compiles; Task 3 fills in the rest.

```ts
import { AuthClient } from '@supabase/supabase-js';
import type { StorageAdapter, StorageView, Clock, NewAuthClient, HostClientOptions } from '../../../features/auth/host/state';
export type Hold = { arrived: Promise<void>; release(): void; fail(e?: unknown): void };   // arrived resolves when the matching call reaches the double (E2)
// Native secure-store double for createSecureStorage(store): an inspectable map.
export type NativeOp = { op: 'get' | 'set' | 'delete'; key: string; seq: number };
export function createNativeStore(): {
  store: { getItemAsync(k: string): Promise<string | null>; setItemAsync(k: string, v: string): Promise<void>; deleteItemAsync(k: string): Promise<void> };
  map: Map<string, string>; log: NativeOp[];
  hold(match: (o: NativeOp) => boolean): Hold;
  rejectNext(match: (o: NativeOp) => boolean, e?: unknown): void;
};
// Host-facing adapter probe (PG5): wraps the real createSecureStorage adapter at the StorageAdapter boundary.
// Ordinary calls delegate and are logged; throwSyncNext makes the next matching call throw Error('probe: sync throw') before returning a promise.
// Cleanup assertions count four removeItem and four getItem entries on this log, never the ~1 000 native chunk deletes (E10).
export type AdapterOp = { op: 'getItem' | 'setItem' | 'removeItem'; key: string; seq: number };
export function createAdapterProbe(inner: StorageAdapter): {
  adapter: StorageAdapter; log: AdapterOp[];
  throwSyncNext(match: (o: AdapterOp) => boolean): void;
  mark(): number; since(mark: number): AdapterOp[];
};
export function createClock(start?: number): {
  clock: Clock; advance(ms: number): void; delayTimers(on: boolean): void; throwOnNextSetTimeout(): void;
  pending(): number;                               // armed, not cleared, not yet fired
};
// Mocked expo-file-system File (PG4): distinct synchronous-throw and rejected-promise controls.
export function createFileDouble(initial: string | null): {
  getFile: () => Promise<{ text(): Promise<string>; write(v: string): Promise<void>; readonly exists: boolean }>;
  bytes(): string | null;
  holdNext(op: 'text' | 'write'): Hold & { fail(e?: unknown, changeBytesTo?: string | null): void };
  throwSyncOnNextWrite(): void;                    // write() throws before returning a promise → submitted: false
  rejectNextWrite(changeBytesTo?: string | null): void;   // write() returns a rejected promise → submitted: true
  failText(times: number): void; existsReturns(v: boolean | 'throw'): void; failGetFile(times: number): void;
  calls: { getFile: number; text: number; write: number; exists: number };
};
// Installed AuthClient factory (PG23, OPG22): records exactly what the host passed, then adds ONLY url, headers and fetch.
export function createAuthClientFactory(): {
  newAuthClient: NewAuthClient;   // o => { options.push(o); return new AuthClient({ ...o, url: 'http://127.0.0.1:54321/auth/v1', headers: { apikey: 'k', Authorization: 'Bearer k' }, fetch }); }
  options: HostClientOptions[];   // the host's options objects, in construction order; options[i].storage is client i's view
  requests: { url: string; method: string; body: unknown }[];
  respond(match: (url: string, method: string) => boolean, reply: () => Promise<Response> | Response): void;
  hold(match: (url: string, method: string) => boolean): { arrived: Promise<void>; release(reply: Response): void };
};
// Spies on a host view's own methods (views are unfrozen objects; the SDK looks the method up on every call, helpers.js 132–157).
export function spyOnView(view: StorageView): {
  calls: { op: 'getItem' | 'setItem' | 'removeItem'; key: string; value?: string | null }[];   // recorded when the view returns to the SDK
  // PG26: pause delivery of a matching call's result at the view boundary AFTER the underlying adapter call settled
  gate(match: (c: { op: string; key: string }) => boolean): { settled: Promise<void>; release(): void };
};   // wraps the view's methods in place; the wrapped view is what the SDK holds
export const STORAGE_KEY = 'sb-test-auth-token';
// Session fixtures use REAL Date.now(): the SDK's expiry checks never see the injected clock (E3; GoTrueClient.js 2541, 4311; EXPIRY_MARGIN_MS = 90 s).
export const nowSec: () => number;                  // Math.floor(Date.now() / 1000)
export const inRefreshMargin: () => number;         // nowSec() + 60: still valid, inside the 90 s refresh margin (T6)
export const expiredAt: () => number;               // nowSec() - 60: actually expired (T6 control)
export function sessionJson(o?: Partial<{ access_token: string; refresh_token: string; expires_at: number; user: Record<string, unknown> }>): string;   // default expires_at = nowSec() + 3600 (outside the margin)
// Successful refresh body (PG23): 200 JSON { access_token: 'at-2', refresh_token: 'rt-2', token_type: 'bearer', expires_in: 3600, expires_at: nowSec() + 3600, user: { id: 'u1' } }.
// expires_in must be truthy or the SDK does not parse a session (fetch.js 145–153, 207–208) and never reaches _saveSession.
export function tokenResponse(o?: Partial<{ access_token: string; refresh_token: string }>): Response;
// The only permanent refresh failure the tests use (E1): HTTP 400, JSON { "error": "invalid_grant", "error_description": "Invalid Refresh Token: Refresh Token Not Found" }.
// Never a 5xx or a rejected fetch: those are AuthRetryableFetchError (fetch.js 32), retried with backoff for ~25 s, and skip the post-refresh re-read.
export function invalidGrant(): Response;
// Shared Shape table (E6), used by views.test.ts (view) and startup.test.ts (pre-read). JSON has no NaN literal; non-finite is the raw text 1e999 / -1e999.
export const INVALID_SESSIONS: ReadonlyArray<readonly [name: string, raw: string]>;
//   'not JSON', 'JSON null', 'array', 'expires_at 0', 'expires_at negative', 'expires_at 1e999', 'expires_at -1e999', 'expires_at string',
//   'access_token empty', 'access_token missing', 'refresh_token null', 'refresh_token empty', 'user missing', 'user.id empty', 'user.id number',
//   'G120 user.__isUserNotAvailableProxy'
export function settle(): Promise<void>;           // one macrotask (setImmediate); only for asserting that nothing MORE happens (E2)
export function assertNoOpenHolds(): void;         // afterEach in every host suite: throws if a hold arrived and was neither released nor failed; then releases every remaining hold
```

**Waiting rule (E2).** Completion is asserted by awaiting the request's `result` or the public promise itself; intermediate states are reached by awaiting a hold's `arrived` or a subscriber publication (the `testHost` recorder's `next(pred)`, Task 3). `settle()` is used only after such a signal, to show that nothing further happens. No test counts microtasks. Every host suite registers `afterEach(assertNoOpenHolds)`.

- [ ] **1.1 Red.** (PG2: controls whose assertion awaits a double's promise — `arrived`, `settled`, held releases — are `[mutation-red]`; only the synchronous controls are run red against stubs.) `harness.test.ts` asserts only the controls later tasks use (E8), each with a positive sibling: native ops change `map` and `log`; a hold's `arrived` resolves when the call reaches the store and the call's promise stays pending until `release()`, and `fail()` rejects it; `rejectNext` rejects exactly one matching call; `probe.throwSyncNext` → `expect(() => probe.adapter.removeItem(k)).toThrow('probe: sync throw')`, and the next non-matching call reaches the real adapter (native `log` grows by its ops, probe `log` records it); `mark()`/`since()`; clock timers fire in due order on `advance`, `delayTimers(true)` suppresses firing until turned off, `throwOnNextSetTimeout` throws once and the next arm succeeds, `pending()` counts armed-and-uncleared timers; File double: `throwSyncOnNextWrite` throws synchronously, `rejectNextWrite('x')` rejects and leaves bytes `'x'`, `failGetFile(1)` rejects once then succeeds; factory: `options` records the host's object by identity, the constructed client's `storage` is that same view object (so `spyOnView` sees SDK calls), `respond` and `hold` serve replies; `tokenResponse()` body has `expires_in > 0`; `invalidGrant()` has status 400 and `error === 'invalid_grant'`; `sessionJson()` has `expires_at` within 5 s of `nowSec() + 3600`; `assertNoOpenHolds` throws for an arrived, unreleased hold and does not throw after `release()`. Stubs are behaviour-neutral (no-op controls, empty logs, `pending()` 0, `arrived` a never-settling promise, `toThrow` targets that do not throw); record the failures at the assertions.
- [ ] **1.2 Implement** `harness.ts`.
- [ ] **1.3 T17 mechanism check (not committed).** Create a temporary `src/__tests__/auth/host/zzRejection.test.ts` containing `it('leaks', async () => { Promise.reject(new Error('leak')); await new Promise(r => setTimeout(r, 0)); expect(1).toBe(1); });` and run `npm test -- --waitForUnhandledRejections src/__tests__/auth/host/zzRejection.test.ts`: the Jest invocation must exit non-zero, reporting the rejection. Record the output, delete the file, and confirm `git status --porcelain` shows no trace of it.
- [ ] **1.4 Green.** Checks pass. Commit: `TAW-57: host test harness`.

## Task 2 — Marker queue (§3.10; T9 marker level)

**Files:** append to `src/features/auth/installGuard.ts`; create `src/__tests__/auth/host/marker.test.ts`. `installGuard.test.ts` is not touched (OPG23).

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

- [ ] **2.1 Red.** In `marker.test.ts` (import path `../../../features/auth/installGuard`): FIFO writes, each awaited; a held write delays `readAfterWrites` and `classify` (await the hold's `arrived`, assert the read is still pending, release, assert its value); `rejectNextWrite('x')` → `write` rejects with `submitted: true`, the queue continues and `readAfterWrites` returns `'x'`; `throwSyncOnNextWrite()` → `write` rejects with `submitted: false`, the bytes are unchanged, and the next `write('y')` fulfils with bytes `'y'`; a rejected `queueWrite` produces no unhandled rejection and the next `readAfterWrites` returns the bytes on disk; `readAfterWrites` rejects `{ code: 'absent-or-unreadable' }` when `text()` throws and never resolves `null`, and resolves the text when `text()` succeeds; `classify` → `{ value }` (text succeeds), `{ absent: true }` (text fails, `exists` false), `{ unreadable: true }` (exists true; exists throws); a caller timeout (racing a clock timer) does not release the held write; `known()` transitions per §3.10; `idle()` waits for every submitted operation. **PG24 — acquisition failure inside each operation's error handling** (`test.each` over the three operations, each with `failGetFile(1)`): `write` rejects with `submitted: false` (bytes unchanged); `readAfterWrites` rejects with `{ code: 'absent-or-unreadable' }`; `classify` fulfils `{ unreadable: true }`; in each row the **next** operation calls `getFile` again (`calls.getFile` incremented) and succeeds (the positive sibling). **G93:** inside `await jest.isolateModulesAsync(async () => { … })` with `jest.doMock('expo-file-system', factory)` where the factory counts its own evaluation and `File` construction: `require('../../../features/auth/installGuard')` → both counts 0; then `await marker.classify()` inside the same isolate → module evaluated once, one `File` (positive sibling); after the isolate, `jest.dontMock('expo-file-system')` restores the module registry. Run the red command with stub functions; record failures at the assertions.
- [ ] **2.2 Implement** by appending to `installGuard.ts` (lines 1–19 unchanged). One promise-chain FIFO; **each operation acquires `await getFile()` inside its own queued step and inside that step's `try`** (PG24): a failure in acquisition is mapped exactly like a failure of the native call that follows it — `write` rejects `submitted: false`, `readAfterWrites` rejects `absent-or-unreadable`, `classify` fulfils `{ unreadable: true }`; nothing caches the file, so the next operation reacquires. `write` calls `file.write(value)` in a `try` (synchronous throw → reject `submitted: false`), then awaits it (rejection → reject `submitted: true`); `classify` wraps its whole step so it always fulfils; no timers inside the queue.
- [ ] **2.3 Mutations** (file `src/__tests__/auth/host/marker.test.ts`): (a) move `await getFile()` in `write` before its `try` → `-t 'PG24'` (write row) red: the rejection lacks `submitted: false`; (b) remove `classify`'s outer catch → `-t 'PG24'` (classify row) red: `classify` rejects.
- [ ] **2.4 Green.** Checks pass (the two existing `installGuard.test.ts` cases unchanged). Commit: `TAW-57: additive marker queue`.

## Task 3 — Shared types, `HostCore` and the public host type (§3.2, §3.5, §3.9)

**Files:** complete `src/features/auth/host/state.ts`; create `src/features/auth/host/index.ts` (composition, grown by later tasks); create `src/__tests__/auth/host/testHost.ts` and `src/__tests__/auth/host/state.test.ts`.

All shared contracts are exported from `state.ts` (PG6), so every later module imports them from one already-existing file:

```ts
import type { AuthClient, SupportedStorage } from '@supabase/supabase-js';
import type { Notice } from '../AuthProvider';      // type-only; no runtime import
export type StorageAdapter = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void> };
export type StorageView = SupportedStorage;
// Options the HOST supplies for every client (§3.3; PG23, OPG22). The factory adds only url, headers and fetch.
export type HostClientOptions = Readonly<{ storage: StorageView; storageKey: string; persistSession: true; autoRefreshToken: false; detectSessionInUrl: false; skipAutoInitialize: true }>;
export type NewAuthClient = (options: HostClientOptions) => AuthClient;
export type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
export type HostState = 'starting' | 'startFailed' | 'cleaning' | 'signedOut' | 'signingOut' | 'attempt' | 'signedIn';
export type CleanupTag = Readonly<{ kind: 'startup' | 'signout' | 'preclear' | 'abandon' | 'ended' | 'retry'; run?: string; attempt?: string }>;
export type OutcomeInput = { id: string; kind: 'signout'; phase: string; [extra: string]: unknown };
export type ValidOutcomeInput = Readonly<OutcomeInput & { data: Readonly<Record<string, unknown>> }>;   // deep-frozen validated copy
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
  enqueue(tag: CleanupTag, outcomeId: string): CleanupRequest;             // throws = definite refusal; deadlineAt fixed at creation (PG21)
  reserve(tag: CleanupTag, outcomeId: string): Reservation;                // never throws; installs the barrier as tail
  runReserved(res: Reservation, drain: Promise<void> | null, onRegistered: () => void): void;   // throws before submission on registration failure; calls onRegistered after registration state is installed and before delivery
  fallback(res: Reservation, drain: Promise<void> | null, onRegistered: () => void): void;      // never throws; same onRegistered contract
  settleDisposed(res: Reservation, drain: Promise<void> | null): void;     // never throws; host disposed before registration (PG15): no timer, no attachment, no publication, no adapter call; after prev and drain → resolve 'incomplete', release barrier
  tail(): Promise<void>; onDispose(): void;        // onDispose clears every request deadline timer and stops runs (§3.9)
}
export interface HostCore {                        // implemented in state.ts (this task)
  readonly deps: { clock: Clock; lifecycle: Lifecycle; storageKey: string };
  // Public state operations; index.ts exposes these unchanged (PG19). Each checks disposed/inTransition first (PG20).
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
  validateOutcomeInput(o: unknown): ValidOutcomeInput;   // throws TypeError; runs with inTransition = true
  stageAttach(req: { seq: number; tag: CleanupTag; outcomeId: string }): () => void;   // returns undo; does NOT notify
  commitAttach(seq: number, beforeDelivery?: () => void): void;   // installs the staged attachment, runs beforeDelivery, then delivers
  commitFallback(req: { seq: number; tag: CleanupTag; outcomeId: string }, beforeDelivery?: () => void): void;   // infallible: attachment + immediate 'incomplete' deadline publication in one commit (PG14)
  publish(seq: number, kind: 'deadline' | 'completion', result: 'clean' | 'incomplete'): void;   // §3.4 ordering, §3.5 obligation, G107, lineage, mustClean; the single publication entry every timer, completion and test uses
  head(id: string): string; hasObligation(): boolean;
  pinned: 'unknown' | 'absent' | { value: string }; publishPinned(outcomeId: string): void;
  onDispose(fn: () => void): void;                 // hooks run by dispose() in registration order, each in try/catch
}
export function createHostCore(deps: { clock: Clock; lifecycle?: Partial<Lifecycle>; storageKey: string }): HostCore;
```

Use the exact `Notice` type exported by `src/features/auth/AuthProvider.tsx` (`'cancelled' | 'offline' | 'failed' | 'provider_failed' | 'unavailable' | null`) through a type-only import.

`index.ts` declares and exports the public types at their first use (PG19, OPG19):

```ts
import type { Marker } from '../installGuard';
import type { HostCore, StorageAdapter, Clock, Lifecycle, NewAuthClient, CleanupRequest } from './state';
export type AuthHostDeps = Readonly<{ newAuthClient: NewAuthClient; rawStorage: StorageAdapter; storageKey: string; marker: Marker; clock: Clock; lifecycle?: Partial<Lifecycle> }>;
export type AuthHost = Readonly<{
  snapshot: HostCore['snapshot']; subscribe: HostCore['subscribe']; ownerHandle: HostCore['ownerHandle']; isOwner: HostCore['isOwner'];
  onOwnershipLost: HostCore['onOwnershipLost']; canAdmit: HostCore['canAdmit']; postOutcome: HostCore['postOutcome']; dispose: HostCore['dispose'];
  readonly lifecycleErrors: number;                 // live getter over core.lifecycleErrors (OPG25)
  // Task 6 adds: start(): null | undefined; restart(): undefined | Promise<void>;
  // Task 7 adds: cleanup(tag: unknown): CleanupRequest; beginSignOut(initial: unknown): Ticket | null;
  //              failedSince(ticket: Ticket, op: 'read' | 'shape' | 'write' | 'remove'): boolean; finishSignOut(ticket: Ticket, tag?: unknown): CleanupRequest;
}>;
export function createAuthHost(deps: AuthHostDeps): AuthHost;
```

Tasks 6 and 7 add their members to this same `AuthHost` alias, so after Task 7 it is exactly the §3.12 surface plus `lifecycleErrors` (test seam). `createAuthHost` returns a frozen object literal whose `lifecycleErrors` is a getter (`get lifecycleErrors() { return core.lifecycleErrors; }`), never a copied number.

`testHost.ts` (E4) exports `createTestHost(opts?)`: builds the harness doubles (native store, real `createSecureStorage`, adapter probe, File double, real `createMarker`, clock, SDK factory) and `createAuthHost`, and returns them with `subs` (a recorder subscribed first: `rounds: Snapshot[]`, `next(pred): Promise<Snapshot>`), `assertClean()` (no raw key with the session prefix in the native map) and state shortcuts added by later tasks (`toSignedIn()` in Task 6: `verified-v1` + `sessionJson()` + `start()` → awaits `signedIn`; `toSigningOut()` in Task 7: `toSignedIn()` + `beginSignOut`). Every later test file uses it instead of its own wiring.

- [ ] **3.1 Red.** `state.test.ts` (stub records; no SDK). Every refusal row has its positive sibling (Checks):
  - §3.2 order: a test `endOwner` runs guard → ownership change → listeners → guard clear → one notification; inside a listener `isOwner(old)` is false and `postOutcome` throws `TypeError` (sibling: the same `postOutcome` after the transition commits); a throwing listener is caught and later listeners run; a throwing lifecycle hook increments `host.lifecycleErrors` and skips nothing (G103). **OPG25:** read `host.lifecycleErrors` on the same `createAuthHost` object before (0) and after a throwing hook (1).
  - Snapshots: identical calls between transitions return the same object; deep `Object.isFrozen` on outcome, `request`, `data` (G106); a retained snapshot is unchanged after a re-post and after a `publish`.
  - Delivery (T16 unit, G113, G114, G97): two subscribers; the first throws → the second still gets the round; during a round `snapshot()` returns the round snapshot; a deferred call made in a round commits only after every subscriber got the round, with its own round; `dispose()` requested in a round is deferred and the remaining subscribers see the round first (T19 part).
  - **OPG24 deferred `postOutcome`:** a subscriber calls `postOutcome(bad)` during a round → `TypeError` thrown synchronously to that subscriber, nothing queued (no extra round); the same subscriber calls `postOutcome(good)` and then mutates `good.extra` and `good.phase` → the deferred commit, delivered in its own round after the current round, carries the call-time values (deep-frozen copy); a getter on an input passed in a round is never invoked.
  - Outcome channel: `postOutcome` validation (§3.5) as one `test.each` hostile-input table (E5) with a plain-JSON acceptance row: getter (never invoked), `Map`, `Date`, class instance, function, symbol, depth 9, size > 16 KB, a Proxy whose traps call `postOutcome` (nested call refused, outer throws `TypeError`, nothing changed) (G106, T18 part); re-post keeps `seq` and every host-owned field (G109); lineage `head()`; obligation set/clear incl. own-deadline replacement, older clean ignored (G77); selection overlay `obligation` vs own `result` in both publication orders (G107); `stageAttach` undo leaves the previous outcome and delivers nothing (PG8).
  - **PG20 dispose under the guard:** a `postOutcome` Proxy input whose `ownKeys` trap calls `host.dispose()` → after the outer call `host.snapshot()` still answers live, a subscriber still receives the next commit, and `core.disposed` is false; positive sibling: a direct `host.dispose()` afterwards disposes (`subscribe`d function no longer called on a later commit attempt, `canAdmit()` false).
  - `canAdmit` (T13; OPG20): one `test.each` table on a real `HostCore` driven through internal fields and a commit: the baseline row (`signedOut`, nothing set) → `true`; one row per conjunct, each breaking exactly one: every other `state`, `current` set, `leaving` set, obligation set (via `publish` incomplete), `mustClean` set, `mustNormalize` set, disposed → `false`; and "true after a later clean" (publish clean for a newer `seq`).
  - `dispose()` (§3.9): sets `disposed`, removes subscribers and listeners, bumps `startGen`, runs every registered `onDispose` hook once in order (a throwing hook does not stop the next); afterwards every public transition refuses (per Global constraints) and queries answer from the final state.
  Red command: `npm test -- --waitForUnhandledRejections src/__tests__/auth/host/state.test.ts`, with stubs; failures at the assertions.
- [ ] **3.2 Implement** `state.ts`, the `index.ts` composition and `testHost.ts`. `validateOutcomeInput` sets `inTransition = true` in a `try/finally` restoring the previous value, recurses with `Object.getOwnPropertyDescriptors` accepting only data descriptors whose prototype chain is `Object.prototype`/`null` (objects) or `Array.prototype` (arrays), and builds a deep-frozen copy. `postOutcome(o)`: guard check; `v = validateOutcomeInput(o)` **synchronously at call time** (a failure throws to the caller); then if `inRound()` → `defer(() => commitPost(v))`, else `commitPost(v)` — only the commit is deferred, and it uses only `v` (OPG24). `commit` appends the frozen snapshot to a queue; if no round is active it delivers rounds in order, then runs deferred calls in order. `dispose()`: if `disposed` or `inTransition` → return (PG20); if `inRound()` → `defer(dispose)`; else `disposed = true`, clear subscribers and listeners, `startGen++`, run the `onDispose` hooks. `index.ts` registers, in Task 4, `core.onDispose(() => retireLive(core))` and, in Task 5, `core.onDispose(() => queue.onDispose())`, so disposal retires `provisional`, `current` and `leaving` and clears every request timer (PG15, OPG21).
- [ ] **3.3 Mutations** (file `state.test.ts`): (a) delete one conjunct of `canAdmit` at a time — 7 runs, `-t 'T13'`, each makes exactly its row fail; (b) accept accessor descriptors in `validateOutcomeInput` (read `o[k]` instead) → `-t 'G106'` red (getter invoked); (c) remove the `inTransition` check from `dispose` → `-t 'PG20'` red; (d) move `validateOutcomeInput` into the deferred commit → `-t 'OPG24'` red; (e) replace the `lifecycleErrors` getter with `lifecycleErrors: core.lifecycleErrors` → `-t 'OPG25'` red; (f) skip the `onDispose` hook loop in `dispose` → `-t 'dispose'` red.
- [ ] **3.4 Green.** Checks pass. Commit: `TAW-57: host state core and outcome channel`.

## Task 4 — Records, views and retirement (§3.3)

**Files:** create `src/features/auth/host/views.ts`, `src/__tests__/auth/host/views.test.ts`; extend `index.ts` with the `retireLive` disposal hook.

```ts
export function isValidSession(raw: string): boolean;                       // Shape incl. G120
export function newRecord(core: HostCore, raw: StorageAdapter, newAuthClient: NewAuthClient): ClientRecord;
export function newDeadClient(newAuthClient: NewAuthClient, storageKey: string): AuthClient;   // view dead from construction (§3.6 revocation)
export function retire(core: HostCore, r: ClientRecord): void;             // never throws
export function retireLive(core: HostCore): void;                          // retire provisional, current and leaving; provisional = null (PG15)
export function failuresOf(r: ClientRecord): Failures;                      // frozen copy
export function changed(r: ClientRecord, snap: Failures, op: keyof Failures): boolean;
```

`newRecord` builds the view as a plain, **unfrozen** object with own `getItem`/`setItem`/`removeItem` methods (closing over `r` and `core`), then the client with `newAuthClient({ storage: view, storageKey: core.deps.storageKey, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true })` — **the host supplies the four §3.3 flags**; the factory adds only `url`, `headers` and `fetch` (PG23, OPG22). `newDeadClient` passes the same options with a view that is dead from construction. `retire(core, r)` (idempotent): `r.retired = true` (view dead); if `core.current === r` → `core.current = null`; if `core.leaving === r` → `core.leaving = null`; if `core.provisional === r` → `core.provisional = null`; `core.dropOwner(r)`; `r.drain = Promise.allSettled([...r.inflight]).then(() => undefined)` (frozen copy at this moment); `core.callHook('retired', r)` whose default appends `r.client.dispose()` to `r.chain` (caught). It does not commit or notify; callers do that inside their transition.

- [ ] **4.1 Red.** T1, T2 view part, T6 unit cases with the real `createSecureStorage(createNativeStore().store)`: live forward (sibling of every dead-view row); dead view never touches the adapter; per-record counters; retired counters readable; G84 (adapter `null` → no counter; JSON `null`, malformed, wrong types → `shape++`; rejection → `read++`, `readSuspect`); G88 (held main-key read across `retire` → resolves `null`, still counted; with a rejection → `read++`; sibling: the same read not retired resolves the bytes); G101 (main-key `setItem` rejection on the token owner → `persistFailed`, then the `persistFailed` hook, then the write resolves — order recorded; a throwing hook is counted); read-suspect (every later removal of the four keys suppressed for the record's life, `suppressedRemove++`; sibling: a record without a failed read forwards the removal); **T2 Shape** as `test.each(INVALID_SESSIONS)` (E6) → `shape++`, plus a valid `sessionJson()` row accepted; drain resolves exactly when held forwarded calls settle; `retire` clears `current`/`leaving`/`provisional` and invalidates the handle; `retireLive` retires all three (sibling: a record that is none of them stays live). **PG23/OPG22 options:** with the harness factory, `factory.options[0]` equals exactly `{ storage: record.view, storageKey: STORAGE_KEY, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true }` (`toStrictEqual` on keys and values, `storage` by identity) — this is what the **host** passed; the same for `newDeadClient`. Installed SDK: `signOut` on a record with empty storage leaves `shape` and `read` unchanged. Red command with stubs; failures at the assertions.
- [ ] **4.2 Implement** `views.ts`; in `index.ts`, `core.onDispose(() => retireLive(core))`.
- [ ] **4.3 Mutations** (file `views.test.ts`): (a) in `newRecord`, pass `autoRefreshToken: true` → `-t 'PG23'` red; (b) omit `skipAutoInitialize` → `-t 'PG23'` red; (c) skip the G88 liveness recheck (resolve the bytes even when retired) → `-t 'G88'` red; (d) `retireLive` skips `current` → `-t 'retireLive'` red.
- [ ] **4.4 Green.** Checks pass. Commit: `TAW-57: storage views and retirement`.

## Task 5 — Cleanup queue (§3.4, §3.9 queue part)

**Files:** create `src/features/auth/host/cleanup.ts`, `src/__tests__/auth/host/cleanup.test.ts`; extend `index.ts` with internal wiring and `core.onDispose(() => queue.onDispose())` (no public `cleanup` yet; Task 7 adds it).

```ts
export function createCleanupQueue(deps: { core: HostCore; raw: StorageAdapter; storageKey: string; clock: Clock }): CleanupQueueApi;
```

Rules (literal from §3.4):
- `enqueue(tag, outcomeId)`: `seq = ++core.nextSeq`; **`createdAt = clock.now()`, `deadlineAt = createdAt + 15_000`, stored in the request record at creation (PG21)**; build the frozen request (`result` from a deferred); **stage** attachment with `core.stageAttach` (no notification); arm `clock.setTimeout(deadline, max(0, deadlineAt - clock.now()))` and keep the handle in the queue's timer map; on any throw run the undo, clear the timer, and rethrow (definite refusal: no native call, no registered request, no delivery); then swap the tail (`run = tail.then(physicalRun).then(observed => finalize(req, observed))`, `tail = run.then(noop, noop)`; the ordinary request's queue position is released when `finalize` returns); then `core.commitAttach(seq)` delivers the attachment (PG8). The late-completion rule compares with the stored `deadlineAt`.
- `reserve(tag, outcomeId)`: `seq = ++core.nextSeq`; `createdAt = clock.now()`, `deadlineAt = createdAt + 15_000`; create one deferred `result`, one barrier `B`; `prev = tail; tail = B.promise`; return the frozen `Reservation` carrying the single frozen `request`, the binding and the absolute deadline (PG7, PG13). Never throws.
- `runReserved(res, drain, onRegistered)`: stage attachment and arm the timer for the **remaining** time `max(0, res.deadlineAt - clock.now())` (throw = refusal; undo staged attach; the reservation stays valid for `fallback`); then `core.commitAttach(seq, onRegistered)` (registration state installed → `onRegistered()` → delivery); then **exactly:** `await prev` → `observed = await physicalRun()` → `await drain` (if any) → `finalize(res, observed)`.
- **One finalizer (PG15, SA6, SB4).** `finalize(r, observed, opts?)` is the only place a run's result is resolved and its queue position released; it is called once per run, after that run's required waits (listed per path). Steps: (1) if `stopped()`: resolve `incomplete`, release the queue position, publish nothing, return; (2) if `clock.now() >= r.deadlineAt` and this request's deadline has not been published and `opts.noDeadline` is not set: publish the deadline (`incomplete`) as its own round, then recheck `stopped()` — if stopped, resolve `incomplete`, release, publish nothing more, return; (3) resolve `observed`, release the queue position, publish the completion. So a run whose final read was held across `dispose()` resolves `incomplete`, never `clean`, and a subscriber that disposes during the overdue-deadline round prevents the completion. Per path: **ordinary `enqueue`:** `physicalRun` → `finalize(req, observed)`; **`runReserved`:** as above; **`fallback`:** `await prev` → `await drain` → `directRun` → `finalize(res, 'incomplete', { noDeadline: true })` (its deadline-type `incomplete` was already published at creation, so no second deadline); **`settleDisposed`:** `await prev` → `await drain` → resolve `incomplete` and release the barrier **without** calling `finalize` (it has no attachment and publishes nothing).
- `fallback(res, drain, onRegistered)`: `core.commitFallback({ seq, tag, outcomeId }, onRegistered)` (one infallible commit: attachment + immediate `incomplete`; PG14); then **exactly:** `await prev` → `await drain` → `directRun` → `finalize(res, 'incomplete', { noDeadline: true })`. **`directRun` (PG18):** submits the four `removeItem` then four `getItem` calls to the raw adapter **synchronously one after another without awaiting between them** (the adapter's own FIFO executes them one at a time), attaching a rejection observer to each returned promise and collecting it; a synchronous throw stops further submission; it then awaits `Promise.allSettled` of every collected promise before resolving. If `drain` never settles, nothing resolves (R9).
- `settleDisposed(res, drain)` (PG15): no timer, no attachment, no publication, no adapter call; **exactly:** `await prev` → `await drain` → `res.resolve('incomplete')` → `res.releaseBarrier()` (no `finalize`).
- **One stop predicate (PG2):** `stopped()` = `core.disposed`, checked immediately before **every** adapter submission in `physicalRun` and `directRun` and before every publication; it is the only disposal check in the run paths, so one mutation disables it completely.
- **Disposal between notifications (PG15):** every publication path rechecks `stopped()` before each commit; after disposal no further publication is made (the late-completion rule publishes the deadline, and if a subscriber disposed the host during that delivery, the completion is not published), while the physical `result` and the barrier still settle as §3.9 requires.
- Deadline handler and the late-completion rule (two separate notifications, deadline first) call `core.publish`; the deadline handler removes its timer from the map.
- `onDispose()`: clears **every** armed request deadline timer (`clock.clearTimeout` for each map entry, map emptied); a run in progress stops submitting further calls (via `stopped()`), waits for those already forwarded (and `drain` for a reserved finish run), resolves `incomplete`, releases its place; a request whose turn comes after disposal resolves `incomplete` with zero adapter calls (still awaiting `drain` first for a finish run).

- [ ] **5.1 Red.** `cleanup.test.ts` with `createAdapterProbe(createSecureStorage(native.store))` and a real `HostCore`; run counts are asserted on the probe log (four `removeItem`, four `getItem` per run; E10); completions are awaited through `result` (E2): **Direct fixture (SB1):** the queue tests build a real `createHostCore` and `createCleanupQueue` and register `core.onDispose(queue.onDispose)` themselves, so `core.dispose()` in these tests reaches the queue exactly as the composed host does.
  - four-key run with orphan chunks in both banks → `clean`; delete rejection then `null` read → `incomplete` (paired: the same run without the rejection → `clean`); a write forwarded before retirement settles before the deletes;
  - **G91/PG8** (`test.each` over the two faults, each paired with an accepted `enqueue` on the same core afterwards): `throwOnNextSetTimeout()` and `jest.spyOn(core, 'stageAttach')` throwing → synchronous refusal, zero adapter calls, no request registered, previous outcome object `toBe` unchanged, tail unchanged, no notification, `clock.pending()` unchanged;
  - a held run publishes `incomplete` exactly at `D_clean` (advance 14 999 → no publication; +1 → publication); a completion processed after `D_clean` with timers delayed → two notifications, deadline first;
  - **PG21:** `jest.spyOn(core, 'stageAttach')` wrapping the original and advancing the clock by 3 000 ms (elapsed time between creation and arming) → `incomplete` published at `createdAt + 15 000` (advance 11 999 → none; +1 → published), not at `+18 000`; and a completion processed at `≥ deadlineAt` with timers delayed publishes the deadline first;
  - T5 queue cases (both timeouts, older clean ignored, own-deadline replacement, strict creation order);
  - **PG10/T5 overlap with the real queue and a real `HostCore` in `signedOut` with `mustClean` clear:** request 1 created, request 2 created; 2's deadline publishes `incomplete`; then 1 completes clean → obligation kept, `canAdmit()` false; then 2 completes clean → cleared, `canAdmit()` true. **Obsolete deadline, delivered explicitly:** with 2's clean published, keep `const before = core.snapshot()` and call `core.publish(1, 'deadline', 'incomplete')` (the same entry 1's timer handler calls, so the test does not depend on whether 1's timer was cleared) → `core.snapshot()` is `toBe(before)`, `canAdmit()` still true, no subscriber call; positive sibling in the same test: `core.publish(3, 'deadline', 'incomplete')` for a newer registered request 3 → a new snapshot with `obligation: 'incomplete'` and `canAdmit()` false;
  - reservation identity (PG7, SA8, SB7): capture the real reservation with `jest.spyOn(queue, 'reserve')` (its returned `Reservation`), drive `finishSignOut` through the real sign-out module (Task 7 fixture) or, in this task, through a direct `reserve` call; assert the handle returned to the caller `===` `reservation.request` and `handle.result === reservation.request.result`, then observe that this same promise settles; compare the published outcome's `request.seq`/`request.tag` separately (projection; `settleDisposed` publishes nothing). **Wait proofs, two separate cases:** (a) release `prev` only → `result` still pending, then release `drain` → settles; (b) release `drain` only → still pending, then release `prev` → settles. **Fallback disposal `[mutation-red]`:** dispose while a fallback call is still held → `result` and the barrier stay pending while it is held (asserted with a later sentinel `enqueue` that has made zero adapter calls), then settle `incomplete`, and the final snapshot is `toBe` the one captured before disposal; same-test live sibling without disposal → its completion is published (a new snapshot round).
  - fallback: barrier installed synchronously, starts after `prev` and `drain`, `incomplete` published at once, `result` and barrier pending until every submitted call settled; `probe.throwSyncNext` on the first fallback call after drain → `incomplete`, barrier released, a following `enqueue` runs and verifies `clean` (G100, G108 ii);
  - **PG18 (queue level; `enqueue` is the Retry stand-in):** with the first fallback `removeItem` held at the native store (await `arrived`) and the second throwing synchronously → the throw is observed while the first is still held (probe log length 2, no third entry after `settle()`), and an `enqueue` request created meanwhile has made zero adapter calls; after release the fallback resolves `incomplete` and the `enqueue` request then runs its four deletes and four reads and resolves `clean`. The public-Retry form of this schedule is in Task 7;
  - `settleDisposed`: with `prev` and `drain` held → pending; after both settle → `incomplete`, barrier released, zero adapter calls, zero timers armed, no publication (sibling: the same reservation through `runReserved` arms one timer and publishes);
  - `onDispose` cases (G110 queue part): with a first delete held and a second request queued → after release zero further adapter calls, both `incomplete`, the second with zero calls; **timers:** with two held requests armed, `clock.pending()` 2 → after `core.dispose()` 0, and advancing past `D_clean` publishes nothing;
  - **PG13:** a reserved request whose `retired`-hook stand-in advances the clock by 10 s before `runReserved` → `incomplete` published 5 s later (at `deadlineAt`), and a completion processed after `deadlineAt` publishes the deadline first;
  - **PG15 `[mutation-red]` (SA7):** hold the final `getItem` of a run, advance past `deadlineAt` with `delayTimers(true)`, release the read so the completion is processed late; the deadline subscriber records that the deadline round for this `seq` occurred (`subs.rounds` contains the `incomplete` deadline publication — asserted first), captures `snapshot()` and calls `dispose()` → after settlement: `result` resolves `incomplete`, barrier released, `snapshot()` is `toBe` the captured snapshot (no completion committed); same-test live sibling without `dispose()` → two rounds (deadline then completion) with the completion's own result; run both for an ordinary `enqueue` and a reserved `runReserved`. **Held final read `[mutation-red]` (SB6):** four deletes and three reads succeed, the fourth `getItem` held (await its `arrived`), and while it is held assert `result` is still pending and the queue position is still held (a later sentinel `enqueue` has made zero adapter calls); then `dispose()`, read released returning `null` → `incomplete` (not `clean`), zero adapter calls after disposal, barrier released; sibling without `dispose()` → `clean`; same for `runReserved`. Separate mutations: (i) step (2) uses the observed verdict instead of `incomplete` → the held-final-read case fails; (ii) step (4) recheck removed → the overdue-disposal case fails.
  Red command with stubs.
- [ ] **5.2 Implement** `cleanup.ts` and the `index.ts` wiring.
- [ ] **5.3 Mutations** (file `cleanup.test.ts`): (a) `stopped()` returns `false` → `-t 'G110'` red (adapter calls after disposal); (b) `onDispose` skips clearing the timer map → `-t 'G110'` timers row red; (c) compute `deadlineAt` at arming time in `enqueue` → `-t 'PG21'` red; (d) in `core.publish`, let a deadline publish when `n <= published` → `-t 'PG10'` red (snapshot changes); (e) omit the undo on a staging/arming throw → `-t 'G91'` red; (f) in `directRun`, await each call before submitting the next → `-t 'PG18'` red. (PG15/SB1) (f) `finalize` step (1) resolves `observed` instead of `incomplete` → the held-final-read case fails; (g) `finalize` step (2) omits the post-round `stopped()` recheck → the overdue-disposal case fails; (h) `fallback` calls `finalize` without `noDeadline` → a second deadline round appears and the fallback case's round count fails; (i) `settleDisposed` awaits only `drain` (not `prev`) → wait-proof case (b) fails.
- [ ] **5.4 Green.** Checks pass. Commit: `TAW-57: cleanup queue`.

## Task 6 — Start-up and restart (§3.6, §3.7)

**Files:** create `src/features/auth/host/startup.ts`, `src/__tests__/auth/host/startup.test.ts`, `src/__tests__/auth/host/restart.test.ts`; extend `index.ts` and `AuthHost` with `start` and `restart`; add `toSignedIn()` to `testHost.ts`.

```ts
export function createStartup(deps: { core: HostCore; queue: CleanupQueueApi; marker: Marker; raw: StorageAdapter; storageKey: string; clock: Clock;
  newRecord: () => ClientRecord; newDeadClient: () => AuthClient }): { start(): null | undefined; restart(): undefined | Promise<void> };
```

`start()`: guard first (PG20) — `disposed`, `inTransition`, or already started → `null`; otherwise accepted, returns `undefined`. `restart()` (G116, PG16), checked in this order: **`disposed` or `inTransition` → `undefined`, nothing changes (PG20)**; called during a delivery round → deferred, returns a `Promise<void>`; a live restart flight exists (its generation in `starting`/`cleaning`) → joins it, returns that flight's `Promise<void>`; `state !== 'startFailed'` → returns `undefined`, nothing changes; otherwise starts a new flight and returns its `Promise<void>`. Every returned promise resolves when its generation reaches a decision and never rejects.

Implementation notes (literal from §3.6): one async continuation per generation; `check()` = `!disposed && gen === startGen && state ∈ {starting, cleaning} && clock.now() < D_start`, called **before every native submission and after every await and every commit that notifies** (G115); arm the `D_start` timer inside the start transition and the `D_marker` timer immediately before `classify` (arming failure → `startFailed` + Retry, nothing submitted; G111). **Recording is tracked explicitly (PG17):** at submission, `const settled = marker.classify(); const recorded = settled.then(record)` where `record(c)` updates `core.pinned` and `core.mustNormalize` for every settled result, whatever the generation or cutoff; `recorded` is added to the start-up module's `recordings` set (removed when it settles); the continuation awaits `recorded` (never `settled`) before its authority `check()`, and **every successor's pre-wait is `await marker.idle(); await Promise.all([...recordings]); await queue.tail()`**, so it proceeds only after every earlier classification has been recorded, even when the marker's `classify` resolves later than its queue slot; the classification result **authorizes** work only if `clock.now() < D_marker` and `check()` passes; `pinned` moves only up and is published only by the current generation after its pre-wait and before cleanup/normalization/adoption (G94, G99, G112: published as text or `null`); step 3 decision table; step 4 ordered conditions incl. `lastMain`, `mustClean` and obligation (G89, G118) — the obligation and `mustClean` are rechecked **at the hand-off**, after `initialize()` settles; the start-up record is registered as `core.provisional` from construction until hand-off or retirement, so `dispose()` retires it synchronously (PG15); step 5 sets `core.mustClean` synchronously before any await (G119); revocation through `newDeadClient()`, not awaited, rejection caught; step 6 deadline; step 7 single-flight rule with successor outcome and `superseded` predecessor; `restart` called during a round is deferred via `core.defer`.

- [ ] **6.1 Red — `startup.test.ts`** (PG2: every case that needs the composed host to reach a hold, a publication or an issued handle is `[mutation-red]`; only cases that assert on the stubbed entry points' return values run red against stubs) (composed host from `createTestHost`, installed SDK factory, probe adapter, File double, clock), each refusal paired per Checks: every T7 case (adoption with `adopted` hook once; rejected pre-read; `initialize` read failure; bytes malformed between pre-read and `initialize`; G89; G90 with delayed timer; residue verified; residue removal failure → `incomplete`; non-verified leftover → one `POST /logout` request via the dead client, no refresh; pending classification → intact, then `verified-v1` Retry adopts, then run value Retry normalizes; G83 unreadable with run value; O-12 absent → no write, `startupMarker === null`, `canAdmit()` true; each run value normalizes; G99; G94; rewrite rejected after changing bytes / timing out / mismatch; `mustNormalize` blocks the verified path; `initialize` stalling; result after `D_start` with delayed timer; `enqueue` synchronous refusal → `startFailed` at once; no storage call between construction and `initialize`; pinning visible in a subscriber before the cleanup request is created); **T5 start-up case** (start-up cleanup deadline `incomplete` then clean before `D_start` → `signedOut`, `canAdmit()` true; the overlapping older-clean and obsolete-deadline cases are in Task 5, PG10); **T2 pre-read** as `test.each(INVALID_SESSIONS)` → cleaning path (E6); **T9 host level (G96):** `failGetFile(1)` on the first `classify` → `startFailed`, zero native secure-store calls, marker bytes unchanged, then `restart()` with the factory working classifies normally; T15; T20 (composed Retry form); T21; T22 G120 (proxy-user bytes → zero `GET /user`, no handle); T10 G87 (pre-hand-off retirement by deadline, generation change, `initialize` read failure → `ownerHandle()` null throughout, no listener call).
  - **PG20 guarded `start`:** on a fresh host, a `postOutcome` Proxy input whose `ownKeys` trap calls `host.start()` → the nested call returns `null`; afterwards `state` unchanged, `file.calls` all 0, probe log empty; positive sibling: `host.start()` after the outer call returns `undefined` and submits `classify` (`file.calls.getFile === 1`).
  - **PG22 — T20 variant at `createStartup` level** (real `HostCore`, real queue over the probe adapter, real views and SDK factory, File double): generation A with `classify` held past `D_marker` → `startFailed`; a synthetic predecessor request is attached to A through the real core (`seq = ++core.nextSeq`, `core.stageAttach({ seq, tag: { kind: 'startup' }, outcomeId: A })`, `core.commitAttach(seq)`); A's classify is released (`verified-v1`, recorded); `restart()` → B classifies `verified-v1`, pre-read valid, and B's start-up client's `initialize()` is held on its main-key native `get` (await `arrived`); while it is held, `core.publish(seq, 'deadline', 'incomplete')` (predecessor publication, routed to `head(A) === B`) → then release → the client record is retired (`record.retired` true, its view dead), no handle was issued (`ownerHandle()` null in every recorded round), `mustClean` set, state `cleaning`, and a `{ kind: 'startup' }` request is attached to B; positive sibling in the same test file's paired case: the identical schedule without the publication → hand-off, `ownerHandle()` non-null, `state === 'signedIn'`.
- [ ] **6.2 Red — `restart.test.ts`** (`[mutation-red]` for the lineage schedules, PG2): T8 (a)–(d) and G104 through a subscriber; return shapes (PG16: `undefined` in `signedOut`, `signedIn`, `signingOut` and in `starting` when no restart flight is live (initial `start()` generation); a `Promise<void>` that resolves when a live restart flight is joined; deferred during a round; accepted from `startFailed`) — the only return-shape table (E5); **PG20 guarded `restart`:** in `startFailed`, a `postOutcome` Proxy input whose trap calls `host.restart()` → nested returns `undefined`, no successor outcome posted, `startGen` unchanged, zero File calls; sibling: a normal `restart()` afterwards returns a `Promise<void>` and posts the successor; **PG17:** generation A's classification held past `D_marker`; Retry starts B; A's read then returns `signed-out-unconfirmed-v1`; the test's marker wraps the real `createMarker` so that `classify()` fulfils one macrotask **after** its queue slot settled (`m.classify().then(async c => { await new Promise(r => setImmediate(r)); return c; })`) and records, on each `classify` submission, `{ pinned: core.pinned, mustNormalize: core.mustNormalize }` (the test uses `createStartup` with a real `HostCore` so these fields are visible) → at B's submission the record shows `pinned` `{ value: 'signed-out-unconfirmed-v1' }` and `mustNormalize === true` (A recorded before B submits); B's own read returns `signed-out-v1` (different bytes) → B still publishes `signed-out-unconfirmed-v1` as `startupMarker` before enqueueing, takes the cleaning path and normalizes.
  Red command: `npm test -- --waitForUnhandledRejections src/__tests__/auth/host/startup.test.ts src/__tests__/auth/host/restart.test.ts` with stubs.
- [ ] **6.3 Implement** `startup.ts`, the `index.ts` members and `toSignedIn()`.
- [ ] **6.4 Mutations:** (a) remove the `inTransition` check from `start` → `startup.test.ts -t 'PG20'` red; (b) remove it from `restart` → `restart.test.ts -t 'PG20'` red; (c) drop `Promise.all([...recordings])` from the pre-wait → `restart.test.ts -t 'PG17'` red; (d) remove the hand-off obligation recheck → `startup.test.ts -t 'PG22'` red; (e) set `mustClean` after the snapshot read's await instead of before → `startup.test.ts -t 'T21'` red.
- [ ] **6.5 Green.** Checks pass. Commit: `TAW-57: start-up and restart`.

## Task 7 — Sign-out primitives and public cleanup (§3.8)

**Files:** create `src/features/auth/host/signOut.ts`, `src/__tests__/auth/host/signOut.test.ts`; extend `index.ts` and `AuthHost` with `beginSignOut`, `failedSince`, `finishSignOut`, `cleanup` (completing §3.12); add `toSigningOut()` to `testHost.ts`.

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
- `finishSignOut(ticket)`: unknown ticket → a frozen request whose `result` resolves `incomplete`, nothing submitted; cached → the cached request (also from inside the `retired` hook); otherwise, if disposed or `inTransition` → the same refusal request (nothing submitted, no reservation); else `res = queue.reserve({ kind: 'signout', run: signOutRunId }, signOutRunId)`; cache `res.request`; `finishRegistering = true`; `retire(core, leaving)` (hooks may re-enter and receive the cached request); (after `dispose()`, a call with this already-cached ticket returns the cached request per O-13; tested in 7.1 together with an uncached ticket after `dispose()` → refusal request, zero submissions) **if `core.disposed` now (a `retired` hook disposed the host, PG15): `finishRegistering = false; queue.settleDisposed(res, record.drain)` and return `res.request` — no timer, no attachment, no submission; the cached request settles `incomplete` after `prev` and the drain**; otherwise `const done = () => { core.finishRegistering = false; }`; `try { queue.runReserved(res, record.drain, done) } catch { queue.fallback(res, record.drain, done) }`; return `res.request`. `finishRegistering` is therefore cleared after the registration state is installed and **before** the committed snapshot is delivered, so a subscriber's Retry from that delivery is accepted and queues behind the reserved barrier (PG14).
- `cleanup(tag)`, in this order (PG9, PG12): (1) **before reading anything from `tag`**, refuse (throw `TypeError`) if disposed, if `inTransition` (nested), if `state !== 'signingOut'`, if no finish request is cached, or if `finishRegistering`; (2) set `inTransition = true` (restoring the previous value in `finally`) and read `tag.kind`/`tag.run` only via `Object.getOwnPropertyDescriptor`, requiring own data descriptors; refuse if inspection throws, if `kind`'s value is not exactly `'signout'`, or if `run`'s value is not a string equal to `signOutRunId`; (3) `queue.enqueue({ kind: 'signout', run: signOutRunId }, signOutRunId)`.

- [ ] **7.1 Red.** Every T12 case (refusals paired with an accepted sibling per Checks); T3 public refusals as one `test.each` hostile-tag table (E5) with an accepted `{ kind: 'signout', run }` row: outside `signingOut`; before `finishSignOut`; mismatched run; **PG12** `{ kind: 'startup', run: <correct run> }`; accessor `run` returning the right value (getter not invoked); inherited `run`; Proxy tag whose traps call `cleanup`/`beginSignOut` (nested calls refused, outer refused) — each refused synchronously with zero adapter submissions; **Proxy re-entry at step (1):** a Proxy tag whose `getOwnPropertyDescriptor` trap re-enters `cleanup` with the same Proxy on its **first** invocation only → the nested call throws `TypeError` at step (1), the trap ran exactly once (the outer inspection), and a plain valid tag is accepted afterwards; T19 G117 (re-entrant `finishSignOut` from the `retired` hook returns `===` the request later returned by the outer call; exactly four deletes and four reads on the probe log); **T22 G121 / PG14 matrix** as one `test.each` over registration path (normal, fallback) × caller (`retired` hook while `finishRegistering`; subscriber during the finish registration delivery; after `finishSignOut` returns) → refused, accepted, accepted; every accepted row asserts its adapter calls start only after the finish request's barrier releases (E5); public-entry boundaries (PG9: `finishSignOut` on a disposed host → refusal request, zero adapter calls; an issued, **uncached** ticket passed to `finishSignOut` from inside a `postOutcome` descriptor trap (guard set) → refusal request, no reservation, zero adapter calls, and a later normal `finishSignOut` with the same ticket proceeds to `clean`); **PG18 public Retry:** with `_enqueue` arming forced to throw (fallback path), the first fallback `removeItem` held at the native store (await `arrived`) and the second throwing synchronously → after `finishSignOut` returns, `host.cleanup({ kind: 'signout', run })` is accepted and, until release, the probe log holds exactly the fallback's two entries (zero Retry adapter calls, checked after `settle()`); after release the fallback resolves `incomplete`, then the Retry runs four deletes and four reads and resolves `clean`; **PG15 dispose from the `retired` hook:** a `retired` hook that calls `host.dispose()` during `finishSignOut`, with a leaving write held (drain pending) → `finishSignOut` returns the cached request (`===` a re-entrant call's), `clock.pending()` unchanged (no timer armed), no outcome attachment committed (the last snapshot's `request` is unchanged), zero adapter calls by the queue; after the held write is released, `result` resolves `incomplete`; positive sibling: the same schedule with a non-disposing hook arms one timer, attaches the request and resolves `clean`; G106 `beginSignOut` input validation (shares the Task 3 hostile-input table, E5); G103 throwing `signOutAccepted`/`retired` hooks. G97 through the public API is covered once, in Task 8.3 (E5). Red command with stubs. **O-13 (PG25):** after `dispose()`: `finishSignOut` with the already-cached ticket returns `===` the cached request and makes zero adapter calls, reservations or timer arming; `finishSignOut` with an issued but uncached ticket returns a refusal request resolving `incomplete` (SA10, SB9: these cases build a real `createHostCore` + `createCleanupQueue` retained by the test and call the real `createSignOut({ core, queue })` directly; with spies on `queue.reserve`, `core.stageAttach`, `core.commitFallback` assert zero calls, `queue.tail()` `toBe` the tail captured before, `core.nextSeq` unchanged, `snapshot()` `toBe` the previous snapshot, `clock.pending()` unchanged and zero adapter submissions — for both the disposed host and a live host inside an `inTransition` trap); the older disposed-host refusal test in this task uses an **uncached** ticket (SA9); `snapshot()` returns the last committed snapshot (`toBe` the snapshot read just before `dispose()`), `ownerHandle()` null, `canAdmit()` false, `failedSince(ticket, 'read')` answers from the final counters (SB10): capture the leaving record's `drain` through a `retired` lifecycle spy; with a main-key read forwarded by the leaving client held across `dispose()`, assert `failedSince(ticket, 'read') === false` while it is held; reject the read, await its settlement and the captured `drain`, then assert `true` on the same ticket; `postOutcome` throws, `cleanup` throws, `start()`/`beginSignOut` return null, `restart()` returns `undefined` (each with an accepted sibling on a live host set up so the operation can succeed: `restart()` from `startFailed`, `cleanup` Retry after finish registration, `start()` on a fresh host, `beginSignOut` from `signedIn`, SA10). The O-13 cases are `[mutation-red]` (they need issued tickets from the working `toSigningOut()`). **SB8:** a cached ticket passed to `finishSignOut` from inside a live `inTransition` trap returns `===` the cached request with zero new reservations, attachments, timers or submissions (sibling: the same call outside the trap returns the same object).
- [ ] **7.2 Implement** `signOut.ts`, the `index.ts` members and `toSigningOut()`.
- [ ] **7.3 Mutations** (file `signOut.test.ts`): (a) drop the `kind === 'signout'` check → `-t 'PG12'` red; (b) remove the `inTransition` check from `cleanup` step (1) → `-t 'Proxy re-entry'` red (trap runs twice); (c) remove the `finishRegistering` check → `-t 'G121'` (`retired`-hook rows) red; (d) read `tag.run` directly instead of through the descriptor → `-t 'T3'` (accessor row) red; (e) remove the post-retire `core.disposed` check in `finishSignOut` → `-t 'PG15'` red (timer armed, attachment committed); (f) clear `finishRegistering` after delivery instead of in `onRegistered` → `-t 'PG14'` (subscriber rows) red. (O-13/SB1) (k) move the cache lookup after the `disposed`/`inTransition` check → the cached-after-dispose and cached-in-trap cases fail; (l) let the uncached path call `queue.reserve` before the guard → the uncached-refusal case fails (`reserve` spy count); (m) `failedSince` reads the record's counters before drain only (snapshot at dispose) → the SB10 case fails.
- [ ] **7.4 Green.** Checks pass. Commit: `TAW-57: sign-out primitives`.

## Task 8 — Installed-SDK isolation, disposal and re-entry (§3.9, §4)

**Files:** create `src/__tests__/auth/host/isolation.test.ts`, `src/__tests__/auth/host/disposal.test.ts`, `src/__tests__/auth/host/reentry.test.ts`, all built on `createTestHost` (E4, E9: the shared builder replaces per-file wiring, so the three files stay separate without duplicating setup). No new source module; fixes found here go into the module that owns them, and the Checks rerun.

- [ ] **8.1 Red/green — `isolation.test.ts` (installed SDK, composed host):** sessions use the real-clock helpers (E3); every permanent refresh failure is `invalidGrant()` (E1). T4 (a) c1 = the leaving client of `toSigningOut()`; **then, before any refresh, remove the four session keys through the raw adapter and verify the store is empty (`assertClean()`), so the SDK's pre-fetch snapshot is `null` (spec T4(a) "store empty"; with a non-null pre-fetch snapshot the installed SDK discards the response after the dead view's `null` re-read and never calls `setItem`, GoTrueClient.js 4241–4273; PG23)**; `c1.refreshSession({ refresh_token: 'rt-1' })` with the token request held by `factory.hold` (await `arrived`); `finishSignOut` retires c1 and its cleanup resolves `clean` (store empty); a different session is written through the raw adapter; `spy = spyOnView(factory.options[c1Index].storage)`, `mark = probe.mark()`; release with `tokenResponse()` and await the refresh → **first** assert `spy.calls` contains `{ op: 'setItem', key: STORAGE_KEY }` (the SDK's write attempt reached the dead view, PG23), **then** `probe.since(mark)` is empty and the stored session is byte-identical; (b) permanent refresh failure (`invalidGrant()`); (c) late `signOut` `_removeSession`; each with the later stored session byte-identical and no adapter call from c1 after retirement. (d) on its separate schedule: held forwarded read, cleanup waiting, release → no session, then clean. T6: session with `expires_at: inRefreshMargin()`, `refreshSession()` held at the token request (await `arrived`), `native.rejectNext` armed on the next main-key `get` (the SDK's post-refresh re-read), release with `invalidGrant()` → the refresh request was sent, the view answered the re-read `null`, `suppressedRemove > 0`, session unchanged; **interleaving between the main and auxiliary removals (PG26), exact schedule:** wrap c's view with `spyOnView`; `g = spy.gate(c => c.op === 'getItem' && c.key === STORAGE_KEY + '-flows-code-verifier')` (the SDK's PKCE verifier-index read, `getPKCEFlowIndex` in `removeAllPKCEVerifiers`, issued by `_removeSession` after its main-key removal attempt; installed `lib/helpers.js` 305, 312–313, 394–401; GoTrueClient.js 4421–4438); trigger the removal; `await g.settled` (the adapter read has completed; delivery to the SDK is paused at the view); start `p = c.getSession()` **without awaiting it**; wait until `spy.calls` records its successful main-key `getItem`; then `g.release()` and `await Promise.all([removal, p])`; assert the order main-key `removeItem` (suppressed) → verifier `getItem` settled → `getSession` main-key `getItem` → verifier delivery → auxiliary `removeItem` attempts, and that **zero** `removeItem` calls were forwarded to the adapter (`probe.since(mark)` has no `removeItem`); `[mutation-red]` with the mutation "`readSuspect` cleared on a successful main-key read" → zero-forwarded-deletes fails; control: `expires_at: expiredAt()`, `invalidGrant()`, no read fault → removal forwarded, keys removed (the positive sibling).
- [ ] **8.2 Red/green — `disposal.test.ts`:** **PG15** `dispose()` while the start-up client's `initialize()` is held → the provisional record is retired synchronously (dead view; when `initialize` is released its storage calls reach no adapter), no hand-off, no handle; **PG15/OPG21 adopted owner:** `toSignedIn()` then `dispose()` → the `retired` hook ran once for `current`, `ownerHandle()` null, `isOwner(old)` false, no ownership-loss listener ran, and the adopted client's later `getSession()` makes zero adapter calls (sibling: before `dispose()` the same `getSession()` reaches the adapter); **unretired leaving:** `toSigningOut()` (no `finishSignOut`) then `dispose()` → `leaving` retired (hook once), the leaving client's later `signOut()` makes zero adapter calls, and a later `finishSignOut(ticket)` returns the refusal request; **timers:** a cleanup held with its deadline armed → `clock.pending()` drops to 0 at `dispose()`; T11 (G110 multi-call run and queued request; listeners removed; continuations silent; held write still settles `marker.idle()` and `result`); T18 G110 (dispose before the finish request's first delete with a leaving write held → no adapter call after disposal; `incomplete` only after the held write settles); T18 G115 (a subscriber disposing the host from the pinned-marker notification → zero further native calls: no pre-read, no snapshot read, no cleanup; sibling: without the dispose the pre-read happens).
- [ ] **8.3 Red/green — `reentry.test.ts`:** T10 on sign-out acceptance (hook order, `isOwner(old)` false inside, re-entrant `beginSignOut`/`postOutcome`/`cleanup` refused, throwing listener, single notification shows the outcome); **G97 (the single case, E5):** two subscribers where the first throws during the `beginSignOut` notification → the second receives the `signingOut` snapshot, the returned ticket's `failedSince` works and `finishSignOut` completes `clean`; **T16/T18 restart deferral (one test, E5):** two subscribers, the first calls `restart()` on `startFailed`, the second reads `snapshot()` → `startFailed`, the next round delivers `starting` to both in order; T18 (nested `beginSignOut` refused during a `signedIn` round — sibling: the same call after the round returns a ticket; Proxy input; accessor tags; `finishSignOut` with an accessor tag completes with the host-built tag); T19 (the line `const typed: { restart(): void | Promise<void> } = host;` in the test file so `tsc --noEmit` checks the TAW-9 delegate shape — return shapes are asserted once, in `restart.test.ts`; deferred dispose).
- [ ] **8.4 Mutations (PG2)**, each recorded red then restored per the protocol: T4 — make the dead view forward calls (`views.ts`: skip the `retired` check in `setItem`/`removeItem`/`getItem`) → `isolation.test.ts -t 'T4'` red; T4(d) — skip the liveness recheck on read settlement → `-t 'T4 (d)'` red; T6 — skip the `readSuspect` suppression → `-t 'T6'` red; **T11/G110 — make `stopped()` in `cleanup.ts` return `false`** (the one disposal check of the run paths, so the mutation is not masked) → `disposal.test.ts -t 'G110'` red; **dispose teardown — remove `core.onDispose(() => retireLive(core))` from `index.ts`** → `disposal.test.ts -t 'adopted owner'` and `-t 'unretired leaving'` red; **timer teardown — make `queue.onDispose` skip clearing timers** → `disposal.test.ts -t 'timers'` red; T18 G115 — skip the post-notification `check()` in start-up → `disposal.test.ts -t 'G115'` red; **in-round `beginSignOut` refusal — remove the `inRound()` check from `beginSignOut`** → `reentry.test.ts -t 'T18'` red.
- [ ] **8.5 Green.** Checks pass. Commit: `TAW-57: isolation, disposal and re-entry tests`.

## Task 9 — No app change and final evidence (T14, T17)

**Files:** create `src/__tests__/auth/host/noAppChange.test.ts` and fixtures under `src/__tests__/auth/host/fixtures/`, one per supported import form, each targeting `src/features/auth/host/index.ts` through a relative path or the `@/` alias and each starting with `/* eslint-disable */` (parse-only inputs): `sideEffect.fixture.ts` (`import '…'`), `named.fixture.ts` (`import { createAuthHost } from '…'`), `typeOnly.fixture.ts` (`import type { AuthHost } from '…'`, the type exported since Task 3), `importType.fixture.ts` (`type H = typeof import('…')`), `importEquals.fixture.ts` (`import host = require('…')`), `reexport.fixture.ts` (`export { createAuthHost } from '…'`), `reexportAll.fixture.ts` (`export * from '…'`), `nsReexport.fixture.ts` (`export * as host from '…'`), `dynamic.fixture.ts` (`void import('…')`), `require.fixture.ts` (`require('…')`), `alias.fixture.ts` (`import { createAuthHost } from '@/features/auth/host'`), and `clean.fixture.ts` (imports only `react`).

- [ ] **9.1 Red.** `noAppChange.test.ts` defines `findHostImports(files)`: parse each file with `ts.createSourceFile` and walk the whole AST, collecting module specifiers from `ImportDeclaration`, `ExportDeclaration` (including `export *` and `export * as ns`), `ImportEqualsDeclaration` with an external module reference, **`ImportTypeNode` (`ts.isImportTypeNode`, the string literal of its `argument`) (PG11)**, `CallExpression` whose callee is the `import` keyword, and `CallExpression` whose callee is the identifier `require` with a string-literal argument; resolve each with `ts.resolveModuleName` using the `tsconfig.json` parsed by `ts.parseJsonConfigFileContent` (including the `@/*` alias); report targets under `src/features/auth/host/`. Assert (`test.each` over the fixtures): each bad fixture is reported exactly once; `clean.fixture.ts` is not; and the real tree — every `.ts`/`.tsx` under `src/` except `src/__tests__/` and `src/features/auth/host/` — has zero reports. Red: with `findHostImports` stubbed to return `[]`, the fixture assertions fail.
- [ ] **9.2 Implement** the checker inside the test file. **Mutation:** drop the `ImportTypeNode` branch → `-t 'importType'` red. **9.3 Green.** Checks pass. Commit: `TAW-57: no-app-change import guard`.
- [ ] **9.4 Operator evidence (after the last commit).** From the repository root, with `BASE` from 0.2:
  - `git status --porcelain` is empty (no untracked or modified files, including no leftover from 1.3 or from any mutation);
  - `git diff --name-status --no-renames "$BASE"..HEAD` (PG11): with renames disabled, a rename appears as a `D` of its source and an `A` of its target, so **both sides** are checked; every line must be either `A` with an allowed new path, or `M apps/mobile/src/features/auth/installGuard.ts`; any `D`, any other `M`, and any path outside the allowed list fails;
  - `git show "$BASE:apps/mobile/src/features/auth/installGuard.ts"` equals the first 19 lines of the current file byte-for-byte (`head -n 19`), and the current file only adds lines after them;
  - `git diff --quiet "$BASE"..HEAD -- apps/mobile/src/__tests__/auth/installGuard.test.ts` exits 0 (unchanged, OPG23);
  - the three Checks pass; every test name in 0.3's recorded inventory is present and passes unmodified, and the Jest count equals 0.3's count plus exactly the new tests under `src/__tests__/auth/host/` (no `installGuard.test.ts` delta);
  - record base and final SHAs, every task's red and green output, every mutation's pre-diff, red, green and post-restore diff check, the 1.3 rejection-check output, the 0.1 admission records, and the spec test index below with test names, in the TAW-57 evidence folder.

## Spec test index

| Spec test | File | Task |
|---|---|---|
| T1 | `views.test.ts` | 4 |
| T2 | `views.test.ts` (view, `INVALID_SESSIONS`), `startup.test.ts` (pre-read, same table) | 4, 6 |
| T3 | `cleanup.test.ts` (queue), `signOut.test.ts` (public refusals table, PG12, PG18 public Retry) | 5, 7 |
| T4 | `isolation.test.ts` (view spy observes the dead-view write, PG23) | 8 |
| T5 | `cleanup.test.ts` (queue ordering, overlap with real queue + state core, explicitly delivered obsolete deadline), `startup.test.ts` (own-deadline replacement through `snapshot`/`canAdmit`) | 5, 6 |
| T6 | `views.test.ts` (unit), `isolation.test.ts` (installed SDK, `invalidGrant`, real-clock expiry) | 4, 8 |
| T7 | `startup.test.ts` | 6 |
| T8 | `restart.test.ts` | 6 |
| T9 | `marker.test.ts` (incl. G93, PG24), `startup.test.ts` (G96 host level); existing `installGuard.test.ts` cases unchanged | 2, 6 |
| T10 | `reentry.test.ts`, `startup.test.ts` (G87) | 6, 8 |
| T11 | `disposal.test.ts` (provisional, adopted owner, unretired leaving, timers, G110), `signOut.test.ts` (dispose from the `retired` hook), `cleanup.test.ts` (queue part), `state.test.ts` (teardown hooks) | 3, 5, 7, 8 |
| T12 | `signOut.test.ts` | 7 |
| T13 | `state.test.ts` (conjunct table) | 3 |
| T14 | `noAppChange.test.ts`, 9.4 | 9 |
| T15 | `startup.test.ts` | 6 |
| T16 | `state.test.ts` (unit), `reentry.test.ts` (real restart) | 3, 8 |
| T17 | `--waitForUnhandledRejections` on every recorded run; mechanism check 1.3 | 1–9 |
| T18 | `state.test.ts` (Proxy input), `signOut.test.ts` (Proxy tag), `disposal.test.ts` (G110, G115), `reentry.test.ts` | 3, 7, 8 |
| T19 | `state.test.ts` (deferred dispose), `signOut.test.ts` (G117), `restart.test.ts` (return shapes), `reentry.test.ts` (typed delegate) | 3, 6, 7, 8 |
| T20 | `startup.test.ts` (composed Retry form; `createStartup`-level `initialize` variant, PG22) | 6 |
| T21 | `startup.test.ts` | 6 |
| T22 | `startup.test.ts` (G120), `signOut.test.ts` (G121 matrix) | 6, 7 |

## Acceptance criteria

| Criterion | Evidence |
|---|---|
| H1-AC1 Isolation (storage) | Tasks 1, 4, 5, 7, 8: T1, T3, T4, T6 green |
| H1-AC2 Bounded and recoverable | Tasks 1, 2, 5, 6, 7, 8: T5, T7, T8, T9 (marker recovery and rejection handling), T11, T15, T17, T20, T21 green |
| H1-AC3 Contract H1, H3–H6, H9, H10 (HOST-1 part) unit-tested | Tasks 1–9: T1–T22 green; spec §10 table |
| H1-AC4 No app behaviour change | Tasks 0, 2, 9: baseline, unchanged `installGuard` base lines and unchanged `installGuard.test.ts`, T14, 9.4 |

## Disposition of plan-gate findings

| Finding | Fix | Where |
|---|---|---|
| PG1 | operator admission checkpoints | Task 0.1–0.2 |
| PG2 | red at assertions; full Checks at every commit; Task 9 red and commit | Checks; every task; Task 9 |
| PG3 | T17 via `--waitForUnhandledRejections`, mechanism verified | Checks; Task 1.3 |
| PG4 | marker import path; File double sync/async write controls; `queueWrite` case | Tasks 1, 2.1 |
| PG5 | host-facing adapter probe for synchronous faults | Task 1 (`createAdapterProbe`); Tasks 5.1, 7.1 |
| PG6 | shared contracts in `state.ts` before first use; `newRecord`/`retire` signatures; factory typed against the SDK | Tasks 1, 3, 4 |
| PG7 | typed `Reservation` with one request, resolver and barrier | Tasks 3, 5, 7 |
| PG8 | staged attachment, rollback, delivery after tail swap; forced-attachment test | Tasks 3, 5 |
| PG9 | refusals before reservation; guard through inspection; ticket before notification | Task 7 |
| PG10 | G96 host case; T5 start-up cases; disposal cases on the composed host; index and acceptance mapping | Tasks 6, 8; index; acceptance |
| PG11 | probe committed in an allowed path; compiler-API import graph; base comparison; clean worktree | Tasks 0.4, 9 |
| PG1 (attempt 2) | full Checklist B1 items 1–4; B2 failure persistence; `BASE` recorded once | Task 0.1–0.2 |
| PG2 (attempt 2) | behaviour-neutral stubs; control mutations for guards | Checks; Task 8.4 |
| PG4 (attempt 2) | `jest.isolateModulesAsync` and mock restore | Task 2.1 |
| PG9 (attempt 2) | `cleanup` refuses nested/disposed before reading descriptors; guarded uncached finish; G97 via public API | Tasks 7, 8.3 |
| PG10 (attempt 2) | overlapping-request and obsolete-deadline cases in Task 5 | Tasks 5.1, 6.1; index |
| PG11 (attempt 2) | `BASE` and test inventory recorded once; AST walker with fixtures per form; count delta | Tasks 0.2–0.3, 9 |
| PG12 | `kind` must equal `'signout'` | Task 7 |
| PG13 | reservation carries binding and `deadlineAt`; timer armed for remaining time | Tasks 3, 5 |
| PG14 | infallible `commitFallback`; `finishRegistering` cleared before delivery | Tasks 3, 5, 7 |
| PG15 (attempt 4) | Settlement verdict rechecks `stopped()` after the last awaited call, after drain and after an overdue deadline's delivery; held-final-read and subscriber-disposal tests with siblings and a mutation | Tasks 5.2, 5.1, 7 |
| PG15 | provisional start-up record retired by `dispose`; disposal recheck between publications | Tasks 3, 5, 6, 8 |
| PG16 | restart return order: round → live flight → not `startFailed` → new | Task 6 |
| PG17 | classification recorded privately at submission, before authority checks | Task 6 |
| PG18 | fallback submits without awaiting between calls; throw observed with an earlier call held | Task 5 |
| PG1 (attempt 3) | the complete latest `Approved:` record (`authoringCard`, `implCard`, `spec`, `plan`, `authoringScopeDigest`, `implCriteriaHash`, `figma`) compared field by field on initial dispatch, resume and repair; observed values persisted | Task 0.1 |
| PG2 (attempt 3) | Task 1.1 stubs no longer throw (specific `toThrow` message plus delegate sibling); Task 0.4 red is the `skipAutoInitialize: false` control mutation, or recorded as a smoke test with no red; T11/G110 mutation targets the single `stopped()` predicate so it is not masked; post-restore diff compared with the pre-mutation diff | Checks; Tasks 0.4, 1.1, 5.3, 8.4 |
| OPG20 (attempt 3) | positive sibling in every refusal/zero-call test; listed mutations for the `kind` check, `cleanup` step-1 guard, `finishRegistering`, descriptor checks, in-round `beginSignOut` refusal, each `canAdmit` conjunct, dispose teardown and the Task 8 guards; scoped `-t` runs | Checks; Tasks 2.3, 3.3, 4.3, 5.3, 6.4, 7.3, 8.4, 9.2 |
| PG10 (attempt 3) | obsolete deadline delivered explicitly with `core.publish(1, 'deadline', 'incomplete')` after 2's clean, snapshot `toBe` unchanged and `canAdmit()` true, with a positive newer-request sibling; Task 2 and T9 added to H1-AC2 | Task 5.1; acceptance |
| PG11 (attempt 3) | walker covers `ImportTypeNode`; `importType` and `importEquals` fixtures; `git diff --name-status --no-renames` checks both sides of renames | Task 9.1–9.2, 9.4 |
| PG15 (attempt 3), OPG21 | `dispose()` retires `provisional`, `current` and `leaving` (`retireLive` hook) and clears every request timer (`queue.onDispose`); `finishSignOut` after a disposing `retired` hook uses `settleDisposed` (no register/submit; `incomplete` after drain); tests for adopted owner, unretired leaving, timers and dispose from the hook; mutations | Tasks 3.2, 4.2, 5, 7, 8.2, 8.4 |
| PG17 (attempt 3) | recording promises tracked in `recordings`; continuation awaits `recorded`; successor pre-wait awaits them; test with a late-fulfilling `classify` asserts A recorded before B submits; mutation | Task 6 |
| PG18 (attempt 3) | Task 5 uses `enqueue` as the Retry stand-in; public Retry schedule with zero Retry adapter calls before release in Task 7 | Tasks 5.1, 7.1 |
| PG19, OPG19 | `HostCore` declares `snapshot`, `subscribe`, `ownerHandle`, `isOwner`, `onOwnershipLost`, `canAdmit`, `postOutcome`, `dispose`; `AuthHost` and `AuthHostDeps` exported from `index.ts` in Task 3 and grown in Tasks 6–7; fixture names in the ownership table fixed | Tasks 3, 6, 7, 9; ownership table |
| PG20 | `start`, `restart`, `dispose` (and every public operation) check `disposed`/`inTransition` first; tests from a `postOutcome` inspection trap with positive siblings; mutations | Global constraints; Tasks 3, 6 |
| PG21 | `enqueue` stores `createdAt`/`deadlineAt` at creation and uses it for arming and late completion; elapsed-time test; mutation | Tasks 3, 5 |
| PG22 | `createStartup`-level T20 variant: predecessor publication into the real core while `initialize()` is held → retirement, no handle, cleaning; paired hand-off sibling; mutation | Task 6.1, 6.4; index |
| PG23, OPG22 | host passes `persistSession`, `autoRefreshToken`, `detectSessionInUrl`, `skipAutoInitialize` (typed `HostClientOptions`); factory adds only `url`/`headers`/`fetch`; tests assert the host's options and mutate them; `tokenResponse()` with truthy `expires_in`; T4(a) view spy must observe the SDK write before the adapter check | Tasks 1, 3, 4, 8.1 |
| PG24 | `getFile()` acquired inside each marker operation's error handling (`write` → `submitted: false`, `readAfterWrites` → `absent-or-unreadable`, `classify` → `unreadable`); reacquire tests; mutations | Task 2 |
| OPG23 | appended `installGuard.test.ts` case dropped (G93 isolated probe kept in `marker.test.ts`); file must stay unchanged; count delta adjusted | Global constraints; Tasks 2, 9.4 |
| OPG24 | deferred `postOutcome` validates and deep-copies at call time under the guard; only the commit is deferred; test and mutation | Task 3 |
| OPG25 | `lifecycleErrors` is a live getter on the host; test and mutation | Task 3 |
| E1 | permanent refresh errors only via `invalidGrant()` (HTTP 400 `invalid_grant`), never 5xx or network | Task 1; Task 8.1 |
| E2 | hold `arrived` signals, awaited results, `settle()` only for "nothing more", `afterEach(assertNoOpenHolds)` | Task 1 (waiting rule) |
| E3 | `sessionJson`, `inRefreshMargin`, `expiredAt` built from real `Date.now()` | Task 1; Task 8.1 |
| E4 | `createTestHost()` builder with subscriber recorder, `assertClean()`, `toSignedIn()`, `toSigningOut()` | Tasks 3, 6, 7, 8 |
| E5 | `test.each` tables for hostile inputs and tags and for the G121/PG14 matrix; one G97 case, one restart-deferral case, one return-shape table | Tasks 3, 6, 7, 8 |
| E6 | shared `INVALID_SESSIONS` table for the view and the pre-read | Tasks 1, 4, 6 |
| E7 | mutation runs scoped with `-t`; full Checks once per task | Checks |
| E8 | `createAdapterProbe.hold` dropped; `harness.test.ts` covers only controls in use | Task 1 |
| E9 | files kept, setup shared through `createTestHost` | Task 8 |
| E10 | cleanup runs asserted as four deletes and four reads on the adapter-probe log | Tasks 1, 5, 7 |
| PG25 | Decision O-13: post-dispose queries read-only from final state; operations refuse; cached `finishSignOut` returns the existing request (spec §3.2, §3.8) | Global constraints; Task 7 |

| SA5 | Working-fixture reds via `[mutation-red]` tests with listed mutations | Checks; Tasks 5.1, 7.1 |
| SA6 | Settlement order spelled out for all four call sites | Task 5 rules |
| SA7 | Overdue-disposal and held-final-read tests with same-test live siblings, snapshot identity and two separate mutations | Task 5.1 |
| SA8 | Identity on returned handle and result promise; independent `prev`/`drain` release; fallback disposal case | Task 5.1 |
| SA9 | `finishSignOut` cache lookup precedes the guard; older test uses an uncached ticket | Global constraints; Task 7.1 |
| SA10 | Uncached refusal asserts no reservation/attachment/timer; live siblings in succeed-able states; `failedSince` after drain | Task 7.1 |
| SA1–SA4 | Deferred to implementation (O-14, owner decision): general recheck rule, one test per case | Global constraints |
| PG2 (attempt 4) | `[mutation-red]` for tests needing working doubles (1.1, 6.1, 6.2); untracked files in the pre/post comparison; literal test names and selection evidence | Checks; Tasks 1.1, 6.1, 6.2 |
| PG23 (attempt 4) | T4(a) empties the store before the refresh (null pre-fetch snapshot) | Task 8.1 |
| PG26 | View-boundary gate (`spyOnView().gate`) with an exact non-deadlocking schedule and order assertions | Tasks 1, 8.1 |

| SB4 | One finalizer with exact per-path sequences (ordinary, reserved, fallback with `noDeadline`, `settleDisposed` without finalizer) | Task 5 rules |
| SB6 | Held-final-read pending assertions and deadline-round assertion before identity | Task 5.1 |
| SB7 | Reservation captured via `queue.reserve` spy; two release-order cases; fallback disposal pending assertions and live sibling | Task 5.1 |
| SB8 | `finishSignOut` cache-first stated once as the single exception; cached request "already reserved"; live-trap cached case | Global constraints; Task 7.1 |
| SB9 | Uncached-refusal cases use a retained real core and queue with spies | Task 7.1 |
| SB10 | `failedSince` false while held, true after read settlement and captured drain | Task 7.1 |
| SB1 (Sprint A part) | Direct fixture wires `queue.onDispose`; mutations (f)–(i) in 5.3 and (k)–(m) in 7.3 for the `[mutation-red]` cases | Tasks 5.1, 5.3, 7.3 |
