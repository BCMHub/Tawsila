# TAW-59 (HOST-2) Auth Clients, Session Reads and Data Connection — Implementation Plan

> **For implementers:** Use superpowers:executing-plans and superpowers:test-driven-development. Follow the tasks in order. Each task adds compiling, behaviour-neutral stubs and its tests, records a **red** run that fails at the intended assertions, implements, runs its listed control mutations, records a **green** run of the full Checks, and commits. Claude authored this plan under TAW-62 (owner decision O-30: one draft, one full Codex gate, narrow checks after); Codex gates it.

LANE: Critical — auth/session. TAW-62 is the Standard docs-only authoring card.

**Goal** — Build HOST-2 as library code on top of the merged HOST-1 host: the client lifecycle (ticker reconcile chain, AppState, SDK event bridge, delivery queue), the stable data client with owner-bound tokens and dispatch checks, and session reads, session end and persist-failure handling. The running app does not change (H2-AC4).

**Architecture** — Three new modules under `apps/mobile/src/features/auth/host/` — `clients.ts`, `data.ts`, `session.ts` — composed by `createAuthHost(deps)` in `index.ts` when `deps.appState` is given (HOST-2 mode). HOST-1 mode stays exactly as merged. The only HOST-1 code changes are those listed in spec §3.8's table. Tests drive the real host against the installed `AuthClient`, the installed supabase-js/postgrest-js, the real `createSecureStorage` adapter over an inspectable map, the real marker over a mocked `File`, the harness clock, and a fake `AppStateSource`.

**Tech stack** — TypeScript 6.0.3 (strict), Expo 58 / React Native 0.88.0, `@supabase/supabase-js`, `@supabase/auth-js` and `@supabase/postgrest-js` 2.118.0, Jest 30.5.2 with the `jest-expo` preset (`npm test` = `jest --runInBand`), Node 24 (`.nvmrc`).

- Spec: [2026-12-07-TAW-59-host-clients-design.md](../specs/2026-12-07-TAW-59-host-clients-design.md) at `e9778c8`, blob `b32bd4156e32500777470b0ce97cc82fd987f256`; spec gate PASS (attempt 10, `docs/superpowers/gates/TAW-59-spec-gate.md`); approved by the owner 2026-12-07 ~14:05Z.
- Criteria: external `.clh/evidence/TAW-62/criteria-TAW-59-rev1.md`, SHA-256 `88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962` (H2-AC1–H2-AC4).
- Builds on: HOST-1 spec `2026-12-06-TAW-57-host-core-design.md` and plan `2026-12-06-TAW-57-host-core.md` (its Checks, red/green, mutation and evidence protocol are reused below by reference); HOST-1 code on `main` d39a325.
- "§n" refers to the TAW-59 spec; "C/D/E/F n" to its tests (§8). Commands run from `apps/mobile` unless stated.

## Global constraints

- **Implement exactly the spec.** Any behaviour, signature or assertion that has to differ from the spec stops the work and goes back to a spec revision. Owner decisions O-1–O-29 (spec §1) are binding; residuals R6, R9, R12, R13, R14, R15 are accepted and are not "fixed" here.
- **Blocking bar (O-22).** Test-setup details in spec §8 ("Recipe notes settled during implementation", HG40/HG66/HG70 rows of §9) are settled by the implementer while writing those tests; the behaviour each case asserts is binding.
- **No app behaviour change (H2-AC4).** No app module imports the host. `installGuard.ts`, `cleanup.ts`, `secureStorage.ts`, `lib/supabase.ts`, `package.json` and every existing test case stay byte-for-byte unchanged.
- **Allowed paths** (spec §5; checked against main d39a325, see "R-4 allowlist check"):
  - new `src/features/auth/host/{clients,data,session}.ts`;
  - changes in `src/features/auth/host/{index,state,views,startup,signOut}.ts`, limited to spec §3.8's table (composition; `core.tokenOwner()`/`isTokenOwner`; `core.claimRetry`; the `selectOutcome()` pending-end rule; the `core.fenceFailedReads` flag; `validSessionShape` export and the HOST-2-mode `getItem` fence; outcome-input validation for P3 notes 2–3; P3 notes 4 and 6 in `startup.ts`);
  - new files under `src/__tests__/auth/host/`;
  - additive options only in `src/__tests__/auth/host/{testHost,harness}.ts` (`appState`, a `newAuthClient` wrapper, `dataUrl`, `publishableKey`, `fetch`); every existing helper signature and default stays as is.
- **HOST-1 mode unchanged.** With `appState` absent, `createAuthHost` behaves as merged: same lifecycle pass-through, same auth-client options (F3), and every existing HOST-1 test passes without edits.
- **Constants.** `D_read` 15 000 ms (timed reads and `endSession`'s check read, §3.6). Event drain on the platform `setTimeout(…, 0)` only (§3.4). `BEARER = /^[A-Za-z0-9._~+\/-]+=*$/` (§3.5). REST base `new URL("rest/v1/", baseUrl).href` with supabase-js's own URL rule (§3.5).
- **Clock (O-28).** The injected clock is non-throwing after a cleanup enqueue, never re-enters the host, and returns finite values; HOST-2's own timed operations still handle a throwing, non-finite or disposing clock defensively (§3.6).
- **Not in this card:** attempt clients, provider, call sites and switch-over (HOST-3); sign-out UI and run, seat-request protection (TAW-9). §3.8 item 12's inputs are for TAW-63/TAW-9 (O-24) and are not implemented here.

## Checks (run at every green step and before every commit)

```bash
npx --no-install tsc --noEmit
npm test -- --waitForUnhandledRejections
npm run lint
```

All three must exit 0. Red runs, test titles and anchored selection, control mutations, evidence directory (`.clh/evidence/TAW-59/mutations`, outside the worktree) and the red coverage table follow the HOST-1 plan's "Checks" section exactly (red at new assertions against behaviour-neutral stubs; positive sibling for every refusal; `[mutation-red]` for tests that need working behaviour; one anchored scoped command per test ID; restore via `git restore`/`git clean` from a committed clean tree; a mutation that does not turn its test red is a plan failure). Test titles start with the spec test or gate-finding ID (`C8_b`, `D16_endSession`, `E2_HG56_nanDeadline`).

## R-4 allowlist check (against main d39a325)

| Rule | Checked on main | Result |
|---|---|---|
| Host modules exist and are the only ones changed | `src/features/auth/host/` = `cleanup, index, signOut, startup, state, views` | Matches §5; `cleanup.ts` must stay unchanged |
| `noAppChange.test.ts` constraints | resolves literal imports outside `__tests__` and the host; forbids host reachability; constrains `installGuard.ts` (two private helpers, guard names) | HOST-2 adds no app import and no `installGuard.ts` change: unaffected |
| Test helpers accept additive options | `testHost.ts` `TestHostOptions = Pick<Partial<AuthHostDeps>, 'storageKey' \| 'lifecycle'> & {…}`; `harness.ts` `createAuthClientFactory()` passes its own `fetch` to `AuthClient` | Add `appState`, `dataUrl`, `publishableKey`, `fetch`, `newAuthClient` wrapper as new optional fields; defaults unchanged |
| Auth-client options identical in both modes | `HostClientOptions` (`state.ts` 7) | Not changed (repair 1 withdrew the `fetch` option): F3 asserts byte-equal options |
| Jest discovery | `package.json` `testMatch: **/src/__tests__/**/*.test.ts?(x)` | New `*.test.ts` files are discovered; helper modules use non-`.test` names |
| Runtime and scripts | `.nvmrc` 24; `test`, `test:integration`, `lint` scripts | Used as is |

Task 6 re-runs this check against the integration target before the final commit.

## File and test ownership

| Task | Paths under `apps/mobile/src` | Responsibility |
|---|---|---|
| 0 | `__tests__/auth/host/host2Probe.test.ts` | Admission, baseline, installed-package probes |
| 1 | `__tests__/auth/host/{harness,testHost}.ts` (additive), `__tests__/auth/host/host2Harness.ts`, `__tests__/auth/host/host2Harness.test.ts` | Fake AppState, `sdkInternals`, recording transport, Expo-like transport double, `createClient` interceptor, session fixtures, `WebSocket` stub |
| 2 | `features/auth/host/{state,views,signOut,startup}.ts`, `__tests__/auth/host/host1Seams.test.ts` | HOST-1 seam changes and P3 fixes (§3.5 token owner, §3.6 `claimRetry`, selection rule, fence flag, §3.8 table; F3, F4, F5, D15) |
| 3 | `features/auth/host/{clients,index}.ts`, `__tests__/auth/host/clients.test.ts` | HOST-2 composition, AppState, reconcile chain, hooks, bridge, delivery queue (§§3.1–3.4; C1–C13) |
| 4 | `features/auth/host/data.ts`, `__tests__/auth/host/data.test.ts` | Data client, token issue, dispatch, abort registry (§3.5; D1–D20) |
| 5 | `features/auth/host/session.ts`, `__tests__/auth/host/session.test.ts`, `__tests__/auth/host/coldStart.test.ts` | Timed reads, classification, session end, persist failure, Retry (§3.6; E1–E16) |
| 6 | `__tests__/auth/host/host2Wiring.test.ts` | No app wiring and final evidence (F1, F2) |

## Review focus

- HOST-1 mode is untouched: lifecycle pass-through, auth-client options, every HOST-1 test unedited (C1, F2, F3).
- Event delivery only on the platform macrotask, per-listener recheck, no `persistFailed` event (O-11), malformed sessions never forwarded (§3.4).
- Dispatch: one canonical bearer, handle-bound requests carry their owner's token, destination check, host-owned signal aborted synchronously on every loss (§3.5, O-23).
- Timed operations settle once; nothing is submitted without budget; COMMIT END is inert to the clock (§3.6).
- `ended` never rests on a failed read without fresh evidence; O-21's no-read end runs only in a continuation.
- The selection rule shows `checking` only while cleanup blocks admission (§3.6 display rule).

## Task 0 — Admission, baseline and probes

Operator-run checkpoints, following the HOST-1 plan's Task 0 procedure with these values, on initial dispatch, every resume and before every repair:

- [ ] **0.1 B1** (CLH-Mobile `docs/process/authoring-workflow.md` Checklist B1): (1) TAW-62 is DONE (integration passed independent exact-commit review and the regression gates; `syncPending` false); (2) the owner approved TAW-59 **after** TAW-62 was DONE, and TAW-59's current scope digest and criteria hash equal the values recorded at that approval (recompute the criteria SHA-256 and compare with `88817e31…2479962`); the latest `Approved:` line of `docs/superpowers/gates/TAW-59-plan-gate.md` on the integration branch is byte-identical to the persisted `.clh/evidence/TAW-62/approved-line.txt` (SHA-256 equal) and every scope field matches (`authoringCard=TAW-62`; `implCard=TAW-59`; `spec=`/`plan=` the blobs at the integration HEAD, spec blob `b32bd4156e32500777470b0ce97cc82fd987f256`; `authoringScopeDigest`; `implCriteriaHash`; `figma=n/a`); record observed and expected values in `.clh/evidence/TAW-59/admission-<UTC>.md`; (3) clean checkout on the integration branch with the TAW-62 integration commit as an ancestor; (4) TAW-59's `allowedPaths` equal "Global constraints" and do not overlap `docs/superpowers/**`. Any failure blocks `prepareInvocation`.
- [ ] **0.2 B2** after preparation, before `dispatchInvocation`: the spec and plan blobs at the prepared HEAD and on disk equal the approved blobs; record `BASE` once in `.clh/evidence/TAW-59/base.txt`. On failure use the attended-abort procedure (persist evidence, `BLOCKED`, `release()` in `finally`, keep the worktree, owner reconciliation).
- [ ] **0.3 Baseline** (first invocation; reused on resume): Node major = `.nvmrc`; lockfile hash at `BASE`; `npm ci`; `tsc`, `jest`, `expo` resolve from the worktree; clean status. Run the three Checks and `npm run test:integration` (local Supabase stack running, `src/__integration__/environment.ts`); record exit codes, test counts and the list of existing test names (F2 compares against it), and `npm ls @supabase/supabase-js @supabase/auth-js @supabase/postgrest-js expo react-native typescript jest`. A version difference from "Tech stack" stops the work.
- [ ] **0.4 Probes** — `host2Probe.test.ts`, each with a red control (a deliberate edit that must fail it) recorded per the mutation protocol, then committed green:
  - `P_S2`: `onAuthStateChange` registers synchronously and the initial-session task calls the callback with `INITIAL_SESSION` after `initialize` (spec S2).
  - `P_S9`: a callback removed after the SDK copied its batch is still called for that batch (S9).
  - `P_S15`: after a non-retryable refresh error, a second call within 60 s returns the cached error with zero auth requests; the outer `getSession` storage re-read still happens (S15).
  - `P_T1`: with `accessToken` set, `client.auth` member reads throw and `fetchWithAuth` calls the custom fetch synchronously after the token resolves (T1, T1a).
  - `P_X1`: installed `expo/src/winter/fetch/fetch.ts` with `ExpoFetchModule.NativeRequest` mocked: a signal aborted after the call but before `normalizeBodyInitAsync` resolves → no `start` call (X1). If the module cannot be loaded under the preset, record the probe as blocked and stop: spec §8 D16 needs a revision.
  Commit: `TAW-59: installed-package probes`.

## Task 1 — HOST-2 test harness

**Files:** additive changes to `harness.ts` and `testHost.ts`; new `host2Harness.ts` and `host2Harness.test.ts`.

- [ ] **1.1** `testHost.ts`: `TestHostOptions` gains optional `appState`, `dataUrl`, `publishableKey`, `fetch` and `wrapAuthClient?: (c: AuthClientInstance) => AuthClientInstance`; when any is absent the deps object is exactly today's. `createTestHost` returns the extra handles (`appState`, `transport`) only when supplied.
- [ ] **1.2** `host2Harness.ts`:
  - `createAppStateSource(initial)` → `{ source, set(s), emitDuring(addEventListener), throwOn('add' | 'currentState' | 'remove'), keepCallbackAfterRemove }`.
  - `sdkInternals(client)` — the one narrow cast to `autoRefreshTicker`, `autoRefreshTickTimeout`, `refreshingDeferred`, `stateChangeEmitters`, `_stopAutoRefresh`, `_saveSession`, `_notifyAllSubscribers`.
  - `createRecordingTransport()` (calls, held responses, synchronous throw) and `createExpoLikeTransport()` (awaits one preparation step, checks `signal.aborted`, records "native start").
  - `jest.mock('@supabase/supabase-js')` interceptor module that calls the real `createClient` after wrapping `accessToken` and `realtime.accessToken` (spec §8 S2 harness), plus a `WebSocket` stub.
  - Session fixtures (spec §8 protocol): adopt outside the 90 s margin with AppState inactive, await `INITIAL_SESSION` with zero refresh requests, then move the Jest clock to *expired* or *ticker* (95 s) and install faults.
- [ ] **1.3** `host2Harness.test.ts`: each helper has a positive and a negative case (e.g. the Expo-like double records a start when not aborted and none when aborted during preparation; the fixture reaches `INITIAL_SESSION` with zero refresh requests).
- [ ] **Mutations:** (a) make the Expo-like double skip its abort check → its negative case red; (b) make the fixture advance the Jest clock before `INITIAL_SESSION` → its zero-refresh assertion red.
- Commit: `TAW-59: HOST-2 test harness`.

## Task 2 — HOST-1 seams and P3 fixes (§3.5, §3.6, §3.8)

**Files:** `state.ts`, `views.ts`, `signOut.ts`, `startup.ts`; `host1Seams.test.ts`.

- [ ] **2.1** `state.ts`: `core.tokenOwner()` and `isTokenOwner(r) = tokenOwner() === r` (§3.5); `core.claimRetry(outcomeId, requestSeq)` with the live-state conditions, binding at `stageAttach`/`commitAttach` and release on that `seq`'s publication or an enqueue refusal (§3.6, §3.8); the selection rule — obligation-first unchanged, then while `mustClean` is set an `ended` outcome whose latest request is `pending` ahead of later outcomes, then merged selection (§3.6 display, §3.8 table); `core.fenceFailedReads` (false unless HOST-2 composition sets it); outcome-input validation refusing reserved prefixes (`startup:`, `ended:`, `abandon:`) and a non-`signout` existing ID (P3 notes 2–3).
- [ ] **2.2** `views.ts`: export `validSessionShape(session)`; in the live view's `getItem`, after the raw main-key read settles, return `null` when `core.fenceFailedReads && record.persistFailed` (counters and `lastMain` as today).
- [ ] **2.3** `signOut.ts`: `beginSignOut` uses the shared validation (returns `null` on refusal). `startup.ts`: recordings clean-up on both settlement paths (note 4); `revoke` disposes the dead client on every path (note 6).
- [ ] **2.4 Tests** (`host1Seams.test.ts`): F3 (HOST-1 options byte-equal; suite unchanged), F4 (reserved prefixes; existing-kind check as a core + `signOut.ts` unit test seeded through `core.post`, complete valid input with only the ID changed; recordings; revocation dispose on four paths), F5 (`claimRetry` live check, second claim `false`, binding before the attachment round, release on that `seq`'s deadline, unrelated publications, enqueue refusal), D15 (stub `tokenOwner()`), the selection rule (pending `ended` ahead of a later sign-out post while `mustClean` set; normal selection once admission reopens; obligation-first), and the fence (`fenceFailedReads` true + `persistFailed` → `null`; HOST-1 default → bytes).
- [ ] **Mutations:** (a) drop the `mustClean` condition from the selection rule → the "admission reopened" case red; (b) bind the claim at publication instead of attachment → F5 binding case red; (c) remove the reserved-prefix check → F4 prefix cases red; (d) make the fence ignore `fenceFailedReads` → the HOST-1-default case red; (e) skip `remove` on the rejection path of recordings → F4 recordings case red.
- [ ] **Green:** the full Checks pass with **every existing HOST-1 test unedited**. Commit: `TAW-59: HOST-1 seams and P3 fixes`.

## Task 3 — Composition and clients (§§3.1–3.4)

**Files:** `clients.ts`, `index.ts`; `clients.test.ts`.

- [ ] **3.1** `index.ts`: `AuthHostDeps` gains §3.7's optional fields; `appState` + `lifecycle` → `TypeError('lifecycle and appState are exclusive')` before anything is created. HOST-2 order (§3.1, §3.8 table): four delegating lifecycle functions → `createHostCore({ ...deps, lifecycle: delegates })` → HOST-1 dispose registrations and modules as today → `abortIssuer` delegate slot → fallible data configuration (transport read once, `publishableKey` captured, REST base if `dataUrl`) → `createClients({ core, appState })` → `createData(…)` fills `abortIssuer` → `createSession(…)` → set the delegates' target → `core.fenceFailedReads = true` → frozen return with §3.7's members. HOST-1 mode: the S2/S3 members exist and refuse with `TypeError('HOST-2 mode required')` (sync throw for `dataClient`, `retryCleanup`, `sessionStatus`; rejected promise for the async ones); `onEvent` no-op; `sessionEventRev()` 0.
- [ ] **3.2** `clients.ts`: `h2` side table; AppState installation with replay, failure latch before cleanup, subscription cleared before `remove()` (§3.2); reconcile steps on `r.chain` with `desired` recomputed before start (§3.3); the four hooks (§3.3 table; `abortIssuer(r)` in `signOutAccepted`, `persistFailed`, `retired`); bridge attach/detach and the synchronous SDK callback steps 1–6 with `recheck` for malformed sessions and normalized `email` (§3.4); the delivery queue with platform `setTimeout`, arm IDs, single drain, per-listener recheck and snapshot, thenable observation; `onEvent` guards; disposal hook registered last.
- [ ] **3.3 Tests:** C1–C13 as spec §8 (including C2's HG17 case, C6(e) `recheck`, C6(f) email, C9(b) armed-timer milestone).
- [ ] **Mutations:** (a) arm the drain with the injected clock → C6(c) red; (b) remove the per-listener `attached` recheck → C8(b) red; (c) enqueue during a persist failure → C9(a) red; (d) forward a malformed session as `auth` → C6(e) red; (e) drop the `desired` recompute → a C3 case that backgrounds during the stop await red; (f) skip the HOST-1-mode pass-through → C1 red.
- Commit: `TAW-59: HOST-2 composition and clients`.

## Task 4 — Data client (§3.5)

**Files:** `data.ts`; `data.test.ts`.

- [ ] **4.1** `data.ts`: entry guard; `dataClient(binding)` with the frozen `{ from, rpc }` façade, one raw client per binding (`WeakMap` by handle), `constructing` flag, `db.retry: false`, realtime token `null`; `accessTokenFor(h)`/`accessToken()` exactly as §3.5 (persist-failed refusal before any read, recheck after the read, Shape, `BEARER`, key never issued, `issued` first-issuer map); `dataFetchFor(binding, …)`/`dataFetch` exactly as §3.5's procedure (preparation on caller values, caller-signal registration then recheck, second guard, REST-base destination, `X-Retry-Count`, handle-bound must carry an issued user bearer, canonical header value, owner/`persistFailed` check, registration in `inflight` before the transport call, uppercase method, `redirect: 'error'`, detach on every refusal and rejection); `abortIssuer(r)` and disposal clearing `issued` and `inflight`.
- [ ] **4.2 Tests:** D1–D20 as spec §8 (D12 last), D16 with the Expo-like double for each loss, D17 with path-prefixed `dataUrl`, D19 whitespace cases with the installed React Native `Headers`, D20 same-core fixture (spec HG96).
- [ ] **Mutations:** (a) skip the post-preparation guard → D13 getter case red; (b) skip `inflight` registration → D16 red; (c) accept the key on a handle binding → D19 red; (d) drop the `BEARER` check at issue → D19 whitespace case red; (e) skip the destination check for `dataClient(null)` → D17 red; (f) forward `init.method` unchanged → the lowercase `patch` case red; (g) let `issued` remap → D8/D20 red.
- Commit: `TAW-59: HOST-2 data client`.

## Task 5 — Session reads, end and persist failure (§3.6)

**Files:** `session.ts`; `session.test.ts`, `coldStart.test.ts`.

- [ ] **5.1** `session.ts`: refusal table; `carried` deadline captured once at entry; timed operation with one `settle` (stale after disposal), start steps 1–5, continuation checks, non-finite clock handling; classification table with fresh raw evidence on `readSuspect` records (`try { await rawStorage.getItem }`, recheck owner/record/latch in that continuation); `readSession` (`ReadResult` with `deadline`, `transient.reason`, entry-only `carried ?? 0`); `sessionConfirmed`; `sessionOf`; `sessionStatus`; `endSession` (`await null` first; O-21 no-read end; check read; COMMIT END: settle → clear timer → final clock sample → recheck → END TRANSITION with no clock call in between); END TRANSITION through `core.endOwner` in the §3.6 five-step order with `commitFallback` on an enqueue refusal; `retryCleanup` through `core.claimRetry` (owner-independent).
- [ ] **5.2 Tests:** E1–E12, E14–E16 as spec §8 (E1 fresh-evidence rows including the synchronous raw-read throw; E2 HG29/HG30/HG55/HG56 cases; E6 HG28/HG71/HG72/HG92/HG93 cases; E9 owner-free Retry; E10 pending-read fence; E11 O-21 end; E12 termination budget; E15 cold start cases a–c in `coldStart.test.ts` with fresh adapter and marker queues over the surviving store).
- [ ] **Mutations:** (a) classify `ended` without fresh evidence on `readSuspect` → E1 cooldown row red; (b) re-read `opts.deadline` after the yield → E6 HG72 red; (c) clear the timer before setting `settled` in COMMIT END → E6 HG71 red; (d) skip the final clock sample → E6 HG92 red; (e) run the O-21 end synchronously → E6 HG28 red; (f) require an owner in `retryCleanup` → E9 owner-free case red; (g) submit the read when the carried budget is spent → E2 HG29 red.
- Commit: `TAW-59: HOST-2 session reads and session end`.

## Task 6 — No app wiring and final evidence (F1, F2)

- [ ] **6.1** `host2Wiring.test.ts` (F1): scan every `.ts/.tsx/.js/.jsx` under `apps/mobile/src` outside `__tests__` and `features/auth/host`; no static, dynamic or `require` import resolves into the host. Positive sibling: a fixture file under the test folder that imports the host is detected when the scan is pointed at it.
- [ ] **6.2** F2: the three Checks; `npm run test:integration` against the local Supabase stack; the list of existing test names from Task 0.3 is a subset of today's list with the same statuses; `git diff --name-only $BASE` lists only allowed paths; `installGuard.ts`, `cleanup.ts`, `secureStorage.ts`, `lib/supabase.ts`, `package.json`, `package-lock.json` byte-identical to `BASE`; only additive lines in `testHost.ts` and `harness.ts` (`git diff -U0` shows no removed line).
- [ ] **6.3** Re-run the R-4 table against the integration target and record it in `.clh/evidence/TAW-59/r4-final.md`.
- Commit: `TAW-59: no app wiring and final evidence`.

## Spec test index

| Spec tests | Task | File |
|---|---|---|
| Probes for S2, S9, S15, T1/T1a, X1 | 0 | `host2Probe.test.ts` |
| F3, F4, F5, D15, selection rule, read fence | 2 | `host1Seams.test.ts` |
| C1–C13 | 3 | `clients.test.ts` |
| D1–D14, D16–D20, D12 | 4 | `data.test.ts` |
| E1–E12, E14, E16 | 5 | `session.test.ts` |
| E15 | 5 | `coldStart.test.ts` |
| F1, F2 | 6 | `host2Wiring.test.ts` + Checks |

## Acceptance criteria

| Criterion | Tasks | Tests |
|---|---|---|
| H2-AC1 retired client delivers no events; ticker stops | 3 | C2–C5, C8, C9 |
| H2-AC2 no token from a client that lost ownership, checked at dispatch (O-23 boundary) | 4, 5 | D2–D20, E7 |
| H2-AC3 H2, H8, A3, G10(b) implemented and tested against the installed SDK; classification incl. persist failure (O-11, O-21) | 2–5 | C6–C13, D1–D20, E1–E12, E14–E16, F5 |
| H2-AC4 no app behaviour change; existing tests unchanged | 2, 6 | C1, E16, F1–F4 |

## Disposition of plan-gate findings

(Filled in by plan gate rounds.)
