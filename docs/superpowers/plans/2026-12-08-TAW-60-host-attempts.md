# TAW-60 (HOST-3) Sign-in Attempts and App Switch-over — Implementation Plan

> **For implementers:** Use superpowers:executing-plans and superpowers:test-driven-development. Follow "Execution workflow" and the tasks in order. Each source task adds compiling, behaviour-neutral stubs and its tests, records a **red** run that fails at the intended assertions, implements, records a provisional green, is committed, and then has its control mutations run from the committed tree. Claude authored this plan under TAW-63 in one pass (budget decision O-50); Codex gates it.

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

As the TAW-59 plan "Checks": `npx --no-install tsc --noEmit`, `npm test -- --waitForUnhandledRejections`, `npm run lint`, all exit 0, before every commit and after the mutations; red runs at new assertions against behaviour-neutral stubs; anchored `-t '^<describe> <ID>$'` selection with exactly one executed test; titles start with the spec test or finding ID (`A7_attemptDeadline`, `B5_appActiveEndsFailedOwner`). Before its first red run, each task lists every test ID it adds as `stub-red` or with the mutation letter whose red run fails at it; every test that awaits a hold, an SDK event, a queue drain or a callback is mutation-red. The integration suite (`npm run test:integration`) runs at baseline, after Task 6 and on the merge commit, with the operator-supplied local values (never recorded).

## R-4 allowlist check (against main fd8a8e3)

| Rule | Checked on main | Result |
|---|---|---|
| Host modules | `host/` = `cleanup, clients, data, index, session, signOut, startup, state, views` | `attempt.ts` added; `cleanup`, `clients`, `startup`, `signOut` unchanged |
| App call sites | `getSupabase` users: `app/_layout.tsx`, `rides/api.ts`, `rides/rideConfig.ts`, `requests/api.ts`, `onboarding/api.ts`, `requests/attemptSession.ts`, `onboarding/useSessionEmail.ts`; `adaptAuthClient` only in `_layout.tsx` | API modules keep `getSupabase()` (shim, §3.13) and stay unchanged; `attemptSession.ts`, `useSessionEmail.ts`, `_layout.tsx`, `lib/supabase.ts` change |
| Guard tests | `noAppChange.test.ts` (T14 app-import ban, PG31 install-guard checks); `host2Wiring.test.ts` `F1_noAppImport` | Deleted / changed per spec §8 inventory |
| Tests that mount the provider over the fake client | `AuthProvider`, `ownership`, `refresh`, `providerScreen`, `providersUnavailable` tests; `routing` and `requestRoutes` mock the old exports | All in the canonical list |
| Runtime and scripts | `.nvmrc` 24; `test`, `test:integration`, `lint` | Used as is |

Task 7 re-runs this check against the integration target before the final commit.

## Review focus

- Every attempt continuation fences after each `await`, after each commit and before each submission; the admission deadline only gates initial work results; timer callbacks defer in rounds (§3.2).
- Promotion: write then ordered read whatever the verdict; inert in the commit, resolved once after delivery; the same handle survives (§3.5).
- Abandonment: retire, clear, post, reserve with `drain`, revoke once in either order; nothing abandons after hand-off (§3.6).
- Provider: rendering is a pure function of the snapshot plus local work; one serial queue per mount, termination first, origin-bound items, `committedRev` cutoff; every public promise settles once and never waits on detached work (§§3.10–3.11).
- Call sites: the shim never sends an anonymous request while an owner, attempt or sign-out exists; status rule at the named points (§3.13).

## Task 0 — Admission, baseline and probe

- [ ] **0.1 B1** — as TAW-59 plan 0.1 with: TAW-63 is DONE (`syncPending` false); the criteria file hashes to `b609f0b4…691c` and matches the live TAW-60 card after normalization; TAW-60's live status is in the resume allowlist and its implementation approval (given after TAW-63 is DONE) names TAW-60's live scope digest; the latest `Approved:` line of `docs/superpowers/gates/TAW-60-plan-gate.md` equals the persisted `.clh/evidence/TAW-63/approved-line.txt` and binds `authoringCard=TAW-63 implCard=TAW-60`, the spec and plan blobs at the integration HEAD, the authoring scope digest, the criteria hash and `figma=n/a`; TAW-60's `allowedPaths` equal the canonical allowlist. Record in `.clh/evidence/TAW-60/admission-<UTC>.md`.
- [ ] **0.2 Worktree and B2** — as TAW-59 plan 0.2 (`feat/TAW-60`, `.clh-worktrees/TAW-60`, `BASE` in `.clh/evidence/TAW-60/base.txt`).
- [ ] **0.3 Baseline** — as TAW-59 plan 0.3, including the integration run; record the test identity lists of both runners (needed by Task 6's inventory check).
- [ ] **0.4 Probe (first Codex task)** — `host3Seams.test.ts` `P_url`: the production auth URL rule (§3.13: `new URL('auth/v1', base)` with append-if-missing `/`) sends `/auth/v1/token` for a configured URL with and without a trailing `/`, compared with `createClient`'s own REST base; `P_polyfill`: under the existing `react-native-url-polyfill/auto` import, `host.dataClient(null)` constructs without throwing (HOST-2 item 1, HG69). If `P_polyfill` fails, stop and return to the spec (it is a spec claim). Commit: `TAW-60: installed-package probes`.

## Task 1 — Host seams and O-42 hardening (§§3.1, 3.7, 3.9; O-42)

- **Files:** `state.ts`, `views.ts`, `session.ts`, `data.ts`, `host3Seams.test.ts`.
- [ ] **1.1** `state.ts`: `core.attempt` (frozen `{ id, phase, notice }`, fresh per visible change) and `Snapshot.attempt`; `Snapshot.committedRev` (`null` by default); `selectOutcome()` pending-end rule also selects `abandon`; `claimRetry` accepts `abandon`; release rule `seq >= retryClaim.seq` for a bound claim; `core.retryPending()`.
- [ ] **1.2** `views.ts`: `retire()` calls a registered `onRecordRetired(r)` hook (no-op until Task 2 registers it); `retireLive` also retires the attempt record exposed by that hook.
- [ ] **1.3** `session.ts`: `retryCleanup` refused while `core.attempt !== null`; O-42 hardening: `classify(…)` gets a rejection handler that counts and settles a fault; a throw after `commitEnd` made the operation inert still resolves it once (S3-21); `purpose` validated at runtime (unknown → `TypeError`, no read). `data.ts`: each `abort()` in `abortIssuer` is wrapped in its own `try/catch` so a throwing controller does not skip the rest.
- [ ] **Tests** (`host3Seams.test.ts`): A14 (core: `abandon` claim, release by higher seq, `retryPending`), A15 (distinct IDs; `postOutcome` cannot hide an obligation or a pending selected abandonment), a retained snapshot is unchanged after later commits (S1-45), merged `session.test.ts` 826–857 still passes unchanged (`canAdmit()` unchanged), C6 (three hardening cases).
- [ ] **Mutations:** (a) release only on `===` → A14 release case red; (b) drop `abandon` from the pending-end rule → A15 selection case red; (c) remove the per-controller `try/catch` → C6 abort case red.
- Commit: `TAW-60: host seams and O-42 hardening`.

## Task 2 — Attempt lifecycle to hand-off, abandonment, disposal (§§3.2–3.3, 3.6, 3.8–3.9)

- **Files:** `attempt.ts`, `index.ts`, `attempt.test.ts`, `testHost.ts` (additive option to inject a provider-less attempt driver only if needed).
- [ ] **2.1** `attempt.ts`: module-local `active` slot; identifiers from `core.nextSeq`; fence (forward work only) and terminal predicates; re-entry/round rules; `endSlot`; `beginAttempt({ token, nonce })` (refusals, timer armed before the commit, single flight) with initial work steps 3–7 (marker first, pre-clear, create with failure baseline before `initialize`, exchange with the token observer, readback through `r.view.getItem(storageKey)`, hand-off commit making `r` current with `makeOwner` and `adopted`); `abandon` (one commit, `mustClean`, outcome, `reserve`/`runReserved`/`fallback` with `r.drain`, revocation once through a dead client); attempt timer and `expireAttempt`; `onRecordRetired`; dispose finalizer. `index.ts`: compose after `session`, register the finalizer and the retire hook, export the members of §3.14.
- [ ] **Tests** (`attempt.test.ts`): A1–A7, A12, A13 (both orders and after dispose), A16, A18, A20.
- [ ] **Mutations:** (a) skip the marker write → A2 red; (b) readback through `getSession()` instead of the view → A5(c) red (a second `/token`); (c) revoke on every note instead of once → A13 red; (d) drop the fence after the hand-off commit → A16 hand-off-delivery dispose case red; (e) remove `mustClean` from abandonment → A12 admission case red.
- Commit: `TAW-60: attempt lifecycle to hand-off`.

## Task 3 — Derive fencing and promotion (§§3.4–3.5)

- **Files:** `attempt.ts`, `state.ts` (`committedRev` set by the promotion commit), `promotion.test.ts`.
- [ ] **3.1** `beginDerive`, `isDeriveCurrent`, `invalidateDerive(id, seq)`, `hold` (derive-deadline fence), `expireDerive`, the internal `promoting → held` transition, and `promote(id, seq, userId)`: entry checks, own timer, write then ordered read whatever the verdict, identity and deadline check before each new read, view readback with the same-user Shape check, commit to `signedIn` with the promotion inert and resolved once after delivery, `committedRev` recorded.
- [ ] **Tests** (`promotion.test.ts`): A8–A11, A17 (restart cases seeded with real marker bytes and session), A19.
- [ ] **Mutations:** (a) skip the ordered read when the write rejects → A10 "rejects after changing the file" red; (b) resolve the promotion inside the commit → A11 dispose-during-delivery case red; (c) mint a new handle at promotion → A9 identity red; (d) let `hold` accept an expired derive → A8 red.
- Commit: `TAW-60: derive fencing and promotion`.

## Task 4 — Provider (§§3.10–3.11)

- **Files:** `AuthProvider.tsx`, `hostProviderFixture.tsx`, `provider.test.tsx`, `lib/supabase.ts` (only the test-only `setHostForTests`/reset, so the fixture and call sites share one host).
- [ ] **4.1** `hostProviderFixture.tsx` per spec §3.13 (real host, inspectable `SecureStore` fake with per-key per-operation faults, separate adapter and marker per test, provider unmount separate from host teardown).
- [ ] **4.2** `AuthProvider.tsx`: props `{ host, providers }`; rendering table and local overrides; invocations with once-only settlement; status rule first; observer-started derives; sign-in with the per-invocation sheet finalizer and revision-scoped notice; derive with one budget, deadline timer on `host.clock`, abort controller, post-query check, envelope mapping, outcome and publication fences; serial queue (origin-bound items, termination first, coalescing, follow-up derive, `committedRev` cutoff, attempt phases run only the status rule); termination (O-46 rule 5); remount, unmount, Retry dispatch table. Public types and `useAuth()` unchanged.
- [ ] **Tests** (`provider.test.tsx`): B1–B13.
- [ ] **Mutations:** (a) derive before a pending termination → B8 order case red; (b) apply events with `rev <= committedRev` → B8 cutoff case red; (c) let a stale sheet finalizer clear `local` → B2 two-sheet case red; (d) publish a route without the HG33 check → B12 red; (e) start an automatic derive for a live `held` → B9 red.
- Commit: `TAW-60: provider as a view of the host`.

## Task 5 — Production wiring and call sites (§3.13)

- **Files:** `lib/supabase.ts`, `app/_layout.tsx`, `requests/attemptSession.ts`, `onboarding/useSessionEmail.ts`, `callSites.test.tsx`.
- [ ] **5.1** `lib/supabase.ts`: memoized `getHost()` (deps of §3.13, auth URL rule, today's storage key, `onOwnershipLost(clearPendingAttempts)` registered once at creation); `getSupabase()` shim (state-based handle choice, refused dummy handle, status rule at build); `adaptAuthClient` removed. `_layout.tsx`: `<AuthProvider host providers>`, the `onAuthStateChange` effect removed. `attemptSession.ts` and `useSessionEmail.ts` per §3.13.
- [ ] **Tests** (`callSites.test.tsx`): C1–C5.
- [ ] **Mutations:** (a) shim uses `dataClient(null)` during `signingOut` → C2 red; (b) register the cutoff in a root effect instead of `getHost()` → C5 after-unmount case red; (c) email hook applies a read for a lost owner → C4 red.
- Commit: `TAW-60: production wiring and call sites`.

## Task 6 — Existing-test migration (§8 inventory)

- **Files:** the modified and deleted test files of the canonical list.
- [ ] **6.1** Move the install-guard checks from `noAppChange.test.ts` into `installGuard.test.ts` unchanged; delete `noAppChange.test.ts`; change `host2Wiring.test.ts` `F1_noAppImport` to allow exactly `lib/supabase.ts → features/auth/host`, keeping its detection controls.
- [ ] **6.2** Re-base `AuthProvider`, `ownership`, `refresh`, `providerScreen`, `providersUnavailable`, `sessionEmail` tests on `hostProviderFixture`; give `routing` and `requestRoutes` a root host double (configuration case driven by missing environment values); keep `auth.integration.test.tsx` on the real local server with live Auth and REST pass-through. Apply exactly the named mechanism changes of spec §8 (1)–(8); every other assertion is kept.
- [ ] **6.3 Inventory evidence** — compare the baseline test identity lists (0.3) with the new ones: every removed or renamed test ID must map to a named spec §8 change or a moved assertion; record the mapping in `.clh/evidence/TAW-60/test-inventory.md`. An unmapped removal is a plan failure.
- [ ] Run the full Checks and the integration suite. Delete `fakeAuthClient.ts` only if nothing imports it.
- Commit: `TAW-60: existing tests on the host`.

## Task 7 — Final evidence

- [ ] Re-run the R-4 check against the integration target; verify the diff from `BASE` touches only the canonical allowlist (added, modified, deleted as listed) and that the four data API modules, `installGuard.ts` and `secureStorage.ts` are byte-identical; record `final-<sha>.md` with the Checks, the integration run and the coverage table (every spec test A1–A20, B1–B13, C1–C6 → a named test). Independent exact-commit review on that SHA (fresh reviewer, read-only). Stop: integration needs the owner's OK.

## Spec test index

| Spec tests | Task | File |
|---|---|---|
| A14, A15, C6 (+ S1-45 snapshot) | 1 | `host3Seams.test.ts` |
| A1–A7, A12, A13, A16, A18, A20 | 2 | `attempt.test.ts` |
| A8–A11, A17, A19 | 3 | `promotion.test.ts` |
| B1–B13 | 4 | `provider.test.tsx` |
| C1–C5 | 5 | `callSites.test.tsx` |
| §8 existing-test inventory | 6 | listed suites + `test-inventory.md` |

## Acceptance criteria

| Criterion | Tasks |
|---|---|
| H3-AC1 behaviour preserved | 2–6 (A-, B-, C-tests; inventory evidence in 6.3) |
| H3-AC2 bounded results, Retry, no unhandled rejection | 2–4 (A7, A8, A10, A16, B3–B7, B13), Checks with `--waitForUnhandledRejections` |
| H3-AC3 H7 + attempt part of H10 | 1–4 |
| H3-AC4 observable changes limited to spec §6 | 4–6 (per §6 test column), 7 (diff limited to the allowlist) |

## Disposition of plan-gate findings

(none yet)
