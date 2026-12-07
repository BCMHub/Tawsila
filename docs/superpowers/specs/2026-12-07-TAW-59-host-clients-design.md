# TAW-59 (HOST-2) design: auth clients, session reads and the data connection

- Implementation card: **TAW-59 = HOST-2**, scope revision 1 (proposed 2026-12-06, TAW-57 split), `LANE: Critical — auth/session`. Acceptance criteria H2-AC1–H2-AC4 (Notion, read 2026-12-07).
- Authoring card: **TAW-62** (docs only, branch `spec/TAW-62`, local), scope revision 2 approved by the owner 2026-12-07T05:41Z. Claude authors, Codex gates. Rev 2 is a **trial of sprint authoring**: this document is written one area at a time (S1–S4), each area reviewed on its own before the next, then one full gate.
- **Status of this revision: Sprint S2, round 2** (repairs S2 review 1, findings S2-1–S2-23, `.clh/evidence/TAW-62/s2-review-1-last.md`). S1 (§§3.1–3.4, tests C1–C13) is CLOSED and not under review except where §3.5 uses it. §§3.6–3.8 are placeholders for S3–S4 and are not under review.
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

- **S2** `onAuthStateChange(cb)` (SDK 3636–3661) stores `{ id, callback, unsubscribe }` in `stateChangeEmitters` synchronously and returns `{ data: { subscription } }`; `subscription.unsubscribe()` deletes the entry synchronously. It then starts, **without a rejection handler**, an async task that awaits `initializePromise` and calls `_emitInitialSession` (3662–3700). That task loads the session through `_useSession` → `__loadSession` (a storage read through the client's storage; and, if the access token expires within `EXPIRY_MARGIN_MS` = 90 s, a refresh, 2536–2548), then calls `cb('INITIAL_SESSION', session | null)`. Errors thrown inside the callback path are caught there and the callback is invoked a **second** time with `('INITIAL_SESSION', null)`; a throw from that second call escapes the catch (S1-43). HOST-2's callback never throws (its own synchronous `try/catch`, §3.4), so neither call can escape from it; an error thrown by `__loadSession` itself that is not an `AuthError` (for example `TypeError` from `hasSession(null)`, `lib/fetch.js` 207, when a refresh answers 200 with JSON `null`) is rethrown (4048–) and rejects the unobserved task with no SDK log (R13). The initial read is independent of AppState: an adopted owner inside the margin can refresh and emit `TOKEN_REFRESHED` before `INITIAL_SESSION`, ticker or not (S1-18).
- **S8** `_startAutoRefresh` (4463–4503) begins with `await this._stopAutoRefresh()` and only then installs its timers, so a stop called while a start is awaiting is overtaken by that start.
- **S9** `_notifyAllSubscribers` (4340–) copies `stateChangeEmitters.values()` into a batch and calls each callback, awaiting all (`await x.callback(event, session)`); the refresh path awaits it before resolving `refreshingDeferred` (4196–4199, 4287–4293). A callback that awaits a session read joining that deferral waits on itself. A callback removed by `unsubscribe` **after** the batch was copied is still called for that batch (S1-21). `_pendingInitNotifications` (non-null only while `initialize()` runs, opened at 360) queues only notifications with `broadcast === true`; the first `initialize()` drains the queue before it returns, so a bridge attached after `initialize` resolved never sees start-up notifications (S1-19).
- **S13** `startAutoRefresh()` (4562–4565) / `stopAutoRefresh()` (4596–4599): remove the visibility callback (synchronous), then `_startAutoRefresh` / `_stopAutoRefresh`. `_stopAutoRefresh` (4505–4517) reads each handle, sets the field to `null`, then clears it; no I/O. `_startAutoRefresh` after S8 installs **two** timers: `setInterval(tick, 30 s)` and a first-tick `setTimeout(…, 0)` that awaits `initializePromise` and runs `_autoRefreshTokenTick` (4641–). Neither method awaits network or storage. The tick (lockless path, 4682–) skips if `refreshingDeferred` is non-null, otherwise reads the session through `_useSession` (which itself refreshes inside 90 s, S2) and then calls `_callRefreshToken` when `floor((expires_at·1000 − now) / 30 s) ≤ 3` (so up to < 120 s before expiry). The ticker runs regardless of the constructor's `autoRefreshToken: false`, which only affects `initialize`/recovery and visibility handling (S5).
- **S14** `dispose()` (4630–4637) removes the visibility callback, awaits `_stopAutoRefresh()`, closes any broadcast channel and clears `stateChangeEmitters`. Work already running (a tick, a refresh) is not cancelled; its storage effects reach the client's view (dead after retirement, HOST-1 §3.3).
- **RN1** `react-native` 0.88.0 (`types_generated/Libraries/AppState/AppState.d.ts`): `AppStateStatus = 'inactive' | 'background' | 'active' | 'extension' | 'unknown'` (28) is the `'change'` payload (51); `currentState: null | undefined | string` (69); `addEventListener('change', handler)` returns an `EventSubscription` (77) whose `remove()` is declared in `vendor/emitter/EventEmitter.d.ts` 14. The runtime (`Libraries/AppState/AppState.js` 98–101) updates `currentState` **before** notifying listeners.

Data client (S2; `@supabase/supabase-js` 2.118.0 `dist/index.cjs`, `dist/index.d.cts`; `@supabase/postgrest-js` 2.118.0 `dist/index.cjs`):
- **T1** `SupabaseClientOptions.accessToken?: () => Promise<string | null>` (index.d.cts 317). When set (index.cjs 659–667): no auth client is built and `client.auth` is a Proxy whose every member read throws (the namespace exists but is unusable, S2-23); no auth-event listener is installed (685). The REST, storage and realtime clients get `this.fetch = fetchWithAuth(key, url, this._getSessionToken, settings.global.fetch, …)` (668); `_getSessionToken` returns `await this.accessToken()` (825–829). The constructor also calls `this.accessToken()` directly, at construction, and hands the result to `realtime.setAuth(token)`, catching a rejection with `console.warn` (675); realtime is built from `{ headers, accessToken: this._getAccessToken, fetch: this.fetch }` **spread with `settings.realtime` last** (670–674, 862–864), so `options.realtime.accessToken` replaces realtime's token callback; `setAuth(null)` makes realtime call that callback (realtime-js `RealtimeClient.js` 391–404, 482–499). The realtime constructor needs a `WebSocket` constructor even with no channel (realtime-js `lib/websocket-factory.js` 12–24, 77–86). `functionsFetch` (669) and the storage client (684) use the same `fetchWithAuth` wrapper.
- **T1a** `fetchWithAuth` (286–309): returns `async (input, init) => { realToken = await getAccessToken(); headers = new Headers(init?.headers); set 'apikey' if absent; if no 'Authorization': bearer = realToken ?? (allowKeyAsBearer ? key : null), set 'Authorization: Bearer <bearer>' if bearer is truthy; …; return fetch(input, { ...init, headers }) }`. So the custom `fetch` is called **synchronously in the continuation that receives the token**, with a `Headers` instance; an `Authorization` header already present in `init.headers` is kept (the token is still read first: a rejected read prevents transport; a successful one is discarded, S2-11); a `null` token sends the key as bearer (`allowKeyAsBearer` is true for the REST fetch, 292); an empty-string token sends no `Authorization` at all.
- **T2** `db.retry?: boolean` (index.d.cts 179) is passed to `PostgrestClient` (index.cjs 682).
- **P-1** postgrest-js `fetchWithRetry` (195–231; the fetch call at 206) with `retryEnabled` (277, default `true`) re-sends idempotent requests up to `DEFAULT_MAX_RETRIES = 3` (65) on a rejected non-abort fetch or a 503/520 (79, 181–185); every re-send carries `X-Retry-Count: n` (203) and calls the client fetch again, so `fetchWithAuth` awaits a fresh token. The builder hands its request over at 411. `db.retry` only sets the builder's **default**: a caller can override it per builder with `.retry(true)` (365–416, S2-2). With retry disabled an ordinary builder execution makes one attempt, hence at most one transport dispatch (zero if the token read rejects or request preparation fails, S2-19). A transport refusal resolves the builder with `status: 0` and the error (419–462).

App (`apps/mobile/src`, main d39a325), unchanged by HOST-1:
- **A2** `features/auth/AuthProvider.tsx` 189–199 (SDK callback) and 200–202 (AppState): per-provider AppState ticker `foreground(state)` → `startAutoRefresh()` iff `state === 'active'`, else `stopAutoRefresh()`, sampled at mount with `AppState.currentState ?? 'inactive'`; SDK events: `INITIAL_SESSION` ignored, SDK calls deferred outside the callback.
- **D-A1** `lib/supabase.ts` 6–15: today one memoized `createClient(url, key, { auth: { storage: secureStorage, storageKey, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false } })`. Data call sites use only `from(...)`/`rpc(...)`: `features/rides/api.ts` (rpc 151–170), `rides/rideConfig.ts`, `requests/api.ts` (rpc 273–283), `onboarding/api.ts` (rpc 50–62); seat-attempt dispatch and lookup use their own injected client (`requests/pendingAttempt.ts` 63–75, 111, 137; O-10). The wrappers map a status-0 result to `uncertain`, `rideConfig` throws its named loading errors (`onboarding/api.ts` 36–48, `rides/api.ts` 125–147, `requests/api.ts` 247–270, `rideConfig.ts` 6–27); no realtime channel, `functions` or `storage` use anywhere in `src` (outside tests). HOST-3 moves these call sites onto the host's data client; this card builds it unused.
- **A8** `onboarding/useSessionEmail.ts`: one `getSession()` read on mount (applied only if no event arrived first) and `onAuthStateChange((_e, session) => setEmail(session?.user.email ?? ''))` live.
- **A9** HOST-1 code: `Lifecycle = { adopted, signOutAccepted, retired, persistFailed }` (`host/state.ts` 23); `createHostCore` copies the four hook functions into a new `lifecycle` object at construction (183–191; `core.deps.lifecycle` aliases that object, 210), so replacing `deps.lifecycle` afterwards changes nothing; `core.callHook` (307–313) calls them in `try/catch` and counts `lifecycleErrors`. Default `retired` appends `client.dispose()` to `record.chain` (187–189). Call sites: `adopted` only at the start-up hand-off (`host/startup.ts` 121), `signOutAccepted` in `beginSignOut` (`host/signOut.ts` 43), `persistFailed` from the live view's main-key `setItem` catch when the record is token owner (`host/views.ts` 79–86), `retired` from `retire()` (`host/views.ts` 141–151). `createAuthHost` (`host/index.ts`): core constructed at 37; `core.onDispose` registrations in order: `retireLive` (38), cleanup-queue teardown (40), start-up teardown (registered inside `createStartup`, `host/startup.ts` 133). `core.defer(call)` queues `call` to run inside `deliver()` after the current round (`state.ts` 242, 324–345); `deliver()` returns at once while a round or a mutation is in progress (325), and every committed transition ends by calling it.

## 3. Design

### 3.1 Units and composition with HOST-1 (S1)

New modules in `apps/mobile/src/features/auth/host/`, each tested alone:

| Module | Job | Contract | Sprint |
|---|---|---|---|
| `clients.ts` | The HOST-2 `Lifecycle`: per-record ticker reconcile chain, AppState, event bridge, delivery queue, `onEvent`, `sessionEventRev` | H8, H2-AC1 | S1 |
| `data.ts` | `accessToken`, `dataFetch`, issued-bearer map, data-client factory | H2 (tokens), G10(b) | S2 |
| `session.ts` | `sessionOf` (A3), `readSession` classification, `sessionEnded`, persist-failure recovery, `retryCleanup`, `sessionConfirmed` | H2 (session), G18, G19(a), G73 host side | S3 |

**No HOST-1 module changes in S1** other than the composition in `index.ts` below (round 2's `core.busy()` is withdrawn: event delivery no longer runs on the injected clock, §3.4).

**Composition (`index.ts`).** `AuthHostDeps` gains one optional field `appState?: AppStateSource`, `AppStateSource = { currentState: string | null | undefined; addEventListener(type: 'change', fn: (s: string) => void): { remove(): void } }` (RN1; production passes React Native's `AppState`, in HOST-3). **Ordering contract for a compatible source** (RN1): `currentState` already reflects any change it has notified; `currentState` reads do not throw (a source that breaks either is handled by §3.2's guards, not relied on).
- **`appState` given** → HOST-2 mode. Because `createHostCore` fixes its hooks at construction (A9, S1-6), `createAuthHost` passes a **delegating lifecycle**: four functions created before the core, each forwarding to `impl[k](r)` where `impl` is a local slot. It then builds the core, registers HOST-1's dispose hooks exactly as today, then `clients = createClients({ core, appState, clock })` (which registers its own dispose hook last and installs AppState, §3.2), sets `impl = clients.lifecycle`, and only then returns. No hook can run before `impl` is set: every hook is reached only through a host operation, a start-up continuation or a client's storage view, and no client, view or operation exists or is reachable before `createAuthHost` returns. Passing `deps.lifecycle` as well throws `TypeError('lifecycle and appState are exclusive')` before anything is created.
- **`appState` absent** → HOST-1 mode, exactly as merged: `deps.lifecycle` (or HOST-1's default) is passed through unchanged and nothing in this section is installed; `onEvent` returns a no-op unsubscribe and `sessionEventRev()` returns 0.

`clients.lifecycle` replaces HOST-1's default for all four hooks (§3.3, §3.4); its `retired` still ends with `client.dispose()` on the record's chain. Every hook body is synchronous, makes no adapter or network call itself and is isolated by `core.callHook` (A9).

### 3.2 AppState (S1; G64)

- **Installation** (inside `createClients`, HOST-2 mode only), all inside one `try`: (1) `installing = true; replay = undefined`; (2) `sub = appState.addEventListener('change', onAppState)`; (3) `installing = false`; (4) `appActive = (replay ?? appState.currentState) === 'active'`. A change delivered **during** step 2 is recorded in `replay` and wins over the sample (S1-24); a change after step 3 is handled normally. `appActive` changes only through §3.2's handler after this point.
- **Installation failure (S1-7, S1-34).** If step 2 or step 4 throws: counted in `lifecycleErrors`; `installFailed = true` (latched **before** any cleanup, S1-48: `onAppState` returns at once while it is set, so a callback the source still holds after a throwing `remove()` changes nothing); `installing = false`; if `sub` was acquired, `sub.remove()` is called (caught) and `sub` dropped; `appActive = false` permanently for this host. No ticker ever starts (the host cannot know when the app leaves the foreground); session reads still refresh on demand (S2, HOST-1 S5) and every token is checked at dispatch (S2). There is no retry. Construction still completes and returns a disposable host.
- **`onAppState(s)`**, wrapped in `try/catch` (counted): if `installFailed`, return; if `installing`, set `replay = s` and return; if disposed, return. `next = (s === 'active')`. If `next === appActive`, nothing. Otherwise `appActive = next`; append a reconcile (§3.3) to every live token-owner record (in this card `core.current`, if any; HOST-3 adds its attempt client); and **only on a change to active**: `activation += 1` and enqueue the `appActive` signal `{ kind: 'appActive', activation }` (§3.4). Every value other than `'active'`, including `null`/`undefined`, is inactive, as today (A2).
- **`appActive` delivery predicate (S1-8).** The signal is delivered only if, at each listener invocation, `appActive` is still true and `activation` is still the value it carries; so a `background → active → background` sequence completed before the drain delivers nothing, and two activations before one drain deliver only the last. HOST-3 uses it as a trigger for its termination recheck (G73); S3 states the host side.
- **Disposal.** `clients`' dispose hook (registered last, A9): calls `sub.remove()` (caught) if held, clears every `onEvent` listener, empties the delivery queue and cancels the armed drain (§3.4). The AppState handler's disposed check covers a change delivered after `remove()`. There is no `preparing` attempt in this card (HOST-3 owns that part of G64).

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

**What retirement guarantees (S1-22).** A reconcile that passed its `desired` check may still install the timers after retirement began; the retired-path reconcile and `dispose()` that follow it on the same chain clear them. SDK work already running (a first tick past `await initializePromise`, a tick, a refresh) is not cancelled: its storage effects reach the dead view (HOST-1 §3.3) and its notifications are fenced by the bridge (§3.4). That is H2-AC1's ticker half: after the retired record's chain settles, it has no installed ticker timer, its view submits no new adapter call and it reaches no host listener. Physical settlement of work it forwarded **before** retirement is tracked by HOST-1's `record.drain` (HOST-1 §3.3), not by this chain (S1-46).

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

**Delivery queue (S1-5, S1-31, S1-32, S1-25, S1-47).** One host FIFO of pending entries (auth events, `appActive`; S3 adds `sessionConfirmed`), a `draining` flag and at most one **armed** drain `{ id, handle }`.
- **Platform timer only.** A drain is armed with the platform `setTimeout(() => drain(id), 0)` (a macrotask), **never** with the injected `clock`. A macrotask cannot run inside synchronous host code, so a drain can never start inside a HOST-1 delivery round, mutation, transition guard or `callClock` call, nor ahead of calls `core.defer` queued in a round: those all complete in the synchronous stack that is running (S1-5, S1-31). The platform `setTimeout` is the guaranteed scheduler for a valid `(function, 0)` call; the host does not wrap it in a fallback (S1-47). (In tests it is the timer that Jest's fake timers control, §8.)
- **Arming.** `arm()` runs when an entry is enqueued, or when a drain ends with entries left, and does nothing if a drain is armed, `draining` is set, or the host is disposed. Otherwise `id = ++armSeq`, `armed = { id, handle: setTimeout(() => drain(id), 0) }`.
- **Entry rule.** `drain(id)`: if `core.disposed` or `armed?.id !== id` → return (a cancelled or superseded arm does nothing); `armed = null`; `draining = true`; take the entries present now as the batch.
- **Per-entry, per-listener predicate (S1-1).** For each batch entry, in order, the listener set is **snapshotted** once (S1-33): a listener registered during the entry receives only later entries; a listener unsubscribed during the entry is skipped if not yet called. Before **each** listener invocation the host rechecks: `!core.disposed`; for an auth entry `r.bridge?.attached`, `core.isTokenOwner(r)`, `!r.persistFailed`, `r.failureRev === entry.failureRev`; for `appActive` its predicate (§3.2). If the check fails, the entry is dropped for the remaining listeners.
- **Invocation (S1-3).** Each listener is called in `try/catch`; a synchronous throw is counted. If the call returns a thenable, `.then(undefined, count)` is attached (not awaited), so an async listener's later rejection is observed and counted; listeners are not serialized on each other's promises.
- **End.** `draining = false` in a `finally`; if entries remain (enqueued during the batch, e.g. by a listener that activated the app), `arm()`. So entries are delivered strictly in FIFO order, one drain at a time, and no entry is delivered while another drain is running (S1-32).
- **Disposal** (§3.2): the queue is emptied, `armed` is cleared and its handle cancelled with the platform `clearTimeout` (the scheduler that created it, S1-25); a drain already running sees `core.disposed` at its next per-listener check; a cancelled or superseded drain returns at its entry check. Arming checks `core.disposed` first, so nothing is armed after disposal.
- **Ordering guarantee (S1-44).** The macrotask boundary guarantees that, for the refresh that produced an auth event, the SDK has resolved that refresh's deferral before any host listener runs (the SDK's synchronous host callback returns at once, and the deferral resolves in microtasks after the batch, S9) — unless another, non-host callback in the same SDK batch holds the batch across turns; the host registers the only callback on its clients. It does not guarantee that no **other** refresh has started by delivery time.

**Payloads** — frozen host objects, typed with a deep-readonly session (S1-27):
- `{ kind: 'auth', handle, event, session: DeepReadonly<Session> | null, rev }` — `handle` = `core.ownerHandle()` at invocation; `event` and `session` exactly as the SDK passed them (same object identity; the type forbids mutation, the object is not frozen because the SDK owns it); `rev` = the revision recorded at step 3;
- `{ kind: 'appActive', activation }`;
- S3 adds `{ kind: 'sessionConfirmed', handle, rev }`. There is **no** `persistFailed` event (O-11).

**`host.onEvent(fn)`** → unsubscribe. As HOST-1's `subscribe`: refused (no-op unsubscribe, `fn` never called) when disposed or inside a transition; the returned unsubscribe is likewise inert in those conditions, so a registration it was asked to remove under the guard stays registered. Listeners are independent of snapshot subscribers and never run inside a HOST-1 round.

**Isolation (H2-AC1, events half).** An entry reaches a listener only while its record is attached, not retired, token owner and not in a (new) persist failure at that invocation. Every ownership loss in this card (sign-out acceptance; `sessionEnded`, S3; disposal) detaches or retires synchronously, so a retired or leaving client delivers no event, including one queued earlier.

### 3.5 Data client and access token (S2; H2-AC2, H2 tokens, G10(b), B1)

**Deps and mode.** `AuthHostDeps` gains `dataUrl?: string`, `publishableKey?: string` and `fetch?: typeof fetch` (default `globalThis.fetch`); HOST-3 passes the project URL and publishable key. The data functions exist **only in HOST-2 mode** (`appState` given, §3.1), because they depend on S1's `failureRev` (S2-6); in HOST-1 mode `dataClient`, `accessToken` and `dataFetch` throw / reject `TypeError('HOST-2 mode required')`, so no HOST-1 test observes them.

**Entry guard (S2-4, S2-5).** `accessToken`, `dataFetch` and `dataClient` refuse — throw, or for `dataFetch` reject — `TypeError('host busy')` while `core.inTransition` or `core.inClock > 0` (HOST-1 §3.2 guard and clock guard; an ownership-loss listener or a Proxy trap during outcome validation can therefore not read a session or reach transport), and `TypeError('host disposed')` once `core.disposed`. During a delivery round they act normally (they change no host state).

**Token owner.** In this card the token owner is `core.current` when `core.isTokenOwner(core.current)` (HOST-1 §3.2); HOST-3 adds its attempt client. `owner()` returns that record or `null`.

**`host.dataClient()`**, memoized, one per host, after the entry guard:
```
constructing = true
try client = createClient(dataUrl, publishableKey, {
      accessToken: () => constructing ? Promise.resolve(null) : host.accessToken(),
      global: { fetch: host.dataFetch },
      db: { retry: false },
      realtime: { accessToken: async () => null } })
finally constructing = false
```
Missing `dataUrl` or `publishableKey` → `TypeError`, nothing created. The constructor's direct bootstrap call (T1) runs while `constructing` and gets `null` without reading any session, and realtime's own token callback is replaced by one that always returns `null`: so construction reads no session, refreshes nothing, writes no storage, triggers no S1 event, and realtime never holds a user token (S2-3). Realtime, `functions` and `storage` are **unsupported surfaces** of this client (D-A1: none is used); requests they make still pass through `dataFetch`. `client.auth` is unusable (T1). On disposal the host drops its reference to the client.

**`host.accessToken(): Promise<string | null>`** (supabase-js awaits it before every request, T1a), after the entry guard:
```
r = owner(); if r === null → return null                       // anonymous: the key is sent (T1a)
if r.persistFailed → throw TypeError('session not persisted')
fr = r.failureRev                                              // S1 §3.4, S2-6
try res = await r.client.getSession() catch → throw TypeError('session read failed')
if core.disposed or owner() !== r or r.persistFailed or r.failureRev !== fr → throw TypeError('session ended')
if res.error → throw TypeError('session read failed')
s = res.data.session
if !validSessionShape(s) → throw TypeError('no session')        // S2-7
t = s.access_token
e = issued.get(t)
if e !== undefined and e.id !== r.id → throw TypeError('bearer reused')   // G10(b)
issued.set(t, { id: r.id, failureRev: r.failureRev }); return t
```
`validSessionShape(s)` is HOST-1's Shape rule (HOST-1 §3.3) applied to the session object instead of its stored text (non-empty `access_token` and `refresh_token` strings, finite `expires_at > 0`, `user` an object with a non-empty string `id` and no own `__isUserNotAvailableProxy`); `views.ts` exports it alongside `isValidSession`. It covers a session the SDK returns straight from an on-demand refresh, which never passed the view's read check (S2-7). `getSession` reads the owner's storage through its live view and may refresh inside the 90 s margin; a refresh whose save fails sets `persistFailed` and increments `failureRev` (S1), so the recheck refuses even if a recovery cleared the flag meanwhile (S2-6). A re-issue of the same string by the same record overwrites its entry with the current `failureRev`.

**Deadline (S2-15).** The read has no host deadline, as today's per-request `auth.getSession()`. A native read that never settles stalls that request **and**, because the adapter has one FIFO (HOST-1 A3), every later storage operation, including cleanups and a leaving record's `drain`; those stay bounded only in what they **publish** (HOST-1 `D_clean`, `D_start`), not in physical completion (HOST-1 R9). This card adds no new unbounded publication.

**Anonymous requests (S2-8).** With no token owner (`starting`, `cleaning`, `startFailed`, `signedOut`, `signingOut`; in HOST-3 also `attempt` before its client owns tokens) `accessToken()` returns `null`, so supabase-js sends the publishable key as bearer (T1a): the request carries **no** user's token, which is what H2-AC2 requires.

**What this card guarantees, and what it does not (S2-8).** The guarantee is at **dispatch**: no request leaves through the data client with a bearer whose issuer is not the current, non-failed token owner at that moment. It does **not** fence responses: a request dispatched while A owned the token can return A's data after A's ownership ended, and a builder created under A but first executed under B carries B's token. Applying a result to the screen of the identity that issued it is the caller's job; HOST-3 owns that handoff for every call site (owner handle captured at request start and checked with `isOwner` before applying), recorded in §3.8.

**Bearer uniqueness (G10(b)).** supabase-js passes only the bearer to `fetch` (T1a), so the bearer must identify its issuer. `issued: Map<string, { id, failureRev }>` maps each access-token string to the **id** of the first record that issued it (ids are never reused; storing the id keeps no reference to a retired client) and the `failureRev` at its latest issue. Entries are never remapped to another id: a retired record's tokens stay as tombstones, and another record presenting the same string is refused at issue. Different records cannot legitimately hold the same access token (HOST-3's new records write only sessions they obtained by their own exchange after a verified-clean pre-clear; only the start-up client adopts a stored session, once per runtime, HOST-1 §3.6); if that ever failed, the refusal fails closed. Size: one entry per distinct access token issued in the runtime (the first session's token and one per refresh). On disposal the map is cleared (S2-22).

**`host.dataFetch(input, init)`** (passed as `global.fetch`; called synchronously by `fetchWithAuth` in the continuation that received the token, T1a), after the entry guard:
```
if typeof input !== 'string' and !(input instanceof URL) → reject TypeError('unsupported request')   // S2-1: a Request may carry its own headers
try h = new Headers(init?.headers) catch → reject TypeError('bad headers')
if h.has('X-Retry-Count') → reject TypeError('retry refused')                                          // S2-2
a = h.get('Authorization')
if a !== null:
  m = /^Bearer (.+)$/.exec(a); if !m → reject TypeError('bad authorization')
  b = m[1]
  if b !== publishableKey:
    e = issued.get(b); r = owner()
    if e === undefined or r === null or r.id !== e.id or r.persistFailed or r.failureRev !== e.failureRev → reject TypeError('session ended')
try return deps.fetch(input, { ...init, headers: h }) catch (x) → reject x                              // S2-21
```
Only a URL string or `URL` is accepted, and the exact `Headers` object that was checked is the one forwarded (S2-1), so no header can reach transport unchecked. A request without `Authorization` carries no token and is dispatched (with the configured client this happens only for the SDK's empty-string branch, which HOST-2's `accessToken` never produces). The check and the transport call are in one synchronous call, so no ownership change can fall between them. Every refusal is a rejected promise; a synchronous transport throw is turned into a rejection. To a caller a refusal is a `status: 0` result (P-1), which the app's wrappers already map to `uncertain` or their loading errors (D-A1); HOST-3 records that mapping (§3.8).

**No re-send under a later owner (B1, S2-2).** `db.retry: false` makes the default one attempt per builder execution (P-1). A caller that overrides it with `.retry(true)` gets its first attempt; every re-send carries `X-Retry-Count` and is refused at dispatch, so no retry ever leaves — under the same owner or a later one (G17).

**Coverage (H2-AC2, S2-14).** The reachable ownership-ending transitions are: sign-out acceptance (HOST-1 §3.8; `owner()` becomes `null` in that transition), `sessionEnded` (S3), and runtime disposal (`dispose()`; every entry point refuses). `finishSignOut` retires a record whose ownership already ended at acceptance, and start-up retirement happens before the record ever owned tokens (HOST-1 §3.2), so neither ends ownership. A persist failure keeps the owner but refuses its tokens by `persistFailed`/`failureRev` until recovery (S3). S3 adds an installed-SDK test for a token issued before `sessionEnded` and dispatched after it. Seat requests use TAW-9's own client and are outside H2-AC2 (O-10).

### 3.6 Session reads, session end and persist failure (S3 — not drafted yet)

Placeholder. S3 must also add an installed-SDK test: token issued before `sessionEnded`, dispatched after it → refused (S2-14). S3 writes `sessionOf`, `readSession` (G18; `unpersisted` result, O-11), `sessionEnded` (B5), persist recovery (G19(a) remainder; re-reconciles the ticker on success), `retryCleanup`, `sessionConfirmed`, and the host side of the termination deadline (G73, using the `appActive` signal), from round 4 §§3.9, 3.11–3.12.

### 3.7 Public API of this card (completed in S4)

S1 adds: `AuthHostDeps.appState`, `host.onEvent(fn)`, `host.sessionEventRev()`, types `AppStateSource`, `HostEvent`, `DeepReadonly`. S2 adds (HOST-2 mode only): `AuthHostDeps.dataUrl`, `publishableKey`, `fetch`; `host.accessToken()`, `host.dataFetch(input, init)`, `host.dataClient()`; `validSessionShape` exported from `views.ts`.

### 3.8 Interfaces with HOST-1 and the TAW-57 P3 notes (S4 — not drafted yet)

Placeholder. S4 checks every seam use above against the merged code and dispositions the six P3 notes. It also records the **HOST-3 handoff** from S2 (S2-8, S2-16): response fencing at call sites (owner handle captured at request start, `isOwner` checked before applying), the status-0 → `uncertain`/loading-error mapping of a refused request, and that a live owner whose session read returns no session now fails the request instead of falling back to the key as today's SDK does (`supabase-js` 825–830).

## 4.–6. (S4)

Placeholders: isolation argument (H2-AC1, H2-AC2), scope and allowed paths, observable changes (none, H2-AC4).

## 7. Residuals

| Id | Trigger | Effect | Preventable here? |
|---|---|---|---|
| R13 | (Accepted by the owner, O-19) During the SDK's initial-session read (S2), `__loadSession` throws a non-`AuthError` — e.g. the refresh it makes is answered 200 with JSON `null` (`hasSession(null)` → `TypeError`). (A 200 `{}` instead takes the SDK's handled missing-session path.) | One unhandled promise rejection from the SDK's own task, reported only by the runtime's unhandled-rejection handler (no SDK log); no host state change. Same exposure as today, where `AuthProvider` and `useSessionEmail` register the same way | Not through the SDK's public API |

S4 completes this table.

## 8. Tests

Unit tests use the real HOST-1 host (`createAuthHost` in HOST-2 mode) with the **installed** `AuthClient` (`fetch` intercepted), the real `secureStorage` adapter over an inspectable map, the real marker over a mocked `File`, and a fake `AppStateSource` whose `currentState` and change events the test drives.

**Test protocol (S1-16, S1-17).**
- *Two clocks.* The host's injected harness clock drives HOST-1 deadlines only. Jest modern fake timers drive the platform timers — the SDK's `setInterval`/`setTimeout`/`Date.now` **and the host's event drain** (§3.4) — configured with `doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick']` so HOST-1's `settle()` helper keeps working. Each is advanced explicitly; a test states which clock each step advances.
- *Harness (S1-40).* `createTestHost` gains `appState?: AppStateSource` and an optional `newAuthClient` wrapper that records every client it creates; the adopted record is reached by a test-only accessor exported from `clients.ts` behind `__DEV__`/test guard (`__records()`), never from the public host. SDK private fields and methods (`autoRefreshTicker`, `autoRefreshTickTimeout`, `refreshingDeferred`, `stateChangeEmitters`, `_stopAutoRefresh`, `_saveSession`, `_notifyAllSubscribers`) are read or spied through one narrow test cast `sdkInternals(client)`. Queue state is observed through listener calls and `jest.getTimerCount()`; only **(unit)** cases read the queue directly.
- *Ticker fixtures (S1-37).* A session seeded 95 s before expiry (outside the 90 s load margin, inside the tick window, S13): wait for the bridge's `INITIAL_SESSION` with zero refresh requests, then advance Jest timers to the first tick and assert the tick reached the hold or fault.
- *Timer assertions* read the SDK fields `autoRefreshTicker` and `autoRefreshTickTimeout` and `jest.getTimerCount()` only after `await r.chain` for the step concerned.
- *Rejections.* Jest runs with `waitForUnhandledRejections`; each case awaits its SDK and fixture milestones (initial-session callback reached, chain settled, drain run), releases every hold, and ends with one real event-loop turn, so any unobserved rejection fails the case. The R13 fixture is **not** run under Jest's rejection tracking (S1-39): one Jest case spawns a standalone Node child that builds the installed SDK client with a 200-JSON-`null` refresh, registers a bridge-shaped callback, and exits 0 only after observing exactly one `unhandledRejection` whose reason is a `TypeError`; the Jest case asserts the child's exit code and output.
- *Unit seam.* Cases marked **(unit)** drive `clients.ts` alone with a stub core; every other case uses the full host.

S1 tests (C = clients):
- **C1 Composition.** `appState` absent → `lifecycle` passed through unchanged; `onEvent` no-op; `sessionEventRev() === 0`. `appState` and `lifecycle` both → `TypeError`, no listener added, no core created. HOST-2 mode: the delegating lifecycle reaches `clients` (adoption attaches a bridge; `retired` disposes once; HOST-1's default `retired` is not used). The full existing suite, including every HOST-1 host test, passes unchanged (H2-AC4).
- **C2 AppState.** Listener added once; change payloads `'active'` → active, `'background'`, `'inactive'`, `'extension'`, `'unknown'` → inactive; `currentState` samples `null`/`undefined` → inactive (S1-36). *Robustness (outside the compatible-source contract):* a source that replays `'active'` synchronously during `addEventListener` while `currentState` still says `'background'` → active (replay wins). `addEventListener` throwing with `currentState = 'active'` → counted, `appActive` false, an adopted owner never starts a ticker. `currentState` getter throwing after registration (S1-34) → counted, the acquired subscription's `remove()` called once, `appActive` false, `createAuthHost` returns a host that disposes normally. Disposal calls `remove()` once; a change after disposal does nothing.
- **C3 Ticker reconcile (G21).** (a) Adopted owner, active → one `startAutoRefresh`; active → active does nothing; active → background → one `stopAutoRefresh`. (b) *Coalescing:* `background → active → background` in one synchronous burst → no start (the first reconcile already sees background). (c) *Start-gap interleaving:* gate the real SDK's `_stopAutoRefresh` (spy that holds its promise) during a start; while held, (i) background the app, or (ii) retire the record; release; `await r.chain` → `autoRefreshTicker` and `autoRefreshTickTimeout` null, no timer left, and in (ii) `dispose()` ran last and once. (d) Owner adopted while inactive → no start until active. (e) `startAutoRefresh` rejecting once before installation and (f) once after installing the interval but before the first-tick timeout (one-shot spies) → `'uncertain'`, counted; then `background → active` in one synchronous burst (S1-35) → the first pending reconcile sees `desired`, stops and restarts: afterwards exactly one interval and at most one first-tick timeout.
- **C4 Ticker stops on every loss (H2-AC1).** (a) `beginSignOut` accepted → stop asserted at acceptance (`await r.chain`, handles null). (b) `finishSignOut` while a start is still gated (as C3(c)) → after the chain: handles null, `dispose()` once, last. (c) `host.dispose()` with a running ticker → same. (d) Persist failure (owner's main-key `setItem` rejected during a ticker refresh, using the 95 s ticker fixture) → ticker stopped, `failureRev` incremented, **snapshot unchanged and no host event delivered** (O-11, S1-9). (e) A start-up client held in `initialize` and retired by `D_start` → `startAutoRefresh` never called, `dispose()` once.
- **C5 Retired tick isolation (S1-12).** (a) Ordinary hold (95 s ticker fixture): an owner tick's refresh response held; the owner retired; release → the SDK's post-fetch read gets `null` from the dead view and discards the response: zero `setItem` on the view, zero adapter calls from that client, no host delivery. (b) Write path: release the refresh response and gate the main-key `setItem` **before** it reaches the view — a wrapper around the view's `setItem` that awaits the gate and only then calls the original (the existing `spyOnView().gate()` gates after the adapter call and cannot be used, S1-38); retire the owner while gated; release → the SDK reached `_saveSession` and `_notifyAllSubscribers('TOKEN_REFRESHED')` (spies), the adapter received no call from that write, and no host listener received an entry.
- **C6 Bridge delivery (H8, G26).** (a) `INITIAL_SESSION` reached the registered callback (spy on the wrapped callback) and was not delivered. (b) Owner session **outside** the 90 s margin (S1-13; inside it `refreshSession()` refreshes twice); after `INITIAL_SESSION`, `refreshSession()` → exactly one refresh request and one `{ kind: 'auth', event: 'TOKEN_REFRESHED' }` delivered with the owner's handle and the SDK's session object; in the wrapped SDK callback `refreshingDeferred` is non-null, in the host listener it is `null`, and the listener's `getSession()` adds no request. (c) The injected harness clock is never used for delivery: advancing it delivers nothing; advancing Jest timers delivers. (d) FIFO: hold the host drain (do not advance the harness clock); produce two distinct SDK events (`TOKEN_REFRESHED` via refresh, then `USER_UPDATED` via an intercepted `updateUser`, SDK 2890); advance → delivered in that order.
- **C7 Revision (G69).** Wrap the callback the bridge passes to the real `onAuthStateChange`; for one `TOKEN_REFRESHED`, `sessionEventRev()` read immediately before and immediately after the wrapped call, on the same stack, differs by one, and no host listener has run yet. The same wrapper asserts the bridge callback returns `undefined` for an accepted event and for each early return (`INITIAL_SESSION`, detached, persist failure) (S1-41).
- **C8 Detach, ownership and per-listener recheck (H2-AC1, S1-1, S1-21, S1-25).** (a) An event accepted and queued, then `beginSignOut` accepted → not delivered; same with `host.dispose()`, which also empties the queue and cancels the armed drain (`jest.getTimerCount()` drops by one; advancing Jest timers delivers nothing). (b) Two listeners: the first calls `beginSignOut` (or `dispose()`) on delivery → the second never receives that entry. (c) After detach, a callback retained by the SDK (captured batch, or `unsubscribe` stubbed to throw so it stays stored) is invoked → returns at step 2, nothing queued, `sessionEventRev` unchanged. (d) Arm IDs (S1-32): an armed drain cancelled by disposal and a stale callback invoked by hand with the old ID → returns at once.
- **C9 Persist failure fence (G19(a), S1-26).** Each with a deliverable control (same setup without the fault → delivered by the same drain): (a) owner's main-key save rejected through the view → a later SDK `TOKEN_REFRESHED` increments `sessionEventRev`, is not queued, not delivered; (b) an event observed queued (queue length 1), then the fault through the view, then the drain → dropped; (c) **(unit)** an entry queued; on the stub record set `persistFailed = true` first (as HOST-1 does), then invoke the hook → assert `failureRev` advanced and a reconcile appended; clear only `persistFailed`; drain → dropped by `failureRev` (S1-26; S3 adds the real recovery path).
- **C10 Listener isolation (S1-3).** A synchronously throwing listener and an async listener that rejects after `await getSession()` → both counted, the other listeners still receive the entry, no unhandled rejection. `onEvent` during a transition or after disposal → no-op, never called; an unsubscribe called under the guard leaves the registration intact (it still receives the next entry). A listener that registers another listener during an entry → the new one receives only later entries; one that unsubscribes a not-yet-called listener → that listener is skipped for the entry (S1-33).
- **C11 appActive (S1-8).** `background → active` → one `{ kind: 'appActive', activation: 1 }`; active → active, active → background → none; `background → active → background` before the drain → none; two activations before one drain → only the last.
- **C12 Drain never inside host code (S1-5, S1-31, S1-32).** (a) A snapshot subscriber advances the harness clock during a round with an entry queued → no listener runs (the drain is not on that clock). (b) A round in which subscriber A queues an event-producing action and subscriber B calls `dispose()` (deferred) → after Jest timers advance, no listener runs (disposal committed before any drain). (c) A listener that, while receiving auth entry 1 of 2, activates the app and advances Jest timers → listeners receive entry 1 (all), entry 2, then `appActive`, in that order; only one drain runs at a time.
- **C13 No unhandled rejections** across C1–C12 under the protocol above; R13 verified by the child-process case only.

S2 tests (D = data), in HOST-2 mode, using `host.dataClient()` over the installed supabase-js with `deps.fetch` a recording mock (no network), the S1 harness, and a Jest environment that provides a `WebSocket` constructor (or a test-only stub assigned to `global.WebSocket` before construction; S2-20). Each case starts counting only after construction and start-up have settled (S2-9, S2-17).
- **D1 Construction (S2-3, S2-9).** `dataClient()` twice → same object; missing `dataUrl`/`publishableKey` → `TypeError`; HOST-1 mode → `TypeError`. `dataClient().auth.getSession` read throws (T1). With an adopted owner whose session expires inside the 90 s margin: construction makes **zero** `getSession` calls, zero refresh requests, zero storage calls and delivers no S1 event; after it settles, realtime's token is `null` (its `accessToken` callback returned `null`).
- **D2 Anonymous.** No owner (`signedOut`) → `from('t').select()` dispatches once with `apikey: <key>` and `Authorization: Bearer <key>`; same in `startFailed` and `signingOut`; same for `rpc('f')` (POST).
- **D3 Owner.** Adopted owner → `from().select()` and `rpc()` each carry the owner's access token; one `getSession` per execution; `issued` holds `{ id: owner.id, failureRev }`.
- **D4 No retry (B1, S2-2, S2-17, S2-19).** A GET answered 503 → one token read, one transport call, builder resolves with status 503; a GET whose transport rejects → one token read, one transport call, builder resolves with status 0. A builder with `.retry(true)` answered 503 → the first attempt is dispatched; the re-send (with `X-Retry-Count`) is refused: still one transport call.
- **D5 Loss before issue (S2-17).** After construction and start-up settle, hold the owner's next main-key read; execute a select; `beginSignOut` accepted; release → builder resolves status 0 with `session ended`, zero transport calls.
- **D6 Loss between issue and dispatch (S2-10).** Build the client through a test factory that wraps the `accessToken` option before passing it to the real SDK: the wrapper awaits the real `host.accessToken()`, then awaits a test gate; while gated, accept sign-out (variant: `host.dispose()`); release → `dataFetch` refused (spy on the guard path), zero transport calls; an `rpc()` variant likewise.
- **D7 Persist failure (S2-6, S2-11).** (a) Owner's main-key save rejected → a builder's token read rejects `session not persisted`, zero transport. (b) A token issued before the failure, presented through `host.dataFetch` directly → refused. (c) **(unit, `data.ts` seam)** a `getSession` held; the record's save fails (`failureRev` +1) and its flag is cleared again (recovery stand-in); release → `session ended`; a token issued before the failure presented after the flag is cleared → refused by `failureRev`.
- **D8 Bearer reuse (G10(b), S2-12).** **(unit, `data.ts` seam)** one stub core and one `issued` map, two real SDK records whose stored bytes carry the same access token, an explicit owner switch from the first to the second: the first issues the token; after the switch the second's issue → `bearer reused`; the first's token at dispatch → refused. Map values carry numeric ids.
- **D9 Transport input (S2-1, S2-18, S2-21).** Direct `host.dataFetch` calls: a `Request` object carrying a retired owner's bearer and no `init.headers` → rejected, zero transport; caller-set `Authorization: Bearer <unknown>` → rejected; `Authorization: Basic x` → rejected; no `Authorization` → dispatched, and transport receives the same `Headers` object that was checked; transport throwing synchronously → returned promise rejects with that error. A separate fixture with a custom `accessToken` callback returning `''` through the real SDK → the request has no `Authorization` and is dispatched.
- **D10 Guard and disposal (S2-4, S2-5, S2-22).** Inside an `onOwnershipLost` listener and inside a Proxy trap during `beginSignOut` outcome validation: `dataFetch` with the key → rejected `host busy`, zero transport; `accessToken` → `host busy`, no `getSession`. After `host.dispose()`: `accessToken` throws, `dataFetch` rejects for every bearer including the key, the first `dataClient()` call after disposal → `TypeError` and no client constructed; a client obtained before disposal → its requests are refused; `issued` is empty.
- **D11 Shape (S2-7).** The owner inside the margin; the refresh answers 200 with token fields and `expires_in` but no `user.id` → `accessToken` throws `no session`, zero transport, nothing added to `issued`.
- **D12 No unhandled rejections** across D1–D11 (protocol of §8); D1 and D10 wait for construction to settle before the final event-loop turn.

## 9. Findings and contract notes

| Item | Status here | Where |
|---|---|---|
| G21 | Reconcile on a per-record chain; tri-state ticker normalized by the next reconcile | §3.3, C3 |
| G26 | SDK callback synchronous, returns `undefined`; delivery on the platform macrotask, one drain at a time, rechecked per listener | §3.4, C6, C7, C12 |
| G64 | AppState installed with replay precedence and guarded sampling; disposal removes it, empties the queue, cancels the armed drain (attempt part: HOST-3) | §3.2, §3.4, C2, C8 |
| G69 | `sessionEventRev` incremented synchronously on the SDK's stack; `sessionConfirmed` in S3 | §3.4, C7 |
| G19(a) (events) | Events received during a persist failure dropped; queued ones fenced by `failureRev` per listener | §3.4, C9 |
| G19(a) (recovery), G18, G73 (host side) | S3 | §3.6 |
| G10(b) | First issuer wins; ids (with `failureRev`) as tombstones; refusal at issue and at dispatch | §3.5, D8 |
| B1 / G17 | `db.retry: false` default plus `X-Retry-Count` refused at dispatch: no re-send leaves | §3.5, D4 |
| S2-1–S2-23 | Repaired in S2 round 2 | as cited per item |
| O-11 | No persist-failure event; flag, ticker stop and event drop only | §1, §3.3, §3.4, C4(d) |
| S1-1–S1-30 | Repaired in round 2 (S1-2 by owner decision O-19, R13) | as cited per item |
| S1-48 | Repaired after the S1 closing check: installation-failure latch | §3.2 |
| S1-31–S1-47 | Repaired in round 3: delivery on the platform timer with arm IDs and a single active drain (S1-5, S1-25, S1-31, S1-32, S1-47); listener snapshot (S1-33); guarded sampling (S1-34); R13 narrowed (S1-2); test recipes (S1-13, S1-26, S1-35–S1-43); S1-44–S1-46 wording | as cited per item |
| TAW-57 P3 ×6 | S4 | §3.8 |

## 10. Contract conformance and criteria mapping (S1 and S2 rows)

| Item | Section | Test |
|---|---|---|
| H8 event bridge (S1 part of H2-AC3) | §3.4 | C6–C13 |
| H2-AC1 Isolation (events and clients) | §3.3, §3.4 | C3(c), C4, C5, C8 |
| H2-AC2 Token ownership (at dispatch; response fencing is HOST-3's, §3.8) | §3.5 | D2–D11 |
| H2 `accessToken`, `dataFetch`, `db.retry: false` (S2 part of H2-AC3; A3 `sessionOf` is S3) | §3.5 | D1–D12 |
| H2-AC4 No app behaviour change | §3.1 (HOST-1 mode), and the unchanged existing suites: `npm test` and `npm run test:integration` in `apps/mobile` (S1-42) | C1 (S4 adds the no-app-wiring source check) |
