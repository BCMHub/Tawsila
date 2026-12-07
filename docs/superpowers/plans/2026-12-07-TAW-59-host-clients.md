# TAW-59 (HOST-2) Auth Clients, Session Reads and Data Connection — Implementation Plan

> **For implementers:** Use superpowers:executing-plans and superpowers:test-driven-development. Follow "Execution workflow" and the tasks in order. Each source task adds compiling, behaviour-neutral stubs and its tests, records a **red** run that fails at the intended assertions, implements, records a provisional green, is committed, and then has its control mutations run from the committed tree. Claude authored this plan under TAW-62 (owner decision O-30: one draft, one full Codex gate, narrow checks after; repair 1 after plan gate attempt 2, repair 2 after the first narrow check, repair 3 after the second, repair 4 after the third); Codex gates it.

LANE: Critical — auth/session. TAW-62 is the Standard docs-only authoring card.

**Goal** — Build HOST-2 as library code on top of the merged HOST-1 host: the client lifecycle (ticker reconcile chain, AppState, SDK event bridge, delivery queue), the stable data client with owner-bound tokens and dispatch checks, and session reads, session end and persist-failure handling. The running app does not change (H2-AC4).

**Architecture** — Three new modules under `apps/mobile/src/features/auth/host/` — `clients.ts`, `data.ts`, `session.ts` — composed by `createAuthHost(deps)` in `index.ts` when `deps.appState` is given (HOST-2 mode). The only HOST-1 code changes are those listed in spec §3.8's table. Tests drive the real host against the installed `AuthClient`, supabase-js and postgrest-js, the real `createSecureStorage` adapter over an inspectable map, the real marker over a mocked `File`, the harness clock, and a fake `AppStateSource`.

**Tech stack** — TypeScript 6.0.3 (strict), Expo 58.0.16 / React Native 0.88.0, `jest-expo` 58.0.11, `@supabase/supabase-js`, `@supabase/auth-js` and `@supabase/postgrest-js` 2.118.0, Jest 30.5.2 (`npm test` = `jest --runInBand`), Node 24 (`.nvmrc`).

- Spec: [2026-12-07-TAW-59-host-clients-design.md](../specs/2026-12-07-TAW-59-host-clients-design.md) at `e9778c8`, blob `b32bd4156e32500777470b0ce97cc82fd987f256`; spec gate PASS (attempt 10, `docs/superpowers/gates/TAW-59-spec-gate.md`); approved by the owner 2026-12-07 ~14:05Z.
- Criteria: external `.clh/evidence/TAW-62/criteria-TAW-59-rev1.md`, SHA-256 `88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962` (H2-AC1–H2-AC4).
- Builds on: HOST-1 spec `2026-12-06-TAW-57-host-core-design.md` and plan `2026-12-06-TAW-57-host-core.md` (its red/green, anchored-selection and coverage-table rules are reused where cited); HOST-1 code on `main` d39a325.
- "§n" refers to the TAW-59 spec; "C/D/E/F n" to its tests (§8); "PGn" to this plan's gate findings. Commands run from `apps/mobile` unless stated.

## Global constraints

- **Implement exactly the spec.** Any behaviour, signature or assertion that has to differ from the spec stops the work and goes back to a spec revision. Owner decisions O-1–O-29 (spec §1) are binding; residuals R6, R9, R12, R13, R14, R15 are accepted and are not "fixed" here.
- **Blocking bar (O-22).** Test-setup details (spec §8 recipe notes; "Implementation notes" below) are settled by the implementer while writing those tests; the behaviour each case asserts is binding.
- **No app behaviour change (H2-AC4).** No app module imports the host. `installGuard.ts`, `cleanup.ts`, `secureStorage.ts`, `lib/supabase.ts`, `package.json`, `package-lock.json` and every existing test case stay byte-for-byte unchanged. In HOST-1 mode the app-facing behaviour, the auth-client options and every existing test are unchanged; the library differs only in the approved items of spec §3.8 ("HOST-1-mode differences": outcome-ID refusals, recordings bookkeeping, revocation disposal, redefined `isTokenOwner` with identical results) (PG37).
- **Canonical allowlist (PG6).** One list of repo-relative paths, used verbatim for TAW-59's `allowedPaths`, the B1 overlap check and F2. Every entry is an exact file; there are no wildcards or directory prefixes:
  - modified: `apps/mobile/src/features/auth/host/index.ts`, `apps/mobile/src/features/auth/host/state.ts`, `apps/mobile/src/features/auth/host/views.ts`, `apps/mobile/src/features/auth/host/startup.ts`, `apps/mobile/src/features/auth/host/signOut.ts`, `apps/mobile/src/__tests__/auth/host/testHost.ts`, `apps/mobile/src/__tests__/auth/host/harness.ts`;
  - added: `apps/mobile/src/features/auth/host/clients.ts`, `apps/mobile/src/features/auth/host/data.ts`, `apps/mobile/src/features/auth/host/session.ts`, `apps/mobile/src/__tests__/auth/host/host2Probe.test.ts`, `apps/mobile/src/__tests__/auth/host/host2Harness.ts`, `apps/mobile/src/__tests__/auth/host/host2Harness.test.ts`, `apps/mobile/src/__tests__/auth/host/host1Seams.test.ts`, `apps/mobile/src/__tests__/auth/host/clients.test.ts`, `apps/mobile/src/__tests__/auth/host/data.test.ts`, `apps/mobile/src/__tests__/auth/host/session.test.ts`, `apps/mobile/src/__tests__/auth/host/coldStart.test.ts`, `apps/mobile/src/__tests__/auth/host/host2Wiring.test.ts`, `apps/mobile/src/__tests__/auth/host/fixtures/host2JsImport.fixture.js`.
  Modified entries may change only as spec §3.8's table and the two helpers' additive-option contract allow; added entries must not exist at `BASE`. None overlaps `docs/superpowers/**`.
- **Constants.** `D_read` 15 000 ms. Event drain on the platform `setTimeout(…, 0)` only. `BEARER = /^[A-Za-z0-9._~+\/-]+=*$/`. REST base `new URL("rest/v1/", baseUrl).href` with supabase-js's own URL rule.
- **Clock (O-28).** The injected clock is non-throwing after a cleanup enqueue, never re-enters the host, and returns finite values; HOST-2's own timed operations still handle a throwing, non-finite or disposing clock defensively (§3.6).
- **Not in this card:** attempt clients, provider, call sites and switch-over (HOST-3); sign-out UI and run, seat-request protection (TAW-9). §3.8 item 12's inputs belong to TAW-63/TAW-9 (O-24).

## Execution workflow (PG7, PG8, PG12, PG41, PG43, PG45)

**Route: procedural worktree, as TAW-57 (HOST-1) and TAW-30 were implemented** (TAW-57 admission record `.clh/evidence/TAW-57/admission-20261206T181319Z.md`: "Prepare: git worktree add -b feat/TAW-57 … (procedural, as TAW-30)"). The implementation worktree is created and owned manually by the attended operator; the harness's `prepareInvocation`/`dispatchInvocation` checkpoints are not used for TAW-59, so per-task commits do not conflict with a harness `VALIDATING` fingerprint. Checklists B1/B2 are run procedurally against that worktree. Integration uses the harness integration flow (`prepareIntegration`), unchanged.

| Step | Who | Where | What |
|---|---|---|---|
| Admission (0.1) | Attended operator (Claude) | primary checkout, read-only | B1; evidence in `.clh/evidence/TAW-59/` |
| Worktree and B2 (0.2) | Attended operator | `git worktree add -b feat/TAW-59 .clh-worktrees/TAW-59 <integration HEAD>`; then read-only checks | B2; `BASE` |
| Baseline (0.3) | Attended operator | the worktree (dependencies only; `node_modules/` git-ignored) and the evidence directory | `npm ci`, tool resolution, Checks, inventories; the integration run with the three local environment values from `src/__integration__/environment.ts` supplied by the operator and never recorded |
| Each source task (0.4, 1–6) | Codex (`codex exec -s workspace-write -C <worktree>`, model and effort from CLH `task_routing`, one fresh session per task, one run at a time) | the worktree | stubs, tests, red run, implementation, provisional green with `tsc` and Jest; **no commit, no git index writes, no evidence writes outside the worktree, no lint** |
| Review and commit | Claude | the worktree | review the task diff against the spec and this plan; run the full Checks including lint (PG43); commit the task |
| Control mutations | Attended operator (Claude) | the committed worktree, from a clean tree | the mutation protocol below; evidence to `.clh/evidence/TAW-59/mutations/` |
| Final candidate | Attended operator | the final task commit SHA | F2 evidence and validation bound to the candidate SHA; independent exact-commit review on that SHA (any new commit voids it) |
| Integration | Attended operator, owner OK | `prepareIntegration(TAW-59, candidate, target)`; in the fresh integration worktree (`record.realPath`), select Node 24 and run `npm ci` from `apps/mobile` before any gate (PG50) | required regression gates (the Checks and the integration run) on the **prepared `mergeCommit` and its `treeHash`**, recorded against those values, then `verifyIntegration`; push/PR/merge only with the owner's OK (PG45) |

On any failure during 0.1–0.3 — B2, dependency setup, the baseline Checks, the integration run or any evidence write — stop before the first Codex task, persist what failed in `.clh/evidence/TAW-59/`, keep the worktree, and get owner reconciliation before retrying (PG9).

## Checks (Claude runs all three before every commit and after the mutations; Codex's provisional green is `tsc` and Jest only, PG46)

```bash
npx --no-install tsc --noEmit
npm test -- --waitForUnhandledRejections
npm run lint
```

All three must exit 0. **Red runs and titles:** as HOST-1 plan "Checks" (red at new assertions against behaviour-neutral stubs; a positive sibling for every refusal; exactly one top-level `describe` per file; unique ID-token titles; anchored `-t '^<describe> <ID>$'` selection with `--json` and exactly one executed test). Titles start with the spec test or finding ID (`C8_b`, `D16_signOut`, `E2_HG56_nanDeadline`).

**Sequence per task (PG18).** (1) Codex adds stubs and tests; (2) red run of the `stub-red` IDs, recording each failing assertion; (3) implementation; (4) provisional green: `npx --no-install tsc --noEmit` and `npm test -- --waitForUnhandledRejections` (no lint; PG46); (5) Claude reviews and commits; (6) the operator runs each listed mutation from that committed, clean tree (apply the edit, anchored scoped run must fail at the named assertion, restore with `git restore --source=HEAD --worktree :/` plus `git clean -fd -- apps/mobile/src`, rerun green, require `git status --porcelain` empty and `HEAD` unchanged); (7) Claude runs the full Checks (including lint) on the committed tree. A mutation that does not turn its test red is a plan failure: stop and report.

**Red coverage table.** Before its first red run, each task lists every test ID it adds as `stub-red` or with the mutation letter whose red run fails at that test. Every test that awaits an SDK event, a hold, an issued token, a queue drain or a callback is mutation-red (stubs never produce those, so such a test would time out rather than fail at an assertion). Where this plan names no mutation for such a test, the implementer adds one that disables only the behaviour that test asserts, and records the expected assertion.

## R-4 allowlist check (against main d39a325)

| Rule | Checked on main | Result |
|---|---|---|
| Host modules | `src/features/auth/host/` = `cleanup, index, signOut, startup, state, views` | Matches the canonical list; `cleanup.ts` unchanged |
| `noAppChange.test.ts` | resolves literal imports in app `.ts/.tsx` outside `__tests__` and the host (aliases, re-exports, import-equals, import types); forbids host reachability; constrains `installGuard.ts` | HOST-2 adds no app import and no `installGuard.ts` change: unaffected |
| Test helpers | `testHost.ts` `TestHostOptions = Pick<Partial<AuthHostDeps>, 'storageKey' \| 'lifecycle'> & {…}`; `harness.ts` `createAuthClientFactory()` owns its auth `fetch` | New optional fields only; the auth factory keeps its own fetch (PG13) |
| `createHostCore` input | `state.ts` 183: `{ clock, lifecycle?, storageKey }` | HOST-2 composition passes exactly these three (PG1) |
| Auth-client options | `HostClientOptions` (`state.ts` 7) | Not changed: F3 compares both modes |
| Jest discovery | `testMatch: **/src/__tests__/**/*.test.ts?(x)` | New `*.test.ts` files discovered; helpers and the `.js` fixture are not test files |
| Runtime, scripts, versions | `.nvmrc` 24; `test`, `test:integration`, `lint`; lockfile `expo` 58.0.16, `jest-expo` 58.0.11 | Used as is |

Task 6 re-runs this check against the integration target before the final commit.

## Review focus

- HOST-1 mode untouched for the app, options and existing tests (C1, F2, F3).
- Composition order: configuration read once; module seams for abort, teardown and the event queue wired before the host is returned (PG1, PG3–PG5).
- Event delivery only on the platform macrotask, per-listener recheck, no persist-failure event, malformed sessions never forwarded.
- Dispatch: canonical bearer, handle-bound requests carry their owner's token, destination check, host-owned signal aborted synchronously on every loss (O-23).
- Timed operations settle once; nothing is submitted without budget; COMMIT END's final clock decision precedes the transition (PG2).
- `ended` never rests on a failed read without fresh evidence; the O-21 end runs only in a continuation; `checking` only while cleanup blocks admission.

## Task 0 — Admission, baseline and probes

- [ ] **0.1 B1, operator, before the worktree is created** (CLH-Mobile `docs/process/authoring-workflow.md` Checklist B1; on initial dispatch, every resume and before every repair) (PG10):
  1. TAW-62 is DONE: integration passed independent exact-commit review and the regression gates; `syncPending` is false.
  2. **Live approval binding (PG10, PG44).** (a) The archived criteria file `.clh/evidence/TAW-62/criteria-TAW-59-rev1.md` hashes to `88817e31…2479962`. (b) Re-fetch the TAW-59 Notion card now; extract its **complete** live criteria list and compare it with the file's entries after explicit normalization (Notion escapes removed, whitespace runs collapsed, trimmed): the same IDs in the same order, no extra, missing or duplicate entry, identical text; any difference voids the approval (PG48). (b2) TAW-59's live `Status` is `READY` at initial admission, and, on every resume and repair, a status in the harness resume allowlist (`READY`, `IN PROGRESS`, `VALIDATING`, `REVIEW`; CLH-Mobile `harness/governance/authorization.mjs` 23–33); any other status, and any dependency not `DONE`, stops admission (PG49, PG52). (c) TAW-59's **implementation approval** (a separate record, given after TAW-62 is DONE) names TAW-59's scope digest; recompute TAW-59's live scope digest and require equality; at **every** B1 check confirm that this owner approval is current and not revoked (re-read the approval record and its evidence on the Notion card; a revocation or a newer superseding decision fails); if the approval cannot be verified, fail closed; record the approval's approver, time, evidence and the verification time (PG53). (d) Re-fetch TAW-62 and require its live scope digest to equal the `authoringScopeDigest` of the document approval below. The latest `Approved:` line of `docs/superpowers/gates/TAW-59-plan-gate.md` at the integration HEAD is byte-identical to the persisted `.clh/evidence/TAW-62/approved-line.txt` (SHA-256 equal) and every scope field matches: `authoringCard=TAW-62`; `implCard=TAW-59`; `spec=`/`plan=` equal to `git rev-parse HEAD:<path>` at the integration HEAD (spec blob `b32bd4156e32500777470b0ce97cc82fd987f256`); `authoringScopeDigest`; `implCriteriaHash`; `figma=n/a`. A missing, extra or differing field voids the approval.
  3. Clean checkout on the integration branch; the TAW-62 integration commit is an ancestor of HEAD.
  4. TAW-59's `allowedPaths` equal the canonical allowlist verbatim and do not overlap `docs/superpowers/**`.
  Record every observed and expected value in `.clh/evidence/TAW-59/admission-<UTC>.md` before preparation. Any failure blocks worktree creation.
- [ ] **0.2 Worktree and B2, operator** (PG9): create the worktree from the integration HEAD (`git worktree add -b feat/TAW-59 .clh-worktrees/TAW-59 <HEAD>`); then, read-only: the spec and plan blobs at the worktree HEAD and the on-disk files (regular files) equal the approved blobs. On first creation record `BASE` (the worktree's starting commit, `git -C .clh-worktrees/TAW-59 merge-base HEAD <integration HEAD at creation>`) in `.clh/evidence/TAW-59/base.txt`; on every resume and repair require the worktree to still descend from the recorded `BASE` and never replace it; never reset or recreate an existing worktree implicitly (verify it and escalate).
- [ ] **0.3 Baseline, operator** (PG9, PG12, PG35, PG36): in the prepared worktree — Node major equals `.nvmrc` (24); `package-lock.json` hash equals its hash at `BASE`; `npm ci`; `tsc`, `jest`, `expo` and `eslint` resolve (real paths) inside this worktree's `node_modules`; `git status --porcelain` empty. Run `npx --no-install tsc --noEmit` and `npm run lint` recording output and exit codes, and the two Jest runs with `--json`: `npm test -- --waitForUnhandledRejections --json --outputFile=…` and `npm run test:integration -- --json --outputFile=…` (operator-supplied local environment values; record only that they were set) (PG42). Record exit codes, counts, and for both runners the test identity list (suite path, full name, status). Record `npm ls @supabase/supabase-js @supabase/auth-js @supabase/postgrest-js expo jest-expo react-native typescript jest` and require the Tech stack versions. Write `baseline.md` and mark it **complete** only after every artefact is saved. On resume or repair: revalidate Node, lockfile hash and executable real paths; reinstall on mismatch; rerun an incomplete baseline at `BASE`.
- [ ] **0.4 Probes — first dispatched task** (Codex; then review, commit, mutations as per the sequence) — `host2Probe.test.ts`:
  - `P_S2`: hold `initialize()`, register a callback (registration observed synchronously), release, observe `INITIAL_SESSION` after `initialize`. Control: register after `initialize` resolved → still called once with `INITIAL_SESSION` (positive sibling); mutation: call the callback before `initializePromise` resolves (a spy that bypasses the SDK's await) → the ordering assertion fails (PG25).
  - `P_S9`: two callbacks; the first removes the second synchronously after the SDK copied its batch → the second is still called for that batch. Mutation: remove the second before triggering → it is not called.
  - `P_S15` (PG23): keep the same expired bytes in storage (a removal that **fulfils** without deleting, so the SDK reaches its cooldown caching while the bytes survive; a rejecting removal exits before caching) (PG23); a second `getSession()` within 60 s returns the **same cached error**, makes zero auth requests and still performs the outer storage re-read; past 60 s a new request is made.
  - `P_T1`: with `accessToken` set, `client.auth` member reads throw; the custom fetch is called synchronously in the SDK's final continuation after the token (and `_getSessionToken`) resolve.
  - `P_X1` (PG24): load the installed `expo/src/winter/fetch/fetch.ts` under the preset (which supplies `NativeRequest` and `NativeResponse`), spy on `NativeRequest.prototype.start` keeping `NativeResponse` real; abort during `normalizeBodyInitAsync` → rejects with no `start` call; no abort → `start` called (sibling). If this loading recipe fails it is repaired as a test detail (O-22); D16's transport assertion stays binding.
  Commit: `TAW-59: installed-package probes`.

## Task 1 — HOST-2 test harness

- [ ] **1.1** `testHost.ts` (PG13): `TestHostOptions` gains optional `appState`, `dataUrl`, `publishableKey`, `fetch` and `wrapAuthClient?: (c: AuthClientInstance) => AuthClientInstance`. Each supplied option is forwarded independently (supplying only `appState` gives HOST-2 mode). `wrapAuthClient` wraps the result of the existing `createAuthClientFactory().newAuthClient`, whose own auth `fetch` is untouched; the data `fetch` goes only to `createAuthHost`. Existing callers get exactly today's deps and returned handles.
- [ ] **1.2** `host2Harness.ts`: `createAppStateSource(initial)` (set, synchronous replay during `addEventListener`, throw on add/`currentState`/remove, callback kept after remove); `sdkInternals(client)` (one narrow cast); `createRecordingTransport()`; `createExpoLikeTransport()` (one preparation await, then `signal.aborted` check, then a recorded "native start"); a `jest.mock('@supabase/supabase-js')` interceptor registered at the consuming suite's top level, before the host module is imported, preserving the real exports and capturing the `accessToken` option, the realtime callback and the bound fetch (constructor-time token calls pass through without holds) (PG28); a `WebSocket` stub; session fixtures (adopt outside the 90 s margin with AppState inactive, wait for the initial-session callback, then fix the seeded expiry and move the Jest clock to *expired* or *ticker* and install faults). Teardown restores mocks and releases every hold.
- [ ] **1.3** `host2Harness.test.ts` (PG14): each helper has a positive and a negative case; the session fixture is self-tested against a **standalone SDK observer** registered with `onAuthStateChange` (the HOST-2 bridge does not exist yet and filters `INITIAL_SESSION` by design); Task 3 connects the fixture's wait to the wrapped bridge callback.
- [ ] **Mutations:** (a) the Expo-like double skips its abort check → its aborted case red; (b) the fixture moves the clock inside the margin before the initial-session callback with a refresh response provided → its zero-refresh assertion red.
- Commit: `TAW-59: HOST-2 test harness`.

## Task 2 — HOST-1 seams and P3 fixes (§3.5, §3.6, §3.8)

- [ ] **2.1** `state.ts`: `core.tokenOwner()` and `isTokenOwner(r) = tokenOwner() === r`; `core.claimRetry(outcomeId, requestSeq)` (rendered ID equals the live selected ID, kind `ended`, dominating `incomplete` obligation, live latest request `seq === requestSeq` with published `incomplete`, no claim held), bound at `stageAttach`/`commitAttach`, released by that `seq`'s publication or an enqueue refusal; the selection rule (obligation-first unchanged; then, while `mustClean` is set, an `ended` outcome whose latest request is `pending` ahead of later outcomes; then merged selection); `core.fenceFailedReads` (default false); shared outcome-input validation (reserved prefixes `startup:`, `ended:`, `abandon:`; an existing non-`signout` ID).
- [ ] **2.2** `views.ts`: export `validSessionShape(session)`; in the live view's `getItem`, after the raw main-key read settles, return `null` when `core.fenceFailedReads && record.persistFailed` (counters and `lastMain` as today).
- [ ] **2.3** `signOut.ts`: `beginSignOut` uses the shared validation (returns `null` on refusal). `startup.ts`: recordings removed on both settlement paths (note 4); `revoke` disposes the dead client on every path after creation (note 6).
- [ ] **2.4 Tests** (`host1Seams.test.ts`): F3 HOST-1 half (options keys, scalar flags and storage-view contract equal to HOST-1's) (PG15); F4 (reserved prefixes; existing-kind check as a core + `signOut.ts` unit test seeded through `core.post`, complete valid input with only the ID changed; recordings via a unit `marker.classify()` rejection → counted, removed, `restart()` works; revocation held through clean start-up, then released: one `dispose()` on each path, including a handled rejection) (PG29); F5; D15 core half (PG16); the selection rule (pending `ended` ahead of a later sign-out post while `mustClean` is set; normal selection once admission reopens; obligation-first); the fence (`fenceFailedReads` true + `persistFailed` → `null`; HOST-1 default → bytes).
- [ ] **Mutations:** (a) drop the `mustClean` condition → the "admission reopened" case red; (b) bind the claim at publication → F5 binding case red; (c) remove the reserved-prefix check → F4 prefix case red; (d) ignore `fenceFailedReads` → HOST-1-default fence case red; (e) skip `remove` on the rejection path → F4 recordings case red.
- [ ] **Green:** Claude's full Checks with every existing HOST-1 test unedited. Commit: `TAW-59: HOST-1 seams and P3 fixes`.

## Task 3 — Composition, module seams and clients (§§3.1–3.4)

**Files:** `clients.ts`, `index.ts`, and `data.ts`, `session.ts` as typed neutral factories (PG5); `clients.test.ts`.

- [ ] **3.1 Internal interfaces (PG3–PG5).** Defined in Task 3 and filled in Tasks 4–5:
  - `DataModule = { dataClient, accessToken, dataFetch, abortIssuer(r): void, teardown(): void }` — `teardown` aborts every registered controller, drops façades and raw clients, clears `issued` and `inflight`;
  - `SessionModule = { readSession, sessionOf, sessionStatus, endSession, retryCleanup, teardown(): void }` — `teardown` settles every pending timed operation `stale` immediately;
  - `ClientsModule = { lifecycle, onEvent, sessionEventRev, enqueue(entry: QueueEntry): void, ... }` — `enqueue` is the one internal seam other modules use to add a `sessionConfirmed` entry to the shared queue, so it is drained and rechecked per listener like every other entry (PG4).
  In Task 3 the data and session factories are behaviour-neutral (their public members refuse as in HOST-1 mode; `teardown` and `abortIssuer` are no-ops).
- [ ] **3.2 `index.ts` (PG1, PG3).** `AuthHostDeps` gains §3.7's optional fields; `appState` + `lifecycle` → `TypeError('lifecycle and appState are exclusive')` before anything is created. HOST-2 order: four delegating lifecycle functions → `createHostCore({ clock: deps.clock, storageKey: deps.storageKey, lifecycle: delegates })` (no spread of `deps`) → HOST-1 dispose registrations and modules as today → read `deps.fetch ?? globalThis.fetch`, `deps.publishableKey` and `deps.dataUrl` **once each** into locals and compute the REST base if `dataUrl` is given → `createClients({ core, appState })` (registers its dispose hook last) → `createData({ core, transport, publishableKey, dataUrl, restBase })` → `createSession({ core, clients, rawStorage, storageKey, clock, queue, marker: deps.marker })` (the END TRANSITION queues `signed-out-v1` through `marker.queueWrite`) (PG40) → wire `clients.abortIssuer = data.abortIssuer`, `clients.teardowns = [data.teardown, session.teardown]` → set the delegates' target → `core.fenceFailedReads = true` → frozen return. `clients`' dispose hook, registered last, runs `sub.remove()` inside its own `try/catch` (counted), then clears listeners, empties the queue and cancels the armed drain, then calls `data.teardown()` and `session.teardown()`, each in its own `try/catch`, so one failure never skips the rest (PG39). HOST-1 mode: S2/S3 members refuse with `TypeError('HOST-2 mode required')` (sync throw for `dataClient`, `retryCleanup`, `sessionStatus`; rejected promise for the async ones); `onEvent` no-op; `sessionEventRev()` 0.
- [ ] **3.3 `clients.ts`:** `h2` side table; AppState installation with replay, failure latch before cleanup, subscription cleared before `remove()`; reconcile steps on `r.chain` with `desired` recomputed before start; hooks per §3.3 (`abortIssuer(r)` in `signOutAccepted`, `persistFailed`, `retired`); bridge attach/detach and the synchronous SDK callback steps 1–6 (`recheck` for malformed sessions, normalized `email`); delivery queue (platform `setTimeout`, arm IDs, single drain, per-listener snapshot and recheck, thenable observation, `sessionConfirmed` predicate supplied by the entry); `onEvent` guards.
- [ ] **3.4 Tests:** C1–C13 as spec §8 (C2 HG17 case; C6(e) `recheck`; C6(f) email; C9(b) armed-timer milestone); F3 HOST-2 half (PG15); construction reads `deps.fetch`, `publishableKey` and `dataUrl` exactly once each and a throwing configuration getter leaves zero AppState subscriptions (PG1, PG32); `dispose()` with a fake pending session operation and a registered controller → `stale` and aborted immediately (PG3, through the seams with test doubles until Tasks 4–5).
- [ ] **Mutations:** (a) arm the drain with the injected clock → C6(c) red; (b) check the per-listener predicate once per entry instead of per listener → C8(b) red (PG19); (c) enqueue during a persist failure → C9(a) red; (d) forward a malformed session as `auth` → C6(e) red; (e) drop the `desired` recompute → C3 case: ticker `uncertain` while active, hold the host reconcile's `stopAutoRefresh`, background during the hold, release → no start (positive sibling: stays active → one restart) (PG20); (f) spread `deps` into `createHostCore` → the read-once assertion red; (g) omit `session.teardown()` from the dispose hook → the PG3 case red; (h) let a throwing `remove()` escape the hook → the PG39 case (AppState `remove()` throws at disposal; a held read still settles `stale` at once) red.
- Commit: `TAW-59: HOST-2 composition, seams and clients`.

## Task 4 — Data client (§3.5)

- [ ] **4.1** `data.ts`: entry guard; `dataClient(binding)` with the frozen `{ from, rpc }` façade, one raw client per binding, `constructing` flag, `db.retry: false`, realtime token `null`; `accessTokenFor(h)`/`accessToken()` per §3.5 (persist-failed refusal before any read, recheck after it, Shape, `BEARER`, key never issued, first-issuer `issued`); `dataFetchFor`/`dataFetch` per §3.5's procedure (preparation; caller-signal registration then recheck; second guard; REST-base destination; `X-Retry-Count`; handle-bound must carry an issued user bearer; canonical header value; owner and `persistFailed`; register in `inflight` before the transport call; uppercase method; `redirect: 'error'`; detach on every refusal and rejection); `abortIssuer(r)`; `teardown()`.
- [ ] **4.2 Tests:** D1–D11, D13, D14, D15 data half (unit fixture whose selector differs from `current`; issue and `isTokenOwner` agree) (PG16), D16 for sign-out acceptance, persist failure and `dispose()` with the Expo-like double (PG17; the `endSession` row is in Task 5), D17 for all three bindings with the path-prefixed `dataUrl`, D18, D19 with the React Native `Headers` constructor installed for the whole path (PG27), D20 same-core fixture.
- [ ] **Mutations:** (a) skip the post-preparation guard → D13 case: an **unbound** `host.dataFetch` with a valid destination whose `method` getter disposes the host → refused `host disposed`, zero transport (PG21); (b) skip `inflight` registration → D16 sign-out row red; (c) accept the key on a handle binding → D19 red; (d) drop the `BEARER` check at issue → D19 whitespace case red; (e) skip the destination check for `dataClient(null)` → D17 red; (f) forward `init.method` unchanged → lowercase `patch` case red; (g) let `issued` remap → D8/D20 red.
- Commit: `TAW-59: HOST-2 data client`.

## Task 5 — Session reads, end and persist failure (§3.6)

- [ ] **5.1** `session.ts`: refusal table; `carried` captured once at entry (a throwing getter or non-finite value → `bad deadline`); timed operation per §3.6 start steps 1–5 and continuation checks; classification with fresh raw evidence (`try { await rawStorage.getItem }`, recheck owner/record/latch in that continuation); `readSession` (`ReadResult` with `deadline`, `transient.reason`, entry-only `carried ?? 0`); `sessionConfirmed` produced with the captured revision through `clients.enqueue` (PG4); `sessionOf`; `sessionStatus`; `endSession` (`await null` first; O-21 no-read end; check read); **COMMIT END as three distinct operations (PG2):** (i) mark the operation inert — `op.settled = true`, remove it from the pending set, **without** resolving the caller; (ii) clear its timer through `callClock` (a throw counted and ignored), take the final sample `t = callClock(() => clock.now())` (a throw, non-finite `t` or `t ≥ op.deadline` → result `timeout`, no end), recheck `core.disposed`, `isOwner(h)`, `owner() === r` (→ `stale`, no end), and otherwise run the END TRANSITION with no clock call in between (result `ended`); (iii) resolve the caller exactly once with the chosen result. END TRANSITION through `core.endOwner` in the §3.6 order with `commitFallback` on an enqueue refusal. `retryCleanup` through `core.claimRetry`, owner-independent. `teardown()` settles every pending operation `stale`.
- [ ] **5.2 Tests:** E1–E12, E14–E16 as spec §8 (E13 does not exist in the spec) (PG38), and: D16's `endSession` row (PG17); E2 cases for a throwing deadline getter, a throwing and a non-finite **final** COMMIT END sample, an overdue held read with the persist latch set; E4 with a revision change between enqueue and drain (PG33); ticker stopped after a real `endSession` (PG31); E15 in `coldStart.test.ts` with the durable marker and native map **snapshotted at each cut** and fresh queues seeded from the snapshot (PG30). Run D12 last, after the D16 `endSession` row exists.
- [ ] **Mutations:** (a) classify `ended` without fresh evidence on `readSuspect` → E1 cooldown row red; (b) re-read `opts.deadline` after the yield → E6 HG72 red; (c) resolve the caller inside step (i) → a unit control whose clock double invokes the captured timer callback from `clearTimeout` and records whether the operation was already inert → the caller receives `ended` when the final sample says `timeout`, and the recorded inert flag is asserted true (PG2, PG22); (d) skip the final clock sample → E6 HG92 red; (e) run the O-21 end synchronously → E6 HG28 red; (f) require an owner in `retryCleanup` → E9 owner-free case red; (g) submit the read when the carried budget is spent → E2 HG29 red; (h) send `sessionConfirmed` directly to listeners instead of `clients.enqueue` → E4 revision-change case red.
- Commit: `TAW-59: HOST-2 session reads and session end`.

## Task 6 — No app wiring and final evidence (F1, F2)

- [ ] **6.1** `host2Wiring.test.ts` (F1; PG34): reuse `noAppChange.test.ts`'s AST resolution approach (TypeScript `resolveModuleName` with the project `tsconfig` aliases) over every `.ts/.tsx/.js/.jsx` file under `apps/mobile/src` outside `__tests__` and `features/auth/host`, covering static and dynamic imports, `require`, re-exports, import-equals and import types. Controls: `fixtures/host2JsImport.fixture.js` importing the host through an alias and through a re-export is detected when the scan is pointed at it.
- [ ] **6.2 Before the final commit, operator (PG54):** re-run the R-4 table against the integration target and record `.clh/evidence/TAW-59/r4-final.md` (any row that differs from the planning-time result stops the task and is escalated before the final commit, PG55); then `git status --porcelain --untracked-files=all` lists only canonical-allowlist paths (PG11).
- [ ] **6.3 Final commit:** `TAW-59: no app wiring and final evidence`. This commit is the **candidate**; any later commit voids 6.4 and 6.5.
- [ ] **6.4 F2, operator, on the candidate SHA (PG11, PG12):**
  - `git diff --name-status --no-renames $BASE <candidate>`: every `A` path is an "added" entry, every `M` path a "modified" entry, no `D`, `R`, `C` or `T`; a clean tree;
  - content review: modified host modules change only as spec §3.8's table; `testHost.ts` and `harness.ts` keep every existing export, signature and default (the additive-option contract, judged by behaviour rather than line layout) (PG13);
  - `installGuard.ts`, `cleanup.ts`, `secureStorage.ts`, `lib/supabase.ts`, `package.json`, `package-lock.json` byte-identical to `BASE`;
  - candidate validation: the Checks and `npm run test:integration -- --json` (operator-supplied environment) on the candidate SHA; every baseline test identity (suite path, full name) is present with the same status, and every added identity is a HOST-2 test from this plan (PG35);
  - results recorded secret-free in `.clh/evidence/TAW-59/final-<sha>.md`.
- [ ] **6.5 Independent exact-commit review** on the candidate SHA. Task 6 ends here. Integration regression then runs on the prepared merge commit and tree per the workflow's Integration row, and the verified commit and tree are carried through the normal CLH merge flow (PG47).

## Implementation notes (O-22; settled while writing the tests)

PG25 (probe observation points), PG26 (C5 milestones via the existing view spy), PG27 (RN `Headers` for D9/D19), PG28 (interceptor at suite boundary), PG29 (F4 recipes), PG30 (E15 snapshots), PG31 (stop rejection, attach/unsubscribe throws, inert unsubscribe, frozen envelopes), PG32 (zero subscriptions on throwing configuration; abort during registration; listener cleanup on rejection; façade-cache release; SDK URL rule), PG33 (timed-result variants), PG34 (JS import forms), PG35 (identity inventory) — each is folded into the task above where it applies; remaining recipe details are the implementer's, behaviour per spec.

## Spec test index

| Spec tests | Task | File |
|---|---|---|
| Probes P_S2, P_S9, P_S15, P_T1, P_X1 | 0.4 | `host2Probe.test.ts` |
| F3 (HOST-1 half), F4, F5, D15 (core half), selection rule, read fence | 2 | `host1Seams.test.ts` |
| C1–C13, F3 (HOST-2 half), composition and teardown | 3 | `clients.test.ts` |
| D1–D11, D13, D14, D15 (data half), D16 (three rows), D17–D20 | 4 | `data.test.ts` |
| E1–E12, E14, E16, D16 (`endSession` row), D12 (last) | 5 | `session.test.ts`, `data.test.ts` |
| E15 | 5 | `coldStart.test.ts` |
| F1, F2 | 6 | `host2Wiring.test.ts` + operator evidence |

E13 is not used (the spec has no E13).

## Acceptance criteria

| Criterion | Tasks | Tests |
|---|---|---|
| H2-AC1 retired client delivers no events; ticker stops | 3, 5 | C2–C5, C8, C9; ticker after `endSession` |
| H2-AC2 no token from a client that lost ownership, checked at dispatch (O-23 boundary) | 4, 5 | D2–D20, E7 |
| H2-AC3 H2, H8, A3, G10(b) implemented and tested against the installed SDK; classification incl. persist failure (O-11, O-21) | 2–5 | C6–C13, D1–D20, E1–E12, E14–E16, F5 |
| H2-AC4 no app behaviour change; existing tests unchanged | 2, 3, 6 | C1, E16, F1–F4 |

## Disposition of plan-gate findings

| Findings | Disposition |
|---|---|
| PG1–PG5 | Repair 1: composition passes only `clock`, `storageKey`, lifecycle; configuration read once; Task 3 defines module seams (`abortIssuer`, `teardown`, `enqueue`) and neutral data/session factories; COMMIT END as three operations |
| PG6–PG12 | Repair 1: canonical repo-relative allowlist; "Execution workflow" (operator steps before dispatch, probes as the first dispatched task, Codex writes without commits, Claude commits, operator mutations and evidence, exact-candidate review); live approval binding; BASE and baseline recovery; status-bearing F2; operator-run integration with unrecorded environment values |
| PG13–PG24 | Repair 1 (non-blocking, folded in): helper forwarding, fixture self-test, F3 both modes, D15 halves, D16 split, task sequence, mutations PG19–PG22, P_S15 and P_X1 recipes |
| PG25–PG38 | Implementation notes, tech stack versions, HOST-1-mode wording, test index |
| PG55 (Fable final check) | Applied after the PASS: an R-4 row that differs stops Task 6 before the final commit |
| PG52–PG54 (narrow check 3) | Repair 4: harness resume-status allowlist on resume and repair; current, unrevoked approval verified at every B1 (fail closed); Task 6 order R-4 and path check → final commit (candidate) → F2 → exact-commit review → integration |
| PG46–PG51 (narrow check 2) | Repair 3: provisional green is `tsc` and Jest only; Task 6 ends at candidate validation and review, regression on the prepared merge; complete criteria-list comparison; live `READY` check; `npm ci` in the integration worktree; startup wording removed |
| PG39–PG45 (narrow check 1) | Repair 2: AppState `remove()` isolated in the dispose hook; `marker` passed to `createSession`; procedural worktree route as TAW-57/TAW-30 (no harness dispatch checkpoint; per-task commits valid); Codex runs `tsc` and Jest, Claude runs lint before each commit; `--json` only for Jest; archived-criteria hash plus normalized live comparison and separate implementation-approval digest; regression gates on the prepared merge commit and tree. Non-blocking PG22, PG23, PG25 recipes adjusted |
