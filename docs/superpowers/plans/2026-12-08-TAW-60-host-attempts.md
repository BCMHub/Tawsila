# TAW-60 (HOST-3) Sign-in Attempts and App Switch-over — Implementation Plan

> **For implementers:** Use superpowers:executing-plans and superpowers:test-driven-development. Follow "Execution workflow" and the tasks in order. Each source task adds compiling, behaviour-neutral stubs and its tests, records a **red** run that fails at the intended assertions, implements, records a provisional green, is committed, and then has its control mutations run from the committed tree. Claude authored this plan under TAW-63 in one pass (budget decision O-50) and repaired it after plan-gate attempt 1 (O-52: restructure only, no new design); Codex gates it.

LANE: Critical — auth/session. TAW-63 is the Standard docs-only authoring card.

**Goal** — Build the sign-in attempt lifecycle on the merged host (HOST-1 + HOST-2), rewrite `AuthProvider` as a view of the host, and switch the app's call sites over to the host, with the observable changes of spec §6 and nothing else.

**Architecture** — One new host module `apps/mobile/src/features/auth/host/attempt.ts` composed in `index.ts` (HOST-2 mode), small seams in `state.ts`, `views.ts`, `session.ts` (spec §3.1) and the O-42 hardening in `session.ts`/`data.ts`; a rewritten `AuthProvider.tsx` (spec §§3.10–3.11); production wiring and call sites in `lib/supabase.ts`, `app/_layout.tsx`, `requests/attemptSession.ts`, `onboarding/useSessionEmail.ts` (spec §3.13). Tests use the real host with the installed `AuthClient`, the real `secureStorage` over an inspectable fake, the real marker over a mocked file, a fake AppState and the harness clock (spec §8).

**Tech stack** — As the TAW-59 plan (`docs/superpowers/plans/2026-12-07-TAW-59-host-clients.md`, "Tech stack"): TypeScript strict, Expo / React Native, `jest-expo`, `@supabase/*` 2.118.0, Jest (`npm test` = `jest --runInBand`), Node 24 (`.nvmrc`). Versions are re-read at baseline (0.3).

- Spec: [2026-12-08-TAW-60-host-attempts-design.md](../specs/2026-12-08-TAW-60-host-attempts-design.md) at `09a4a35`, blob `80058d43d94b3823afc0361d6e5cdf4fc2d3662e`; spec gate PASS (attempt 7, `docs/superpowers/gates/TAW-60-spec-gate.md`); approved by the owner 2026-12-08.
- Criteria: external `.clh/evidence/TAW-63/criteria-TAW-60-rev1.md`, SHA-256 `b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c` (H3-AC1–H3-AC4).
- Builds on: HOST-1 and HOST-2 specs and plans on `main`; host code on `main` `fd8a8e3`. Their red/green, anchored-selection, mutation and coverage-table rules are reused where cited.
- "§n" refers to the TAW-60 spec; "A/B/C n" to its tests (§8); "PTn" to this plan's gate findings. Commands run from `apps/mobile` unless stated.

## Global constraints

- **Implement exactly the spec.** Any behaviour, signature or assertion that has to differ from the spec stops the work and goes back to a spec revision. Owner decisions O-1–O-51 (spec §1) are binding; residuals R6, R9, R12–R17 (spec §7 and HOST-2 §7) are accepted and are not "fixed" here.
- **Blocking bar (O-40).** Test set-up details are settled by the implementer while writing those tests; the behaviour each case asserts is binding.
- **Do not restate merged behaviour.** Where the spec defers to HOST-1/HOST-2 (e.g. start-up rules, HOST-1 §3.6), the code calls the merged module; no task re-implements or paraphrases it.
- **Canonical allowlist.** One list of repo-relative exact paths (no wildcards), used verbatim for TAW-60's `allowedPaths`, the B1 overlap check and the final evidence (spec §5):
  - modified: `apps/mobile/src/features/auth/host/index.ts`, `apps/mobile/src/features/auth/host/state.ts`, `apps/mobile/src/features/auth/host/views.ts`, `apps/mobile/src/features/auth/host/session.ts`, `apps/mobile/src/features/auth/host/data.ts` (O-42 hardening only), `apps/mobile/src/features/auth/AuthProvider.tsx`, `apps/mobile/src/lib/supabase.ts`, `apps/mobile/src/app/_layout.tsx`, `apps/mobile/src/features/requests/attemptSession.ts`, `apps/mobile/src/features/onboarding/useSessionEmail.ts`, `apps/mobile/src/__tests__/auth/AuthProvider.test.tsx`, `apps/mobile/src/__tests__/auth/ownership.test.tsx`, `apps/mobile/src/__tests__/auth/refresh.test.tsx`, `apps/mobile/src/__tests__/auth/routing.test.tsx`, `apps/mobile/src/__tests__/auth/providerScreen.test.tsx`, `apps/mobile/src/__tests__/auth/providersUnavailable.test.ts`, `apps/mobile/src/__tests__/auth/installGuard.test.ts`, `apps/mobile/src/__tests__/auth/host/host2Wiring.test.ts`, `apps/mobile/src/__tests__/auth/host/testHost.ts`, `apps/mobile/src/__tests__/onboarding/sessionEmail.test.tsx`, `apps/mobile/src/__tests__/requests/requestRoutes.test.tsx`, `apps/mobile/src/__integration__/auth.integration.test.tsx`;
  - added: `apps/mobile/src/features/auth/host/attempt.ts`, `apps/mobile/src/__tests__/auth/host/host3Seams.test.ts`, `apps/mobile/src/__tests__/auth/host/attempt.test.ts`, `apps/mobile/src/__tests__/auth/host/promotion.test.ts`, `apps/mobile/src/__tests__/auth/provider.test.tsx`, `apps/mobile/src/__tests__/auth/callSites.test.tsx`, `apps/mobile/src/__tests__/helpers/hostProviderFixture.tsx`;
  - deleted: `apps/mobile/src/__tests__/auth/host/noAppChange.test.ts` (its install-guard checks move to `installGuard.test.ts`), `apps/mobile/src/__tests__/helpers/fakeAuthClient.ts` (only once no test imports it).
  Every other file — including the four data API modules, `installGuard.ts`, `secureStorage.ts`, `providers.ts`, screens, `cleanup.ts`, `clients.ts`, `startup.ts`, `signOut.ts`, `package.json`, `package-lock.json` — stays byte-identical. None of the entries overlaps `docs/superpowers/**`.
- **Constants.** Attempt deadline and derive deadline 15 000 ms; cleanup publication deadline as merged (15 000 ms); start-up as merged (20 000 ms). Clock: HOST-2's clock contract (O-43); production uses `Date.now` and platform timers.
- **Not in this card:** TAW-9-side inputs (O-34), error-screen sign-out (TAW-52, O-39), screen-action owner binding (TAW-65, R16), error reporting (TAW-66).

## Execution workflow

As the TAW-59 plan "Execution workflow" (procedural worktree `feat/TAW-60` at `.clh-worktrees/TAW-60`, created by the attended operator from the integration HEAD; Codex per task with `codex exec -s workspace-write -C <worktree>`, model and effort from CLH `task_routing`, one fresh session per task, one run at a time, no commits, no git index writes, no lint; Claude reviews, runs the full Checks and commits; the operator runs the control mutations from the committed clean tree; final candidate, independent exact-commit review on that SHA; integration via `prepareIntegration` with the owner's OK; push/PR/merge only with the owner's OK), with every `TAW-59`/`TAW-62` replaced by `TAW-60`/`TAW-63` and evidence in `.clh/evidence/TAW-60/`. **Each Codex run's allowlist is the canonical list entries its task names** (lesson from TAW-59: a run that touches a file its task needs but its allowlist omits is stopped). On any failure in 0.1–0.3, stop before the first Codex task, persist what failed and get owner reconciliation (TAW-59 plan rule).

## Checks

As the TAW-59 plan "Checks": `npx --no-install tsc --noEmit`, `npm test -- --waitForUnhandledRejections`, `npm run lint`, all exit 0, before every commit and after the mutations; red runs at new assertions against behaviour-neutral stubs; anchored `-t '^<describe> <ID>$'` selection with exactly one executed test; titles start with the spec test or finding ID (`A7_attemptDeadline`, `B5_appActiveEndsFailedOwner`). Before its first red run, each task lists every test ID it adds as `stub-red` or with the mutation letter whose red run fails at it; every test that awaits a hold, an SDK event, a queue drain or a callback is mutation-red. The integration suite (`npm run test:integration`) runs at baseline, at the end of Task 4 and on the merge commit, with the operator-supplied local values (never recorded).

## R-4 allowlist check (against main fd8a8e3)

| Rule | Checked on main | Result |
|---|---|---|
| Host modules | `host/` = `cleanup, clients, data, index, session, signOut, startup, state, views` | `attempt.ts` added; `cleanup`, `clients`, `startup`, `signOut` unchanged |
| App call sites | `getSupabase` users: `app/_layout.tsx`, `rides/api.ts`, `rides/rideConfig.ts`, `requests/api.ts`, `onboarding/api.ts`, `requests/attemptSession.ts`, `onboarding/useSessionEmail.ts`; `adaptAuthClient` production consumer only `_layout.tsx` | API modules keep `getSupabase()` (shim, §3.13) and stay unchanged; `attemptSession.ts`, `useSessionEmail.ts`, `_layout.tsx`, `lib/supabase.ts` change |
| Test consumers of the old exports | `__integration__/auth.integration.test.tsx` imports `adaptAuthClient` (line 7); `routing.test.tsx` and `requestRoutes.test.tsx` mock `getSupabase`/`adaptAuthClient`; `sessionEmail.test.tsx` mocks `getSupabase().auth` | All in the canonical list; migrated in Task 4 |
| Guard tests | `noAppChange.test.ts`: T14 app-import ban (`T14_clean`, `T14_appTree`) and the install-guard controls `PG31_factoryReads`, `PG31_factoryWrites`, `PG31_singletonReads`, `PG31_singletonWrite`, `PG31_guardOverride`, `PG36_guardAliasOverride`, `PG37_unlistedFunction`, `PG37_exportedHelper`, `PG37_helperReference`; `host2Wiring.test.ts` `F1_noAppImport` | Changed in Task 4 per spec §8 inventory |
| Tests that mount the provider over the fake client | `AuthProvider`, `ownership`, `refresh`, `providerScreen`, `providersUnavailable` tests | All in the canonical list |
| Runtime and scripts | `.nvmrc` 24; `test`, `test:integration`, `lint` | Used as is |

Task 4 re-runs this check against the integration target before its commit (the last commit of the card).

## Review focus

- Every attempt continuation fences after each `await`, after each commit and before each submission; the admission deadline only gates initial work results; timer callbacks defer in rounds (§3.2).
- Promotion: write then ordered read whatever the verdict; inert in the commit, resolved once after delivery; the same handle survives; `committedRev` is a number only for the owner promoted by an attempt (§3.5).
- Abandonment: retire, clear, post, reserve with `drain`, revoke once in either order; nothing abandons after hand-off (§3.6).
- Provider: rendering is a pure function of the snapshot plus local work; one serial queue per mount, termination first, origin-bound items, `committedRev` cutoff; every public promise settles once and never waits on detached work (§§3.10–3.11).
- Call sites: the shim chooses the façade **when the builder is created** (§3.13): a builder created during an attempt or `signingOut` is a refused builder, never `dataClient(null)`; the merged anonymous façade has no dispatch-time host check (`data.ts` 174), so the guarantee is at builder creation. Status rule at the named points (§3.13).

## Task 0 — Admission, baseline and probe

- [ ] **0.1 B1** — as TAW-59 plan 0.1 with: TAW-63 is DONE (`syncPending` false); the criteria file hashes to `b609f0b4…691c` and matches the live TAW-60 card after normalization; TAW-60's live status is **`READY` at initial admission**, and a status in the resume allowlist only on resume and repair (TAW-59 plan 0.1 item 2 (b2)); its implementation approval (given after TAW-63 is DONE) names TAW-60's live scope digest; the latest `Approved:` line of `docs/superpowers/gates/TAW-60-plan-gate.md` equals the persisted `.clh/evidence/TAW-63/approved-line.txt` and binds `authoringCard=TAW-63 implCard=TAW-60`, the spec and plan blobs at the integration HEAD, the authoring scope digest, the criteria hash and `figma=n/a`; TAW-60's `allowedPaths` equal the canonical allowlist. Record in `.clh/evidence/TAW-60/admission-<UTC>.md`.
- [ ] **0.2 Worktree and B2** — as TAW-59 plan 0.2 (`feat/TAW-60`, `.clh-worktrees/TAW-60`, `BASE` in `.clh/evidence/TAW-60/base.txt`).
- [ ] **0.3 Baseline** — as TAW-59 plan 0.3, including the integration run; record for both runners the test identity list **with execution status** (suite path, full name, status), needed by Task 4's inventory check.
- [ ] **0.4 Probes (first Codex task)** — `host3Seams.test.ts`. `P_url` is an **SDK probe**: a test-local `AuthClient` built with the §3.13 URL rule records that the installed SDK sends `/auth/v1/token` for a configured URL with and without a trailing `/`, compared with `createClient`'s own REST base; it does not test the production factory, whose endpoint assertion stays in C1 (Task 4). Control (inherited red-run workflow): the same probe pointed at a base without `/auth/v1` is run once and must fail at the endpoint assertion; record that run. `P_polyfill`: under the existing `react-native-url-polyfill/auto` import, `host.dataClient(null)` constructs without throwing (HOST-2 item 1, HG69). If `P_polyfill` fails, stop and return to the spec (it is a spec claim). Commit: `TAW-60: installed-package probes`.

## Task 1 — Host seams and O-42 hardening (§§3.1, 3.7, 3.9; O-42)

- **Files:** `state.ts`, `views.ts`, `session.ts`, `data.ts`, `host3Seams.test.ts`.
- [ ] **1.1** `state.ts`: `core.attempt` (frozen `{ id, phase, notice }`, fresh per visible change) and `Snapshot.attempt`; `Snapshot.committedRev` (`null` by default; its value and lifetime are set in Task 3); `selectOutcome()` pending-end rule also selects `abandon`; `claimRetry` accepts `abandon`; release rule `seq >= retryClaim.seq` for a bound claim; `core.retryPending()`.
- [ ] **1.2** `views.ts`: `retire()` calls a registered `onRecordRetired(r)` hook (no-op until Task 2 registers it); `retireLive` also retires the attempt record exposed by that hook.
- [ ] **1.3** `session.ts`: `retryCleanup` refused while `core.attempt !== null`; O-42 hardening per C6. `data.ts`: each `abort()` in `abortIssuer` is wrapped in its own `try/catch` so a throwing controller does not skip the rest.
- [ ] **Tests** (`host3Seams.test.ts`, core-only cases; see "Spec test index"): A14-core (an `abandon` outcome is claimable; a bound claim is released by a publication with a higher seq; `retryPending`), A15-core (a `postOutcome` hides neither an obligation nor a pending selected abandonment cleanup, with outcomes seeded through the core), a retained snapshot is unchanged after later commits (S1-45), merged `session.test.ts` 826–857 still passes unchanged (`canAdmit()` unchanged), and C6 as four named cases: `C6_classifyRejects` (a rejecting `classify` settles its operation), `C6_throwAfterInert` (a throw after `commitEnd` made the operation inert settles it once, no unhandled rejection; S3-21), `C6_abortIsolation` (a throwing `abort()` does not skip the remaining controllers), `C6_invalidPurpose` (an invalid `purpose` is refused).
- [ ] **Mutations:** (a) release only on `===` → A14-core release case red; (b) drop `abandon` from the pending-end rule → A15-core selection case red; (c) remove the per-controller `try/catch` → `C6_abortIsolation` red.
- Commit: `TAW-60: host seams and O-42 hardening`.

## Task 2 — Attempt lifecycle to hand-off, abandonment, disposal (§§3.2–3.3, 3.6, 3.8–3.9)

- **Files:** `attempt.ts`, `index.ts`, `attempt.test.ts`, `testHost.ts` (additive option to inject a provider-less attempt driver only if needed).
- [ ] **2.1** `attempt.ts`: module-local `active` slot; identifiers from `core.nextSeq`; fence (forward work only) and terminal predicates; re-entry/round rules; `endSlot`; `beginAttempt({ token, nonce })` (refusals, timer armed before the commit, single flight) with initial work steps 3–7 (marker first, pre-clear, create with failure baseline before `initialize`, exchange with the token observer, readback through `r.view.getItem(storageKey)`, hand-off commit making `r` current with `makeOwner` and `adopted`); `abandon` (one commit, `mustClean`, outcome, `reserve`/`runReserved`/`fallback` with `r.drain`, revocation once through a dead client); attempt timer and `expireAttempt`; `onRecordRetired`; dispose finalizer. `index.ts`: compose after `session`, register the finalizer and the retire hook, export the members of §3.14.
- [ ] **Tests** (`attempt.test.ts`, real-attempt cases; see "Spec test index"): A1–A7; A12-host (all of A12 except "unmount … abandons", which is a provider case); A13; A14-attempt (Retry refused during an attempt; admission refused while a claim is held); A15-attempt (consecutive real attempt failures get distinct `abandon:<n>` IDs); A16 for `preparing` (record-less), `exchanging`, `provisioning`, `held` and during the hand-off delivery; A18-attempt (`abandon` re-entry from a subscriber deferred and re-validated; `beginAttempt` in a round refused; `canAdmit()` and `snapshot()` agree after each round).
- [ ] **Mutations:** (a) skip the marker write → A2 red; (b) readback through `getSession()` instead of the view → A5(c) red (a second `/token`); (c1) **token-first order** (the grant's token is known when `abandon` runs): remove the revocation branch in `abandon` for a known token → A13 token-first case red on the revocation count (0, expected 1); (c2) **abandonment-first order** (the token arrives after `abandon`): remove the revocation branch of the token note for an abandoned slot → A13 abandonment-first case red on the revocation count (0, expected 1); (d) disposal control: move the hand-off result settlement after delivery without the post-commit fence → A16 "dispose during the hand-off delivery" red on the admission result (spec §3.3 step 7 hand-off, §3.9); (e) remove `mustClean` from abandonment → A12-host admission case red.
- Commit: `TAW-60: attempt lifecycle to hand-off`.

## Task 3 — Derive fencing and promotion (§§3.4–3.5)

- **Files:** `attempt.ts`, `state.ts` (`committedRev`), `promotion.test.ts`.
- [ ] **3.1** `beginDerive`, `isDeriveCurrent`, `invalidateDerive(id, seq)`, `hold` (derive-deadline fence), `expireDerive`, the internal `promoting → held` transition, and `promote(id, seq, userId)`: entry checks, own timer, write then ordered read whatever the verdict, identity and deadline check before each new read, view readback with the same-user Shape check, commit to `signedIn` with the promotion inert and resolved once after delivery.
- [ ] **3.2 `committedRev` lifetime (§3.5, PT4).** The promotion commit records `clients.sessionEventRev()` together with the promoted handle. `snapshot().committedRev` is that number only while that handle is the owner (§3.5: "a number for an owner promoted by an attempt, `null` otherwise"); it is `null` once the handle is no longer owned — `endSession(h)`, ownership loss when sign-out begins before retirement (merged `signOut.ts` 33), a user switch — and for an owner adopted at start-up. This rule applies to the snapshots the host publishes while live; after disposal `snapshot()` returns the last committed snapshot unchanged, including its `committedRev` (§3.9 dispose finalizer, A16: "last committed snapshot returned"). No other state field is added.
- [ ] **Tests** (`promotion.test.ts`, promotion and derive cases): A8–A11; A16-promoting (dispose during `promoting`); A17 (restart cases seeded with real marker bytes and session); A18-derive (`hold`/`invalidateDerive` re-entry deferred and re-validated; `beginDerive`/`promote` in a round refused); A19; A20; `PT4_committedRevLifetime` (after `'committed'` the snapshot's `committedRev` equals the recorded rev; it is `null` after `endSession(h)`, after sign-out begins and before retirement, and for a start-up-adopted owner; after `dispose()` following promotion, `snapshot()` is the last committed snapshot with its `committedRev` unchanged).
- [ ] **Mutations:** (a) skip the ordered read when the write rejects → A10 "rejects after changing the file" red; (b) resolve the promotion inside the commit → A11 dispose-during-delivery case red; (c) mint a new handle at promotion → A9-host identity red; (d) let `hold` accept an expired derive → A8 red; (e) keep the recorded rev after ownership loss → `PT4_committedRevLifetime` sign-out case red.
- Commit: `TAW-60: derive fencing and promotion`.

## Task 4 — Provider, production wiring, call sites, guards and existing tests: one green batch (§§3.10–3.11, 3.13, §8 inventory)

The provider API change, the production factory, the root, the call sites, the guard-test changes and every existing-suite migration land in **one task and one commit**, so no commit exists in which an old prop, `adaptAuthClient`, or a merged guard conflicts with the new code (PT5, PT6). There are no compatibility stages. The task may be dispatched as consecutive Codex runs on the same uncommitted tree (each with the canonical entries listed here); the Checks and the integration suite must pass once, at the end of the task, before the commit.

- **Files:** `AuthProvider.tsx`, `lib/supabase.ts`, `app/_layout.tsx`, `requests/attemptSession.ts`, `onboarding/useSessionEmail.ts`, `hostProviderFixture.tsx`, `provider.test.tsx`, `callSites.test.tsx`, `installGuard.test.ts`, `host2Wiring.test.ts`, `noAppChange.test.ts` (deleted), `AuthProvider.test.tsx`, `ownership.test.tsx`, `refresh.test.tsx`, `routing.test.tsx`, `providerScreen.test.tsx`, `providersUnavailable.test.ts`, `sessionEmail.test.tsx`, `requestRoutes.test.tsx`, `auth.integration.test.tsx`, `fakeAuthClient.ts` (deleted only if nothing imports it).
- [ ] **4.1 Production factory** (`lib/supabase.ts`, §3.13): memoized `getHost()` (deps of §3.13, auth URL rule, today's storage key, `onOwnershipLost(clearPendingAttempts)` registered once at creation); test-only `setHostForTests`/reset so the fixture and the call sites share one host; `getSupabase()` shim (façade chosen at builder creation, refused builder during an attempt or `signingOut`, status rule at build); `adaptAuthClient` removed.
- [ ] **4.2 Provider** (`AuthProvider.tsx`, §§3.10–3.11): props `{ host, providers }` with `host` defaulting to `getHost()` (§3.10 Interface); on mount `host.start()` (idempotent, `startup.ts` 182–188), `host.subscribe`, `host.onEvent`; rendering table and local overrides; invocations with once-only settlement; status rule first; observer-started derives; sign-in with the per-invocation sheet finalizer and revision-scoped notice; derive with one budget, deadline timer on `host.clock`, abort controller, post-query check, envelope mapping, outcome and publication fences; serial queue (origin-bound items, termination first, coalescing, follow-up derive, `committedRev` cutoff, attempt phases run only the status rule); termination (O-46 rule 5); remount, unmount, Retry dispatch table. Public types and `useAuth()` unchanged. `hostProviderFixture.tsx` per §3.13 (real host, inspectable `SecureStore` fake with per-key per-operation faults, separate adapter and marker per test, provider unmount separate from host teardown).
- [ ] **4.3 Root and call sites** (§3.13): `_layout.tsx` renders `<AuthProvider host providers>` and drops the `onAuthStateChange` effect; `attemptSession.ts` and `useSessionEmail.ts` per §3.13.
- [ ] **4.4 Guards** (spec §8 inventory, PT6): delete `noAppChange.test.ts`; its T14 cases (`T14_clean`, `T14_appTree`) retire with it (their purpose ends with this card, §8); its install-guard controls `PG31_factoryReads`, `PG31_factoryWrites`, `PG31_singletonReads`, `PG31_singletonWrite`, `PG31_guardOverride`, `PG36_guardAliasOverride`, `PG37_unlistedFunction`, `PG37_exportedHelper`, `PG37_helperReference` move unchanged (same IDs, same assertions) into `installGuard.test.ts`; `host2Wiring.test.ts` `F1_noAppImport` allows exactly the edge `lib/supabase.ts → features/auth/host` and keeps its existing detection controls (any other app import of the host is still detected).
- [ ] **4.5 Existing-suite migration** (spec §8 inventory): re-base `AuthProvider`, `ownership`, `refresh`, `providerScreen`, `providersUnavailable`, `sessionEmail` tests on `hostProviderFixture`; give `routing` and `requestRoutes` a root host double (configuration case driven by missing environment values); move `auth.integration.test.tsx` off `adaptAuthClient` onto the real host over the local server with live Auth and REST pass-through. Apply exactly the named changes of spec §8 (1)–(8). **Named conflicts (PT7)**, each migrated as stated and nothing else:
  - `AuthProvider.test.tsx` "late abandoned SIGNED_IN never opens protected state" (merged 239–251): the merged test waits for notice `provider_failed` while the cleanup is held. Under B10 (§6) a pending abandonment cleanup shows `checking`, and `signed_out` + the exchange notice follow the verified cleanup. Migrated: assert `checking` while the cleanup is held, then `signed_out` + `provider_failed` after it is released. Kept: the recorded states never contain `needs_profile` or `ready_to_browse` (no late protected route, no late state restore), and storage is cleared at the end.
  - `refresh.test.tsx` "deferred SIGNED_OUT is processed when a silent refresh times out" (merged 68–84): the `signOut({ scope: 'local' })` assertion becomes §8 (3) — one verified clear of the session key and no `/logout` request; ordering per §8 (6) (termination first). Every state assertion is kept.
  - The tests named in §8 (1), (2), (5), (7), (8) are migrated as §8 states for each.
  Any other assertion that cannot be kept unchanged on the fixture stops the task and returns to the spec; it is not changed silently.
- [ ] **Tests** (provider and call-site cases; see "Spec test index"): `provider.test.tsx` B1–B13, A9-route (the route is published only after `'committed'`, HG21/HG47), A12-unmount (unmount in `preparing`/`exchanging` abandons); `callSites.test.tsx` C1–C5.
- [ ] **Red run:** every added A/B/C test runs red against behaviour-neutral stubs of the new exports before 4.1–4.3 are implemented (inherited rule, "Checks").
- [ ] **Mutations:** (a) derive before a pending termination → B8 order case red; (b) apply events with `rev <= committedRev` → B8 cutoff case red; (c) let a stale sheet finalizer clear `local` → B2 two-sheet case red; (d) publish a route without the HG33 check → B12 red; (e) start an automatic derive for a live `held` → B9 red; (f) shim uses `dataClient(null)` during `signingOut` → C2 red; (g) register the cutoff in a root effect instead of `getHost()` → C5 after-unmount case red; (h) email hook applies a read for a lost owner → C4 red; (i) `F1_noAppImport` allowlist widened to any `lib/` file → its detection control red.
- [ ] **4.6 Inventory evidence (PT8)** — in `.clh/evidence/TAW-60/test-inventory.md`:
  - identity and status: compare the baseline lists of both runners (0.3) with the task-end runs (`--json`): every retained identity is present with status `passed`; every removed or renamed identity maps to a named spec §8 change, to a moved control of 4.4, or to the T14 retirement; an unmapped removal is a plan failure;
  - assertion level: for every edited or moved test, a row per changed assertion (old assertion → new assertion, or the spec §8 item that removes it); a retained test whose assertion count drops without a row is a plan failure;
  - no `.skip`, `.todo`, `.only`, `xit` or `xdescribe` in any file of the canonical list. <!-- gate:allow-placeholder -->
- [ ] **4.7 Before the commit, operator (PT10):** re-run the R-4 table against the integration target and record `.clh/evidence/TAW-60/r4-final.md` (a row that differs from this plan stops the task); `git status --porcelain --untracked-files=all` lists only canonical-allowlist paths; run the full Checks and `npm run test:integration` on the task-end tree.
- Commit: `TAW-60: provider, call sites and existing tests on the host`. This commit is the **candidate**; any later commit voids Task 5.

## Task 5 — Final evidence on the candidate (no commit)

- [ ] On the candidate SHA: `git diff --name-status --no-renames $BASE <candidate>` touches only the canonical allowlist (added, modified, deleted as listed); the four data API modules, `installGuard.ts` and `secureStorage.ts` are byte-identical; the Checks and `npm run test:integration -- --json` pass; every baseline identity of both runners is present with the same execution status except those mapped in 4.6; every spec test row A1–A20, B1–B13, C1–C6 (including each split part in "Spec test index") maps to a named test that **executed and passed** in the candidate runs. Record `final-<sha>.md` with these results and the coverage table. Independent exact-commit review on that SHA (fresh reviewer, read-only). Stop: integration needs the owner's OK.

## Spec test index

Cases are split by the behaviour they need (PT2): core-only cases in Task 1, real-attempt cases in Task 2, promotion and derive cases in Task 3, provider and call-site cases in Task 4.

| Spec test | Part | Task | File |
|---|---|---|---|
| A1–A7, A13 | whole | 2 | `attempt.test.ts` |
| A8, A10, A11, A17, A19, A20 | whole | 3 | `promotion.test.ts` |
| A9 | host (state, same handle, same façade, pending request completes after promotion, bridge and ticker untouched) | 3 | `promotion.test.ts` |
| A9 | route published only after `'committed'` | 4 | `provider.test.tsx` |
| A12 | host (one transition, idempotent, nothing abandons in `provisioning`/`held`) | 2 | `attempt.test.ts` |
| A12 | unmount in `preparing`/`exchanging` abandons | 4 | `provider.test.tsx` |
| A14 | core (`abandon` claimable, bound-claim release by higher seq, `retryPending`) | 1 | `host3Seams.test.ts` |
| A14 | Retry refused during an attempt; admission refused while a claim is held | 2 | `attempt.test.ts` |
| A15 | `postOutcome` hides neither an obligation nor a pending selected abandonment | 1 | `host3Seams.test.ts` |
| A15 | distinct `abandon:<n>` IDs for consecutive real attempts | 2 | `attempt.test.ts` |
| A16 | `preparing`, `exchanging`, `provisioning`, `held`, hand-off delivery | 2 | `attempt.test.ts` |
| A16 | `promoting` | 3 | `promotion.test.ts` |
| A18 | `abandon` re-entry; `beginAttempt` in a round; `canAdmit()`/`snapshot()` agreement | 2 | `attempt.test.ts` |
| A18 | `hold`/`invalidateDerive` re-entry; `beginDerive`/`promote` in a round | 3 | `promotion.test.ts` |
| PT4 `committedRev` lifetime | whole | 3 | `promotion.test.ts` |
| B1–B13 | whole | 4 | `provider.test.tsx` |
| C1–C5 | whole | 4 | `callSites.test.tsx` |
| C6 | four named cases | 1 | `host3Seams.test.ts` |
| §8 existing-test inventory | whole | 4 | listed suites + `test-inventory.md` |

## Acceptance criteria

| Criterion | Tasks |
|---|---|
| H3-AC1 behaviour preserved | 2–4 (A-, B-, C-tests; inventory evidence 4.6), 5 (status parity on the candidate) |
| H3-AC2 bounded results, Retry, no unhandled rejection | 1–4 (C6, A7, A8, A10, A16, B3–B7, B13), Checks with `--waitForUnhandledRejections` |
| H3-AC3 H7 + attempt part of H10 | 1–4 |
| H3-AC4 observable changes limited to spec §6 | 4 (per §6 test column), 5 (diff limited to the allowlist) |

## Disposition of plan-gate findings

| Finding | Where |
|---|---|
| PT1 READY at initial admission | 0.1 |
| PT2 tests split by dependency | Tasks 1–4 Tests; "Spec test index" |
| PT3 mutations that go red | Task 2 mutations (c1), (c2), (d) |
| PT4 `committedRev` bound to the promoted owner | 3.2; `PT4_committedRevLifetime`; Task 3 mutation (e) |
| PT5 one green batch | Task 4 (former Tasks 4–6 merged; `host` default and `host.start()` in 4.2) |
| PT6 guards with the first production import | 4.4 |
| PT7 named migration conflicts | 4.5 |
| PT8 assertion-level mapping and status parity | 0.3, 4.6, Task 5 |
| PT9 SDK probe and control | 0.4 |
| PT10 R-4 rows; check before the last commit | R-4 table; 4.7 |
| PT11 C6 four cases | Task 1 Tests |
| PT12 review rule at builder creation | Review focus |
| PT13 `committedRev` after disposal | 3.2; `PT4_committedRevLifetime` dispose case |
