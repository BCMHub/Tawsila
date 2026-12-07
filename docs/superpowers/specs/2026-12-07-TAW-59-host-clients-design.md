# TAW-59 (HOST-2) design: auth clients, session reads and the data connection

- Implementation card: **TAW-59 = HOST-2**, scope revision 1 (proposed 2026-12-06, TAW-57 split), `LANE: Critical — auth/session`. Acceptance criteria H2-AC1–H2-AC4 (Notion, read 2026-12-07).
- Authoring card: **TAW-62** (docs only, branch `spec/TAW-62`, local), scope revision 2 approved by the owner 2026-12-07T05:41Z. Claude authors, Codex gates. Rev 2 is a **trial of sprint authoring**: this document is written one area at a time (S1–S4), each area reviewed on its own before the next, then one full gate.
- **Status of this revision: Sprint S1, round 2** (repairs S1 review 1, findings S1-1–S1-30). §§1, 2, 3.1–3.4, §7 R13 and the S1 rows of §§8–10 are written. §§3.5–3.8 are placeholders for S2–S4 and are **not under review** in S1.
- Base: `main` d39a325 (HOST-1 merged, PR #23). Packages (`apps/mobile/package-lock.json`): `@supabase/supabase-js` 2.118.0, `@supabase/auth-js` 2.118.0, `react-native` 0.88.0. "SDK n" = line n of `@supabase/auth-js/dist/main/GoTrueClient.js`.
- **Builds on HOST-1.** HOST-1's approved spec `docs/superpowers/specs/2026-12-06-TAW-57-host-core-design.md` (blob 2e58db45, "HOST-1 §n") and its code under `apps/mobile/src/features/auth/host/` on main. This card changes no HOST-1 behaviour that an existing test observes (H2-AC4) and uses only the seams HOST-1 defined for it (HOST-1 §3.1), plus the additive core query of §3.1.
- **Provenance.** Derived from TAW-57 spec round 4 (`docs/superpowers/specs/2026-12-05-TAW-57-design.md` @ 9f192c0, local branch `spec/TAW-58`), §§2, 3.7, 3.8, 3.9 (host side) and the host parts of §§3.11–3.12 (`sessionOf`, `sessionEventRev`, `sessionConfirmed`, `onEvent`). Findings owned (split record `.clh/evidence/TAW-58/split-drafts-TAW-57.md` §4 and HOST-1 §9): G18, G19(a), G21, G26, G64, G69, G73 (host side), G10(b). Their last texts: `.clh/evidence/TAW-58/spec-gate-{1..5}-last.md`. Also carried: the six P3 notes of the TAW-57 final review (`.clh/evidence/TAW-57/final-review-1-result.md`), dispositioned in §3.8 (S4). S1 review 1: `.clh/evidence/TAW-62/s1-review-1-last.md`.

## 1. Owner decisions in force

| Id | Decision |
|---|---|
| O-1 | Architecture **Option 1**: one standalone auth client per sign-in attempt or session; one stable data client using the supabase-js `accessToken` option. |
| O-3 | B1 (= O5) accepted: data reads use `db.retry: false` (S2). |
| O-4 | No residual accepted; no reduced guarantee adopted — except where the owner records an exception (O-19). |
| O-5 | G10(b) assigned to this card (bearer uniqueness, S2). |
| O-10 | Seat requests (pending attempts and their fixed-header attempt client) stay with TAW-9; H2-AC2 covers requests through the stable data client only. |
| O-11 | (Owner, 2026-12-06, G86: "Nothing until next action") A background refresh whose save fails while the user is idle changes nothing on screen until the next action that needs the account. **Host consequence:** on a persist failure the host only records it, stops the ticker (§3.3) and drops that owner's SDK events (§3.4, S1); S2/S3 refuse its tokens and report `unpersisted` to the next session read. The host publishes no snapshot change and **emits no host event** for a persist failure, so no listener can move an idle screen because of it (S1-9; round 4's persist-failure signal is not built). |
| O-19 | (Owner, 2026-12-07, S1-2: "Accept as residual") The SDK's initial-session task (S2) can reject unobserved when the auth server answers a refresh with a malformed 2xx body; today's app has the same exposure. Accepted as residual **R13** (§7); exception to O-4 for this item only. |
| S-1 | (2026-12-06) TAW-57 split into HOST-1/2/3; this card is library-only (H2-AC4). The production instance and every app call site are HOST-3's. |

## 2. Verified facts

HOST-1 §2 facts T3–T5, S0, S1, S4–S7, S10, S12 and N1–N3 hold and are not repeated. Added or narrowed here (installed packages):

- **S2** `onAuthStateChange(cb)` (SDK 3636–3661) stores `{ id, callback, unsubscribe }` in `stateChangeEmitters` synchronously and returns `{ data: { subscription } }`; `subscription.unsubscribe()` deletes the entry synchronously. It then starts, **without a rejection handler**, an async task that awaits `initializePromise` and calls `_emitInitialSession` (3662–3700). That task loads the session through `_useSession` → `__loadSession` (a storage read through the client's storage; and, if the access token expires within `EXPIRY_MARGIN_MS` = 90 s, a refresh, 2536–2548), then calls `cb('INITIAL_SESSION', session | null)`. Errors thrown inside the callback path are caught and logged there; an error thrown by `__loadSession` itself that is not an `AuthError` (for example `TypeError` from `hasSession(null)`, `lib/fetch.js` 207, when a refresh answers 200 with JSON `null`) is rethrown (4048–) and rejects the unobserved task (R13). The initial read is independent of AppState: an adopted owner inside the margin can refresh and emit `TOKEN_REFRESHED` before `INITIAL_SESSION`, ticker or not (S1-18).
- **S8** `_startAutoRefresh` (4463–4503) begins with `await this._stopAutoRefresh()` and only then installs its timers, so a stop called while a start is awaiting is overtaken by that start.
- **S9** `_notifyAllSubscribers` (4340–) copies `stateChangeEmitters.values()` into a batch and calls each callback, awaiting all (`await x.callback(event, session)`); the refresh path awaits it before resolving `refreshingDeferred` (4196–4199, 4287–4293). A callback that awaits a session read joining that deferral waits on itself. A callback removed by `unsubscribe` **after** the batch was copied is still called for that batch (S1-21). `_pendingInitNotifications` (non-null only while `initialize()` runs, opened at 360) queues only notifications with `broadcast === true`; the first `initialize()` drains the queue before it returns, so a bridge attached after `initialize` resolved never sees start-up notifications (S1-19).
- **S13** `startAutoRefresh()` (4562–4565) / `stopAutoRefresh()` (4596–4599): remove the visibility callback (synchronous), then `_startAutoRefresh` / `_stopAutoRefresh`. `_stopAutoRefresh` (4505–4517) reads each handle, sets the field to `null`, then clears it; no I/O. `_startAutoRefresh` after S8 installs **two** timers: `setInterval(tick, 30 s)` and a first-tick `setTimeout(…, 0)` that awaits `initializePromise` and runs `_autoRefreshTokenTick` (4641–). Neither method awaits network or storage. The tick (lockless path, 4682–) skips if `refreshingDeferred` is non-null, otherwise reads the session through `_useSession` (which itself refreshes inside 90 s, S2) and then calls `_callRefreshToken` when `floor((expires_at·1000 − now) / 30 s) ≤ 3` (so up to < 120 s before expiry). The ticker runs regardless of the constructor's `autoRefreshToken: false`, which only affects `initialize`/recovery and visibility handling (S5).
- **S14** `dispose()` (4630–4637) removes the visibility callback, awaits `_stopAutoRefresh()`, closes any broadcast channel and clears `stateChangeEmitters`. Work already running (a tick, a refresh) is not cancelled; its storage effects reach the client's view (dead after retirement, HOST-1 §3.3).
- **RN1** `react-native` 0.88.0 (`types_generated/Libraries/AppState/AppState.d.ts`): `AppStateStatus = 'inactive' | 'background' | 'active' | 'extension' | 'unknown'` (28) is the `'change'` payload (51); `currentState: null | undefined | string` (69); `addEventListener('change', handler)` returns an `EventSubscription` (77) whose `remove()` is declared in `vendor/emitter/EventEmitter.d.ts` 14. The runtime (`Libraries/AppState/AppState.js` 98–101) updates `currentState` **before** notifying listeners.

App (`apps/mobile/src`, main d39a325), unchanged by HOST-1:
- **A2** `features/auth/AuthProvider.tsx` 200–202: per-provider AppState ticker `foreground(state)` → `startAutoRefresh()` iff `state === 'active'`, else `stopAutoRefresh()`, sampled at mount with `AppState.currentState ?? 'inactive'`; SDK events: `INITIAL_SESSION` ignored, SDK calls deferred outside the callback.
- **A8** `onboarding/useSessionEmail.ts`: one `getSession()` read on mount (applied only if no event arrived first) and `onAuthStateChange((_e, session) => setEmail(session?.user.email ?? ''))` live.
- **A9** HOST-1 code: `Lifecycle = { adopted, signOutAccepted, retired, persistFailed }` (`host/state.ts` 23); `createHostCore` copies the four hook functions into a private `lifecycle` object at construction (183–191), so they cannot be replaced afterwards; `core.callHook` (307–313) calls them in `try/catch` and counts `lifecycleErrors`. Default `retired` appends `client.dispose()` to `record.chain` (187–189). Call sites: `adopted` only at the start-up hand-off (`host/startup.ts` 121), `signOutAccepted` in `beginSignOut` (`host/signOut.ts` 43), `persistFailed` from the live view's main-key `setItem` catch when the record is token owner (`host/views.ts` 79–86), `retired` from `retire()` (`host/views.ts` 141–151). `createAuthHost` (`host/index.ts`): core constructed at 37; `core.onDispose` registrations in order: `retireLive` (38), cleanup-queue teardown (40), start-up teardown (registered inside `createStartup`, `host/startup.ts` 133). `core.defer(call)` queues `call` to run inside `deliver()` after the current round (`state.ts` 242, 324–345); `deliver()` returns at once while a round or a mutation is in progress (325), and every committed transition ends by calling it.

## 3. Design

### 3.1 Units and composition with HOST-1 (S1)

New modules in `apps/mobile/src/features/auth/host/`, each tested alone:

| Module | Job | Contract | Sprint |
|---|---|---|---|
| `clients.ts` | The HOST-2 `Lifecycle`: per-record ticker reconcile chain, AppState, event bridge, delivery queue, `onEvent`, `sessionEventRev` | H8, H2-AC1 | S1 |
| `data.ts` | `accessToken`, `dataFetch`, issued-bearer map, data-client factory | H2 (tokens), A3, G10(b) | S2 |
| `session.ts` | `sessionOf`, `readSession` classification, `sessionEnded`, persist-failure recovery, `retryCleanup`, `sessionConfirmed` | H2 (session), G18, G19(a), G73 host side | S3 |

**Additive core query (`state.ts`).** `core.busy(): boolean` = a delivery round, a mutation or a transition guard is in progress (`round !== undefined || mutationDepth > 0 || inTransition`; `state.ts` 206–207). Read-only; no existing behaviour changes.

**Composition (`index.ts`).** `AuthHostDeps` gains one optional field `appState?: AppStateSource`, `AppStateSource = { currentState: string | null | undefined; addEventListener(type: 'change', fn: (s: string) => void): { remove(): void } }` (RN1; production passes React Native's `AppState`, in HOST-3). **Ordering contract for a compatible source** (RN1): `currentState` already reflects any change it has notified.
- **`appState` given** → HOST-2 mode. Because `createHostCore` fixes its hooks at construction (A9, S1-6), `createAuthHost` passes a **delegating lifecycle**: four functions created before the core, each forwarding to `impl[k](r)` where `impl` is a local slot. It then builds the core, registers HOST-1's dispose hooks exactly as today, then `clients = createClients({ core, appState, clock })` (which registers its own dispose hook last and installs AppState, §3.2), sets `impl = clients.lifecycle`, and only then returns. No hook can run before `impl` is set: hooks run only inside transitions, and none can start before `createAuthHost` returns. Passing `deps.lifecycle` as well throws `TypeError('lifecycle and appState are exclusive')` before anything is created.
- **`appState` absent** → HOST-1 mode, exactly as merged: `deps.lifecycle` (or HOST-1's default) is passed through unchanged and nothing in this section is installed; `onEvent` returns a no-op unsubscribe and `sessionEventRev()` returns 0.

`clients.lifecycle` replaces HOST-1's default for all four hooks (§3.3, §3.4); its `retired` still ends with `client.dispose()` on the record's chain. Every hook body is synchronous, makes no adapter or network call itself and is isolated by `core.callHook` (A9).

### 3.2 AppState (S1; G64)

- **Installation** (inside `createClients`, HOST-2 mode only): (1) `installing = true; replay = undefined`; (2) `sub = appState.addEventListener('change', onAppState)`; (3) `installing = false`; (4) `appActive = (replay ?? appState.currentState) === 'active'`. A change delivered **during** step 2 is recorded in `replay` and wins over the sample (S1-24); a change after step 3 is handled normally. `appActive` changes only through §3.2's handler after this point.
- **Installation failure (S1-7).** If step 2 throws: it is counted in `lifecycleErrors`, no subscription is held, and `appActive = false` permanently for this host. No ticker ever starts (the host cannot know when the app leaves the foreground); session reads still refresh on demand (S2, HOST-1 S5) and every token is checked at dispatch (S2). There is no retry.
- **`onAppState(s)`**, wrapped in `try/catch` (counted): if `installing`, set `replay = s` and return; if disposed, return. `next = (s === 'active')`. If `next === appActive`, nothing. Otherwise `appActive = next`; append a reconcile (§3.3) to every live token-owner record (in this card `core.current`, if any; HOST-3 adds its attempt client); and **only on a change to active**: `activation += 1` and enqueue the `appActive` signal `{ kind: 'appActive', activation }` (§3.4). Every value other than `'active'`, including `null`/`undefined`, is inactive, as today (A2).
- **`appActive` delivery predicate (S1-8).** The signal is delivered only if, at each listener invocation, `appActive` is still true and `activation` is still the value it carries; so a `background → active → background` sequence completed before the drain delivers nothing, and two activations before one drain deliver only the last. HOST-3 uses it as a trigger for its termination recheck (G73); S3 states the host side.
- **Disposal.** `clients`' dispose hook (registered last, A9): calls `sub.remove()` (caught) if held, clears every `onEvent` listener, empties the delivery queue and clears the scheduled drain timer (§3.4). The AppState handler's disposed check covers a change delivered after `remove()`. There is no `preparing` attempt in this card (HOST-3 owns that part of G64).

### 3.3 Lifecycle chain and ticker (S1; H2-AC1, G21)

Each record already has `chain: Promise<void>` (A9). HOST-2 adds `ticker: 'stopped' | 'running' | 'uncertain'` (initially `'stopped'`), `disposeQueued: boolean` and `bridge: Bridge | null` (§3.4).

**Steps.** Every ticker change and the final `dispose()` is a step appended as `r.chain = r.chain.then(step).catch(count)`; `count` increments `lifecycleErrors`; a rejected step never breaks the chain. After `disposeQueued` is set no step is appended.

**Reconcile step** reads at the moment it runs
`desired = !r.retired && core.isTokenOwner(r) && appActive && !r.persistFailed && !core.disposed`,
then:
1. if `r.ticker !== 'stopped'` and (`!desired` or `r.ticker === 'uncertain'`): `await r.client.stopAutoRefresh()`; fulfilled → `'stopped'`; rejected → `'uncertain'` and the step ends (counted);
2. if `desired` and `r.ticker === 'stopped'`: `await r.client.startAutoRefresh()`; fulfilled → `'running'`; rejected → `'uncertain'` (counted; the timers may or may not be installed, S1-10).

An `'uncertain'` ticker is normalized (stopped, then restarted if desired) by the **next** reconcile, which the next trigger appends: an AppState change, a lifecycle hook, or (S3) a persist recovery. There is no timed retry; until then the owner refreshes on demand (S2). Two reconciles that both see an active owner leave one ticker; because every start and stop of a record is a step of its one chain, a stop never runs inside a start's await gap (S8, G21).

**Final step.** `retired` appends a reconcile, then `dispose()`, then sets `disposeQueued`. `dispose()` runs `_stopAutoRefresh` again (S14), so the final chain clears both SDK timers even after a rejected or uncertain step, **provided** `clearInterval`/`clearTimeout` themselves do not throw; the SDK nulls each handle before clearing it (S13), so a throwing clear would leave a timer the host cannot reach — this is the only way a retired client's timer can survive (S1-22; host timers are the platform's, which do not throw).

**What retirement guarantees (S1-22).** A reconcile that passed its `desired` check may still install the timers after retirement began; the retired-path reconcile and `dispose()` that follow it on the same chain clear them. SDK work already running (a first tick past `await initializePromise`, a tick, a refresh) is not cancelled: its storage effects reach the dead view (HOST-1 §3.3) and its notifications are fenced by the bridge (§3.4). That is H2-AC1's ticker half: after the retired record's chain settles, it has no installed ticker timer, and nothing it does reaches storage or a host listener.

**Hooks (replacing HOST-1's defaults, A9):**

| Hook (HOST-1 call site) | HOST-2 body (synchronous) |
|---|---|
| `adopted(r)` (start-up hand-off) | attach the event bridge (§3.4); append a reconcile |
| `signOutAccepted(r)` (`beginSignOut`) | detach the bridge; append a reconcile (stops the ticker: `r` is no longer token owner). The view stays live (HOST-1 §3.8) |
| `persistFailed(r)` (main-key save failed on the token owner) | `r.failureRev += 1`; append a reconcile (stops the ticker while the flag is set). No host event (O-11) |
| `retired(r)` (`retire`) | detach the bridge; append a reconcile; append `dispose()`; `disposeQueued = true` |

`retired` runs for every record HOST-1 retires: start-up clients before hand-off (no bridge, ticker `'stopped'`: the reconcile does nothing and `dispose()` runs once), the leaving record at `finishSignOut`, and live records at `host.dispose()`.

**Bound.** Chain steps call only `startAutoRefresh`, `stopAutoRefresh` and `dispose`, which do no I/O and settle in bounded microtasks (S13, S14); a chain never waits on storage or network.

### 3.4 Event bridge and host events (S1; H8, H2-AC1, G26, G69, G19(a) event half)

**Counters.** `sessionEventRev: number` (host-wide, starts at 0; `host.sessionEventRev()` returns it) and, per record, `failureRev: number` (starts at 0; incremented by the `persistFailed` hook, §3.3).

**Attach** (`adopted`; HOST-3 adds its attempt client): if `r.bridge` is null and `r` is not retired: `r.bridge = { attached: true, sub: null }`, then `r.bridge.sub = r.client.onAuthStateChange(callback(r)).data.subscription`. Registration is synchronous and makes no I/O in the calling transition; the SDK's initial-session task runs later (S2), may refresh, and its `INITIAL_SESSION` is ignored. A throw from `onAuthStateChange` is counted and sets `attached = false`; the record then delivers no events (tokens and reads are unaffected).

**Detach** (`signOutAccepted`, `retired`): `attached = false` **first**, then `sub?.unsubscribe()` (caught). The flag is the fence: a callback already copied into an SDK notification batch, or still stored because `unsubscribe` threw, still runs but returns at step 2 below (S9, S1-21).

**SDK callback** `callback(r)(event, session)`, synchronous, returns `undefined`, body in `try/catch` (counted), never awaits (G26, S9):
1. If `event === 'INITIAL_SESSION'` → return (A2).
2. If `!r.bridge?.attached` → return.
3. `sessionEventRev += 1` — **synchronously, on the SDK's call stack, before anything is scheduled** (G69): a session read that captured an older revision can be recognised as stale when it settles.
4. If `r.persistFailed` → return (**G19(a)**: an event received during a persist failure is dropped, never queued).
5. Enqueue `{ kind: 'auth', record: r, failureRev: r.failureRev, event, session, rev: sessionEventRev }` and schedule a drain.

**Delivery queue.** One host FIFO of pending entries (auth events, `appActive`; S3 adds `sessionConfirmed`) and at most one scheduled drain, whose handle the host keeps.
- **Scheduling (S1-4, S1-5).** `handle = core.callClock(() => clock.setTimeout(drain, 0))` — a macrotask, so the SDK finishes its callback batch and resolves its refresh deferral before any listener runs (S9). If that throws (counted), the host uses the platform `setTimeout(drain, 0)` (also a macrotask, same ordering). If that also throws, the entry stays queued and is delivered by the next drain that is scheduled successfully.
- **Entry rule (S1-5).** When `drain` runs: `handle = null`; if `core.disposed` → return; if `core.busy()` (it was entered from inside a round, mutation or transition, e.g. a subscriber advancing the injected clock) → `core.defer(drain)` and return; `deliver()` runs it once the round and any deferred calls have committed, outside any round.
- **Per-entry, per-listener predicate (S1-1).** `drain` takes the entries present when it starts, in order. Before **each** listener invocation for an entry it rechecks: `!core.disposed`; for an auth entry `r.bridge?.attached`, `core.isTokenOwner(r)`, `!r.persistFailed`, `r.failureRev === entry.failureRev`; for `appActive` its predicate (§3.2). If the check fails, the entry is dropped for the remaining listeners. So a listener that signs out or disposes the host stops the same entry from reaching later listeners.
- **Invocation (S1-3).** Each listener is called in `try/catch`; a synchronous throw is counted. If the call returns a thenable, `.then(undefined, count)` is attached (not awaited), so an async listener's later rejection is observed and counted; listeners are not serialized on each other's promises.
- Entries added during a drain go to the next scheduled drain, in order.
- **Disposal** (§3.2): the queue is emptied and the drain handle cleared through `core.callClock(() => clock.clearTimeout(handle))`; a drain already entered, or one scheduled on the platform timer, returns at its disposed check.

**Payloads** — frozen host objects, typed with a deep-readonly session (S1-27):
- `{ kind: 'auth', handle, event, session: DeepReadonly<Session> | null, rev }` — `handle` = `core.ownerHandle()` at invocation; `event` and `session` exactly as the SDK passed them (same object identity; the type forbids mutation, the object is not frozen because the SDK owns it); `rev` = the revision recorded at step 3;
- `{ kind: 'appActive', activation }`;
- S3 adds `{ kind: 'sessionConfirmed', handle, rev }`. There is **no** `persistFailed` event (O-11).

**`host.onEvent(fn)`** → unsubscribe. As HOST-1's `subscribe`: refused (no-op unsubscribe, `fn` never called) when disposed or inside a transition; the returned unsubscribe is likewise inert in those conditions, so a registration it was asked to remove under the guard stays registered. Listeners are independent of snapshot subscribers and never run inside a HOST-1 round.

**Isolation (H2-AC1, events half).** An entry reaches a listener only while its record is attached, not retired, token owner and not in a (new) persist failure at that invocation. Every ownership loss in this card (sign-out acceptance; `sessionEnded`, S3; disposal) detaches or retires synchronously, so a retired or leaving client delivers no event, including one queued earlier.

### 3.5 Data client and access token (S2 — not drafted yet)

Placeholder. S2 writes `accessToken`, `dataFetch`, the issued-bearer map (G10(b)) and the data-client factory (`db.retry: false`), from round 4 §3.8.

### 3.6 Session reads, session end and persist failure (S3 — not drafted yet)

Placeholder. S3 writes `sessionOf`, `readSession` (G18; `unpersisted` result, O-11), `sessionEnded` (B5), persist recovery (G19(a) remainder; re-reconciles the ticker on success), `retryCleanup`, `sessionConfirmed`, and the host side of the termination deadline (G73, using the `appActive` signal), from round 4 §§3.9, 3.11–3.12.

### 3.7 Public API of this card (completed in S4)

S1 adds: `AuthHostDeps.appState`, `host.onEvent(fn)`, `host.sessionEventRev()`, types `AppStateSource`, `HostEvent`, `DeepReadonly`; internal `core.busy()`.

### 3.8 Interfaces with HOST-1 and the TAW-57 P3 notes (S4 — not drafted yet)

Placeholder. S4 checks every seam use above against the merged code and dispositions the six P3 notes.

## 4.–6. (S4)

Placeholders: isolation argument (H2-AC1, H2-AC2), scope and allowed paths, observable changes (none, H2-AC4).

## 7. Residuals

| Id | Trigger | Effect | Preventable here? |
|---|---|---|---|
| R13 | (Accepted by the owner, O-19) The auth server answers the refresh made by the SDK's initial-session read (S2) with a malformed 2xx body | An unhandled promise rejection from the SDK's own task (logged; no host state change; same as today, where `AuthProvider` and `useSessionEmail` register the same way) | Not through the SDK's public API |

S4 completes this table.

## 8. Tests

Unit tests use the real HOST-1 host (`createAuthHost` in HOST-2 mode) with the **installed** `AuthClient` (`fetch` intercepted), the real `secureStorage` adapter over an inspectable map, the real marker over a mocked `File`, and a fake `AppStateSource` whose `currentState` and change events the test drives.

**Test protocol (S1-16, S1-17).**
- *Two clocks.* The host's injected harness clock drives host timers (drain, HOST-1 deadlines); Jest modern fake timers drive the SDK's own `setInterval`/`setTimeout` and `Date.now`, configured with `doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick']` so HOST-1's `settle()` helper keeps working. Each is advanced explicitly; a test states which clock each step advances.
- *Timer assertions* read the SDK fields `autoRefreshTicker` and `autoRefreshTickTimeout` and `jest.getTimerCount()` only after `await r.chain` for the step concerned.
- *Rejections.* Jest runs with `waitForUnhandledRejections`; each case awaits its SDK and fixture milestones (initial-session callback reached, chain settled, drain run), releases every hold, and ends with one real event-loop turn, so any unobserved rejection fails the case. The R13 fixture (malformed 2xx refresh during the initial-session read) is the only case that expects one, asserted with a scoped `unhandledRejection` capture.
- *Unit seam.* Cases marked **(unit)** drive `clients.ts` alone with a stub core; every other case uses the full host.

S1 tests (C = clients):
- **C1 Composition.** `appState` absent → `lifecycle` passed through unchanged; `onEvent` no-op; `sessionEventRev() === 0`. `appState` and `lifecycle` both → `TypeError`, no listener added, no core created. HOST-2 mode: the delegating lifecycle reaches `clients` (adoption attaches a bridge; `retired` disposes once; HOST-1's default `retired` is not used). The full existing suite, including every HOST-1 host test, passes unchanged (H2-AC4).
- **C2 AppState.** Listener added once; `'active'` → active; `'background'`, `'inactive'`, `'extension'`, `'unknown'`, `null`, `undefined` → inactive. A source that replays `'active'` synchronously during `addEventListener` while `currentState` still says `'background'` → active (replay wins). `addEventListener` throwing with `currentState = 'active'` → counted, `appActive` false, an adopted owner never starts a ticker, the host otherwise works. Disposal calls `remove()` once; a change after disposal does nothing.
- **C3 Ticker reconcile (G21).** (a) Adopted owner, active → one `startAutoRefresh`; active → active does nothing; active → background → one `stopAutoRefresh`. (b) *Coalescing:* `background → active → background` in one synchronous burst → no start (the first reconcile already sees background). (c) *Start-gap interleaving:* gate the real SDK's `_stopAutoRefresh` (spy that holds its promise) during a start; while held, (i) background the app, or (ii) retire the record; release; `await r.chain` → `autoRefreshTicker` and `autoRefreshTickTimeout` null, no timer left, and in (ii) `dispose()` ran last and once. (d) Owner adopted while inactive → no start until active. (e) `startAutoRefresh` rejecting before installation and (f) after installing the interval but before the first-tick timeout (spies) → `'uncertain'`, counted; the next AppState change stops and restarts it: exactly one interval afterwards.
- **C4 Ticker stops on every loss (H2-AC1).** (a) `beginSignOut` accepted → stop asserted at acceptance (`await r.chain`, handles null). (b) `finishSignOut` while a start is still gated (as C3(c)) → after the chain: handles null, `dispose()` once, last. (c) `host.dispose()` with a running ticker → same. (d) Persist failure (owner's main-key `setItem` rejected during a ticker refresh) → ticker stopped, `failureRev` incremented, **snapshot unchanged and no host event delivered** (O-11, S1-9). (e) A start-up client held in `initialize` and retired by `D_start` → `startAutoRefresh` never called, `dispose()` once.
- **C5 Retired tick isolation (S1-12).** (a) Ordinary hold: an owner tick's refresh response held; the owner retired; release → the SDK's post-fetch read gets `null` from the dead view and discards the response: zero `setItem` on the view, zero adapter calls from that client, no host delivery. (b) Write path: release the refresh response and gate the main-key `setItem` as it enters the view (after the SDK's commit check); retire the owner while gated; release → the SDK reached `_saveSession` and `_notifyAllSubscribers('TOKEN_REFRESHED')` (spies), the adapter received no call from that write, and no host listener received an entry.
- **C6 Bridge delivery (H8, G26).** (a) `INITIAL_SESSION` reached the registered callback (spy on the wrapped callback) and was not delivered. (b) Owner session expiring inside the 90 s margin; `refreshSession()` → one `{ kind: 'auth', event: 'TOKEN_REFRESHED' }` delivered with the owner's handle and the SDK's session object; inside the listener, `refreshingDeferred` is already `null` and a `getSession()` resolves without a second refresh request. (c) Same ordering through the platform-`setTimeout` fallback (injected `clock.setTimeout` throwing). (d) FIFO: hold the host drain (do not advance the harness clock); produce two distinct SDK events (`TOKEN_REFRESHED` via refresh, then `USER_UPDATED` via an intercepted `updateUser`, SDK 2890); advance → delivered in that order.
- **C7 Revision (G69).** Wrap the callback the bridge passes to the real `onAuthStateChange`; for one `TOKEN_REFRESHED`, `sessionEventRev()` read immediately before and immediately after the wrapped call, on the same stack, differs by one, and no host listener has run yet.
- **C8 Detach, ownership and per-listener recheck (H2-AC1, S1-1, S1-21, S1-25).** (a) An event accepted and queued, then `beginSignOut` accepted → not delivered; same with `host.dispose()`, which also empties the queue and clears the drain timer (`clock` has no pending drain). (b) Two listeners: the first calls `beginSignOut` (or `dispose()`) on delivery → the second never receives that entry. (c) After detach, a callback retained by the SDK (captured batch, or `unsubscribe` stubbed to throw so it stays stored) is invoked → returns at step 2, nothing queued, `sessionEventRev` unchanged.
- **C9 Persist failure fence (G19(a), S1-26).** Each with a deliverable control (same setup without the fault → delivered by the same drain): (a) owner's main-key save rejected through the view → a later SDK `TOKEN_REFRESHED` increments `sessionEventRev`, is not queued, not delivered; (b) an event observed queued (queue length 1), then the fault through the view, then the drain → dropped; (c) **(unit)** an entry queued, the flag set through the `persistFailed` hook and then cleared on the stub record (S3 adds the real recovery path), then the drain → dropped by `failureRev`.
- **C10 Listener isolation (S1-3).** A synchronously throwing listener and an async listener that rejects after `await getSession()` → both counted, the other listeners still receive the entry, no unhandled rejection. `onEvent` during a transition or after disposal → no-op, never called; an unsubscribe called under the guard leaves the registration intact (it still receives the next entry).
- **C11 appActive (S1-8).** `background → active` → one `{ kind: 'appActive', activation: 1 }`; active → active, active → background → none; `background → active → background` before the drain → none; two activations before one drain → only the last.
- **C12 Drain entry under a round (S1-5).** A snapshot subscriber advances the harness clock during a round while a drain is due → no listener runs inside the round; the entry is delivered once, after the round, and the listener observes the committed (not the round) snapshot.
- **C13 No unhandled rejections** across C1–C12 under the protocol above; plus the R13 fixture recorded as the single expected SDK rejection.

## 9. Findings and contract notes

| Item | Status here | Where |
|---|---|---|
| G21 | Reconcile on a per-record chain; tri-state ticker normalized by the next reconcile | §3.3, C3 |
| G26 | SDK callback synchronous, returns `undefined`; delivery in a macrotask (also on the fallback), rechecked per listener | §3.4, C6 |
| G64 | AppState installed with replay precedence; disposal removes it, empties the queue, clears the drain timer (attempt part: HOST-3) | §3.2, §3.4, C2, C8 |
| G69 | `sessionEventRev` incremented synchronously on the SDK's stack; `sessionConfirmed` in S3 | §3.4, C7 |
| G19(a) (events) | Events received during a persist failure dropped; queued ones fenced by `failureRev` per listener | §3.4, C9 |
| G19(a) (recovery), G18, G73 (host side) | S3 | §3.6 |
| G10(b) | S2 | §3.5 |
| O-11 | No persist-failure event; flag, ticker stop and event drop only | §1, §3.3, §3.4, C4(d) |
| S1-1–S1-30 | Repaired in round 2 (S1-2 by owner decision O-19, R13) | as cited per item |
| TAW-57 P3 ×6 | S4 | §3.8 |

## 10. Contract conformance and criteria mapping (S1 rows)

| Item | Section | Test |
|---|---|---|
| H8 event bridge (S1 part of H2-AC3) | §3.4 | C6–C12 |
| H2-AC1 Isolation (events and clients) | §3.3, §3.4 | C3(c), C4, C5, C8 |
| H2-AC4 No app behaviour change | §3.1 (HOST-1 mode), and the unchanged existing suite | C1 (S4 adds the no-app-wiring source check) |
