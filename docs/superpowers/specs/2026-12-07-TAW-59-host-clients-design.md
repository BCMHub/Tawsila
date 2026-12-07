# TAW-59 (HOST-2) design: auth clients, session reads and the data connection

- Implementation card: **TAW-59 = HOST-2**, scope revision 1 (proposed 2026-12-06, TAW-57 split), `LANE: Critical — auth/session`. Acceptance criteria H2-AC1–H2-AC4 (Notion, read 2026-12-07).
- Authoring card: **TAW-62** (docs only, branch `spec/TAW-62`, local), scope revision 2 approved by the owner 2026-12-07T05:41Z. Claude authors, Codex gates. Rev 2 is a **trial of sprint authoring**: this document is written one area at a time (S1–S4), each area reviewed on its own before the next, then one full gate.
- **Status of this revision: Sprint S1 draft.** §§1, 2, 3.1–3.4, the S1 rows of §§8–10 are written. §§3.5–3.8 are placeholders for S2–S4 and are **not under review** in S1.
- Base: `main` d39a325 (HOST-1 merged, PR #23). Packages (`apps/mobile/package-lock.json`): `@supabase/supabase-js` 2.118.0, `@supabase/auth-js` 2.118.0, `react-native` 0.88.0. "SDK n" = line n of `@supabase/auth-js/dist/main/GoTrueClient.js`.
- **Builds on HOST-1.** HOST-1's approved spec `docs/superpowers/specs/2026-12-06-TAW-57-host-core-design.md` (blob 2e58db45, "HOST-1 §n") and its code under `apps/mobile/src/features/auth/host/` on main. This card changes no HOST-1 behaviour that a HOST-1 test observes (H2-AC4) and uses only the seams HOST-1 defined for it (HOST-1 §3.1).
- **Provenance.** Derived from TAW-57 spec round 4 (`docs/superpowers/specs/2026-12-05-TAW-57-design.md` @ 9f192c0, local branch `spec/TAW-58`), §§3.7, 3.8, 3.9 (host side) and the host parts of §§3.11–3.12 (`sessionOf`, `sessionEventRev`, `sessionConfirmed`, `onEvent`). Findings owned (split record `.clh/evidence/TAW-58/split-drafts-TAW-57.md` §4 and HOST-1 §9): G18, G19(a), G21, G26, G64, G69, G73 (host side), G10(b). Their last texts: `.clh/evidence/TAW-58/spec-gate-{1..5}-last.md`. Also carried: the six P3 notes of the TAW-57 final review (`.clh/evidence/TAW-57/final-review-1-result.md`), dispositioned in §3.8 (S4).

## 1. Owner decisions in force

| Id | Decision |
|---|---|
| O-1 | Architecture **Option 1**: one standalone auth client per sign-in attempt or session; one stable data client using the supabase-js `accessToken` option. |
| O-3 | B1 (= O5) accepted: data reads use `db.retry: false` (S2). |
| O-4 | No residual accepted; no reduced guarantee adopted. |
| O-5 | G10(b) assigned to this card (bearer uniqueness, S2). |
| O-10 | Seat requests (pending attempts and their fixed-header attempt client) stay with TAW-9; H2-AC2 covers requests through the stable data client only. |
| O-11 | (Owner, 2026-12-06, G86: "Nothing until next action") A background refresh whose save fails while the user is idle changes nothing on screen until the next action that needs the account. Host consequence: the host records the failure and refuses that owner's tokens and events (S2, S3); it publishes no state change by itself. |
| S-1 | (2026-12-06) TAW-57 split into HOST-1/2/3; this card is library-only (H2-AC4). The production instance and every app call site are HOST-3's. |

## 2. Verified facts

HOST-1 §2 facts T3–T5, S0–S12 and N1–N3 hold and are not repeated. Added or narrowed here (installed packages):

- **S2** `onAuthStateChange(cb)` (SDK 3636–3661) stores the callback synchronously and returns `{ data: { subscription } }`; `subscription.unsubscribe()` deletes it synchronously. It then starts, without a catch, an async task that awaits `initializePromise` and calls `_emitInitialSession` (3662–3700), which loads the session through `_useSession` (a storage read through the client's storage, and a refresh if inside the margin) and calls `cb('INITIAL_SESSION', session | null)`. Errors inside are caught there and logged (`console.warn`/`console.error`).
- **S9** `_notifyAllSubscribers` (4340–) calls every stored callback and awaits all of them (`Promise.all` over `await x.callback(event, session)`); the refresh path awaits it before resolving `refreshingDeferred` (4196–4199, 4287–4293). A callback that awaits a session read joining that deferral waits on itself. While `_pendingInitNotifications` is non-null (during `initialize`), notifications are queued instead of delivered.
- **S13** `startAutoRefresh()` (4562–4565) and `stopAutoRefresh()` (4596–4599) remove the visibility callback (synchronous) and call `_startAutoRefresh`/`_stopAutoRefresh`. `_stopAutoRefresh` (4505–4517) clears the interval and the first-tick timeout and does no I/O. `_startAutoRefresh` (4463–4503) **awaits `_stopAutoRefresh()` first** (S8), then installs `setInterval(tick, 30 s)` and a `setTimeout(…, 0)` first tick that awaits `initializePromise` and runs `_autoRefreshTokenTick` (4641–): a storage read and, within 3 ticks (90 s) of expiry, `_callRefreshToken`. Neither method awaits network or storage; both settle in a bounded number of microtasks. The ticker runs regardless of the constructor's `autoRefreshToken: false` (that flag only stops `initialize` from starting it, S5).
- **S14** `dispose()` (4630–4637) removes the visibility callback, awaits `_stopAutoRefresh()`, closes any broadcast channel and clears `stateChangeEmitters`. A tick or refresh already running is not cancelled; its storage effects reach the client's view (dead after retirement, HOST-1 §3.3) and its notifications reach no stored callback once `stateChangeEmitters` is cleared or the subscription is removed.
- **RN1** `react-native` 0.88.0 `AppState` (`types_generated/Libraries/AppState/AppState.d.ts` 28, 69, 77): `currentState: null | undefined | string` (`'active' | 'background' | 'inactive' | 'extension' | 'unknown'`); `addEventListener('change', handler)` returns an `EventSubscription` with `remove()`.

App (`apps/mobile/src`, main d39a325), unchanged by HOST-1:
- **A2** `features/auth/AuthProvider.tsx`: per-provider AppState ticker `foreground(state)` → `startAutoRefresh()` iff `state === 'active'`, else `stopAutoRefresh()`, sampled at mount with `AppState.currentState ?? 'inactive'`; SDK events: `INITIAL_SESSION` ignored, SDK calls deferred outside the callback.
- **A8** `onboarding/useSessionEmail.ts`: one `getSession()` read on mount (applied only if no event arrived first) and `onAuthStateChange((_e, session) => setEmail(session?.user.email ?? ''))` live.
- **A9** HOST-1 code: `Lifecycle = { adopted, signOutAccepted, retired, persistFailed }` (`host/state.ts` 23), each called through `core.callHook` (try/catch, counts `lifecycleErrors`, 307–313); default `retired` appends `client.dispose()` to `record.chain` (187–189); `adopted` is called only at the start-up hand-off (`host/startup.ts` 121), `signOutAccepted` at `beginSignOut` (`host/signOut.ts` 43), `persistFailed` from the live view's main-key `setItem` catch when the record is token owner (`host/views.ts` 79–86), `retired` from `retire()` (`host/views.ts` 141–151). `core.onDispose(fn)` hooks run in registration order; `createAuthHost` registers `retireLive` first (`host/index.ts` 37). `ClientRecord.chain: Promise<void>` exists (`state.ts` 22).

## 3. Design

### 3.1 Units and composition with HOST-1 (S1)

New modules in `apps/mobile/src/features/auth/host/`, each tested alone:

| Module | Job | Contract | Sprint |
|---|---|---|---|
| `clients.ts` | The HOST-2 `Lifecycle`: per-record ticker reconcile chain, AppState, event bridge, `onEvent`, `sessionEventRev` | H8, H2-AC1 | S1 |
| `data.ts` | `accessToken`, `dataFetch`, issued-bearer map, data-client factory | H2 (tokens), A3, G10(b) | S2 |
| `session.ts` | `sessionOf`, `readSession` classification, `sessionEnded`, persist-failure signal and recovery, `retryCleanup` | H2 (session), G18, G19(a), G73 host side | S3 |

**Composition (`index.ts`).** `AuthHostDeps` gains one optional field `appState?: AppStateSource` where `AppStateSource = { currentState: string | null | undefined; addEventListener(type: 'change', fn: (s: string) => void): { remove(): void } }` (RN1; production passes React Native's `AppState`, in HOST-3).
- **`appState` given** → HOST-2 mode: `createAuthHost` builds `clients = createClients({ core, appState, clock })` and passes `clients.lifecycle` as the core's lifecycle. Passing `deps.lifecycle` as well is a programming error: `createAuthHost` throws `TypeError('lifecycle and appState are exclusive')` before creating anything.
- **`appState` absent** → HOST-1 mode, exactly as merged: `deps.lifecycle` (or HOST-1's default) is used and nothing in this section is installed; `onEvent` returns a no-op unsubscribe and `sessionEventRev()` returns 0. So every HOST-1 test, which never passes `appState`, observes no change (H2-AC4).

`clients.lifecycle` replaces HOST-1's default for all four hooks (§3.3, §3.4); its `retired` still ends with `client.dispose()` on the record's chain, as HOST-1's default did. Every hook body is synchronous, makes no adapter or SDK I/O call itself, and is already isolated by `core.callHook` (A9): a throw is counted in `lifecycleErrors` and never aborts the HOST-1 transition that called it.

### 3.2 AppState (S1; G64)

- **Installation.** In HOST-2 mode, `createAuthHost` calls `appState.addEventListener('change', onAppState)` once, before returning, and samples `appActive = (appState.currentState === 'active')` immediately after (so a change delivered between the two is not lost: the sample is the later observation). If `addEventListener` throws, it is counted in `lifecycleErrors`, `appActive` is sampled anyway and no listener is held; the host then never sees a change, so a ticker follows the creation-time sample. This loses no correctness: a session read refreshes on demand without the ticker (S5), and every token is checked at dispatch (S2).
- **`onAppState(s)`**, wrapped in `try/catch` (counted): ignored if disposed. `next = (s === 'active')`. If `next === appActive`, nothing. Otherwise `appActive = next`; append a reconcile (§3.3) to every live token-owner record (in this card: `core.current`, if any; HOST-3 adds its attempt client); and, only on a change to active, schedule the **`appActive` signal** (§3.4) for host event listeners (consumed by HOST-3's termination recovery, G73; S3 defines its use).
- Values other than `'active'` (`'background'`, `'inactive'`, `'extension'`, `'unknown'`, `null`, `undefined`) are inactive, as today (A2).
- **Disposal.** `clients` registers `core.onDispose` **at creation** (after HOST-1's `retireLive`, A9): it sets `appState` handling off, calls `remove()` on the held subscription (caught), clears every `onEvent` listener and drops every pending delivery (§3.4). There is no `preparing` attempt in this card (HOST-3 owns that part of G64).

### 3.3 Lifecycle chain and ticker (S1; H2-AC1, G21)

Each record already has `chain: Promise<void>` (A9). HOST-2 adds `running: boolean` (ticker state as last applied by the chain; initially `false`) and `bridge: Bridge | null` (§3.4).

**Steps.** Every ticker change and the final `dispose()` is appended to the record's chain as a step: `r.chain = r.chain.then(step).catch(count)`, where `count` increments `lifecycleErrors`; a rejected step never breaks the chain.

**Reconcile step.** Reads at the moment it runs:
`desired = !r.retired && core.isTokenOwner(r) && appActive && !r.persistFailed && !core.disposed`.
- `desired && !running` → `await r.client.startAutoRefresh()`; `running = true` (also on rejection: a later stop is harmless, S13);
- `!desired && running` → `await r.client.stopAutoRefresh()`; on fulfilment `running = false` (on rejection it stays `true`, so the next reconcile or the final `dispose()` stops it);
- otherwise nothing.

So two reconciles that both see an active owner leave one ticker; a stop never runs inside a pending start's await gap (S8), because both are steps of the same chain.

**Final step.** `dispose()` (S14) is appended once, by `retired`, after that hook's reconcile; afterwards the record's chain receives no further step (every append checks `r.retired && r.disposedAppended` and is skipped).

**Hooks (replacing HOST-1's defaults, A9):**

| Hook (HOST-1 call site) | HOST-2 body (synchronous) |
|---|---|
| `adopted(r)` (start-up hand-off) | attach the event bridge (§3.4); append a reconcile |
| `signOutAccepted(r)` (`beginSignOut`) | detach the bridge; append a reconcile (stops the ticker: `r` is no longer token owner). The view stays live (HOST-1 §3.8) |
| `persistFailed(r)` (main-key save failed on the token owner) | `r.failureRev += 1`; append a reconcile (stops the ticker while the flag is set; S3 adds the signal and recovery, which re-reconciles on success) |
| `retired(r)` (`retire`) | detach the bridge; append a reconcile; append `dispose()` |

`retired` runs for every record HOST-1 retires — start-up clients before hand-off (never adopted: no bridge, `running = false`, so the reconcile does nothing and only `dispose()` runs), the leaving record at `finishSignOut`, and live records at `host.dispose()`. **After retirement no tick starts** (a reconcile sees `r.retired`) and the SDK ticker is stopped by the reconcile or, at the latest, by `dispose()`; a tick already running when the ticker is stopped completes against the dead view (HOST-1 §3.3) and its notification reaches no callback (§3.4). That is H2-AC1's ticker half.

**Bound.** Chain steps call only `startAutoRefresh`, `stopAutoRefresh` and `dispose`, which do no I/O and settle in bounded microtasks (S13, S14); the chain therefore never stalls on storage or network.

### 3.4 Event bridge and host events (S1; H8, H2-AC1, G26, G69, G19(a) event half)

**Host counters.** `sessionEventRev: number` (host-wide, starts at 0; `host.sessionEventRev()` returns it) and, per record, `failureRev: number` (starts at 0; incremented by the `persistFailed` hook, §3.3, every time HOST-1 sets the flag).

**Attach** (`adopted`; HOST-3 adds its attempt client): if `r.bridge` is null and `r` is not retired, `r.bridge = { attached: true, sub }` where `sub = r.client.onAuthStateChange(callback(r)).data.subscription`. Registration is synchronous and does no I/O in the calling transition; the SDK's initial-session task runs later (S2) and its `INITIAL_SESSION` is ignored. A throw from `onAuthStateChange` is counted; the record then has no bridge (its events are not delivered; tokens and reads are unaffected).

**Detach** (`signOutAccepted`, `retired`): if attached, `attached = false` and `sub.unsubscribe()` (caught). Synchronous, so no SDK notification made after detach reaches `callback(r)`.

**SDK callback** `callback(r)(event, session)`, synchronous, returns `undefined`, body wrapped in `try/catch` (counted), never awaits (G26, S9):
1. If `event === 'INITIAL_SESSION'` → return (A2).
2. If `!r.bridge?.attached` → return.
3. `sessionEventRev += 1` — **synchronously, before anything is scheduled** (G69): a session read that started before this event and settles before its delivery can be recognised as stale by comparing the revision it captured.
4. If `r.persistFailed` → return (**G19(a)**: an event received during a persist failure is dropped, never queued; the session it carries may not be in storage).
5. Enqueue the delivery `{ kind: 'auth', record: r, failureRev: r.failureRev, event, session, rev: sessionEventRev }`.

**Delivery queue.** The host keeps one FIFO of pending deliveries (auth events and the host signals: `appActive` here, `persistFailed` and `sessionConfirmed` in S3) and at most one scheduled drain. Scheduling uses `clock.setTimeout(drain, 0)` (a macrotask, so the SDK's callback and refresh deferral finish first, S9); if `clock.setTimeout` throws, it is counted and `Promise.resolve().then(drain)` is used instead, so a delivery is never lost to a scheduling failure. `drain` takes the entries present when it starts, in order; for each entry it rechecks, at delivery time:
- `!core.disposed`;
- for an auth entry: `r.bridge?.attached`, `core.isTokenOwner(r)` (not retired, still the owner), `!r.persistFailed` and `r.failureRev === entry.failureRev` (**G19(a)**: an event accepted before a failure that has since been set — and possibly recovered — is dropped);
- any further check named by the signal's definition (S3).

A passing entry is delivered to every host event listener, each call in its own `try/catch` (a throwing listener is counted and skipped; the others still receive it); a failing entry is dropped silently. Entries added during a drain are delivered by the next scheduled drain, in order.

**Payloads** (frozen objects built by the host; the SDK's `session` object is passed through by reference and must be treated as read-only by listeners):
- `{ kind: 'auth', handle, event, session, rev }` — `handle` is the owner's current handle (`core.ownerHandle()` at delivery), `event` and `session` exactly as the SDK passed them, `rev` the `sessionEventRev` recorded at step 3;
- `{ kind: 'appActive' }` (§3.2);
- S3 adds `{ kind: 'persistFailed', handle, failureRev }` and `{ kind: 'sessionConfirmed', handle, rev }`.

**`host.onEvent(fn)`** → unsubscribe. Like HOST-1's `subscribe`: refused (returns a no-op unsubscribe, `fn` never called) when disposed or inside a transition (HOST-1 §3.2 guard); the returned unsubscribe is likewise inert in those conditions. Listeners are independent of snapshot subscribers and are not called inside a HOST-1 delivery round (drains run in their own macrotask or microtask).

**Isolation (H2-AC1, events half).** An event from a record is delivered only while that record is attached, not retired and token owner at delivery time. Every ownership loss in this card (sign-out acceptance; `sessionEnded`, S3; disposal) detaches or retires synchronously, so a retired or leaving client delivers no event, including one the SDK emitted earlier and that is still queued.

### 3.5 Data client and access token (S2 — not drafted yet)

Placeholder. S2 writes `accessToken`, `dataFetch`, the issued-bearer map (G10(b)) and the data-client factory (`db.retry: false`), from round 4 §3.8.

### 3.6 Session reads, session end and persist failure (S3 — not drafted yet)

Placeholder. S3 writes `sessionOf`, `readSession` (G18), `sessionEnded` (B5), the persist-failure signal and recovery (G19(a) remainder, O-11), `retryCleanup`, `sessionConfirmed`, and the host side of the termination deadline (G73), from round 4 §§3.9, 3.11–3.12.

### 3.7 Public API of this card (completed in S4)

S1 adds: `AuthHostDeps.appState`, `host.onEvent(fn)`, `host.sessionEventRev()`.

### 3.8 Interfaces with HOST-1 and the TAW-57 P3 notes (S4 — not drafted yet)

Placeholder. S4 checks every seam use above against the merged code and dispositions the six P3 notes.

## 4.–7. (S4)

Placeholders: isolation argument (H2-AC1, H2-AC2), scope and allowed paths, observable changes (none, H2-AC4), residuals.

## 8. Tests

Unit tests use the real HOST-1 host (`createAuthHost` in HOST-2 mode) with the **installed** `AuthClient` (`fetch` intercepted), the real `secureStorage` adapter over an inspectable map, the real marker over a mocked `File`, a controllable clock, Jest fake timers for the SDK's own `setInterval`/`setTimeout`/`Date.now`, and a fake `AppStateSource` whose `currentState` and change events the test drives. The runner fails on any unhandled rejection.

S1 tests (C = clients):
- **C1 Composition.** `appState` absent → HOST-1 behaviour: the HOST-1 suite passes unchanged; `onEvent` returns a no-op; `sessionEventRev() === 0`. `appState` and `lifecycle` both given → `createAuthHost` throws `TypeError`, nothing created (no listener added).
- **C2 AppState.** Listener added once at creation; `currentState` sampled after it; `'active'` → active, every other value and `null`/`undefined` → inactive. `addEventListener` throwing → counted, sample kept, host works. Disposal calls `remove()` once; a change delivered after disposal does nothing.
- **C3 Ticker reconcile (G21).** Adopted owner, app active → exactly one `startAutoRefresh`; a second active→active change does nothing; active→background → one `stopAutoRefresh`; background→active→background in the same tick (start's await gap still pending) → final state stopped, no ticker left installed (asserted through the SDK's `autoRefreshTicker`/fake-timer count). Owner adopted while inactive → no start until the app becomes active. A rejected `startAutoRefresh` (stubbed) → counted, a later background stops it.
- **C4 Ticker stops on every loss (H2-AC1).** For each of: `beginSignOut` acceptance, `finishSignOut` retirement, `host.dispose()`, persist failure (main-key save rejected on the owner) → the ticker is stopped (no further `_autoRefreshTokenTick` after advancing fake timers past several 30 s ticks), and after retirement `dispose()` ran once. Start-up clients retired before hand-off → `startAutoRefresh` never called, `dispose()` called once.
- **C5 Retired tick isolation.** An owner tick whose refresh request is held; the owner is retired (sign-out) while it is held; release → the refreshed session's `setItem` reaches the dead view (adapter untouched, HOST-1 §3.3), the SDK's `TOKEN_REFRESHED` reaches no host listener.
- **C6 Bridge delivery (H8, G26).** After hand-off, a `refreshSession()` on the owner → one `{ kind: 'auth', event: 'TOKEN_REFRESHED' }` delivered after the SDK call returns, with the owner's handle and the SDK's session object; the SDK callback returned `undefined` synchronously; a listener that calls `getSession()` on the owner during delivery resolves (no self-wait, S9). `INITIAL_SESSION` never delivered. Deliveries keep SDK order across two events.
- **C7 Revision (G69).** `sessionEventRev()` increases inside the SDK callback, before delivery: a value read in a test hook placed between `_notifyAllSubscribers` and the drain already shows the increment.
- **C8 Detach and ownership (H2-AC1).** An event emitted by the SDK, accepted by the callback and still queued, then `beginSignOut` accepted → not delivered. Same with `host.dispose()`. After detach the SDK callback is no longer stored (`stateChangeEmitters` lacks it).
- **C9 Persist failure fence (G19(a)).** (a) Owner main-key save rejected (`persistFailed` set) → a later `TOKEN_REFRESHED` increments `sessionEventRev` but is not queued or delivered. (b) An event queued, then `persistFailed` set before the drain → dropped. (c) An event queued, `persistFailed` set and cleared again (in S1 by a unit test of `clients.ts` that clears the flag on the internal record; S3 adds the real recovery path) before the drain → dropped by `failureRev`.
- **C10 Listener isolation.** A throwing listener → counted, the other listeners still receive the event. `onEvent` during a transition or after disposal → no-op unsubscribe, never called. `clock.setTimeout` throwing → delivery still happens (microtask fallback).
- **C11 appActive signal.** background→active → one `{ kind: 'appActive' }` delivered; active→active, active→background → none.
- **C12 No unhandled rejections** across C1–C11 (the SDK's initial-session task included).

## 9. Findings and contract notes

| Item | Status here | Where |
|---|---|---|
| G21 | Reconcile on a per-record chain; start only if desired and stopped, stop only if undesired and running | §3.3, C3 |
| G26 | SDK callback synchronous, returns `undefined`; delivery deferred to a macrotask and owner-rechecked | §3.4, C6 |
| G64 | AppState sampled at installation; disposal removes it and drops deliveries (attempt part: HOST-3) | §3.2, C2 |
| G69 | `sessionEventRev` incremented synchronously in the SDK callback; exposed by `host.sessionEventRev()`; `sessionConfirmed` in S3 | §3.4, C7 |
| G19(a) (events) | Events received during a persist failure are dropped; queued ones are fenced by `failureRev` at delivery | §3.4, C9 |
| G19(a) (signal, recovery), G18, G73 (host side) | S3 | §3.6 |
| G10(b) | S2 | §3.5 |
| TAW-57 P3 ×6 | S4 | §3.8 |

## 10. Contract conformance and criteria mapping (S1 rows)

| Item | Section | Test |
|---|---|---|
| H8 event bridge | §3.4 | C6–C10 |
| H2-AC1 Isolation (events and clients) | §3.3, §3.4 | C4, C5, C8 |
| H2-AC4 No app behaviour change (composition part) | §3.1 | C1 |
