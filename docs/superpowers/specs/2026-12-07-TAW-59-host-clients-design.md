# TAW-59 (HOST-2) design: auth clients, session reads and the data connection

- Implementation card: **TAW-59 = HOST-2**, scope revision 1 (proposed 2026-12-06, TAW-57 split), `LANE: Critical — auth/session`. Acceptance criteria H2-AC1–H2-AC4 (Notion, read 2026-12-07).
- Authoring card: **TAW-62** (docs only, branch `spec/TAW-62`, local), scope revision 2 approved by the owner 2026-12-07T05:41Z. Claude authors, Codex gates. Rev 2 is a **trial of sprint authoring**: this document is written one area at a time (S1–S4), each area reviewed on its own before the next, then one full gate.
- **Status of this revision: All four spec sprints (S1–S4) CLOSED.** S4 closing check: Claude Fable as Codex-role reviewer, owner one-off exception, PASS on 982932b (`.clh/evidence/TAW-62/s4-check-3-last.md`); its one P2 (S4-41) applied after. Next: one full-document gate at the exact final revision. The re-check of S3 round 5 was deferred to that gate.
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
| O-20 | (Owner, 2026-12-07, S4-20: "Accept R14") A stored login may return for the **same user** after a misleading final server error, failed deletes, a failed marker write and a restart, all together. Accepted as residual **R14** (§7); exception to O-4 for this item only. |
| O-19 | (Owner, 2026-12-07, S1-2: "Accept as residual") The SDK's initial-session task (S2) can reject unobserved when the auth server answers a refresh with a malformed 2xx body; today's app has the same exposure. Accepted as residual **R13** (§7); exception to O-4 for this item only. |
| S-1 | (2026-12-06) TAW-57 split into HOST-1/2/3; this card is library-only (H2-AC4). The production instance and every app call site are HOST-3's. |

## 2. Verified facts

HOST-1 §2 facts T3–T5, S0, S1, S4–S7, S10, S12 and N1–N3 hold and are not repeated. Added or narrowed here (installed packages):

- **S2** `onAuthStateChange(cb)` (SDK 3636–3661) stores `{ id, callback, unsubscribe }` in `stateChangeEmitters` synchronously and returns `{ data: { subscription } }`; `subscription.unsubscribe()` deletes the entry synchronously. It then starts, **without a rejection handler**, an async task that awaits `initializePromise` and calls `_emitInitialSession` (3662–3700). That task loads the session through `_useSession` → `__loadSession` (a storage read through the client's storage; and, if the access token expires within `EXPIRY_MARGIN_MS` = 90 s, a refresh, 2536–2548), then calls `cb('INITIAL_SESSION', session | null)`. Errors thrown inside the callback path are caught there and the callback is invoked a **second** time with `('INITIAL_SESSION', null)`; a throw from that second call escapes the catch (S1-43). HOST-2's callback never throws (its own synchronous `try/catch`, §3.4), so neither call can escape from it; an error thrown by `__loadSession` itself that is not an `AuthError` (for example `TypeError` from `hasSession(null)`, `lib/fetch.js` 207, when a refresh answers 200 with JSON `null`) is rethrown (4048–) and rejects the unobserved task with no SDK log (R13). The initial read is independent of AppState: an adopted owner inside the margin can refresh and emit `TOKEN_REFRESHED` before `INITIAL_SESSION`, ticker or not (S1-18).
- **S8** `_startAutoRefresh` (4463–4503) begins with `await this._stopAutoRefresh()` and only then installs its timers, so a stop called while a start is awaiting is overtaken by that start.
- **S9** `_notifyAllSubscribers` (4340–) copies `stateChangeEmitters.values()` into a batch and calls each callback, awaiting all (`await x.callback(event, session)`); the refresh path awaits it before resolving `refreshingDeferred` (4196–4199, 4287–4293). A callback that awaits a session read joining that deferral waits on itself. A callback removed by `unsubscribe` **after** the batch was copied is still called for that batch (S1-21). `_pendingInitNotifications` (non-null only while `initialize()` runs, opened at 360) queues only notifications with `broadcast === true`; the first `initialize()` drains the queue before it returns, so a bridge attached after `initialize` resolved never sees start-up notifications (S1-19).
- **S13** `startAutoRefresh()` (4562–4565) / `stopAutoRefresh()` (4596–4599): remove the visibility callback (synchronous), then `_startAutoRefresh` / `_stopAutoRefresh`. `_stopAutoRefresh` (4505–4517) reads each handle, sets the field to `null`, then clears it; no I/O. `_startAutoRefresh` after S8 installs **two** timers: `setInterval(tick, 30 s)` and a first-tick `setTimeout(…, 0)` that awaits `initializePromise` and runs `_autoRefreshTokenTick` (4641–). Neither method awaits network or storage. The tick (lockless path, 4682–) skips if `refreshingDeferred` is non-null, otherwise reads the session through `_useSession` (which itself refreshes inside 90 s, S2) and then calls `_callRefreshToken` when `floor((expires_at·1000 − now) / 30 s) ≤ 3` (so up to < 120 s before expiry). The ticker runs regardless of the constructor's `autoRefreshToken: false`, which only affects `initialize`/recovery and visibility handling (S5).
- **S14** `dispose()` (4630–4637) removes the visibility callback, awaits `_stopAutoRefresh()`, closes any broadcast channel and clears `stateChangeEmitters`. Work already running (a tick, a refresh) is not cancelled; its storage effects reach the client's view (dead after retirement, HOST-1 §3.3).
- **S15** Error helpers exported by `@supabase/auth-js` (`index.js` 11–14; `lib/errors.d.ts` 214, 238): `isAuthRetryableFetchError`, `isAuthRefreshDiscardedError`. `getSession()` resolves `{ data: { session }, error }` and can also **throw** a non-`AuthError` (e.g. `hasSession(null)`, `lib/fetch.js` 207). On a refresh failure the SDK re-reads storage (4295–4333): if the re-read shows an access token that is still valid it returns that session with `error: null` (proactive-preserve, retryable or not; a discard can be masked the same way); otherwise a non-retryable failure removes the session through the view and resolves `{ session: null, error }`, and a retryable one keeps it and resolves with the error. Retryable failures are retried with backoff inside one call (4021–4046), so one `getSession` can span many requests and > 15 s. A 2xx body that fails JSON parsing becomes a status-0 `AuthRetryableFetchError` (`lib/fetch.js` 119–143); a non-JSON **4xx** becomes a statusless `AuthUnknownError` (35–54, `lib/errors.js` 79–86), treated as permanent. The refresh request is `POST <url>/token?grant_type=refresh_token` (4035).
- **S16** Refresh-token rotation (Supabase Auth **server** behaviour, documented at supabase.com/docs/guides/auth/sessions; not verifiable from the installed packages): a refresh returns a new refresh token. The previous one is still accepted within a short reuse interval **or while it is the parent of the currently active token** — the ordinary case after one rotation whose save failed. Presenting an older (superseded) one outside those rules is rejected and can be treated as reuse, revoking the session. After a failed main-key save the stored bytes may hold the old session or, if the adapter rejected after its manifest committed (`secureStorage.ts` 85–107), the new one.
- **A10** `features/auth/secureStorage.ts` 77–79: `setItem` rejects non-ASCII values (`Session must be ASCII`) and oversized ones before native I/O. The SDK stores `JSON.stringify(session)` with `user_metadata` unescaped, so a non-ASCII Google display name may make every save fail — a pre-existing limitation outside this card, recorded by the owner as a warning note on TAW-15's hands-on check (2026-12-07). Here it is simply a persistent persist failure.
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
| `session.ts` | `sessionOf` (A3), `readSession` classification, `endSession`, persist-failure recovery, `retryCleanup`, `sessionConfirmed` | H2 (session), G18, G19(a), G73 host side | S3 |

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
| `persistFailed(r)` (main-key save failed on the token owner) | `r.failureRev += 1`; append a reconcile (stops the ticker while the flag is set); if a recovery operation `r.recovery` is running with `op.fr` ≠ the new `failureRev`, settle every caller waiting on it with `'unpersisted'` at once — single flight still holds until the SDK call physically settles (S3-49, S4-41). No host event (O-11) |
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

**Isolation (H2-AC1, events half).** An entry reaches a listener only while its record is attached, not retired, token owner and not in a (new) persist failure at that invocation. Every ownership loss in this card (sign-out acceptance; `endSession`, S3; disposal) detaches or retires synchronously, so a retired or leaving client delivers no event, including one queued earlier.

### 3.5 Data client and access token (S2; H2-AC2, H2 tokens, G10(b), B1)

**Deps and mode.** `AuthHostDeps` gains `dataUrl?: string`, `publishableKey?: string` and `fetch?: typeof fetch` (default `globalThis.fetch`); HOST-3 passes the project URL and publishable key. The three data methods are present on the host in both modes but **work only in HOST-2 mode** (`appState` given, §3.1), because they depend on S1's `failureRev`; in HOST-1 mode they refuse with `TypeError('HOST-2 mode required')` — `dataClient()` by a synchronous throw, `accessToken()` and `dataFetch()` by a rejected promise (S2-32) — so no HOST-1 test observes them.

**Entry guard (S2-4, S2-5).** `accessToken`, `dataFetch` and `dataClient` refuse — `dataClient` by a synchronous throw, the other two by a rejected promise — `TypeError('host busy')` while `core.inTransition` or `core.inClock > 0` (HOST-1 §3.2 guard and clock guard; an ownership-loss listener or a Proxy trap during outcome validation can therefore not read a session or reach transport), and `TypeError('host disposed')` once `core.disposed`. During a delivery round they act normally (they change no host state).

**Token owner (S2-29).** S2 adds one shared, record-returning selector to HOST-1's core: `core.tokenOwner(): ClientRecord | null` = `core.current` if `!core.disposed && core.current !== null && !core.current.retired`, else `null`; and redefines `core.isTokenOwner(r)` as `core.tokenOwner() === r` (identical results today, `host/state.ts` 276–278; HOST-1's tests are unchanged). Handles (`ownerHandle`), the view's `persistFailed` condition (`host/views.ts` 79–86, via `isTokenOwner`), S1's reconcile and bridge checks, and S2's issue and dispatch checks (`owner()` below is `core.tokenOwner()`) all read this one selector. HOST-3 makes its attempt client a token owner by extending `core.tokenOwner()` together with the three seams listed in §3.8 (S3-17); no S1/S2/S3 module keeps its own selection.

**`host.dataClient(h: Handle | null): DataClient`** (S2-8), after the entry guard (checked on **every** call, including when a cached client exists, S2-5). It returns a frozen **façade** `{ from, rpc }` — `from(table)` and `rpc(fn, args?, options?)` forwarded to a raw supabase-js client — and never the raw client (S2-25). There is one raw client per **binding**: one for `null` (anonymous) and one per owner handle (kept in a `WeakMap` keyed by the handle, so a dead identity's client is collectable), each built once, lazily, and memoized while the host lives. A caller binds its work to the identity it started under by passing the handle it captured at screen or action start (HOST-3, §3.8):
- **`null` binding (anonymous).** Its token callback returns `null` without reading any session; its fetch dispatches only requests whose `Authorization` is the publishable key or absent. It never carries or reads a user's token.
- **Handle binding `h`.** Its token callback is `accessTokenFor(h)` and its fetch is `dataFetchFor(h, …)` (below): both refuse unless `isOwner(h)` holds **at token lookup and again at the final dispatch check**. So work started under A that runs after A's ownership ended — even if B has since signed in — is refused before any session read and never dispatches, neither with B's token nor anonymously.
Each raw client is built as:
```
constructing = true
try raw = createClient(dataUrl, publishableKey, {
      accessToken: () => constructing ? Promise.resolve(null) : tokenFor(binding),
      global: { fetch: (input, init) => fetchFor(binding, input, init) },
      db: { retry: false },
      realtime: { accessToken: async () => null } })
finally constructing = false
```
Missing `dataUrl` or `publishableKey` → `TypeError`, nothing created. The constructor's direct bootstrap call (T1) runs while `constructing` and gets `null` without reading any session, and realtime's own token callback is replaced by one that always returns `null`: so construction reads no session, refreshes nothing, writes no storage, triggers no S1 event, and realtime never holds a user token (S2-3). The façade exposes no realtime, `functions`, `storage` or `auth` surface, so the only way a request leaves is PostgREST through `dataFetch` (realtime's socket transport, which never calls `fetch`, is unreachable; S2-25). On disposal the host drops its references to every façade and raw client.

**`accessTokenFor(h)`** (a handle-bound client's token callback; supabase-js awaits it before every request, T1a), after the entry guard. `host.accessToken()` is the same procedure without the handle checks (returns `null` when there is no owner):
```
if !isOwner(h) → throw TypeError('session ended')               // S2-8: before any read
r = owner()
if r.persistFailed → throw TypeError('session not persisted')
fr = r.failureRev                                              // S1 §3.4, S2-6
try res = await r.client.getSession() catch → throw TypeError('session read failed')
if core.disposed or owner() !== r or !isOwner(h) or r.persistFailed or r.failureRev !== fr → throw TypeError('session ended')
if res.error → throw TypeError('session read failed')
s = res.data.session
if !validSessionShape(s) → throw TypeError('no session')        // S2-7
t = s.access_token
e = issued.get(t)
if e !== undefined and (e.id !== r.id or e.failureRev !== r.failureRev) → throw TypeError('bearer reused')   // G10(b), S2-6
if e === undefined: issued.set(t, { id: r.id, failureRev: r.failureRev })
return t
```
`validSessionShape(s)` is HOST-1's Shape rule (HOST-1 §3.3) applied to the session object instead of its stored text (non-empty `access_token` and `refresh_token` strings, finite `expires_at > 0`, `user` an object with a non-empty string `id` and no own `__isUserNotAvailableProxy`); `views.ts` exports it alongside `isValidSession`. It covers a session the SDK returns straight from an on-demand refresh, which never passed the view's read check (S2-7). `getSession` reads the owner's storage through its live view and may refresh inside the 90 s margin; a refresh whose save fails sets `persistFailed` and increments `failureRev` (S1), so the recheck refuses even if a recovery cleared the flag meanwhile (S2-6). An entry is **never overwritten** (S2-6): the same record may re-issue a string only at the `failureRev` it was first issued at; across a persist failure the old string is refused at issue and at dispatch, even if the same record recovers (the recovery's refresh yields a new token in practice; if it did not, the request fails closed).

**Deadline (S2-15).** The read has no host deadline, as today's per-request `auth.getSession()`. A native read that never settles stalls that request **and**, because the adapter has one FIFO (HOST-1 A3), every later storage operation, including cleanups and a leaving record's `drain`; those stay bounded only in what they **publish** (HOST-1 `D_clean`, `D_start`), not in physical completion (HOST-1 R9). This card adds no new unbounded publication.

**Anonymous requests (S2-8).** With no token owner (`starting`, `cleaning`, `startFailed`, `signedOut`, `signingOut`; in HOST-3 also `attempt` before its client owns tokens) `accessToken()` returns `null`, so supabase-js sends the publishable key as bearer (T1a): the request carries **no** user's token, which is what H2-AC2 requires.

**What this card guarantees, and what it does not (S2-8).** The guarantee is at **dispatch**: no request leaves through the data client with a bearer whose issuer is not the current, non-failed token owner at that moment. It does **not** fence responses: a request dispatched while A owned the token can return A's data after A's ownership ended. A builder from `dataClient(hA)` first executed under B is refused before lookup (S2-8); only a builder from `host.dataFetch`'s unbound path would carry B's token, and no call site uses that path (§3.8 item 4) (S4-38). Applying a result to the screen of the identity that issued it is the caller's job; HOST-3 owns that handoff for every call site (owner handle captured at request start and checked with `isOwner` before applying), recorded in §3.8.

**Bearer uniqueness (G10(b)).** supabase-js passes only the bearer to `fetch` (T1a), so the bearer must identify its issuer. `issued: Map<string, { id, failureRev }>` maps each access-token string to the **id** of the first record that issued it (ids are never reused; storing the id keeps no reference to a retired client) and the `failureRev` at its latest issue. Entries are never remapped to another id: a retired record's tokens stay as tombstones, and another record presenting the same string is refused at issue. Different records cannot legitimately hold the same access token (HOST-3's new records write only sessions they obtained by their own exchange after a verified-clean pre-clear; only the start-up client adopts a stored session, once per runtime, HOST-1 §3.6); if that ever failed, the refusal fails closed. Size: one entry per distinct bearer issued until disposal (a refresh adds one only if a data request then issues the new token; repeated issue of the same string adds none) (S2-34). On disposal the map is cleared (S2-22).

**`dataFetchFor(binding, input, init)`** (each raw client's `global.fetch`; called synchronously by `fetchWithAuth` in the continuation that received the token, T1a); `host.dataFetch(input, init)` is the same procedure with no binding (owner-checked bearer, key or none). Preparation may run caller code (a getter on `init`, a `Headers` iterator), which could change ownership; so the check is made **after** preparation, on plain values, immediately before transport (S2-24):
```
guard()                                                                 // entry guard (busy / disposed / mode)
if typeof input !== 'string' and !(input instanceof URL) → reject TypeError('unsupported request')   // S2-1
try:                                                                    // preparation: may run caller code
  url = String(input)
  method = init?.method ?? 'GET'; if typeof method !== 'string' or method.toUpperCase() ∉ {GET, HEAD, POST, PATCH, PUT, DELETE} → throw     // S4 correction (S4-19)
  body = init?.body; if body is not undefined, null or a string → throw    // PostgREST sends JSON text; no FormData/Blob/stream, whose methods React Native would call after the check
  h = new Headers(init?.headers)
  cred = init?.credentials; if cred !== undefined and cred is not 'omit' | 'same-origin' | 'include' → throw   // S2-36
  ctl = new AbortController()                                         // S2-24: host-owned signal
  sig = init?.signal
  if sig: if sig.aborted → return Promise.reject(new DOMException('Aborted', 'AbortError'))   // S2-38: keep the cancellation class
          onAbort = () => ctl.abort(); sig.addEventListener('abort', onAbort, { once: true })
  plain = { method, body, credentials: cred, signal: ctl.signal, headers: h }   // host-built; no other init field is forwarded
catch → reject TypeError('bad request')
guard()                                                                 // re-run after preparation
if h.has('X-Retry-Count') → reject TypeError('retry refused')
if binding is a handle h and !isOwner(h) → reject TypeError('session ended')      // S2-8
a = h.get('Authorization')
if binding is null and a !== null and a !== 'Bearer ' + publishableKey → reject TypeError('session ended')
if a !== null:
  m = /^Bearer (.+)$/.exec(a); if !m → reject TypeError('bad authorization')
  b = m[1]
  if b !== publishableKey:
    e = issued.get(b); r = owner()
    if e === undefined or r === null or r.id !== e.id or r.persistFailed or r.failureRev !== e.failureRev → reject TypeError('session ended')
try return deps.fetch(url, plain).finally(detach) catch (x) → detach(); reject x   // S2-21
// detach() = sig?.removeEventListener('abort', onAbort), caught; also called on every refusal after registration (S2-37)
```
No caller code runs between the last check and the transport call: `plain`, `h` and `ctl.signal` are host-built, and every read of caller objects (including the caller's signal: its `aborted` read and listener registration) happens during preparation, before the second guard (S2-24). The transport reads only host-owned objects (React Native's fetch reads `signal.aborted` and registers on the signal before `xhr.send`, `whatwg-fetch` 532–537, 626–637: that is now `ctl.signal`). The exact checked `Headers` object is forwarded (S2-1). Only `method`, `body`, `credentials` (validated, S2-36), `signal` (host-owned) and `headers` are forwarded — PostgREST sets `method`, `headers`, `body`, `signal` (postgrest-js 206). A request without `Authorization` carries no token and is dispatched. Every refusal is a rejected promise; a synchronous transport throw becomes a rejection. With the builder's default error handling a refusal is a `status: 0` result (P-1); a builder using `.throwOnError()` rejects instead (S2-28). The app's wrappers map status 0 to `uncertain` or their loading errors (D-A1); HOST-3 records that mapping (§3.8).

**No re-send under a later owner (B1, S2-2).** `db.retry: false` makes every builder execution one attempt with one token read (P-1). `.retry(true)` is **outside the supported builder contract**: it would make supabase-js read a token again before each re-send — possibly a later owner's, possibly refreshing that owner's session — before `dataFetch` could refuse the re-send by its `X-Retry-Count` header. The refusal at dispatch stays as a backstop (no re-send ever leaves), and the exclusion is verified by a source check: no module outside tests calls `.retry(` on a data-client builder (D13; HOST-3 keeps it when it moves the call sites).

**Coverage (H2-AC2, S2-14).** The reachable ownership-ending transitions are: sign-out acceptance (HOST-1 §3.8; `owner()` becomes `null` in that transition), `endSession` (S3), and runtime disposal (`dispose()`; every entry point refuses). `finishSignOut` retires a record whose ownership already ended at acceptance, and start-up retirement happens before the record ever owned tokens (HOST-1 §3.2), so neither ends ownership. A persist failure keeps the owner but refuses its tokens by `persistFailed`/`failureRev` until recovery (S3). S3 adds an installed-SDK test for a token issued before `endSession` and dispatched after it. Seat requests use TAW-9's own client and are outside H2-AC2 (O-10).

### 3.6 Session reads, session end and persist failure (S3; A3, G18, G19(a), G69, G73 host side, B5, O-11)

The provider that calls these primitives is HOST-3's; this section defines the host side. All S3 entry points work only in HOST-2 mode.

**Refusal channels (S3-9).**

| Method | HOST-1 mode | in a transition, or `inClock > 0` | in a delivery round | disposed | not owner / not applicable |
|---|---|---|---|---|---|
| `readSession`, `sessionOf`, `endSession`, `recoverPersist` (async) | reject `TypeError('HOST-2 mode required')` | reject `TypeError('host busy')` | act normally | resolve `stale` (`sessionOf`: `null`) | resolve `stale` (`sessionOf`: `null`) |
| `retryCleanup` (sync) | throws `TypeError('HOST-2 mode required')` | returns `null` | acts: binds a live claim and attaches a new request (live cleanup state changes; subscribers keep reading the round's frozen snapshot; no `state` or ownership change) | returns `null` | returns `null` |
| `epochCurrent`, `sessionStatus` (sync queries) | throw `TypeError('HOST-2 mode required')` | answer | answer | `false` / `'none'` | `false` / `'none'` |

**Timed operations (S3-7, S3-8).** `readSession`, `endSession` and `recoverPersist` are timed with `D_read` = 15 s (today's `timeoutMs`, A2). In order: (1) register the operation in the host's pending set; (2) `now = core.callClock(() => clock.now())`, `deadline = now + 15 000`; (3) `handle = core.callClock(() => clock.setTimeout(expire, 15 000))`; (4) if the operation was settled meanwhile (a `dispose()` made inside a clock call settles every pending operation `stale`), clear `handle` at once through `callClock` and stop; (5) recheck owner and deadline, then submit I/O. A throw in (2) or (3) settles the operation at once with `transient`, with no I/O. Every continuation checks `core.callClock(() => clock.now()) < deadline` before classifying or changing anything; at or after it, the operation settles as on expiry (`timeout`) even if the timer has not run. Every settlement clears the handle and leaves the pending set. A settled operation's late continuation returns at its first check.

**Read classification.** Shared by `readSession` and `endSession`. Before the read: `r = owner()`; `fr = r.failureRev`; `snap = failuresOf(r)`. After `res = await r.client.getSession()` (a throw → *threw*), first match:
```
!isOwner(h)                                        → 'stale'
r.persistFailed or r.failureRev !== fr             → 'unpersisted'
threw                                              → 'transient'
res.data.session and validSessionShape(session)    → session              // a valid session wins over any concurrent counter change (S3-34)
changed(r, snap, 'read')                           → 'transient'          // a failed read never ends a session (HOST-1 G74)
res.error and isAuthRefreshDiscardedError          → 'ignored'            // before 'ended': a discard rollback may count a removal (S3-34)
res.error and isAuthRetryableFetchError            → 'transient'
otherwise                                          → 'ended'              // no valid session: permanent refresh failure (S15), genuine absence,
                                                                          // malformed stored or returned session, or a removal the storage refused (G18)
```
`ended` therefore always means the SDK holds **no usable session** for the owner: nothing it could present would be accepted (an access token the SDK still considered valid would have been returned as a session, S15 proactive-preserve). It uses only the SDK's classifiers, never the app's `temporary` (G18).

**`host.readSession(h, purpose): Promise<ReadResult>`**, `purpose ∈ 'derive' | 'termination' | 'session'`. Non-destructive (O-11). If `r.persistFailed` at start → `unpersisted` with no read. `ReadResult = { kind: 'session'; userId: string; email: string | null; accessToken: string; rev: number; epoch: number } | { kind: 'ended' | 'transient' | 'unpersisted' | 'ignored' | 'stale' | 'timeout' }`; `rev` is `sessionEventRev` and `epoch` is `fr` captured at start; `email` is `session.user.email` if it is a string, else `null`.

**`sessionConfirmed` (G69).** When a `termination` read returns `session` and `sessionEventRev` is unchanged, the host enqueues `{ kind: 'sessionConfirmed', handle: h, rev, epoch }` (public payload) on S1's queue, delivered at each listener invocation only while `isOwner(h)`, `sessionEventRev === rev`, `!persistFailed` and `failureRev === epoch`. After a successful recovery the host enqueues one with the current revision and the new epoch. A confirmation enqueued before a failure is dropped; one enqueued after recovery is delivered (S3-39).

**Termination deadline, host side (G73).** A `termination` read settles by `D_read`; after `timeout` its late result cannot reach the caller. The SDK's work is not cancelled: a later read may join the same pending SDK refresh or wait behind the same held native read, and a released refresh can still emit an ordinary SDK event (delivered by S1 under its own checks). Recovery triggers — the next owner SDK event (§3.4), `appActive` (§3.2), a screen's `refresh()` — and releasing the termination lock are HOST-3's (§3.8).

**`host.sessionOf(h): Promise<{ userId, email, accessToken, epoch } | null>` (A3).** `readSession(h, 'session')`; returns the fields only if the result is `session` and, in the continuation, `epochCurrent(h, epoch)`; otherwise `null`. It is A3's only lookup (it never calls S2's `accessToken()` and never adds to `issued`). `h` may be `null` (→ `null`, no read).

**`host.epochCurrent(h, epoch): boolean`** — `isOwner(h)`, `!persistFailed` and `failureRev === epoch`. Every consumer that applies or dispatches with a `sessionOf` result checks it at that moment (TAW-9's seat client at dispatch; the email hook when applying, S3-36; §3.8).

**`host.sessionStatus(h): 'ok' | 'unpersisted' | 'none'`** — synchronous: `'none'` unless `isOwner(h)`; `'unpersisted'` while `persistFailed`; else `'ok'`.

**`host.endSession(h): Promise<'ended' | 'live' | 'transient' | 'unpersisted' | 'ignored' | 'stale' | 'timeout'>` (G18, B5; replaces round 2's `sessionEnded(h, proof)`, S3-14, S3-29).** The provider calls it when a read it made classified `ended`. The host makes its **own** timed check read with the classification above and, only if that read classifies `ended`, performs the end transition **synchronously in the same continuation** (a promise continuation never runs inside a HOST-1 round or transition, so nothing can interleave between check and transition). `session` → `'live'` (nothing changes); any other class is returned with nothing changed. No external proof exists, so none can be forged, go stale or be revived. The end transition, through `core.endOwner` (HOST-1 §3.2 order):
1. `mustClean ??= { since: core.nextSeq }` **first** (admission closed in the transition's own snapshot until a cleanup created after this point verifies clean);
2. `marker.queueWrite('signed-out-v1')` (durable intent for a cold start);
3. `retire(r)` (S1 detaches the bridge and disposes the client; S2 refuses `r`'s tokens); `state = signedOut`;
4. post `{ id: 'ended:' + seq, kind: 'ended', seq, notice: null, canRetry: false }`;
5. `queue.enqueue({ kind: 'ended' }, id)`; on a refusal, `core.commitFallback({ seq, tag: { kind: 'ended' }, outcomeId: id })` instead (HOST-1, infallible): the outcome is dominated by an `incomplete` obligation (`failed` + Retry overlay), with no physical run until Retry.
Then ownership-loss listeners (old handle), one notification; returns `'ended'`. No SDK `signOut` is called (O-2).
*Cold start (S3-3, S4-20).* If the process dies after the marker write lands, the next start reads `signed-out-v1` and cleans (never adopts). If it dies before (or the write is rejected, which `queueWrite` only observes) and cleanup has not verified, the next start may re-adopt the stored bytes under `verified-v1`. Usually `ended` means the server will not accept them (its first read classifies `ended` again and the host ends it again). But when `ended` came from a response the server did not mean as final, the same user can be signed back in. That case is the owner-accepted residual **R14** (§7, O-20).
*Display (B5):* pending cleanup → `checking`; clean → `signed_out`; dominating `incomplete` → `signed_out` + `failed` + Retry.

**`host.retryCleanup(outcomeId, requestSeq): CleanupRequest | null` (S3-10, S3-11).** `requestSeq` is the `request.seq` on the outcome the caller renders. One new internal HOST-1 core operation, `core.claimRetry(outcomeId, requestSeq): boolean`, compares against **live** state (not a round snapshot): the live selected outcome is `head(outcomeId)`, its kind is `ended` (HOST-3 adds `abandon`), it is dominated by an `incomplete` obligation, its live latest request has `seq === requestSeq` with published result `incomplete` (a deadline publication re-enables Retry behind a still-running physical request, which keeps its FIFO place), and no claim is held; if all hold it sets the claim and returns `true`. Then `queue.enqueue({ kind: 'retry' }, head(outcomeId))`; a refusal releases the claim and returns `null`; otherwise the claim is released when that request publishes. Two calls in one round → one request. *Older clean completion (S3-33):* if the earlier request completes `clean` while the Retry is still pending, HOST-1 clears the obligation and `mustClean` — correct, because that request physically verified all four keys absent; the pending Retry then verifies again. While the latest request's `result` is `'pending'` the provider shows `checking` (no Retry), whatever the overlay (§3.8).

**Persist failure (G19(a), O-11).** When a token owner's main-key save fails: HOST-1's view sets `persistFailed`; S1 bumps `failureRev`, stops the ticker and drops events; S2 refuses tokens; `readSession` answers `unpersisted` without reading; nothing is published (O-11).

**Refresh-token chain fence (S3-15; *S4 correction*, S4-7, S4-8, S4-28–S4-30).** In HOST-2 mode each auth client is built with `fetch: authFetch(r)`, which forwards to `deps.authFetch ?? globalThis.fetch`. It observes the record's own auth traffic and keeps, in `h2(r)`:
- `P`, the refresh token presented in the latest **answered** `POST …/token?grant_type=refresh_token` (S15);
- `I`, the refresh token in the latest successful auth response that carried one (a refresh, or HOST-3's sign-in exchange). `authFetch` reads a clone of that response body **before** handing the response to the SDK, so the chain is updated before the SDK can send another grant.

Both start unknown. A grant is rejected before transport, as a network failure, if:
1. **(Rule 1, always)** the chain is known and the grant's `refresh_token` is neither `I` nor `P`. The server accepts only the active token and its parent (S16), so an older token could only be refused as reuse.
2. **(Rule 2, while `persistFailed`)** it is not admitted for the record's current, unsettled recovery operation (below). A grant is admitted for the operation only if its token equals `op.allowed`, and only while `failureRev === op.fr` (S3-43).

Grants rejected before transport change neither `P` nor `I`. Consequence: the record never rotates from a token whose save failed (Rule 2), so storage always holds either `P` or — after a rejected write that had already committed (`secureStorage.ts` 85–107) — `I`. Both are accepted by the server (S16). No pre-failure read or tick can present a token two generations old (Rule 1). A grant the host rejects is cached by the SDK per refresh token for `REFRESH_FAILURE_COOLDOWN_MS` = 60 s (SDK 4209–4214, 4322–4328): a Retry presenting the same token within that window returns `transient` without a request.

**`host.recoverPersist(h): Promise<'recovered' | 'unpersisted' | 'transient' | 'ended' | 'timeout' | 'stale'>`** (the provider's Retry while it shows `unpersisted`). **Single flight until physical settlement (S3-45):** the record holds at most one recovery operation `op = { fr, allowed, physical }`. A call while one exists — including after an earlier call's `timeout` — waits on it under its own `D_read` and returns its result; only the starting call performs the transition, once.
```
guard(); if !isOwner(h) → 'stale'
r = owner(); if !r.persistFailed → 'recovered'
if r.recovery → await it (own deadline)
op = r.recovery = { fr: r.failureRev }
timed:
  raw = await rawStorage.getItem(storageKey)          // through the adapter FIFO, after every earlier write: the committed main key (*S4 correction*, S4-8, S4-28)
  S = refresh_token of raw if raw passes Shape, else none
  if none → classify by the check read below
  op.allowed = S
  res = await r.client.refreshSession()                // the SDK reads S itself and presents it; it may make a second grant from the returned token (S3-43), admitted only while failureRev === op.fr (authFetch sets op.allowed = I after each answered grant)
finally r.recovery = null (only if still op)
continuation (deadline checked):
  !isOwner(h)                                          → 'stale'
  r.failureRev !== op.fr                               → 'unpersisted'   // normally already settled by the persistFailed hook (§3.3, S4-41), before the SDK's ~25 s in-call retries of the refused grant end
  res has a valid session (validSessionShape), saved   → r.persistFailed = false; reconcile (§3.3); enqueue sessionConfirmed → 'recovered'   // S4-30: success needs no storage predicate
  threw, retryable, or discard                         → 'transient'
  otherwise (non-retryable error, or no/invalid session) → CHECK READ: one timed getSession under §3.6's classification,
                                                           with the `persistFailed` row skipped because failureRev === op.fr:
                                                           'ended' → END TRANSITION (endSession steps 1–5) → 'ended';
                                                           'session' (SDK kept a still-valid session, S15) → 'transient';
                                                           any other class → that class          // S4-7: read failure precedence comes from the classifier
```
`persistFailed` is cleared **only** here, after the refreshed session — new tokens never issued before — was saved (no `failureRev` bump) and passes Shape (S3-30). A persist failure always has a reachable end: a conclusive check read ends it inside `recoverPersist` (S3-44). `failureRev` is never decremented, so tokens (S2) and events (S1) from before the failure stay refused, and the new token is issued fresh (S3-31). **Two grants (S3-43):** if the first rotation's save succeeds, the second grant (from the new `I`) is admitted. If it fails, the second grant is refused, the call returns `unpersisted` at once, and storage holds the token just presented (`P`), which the server still accepts. A restart before any Retry (S3-35) is today's behaviour: the new runtime presents the stored token, which is `P` or `I`. A non-ASCII session (A10) fails every save, so each Retry makes at most one accepted grant and returns `unpersisted`; the user can still sign out (TAW-9).

### 3.7 Public API of this card (S4-1)

`createAuthHost(deps)` keeps every HOST-1 member and signature unchanged (HOST-1 §3.12). Exports added by this card (internal changes are in §3.8's table):
```ts
// AuthHostDeps additions (all optional)
appState?: AppStateSource;                // HOST-2 mode when given (§3.1)
dataUrl?: string; publishableKey?: string; fetch?: typeof fetch;   // S2
authFetch?: typeof fetch;                 // S3, auth clients' downstream transport

// AuthHost additions (present in both modes; S2/S3 members work only in HOST-2 mode, §§3.5–3.6 refusal channels)
onEvent(fn: (e: HostEvent) => void): () => void;
sessionEventRev(): number;
dataClient(h: Handle | null): DataClient;
accessToken(): Promise<string | null>;
dataFetch(input: string | URL, init?: RequestInit): Promise<Response>;
readSession(h: Handle, purpose: 'derive' | 'termination' | 'session'): Promise<ReadResult>;
sessionOf(h: Handle | null): Promise<{ userId: string; email: string | null; accessToken: string; epoch: number } | null>;
epochCurrent(h: Handle | null, epoch: number): boolean;
sessionStatus(h: Handle | null): 'ok' | 'unpersisted' | 'none';
endSession(h: Handle): Promise<'ended' | 'live' | 'transient' | 'unpersisted' | 'ignored' | 'stale' | 'timeout'>;
retryCleanup(outcomeId: string, requestSeq: number): CleanupRequest | null;
recoverPersist(h: Handle): Promise<'recovered' | 'unpersisted' | 'transient' | 'ended' | 'timeout' | 'stale'>;

// Types
type AppStateSource = { currentState: string | null | undefined; addEventListener(type: 'change', fn: (s: string) => void): { remove(): void } };
type HostEvent =
  | { kind: 'auth'; handle: Handle; event: AuthChangeEvent; session: DeepReadonly<Session> | null; rev: number }
  | { kind: 'appActive'; activation: number }
  | { kind: 'sessionConfirmed'; handle: Handle; rev: number; epoch: number };
type DataClient = Readonly<{ from: SupabaseClient['from']; rpc: SupabaseClient['rpc'] }>;
type ReadResult = { kind: 'session'; userId: string; email: string | null; accessToken: string; rev: number; epoch: number }
  | { kind: 'ended' | 'transient' | 'unpersisted' | 'ignored' | 'stale' | 'timeout' };
type DeepReadonly<T> = …;                // recursive readonly
```

### 3.8 Interfaces with HOST-1, the TAW-57 P3 notes, and the HOST-3 handoff (S4)

**HOST-2 state lives beside the record, not on it (S4-5, S4-34).** All **new** per-record HOST-2 state is held in one side table `h2(r)`, a `WeakMap<ClientRecord, …>` owned by `clients.ts`. That covers S1's `ticker`, `disposeQueued`, `bridge`, `failureRev`, and S3's `recovery`, `P`, `I`. In §§3.3–3.6, `r.<one of those names>` means `h2(r).<name>`. Every existing `ClientRecord` field (`id`, `client`, `view`, `persistFailed`, `retired`, `failures`, `chain`, `drain`, …) is read where it is. `ClientRecord`'s type is unchanged, so HOST-1's typed test fixtures still compile.

**Seam-by-seam check against merged HOST-1 code (main d39a325).** Changed elements:

| HOST-1 element (code) | HOST-2 use | Change to HOST-1 code |
|---|---|---|
| `createAuthHost` (`index.ts` 9–64): deps type, construction, frozen return | composition (§3.1), S2/S3 members | **authorized (S4-3):** the deps type gains §3.7's fields. In HOST-2 mode the order is: (1) create the four delegating lifecycle functions; (2) `createHostCore` with them (it copies them at construction, `state.ts` 183–191); (3) HOST-1's dispose registrations and modules as today; (4) `clients`, `data` and `session`, then set the delegates' target. The `newRecord` factory gains the `fetch: authFetch(r)` option. The frozen return gains §3.7's members. The start-up revocation keeps its **separate** path (`newDeadClient`, no `fetch` option). HOST-1 mode is unchanged. |
| `HostClientOptions` (`state.ts` 7), `newRecord` (`views.ts` 32–) | auth-transport chain fence (§3.6) | **authorized:** `HostClientOptions` gains optional `fetch?: typeof fetch`; `newRecord` passes it to the factory when HOST-2 mode supplies `authFetch(r)` bound to the new record. HOST-1-mode options stay byte-identical. |
| `core.isTokenOwner` (`state.ts` 276–278) | every owner check | redefined over a new `core.tokenOwner()`; same results (§3.5) |
| attachment and publication (`state.ts` 494–531, 534–540) | `retryCleanup` claim (S4-6) | new `core.claimRetry(outcomeId, requestSeq)` sets a **pending claim** for the outcome; the request's attachment (`stageAttach`/`commitAttach`), which runs before the attachment round is delivered, binds the claim to the new request's `seq`; a publication of **that** `seq` (deadline or completion) or an enqueue refusal releases it; any other publication leaves it held |
| `deps.rawStorage` (HOST-1 §3.1) | recovery's committed-main-key read (§3.6) | none: one raw `getItem(storageKey)` through the adapter FIFO, as HOST-1's start-up pre-read does. **No view change** (round 2's view observer is withdrawn). |
| outcome-input validation (`state.ts` 448–470), `beginSignOut` (`signOut.ts` 21–45) | reserved outcome IDs | P3 notes 2–3 |
| `startup.ts` 223–241 (recordings), 354–361 (`revoke`) | — | P3 notes 4 and 6 |

**Used unchanged (S4-4):** the `Lifecycle` hook copy and `callHook` error accounting (`state.ts` 183–191, 307–313), `onDispose` registration and execution (253, 562–578), `inRound` (227), the `state` and `mustClean` fields, the private `selectOutcome()` and obligation overlay (417–431; `claimRetry` reads this **live** selection, while `snapshot()` returns the round's frozen one), `ownerHandle()`/`isOwner()` and handle minting (`state.ts` 276–295; `ownerHandle` reads `core.current` directly, which is why HOST-3's attempt owner needs the four changes below), `subscribe`/`onOwnershipLost` registration guards (255–274), `core.defer`/`deliver` (242, 324–345), `canAdmit` (297–305), `nextSeq`, `core.post`/`commitFallback` (433–445, 541–), `core.endOwner` (382–405), `head`/`hasObligation`, `core.callClock`/`inClock`/`inTransition`/`disposed`, `queue.enqueue` (`cleanup.ts` 161–175), `marker.queueWrite` (`installGuard.ts` 79), Shape (`views.ts` 15–29), `failuresOf`/`changed`, `retire()` and `drain` (`views.ts` 141–151), and `newDeadClient` (`views.ts` 126–).

**HOST-1-mode differences (S4-2).** No existing test **assertion** changes; existing tests still reach these differences. HOST-1-mode library behaviour differs only in: the two outcome-ID refusals (P3 notes 2–3; no current caller reaches them); the revocation client's `dispose()` (note 6; `T7_revocation` reaches it and its assertions are unaffected); a rejected start-up classification promise being counted (note 4; unreachable, HOST-1 G96); and the redefined `isTokenOwner` (identical results).

**TAW-57 final-review P3 notes** (`.clh/evidence/TAW-57/final-review-1-result.md`):

| # | Note | Disposition |
|---|---|---|
| 1 | `cleanup.ts` 69–72: request-deadline timer publishes without `inRound()` deferral | **No change.** A platform timer cannot fire inside a synchronous delivery round; with the injected test clock, the publication is a commit whose delivery `deliver()` queues behind the current round (`state.ts` 324–345). HOST-2's timers never publish from a round. |
| 2 | `signOut.ts` 44: `beginSignOut` does not refuse an ID colliding with a host outcome | **Fixed.** The collision was already reachable with a caller-supplied `startup:` ID; HOST-2's `ended:` IDs widen it. Outcome-input validation (shared by `postOutcome` and `beginSignOut`, under the guard, before any state change) refuses an `id` with a reserved prefix (`startup:`, `ended:`, `abandon:`): `postOutcome` throws `TypeError`, `beginSignOut` returns `null`. |
| 3 | `state.ts` 465: re-posting a non-signout ID returns silently | **Fixed.** The same validation refuses, at call time and before any deferral, an `id` whose existing outcome is not `signout` (also for IDs without a reserved prefix). `commitPost`'s silent return stays as a backstop. |
| 4 | `startup.ts` 238–241: recordings clean-up lacks a rejection handler | **Fixed (defensive, S4-9).** `recorded.then(remove, e => { count(e); remove() })`: the entry is deleted from `recordings` on **both** settlement paths, so a rejected classification never blocks a later `restart()`. |
| 5 | `startup.ts` 102–103: `finish()` prefers the same-ID visible outcome, else `g.outcome` | **No change.** HOST-2's publication paths (`ended`, `retry`) occur only after hand-off, when no start-up generation is live. Recorded for HOST-3. |
| 6 | `startup.ts` 354–361: revocation client not disposed | **Fixed (S4-10).** `revoke` disposes the dead client on **every** path after it is created: when `check(g)` is false or throws, and after `admin.signOut` settles (`try/finally`, caught). |

**HOST-3 handoff** — required obligations; HOST-3's spec must implement each (S4-13–S4-18):
1. **Production wiring.** Pass React Native `AppState` as `appState`, `dataUrl`, `publishableKey`, and import `react-native-url-polyfill/auto` before the first `dataClient()` call. The production `newAuthClient` factory must pass the supplied `option.fetch` (the host's `authFetch(r)`) to `AuthClient` unchanged; any custom downstream transport goes in `deps.authFetch` (S4-32). Supabase-js assigns `realtimeUrl.protocol`, which React Native's built-in `URL` does not allow; Node-based Jest cannot catch its omission.
2. **Attempt owner.** Making the attempt client a token owner requires, together:
   - `core.tokenOwner()`;
   - `ownerHandle()`, with handle minting and invalidation for the attempt record;
   - `core.endOwner()`, with loss notification for an attempt owner;
   - `retire()`, clearing the attempt slot;
   - the S1 hooks: attach the bridge and reconcile the ticker when it becomes owner, detach on loss, and include the attempt owner in **every** AppState-change reconcile (S4-13);
   - retirement of the attempt record on `dispose()`;
   - invalidation of a `preparing` attempt's continuations on `dispose()` even before a record exists (G64).
   §3.5's rule means only that no S1/S2/S3 module keeps its own owner selection.
3. **New attempt sessions.** An attempt writes only a session it obtained by its own exchange, after a pre-clear request that queues behind any pending cleanup and verifies clean.
4. **Data calls.**
   - Every screen or action captures its owner handle at start and issues all requests, initial and follow-up, through `dataClient(handle)`; signed-out flows use `dataClient(null)`.
   - Handle-bound work checks `isOwner(handle)` before applying any result. Signed-out work (`dataClient(null)`) checks that its signed-out screen or action is still current — mounted, and `ownerHandle()` still `null` — before applying; `isOwner(null)` is always false and is not used for it (S4-31).
   - No `.retry(` on a data builder; the source check moves with the call sites.
   - The provider's `accounts` query (`lib/supabase.ts` 17–26, `AuthProvider.tsx` 126–146) moves to the façade with its derive and error classification unchanged.
   - A live owner whose session read yields no valid session now fails the request; today's SDK falls back to the key (`supabase-js` 825–830).
5. **Refused protected action (one rule).**
   - A protected action captures `epoch` when it starts (from its handle's last `session` read, or `sessionOf`).
   - When a request is refused, it **must** call `epochCurrent(handle, epoch)`. If that is `false` and the handle is still owner, the action routes to the provider's `readSession` check, which shows `account_provision_error` + `offline` + Retry (Retry → `recoverPersist`), or re-derives if recovered.
   - Any other refusal keeps today's mapping (status 0 → `uncertain` or a loading error).
   - A derive in flight publishes only if `epochCurrent(handle, result.epoch)`. A remounted provider reads `sessionStatus(handle)` and, for `'unpersisted'`, shows `account_provision_error` + `offline` + Retry at once, Retry calling `recoverPersist` (S4-33).
   - Idle screens never change (O-11).
6. **Termination.**
   - Triggers are the next owner `auth` event, `appActive`, and a screen's `refresh()`. After a timed-out termination check, each trigger **restarts** it with a fresh `readSession(h, 'termination')`; today's `refresh()` only queues a derive, so HOST-3 adds the termination start.
   - On `timeout`: keep state, show the `offline` notice, release the termination lock, flush a deferred derive.
   - Check `isOwner(h)` and mounted **before** calling `endSession(h)`, and before applying any result that keeps the owner (`'live'`, `transient`, `timeout`).
   - On `'ended'` (`h` is no longer owner by design), drive the mounted provider from the committed snapshot: the `ended` outcome and its cleanup (item 8) (S4-16).
7. **Email hook.**
   - Each read captures `readRev`, the handle, `sessionEventRev()` and `epoch`. A result is applied only if all are unchanged (`epochCurrent` included) and the hook is mounted.
   - An `auth` event's session is applied directly, replacing any read in flight. `SIGNED_OUT` and ownership loss clear the email at once.
   - The hook re-reads on `sessionConfirmed`, which is also sent after a successful recovery.
8. **Cleanup display and Retry.**
   - While an `ended` (or `abandon`) outcome's latest request is `pending`: `checking`.
   - When dominated with a published `incomplete`: `signed_out` + `failed` + Retry, which calls `retryCleanup(renderedOutcomeId, renderedRequestSeq)` from the rendered snapshot.
   - On `clean`: `signed_out`.
   - HOST-3 adds `abandon` to `claimRetry`'s kinds. Admission follows `canAdmit()` only.
9. **Seat client (TAW-9).** Fixed-header seat dispatch checks `epochCurrent(handle, epoch)` from `sessionOf` as well as `isOwner`.
10. **P3 note 5.** Re-check `finish()` if HOST-3 adds a publication path that can run during start-up.
11. **Non-ASCII sessions (A10).** Outside this card; covered by the owner's warning note on TAW-15.

## 4. Why a retired or replaced client cannot act for the owner (H2-AC1, H2-AC2)

- **Q1 Events.** A record's SDK events reach a host listener only through its bridge. Delivery happens only while, at each listener invocation, the record is attached, not retired, token owner, not persist-failed and at the same `failureRev` (§3.4). Every ownership loss detaches it or changes ownership synchronously. A retired or leaving client delivers no event (H2-AC1).
- **Q2 Ticker.** The ticker starts only by a reconcile that finds the record the active, non-failed token owner. All starts and stops are steps of one chain, and retirement appends a stopping reconcile and `dispose()`. After the retired record's chain settles, it has no installed ticker timer (H2-AC1; §3.3). Retirement clears the ticker's handles. A refresh already in SDK work can still reach auth transport (Rule 1 of §3.6's chain fence still applies), but its storage effects reach only the dead view (HOST-1 §4 P1) and its events only a detached bridge (S4-37).
- **Q3 Tokens at dispatch.** Every data-client request leaves through `dataFetch`, which:
  - accepts only a URL, a validated method and a string or empty body, all host-held values (S4-19);
  - re-checks, in one synchronous call with no caller code after the last check, the bearer against the current token owner, its id and `failureRev` (and `isOwner(h)` for a handle-bound client);
  - refuses retries.
  So no request through the stable data client carries a token from a client that lost ownership or whose session failed to persist (H2-AC2). Responses are not fenced; that is HOST-3's (§3.8 item 4).
- **Q4 Session end.** `endSession` and recovery end ownership only on the host's own conclusive read. In order, they close admission (`mustClean`), **queue** the neutral marker write, retire, and clean with HOST-1's verified cleanup. A failed cleanup keeps admission closed in this runtime until a verified clean. Across a restart, see R14 (§7, accepted by the owner, O-20).
- **Q5 Bounded results (S4-21).** Every **caller-visible host result** that §§3.4–3.6 time is bounded by an absolute deadline on the injected clock, checked before acting: timed reads, end checks, recoveries and cleanup publication. Physical work is not bounded: S2's per-request session read is intentionally untimed, and R9 applies.

## 5. Scope

- **Allowed paths (for TAW-59, to be fixed at its approval):**
  - New `apps/mobile/src/features/auth/host/{clients,data,session}.ts`.
  - Changes in `apps/mobile/src/features/auth/host/{index,state,views,startup,signOut}.ts`, limited to §3.8's table.
  - New `apps/mobile/src/__tests__/auth/host/**` test files.
  - Additive options in the test helpers `apps/mobile/src/__tests__/auth/host/{testHost,harness}.ts`: `appState`, a `newAuthClient` wrapper, `dataUrl`, `publishableKey`, `fetch`, `authFetch`. The factory **prefers an `option.fetch` passed by the host** and uses its recorder as the downstream `authFetch`, so the HOST-2 fence stays in the path (S4-12). Every existing test case stays byte-identical.
- **No other file changes:** no app module, `lib/supabase.ts`, `secureStorage.ts`, `installGuard.ts`, `package.json`, or existing test case.
- **R-4 allowlist check (S4-22).**
  - HOST-1's `noAppChange.test.ts` resolves literal imports in `.ts`/`.tsx` files under `src` outside `__tests__` and the host folder, forbids any that reach the host, and constrains the `installGuard.ts` suffix (two named private helpers). It does not compare whole files.
  - HOST-2 adds no app import of the host and does not touch `installGuard.ts`.
  - The candidate's diff against main must touch only the allowed paths above and leave `installGuard.ts` byte-identical (F2).
  - The plan re-checks every "only these" rule against main at planning time.
- No network effect in the running app. No database, schema or privileged function; a least-privilege check does not apply.
- **Not in scope:** attempt clients, provider, call sites and switch-over (HOST-3); sign-out UI and run, seat-request protection (TAW-9).

## 6. Observable behaviour changes

None in the running app (H2-AC4): nothing in the app imports the host (F1). HOST-1-mode library differences are listed in §3.8; some are reached by existing tests (e.g. `T7_revocation` reaches the revocation `dispose()`), none changes an existing assertion, and no app code reaches any of them. All HOST-2 behaviour becomes visible only through HOST-3, which carries A-AC6.

## 7. Residuals

| Id | Trigger | Effect | Preventable here? |
|---|---|---|---|
| R13 | (Accepted by the owner, O-19) During the SDK's initial-session read (S2), `__loadSession` throws a non-`AuthError` — e.g. the refresh it makes is answered 200 with JSON `null` (`hasSession(null)` → `TypeError`). (A 200 `{}` instead takes the SDK's handled missing-session path.) | One unhandled promise rejection from the SDK's own task, reported only by the runtime's unhandled-rejection handler (no SDK log); no host state change. Same exposure as today, where `AuthProvider` and `useSessionEmail` register the same way | Not through the SDK's public API |
| R6, R9, R12 | Carried from HOST-1 §7 (accepted there): power loss undoing a reported write **or delete**; a native operation that never settles; a marker misreported as missing (O-12) | As HOST-1 §7; a stalled read also stalls that data request and later storage operations (§3.5) | No |
| R14 | (Accepted by the owner, O-20, S4-20) `endSession` concludes `ended` from a response the server did not mean as final (e.g. a gateway's non-JSON 401, which the SDK treats as permanent, S15), **and** the SDK's and the cleanup's deletes fail, **and** the neutral marker write fails (`queueWrite` only observes it), **and** the app restarts before a later cleanup verifies | The next start may adopt the surviving bytes under `verified-v1` and, once the gateway recovers, refresh them: the **same user** is signed back in. No other identity is involved, and this runtime showed `signed_out` + `failed` + Retry | Only with a durable fence beyond the marker (e.g. a second storage record), itself subject to the same storage failure |

HOST-2 adds no other residual. The restart before any persist-recovery Retry (§3.6) is today's behaviour, not a residual.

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

S2 tests (D = data), in HOST-2 mode, using `host.dataClient()` over the installed supabase-js with `deps.fetch` a recording mock (no network), the S1 harness, and a Jest environment that provides a `WebSocket` constructor (or a test-only stub assigned to `global.WebSocket` before construction; S2-20). Each case starts counting only after construction and start-up have settled (S2-9, S2-17). **S2 harness (S2-27):** `createTestHost` passes `dataUrl`, `publishableKey` and a recording `fetch`, and a module-level test interceptor around `createClient` (jest module mock of `@supabase/supabase-js` that calls the real one) wraps the `accessToken` option and the realtime callback **before** the real SDK captures them; the `data.ts` unit seam (`createData({ core, fetch, publishableKey })` with a stub core) gives direct access to `issued` and an explicit owner switch. *Margin fixtures (S2-26):* adopt with AppState inactive and the session outside the 90 s margin, await the wrapped `INITIAL_SESSION`, then move Jest's clock inside the margin before the step under test.
- **D1 Construction (S2-3, S2-9, S2-25, S2-26).** `dataClient(null)` twice → same façade; `dataClient(h)` twice → same façade, different from the `null` one; each frozen, with exactly `from` and `rpc`; missing `dataUrl`/`publishableKey` → `TypeError`; HOST-1 mode → `TypeError`. `dataClient().auth.getSession` read throws (T1). With the margin fixture (clock already inside the margin): construction makes **zero** `getSession` calls, zero auth refresh requests, zero storage calls and delivers no S1 event; the bootstrap `setAuth(null)` completes and realtime's callback returned `null`.
- **D2 Anonymous.** No owner (`signedOut`) → `from('t').select()` dispatches once with `apikey: <key>` and `Authorization: Bearer <key>`; same in `startFailed` and `signingOut`; same for `rpc('f')` (POST).
- **D3 Owner.** Adopted owner → `from().select()` and `rpc()` each carry the owner's access token; one `getSession` per execution; `issued` holds `{ id: owner.id, failureRev }`.
- **D4 No retry (B1, S2-2, S2-17, S2-19).** A GET answered 503 → one token read, one REST transport call, status 503; a GET whose transport rejects → one token read, one transport call, status 0. Backstop: a request carrying `X-Retry-Count` presented to `dataFetch` → refused, zero transport.
- **D5 Loss before issue (S2-17).** AppState inactive; await the wrapped `INITIAL_SESSION`; then arm a hold on the owner's next main-key read and wait until the query's read reaches it; execute a select; `beginSignOut` accepted; release → builder resolves status 0 with `session ended`, zero transport calls.
- **D6 Loss between issue and dispatch (S2-10).** Build the client through a test factory that wraps the `accessToken` option before passing it to the real SDK: the wrapper awaits the real `host.accessToken()`, then awaits a test gate; while gated, accept sign-out (variant: `host.dispose()`); release → `dataFetch` refused (spy on the guard path), zero transport calls; an `rpc()` variant likewise.
- **D7 Persist failure (S2-6, S2-11, S2-28).** (a) Owner's main-key save rejected → a builder resolves status 0 with `session not persisted`, zero transport. (b) A token issued before the failure, presented through `host.dataFetch` directly → the promise rejects `session ended`. (c) **(unit, `data.ts` seam)** token `t` issued at `failureRev` 0 and its request paused before dispatch; the save fails (`failureRev` 1) and the flag is cleared (recovery stand-in); a fresh issue of the same `t` by the same record → rejects `bearer reused`; **then** the paused request dispatches → refused. A `getSession` held across the same failure/clear → `session ended`.
- **D8 Bearer reuse (G10(b), S2-12).** **(unit, `data.ts` seam)** one stub core and one `issued` map, two real SDK records whose stored bytes carry the same access token, an explicit owner switch from the first to the second: the first issues the token; after the switch the second's issue → `bearer reused`; the first's token at dispatch → refused. Map values carry numeric ids.
- **D9 Transport input (S2-1, S2-18, S2-21).** Direct `host.dataFetch` calls: a `Request` object carrying a retired owner's bearer and no `init.headers` → rejected, zero transport; caller-set `Authorization: Bearer <unknown>` → rejected; `Authorization: Basic x` → rejected; no `Authorization` → dispatched, and transport receives the same `Headers` object that was checked; transport throwing synchronously → returned promise rejects with that error. A separate fixture with a custom `accessToken` callback returning `''` through the real SDK → the request has no `Authorization` and is dispatched.
- **D10 Guard and disposal (S2-4, S2-5, S2-22, S2-33).** Inside an `onOwnershipLost` listener, inside a Proxy trap during `beginSignOut` outcome validation, and inside an injected-clock callback (`inClock > 0`, `inTransition` clear): `dataClient()` throws `host busy` with zero construction; `dataFetch` with the key → rejected `host busy`, zero transport; `accessToken` → `host busy`, no `getSession`. After `host.dispose()`: `accessToken` throws, `dataFetch` rejects for every bearer including the key, the first `dataClient()` call after disposal → `TypeError` and no client constructed; with a façade obtained before disposal: a **new** `dataClient()` call after disposal throws (no cached fast path), and the old façade's requests are refused; `issued` is empty (unit seam).
- **D11 Shape (S2-7, S2-26).** Margin fixture; the refresh answers 200 with token fields and `expires_in` but no `user.id` → exactly one auth refresh request, `host.accessToken()` rejects `no session`, zero REST transport calls, nothing added to `issued`.
- **D14 Handle binding (S2-8).** A façade from `dataClient(hA)`; `beginSignOut` accepted (A's ownership ends) before a builder from it is awaited → its token lookup refuses before any `getSession` (zero storage reads), zero transport, no anonymous dispatch; variant with the builder's lookup already past (gated as D6) → refused at dispatch. `dataClient(null)` with an owner present → requests carry the key, zero `getSession`; a caller-set user bearer on it → refused.
- **D15 Shared selector (S2-29).** **(unit)** a stub core whose `tokenOwner()` returns a non-`current` record → S2 issues to that record and `isTokenOwner` agrees; HOST-1's suite unchanged with the redefined `isTokenOwner`.
- **D13 Arguments and supported surface (S2-24, S2-2, S2-36, S4-19, S4-40).** Method and body: a caller-defined method object and a FormData-like body with observable conversion hooks → refused, zero transport calls, zero hook invocations; a JSON-string body → dispatched (positive control). Others: Direct `host.dataFetch` with an `init` whose `method` getter accepts sign-out (variant: disposes) → rejected, zero transport; same with a `headers` iterable whose iterator does so, and with a caller `signal` whose `aborted` getter or `addEventListener` does so; transport always receives a host-owned signal, and aborting the caller's signal aborts it; `credentials: 'omit'` is forwarded, an invalid value is rejected. Source check: no non-test module calls `.retry(` on a PostgREST builder (expressions chained from `from(…)` or `rpc(…)`; `AuthProvider`'s own `retry()` is not a builder).
- **D12 No unhandled rejections** across D1–D11 and D13–D15

S3 tests (E = session), HOST-2 mode, installed SDK with intercepted auth fetch passed as `deps.authFetch` (the HOST-2 wrapper is preserved in the SDK constructor; S3-38), S1/S2 harness. **Fixtures:** *expired* = stored `expires_at` in the past; *valid* = outside the 90 s margin. Two clocks: SDK (Jest) and host (harness, which drives HOST-1 deadlines **and** S3 timed operations, S3-42). Unit cases marked **(unit)** drive `session.ts` with a stub core.
- **E1 Classification (S3-22, S3-24, S3-34).** Installed SDK, one case per row with a control: `persistFailed` at start → `unpersisted`, zero reads; flag set and cleared during a held read → `unpersisted`; directly awaited refresh answered 200 JSON `null` → `transient` (threw); valid → `session`, email normalized (`7` → `null`); a valid session while a concurrent removal on the same record is refused → `session`; the main-key **re-read inside the permanent-error catch** failing (expired, 400) → `transient` and the SDK's removal suppressed (HOST-1 G74); a real discard (storage cleared between the SDK's pre- and post-fetch snapshots) → `ignored`; expired + 503 with SDK backoff run on Jest under 15 s host time → `transient`; expired + 400 → `ended`; expired + non-JSON 401 → `ended`, and with the main-key delete rejected → `ended` (G18); refresh 200 without `user.id` → `ended`; genuine absence → `ended`.
- **E2 Deadline (G73, S3-8, S3-18).** A held refresh response → `timeout` at `D_read`; release it: the caller's promise is unchanged, the SDK's own `TOKEN_REFRESHED` is delivered by S1 separately, and a fresh `termination` read then returns `session`. Harness timer delayed past the deadline, read resolves `session` → `timeout`. `clock.now` or `setTimeout` throwing → `transient`, zero reads. `dispose()` inside `clock.now` and inside `setTimeout` (for `readSession`, `endSession`, `recoverPersist`) → `stale`, zero I/O, zero pending timers. Ordinary completion → zero pending timers.
- **E3 Stale.** Sign-out accepted during a read → `stale`.
- **E4 sessionConfirmed (G69, S3-39).** Unchanged revision → delivered once with `epoch`; SDK event during the read → none; a failure after enqueue → the original dropped; failure then recovery → the original dropped and the recovery's one delivered; two listeners where the first accepts sign-out → the second gets nothing.
- **E5 sessionOf (A3, S3-41).** Owner → fields; the returned token presented to `dataFetch` before any S2 issue → refused (not in `issued`), then after S2 issues it → dispatched; a failure between `readSession` and the continuation (**unit**, scheduled seam) → `null`; ownership lost → `null`; `null` handle → `null`, zero reads. `epochCurrent` true, false after a failure, false after recovery (new epoch).
- **E6 endSession (G18, B5, S3-2, S3-14).** Expired + 400 → the host's own read → `'ended'`; in the transition's own snapshot `canAdmit()` false, `ownerHandle()` null, `state = signedOut`, outcome `ended` with a pending request, loss listener once, marker write queued; admission stays closed while the cleanup is held and after it fails; opens only after a clean. A valid session at the host's read → `'live'`, nothing changed (a stale `ended` from an earlier provider read cannot end it). `transient`/`unpersisted`/`stale`/`timeout` → returned, nothing changed.
- **E7 Token across endSession.** A data request issued before `endSession` and dispatched after it (gated as D6) → refused.
- **E8 Failing cleanup and refused enqueue (B5).** A main-key delete rejecting → dominated `incomplete`, `canAdmit()` false; `retryCleanup(id, request.seq)` → clean → obligation and `mustClean` cleared, `notice: null`, `canRetry: false`, `canAdmit()` true. Deadline-timer arming throwing inside the end transition → `commitFallback` obligation, `mustClean` set; a later public `postOutcome` does not reopen admission; Retry → clean → cleared.
- **E9 retryCleanup claims (S3-10, S3-11, S3-33).** Not dominating, non-`ended`, non-head ID, stale `requestSeq`, latest request still `pending` → `null`, zero adapter calls. Two calls in one subscriber and from two subscribers in one round, with a cleanup deadline published during the round → one request (live claim). Deadline-published `incomplete` with the physical run held → Retry accepted behind it; the old request then completes clean before the Retry → obligation and `mustClean` cleared, the Retry still verifies.
- **E10 Persist failure stays silent (O-11).** Issue a bearer and queue a deliverable event (drain held), then fault the ticker save → no snapshot change, no host event, `readSession` → `unpersisted` with zero reads, `sessionStatus` → `'unpersisted'`, the old bearer refused at dispatch.
- **E11 Recovery.** From E10, storage healthy. Valid fixture: `recoverPersist(h)` → one raw main-key read, one refresh presenting the stored token, the new session saved → `recovered`, flag cleared, `P`/`I` updated. *Expired* fixture → two grants (R0 → R1, R1 → R2), both saved, `recovered` (S3-43). The old bearer is still refused; the pre-failure event is dropped; one `sessionConfirmed`; a fresh `accessToken` issues the new token. Concurrent calls → same promise, one refresh, one confirmation (S3-32).
- **E12 Recovery failure paths.** Expired fixture with the first save rejected → the second grant rejected before transport (Rule 2), `unpersisted` at once, storage holds R0 (= `P`); the next Retry (after the 60 s SDK cooldown for R1) presents R0 and is accepted. The first save's rejection after commit (storage holds R1 = `I`) → the next Retry's raw read sees R1 and it is admitted (S4-8). Refresh 503 → `transient`. Expired + 400 → check read `ended` → end transition → `ended`, `canAdmit()` false. A permanent refresh error while the stored access token is still valid → check read `session` → `transient` (no end; S3-47). The SDK's post-error reread failing, then its removal suppressed → check read `transient` (S4-7). A success whose old bytes expired during the held grant → `recovered`, nothing deleted (S4-30). Held past `D_read` → `timeout`, and a second call waits on the same operation. Ownership lost → `stale`. Non-ASCII user name (A10) → `unpersisted` every time.
- **E13 Chain fence (S3-15, S3-38, S4-28, S4-29).** A pre-failure read holding R0 (held after its adapter read settled), released (a) during the failure → rejected by Rule 2; (b) after a recovery rotated R1 → R2 → rejected by Rule 1 (R0 ∉ {R2, R1}); (c) when the failed save had committed R1 and recovery rotated from R1 → rejected by Rule 1. A held read arriving **before** the recovery's own grant → rejected (Rule 2: its token ≠ `op.allowed` when the raw read saw R1). A tick past its `refreshingDeferred` early exit → same variants. Rejected grants change neither `P` nor `I`. HOST-1 mode → auth clients built without the `fetch` option.
- **E15 Cold start after endSession (S3-3, S4-20).** Fresh adapter and marker queues over the surviving store. After the marker write landed and cleanup failed → `signed-out-v1`, cleaning path, no adoption. The marker write never landed and the server still refuses → re-adopted; first read `ended`; ended again; zero data requests. **R14 case:** the marker never landed, and the server now **accepts** the stored refresh token (the earlier `ended` came from a gateway non-JSON 401) → the same user is re-adopted and refreshed (accepted residual).
- **E16 Mode and channels (S3-9).** Every S3 method in HOST-1 mode, in a transition, with `inClock > 0`, in a round and after disposal behaves exactly per the refusal table; HOST-1's suite passes unchanged.
- **F1 No app wiring (H2-AC4, S4-22, S4-39).** HOST-1's `noAppChange.test.ts` passes unchanged. In addition, a scan of every `.ts`, `.tsx`, `.js` and `.jsx` file under `apps/mobile/src` (routes are in `src/app`), excluding `__tests__` and `features/auth/host`, finds no import (static, dynamic or `require`) that resolves into `features/auth/host/`.
- **F2 Existing suites unchanged (H2-AC4, S4-5, S4-22, S4-23).** In `apps/mobile`:
  - `npx tsc --noEmit` passes.
  - `npm test -- --waitForUnhandledRejections` passes.
  - `npm run test:integration` passes, recorded against the required local Supabase stack (`src/__integration__/environment.ts`).
  - A diff against main touches only §5's allowed paths, leaves `installGuard.ts` byte-identical and changes no existing test case; only the additive helper options differ in `testHost.ts` and `harness.ts`.
- **F3 HOST-1-mode compatibility (S4-2).** The HOST-1 host suite runs as-is (no `appState`) with every assertion unchanged, plus one case asserting that the auth-client options passed to `newAuthClient` equal HOST-1's exactly (no `fetch`). The differences listed in §3.8 are covered by F4.
- **F4 P3 fixes (S4-9, S4-10, S4-11).**
  - Reserved prefixes: `beginSignOut` and `postOutcome` with `ended:3`, `startup:1`, `abandon:x` → `null` / `TypeError`, nothing changed.
  - Existing-kind check, isolated from the prefix check: a host with a **live signed-in owner**, and a host outcome seeded under a non-reserved ID (`'x'`). `postOutcome({ id: 'x', … })` throws on the caller's own stack, also when called from a subscriber during a round (before any deferral). `beginSignOut({ id: 'x', … })` returns `null` with the owner unchanged. In the same setup, `beginSignOut({ id: 'run-1', … })` succeeds (S4-11).
  - A start-up classification promise rejecting once (stubbed) → counted, removed from `recordings`, and a following `restart()` classifies normally.
  - Revocation client: `dispose()` called exactly once when the generation expires before `admin.signOut` (no SDK call), when `check(g)` throws, after `admin.signOut` resolves, and after it rejects.
- **F5 claimRetry binding (S4-6).** **(unit, core)**
  - The claim is checked against live state (not the round's) when a deadline publishes during a round.
  - A second claim while one is held → `false`.
  - The claim binds to the new request's `seq` at attachment, before the attachment round is delivered; a subscriber advancing the injected clock during that round publishes that request's deadline → the claim is released, and the next Retry is accepted.
  - An unrelated publication leaves the claim held; an enqueue refusal releases it.
- **F6 Chain bookkeeping (S4-8).** **(unit, `authFetch`)** `P` and `I` are updated only by answered grants or successful auth responses carrying a refresh token, and the response clone is read before the response is returned. A rejected-before-transport grant changes neither. Rule 1 and Rule 2 are applied independently. The recovery's raw main-key read goes through the adapter FIFO after a pending write.
- **E14 No unhandled rejections** across E1–E16, after draining SDK retries/backoff (Jest), held refreshes (released), and the delivery queue.

## 9. Findings and contract notes

| Item | Status here | Where |
|---|---|---|
| G21 | Reconcile on a per-record chain; tri-state ticker normalized by the next reconcile | §3.3, C3 |
| G26 | SDK callback synchronous, returns `undefined`; delivery on the platform macrotask, one drain at a time, rechecked per listener | §3.4, C6, C7, C12 |
| G64 | AppState installed with replay precedence and guarded sampling; disposal removes it, empties the queue, cancels the armed drain (attempt part: HOST-3) | §3.2, §3.4, C2, C8 |
| G69 | `sessionEventRev` incremented synchronously on the SDK's stack; `sessionConfirmed` in S3 | §3.4, C7 |
| G19(a) (events) | Events received during a persist failure dropped; queued ones fenced by `failureRev` per listener | §3.4, C9 |
| G18 | SDK classifiers only; `ended` = no valid session (incl. a refused removal); `endSession` re-checks itself, closes admission first, cleans with verified cleanup | §3.6, E1, E6, E8 |
| G19(a) (recovery) — **current rules** | `unpersisted` without reading. Recovery = one raw read of the committed main key, then `refreshSession()` (one or two grants). Grants are fenced by the token chain (Rule 1) and, during the failure, by the operation's allowed token while its saves succeed (Rule 2). The flag clears only after the new session is saved and passes Shape. A non-retryable failure ends the session only if the check read classifies `ended`; retryable and discard results are `transient`. `failureRev` is never decremented. | §3.6, E10–E13, F6 |
| Earlier recovery descriptions (rows below) | **Historical** — superseded by the current-rules row above | — |
| S3-46–S3-49 | Round 5 (second Fable check; re-check deferred to the full gate by the owner): `superseded` excludes the stored token; conclusive end only when the SDK removed the session; grants bound to the operation's own token chain; waiting calls settle `unpersisted` on a save failure | §3.6, E12 |
| S3-43–S3-45 | Round 4 (Fable check): recovery grants admitted only while its saves succeed, every presented token superseded; conclusive recovery failure runs the end transition; operation-token single flight until physical settlement | §3.6, E11, E12 |
| S3-1–S3-42 | Round 2 repaired S3-1–S3-28; round 3 (owner-approved simplification) withdrew the byte rewrite, `unwritable` and end proofs (S3-1, S3-4, S3-5, S3-14, S3-29–S3-31, S3-37 no longer apply) and repaired the rest | as cited per item |
| G73 (host side) | Absolute `D_read` on termination reads; late results cannot reach the caller; triggers and lock release handed to HOST-3 (§3.8) | §3.6, E2 (triggers: S1 C6, C11; HOST-3) |
| G69 (`sessionConfirmed`) | Revision-checked confirmation after a stale `SIGNED_OUT` | §3.6, E4 |
| G10(b) | First issuer wins; ids (with `failureRev`) as tombstones; refusal at issue and at dispatch | §3.5, D8 |
| B1 / G17 | `db.retry: false` default plus `X-Retry-Count` refused at dispatch: no re-send leaves | §3.5, D4 |
| S2-1–S2-23 | Round 2; S2-2, S2-5, S2-6, S2-8, S2-16, S2-17 reopened by review 2 and repaired in round 3 | as cited per item |
| S2-37, S2-38 | Applied after the S2 closing check: abort listener detached on every exit; pre-aborted signal keeps `AbortError` | §3.5 |
| S2-36, and S2-8, S2-24, S2-29 reopened by the closing check | Round 4: handle-bound clients checked at lookup and dispatch (S2-8), host-owned abort signal (S2-24), shared `core.tokenOwner()` (S2-29), validated `credentials` (S2-36) | §3.5, §3.8, D13–D15 |
| S2-24–S2-35 | Round 3: post-preparation recheck on plain values (S2-24), REST-only façade (S2-25), `.retry(true)` excluded and source-checked (S2-2), immutable issue binding (S2-6), HOST-3 handoff (S2-8, S2-16, S2-29–S2-31), test recipes (S2-26–S2-28, S2-32–S2-34) | as cited per item |
| O-11 | No persist-failure event; flag, ticker stop and event drop only | §1, §3.3, §3.4, C4(d) |
| S1-1–S1-30 | Repaired in round 2 (S1-2 by owner decision O-19, R13) | as cited per item |
| S1-48 | Repaired after the S1 closing check: installation-failure latch | §3.2 |
| S1-31–S1-47 | Repaired in round 3: delivery on the platform timer with arm IDs and a single active drain (S1-5, S1-25, S1-31, S1-32, S1-47); listener snapshot (S1-33); guarded sampling (S1-34); R13 narrowed (S1-2); test recipes (S1-13, S1-26, S1-35–S1-43); S1-44–S1-46 wording | as cited per item |
| TAW-57 P3 ×6 | Dispositioned: 2, 3, 4, 6 fixed; 1, 5 no change, with reasons | §3.8, F4 |
| S4-1–S4-27 | Repaired in S4 round 2; R14 accepted by the owner (O-20) | §§3.5–3.8, 4–7, F1–F6 |
| S4-41 | Applied after the S4 closing check: the `persistFailed` hook settles waiting recovery callers `unpersisted` at once | §3.3, §3.6, E12 |
| S4-28–S4-40 and reopened S4-2–S4-25 | Round 3: chain fence from auth traffic + raw committed-key read (S4-7, S4-8, S4-28–S4-30); composition order and `HostClientOptions.fetch` (S4-3); handoff items (S4-13, S4-16, S4-31–S4-33); wording and tests (rest) | §§3.6, 3.8, 4, 7, E11–E15, F1–F6, D13 |

## 10. Contract conformance and criteria mapping

| Criterion / item | Section | Tests |
|---|---|---|
| **H2-AC1** Isolation (events and clients) | §§3.3, 3.4, 4 Q1–Q2 | C3(c), C4, C5, C8 |
| **H2-AC2** Token ownership at dispatch (responses: HOST-3, §3.8 item 4) | §§3.5, 3.6, 4 Q3 | D2–D11, D13–D15, E7 |
| **H2-AC3** Contract implemented and unit-tested against the installed SDK (H2, H8, A3, G10(b), session classification/recovery — itemized below) | §§3.4–3.6, 3.8 | C6–C13, D1–D15, E1–E16, F5, F6; HOST-1 T7, T10, T12 |
| — H2 ownership: `ownerHandle`/`isOwner` (HOST-1, unchanged), `accessToken` revalidation, `dataFetch` dispatch refusal, `db.retry: false` | §§3.5, 3.8 | HOST-1 T7, T10, T12; D1–D15 |
| — H8 event bridge | §3.4 | C6–C13 |
| — A3 `sessionOf` | §3.6 | E5 |
| — G10(b) bearer uniqueness | §3.5 | D8 |
| — session classification, end, cleanup Retry, persist failure and recovery | §3.6 | E1–E16, F5, F6 |
| **H2-AC4** No app behaviour change; existing tests unchanged | §§3.1, 3.8, 5, 6 | C1, E13, E16, F1–F4 |
| TAW-57 P3 ×6 | §3.8 | F4 (2, 3, 4, 6); 1, 5 no change |
| R-4 allowlist check | §5 | F1, F2 |
