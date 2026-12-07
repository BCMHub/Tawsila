# TAW-59 (HOST-2) design: auth clients, session reads and the data connection

- Implementation card: **TAW-59 = HOST-2**, scope revision 1 (proposed 2026-12-06, TAW-57 split), `LANE: Critical — auth/session`. Acceptance criteria H2-AC1–H2-AC4 (Notion, read 2026-12-07).
- Authoring card: **TAW-62** (docs only, branch `spec/TAW-62`, local), scope revision 2 approved by the owner 2026-12-07T05:41Z. Claude authors, Codex gates. Rev 2 is a **trial of sprint authoring**: this document was written one area at a time (S1–S4), each area reviewed on its own, then one full gate.
- **Status of this revision: spec gate PASSED** (final O-29 narrow check, attempt 10, on 53e39c0, `.clh/evidence/TAW-62/spec-gate-10-last.md`; its one P3 wording note HG110 applied after). Awaiting owner approval. Repair 8 followed the second narrow check (attempt 9, HG108); repair 7 followed the first narrow check (attempt 8, HG103–HG104); repair 6 followed full gate attempt 7 (blocking HG92–HG94). Repair 5 (after attempt 6) applied O-27 and O-28. Repair 4 (after attempt 5) fixed HG71–HG81. Repair 3 (after attempt 4) applied O-26; repair 2 applied O-23–O-25. Repair 1 (after attempt 2) applied O-21 and O-22: the recovery operation, the refresh-token chain fence, `recoverPersist`, `failureRev` and epochs of the sprint revision (afff94a) are **withdrawn**. §9 lists where each HG finding went.
- Base: `main` d39a325 (HOST-1 merged, PR #23). Packages (`apps/mobile/package-lock.json`): `@supabase/supabase-js` 2.118.0, `@supabase/auth-js` 2.118.0, `react-native` 0.88.0, `expo` (its `src/winter/fetch`). "SDK n" = line n of `@supabase/auth-js/dist/main/GoTrueClient.js`.
- **Builds on HOST-1.** HOST-1's approved spec `docs/superpowers/specs/2026-12-06-TAW-57-host-core-design.md` (blob 2e58db45, "HOST-1 §n") and its code under `apps/mobile/src/features/auth/host/` on main. This card changes no HOST-1 behaviour that an existing test observes (H2-AC4) and uses only the seams HOST-1 defined for it (HOST-1 §3.1), plus the additive core changes listed in §3.8.
- **Provenance.** Derived from TAW-57 spec round 4 (`docs/superpowers/specs/2026-12-05-TAW-57-design.md` @ 9f192c0, local branch `spec/TAW-58`), §§2, 3.7, 3.8, 3.9 (host side) and the host parts of §§3.11–3.12. Findings owned (split record `.clh/evidence/TAW-58/split-drafts-TAW-57.md` §4 and HOST-1 §9): G18, G19(a), G21, G26, G64, G69, G73 (host side), G10(b). Also carried: the six P3 notes of the TAW-57 final review (`.clh/evidence/TAW-57/final-review-1-result.md`), dispositioned in §3.8. Sprint review records: `.clh/evidence/TAW-62/s{1..4}-*-last.md`.

## 1. Owner decisions in force

| Id | Decision |
|---|---|
| O-1 | Architecture **Option 1**: one standalone auth client per sign-in attempt or session; one stable data client using the supabase-js `accessToken` option. |
| O-3 | B1 (= O5) accepted: data reads use `db.retry: false` (§3.5). |
| O-4 | No residual accepted; no reduced guarantee adopted — except where the owner records an exception: O-19 (R13), O-20, O-25, O-26 and O-27 (R14), O-21 (persist failure ends the session) and O-23 (R15). |
| O-1 note | (gate 3 HG51, wording) "One stable data client" is read as one logical data connection: callers get stable frozen façades from `dataClient(binding)`, and the host keeps one raw supabase-js client per binding behind them (§3.5, S2-8). The owner is asked to confirm this reading at the spec's approval. |
| O-5 | G10(b) assigned to this card (bearer uniqueness, §3.5). |
| O-10 | Seat requests (pending attempts and their fixed-header attempt client) stay with TAW-9; H2-AC2 covers requests through the stable data client only. |
| O-11 | (Owner, 2026-12-06, G86: "Nothing until next action") A background refresh whose save fails while the user is idle changes nothing on screen until the next action that needs the account. **Host consequence:** on a persist failure the host only records it, stops the ticker (§3.3), aborts the owner's in-flight data dispatches (§3.5) and drops that owner's SDK events (§3.4); it publishes no snapshot change and **emits no host event**. |
| O-19 | (Owner, 2026-12-07, S1-2: "Accept as residual") The SDK's initial-session task (S2) can reject unobserved when the auth server answers a refresh with a malformed 2xx body; today's app has the same exposure. Residual **R13** (§7). |
| O-20 | (Owner, 2026-12-07, S4-20: "Accept R14") A stored login may return for the **same user** after a misleading final server error, failed deletes, a failed marker write and a restart, all together. Residual **R14** (§7). |
| O-21 | (Owner, 2026-12-07 ~11:10Z, after gate attempt 2: "Yes" to "simplify the recovery rule") **A failed save ends the session at the next action.** When a token owner's session save fails, the host keeps the screen unchanged (O-11) and refuses the owner's tokens; the next action that needs the account ends the session (`endSession`, §3.6) and the user signs in again. There is no background recovery, no Retry of the save, and no refresh-token chain fence. The record's `persistFailed` flag never clears (HOST-1 sets it and never resets it). |
| O-22 | (Owner, same answer, step 3) From the gate attempt after this repair, only **behaviour/safety** findings block; test-setup and wording findings are recorded and settled during implementation (as O-18 on TAW-61). Zero behaviour/safety P0/P1 is still required. |
| O-23 | (Owner, 2026-12-07 ~11:28Z, gate 3 HG25–HG27: "JS handoff + residual") **Dispatch** in H2-AC2 is the moment the host hands a checked request to the data transport (Expo's fetch), whose JavaScript checks the host signal after its own asynchronous preparation. The window between Expo's JavaScript `request.start` call and the native task starting is residual **R15**; cancelling a response body still downloading is best-effort. React Native's built-in fetch is **not** a supported data transport (it ignores `redirect: 'error'`, HG26). |
| O-24 | (Owner, same time, HG33–HG37: "Gate in TAW-63 / TAW-9") Obligations on the HOST-3 provider and on TAW-9's seat client are recorded here as **required inputs** (§3.8) but are gated by TAW-63 (HOST-3 spec) and the TAW-9 update, not by this card. |
| O-25 | (Owner, same time, HG38: "Accept, widen R14") A restart after an O-21 end, before the marker write and the deletes have landed, may sign the **same user** back in. R14 is widened to cover it (§7). |
| O-26 | (Owner, 2026-12-07 ~11:45Z, gate 4 HG57: "Accept, widen R14 again") After an ordinary end, a restart before the queued marker write and deletes have run may sign the **same user** back in. R14 widened (case c, §7). |
| O-27 | (Owner, 2026-12-07 ~12:55Z, gate 6 HG82: "Accept, widen R14") R14 becomes one general rule: a restart before **all** of an end's marker write and deletes have landed — whatever mix of pending, failed or interrupted — may sign the **same user** back in (§7). |
| O-28 | (Owner, same time, HG71/HG83: "State the clock rule") The injected clock must not re-enter the host: during `now()`, `setTimeout()` and `clearTimeout()` it makes no host call, fires no host timer and does not dispose the host. Production timers satisfy this. It also returns a **finite** number from `now()` and is given only finite delays (gate HG94: HOST-1's cleanup registration reads it without validation, also on O-21's no-read end). Schedules that break it (HOST-1 cleanup included) are outside the supported contract; HOST-1's `cleanup.ts` is not changed (§3.8). |
| O-29 | (Owner, 2026-12-07 ~13:08Z, after gate attempt 7: "Fix + narrow check") HG92–HG94 are repaired and verified by a Codex check scoped to those fixes and what they touch, instead of another full-document gate. If that check finds no blocking item in scope, the spec gate closes (owner exception to a further full gate). |
| O-2 | (Inherited from HOST-1 §1) Session end does not call the SDK's `signOut`. |
| S-1 | (2026-12-06) TAW-57 split into HOST-1/2/3; this card is library-only (H2-AC4). The production instance and every app call site are HOST-3's. |

## 2. Verified facts

HOST-1 §2 facts T3–T5, S0, S1, S4–S7, S10, S12 and N1–N3 hold and are not repeated. Added or narrowed here (installed packages):

- **S2** `onAuthStateChange(cb)` (SDK 3636–3661) stores `{ id, callback, unsubscribe }` in `stateChangeEmitters` synchronously and returns `{ data: { subscription } }`; `subscription.unsubscribe()` deletes the entry synchronously. It then starts, **without a rejection handler**, an async task that awaits `initializePromise` and calls `_emitInitialSession` (3662–3700). That task loads the session through `_useSession` → `__loadSession` (a storage read; and, if the access token expires within `EXPIRY_MARGIN_MS` = 90 s, a refresh, 2536–2548), then calls `cb('INITIAL_SESSION', session | null)`. Errors thrown inside the callback path are caught there and the callback is invoked a **second** time with `('INITIAL_SESSION', null)`; a throw from that second call escapes (S1-43). HOST-2's callback never throws (§3.4). An error thrown by `__loadSession` that is not an `AuthError` (e.g. `TypeError` from `hasSession(null)`, `lib/fetch.js` 207, when a refresh answers 200 with JSON `null`) is rethrown (4048–) and rejects the unobserved task (R13). The initial read is independent of AppState: an adopted owner inside the margin can refresh and emit `TOKEN_REFRESHED` before `INITIAL_SESSION` (S1-18).
- **S8** `_startAutoRefresh` (4463–4503) begins with `await this._stopAutoRefresh()` and only then installs its timers, so a stop called while a start is awaiting is overtaken by that start.
- **S9** `_notifyAllSubscribers` (4340–) copies `stateChangeEmitters.values()` into a batch and calls each callback, awaiting all; the refresh path awaits it before resolving `refreshingDeferred` (4196–4199, 4287–4293). A callback removed by `unsubscribe` **after** the batch was copied is still called for that batch (S1-21). `_pendingInitNotifications` queues only `broadcast === true` notifications during `initialize()`; a bridge attached after `initialize` resolved never sees start-up notifications (S1-19).
- **S13** `startAutoRefresh()` (4562–4565) / `stopAutoRefresh()` (4596–4599): remove the visibility callback (synchronous), then `_startAutoRefresh` / `_stopAutoRefresh`. `_stopAutoRefresh` (4505–4517) reads each handle, sets the field to `null`, then clears it; no I/O. `_startAutoRefresh` installs **two** timers: `setInterval(tick, 30 s)` and a first-tick `setTimeout(…, 0)` that awaits `initializePromise` and runs `_autoRefreshTokenTick` (4641–; lockless path 4685–). Neither method awaits network or storage. The tick skips if `refreshingDeferred` is non-null, otherwise reads the session through `_useSession` (which refreshes inside 90 s) and calls `_callRefreshToken` when `floor((expires_at·1000 − now) / 30 s) ≤ 3`. The ticker runs regardless of `autoRefreshToken: false` (S5).
- **S14** `dispose()` (4630–4637) removes the visibility callback, awaits `_stopAutoRefresh()`, closes any broadcast channel and clears `stateChangeEmitters`. Work already running is not cancelled; its storage effects reach the client's view (dead after retirement, HOST-1 §3.3).
- **S15** Error helpers exported by `@supabase/auth-js` (`index.js` 11–14): `isAuthRetryableFetchError`, `isAuthRefreshDiscardedError`. `getSession()` resolves `{ data: { session }, error }` and can also **throw** a non-`AuthError` (`hasSession(null)`). On a refresh failure the SDK re-reads storage (4295–4333): if the re-read shows a still-valid access token it returns that session with `error: null` (proactive-preserve); otherwise a non-retryable failure removes the session through the view and resolves `{ session: null, error }`, and a retryable one keeps it. A refresh `AuthError` (retryable or not; not a commit-guard discard, which returns before the cache assignment, and not a thrown non-`AuthError`, which is rethrown) for a refresh token is cached for `REFRESH_FAILURE_COOLDOWN_MS` = 60 s (4209–4214, 4322–4328): a later call presenting the same token within that window returns the cached error **without a request**. The inner post-error re-read and removal (4295–) run only for a **non-retryable** `AuthError` on a fresh request; `getSession`'s outer path (2563–) separately re-reads storage on any error and can return a still-valid session (gate HG2 probe, HG43, HG67). Retryable failures are retried with backoff inside one call (4021–4046), so one `getSession` can span > 15 s. A 2xx body that fails JSON parsing becomes a status-0 `AuthRetryableFetchError` (`lib/fetch.js` 119–143); a non-JSON **4xx** becomes a statusless `AuthUnknownError`, treated as permanent. A refresh answered 200 with token fields but no `user` is saved and emitted as `TOKEN_REFRESHED` with that malformed session (4272–; gate HG8 probe).
- **S16** Refresh-token rotation is Supabase Auth **server** behaviour (supabase.com/docs/guides/auth/sessions): a refresh returns a new refresh token; a previous token stays accepted within a short reuse interval and while it is the parent of the active token; an older one can be treated as reuse. After O-21 the host starts no read for a failed owner and fences pending main-key reads (§3.6); SDK work that already held the bytes may complete its grant from the failed refresh's parent, with the SDK's in-call retries. The session ends at the next action either way, so HOST-2 depends on none of these rules.
- **A10** `features/auth/secureStorage.ts` 75–80: `setItem` rejects non-ASCII values and oversized ones before native I/O. A non-ASCII Google display name may make every save fail — a pre-existing limitation, recorded by the owner as a warning note on TAW-15 (2026-12-07). Here it is a persist failure like any other.
- **RN1** `react-native` 0.88.0 (`types_generated/Libraries/AppState/AppState.d.ts`): `AppStateStatus = 'inactive' | 'background' | 'active' | 'extension' | 'unknown'` (28) is the `'change'` payload (51); `currentState: null | undefined | string` (69); `addEventListener('change', handler)` returns an `EventSubscription` (77) whose `remove()` is declared in `vendor/emitter/EventEmitter.d.ts` 14. The runtime (`Libraries/AppState/AppState.js` 98–101) updates `currentState` **before** notifying listeners.
- **X1** (gate HG1) Expo installs `expo/fetch` as the global `fetch` unless `EXPO_PUBLIC_USE_RN_FETCH` is `1` or `true` (`expo/src/winter/runtime.native.ts` 35–36). Its `fetch` (`src/winter/fetch/fetch.ts` 53–; abort check 77, `request.start` 87) reads `init` fields synchronously, then **awaits** `normalizeBodyInitAsync(body)` (even for a string or no body), then checks `signal.aborted` **synchronously** and throws if set, then registers the abort listener (which cancels the native request) and calls `request.start(url, init, body)`. Redirects default to `'follow'`; `'error'` is supported natively (`ios/Expo/Fetch/NativeRequestRedirect.swift`, `FetchExceptions.swift` 17–19; Android `NativeRequestRedirect.kt`). On iOS `request.start` queues native work that later resumes the URLSession task, and `cancel` is another queued call (`ExpoFetchModule.swift` 103, `ExpoURLSessionTask.swift` 41): a loss in that window can reach native code after `resume()` (R15). Body reads (`text()`) are native; cancellation during a body read is not guaranteed to reject it (`FetchResponse.ts` 421, Android `NativeResponse.kt` 78). React Native's own fetch ignores `redirect` (`whatwg-fetch` 356; `RCTHTTPRequestHandler.mm` 147 follows redirects) and is not supported (O-23).

Data client (`@supabase/supabase-js` 2.118.0 `dist/index.cjs`, `dist/index.d.cts`; `@supabase/postgrest-js` 2.118.0 `dist/index.cjs`):
- **T1** `SupabaseClientOptions.accessToken?: () => Promise<string | null>` (index.d.cts 317). When set (index.cjs 659–667): no auth client is built and `client.auth` is a Proxy whose every member read throws; no auth-event listener is installed (685). The REST, storage and realtime clients get `fetchWithAuth(key, url, this._getSessionToken, settings.global.fetch, …)` (668); `_getSessionToken` returns `await this.accessToken()` (825–829). The constructor calls `this.accessToken()` directly and hands the result to `realtime.setAuth(token)` (675); realtime is built with `settings.realtime` spread last (670–674, 862–864), so `options.realtime.accessToken` replaces realtime's token callback. The realtime constructor needs a `WebSocket` constructor even with no channel.
- **T1a** `fetchWithAuth` (286–309): `async (input, init) => { realToken = await getAccessToken(); headers = new Headers(init?.headers); set 'apikey' if absent; if no 'Authorization': bearer = realToken ?? (allowKeyAsBearer ? key : null), set 'Authorization: Bearer <bearer>' if truthy; return fetch(input, { ...init, headers }) }`. The custom `fetch` is called **synchronously in the continuation that receives the token**; an `Authorization` already in `init.headers` is kept (the token is still read first); for the REST fetch (`allowKeyAsBearer` true, 292) a `null` token sends the key as bearer; an empty-string token sends no `Authorization`. The REST base is `new URL("rest/v1", baseUrl)` with `baseUrl` from `validateSupabaseUrl` (638, 676).
- **T2** `db.retry?: boolean` (index.d.cts 179) is passed to `PostgrestClient` (index.cjs 682).
- **P-1** postgrest-js `fetchWithRetry` (195–231) with `retryEnabled` (277, default `true`) re-sends GET, HEAD and OPTIONS requests (187) up to 3 times on a rejected non-abort fetch or a 503/520; every re-send carries `X-Retry-Count: n` (203) and calls the client fetch again, so `fetchWithAuth` awaits a fresh token. `db.retry` only sets the builder's **default**: `.retry(true)` overrides it per builder (365–416). With retry disabled a builder execution makes one attempt. A transport refusal resolves the builder with `status: 0` and the error (419–462). The builder's body is consumed with `res.text()` after the response headers (478).

App (`apps/mobile/src`, main d39a325), unchanged by HOST-1:
- **A2** `features/auth/AuthProvider.tsx` 189–199 (SDK callback) and 200–202 (AppState ticker: `startAutoRefresh()` iff `state === 'active'`, sampled with `AppState.currentState ?? 'inactive'`); `timeoutMs = 15000` at 104; derive (126–146): a session **error** → `account_provision_error` + (`temporary(error)` ? `offline` : `failed`); **no session** → `signed_out`; a thrown read → `account_provision_error` + `offline`; the 15 s timer → `account_provision_error` + `failed`.
- **D-A1** `lib/supabase.ts` 6–15: one memoized `createClient(url, key, { auth: {…} })`. Data call sites use only `from(...)`/`rpc(...)`: `features/rides/api.ts`, `rides/rideConfig.ts`, `requests/api.ts`, `onboarding/api.ts`; seat-attempt dispatch uses its own client (`requests/pendingAttempt.ts`; O-10). The wrappers map a status-0 result to `uncertain` or a named loading error; no realtime, `functions` or `storage` use in `src`. HOST-3 moves these call sites onto the host's data client.
- **A8** `onboarding/useSessionEmail.ts` 11–12: one `getSession()` read on mount (11) and `onAuthStateChange((_e, session) => setEmail(session?.user.email ?? ''))` live; a session without `user` throws there.
- **A9** HOST-1 code: `Lifecycle = { adopted, signOutAccepted, retired, persistFailed }` (`host/state.ts` 23); `createHostCore` copies the four hooks at construction (183–191); `core.callHook` (307–313) isolates them and counts `lifecycleErrors`. Default `retired` appends `client.dispose()` to `record.chain`. Call sites: `adopted` (`host/startup.ts` 121), `signOutAccepted` (`host/signOut.ts` 43), `persistFailed` from the live view's main-key `setItem` catch when the record is token owner (`host/views.ts` 79–86; the flag is set there and **never cleared** anywhere in HOST-1), `retired` from `retire()` (`views.ts` 141–151). `readSuspect` (`views.ts` 55) is set on a failed main-key read, is never cleared, and suppresses session-key removal (91). `core.defer(call)` runs `call` inside `deliver()` after the current round (`state.ts` 242, 324–345).
- **A11** (HOST-1 clock contract; gate HG10, HG83) `cleanup.ts` `finalize()` (98–) clears the request's timer, then calls `clock.now()`; a throw there leaves the `ended` request unpublished with admission closed. Arming (63) and attachment (174) assume the clock does not advance or publish while `setTimeout` is running: a re-entrant clock that fires the deadline before the handle returns marks it published while `core.publish` ignores the not-yet-attached sequence, leaving a Retry `pending` with no timer (gate HG83 probe). HOST-1 treats the injected clock as non-throwing and non-re-entrant; production passes `Date.now` and platform timers (O-28).

## 3. Design

### 3.1 Units and composition with HOST-1 (S1)

New modules in `apps/mobile/src/features/auth/host/`, each tested alone:

| Module | Job | Contract |
|---|---|---|
| `clients.ts` | The HOST-2 `Lifecycle`: per-record ticker reconcile chain, AppState, event bridge, delivery queue, `onEvent`, `sessionEventRev`, the side table `h2(r)` | H8, H2-AC1 |
| `data.ts` | `accessToken`, `dataFetch`, issued-bearer map, in-flight abort registry, data-client factory | H2 (tokens), G10(b) |
| `session.ts` | `sessionOf` (A3), `readSession` classification, `endSession`, `retryCleanup`, `sessionStatus`, `sessionConfirmed` | H2 (session), G18, G19(a), G73 host side |

**Composition (`index.ts`).** `AuthHostDeps` gains `appState?: AppStateSource`, `AppStateSource = { currentState: string | null | undefined; addEventListener(type: 'change', fn: (s: string) => void): { remove(): void } }` (RN1). **Ordering contract for a compatible source:** `currentState` already reflects any change it has notified, and its reads do not throw (a source that breaks either is handled by §3.2's guards).
- **`appState` given** → HOST-2 mode. Because `createHostCore` fixes its hooks at construction (A9), `createAuthHost` passes a **delegating lifecycle**: four functions created before the core, each forwarding to `impl[k](r)`. It then builds the core, registers HOST-1's dispose hooks exactly as today, creates an `abortIssuer` delegate (a function slot the `data` module fills before `createAuthHost` returns; `clients`' hooks call it synchronously, gate HG88), then resolves every fallible configuration first — the data transport (`deps.fetch ?? globalThis.fetch`, read once) and, if `dataUrl` is given, the REST base (`new URL`); a throw here propagates from `createAuthHost` before any subscription exists (gate HG58); a missing `dataUrl` stays a lazy refusal at `dataClient` (D1) — then `clients = createClients({ core, appState })` (registers its own dispose hook last and installs AppState), `data` and `session`, sets `impl = clients.lifecycle`, and only then returns. No hook can run before `impl` is set: hooks are reached only through host operations, start-up continuations or a client's storage view, none reachable before `createAuthHost` returns. Passing `deps.lifecycle` as well throws `TypeError('lifecycle and appState are exclusive')` before anything is created.
- **`appState` absent** → HOST-1 mode, exactly as merged: `deps.lifecycle` (or the default) is passed through; `onEvent` returns a no-op unsubscribe; `sessionEventRev()` returns 0; S2/S3 members refuse (§§3.5–3.6).

`clients.lifecycle` replaces HOST-1's default for all four hooks; its `retired` still ends with `client.dispose()` on the record's chain. Every hook body is synchronous, makes no adapter or network call and is isolated by `core.callHook`.

**HOST-2 state beside the record (S4-5).** All new per-record state lives in one side table `h2(r)`, a `WeakMap<ClientRecord, …>` owned by `clients.ts`: `ticker`, `disposeQueued`, `bridge`. In this document `r.<one of those>` means `h2(r).<name>`. `ClientRecord`'s type is unchanged.

### 3.2 AppState (S1; G64)

- **Installation** (inside `createClients`), all inside one `try`: (1) `installing = true; replay = undefined`; (2) `sub = appState.addEventListener('change', onAppState)`; (3) `installing = false`; (4) `appActive = (replay ?? appState.currentState) === 'active'`. A change delivered **during** step 2 is recorded in `replay` and wins over the sample (S1-24).
- **Installation failure (S1-7, S1-34, S1-48).** If step 2 or step 4 throws: counted in `lifecycleErrors`; `installFailed = true` latched **before** any cleanup (so a callback the source still holds after a throwing `remove()` changes nothing); `installing = false`; if `sub` was acquired, it is taken out of the stored field **first** and then `sub.remove()` is called once (caught), so disposal never removes it again (gate HG59); `appActive = false` permanently. No ticker ever starts; session reads still refresh on demand and every token is checked at dispatch. Construction still completes.
- **`onAppState(s)`**, in `try/catch` (counted): if `installFailed`, return; if `installing`, set `replay = s` and return; if disposed, return. `next = (s === 'active')`. If `next === appActive`, nothing. Otherwise `appActive = next`; append a reconcile (§3.3) to every live token-owner record; and **only on a change to active**: `activation += 1` and enqueue `{ kind: 'appActive', activation }` (§3.4). Every value other than `'active'` is inactive, as today (A2).
- **`appActive` delivery predicate (S1-8).** Delivered only if, at each listener invocation, `appActive` is still true and `activation` is still the value it carries.
- **Disposal.** `clients`' dispose hook (registered last): `sub.remove()` (caught) if held, clears every `onEvent` listener, empties the delivery queue and cancels the armed drain (§3.4).

### 3.3 Lifecycle chain and ticker (S1; H2-AC1, G21)

Each record already has `chain: Promise<void>` (A9). HOST-2 adds `ticker: 'stopped' | 'running' | 'uncertain'` (initially `'stopped'`), `disposeQueued` and `bridge: Bridge | null`.

**Steps.** Every ticker change and the final `dispose()` is a step appended as `r.chain = r.chain.then(step).catch(count)`; a rejected step never breaks the chain. After `disposeQueued` is set no step is appended.

**Reconcile step** reads at the moment it runs
`desired = !r.retired && core.isTokenOwner(r) && appActive && !r.persistFailed && !core.disposed`,
then:
1. if `r.ticker !== 'stopped'` and (`!desired` or `r.ticker === 'uncertain'`): `await r.client.stopAutoRefresh()`; fulfilled → `'stopped'`; rejected → `'uncertain'` and the step ends (counted);
2. recompute `desired` (gate HG95: step 1 may have awaited); if `desired` and `r.ticker === 'stopped'`: `await r.client.startAutoRefresh()`; fulfilled → `'running'`; rejected → `'uncertain'` (counted).

An `'uncertain'` ticker is normalized by the **next** reconcile (an AppState change or a lifecycle hook appends it). Because every start and stop of a record is a step of its one chain, a stop never runs inside a start's await gap (S8, G21).

**Final step.** `retired` appends a reconcile, then `dispose()`, then sets `disposeQueued`. `dispose()` runs `_stopAutoRefresh` again (S14), so the final chain clears both SDK timers even after an uncertain step, provided `clearInterval`/`clearTimeout` do not throw (platform timers do not; S1-22).

**What retirement guarantees (S1-22).** After the retired record's chain settles, it has no installed ticker timer, its view submits no new adapter call and it reaches no host listener. SDK work already running is not cancelled: its storage effects reach the dead view and its notifications are fenced by the bridge (§3.4). Physical settlement of work forwarded before retirement is tracked by HOST-1's `record.drain` (S1-46).

**Hooks (replacing HOST-1's defaults, A9):**

| Hook (HOST-1 call site) | HOST-2 body (synchronous) |
|---|---|
| `adopted(r)` (start-up hand-off) | attach the event bridge (§3.4); append a reconcile |
| `signOutAccepted(r)` (`beginSignOut`) | detach the bridge; abort `r`'s in-flight data dispatches (§3.5); append a reconcile (stops the ticker). The view stays live (HOST-1 §3.8) |
| `persistFailed(r)` (main-key save failed on the token owner; HOST-1 has already set `r.persistFailed`, which never clears) | abort `r`'s in-flight data dispatches (§3.5); append a reconcile (stops the ticker for good). No host event, no snapshot change (O-11) |
| `retired(r)` (`retire`) | detach the bridge; abort `r`'s in-flight data dispatches; append a reconcile; append `dispose()`; `disposeQueued = true` |

`retired` runs for every record HOST-1 retires: start-up clients before hand-off (no bridge, ticker `'stopped'`), the leaving record at `finishSignOut`, the owner at `endSession` (§3.6), and live records at `host.dispose()`.

**Bound.** Chain steps call only `startAutoRefresh`, `stopAutoRefresh` and `dispose`, which do no I/O (S13, S14); a chain never waits on storage or network.

### 3.4 Event bridge and host events (S1; H8, H2-AC1, G26, G69, G19(a) event half)

**Counter.** `sessionEventRev: number` (host-wide, starts at 0; `host.sessionEventRev()` returns it).

**Attach** (`adopted`; HOST-3 adds its attempt client): if `r.bridge` is null and `r` is not retired: `r.bridge = { attached: true, sub: null }`, then `r.bridge.sub = r.client.onAuthStateChange(callback(r)).data.subscription`. Synchronous, no I/O in the calling transition. A throw is counted and sets `attached = false`; the record then delivers no events.

**Detach** (`signOutAccepted`, `retired`): `attached = false` **first**, then `sub?.unsubscribe()` (caught). The flag is the fence for a callback already copied into an SDK batch or still stored because `unsubscribe` threw (S9, S1-21).

**SDK callback** `callback(r)(event, session)`, synchronous, returns `undefined`, body in `try/catch` (counted), never awaits (G26, S9):
1. If `event === 'INITIAL_SESSION'` → return (A2).
2. If `!r.bridge?.attached` → return.
3. `sessionEventRev += 1` — **synchronously, on the SDK's call stack, before anything is scheduled** (G69).
4. If `r.persistFailed` → return (**G19(a)**: dropped, never queued).
5. If `session !== null` and `!validSessionShape(session)` (§3.5; gate HG8, S15) → enqueue `{ kind: 'recheck', record: r, rev: sessionEventRev }` and schedule a drain; return. The malformed session never reaches a listener.
6. Enqueue `{ kind: 'auth', record: r, event, session, rev: sessionEventRev }` and schedule a drain.

**Delivery queue (S1-5, S1-25, S1-31, S1-32, S1-47).** One host FIFO of pending entries (`auth`, `recheck`, `appActive`, `sessionConfirmed`), a `draining` flag and at most one **armed** drain `{ id, handle }`.
- **Platform timer only.** A drain is armed with the platform `setTimeout(() => drain(id), 0)`, **never** the injected `clock`, so a drain never starts inside a HOST-1 round, mutation, transition guard or `callClock` call, nor ahead of `core.defer` calls queued in a round. (In tests it is Jest's fake timer, §8.)
- **Arming.** `arm()` runs when an entry is enqueued or a drain ends with entries left, and does nothing if a drain is armed, `draining` is set, or the host is disposed. Otherwise `id = ++armSeq`, `armed = { id, handle: setTimeout(() => drain(id), 0) }`.
- **Entry rule.** `drain(id)`: if `core.disposed` or `armed?.id !== id` → return; `armed = null`; `draining = true`; take the entries present now as the batch.
- **Per-entry, per-listener predicate (S1-1, S1-33).** For each entry the listener set is snapshotted once. Before **each** invocation the host rechecks `!core.disposed`; for `auth`/`recheck`: `r.bridge?.attached`, `core.isTokenOwner(r)`, `!r.persistFailed`; for `appActive` its predicate (§3.2); for `sessionConfirmed` its predicate (§3.6). A failed check drops the entry for the remaining listeners.
- **Invocation (S1-3).** Each listener is called in `try/catch` (counted); a returned thenable gets `.then(undefined, count)`.
- **End.** `draining = false` in a `finally`; if entries remain, `arm()`. One drain at a time, FIFO.
- **Disposal** (§3.2): queue emptied, `armed` cleared and its handle cancelled with the platform `clearTimeout`.
- **Ordering guarantee (S1-44).** For the refresh that produced an auth event, the SDK has resolved that refresh's deferral before any host listener runs. No guarantee that no other refresh has started by delivery time.

**Payloads** — frozen host objects:
- `{ kind: 'auth', handle, event, session: DeepReadonly<Session> | null, email: string | null, rev }` — `handle` = `core.ownerHandle()` at invocation; `session` is the SDK's object (identity kept, type forbids mutation) and, when non-null, has passed `validSessionShape` (which checks the tokens, `expires_at` and `user.id` only); `email` is `session.user.email` if it is a string, else `null` — consumers display `email`, never fields read from `session` (gate HG39);
- `{ kind: 'recheck', handle, rev }` — the SDK emitted `event` with a session that fails Shape; consumers re-read (`sessionOf`) instead of applying anything;
- `{ kind: 'appActive', activation }`;
- `{ kind: 'sessionConfirmed', handle, rev }` (§3.6). There is **no** persist-failure event (O-11).

**`host.onEvent(fn)`** → unsubscribe. As HOST-1's `subscribe`: refused (no-op unsubscribe, `fn` never called) when disposed or inside a transition; the returned unsubscribe is inert in those conditions too. Listeners never run inside a HOST-1 round.

**Isolation (H2-AC1, events half).** An entry reaches a listener only while its record is attached, not retired, token owner and not persist-failed at that invocation. Every ownership loss (sign-out acceptance; `endSession`; disposal) detaches or retires synchronously.

### 3.5 Data client and access token (S2; H2-AC2, H2 tokens, G10(b), B1)

**Deps and mode.** `AuthHostDeps` gains `dataUrl?: string`, `publishableKey?: string` and `fetch?: typeof fetch`. The data transport `transport = deps.fetch ?? globalThis.fetch` is **read once at `createAuthHost`** and kept (gate HG20): no getter on `deps` or `globalThis` runs at dispatch. The three data methods work only in HOST-2 mode; in HOST-1 mode they refuse with `TypeError('HOST-2 mode required')` (`dataClient` by a synchronous throw, `accessToken`/`dataFetch` by a rejected promise).

**Entry guard (S2-4, S2-5).** `accessToken`, `dataFetch` and `dataClient` refuse `TypeError('host busy')` while `core.inTransition` or `core.inClock > 0`, and `TypeError('host disposed')` once `core.disposed`. During a delivery round they act normally.

**Token owner (S2-29).** S2 adds `core.tokenOwner(): ClientRecord | null` = `core.current` if `!core.disposed && core.current !== null && !core.current.retired`, else `null`, and redefines `core.isTokenOwner(r)` as `core.tokenOwner() === r` (identical results today, `state.ts` 276–278). Every owner check in this card reads this selector (`owner()` below). HOST-3 extends it for its attempt client (§3.8 item 2).

**`host.dataClient(h: Handle | null): DataClient`** (S2-8), entry guard on **every** call. Returns a frozen **façade** `{ from, rpc }` forwarding to a raw supabase-js client, never the raw client (S2-25). One raw client per **binding**: one for `null` and one per owner handle (a `WeakMap` keyed by the handle), built once, lazily, memoized while the host lives.
- **`null` binding (anonymous).** Token callback returns `null` without reading any session; its dispatches are refused unless `Authorization` is the publishable key or absent.
- **Handle binding `h`.** Token callback `accessTokenFor(h)`, fetch `dataFetchFor(h, …)`: both refuse unless `isOwner(h)` holds **at token lookup and at the final dispatch check**, so work started under A never dispatches after A's ownership ended, neither with B's token nor anonymously.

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
Missing `dataUrl` or `publishableKey` → `TypeError`, nothing created. Construction reads no session, refreshes nothing, writes no storage and triggers no event; realtime never holds a user token (S2-3). The façade exposes no realtime, `functions`, `storage` or `auth` surface, so the only way a request leaves is PostgREST through `dataFetch` (S2-25). On disposal the host drops every façade and raw client.

**`accessTokenFor(h)`** (supabase-js awaits it before every request, T1a), after the entry guard. `host.accessToken()` is the same procedure without the handle checks (returns `null` with no owner):
```
if !isOwner(h) → throw TypeError('session ended')               // before any read
r = owner()
if r.persistFailed → throw TypeError('session not persisted')  // O-21: no read for a failed owner
try res = await r.client.getSession() catch → throw TypeError('session read failed')
if core.disposed or owner() !== r or !isOwner(h) or r.persistFailed → throw TypeError('session ended')
if res.error → throw TypeError('session read failed')
s = res.data.session
if !validSessionShape(s) → throw TypeError('no session')        // S2-7
t = s.access_token
if !BEARER.test(t) or t === publishableKey → throw TypeError('bad token')   // gate HG54: one canonical form
e = issued.get(t)
if e !== undefined and e.id !== r.id → throw TypeError('bearer reused')   // G10(b)
if e === undefined: issued.set(t, { id: r.id })
return t
```
`validSessionShape(s)` is HOST-1's Shape rule applied to the session object (non-empty `access_token` and `refresh_token` strings, finite `expires_at > 0`, `user` an object with a non-empty string `id` and no own `__isUserNotAvailableProxy`); `views.ts` exports it beside `isValidSession`. **Canonical bearer (gate HG54).** `BEARER = /^[A-Za-z0-9._~+\/-]+=*$/` (RFC 6750 token68; a Supabase access token is a JWT within it): no whitespace or other byte that a header layer (React Native's `Headers`, Expo's Android conversion, OkHttp's trim) could change, so the string compared at issue and at dispatch is exactly the credential that leaves. A token equal to the publishable key is never issued as a user's. Because `persistFailed` never clears, a token issued before a failure stays refused for good, and no "re-issue after recovery" case exists.

**Deadline (S2-15).** The read has no host deadline, as today's per-request `auth.getSession()`. A native read that never settles stalls that request and later storage operations (HOST-1 R9).

**Anonymous requests (S2-8).** With no token owner `accessToken()` returns `null`, so supabase-js sends the publishable key as bearer: the request carries no user's token.

**Guarantee (S2-8, O-23).** At **dispatch** — the hand-off of a checked request to the data transport: no request is handed over with a bearer whose issuer is not the current, non-failed token owner at that moment; and, because the transport receives a host-owned signal that every ownership loss aborts synchronously and checks it after its own asynchronous preparation, a loss during that preparation also stops the request before Expo calls native `request.start` (gate HG1). A loss after that call is the native window R15. Responses are not fenced: applying a result is the caller's job (HOST-3, §3.8 item 4).

**Bearer uniqueness (G10(b)).** `issued: Map<string, { id }>` maps each access-token string to the id of the first record that issued it (ids are never reused). Entries are never remapped: a retired record's tokens stay as tombstones, and another record presenting the same string is refused at issue and at dispatch. Size: one entry per distinct bearer issued until disposal; cleared on disposal (S2-22, S2-34).

**In-flight abort registry (gate HG1).** `inflight: Map<recordId, Set<AbortController>>`. Every dispatch carrying a user bearer registers its host-owned controller under the issuer's id **before** calling the transport, and removes it when the transport promise settles. `abortIssuer(r)` aborts and clears every controller of `r`; it is called synchronously by the `signOutAccepted`, `persistFailed` and `retired` hooks (§3.3) and, for every issuer, by `clients`' dispose hook. So every ownership loss, persist failure and disposal aborts each pending user-bearer dispatch **inside the same synchronous transition**. **Transport contract (O-23):** the data transport must check its signal synchronously after any asynchronous preparation, immediately before it calls into native code, and must honour `redirect: 'error'`. Expo's fetch does both (X1). React Native's built-in fetch does not honour `redirect` and is not supported; HOST-3 keeps Expo's fetch (§3.8 item 1). The native window after `request.start` is R15.

**`dataFetchFor(binding, input, init)`** (each raw client's `global.fetch`); `host.dataFetch(input, init)` is the same procedure with no binding. Caller code can run during preparation (a getter on `init`, a `Headers` iterator), so the check is made **after** preparation, on host-built values (S2-24):
```
guard()                                                                 // busy / disposed / mode
if typeof input !== 'string' and !(input instanceof URL) → reject TypeError('unsupported request')
try:                                                                    // preparation: may run caller code
  url = new URL(String(input))
  method = init?.method ?? 'GET'; if typeof method !== 'string' or method.toUpperCase() ∉ {GET, HEAD, POST, PATCH, PUT, DELETE} → throw
  body = init?.body; if body is not undefined, null or a string → throw
  h = new Headers(init?.headers)
  cred = init?.credentials; if cred !== undefined and cred ∉ {'omit','same-origin','include'} → throw
  ctl = new AbortController()                                           // host-owned signal
  sig = init?.signal
  if sig: if sig.aborted → return Promise.reject(new DOMException('Aborted', 'AbortError'))
          onAbort = () => ctl.abort(); sig.addEventListener('abort', onAbort, { once: true })
          if sig.aborted → detach; return Promise.reject(new DOMException('Aborted', 'AbortError'))   // gate HG78: aborted during registration
  plain = { method: method.toUpperCase(), body, credentials: cred, signal: ctl.signal, headers: h, redirect: 'error' }   // gate HG90: forward the validated form
catch → reject TypeError('bad request')
guard()                                                                 // re-run after preparation
if !(url.href starts with restBase) → reject TypeError('wrong destination')   // every binding and host.dataFetch (gate HG20, HG41)
if h.has('X-Retry-Count') → reject TypeError('retry refused')
if binding is a handle h and !isOwner(h) → reject TypeError('session ended')
a = h.get('Authorization')
if binding is null and a !== null and a !== 'Bearer ' + publishableKey → reject TypeError('session ended')
issuer = null
if binding is a handle and (a === null or a === 'Bearer ' + publishableKey) → reject TypeError('session ended')   // gate HG53: a handle-bound request always carries its owner's token
if a !== null:
  m = /^Bearer (\S+)$/.exec(a); if !m or (m[1] !== publishableKey and !BEARER.test(m[1])) → reject TypeError('bad authorization')   // gate HG54: exact canonical value
  if m[1] !== publishableKey:
    e = issued.get(m[1]); r = owner()
    if e === undefined or r === null or r.id !== e.id or r.persistFailed → reject TypeError('session ended')
    issuer = r
if issuer: register ctl under issuer.id
try p = transport(url.href, plain) catch (x) → unregister; detach; reject x
return p.then(res => { unregister; return res }, x => { unregister; detach; throw x })
// detach() = sig?.removeEventListener('abort', onAbort), caught; also run on every refusal after registration (gate HG40)
```
`restBase` is `new URL("rest/v1/", baseUrl).href` computed at construction with supabase-js's own URL rule (T1a), so a path-prefixed project URL works. No caller code runs between the last check and the transport call. Only `method`, `body`, `credentials`, the host-owned `signal`, the checked `headers` and `redirect: 'error'` are forwarded (PostgREST sets `method`, `headers`, `body`, `signal`, postgrest-js 206): Expo refuses a redirect natively, so a bearer is never forwarded to a redirect target (X1). After a successful response the caller's abort stays linked to `ctl` until the caller's signal fires or is collected, so a screen's cancel still reaches a body read; whether the native body read then rejects is Expo's behaviour and best-effort (O-23, X1). Every refusal is a rejected promise; with the builder's default error handling it is a `status: 0` result (P-1).

**No re-send under a later owner (B1, S2-2; gate HG16).** `db.retry: false` makes every builder execution one attempt. A caller that still calls `.retry(true)` (directly or on an aliased builder) gets re-sends that each await a fresh token: for a handle-bound client that lookup refuses unless `isOwner(h)` still holds, so a re-send can only read **the same owner's** session; and every re-send carries `X-Retry-Count`, which `dataFetch` refuses before transport. So no **PostgREST** re-send ever leaves, whatever the builder does. Follow-ups the native HTTP stack makes on its own after the first native attempt started (e.g. OkHttp on Android retrying a `503` with `Retry-After: 0`, `NativeRequest.kt` 39) reuse that request without a second JavaScript hand-off; they belong to the native window R15 (gate HG84). The source check that no non-test module calls `.retry(` (D13) is a lint aid, not part of the guarantee.

**Coverage (H2-AC2, S2-14).** The ownership-ending transitions are: sign-out acceptance (`owner()` becomes `null`), `endSession` (§3.6), and disposal. A persist failure keeps the owner but refuses its tokens for good. Each of these aborts the issuer's pending dispatches synchronously. Seat requests use TAW-9's own client (O-10).

### 3.6 Session reads, session end and persist failure (S3; A3, G18, G19(a), G69, G73 host side, B5, O-11, O-21)

The provider that calls these primitives is HOST-3's; this section defines the host side. All entry points work only in HOST-2 mode.

**Refusal channels (S3-9).**

| Method | HOST-1 mode | in a transition, or `inClock > 0` | in a delivery round | disposed | not owner |
|---|---|---|---|---|---|
| `readSession`, `sessionOf`, `endSession` (async) | reject `TypeError('HOST-2 mode required')` | reject `TypeError('host busy')` | act normally | resolve `stale` (`sessionOf`: `null`) | resolve `stale` (`sessionOf`: `null`) |
| `retryCleanup` (sync) | throws `TypeError('HOST-2 mode required')` | returns `null` | acts (binds a live claim and attaches a new request; no `state` or ownership change) | returns `null` | **acts** — owner-independent: authorized only by the live outcome, its ID, the request sequence and the claim (gate HG52) |
| `sessionStatus` (sync) | throws `TypeError('HOST-2 mode required')` | answers | answers | `'none'` | `'none'` |

**Timed operations (S3-7, S3-8; gate HG6, HG11, HG56).** At entry, synchronously and before any `await`, the method reads `opts?.deadline` **once** into a local `carried` (a throwing getter or a non-finite number → the call rejects `TypeError('bad deadline')`, no I/O, no end; this precedes `endSession`'s O-21 branch too). Every later step uses `carried`, never `opts` again, so a caller mutating its options object during the call changes nothing (gate HG72). `readSession` and `endSession`'s check read are timed by an absolute deadline on the injected clock. Each operation is `op = { settled: false, deadline: 0, handle: null }` with **one** settlement function `settle(op, result)`: if `op.settled`, it does nothing; otherwise it sets `settled`, removes `op` from the pending set, clears `op.handle` if held (through `callClock`; a throw is counted and ignored), and then resolves the caller — with `stale` instead of the result if `core.disposed` by then (a clock call made while clearing can dispose the host; gate HG30). For `readSession`, `result.deadline` is `op.deadline`; `endSession` returns a plain string and carries no deadline. A `readSession` that is `stale` or `unpersisted` at entry returns without a read and without a timer, with `deadline = carried ?? 0`; this is the only rule for results that are `stale` or `unpersisted` **at entry**. A timed operation that reaches its deadline before submitting a read carries its computed `op.deadline` (gate HG87, HG105). Start, in order:
1. add `op` to the pending set;
2. `now = callClock(() => clock.now())`; if `now` is not a finite number → `settle(op, transient)` with `op.deadline = 0`, no I/O (gate HG56); `op.deadline = min(now + 15 000, carried ?? ∞)` (15 s = today's `timeoutMs`, A2);
3. if `op.settled` → stop; if `now ≥ op.deadline` (an exhausted carried budget) → `settle(op, timeout)` with no I/O (gate HG29);
4. `hd = callClock(() => clock.setTimeout(() => settle(op, timeout), op.deadline − now))`; if `op.settled` meanwhile (a `dispose()` inside the clock call settles every pending operation `stale`), clear `hd` through `callClock` (counted) and stop — the late-returned handle is never left armed (gate HG30, as HOST-1 `startup.ts` 75); else `op.handle = hd`;
5. `t = callClock(() => clock.now())` (non-finite → `settle(op, transient)`, no I/O); if `op.settled` → stop; if `t ≥ op.deadline` → `settle(op, timeout)` with no I/O; recheck owner (`stale`), then submit the SDK read.
A throw in (2) → `settle(op, transient)` with `op.deadline = 0` (already spent; a carried budget then makes the next operation return `timeout` with no I/O); a throw in (4) or (5) → `settle(op, transient)`, no I/O. **Every continuation**, in order: return if `op.settled`; `t = callClock(() => clock.now())` — a throw or a non-finite `t` → `settle(op, transient)`; return if `op.settled`; if `t ≥ op.deadline` → `settle(op, timeout)`; only then classify and act. So an overdue timer, a late continuation, an exhausted budget and a throwing or disposing clock all settle exactly once, nothing is submitted without budget left, and nothing acts after the deadline.

**Read classification.** Shared by `readSession` and `endSession`. Before the read: `r = owner()`; `snap = failuresOf(r)`. After `res = await r.client.getSession()` (a throw → *threw*), first match:
```
!isOwner(h)                                        → 'stale'
r.persistFailed                                    → 'unpersisted'
threw                                              → 'transient' (fault)
res.data.session and validSessionShape(session)    → session              // a valid session wins (S3-34)
changed(r, snap, 'read')                           → 'transient' (fault)  // a read failed in this call (HOST-1 G74)
res.error and isAuthRefreshDiscardedError          → 'transient' (discard)
res.error and isAuthRetryableFetchError            → 'transient' (fault)
r.readSuspect and !freshEvidence()                 → 'transient' (fault)  // gate HG2, HG31
res.error                                          → 'ended', cause 'refused'   // permanent refresh failure (S15)
otherwise                                          → 'ended', cause 'absent'    // genuine absence or a malformed stored or returned session
```
**Fresh evidence after a failed read (gate HG2, HG31).** HOST-1 sets `readSuspect` on a failed main-key read and never clears it; it keeps suppressing the SDK's session-key removal (HOST-1's lifetime guard, unchanged). On such a record the SDK's answer alone is not conclusive: within the 60 s cooldown it can return a cached refusal without a request or the inner re-read (S15). So before classifying `ended` on a `readSuspect` record, the timed operation makes **one raw read** of the main key, `deps.rawStorage.getItem(storageKey)`, through the adapter FIFO (as HOST-1's start-up pre-read), inside one `try { await … }` so a synchronous throw and a rejection are the same failure (gate HG80, as `startup.ts` 269), with the usual continuation checks, **and then rechecks, in that same continuation, `isOwner(h)` and `owner() === r` (else `stale`) and `!r.persistFailed` (else `unpersisted`)** before classifying; when the class is `ended`, `endSession`'s END TRANSITION runs in that same continuation with no further yield, so a sign-out accepted while the raw read was held can never be overwritten (gate HG55). `freshEvidence()` is true only if that read **resolves** and its value is null, fails Shape, or holds an access token already expired by `Date.now()` (the SDK's clock): then no usable session can exist in storage and the class is `ended` with its cause. A rejected raw read, or bytes holding a still-valid access token, → `transient` (fault), nothing ends. So after one storage fault the owner is ended as soon as storage answers again and shows no usable session; while storage keeps failing the result stays `transient`, and the reachable exits are a later Retry, sign-out from the error screen (a HOST-3 input, §3.8 item 12), or a restart. `ended` therefore always rests on a read that succeeded. Only the SDK's classifiers are used, never the app's `temporary` (G18).

**`host.readSession(h, purpose, opts?): Promise<ReadResult>`**, `purpose ∈ 'derive' | 'termination' | 'session'`, `opts.deadline` optional (absolute, host clock). It performs **no host end transition** and publishes nothing (O-11); the SDK's own read may still remove a session it was refused (S15; gate HG44). If `r.persistFailed` at start → `unpersisted` with no read. `ReadResult = ({ kind: 'session'; userId; email: string | null; accessToken; rev } | { kind: 'ended'; cause: 'refused' | 'absent' } | { kind: 'transient'; reason: 'fault' | 'discard' } | { kind: 'unpersisted' | 'stale' | 'timeout' }) & { deadline: number }` (`reason` lets HOST-3 keep today's silent handling of a discarded refresh, gate HG42); `rev` is `sessionEventRev` captured at start; `email` is `session.user.email` if it is a string, else `null`; `deadline` is the operation's absolute deadline (no-read results: `carried ?? 0`, as above; a start-clock throw carries 0), so a caller can carry one budget into `endSession` (gate HG11).

**`sessionConfirmed` (G69).** When a `termination` read returns `session` and `sessionEventRev` is unchanged, the host enqueues `{ kind: 'sessionConfirmed', handle: h, rev }`, delivered at each listener invocation only while `isOwner(h)`, `sessionEventRev === rev` and `!persistFailed`.

**Termination deadline, host side (G73).** A `termination` read settles by its deadline; after `timeout` its late result cannot reach the caller. The SDK's work is not cancelled: a later read may join the same pending refresh. Triggers, the termination lock and its release are HOST-3's (§3.8 item 6).

**`host.sessionOf(h): Promise<{ userId, email, accessToken } | null>` (A3).** `readSession(h, 'session')`; returns the fields only if the result is `session` and, in the continuation, `sessionStatus(h) === 'ok'`; otherwise `null`. It never calls S2's `accessToken()` and never adds to `issued`. `h` may be `null` (→ `null`, no read).

**`host.sessionStatus(h): 'ok' | 'unpersisted' | 'none'`** — synchronous: `'none'` unless `isOwner(h)`; `'unpersisted'` while `persistFailed`; else `'ok'`. Because `persistFailed` never clears, a consumer that holds a `sessionOf` token checks `sessionStatus(h) === 'ok'` (with `isOwner(h)`) at the moment it applies or dispatches it, and a token read before a failure is refused for good (TAW-9's seat client, the email hook; §3.8).

**Persist failure (G19(a), O-11, O-21).** When a token owner's main-key save fails: HOST-1's view sets `persistFailed` (never cleared); the hook aborts the owner's pending data dispatches and stops the ticker; events are dropped (§3.4); tokens are refused (§3.5); `readSession` answers `unpersisted` without reading; nothing is published. The host starts no read for a failed owner. **Pending reads are fenced (gate HG32):** in HOST-2 mode the live view's main-key `getItem` returns `null` to the SDK when `record.persistFailed` is set at the moment its raw read settles (a read already waiting in the adapter FIFO when the save failed therefore yields no session, and the SDK starts no refresh from it); the raw read still runs and its failure counters are kept. A `null` read makes the SDK return no session; it removes nothing (removal follows only a refused refresh, S15). **Limit:** SDK work that already received the bytes before the latch (a refresh in flight, or one whose read settled first) may complete its grant from the same refresh token (with the SDK's in-call retries, possibly several HTTP attempts); its save goes to the live view, its tokens are refused and its events dropped, and the session still ends at the next action. HOST-1 mode is unchanged (§3.8). The **next action** that needs the account receives `unpersisted` (a read) or `session not persisted` (a data request), and HOST-3 then calls `endSession(h)`, which ends the session at once (below). The user signs in again. A non-ASCII session (A10) fails every save, so such a user is signed out at the first action after each refresh (a new consequence of O-21 on top of the existing save limitation on TAW-15's note).

**`host.endSession(h, opts?): Promise<'ended' | 'live' | 'transient' | 'stale' | 'timeout'>` (G18, B5, O-21).** `opts.deadline` as in `readSession`.
```
guard(); if !isOwner(h) → 'stale'
await null                                                         // gate HG28: never act inside the caller's round
if core.disposed or !isOwner(h) → 'stale'
r = owner()
if r.persistFailed → END TRANSITION; return 'ended'                // O-21: no read, no timer
check read (timed, classification above, deadline = min(own, carried)):
  'ended' or 'unpersisted' → COMMIT END in the same continuation; return 'ended'
  session                  → 'live' (nothing changes)
  other                    → that class (nothing changes)
```
The check read is the host's own; no external proof exists to forge or go stale. **COMMIT END (gate HG71):** the final end decision first makes the timed operation inert — it sets `op.settled` and removes `op` from the pending set **before any clock call**, then clears the timer (through `callClock`; a throw is counted and ignored), then takes the **final** clock sample `t = callClock(() => clock.now())` (a throw, a non-finite value or `t ≥ op.deadline` → resolve `timeout`, no end; gate HG92), then rechecks `core.disposed`, `isOwner(h)` and `owner() === r` (any failing → resolve `stale`, no end) — and then, with no clock call in between, runs the END TRANSITION and resolves `'ended'`. The deadline decision is therefore the last thing before the transition. So a clock advanced, a timer fired or a deadline passed by a listener or subscriber during the transition's notifications can never turn a committed end into `timeout`. The END TRANSITION always runs in a promise continuation — never inside a HOST-1 round, mutation or transition, because those are synchronous and a continuation runs only after the stack that called `endSession` has returned (gate HG28) — through `core.endOwner` (HOST-1 §3.2 order):
1. `mustClean ??= { since: core.nextSeq }` **first** (admission closed in the transition's own snapshot until a cleanup created after this point verifies clean);
2. `marker.queueWrite('signed-out-v1')` (durable intent for a cold start);
3. `retire(r)` (the bridge detaches, pending dispatches abort, the client is disposed; `r`'s tokens are refused); `state = signedOut`;
4. post `{ id: 'ended:' + seq, kind: 'ended', seq, notice: null, canRetry: false }`;
5. `queue.enqueue({ kind: 'ended' }, id)`; on a refusal, `core.commitFallback({ seq, tag: { kind: 'ended' }, outcomeId: id })` (dominated by an `incomplete` obligation; no physical run until Retry).
Then ownership-loss listeners (old handle), one notification. No SDK `signOut` is called (O-2, inherited).
*Cold start (S3-3, S4-20).* If the marker write landed, the next start reads `signed-out-v1` and cleans. If not, and cleanup has not verified, the next start may re-adopt the stored bytes: usually the server refuses them and the session ends again; when the earlier `ended` came from a response the server did not mean as final, the same user can be signed back in — residual **R14** (O-20). After an O-21 end, a restart before the marker write and the deletes land (or after both fail) may re-adopt the last committed bytes, which can be valid (a save may report failure after committing, `secureStorage.ts` 85–107): the **same user** is signed back in — R14 as widened by O-25. After **any** end, a restart before the queued marker write and deletes have run (no failure injected) may re-adopt the stored bytes: R14 case (c) (O-26). O-21 and every end promise the end for this runtime; across a restart it is as durable as the marker and the cleanup. Adoption itself may not contact Auth (`autoRefreshToken: false` at start-up, HOST-1); the repeated refusal is observed at the next host read (gate HG76).
*Display (B5; gate HG108):* for the selected `ended` outcome — `checking` **only while cleanup blocks admission** (`mustClean` set, or a dominating `incomplete` obligation) **and** its live latest request is `pending`; `signed_out` + `failed` + Retry while a dominating obligation exists and its live latest request has published `incomplete` with no claim held (Retry is offered only then); otherwise the normal display for the selected outcome (`signed_out` for a clean or released `ended` outcome), even if a later Retry request is still running. **Pending end cleanup stays visible while it blocks admission (gate HG93, HG104).** Selection order: (1) HOST-1's obligation-first branch, unchanged (a dominating `incomplete` obligation wins); (2) **new:** while `mustClean` is set (admission closed) and an `ended` outcome's latest cleanup request is `pending`, that outcome is selected ahead of any outcome posted later (e.g. by a subscriber during the end notification); (3) HOST-1's normal selection. Step 2 stops applying as soon as admission reopens — e.g. an older request completes `clean` and HOST-1 clears the obligation and `mustClean` while a Retry is still running: the display is then `signed_out` (or the later outcome) while the Retry continues, and the Retry's claim stays bound to its own request `seq` until that request publishes. So `checking` is shown exactly while cleanup still blocks admission and the selected end request is pending (gate HG110); if a running Retry later publishes `incomplete`, its obligation closes admission again (with `mustClean` already cleared) and the display returns to `signed_out` + `failed` + Retry for that request.

**`host.retryCleanup(outcomeId, requestSeq): CleanupRequest | null` (S3-10, S3-11).** `requestSeq` is the `request.seq` on the outcome the caller renders. New internal core operation `core.claimRetry(outcomeId, requestSeq): boolean` compares against **live** state: `outcomeId` is itself the ID of the live selected outcome (not merely an ID whose `head(outcomeId)` resolves to it; gate HG79), its kind is `ended` (HOST-3 adds `abandon`), it is dominated by an `incomplete` obligation, its live latest request has `seq === requestSeq` with published result `incomplete`, and no claim is held; then it sets the claim and returns `true`. Then `queue.enqueue({ kind: 'retry' }, outcomeId)`; a refusal releases the claim and returns `null`; otherwise the claim binds to the new request at attachment and is released when that request publishes. *Older clean completion (S3-33):* if the earlier request completes `clean` while the Retry is pending, HOST-1 clears the obligation and `mustClean`; the pending Retry then verifies again.

### 3.7 Public API of this card (S4-1)

`createAuthHost(deps)` keeps every HOST-1 member and signature unchanged (HOST-1 §3.12). Additions:
```ts
// AuthHostDeps additions (all optional)
appState?: AppStateSource;                // HOST-2 mode when given (§3.1)
dataUrl?: string; publishableKey?: string; fetch?: typeof fetch;   // §3.5; fetch read once at construction

// AuthHost additions (present in both modes; S2/S3 members work only in HOST-2 mode)
onEvent(fn: (e: HostEvent) => void): () => void;
sessionEventRev(): number;
dataClient(h: Handle | null): DataClient;
accessToken(): Promise<string | null>;
dataFetch(input: string | URL, init?: RequestInit): Promise<Response>;
readSession(h: Handle, purpose: 'derive' | 'termination' | 'session', opts?: { deadline?: number }): Promise<ReadResult>;
sessionOf(h: Handle | null): Promise<{ userId: string; email: string | null; accessToken: string } | null>;
sessionStatus(h: Handle | null): 'ok' | 'unpersisted' | 'none';
endSession(h: Handle, opts?: { deadline?: number }): Promise<'ended' | 'live' | 'transient' | 'stale' | 'timeout'>;
retryCleanup(outcomeId: string, requestSeq: number): CleanupRequest | null;

// Types
type AppStateSource = { currentState: string | null | undefined; addEventListener(type: 'change', fn: (s: string) => void): { remove(): void } };
type HostEvent =
  | { kind: 'auth'; handle: Handle; event: AuthChangeEvent; session: DeepReadonly<Session> | null; email: string | null; rev: number }
  | { kind: 'recheck'; handle: Handle; rev: number }
  | { kind: 'appActive'; activation: number }
  | { kind: 'sessionConfirmed'; handle: Handle; rev: number };
type DataClient = Readonly<{ from: SupabaseClient['from']; rpc: SupabaseClient['rpc'] }>;
type ReadResult = (
    { kind: 'session'; userId: string; email: string | null; accessToken: string; rev: number }
  | { kind: 'ended'; cause: 'refused' | 'absent' }
  | { kind: 'transient'; reason: 'fault' | 'discard' }
  | { kind: 'unpersisted' | 'stale' | 'timeout' }) & { deadline: number };
type DeepReadonly<T> = …;                // recursive readonly
```

### 3.8 Interfaces with HOST-1, the TAW-57 P3 notes, and the HOST-3 handoff (S4)

**Seam-by-seam check against merged HOST-1 code (main d39a325).** Changed elements:

| HOST-1 element (code) | HOST-2 use | Change to HOST-1 code |
|---|---|---|
| `createAuthHost` (`index.ts` 9–64) | composition (§3.1), S2/S3 members | **authorized:** the deps type gains §3.7's fields. HOST-2-mode order (as §3.1): (1) four delegating lifecycle functions; (2) `createHostCore` with them; (3) HOST-1's dispose registrations and modules as today; (4) fallible data configuration — the transport read once, `publishableKey` captured, the REST base computed if `dataUrl` is given; (5) `clients` (AppState installed), `data`, `session`, then the delegates' target (gate HG81). The frozen return gains §3.7's members. HOST-1 mode unchanged; auth-client options are byte-identical in both modes. |
| `core.isTokenOwner` (`state.ts` 276–278) | every owner check | redefined over a new `core.tokenOwner()`; same results (§3.5) |
| attachment and publication (`state.ts` 494–531, 534–540) | `retryCleanup` claim | new `core.claimRetry(outcomeId, requestSeq)`: a pending claim bound to the new request's `seq` at `stageAttach`/`commitAttach` (before the attachment round is delivered); released by a publication of **that** `seq` or an enqueue refusal |
| `views.ts` 15–29 (Shape) | `validSessionShape` | new export beside `isValidSession`; same rule on an object |
| live view `getItem` (`views.ts` 45–70) | pending-read fence (§3.6, gate HG32) | **authorized:** after the raw main-key read settles, if the core reports HOST-2 mode (`core.fenceFailedReads`, set only by HOST-2 composition) and `record.persistFailed` → return `null` (counters and `lastMain` updated as today). HOST-1 mode: unchanged (the flag is never set) |
| outcome-input validation (`state.ts` 448–470), `beginSignOut` (`signOut.ts` 21–45) | reserved outcome IDs | P3 notes 2–3 |
| `selectOutcome()` (`state.ts` 417–431) | pending end cleanup stays visible while it blocks admission (§3.6, gate HG93, HG104) | **authorized:** after the unchanged obligation-first branch, while `mustClean` is set an `ended` outcome (HOST-3 adds `abandon`) whose latest cleanup request is `pending` is selected ahead of later outcomes; otherwise HOST-1's selection as merged. HOST-1 mode never posts `ended`, so its selection is unchanged |
| `startup.ts` 223–241 (recordings), 354–361 (`revoke`) | — | P3 notes 4 and 6 |

**Used unchanged (S4-4):** the hook copy and `callHook` (`state.ts` 183–191, 307–313), `onDispose` (253, 562–578), `inRound`, `state`, `mustClean`, the obligation overlay (`claimRetry` reads the **live** selection; `selectOutcome()` itself changes per the table above, gate HG103), `ownerHandle()`/`isOwner()` (276–295), `subscribe`/`onOwnershipLost` guards (255–274), `core.defer`/`deliver`, `canAdmit`, `nextSeq`, `core.post`/`commitFallback`, `core.endOwner` (382–405), `head`/`hasObligation`, `callClock`/`inClock`/`inTransition`/`disposed`, `queue.enqueue` (`cleanup.ts` 161–175), `marker.queueWrite`, `failuresOf`/`changed`, `readSuspect` and its removal guard, `persistFailed` (set only, never cleared), `deps.rawStorage` (one `getItem(storageKey)` through the adapter FIFO for fresh evidence, §3.6), `retire()` and `drain`, `newRecord` and `newDeadClient`.

**Clock contract (gate HG10, HG83; O-28; A11).** The injected clock does not throw after a cleanup request is enqueued and never re-enters the host during `now`, `setTimeout` or `clearTimeout` (no host call, no host timer fired, no disposal). This card does not change `cleanup.ts`. HOST-2's own timed operations additionally tolerate a throwing, non-finite or disposing clock (§3.6), defensively. HOST-3's production wiring passes `Date.now` and the platform timers, which satisfy the contract; a test clock that breaks it is outside the supported contract (as in HOST-1).

**HOST-1-mode differences (S4-2).** No existing test assertion changes. HOST-1-mode library behaviour differs only in: the two outcome-ID refusals (P3 notes 2–3; no current caller reaches them); the revocation client's `dispose()` (note 6; `T7_revocation` reaches it, assertions unaffected); a rejected start-up classification promise being counted (note 4; unreachable, HOST-1 G96); and the redefined `isTokenOwner` (identical results).

**TAW-57 final-review P3 notes** (`.clh/evidence/TAW-57/final-review-1-result.md`):

| # | Note | Disposition |
|---|---|---|
| 1 | `cleanup.ts` 69–72: request-deadline timer publishes without `inRound()` deferral | **No change.** A platform timer cannot fire inside a synchronous round; with the test clock the publication is a commit whose delivery `deliver()` queues behind the current round. |
| 2 | `signOut.ts` 44: `beginSignOut` does not refuse an ID colliding with a host outcome | **Fixed.** Outcome-input validation (shared by `postOutcome` and `beginSignOut`, under the guard, before any state change) refuses an `id` with a reserved prefix (`startup:`, `ended:`, `abandon:`): `postOutcome` throws `TypeError`, `beginSignOut` returns `null`. |
| 3 | `state.ts` 465: re-posting a non-signout ID returns silently | **Fixed.** The same validation refuses, at call time, an `id` whose existing outcome is not `signout`. `commitPost`'s silent return stays as a backstop. |
| 4 | `startup.ts` 238–241: recordings clean-up lacks a rejection handler | **Fixed.** `recorded.then(remove, e => { count(e); remove() })`. |
| 5 | `startup.ts` 102–103: `finish()` prefers the same-ID visible outcome | **No change.** HOST-2's publication paths occur only after hand-off. Recorded for HOST-3. |
| 6 | `startup.ts` 354–361: revocation client not disposed | **Fixed.** `revoke` disposes the dead client on every path after it is created (`try/finally`, caught). |

**HOST-3 handoff** — required obligations; HOST-3's spec must implement each:
1. **Production wiring.** Pass React Native `AppState` as `appState`, `dataUrl`, `publishableKey`; keep `expo/fetch` as the data transport and never set `EXPO_PUBLIC_USE_RN_FETCH` (React Native's fetch ignores `redirect`, O-23, X1); make sure the runtime's `URL` lets supabase-js assign `realtimeUrl.protocol` (index.cjs 643): Expo's runtime installs a `URL` that does (`expo/src/winter/url.ts`); a runtime whose `URL` fails that check (bare React Native's built-in `URL`) needs `react-native-url-polyfill/auto` before the first `dataClient()` call; Node's `URL` passes (gate HG69). Pass `Date.now`-based clock and platform timers (clock contract above).
2. **Attempt owner.** Making the attempt client a token owner requires, together: `core.tokenOwner()`; `ownerHandle()` with handle minting and invalidation for the attempt record; `core.endOwner()` with loss notification; `retire()` clearing the attempt slot; the S1 hooks (attach the bridge and reconcile when it becomes owner, detach and abort its dispatches on loss, include it in every AppState reconcile); retirement on `dispose()`; invalidation of a `preparing` attempt on `dispose()` (G64). **Promotion (gate HG21):** when HOST-3 moves the same owning record from provisioning/held to `current` on commit, the handle, the bridge, the ticker chain and the data bindings **survive**: no new handle is minted, so façades and in-flight work bound to it stay valid.
3. **New attempt sessions.** An attempt writes only a session it obtained by its own exchange, after a pre-clear request that queues behind any pending cleanup and verifies clean.
4. **Data calls.** Every screen or action captures its owner handle at start and issues all requests through `dataClient(handle)`; signed-out flows use `dataClient(null)`. Handle-bound work checks `isOwner(handle)` before applying a result; signed-out work checks that its screen is still current and `ownerHandle()` is still `null`. No `.retry(` on a data builder (lint aid, §3.5). The provider's `accounts` query moves to the façade. A live owner whose session read yields no valid session now fails the request (today's SDK falls back to the key, supabase-js 825–830).
5. **Derive disposition (gate HG12)** — every `readSession(h, 'derive')` result:

   | Result | Provider action | Today (A2) |
   |---|---|---|
   | `session` | `accounts` query, as today | same |
   | `ended`, cause `absent` | `endSession(h, { deadline })`; on `'ended'` → `signed_out` from the committed snapshot | `signed_out` |
   | `ended`, cause `refused` | same as `absent` | `account_provision_error` + `failed` — **deliberate change** carried from the approved split (G18, B5: a conclusive refusal ends the session with verified cleanup); HOST-3's spec lists it as an observable change for owner approval |
   | `unpersisted` | `endSession(h)` → `signed_out` (O-21) | n/a (new) |
   | `transient` | `account_provision_error` + `offline` + Retry | same for a retryable error or a thrown read |
   | `timeout` | `account_provision_error` + `failed` | same (15 s timer) |
   | `stale` | drop the result | n/a |

   A refused data request (`session not persisted`) routes to the provider, which calls `endSession(h)`. A remounted provider reads `sessionStatus(handle)` and, for `'unpersisted'`, calls `endSession(h)` at its first action, not on mount (O-11). Idle screens never change.
6. **Termination (gate HG11).** Each termination round has an invocation id and one absolute budget: `readSession(h, 'termination')`, then, for `ended`/`unpersisted`, `endSession(h, { deadline: result.deadline })`. Results, lock release and flushing deferred work apply only to the invocation that is still current. Per result: `session` → keep; `'live'` → keep; `transient`/`timeout` → keep state, show `offline`, release the lock, flush a deferred derive; `stale` → drop, release the lock only if this invocation still holds it; `'ended'` → drive the provider from the committed snapshot (`ended` outcome and its cleanup, item 8). Triggers: the next owner `auth` or `recheck` event, `appActive`, a screen's `refresh()`; after a timed-out round each trigger starts a fresh one. Check `isOwner(h)` and mounted before calling `endSession` and before applying a result that keeps the owner.
7. **Email hook.** Each read captures `readRev`, the handle and `sessionEventRev()`; a result is applied only if all are unchanged, `sessionStatus(h) === 'ok'`, and the hook is mounted. An `auth` event applies its normalized `email` field (never a field of `event.session`) and invalidates any read in flight; `SIGNED_OUT` and ownership loss clear the email and invalidate reads in flight; `recheck` and `sessionConfirmed` trigger a re-read (gate HG39).
8. **Cleanup display and Retry.** While an `ended` (or `abandon`) outcome's latest request is `pending`: `checking`. Dominated with a published `incomplete`: `signed_out` + `failed` + Retry → `retryCleanup(renderedOutcomeId, renderedRequestSeq)`. On `clean`: `signed_out`. HOST-3 adds `abandon` to `claimRetry`'s kinds.
9. **Seat client (TAW-9; gate HG13).** TAW-9's approved design maps lookup to `{ userId, accessToken, owner }` and checks only ownership at fetch. Required TAW-9 contract update (implemented with TAW-9, O-10): lookup through `sessionOf(handle)`, and at **send, lookup and every resend** check `isOwner(handle) && sessionStatus(handle) === 'ok'`. A fixed bearer read before a persist failure is then refused for good, because the flag never clears. To be recorded on TAW-9 when HOST-3 opens.
10. **P3 note 5.** Re-check `finish()` if HOST-3 adds a publication path that can run during start-up.
11. **Non-ASCII sessions (A10).** Outside this card; covered by the owner's warning note on TAW-15.
12. **Inputs gated by TAW-63 and the TAW-9 update (O-24; gate 3 findings).** Each must be satisfied by those specs; they do not block TAW-59.
   - *HG33 — publish only for a saved session.* A derive or attempt commit publishes `ready_to_browse`/`needs_profile` only if, at publication, `isOwner(h)`, `sessionStatus(h) === 'ok'` and the derive invocation is still current — also after remount.
   - *HG34 — route every refusal by status.* At account-action boundaries, on success and on failure (including `session ended`, an aborted transport and status 0), check `sessionStatus(originalHandle)`; `'unpersisted'` routes to the provider's no-read `endSession`. TAW-9's seat action does the same when `sessionOf` returns `null`.
   - *HG35 — automatic checks stay silent.* A termination invocation records whether it serves a user's account action. Automatic triggers (`appActive`, an SDK event) that observe `unpersisted` change nothing while idle (O-11); only an account action calls `endSession`.
   - *HG36 — TAW-9 transport.* TAW-9's seat transport enforces `isOwner && sessionStatus === 'ok'` at its actual dispatch boundary on every send and resend, with a host-owned signal aborted on loss and `redirect: 'error'`, as §3.5.
   - *HG37 — derive budget and second-read outcomes.* One derive budget runs through the read, `endSession`, the `accounts` lookup and publication. When `endSession` returns `'live'` → re-derive; `transient` → `account_provision_error` + `offline`; `timeout` → `account_provision_error` + `failed`; `stale` → drop. Today a statusless `AuthUnknownError` maps to `offline` (`temporary` treats a missing status as temporary), so the `refused` change in item 5 also covers that case; HOST-3 records the full change for owner approval.
   - *HG42 — discard stays silent.* `transient` with `reason: 'discard'` keeps today's silent termination handling (no `offline` notice).
   - *HG21/HG47 — promotion identity test.* HOST-3 tests handle, façade and pending-work identity before and after promotion.
   - *HG31 exit.* The `account_provision_error` screen reached through a persistent `transient` offers sign-out, and TAW-9's run must accept it there (today TAW-9 guards on `ready_to_browse`) for a signed-in `current` owner; a held attempt is abandoned through HOST-3's attempt path. A user is never stuck while storage keeps failing.
   - *HG36 (gate 4) — seat abort on all three paths.* TAW-9's seat dispatch registers its host-owned controller with the host's in-flight registry (or an equivalent HOST-3 seam) so it is aborted synchronously on ownership loss, on a persist failure (ownership kept) and on disposal (which clears loss listeners before retiring); its native window is bound by O-23/R15 in TAW-9.
   - *HG60 — sign-out of a failed session.* Before `beginSignOut` invalidates the handle, check `sessionStatus(h)`; `'unpersisted'` routes to the no-read `endSession`. TAW-9 must not treat the SDK's local-only `{ error: null }` on a failed session as server confirmation.
   - *HG61 — background continuations stay silent.* An automatic derive or screen lookup already running when the latch is set keeps the existing display when it observes `unpersisted`, an abort or status 0; only account-action continuations end the session.
   - *HG62 — attempt entry.* Before minting the attempt handle, the attempt confirms the exchange's own save by a same-token readback and an unchanged storage-failure baseline (TAW-57 round-4 design 273–274).
   - *HG63 — marker before exchange.* An attempt writes a non-verified marker (and refuses on its failure or timeout) before the exchange stores credentials, so a restart cannot adopt an uncommitted attempt (TAW-57 round-4 design 270–274).
   - *HG64 — who owns a submitted end.* A submitted `endSession` is host-owned: once its check read concludes it commits regardless of the provider invocation; a remounted provider renders the committed snapshot.
   - *HG65 — keep the post-query check.* The derive keeps today's post-query session and access-token recheck within its budget, or HOST-3 records the change for approval.
   - *HG73 — idle end only for account actions.* An automatic termination that read `ended` while healthy passes `{ purpose: 'automatic' }`-equivalent provenance; if the latch is set before or during its confirming read, it does not end (the O-21 end is reserved for account actions), and automatic completions (including `timeout` and successful screen responses) recheck `sessionStatus(originalHandle)` before publishing anything. The host-side support is TAW-63's to specify; this card's `endSession` ends for any caller.
   - *HG74 — durable promotion before publication.* Before publishing `ready_to_browse` **or `needs_profile`** (gate 6), the attempt writes `verified-v1` and confirms it by a physical readback (TAW-57 round-4 design 276), with a defined disposition for a failed or pending commit.
   - *HG75 — local-only sign-out is unconfirmed.* TAW-9 records a confirmed verdict only after an observed server sign-out request; the SDK's local-only `{ error: null }` (no session key, zero transport) maps to unconfirmed.
   - *HG85 — origin-bound handles.* A protected action uses the handle of the render or read that produced the data it acts on (not the handle current at press time) and validates it at invocation, dispatch and result application, as TAW-9's seat contract does.
   - *HG86 — late exchange and abandonment, either order.* Best-effort local-scope admin revocation runs exactly once when both the exchange token and the abandonment are known — abandonment first (late exchange), or exchange first then abandonment (e.g. after a failed readback) (TAW-57 round-4 design 281–290).
   - *HG98 — what certifies a server sign-out.* TAW-9 defines which sign-out responses certify revocation or confirmed absence; the SDK's `{ error: null }` after a generic refusal (e.g. HTTP 403) is unconfirmed.
   - *HG99 — ordinary derive on triggers.* Owner events and a screen's `refresh()` keep today's re-derive (the `accounts` query), and a successful termination check flushes a deferred derive; a termination `session` result never skips it.
   - *HG100 — root cutoff.* HOST-3 replaces the root SDK subscription with `host.onOwnershipLost(() => clearPendingAttempts())`, asserted on an ordinary end and on an O-21 end (which emits no SDK sign-out event).
   - *HG101 — promotion write failures.* After the `verified-v1` write, whatever its verdict, an ordered physical readback decides; late completions are fenced to their attempt; Retry uses the same marker queue (TAW-57 round-4 design 276–280).
   - *HG39 — email.* The email hook applies `event.email`, never fields of `event.session`, and invalidates a read in flight on every email-bearing or clearing event.

## 4. Why a retired or replaced client cannot act for the owner (H2-AC1, H2-AC2)

- **Q1 Events.** A record's SDK events reach a host listener only through its bridge, and only while, at each invocation, the record is attached, not retired, token owner and not persist-failed (§3.4). A malformed session is never forwarded (`recheck` instead). Every ownership loss detaches or changes ownership synchronously (H2-AC1).
- **Q2 Ticker.** The ticker starts only by a reconcile that finds the record the active, non-failed token owner; all starts and stops are steps of one chain; retirement appends a stopping reconcile and `dispose()` (H2-AC1; §3.3). Work already in the SDK reaches only the dead view and a detached bridge.
- **Q3 Tokens at dispatch.** Every data-client request leaves through `dataFetch`, which accepts only a URL, a validated method and a string or empty body; re-checks, with no caller code after the last check, the bearer against the current token owner and its id, that the owner is not persist-failed, and the destination; refuses retries, redirects and destinations outside the REST base; and hands the transport a host-owned signal that every ownership loss, persist failure and disposal aborts synchronously, which Expo's fetch checks after its asynchronous preparation, before calling native code (X1). So no request through the stable data client is dispatched — handed over and past Expo's JavaScript check — with a token from a client that lost ownership or whose session failed to persist (H2-AC2, dispatch as defined by O-23; the native window is R15). Responses are not fenced (HOST-3, §3.8 item 4).
- **Q4 Session end.** `endSession` ends ownership only on the host's own conclusive read (on a record with a failed read, only with fresh raw evidence), or for a persist-failed owner without a read (O-21); always in a promise continuation, never inside a round. In order, it closes admission, queues the neutral marker write, retires, and cleans with HOST-1's verified cleanup. Across a restart, see R14.
- **Q5 Bounded results.** Every caller-visible result that §3.6 times is settled once by an absolute deadline on the injected clock, checked before acting. Physical work is not bounded: S2's per-request session read is intentionally untimed, R9 applies, and HOST-1's cleanup relies on the clock contract (§3.8).

## 5. Scope

- **Allowed paths (for TAW-59, to be fixed at its approval):**
  - New `apps/mobile/src/features/auth/host/{clients,data,session}.ts`.
  - Changes in `apps/mobile/src/features/auth/host/{index,state,views,startup,signOut}.ts`, limited to §3.8's table.
  - New `apps/mobile/src/__tests__/auth/host/**` test files.
  - Additive options in the test helpers `apps/mobile/src/__tests__/auth/host/{testHost,harness}.ts`: `appState`, a `newAuthClient` wrapper, `dataUrl`, `publishableKey`, `fetch`. Every existing test case stays byte-identical.
- **No other file changes:** no app module, `lib/supabase.ts`, `secureStorage.ts`, `installGuard.ts`, `cleanup.ts`, `package.json`, or existing test case.
- **R-4 allowlist check (S4-22).** HOST-1's `noAppChange.test.ts` resolves literal imports under `src` outside `__tests__` and the host folder, forbids any that reach the host, and constrains the `installGuard.ts` suffix. HOST-2 adds no app import of the host and does not touch `installGuard.ts`. The candidate's diff must touch only the allowed paths (F2). The plan re-checks every "only these" rule against main at planning time.
- No network effect in the running app. No database, schema or privileged function.
- **Not in scope:** attempt clients, provider, call sites and switch-over (HOST-3); sign-out UI and run, seat-request protection (TAW-9).

## 6. Observable behaviour changes

None in the running app (H2-AC4): nothing in the app imports the host (F1). HOST-1-mode library differences are listed in §3.8; none changes an existing assertion. All HOST-2 behaviour becomes visible only through HOST-3, which carries split criterion H3-AC4 (A-AC6 in the split record), including O-21's "sign in again" and the derive change in §3.8 item 5.

## 7. Residuals

| Id | Trigger | Effect | Preventable here? |
|---|---|---|---|
| R13 | (O-19) During the SDK's initial-session read, `__loadSession` throws a non-`AuthError` (refresh answered 200 JSON `null`) | One unhandled rejection from the SDK's own task; no host state change. Same as today | Not through the SDK's public API |
| R6, R9, R12 | Carried from HOST-1 §7: power loss undoing a reported write or delete; a native operation that never settles; a marker misreported as missing (O-12) | As HOST-1 §7; a stalled read also stalls that data request and later storage operations | No |
| R14 | (O-20, widened by O-25, O-26, O-27) **General rule (O-27):** the app restarts before **all** of an end's marker write and deletes have landed — any mix of pending, failed or interrupted (e.g. the marker write fails and the process exits while a delete is still running, gate HG82) — and, if the marker still reads `verified-v1` (not `signed-out-v1`, which sends start-up down the cleanup path, gate HG106) and the bytes pass Shape, start-up may adopt them (gate HG109; initialization can still fail first) (adoption does not check that a refresh will succeed; an unexpired access token may be used at once, and a later refresh may or may not be accepted, gate HG97). Examples: (a) `endSession` concludes `ended` from a response the server did not mean as final, **and** the deletes fail, **and** the marker write fails, **and** the app restarts before a later cleanup verifies; or (b) after an O-21 end, the app restarts before the marker write and the deletes land (or after both fail) while the last committed bytes are still valid; or (c) (O-26) after any ordinary end, the app restarts before the queued marker write and deletes have run, and start-up adopts the stored bytes | The same user may be signed back in after the restart; no other identity | Only with a second durable fence, itself subject to the same storage failure |
| R15 | (O-23) An ownership loss, persist failure or disposal lands after Expo's fetch has passed its JavaScript abort check and called native `request.start`, but before the native task starts (iOS queues both start and cancel), or the native stack makes its own follow-up after the task started (e.g. OkHttp retrying a `503` with `Retry-After: 0`, gate HG84) | A request, or a native follow-up of it, may leave with the issuer's bearer just after the loss; its response is not applied (HOST-3 checks before applying). Cancelling a streaming body is best-effort | Only with a native transport change, outside this card |

O-21's "sign in again after a failed save" is an owner decision, not a residual. No host operation waits on a stalled auth grant beyond its deadline: every timed result settles at its deadline. S2's per-request token lookup is untimed (as today) and can wait on a stalled grant (R9).

## 8. Tests

Unit tests use the real HOST-1 host (`createAuthHost` in HOST-2 mode) with the **installed** `AuthClient` (`fetch` intercepted), the real `secureStorage` adapter over an inspectable map, the real marker over a mocked `File`, and a fake `AppStateSource`. Per O-22, from the next gate attempt test-setup details below are settled during implementation; the behaviour each case asserts is binding.

**Test protocol (S1-16, S1-17).**
- *Two clocks.* The injected harness clock drives HOST-1 deadlines and §3.6's timed operations. Jest modern fake timers drive the platform timers — the SDK's timers and `Date.now` **and the host's event drain** — with `doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick']`. A test states which clock each step advances.
- *Harness.* `createTestHost` gains `appState` and an optional `newAuthClient` wrapper that records every client; the adopted record is reached by a test-only accessor `__records()` from `clients.ts`. SDK internals are read through one narrow cast `sdkInternals(client)`. Queue state is observed through listener calls and `jest.getTimerCount()` (an enqueue arms one timer).
- *Unit seams.* Cases marked **(unit)** drive one module alone with a stub core: `clients.ts`, `data.ts` (`createData({ core, transport, publishableKey, dataUrl })`, exposing `issued` and `inflight`), or `session.ts`.
- *Session fixtures (gate HG14).* Every case starts by adopting a session **outside** the 90 s margin with AppState inactive, awaiting the bridge's `INITIAL_SESSION` with zero refresh requests, and only then moving the SDK (Jest) clock to the state the case needs (*expired*: past `expires_at`; *ticker*: 95 s before expiry) and installing faults. So the initial-session task never consumes a case's fault.
- *Rejections.* Jest runs with `waitForUnhandledRejections`; each case releases every hold and ends with one real event-loop turn. The R13 fixture runs in a standalone Node child (S1-39).

S1 tests (C = clients):
- **C1 Composition.** `appState` absent → `lifecycle` passed through; `onEvent` no-op; `sessionEventRev() === 0`. Both `appState` and `lifecycle` → `TypeError`, no listener, no core. HOST-2 mode: adoption attaches a bridge; `retired` disposes once. The full existing suite passes unchanged.
- **C2 AppState.** Payload mapping and `null`/`undefined` samples; synchronous replay wins over the sample; `addEventListener` throwing → counted, no ticker ever; `currentState` getter throwing after registration → `remove()` once, `appActive` false; **(gate HG17)** getter throwing **and** `remove()` throwing with the source keeping the callback, then the source delivers `'active'` → no `appActive` event, no ticker start. Disposal calls `remove()` once.
- **C3 Ticker reconcile (G21).** (a) start/no-op/stop; (b) `background → active → background` in one burst → no start; (c) a start gated in `_stopAutoRefresh` while the app backgrounds or the record retires → after the chain, both SDK handles null, `dispose()` last and once; (d) adopted while inactive → no start until active; (e)/(f) `startAutoRefresh` rejecting before or after installing the interval → `'uncertain'`, then normalized to one interval and at most one first-tick timeout.
- **C4 Ticker stops on every loss (H2-AC1).** Sign-out acceptance; `finishSignOut` during a gated start; `host.dispose()`; persist failure on a ticker save → ticker stopped, **snapshot unchanged, no host event** (O-11); a start-up client retired by `D_start` → never started, `dispose()` once.
- **C5 Retired tick isolation (S1-12).** (a) an owner tick's refresh held, owner retired, released → no adapter call, no delivery; (b) the main-key write gated before it reaches the view, owner retired, released → the SDK saved and notified, the adapter received nothing, no listener ran.
- **C6 Bridge delivery (H8, G26).** (a) `INITIAL_SESSION` not delivered; (b) one refresh → one `auth` `TOKEN_REFRESHED` with the owner's handle and the SDK's session object, delivered after the SDK resolved its deferral; (c) advancing the harness clock delivers nothing, advancing Jest timers delivers; (d) FIFO of two SDK events with **Jest timers held** (gate HG23); (e) **(gate HG8)** a refresh answered 200 with token fields and `expires_in` but no `user` → the SDK emits `TOKEN_REFRESHED`; the host delivers `{ kind: 'recheck' }`, never the malformed session, and `sessionEventRev` incremented on the SDK stack. (f) **(gate HG39)** a valid session whose `user.email` is a number → `auth` delivered with `email: null`.
- **C7 Revision (G69).** `sessionEventRev` differs by one immediately before/after the wrapped callback on the same stack; the callback returns `undefined` on every path.
- **C8 Detach, ownership and per-listener recheck.** Queued entry then sign-out or dispose → not delivered (disposal also cancels the armed drain); a listener that signs out stops delivery to the next; a retained callback after detach returns at step 2; a stale arm id returns at once.
- **C9 Persist failure fence (G19(a)).** With deliverable controls: (a) after a failed save, a later SDK event increments the revision and is not queued; (b) an entry queued (milestone: one armed timer), then the failure, then the drain → dropped.
- **C10 Listener isolation.** Throwing and rejecting listeners counted, others still served; `onEvent` refused under the guard and after disposal; snapshot semantics for listeners added or removed during an entry.
- **C11 appActive (S1-8).** One event per real activation; none for a reversed burst; only the last of two.
- **C12 Drain never inside host code.** Harness clock advanced inside a round delivers nothing; disposal deferred in a round commits before any drain; one drain at a time with nested activation ordering.
- **C13 No unhandled rejections** across C1–C12; R13 by the child process only.

S2 tests (D = data), HOST-2 mode, installed supabase-js, `deps.fetch` a recording transport double, a `WebSocket` stub, the S1 harness and the session fixtures. A module-level interceptor around `createClient` wraps the `accessToken` option and the realtime callback before the real SDK captures them.
- **D1 Construction.** `dataClient(null)` twice → same façade; `dataClient(h)` twice → same façade, different from `null`'s; frozen, exactly `from` and `rpc`, `'auth' in façade` false (gate HG23); missing `dataUrl`/`publishableKey` → `TypeError`; HOST-1 mode → `TypeError`. The raw client (through the interceptor) throws on any `auth` member read. Construction inside the margin makes zero session reads, refreshes, storage calls or events; realtime's callback returned `null`.
- **D2 Anonymous.** No owner → `from('t').select()` and `rpc('f')` carry the key as bearer; same in `startFailed` and `signingOut`.
- **D3 Owner.** Requests carry the owner's token; one `getSession` per execution; `issued` holds `{ id: owner.id }`.
- **D4 No retry (B1; gate HG16).** A GET answered 503 → one token read, one transport call; a rejected transport → one call, status 0. A builder assigned to a variable and then given `.retry(true)`, answered 503 → every re-send refused by `X-Retry-Count`, exactly one transport call; each extra token lookup was for the same owner, and after sign-out acceptance an extra lookup refuses before any read.
- **D5 Loss before issue.** The query's session read held; sign-out accepted; released → `session ended`, zero transport.
- **D6 Loss between issue and dispatch.** The `accessToken` wrapper gated after the real lookup; sign-out (variant: dispose) → refused, zero transport; `rpc` likewise.
- **D7 Persist failure.** (a) after a failed save, a builder → `session not persisted`, zero reads, zero transport; (b) a token issued before the failure, presented to `dataFetch` → `session ended`; (c) a `getSession` held across the failure → `session ended`.
- **D19 Canonical bearer and handle-bound key (gate HG53, HG54; recipe per HG77: whitespace cases use the installed React Native `Headers`; the missing-header case is injected after the SDK's authorization step or driven through the bound dispatch seam).** A session whose access token has trailing whitespace, or equals the publishable key → `bad token`, nothing issued, zero transport; an `Authorization` header with a trailing space or a different scheme casing → `bad authorization`. A `dataClient(h)` builder given `.setHeader('Authorization', 'Bearer <key>')`, or one with the header removed → `session ended`, zero transport; the same on `dataClient(null)` → dispatched.
- **D8 Bearer reuse (G10(b)).** **(unit)** two records holding the same access token, owner switched → the second's issue refused; the first's token refused at dispatch.
- **D9 Transport input.** A `Request` object → refused; unknown bearer, `Basic` scheme → refused; no `Authorization` → dispatched with the same checked `Headers`; a synchronous transport throw → rejection; an `''` token through the real SDK → no `Authorization`, dispatched; `redirect: 'error'` is forwarded.
- **D10 Guard and disposal.** Inside an ownership-loss listener, a Proxy trap during outcome validation and an injected-clock callback: `dataClient(null)` and `dataClient(h)` throw `host busy` with zero construction; `dataFetch` and `accessToken()` return **rejected promises** `host busy`, zero transport, zero reads (gate HG23). After disposal: every entry point refuses, a new `dataClient()` call throws, an old façade's requests are refused, `issued` and `inflight` are empty (unit).
- **D11 Shape.** A real `from('t').select()` builder executed while the refresh answers 200 without `user.id` → one refresh request, the token lookup refuses `no session`, zero REST transport, nothing issued (gate HG23).
- **D13 Arguments and supported surface.** Caller-defined method objects, non-string bodies, and getters/iterators/signals that sign out or dispose during preparation → refused, zero transport; `credentials` validated; the source check for `.retry(` remains as a lint aid.
- **D14 Handle binding (S2-8).** A façade from `dataClient(hA)` after A's sign-out → refused before any read; gated past lookup → refused at dispatch; `dataClient(null)` with an owner → key only; a caller-set user bearer on it → refused.
- **D15 Shared selector.** **(unit)** a stub core whose `tokenOwner()` is not `current` → issue and `isTokenOwner` agree.
- **D16 Abort at the transport boundary (gate HG1, O-23).** A transport double that, like Expo's fetch (X1), awaits one asynchronous preparation step, then checks `signal.aborted` and throws, else records a call to "native start". For each loss — sign-out acceptance, `endSession`, a persist failure on the owner, `host.dispose()` — made while the double is inside its preparation → zero submissions, and the controller was aborted inside the loss transition (synchronously). Control: no loss → one submission. An anonymous request is not registered and is not aborted by an owner's loss.
- **D17 Destination and transport capture (gate HG20, HG41).** For `dataClient(null)`, `dataClient(h)` and `host.dataFetch`: another origin, or the right origin outside the REST base → `wrong destination`, zero transport. A path-prefixed `dataUrl` (`https://x.example/base`) → REST base `https://x.example/base/rest/v1/`, accepted. A `deps.fetch` getter and a later `globalThis.fetch` replacement are not called after construction.
- **D18 Abort link after headers (gate HG15, O-23).** After the response resolves, the caller aborts → the host signal is aborted (the native body read's reaction is Expo's, best-effort, not asserted). A refusal after preparation removes the caller listener (gate HG40).
- **D20 Installed-SDK bearer reuse (G10(b), gate HG70, HG89).** Same-core fixture (gate HG96: the public API cannot adopt a second owner in one runtime): two real SDK records under one core and one `issued` map, the owner handed from the first to the second through an internal test seam → the second's issue refused, the first's token refused at dispatch, zero transport.
- **D12 No unhandled rejections** across D1–D20.

S3 tests (E = session), HOST-2 mode, installed SDK with intercepted auth fetch, S1/S2 harness and session fixtures. **(unit)** cases drive `session.ts` with a stub core.
- **E1 Classification.** **(gate HG80)** The fresh-evidence raw read throwing synchronously → one `transient`, no end (as its rejection variant). One case per row with a control: `persistFailed` at start → `unpersisted`, zero reads; flag set during a held read → `unpersisted`; refresh 200 JSON `null` awaited → `transient`; valid → `session`, email normalized; valid session while a concurrent removal is refused → `session`; the post-error re-read failing (expired, 400) → `transient`, removal suppressed; **(gate HG2, HG31)** then, within the SDK's 60 s cooldown, a second read returning the cached permanent error with no auth request: with the host's raw main-key read rejected → `transient`; with it resolving to the expired bytes → `ended`/`refused` (fresh evidence); with it holding a still-valid access token → `transient`; a later genuine absence on the same `readSuspect` record with storage healthy → `ended`/`absent`; a real discard → `transient`; expired + 503 with SDK backoff under 15 s host time → `transient`; expired + 400 → `ended`/`refused`; expired + non-JSON 401 (main-key delete rejected or not) → `ended`/`refused`; refresh 200 without `user.id` → `ended`/`absent`; genuine absence → `ended`/`absent`.
- **E2 Deadline and settlement (G73; gate HG6).** A held refresh → `timeout`; its release changes nothing for the caller and S1 delivers the SDK event. Harness timer delayed past the deadline while the read resolves `session` → `timeout`, settled once. `clock.now` or `setTimeout` throwing at start → `transient`, zero reads. `clock.now` throwing in a **continuation** → `transient`, settled once, handle cleared. `dispose()` inside a start clock call and inside a continuation's clock call → `stale`, zero further I/O, zero pending timers; **(gate HG30)** `dispose()` inside `clock.setTimeout` that still returns a handle → that handle is cleared; `dispose()` inside the settlement's `clearTimeout` → the caller gets `stale`. **(gate HG56)** `opts.deadline` `NaN` or `Infinity` → rejects `bad deadline`, zero I/O, also for a persist-failed owner's `endSession`; `clock.now` returning `NaN` at start or in a continuation → `transient`, zero SDK calls after it. **(gate HG55)** sign-out accepted while the fresh-evidence raw read is held → `stale`, the sign-out stands. **(gate HG29)** `opts.deadline` already passed, or reached between arming and submission → `timeout`, zero SDK calls. Ordinary completion → zero pending timers.
- **E3 Stale.** Sign-out accepted during a read → `stale`.
- **E4 sessionConfirmed (G69).** Unchanged revision → delivered once; an SDK event during the read → none; a persist failure after enqueue → dropped; first listener signs out → second gets nothing.
- **E5 sessionOf (A3).** Owner → fields; the returned token presented to `dataFetch` before any S2 issue → refused; a persist failure between read and continuation → `null`; ownership lost → `null`; `null` handle → `null`, zero reads; `sessionStatus` `'ok'`, then `'unpersisted'` after a failure, `'none'` after the end.
- **E6 endSession (G18, B5).** **(gate HG92)** The harness clock advanced past the deadline by the COMMIT END timer clear (a non-re-entrant clear that takes time, modelled by advancing between the clear and the final sample) → `timeout`, no end. **(gate HG93, HG104, HG107)** A subscriber posting a valid sign-out outcome during the end notification → the snapshot still selects the pending `ended` outcome (`checking`); when the request publishes `clean` → normal selection (the later outcome may win); when it publishes `incomplete` → the `ended` outcome stays dominant and its request is eligible for Retry. An older request completing `clean` while a Retry is pending → `canAdmit()` true, display `signed_out` (not `checking`), the Retry continues and its claim is released only when its own request publishes. **(gate HG71)** A snapshot subscriber (and, separately, an ownership-loss listener) that advances the harness clock past the deadline during the end notification → `'ended'`, `signedOut`, the session operation's timer gone (the HOST-1 cleanup timer the end armed is counted separately, gate HG89). **(gate HG72)** `opts` with a finite deadline mutated to `NaN` (or a getter changing it) after the call starts → the captured value is used; the getter is read once. Expired + 400 → the host's own read → `'ended'`; in the transition's snapshot `canAdmit()` false, `ownerHandle()` null, `signedOut`, outcome `ended` with a pending request, loss listener once, marker write queued, the owner's pending dispatches aborted; admission opens only after a clean. Valid session → `'live'`. `transient`/`stale`/`timeout` → nothing changed. After a failed main-key read on the record (`readSuspect`) and an expired + 400 with the host's raw read rejected → `transient`, nothing changed. **(gate HG28)** `endSession` called from a snapshot subscriber during a round, for a persist-failed owner → returns a promise; every later subscriber in that round still sees the round's snapshot and the record not retired; the end commits after the round.
- **E7 Token across endSession.** A data request issued before `endSession` and dispatched after it → refused.
- **E8 Failing cleanup and refused enqueue (B5).** A main-key delete rejecting → dominated `incomplete`; `retryCleanup(id, request.seq)` → clean → cleared, `canAdmit()` true. Deadline-timer arming throwing inside the end transition → `commitFallback` obligation; a later `postOutcome` does not reopen admission; Retry → clean.
- **E9 retryCleanup claims.** **(gate HG52)** After an end (no owner, `signedOut`) with a failed cleanup → `retryCleanup` accepted, runs, clean → obligation and `mustClean` cleared. Wrong kind, non-head ID, stale `requestSeq`, `pending` request → `null`, zero adapter calls. Two calls in one round with a deadline published in that round → one request. Deadline-published `incomplete` with the physical run held → Retry accepted behind it; the old request completes clean → cleared, the Retry still verifies.
- **E10 Persist failure stays silent (O-11).** Issue a bearer, queue a deliverable event, then fault the ticker save → no snapshot change, no host event, `readSession` → `unpersisted` with zero reads, `sessionStatus` `'unpersisted'`, the old bearer refused, zero auth requests started by the host afterwards (the ticker is stopped, no host read runs; the control has no SDK work holding the bytes). **(gate HG32)** A `getSession` whose main-key read is waiting in the adapter FIFO when the save fails → its read yields `null` to the SDK, the SDK starts no refresh, no adapter delete; HOST-1 mode with the same schedule → the bytes are returned as today.
- **E11 Next action ends a failed session (O-21).** From E10: `endSession(h)` → `'ended'` with **zero** session reads and zero auth requests; the E6 transition properties hold; the cleanup removes the stored keys; a following sign-in path is admitted only after a clean. Variant: the flag is set while `endSession`'s check read is held → released → `'ended'`. Non-ASCII user name (A10) → each save fails → the next action ends the session.
- **E12 Termination budget (gate HG11).** `readSession(h, 'termination')` returns `ended` with `deadline` D; `endSession(h, { deadline: D })` whose check read is held past D → `timeout`, nothing changed; a read result's `deadline` never exceeds 15 s from its start.
- **E15 Cold start after endSession (S3-3, S4-20).** Marker landed, cleanup failed → `signed-out-v1`, no adoption. Marker not landed, server still refuses → re-adopted, ended again, zero data requests. **R14 case (a):** marker not landed, the server now accepts → the same user is re-adopted (accepted residual). **R14 case (b), O-25 (gate HG38):** a save that rejected after committing, an O-21 end, and a restart before the marker write and deletes land → the same user is re-adopted from the committed bytes (accepted residual); with the marker landed → no adoption. **R14 case (c), O-26 (gate HG76):** an ordinary end, then a restart before either queued operation runs, no injected failure → re-adopted; a following host read observes the server's answer (refusal → ended again; acceptance → same user, accepted residual).
- **E16 Mode and channels (S3-9).** Every S3 method in HOST-1 mode, in a transition, with `inClock > 0`, in a round and after disposal behaves per the refusal table.
- **E14 No unhandled rejections** across E1–E12, E15, E16.
- **Recipe notes settled during implementation (O-22; gate 3 HG43, HG45–HG48).** E1 asserts which re-read faulted and that the cooldown call made no auth request but did re-read storage (HG43). D9's empty-token dispatch uses an overridden SDK callback; the host's own `''` rejection is a separate case; C2 states which party removes the subscription after a failed install; D10 passes an explicit handle or `null`; D11 moves into the refresh margin before expecting a grant (HG45). E8 targets the delete fault at the host cleanup request and E12 holds the second storage read (HG46). F4 uses a complete valid sign-out input and changes only its ID (HG47). The `.retry(` lint is scoped to PostgREST builder calls; D4 stays the transport assertion (HG48).
- **F1 No app wiring (H2-AC4).** `noAppChange.test.ts` passes unchanged; a scan of every `.ts/.tsx/.js/.jsx` file under `apps/mobile/src` outside `__tests__` and `features/auth/host` finds no import resolving into the host.
- **F2 Existing suites unchanged (H2-AC4).** In `apps/mobile`: `npx tsc --noEmit`; `npm test -- --waitForUnhandledRejections`; `npm run test:integration` against the local Supabase stack; a diff against main touching only §5's paths, `installGuard.ts` and `cleanup.ts` byte-identical, no existing test case changed.
- **F3 HOST-1-mode compatibility.** The HOST-1 host suite runs as-is; one case asserts the auth-client options equal HOST-1's exactly, in both modes.
- **F4 P3 fixes.** Reserved prefixes refused by `beginSignOut` and `postOutcome`. **Existing-kind check (gate HG18): (unit, core + `signOut.ts`)** a host outcome seeded through `core.post` under the non-reserved ID `'x'` with a live owner: `postOutcome({ id: 'x' })` throws on the caller's stack, also from a subscriber during a round; `beginSignOut({ id: 'x' })` returns `null`, owner unchanged; `beginSignOut({ id: 'run-1' })` succeeds. A rejected start-up classification promise → counted, removed, `restart()` works. Revocation client disposed once on every path.
- **F5 claimRetry binding.** **(unit, core)** live-state check during a round; a second claim → `false`; binding at attachment before the round is delivered, released by that request's deadline publication; unrelated publications leave it; an enqueue refusal releases it.

## 9. Findings and contract notes

| Item | Status here | Where |
|---|---|---|
| **Gate attempt 2 (HG1–HG24)** | Repair 1 (owner O-21, O-22): | |
| HG1 (P0) | Host-owned controller per user-bearer dispatch, aborted synchronously by every loss; transport contract verified for Expo fetch (X1; RN fetch unsupported, O-23); `redirect: 'error'` | §3.5, §4 Q3, D16 |
| HG2 (P0) | Recovery withdrawn (O-21); on a record with a failed main-key read, `ended` needs fresh raw evidence (repair 2), covering the SDK's cooldown-cached error | §3.6, E1, E6 |
| HG3, HG4, HG5, HG9, HG19 | **No longer apply**: recovery operation, chain fence (`P`/`I`, Rules 1–2), `authFetch` response observer and recovery flight withdrawn (O-21) | §1 O-21, §3.6 |
| HG6 | One idempotent settlement per timed operation; every continuation rechecks settlement around each clock call; continuation clock throw → `transient`; disposal → `stale` | §3.6, E2 |
| HG7 | Discard maps to `transient`; `ignored` removed from every public result; raw-read path withdrawn | §3.6, §3.7, E1 |
| HG8 | Bridge Shape-checks session-bearing events; malformed → `recheck` event, revision still incremented on the SDK stack | §3.4, C6(e) |
| HG10 | Clock contract stated (no `cleanup.ts` change); HOST-2's own timed operations tolerate clock faults | §2 A11, §3.8, §4 Q5 |
| HG11 | `deadline` on every `ReadResult`, `endSession(h, { deadline })`; termination invocation keys results and lock release; every result handled | §3.6, §3.8 item 6, E12 |
| HG12 | `ended` carries `cause`; derive disposition table with today's mapping; the `refused` change named for HOST-3's owner approval | §3.6, §3.8 item 5 |
| HG13 | Epochs withdrawn (the flag never clears); TAW-9 contract update: `isOwner && sessionStatus === 'ok'` at send, lookup, resend | §3.6, §3.8 item 9 |
| HG14 | Shared session fixture: adopt outside the margin with AppState inactive, await `INITIAL_SESSION`, then move the SDK clock and install faults | §8 protocol |
| HG15 | Caller abort linked for the whole response, body included | §3.5, D18 |
| HG16 | Safety rests on handle-bound lookup + `X-Retry-Count` refusal; source check is a lint aid; aliased-builder test | §3.5, D4 |
| HG17 | C2 getter-throw + `remove()`-throw + retained callback case | C2 |
| HG18 | F4 existing-kind case as a core + sign-out unit test seeded through `core.post` | F4 |
| HG20 | User bearers only to the data origin's `/rest/v1/`; transport read once at construction | §3.5, D17 |
| HG21 | Promotion keeps handle, bridge, chain and bindings | §3.8 item 2 |
| HG22 | Superseded payload/issuer wording removed with epochs and `failureRev` | §§3.4–3.5 |
| HG23 | C6(d) Jest timers; C9(b) armed-timer milestone; unit seams listed; D1/D10/D11 recipes aligned | §8 |
| HG24 | O-4 lists O-19–O-21; A2 cites `AuthProvider.tsx` 104; §6 names H3-AC4 | §1, §2, §6 |
| **Gate attempt 3 (HG25–HG51)** | Repair 2 (owner O-23–O-25): | |
| HG25 (P0), HG27 | Dispatch = hand-off past Expo's JavaScript abort check (O-23); native window and body cancel → residual R15 | §1, §3.5, §4 Q3, §7, D16, D18 |
| HG26 | React Native's fetch unsupported; production keeps `expo/fetch` | §1 O-23, §2 X1, §3.5, §3.8 item 1 |
| HG28 | `endSession` awaits once before acting; the end never runs inside the caller's round | §3.6, E6 |
| HG29 | Budget checked before any SDK I/O; an exhausted carried budget → `timeout`, no I/O | §3.6, E2 |
| HG30 | Late-returned timer handle cleared; settlement after disposal resolves `stale`; start-clock throw carries deadline 0 | §3.6, E2 |
| HG31 | `readSuspect` no longer vetoes for life: one raw main-key read gives fresh evidence; exit while storage fails handed to HOST-3 | §3.6, §3.8 item 12, E1 |
| HG32 | HOST-2-mode view fence: pending main-key reads of a failed owner return `null`; limit for work that already held the bytes stated | §3.6, §3.8 table, E10 |
| HG33–HG37, HG42, HG21 test | Recorded as required inputs for TAW-63 / TAW-9 (O-24) | §3.8 item 12 |
| HG38 | O-21 across restart covered by widened R14 (O-25); E15 case (b) | §3.6, §7, E15 |
| HG39 | `auth` payload carries a normalized `email` | §3.4, §3.7, C6(f) |
| HG40 | Caller listener detached on every refusal and transport rejection | §3.5, D18 |
| HG41 | REST base from supabase-js's URL rule, enforced for every binding | §3.5, D17 |
| HG43, HG45–HG48 | Recipe notes, settled during implementation (O-22) | §8 |
| HG44 | `readSession` performs no host end transition; §7 wording on untimed lookups; S16 reuse interval | §2 S16, §3.6, §7 |
| HG49, HG50 | O-2 row added; A8 lines; S13, T1a, P-1 citations; test ranges | §§1, 2, 10 |
| HG51 | O-1 reading stated; owner to confirm at approval | §1 |
| **Gate attempt 4 (HG52–HG70)** | Repair 3 (owner O-26): | |
| HG52 | `retryCleanup` is owner-independent | §3.6 table, E9 |
| HG53 | A handle-bound request must carry its owner's issued token; key or no `Authorization` refused | §3.5, D19 |
| HG54 (P0) | One canonical bearer form (token68, exact header value); the publishable key is never issued as a user token | §3.5, D19 |
| HG55 | Ownership and latch rechecked after the raw evidence read; end commits in that continuation | §3.6, E2 |
| HG56 | Non-finite `opts.deadline` refused; non-finite clock sample → `transient`, no I/O | §3.6, E2 |
| HG57 | Ordinary-end restart window → R14 case (c) (O-26) | §1, §7 |
| HG31, HG36, HG39, HG60–HG65 | Downstream inputs (O-24) | §3.8 item 12 |
| HG58, HG59 | Fallible configuration before AppState; subscription cleared before removal | §3.1, §3.2 |
| HG67–HG69, HG49 | Cooldown scope, E10 control, summary wording, URL polyfill wording, E14 range | §§2, 3.6, 3.8, 8, 9 |
| **Gate attempt 5 (HG71–HG81)** | Repair 4: | |
| HG71 | COMMIT END makes the timed operation inert before the transition | §3.6, E6 |
| HG72 | `opts.deadline` read once at entry into `carried` | §3.6, E6 |
| HG73–HG75 | Downstream inputs (O-24) | §3.8 item 12 |
| HG76, HG77 | Cold-start case (c) text and E15 case; D19 recipe | §3.6, §8 |
| HG78–HG81 | Caller-signal recheck after registration; rendered ID must be the head; raw-read `try/await`; seam-table order | §§3.5, 3.6, 3.8 |
| HG39, HG67–HG69 | Item 7 email rule; S16, A10, URL wording | §§2, 3.8 |
| **Gate attempt 6 (HG82–HG91)** | Repair 5 (owner O-27, O-28): | |
| HG71 | COMMIT END sets `settled` before any clock call | §3.6 |
| HG82 | R14 general rule (O-27) | §1, §7 |
| HG83 | Clock contract: no re-entry (O-28); `cleanup.ts` unchanged | §1, §2 A11, §3.8 |
| HG74, HG85, HG86 | Downstream inputs (O-24) | §3.8 item 12 |
| HG84 | No-resend claim limited to PostgREST; native follow-ups in R15 | §3.5 |
| HG87–HG91, HG67, HG80 | Deadline only on `ReadResult`; `abortIssuer` delegate; E6 timer note and D20; uppercase method; status labels; S15 wording; sync raw-read throw | §§2, 3.1, 3.5, 3.6, 8, 9 |
| HG40 | **Open, non-blocking** (O-22 threshold): a reused caller signal keeps one listener per successful request until it fires or is collected | §3.5 |
| **Gate attempt 7 (HG92–HG102)** | Repair 6 (owner O-29: narrow check): | |
| HG92 | Final clock sample after the timer clear, immediately before the transition | §3.6, E6 |
| HG93 | Pending end cleanup selected ahead of later outcomes until it publishes (`state.ts` selection) | §3.6, §3.8 table, E6 |
| HG94 | Clock contract: finite timestamps and delays (O-28) | §1 |
| HG86, HG98–HG101 | Downstream inputs (O-24) | §3.8 item 12 |
| HG84, HG87, HG95–HG97, HG102 | R15 native follow-ups; one no-read deadline rule; ticker recomputes `desired`; D20 fixture; R14 adoption wording; citations | §§2, 3.3, 3.6, 7, 8, 9 |
| **Narrow check, attempt 8 (HG103–HG107)** | Repair 7: | |
| HG103 | `selectOutcome()` removed from "Used unchanged"; the table row governs | §3.8 |
| HG104 | Pending preference only while `mustClean` is set, after the obligation-first branch; Retry claim stays bound | §3.6, §3.8 table, E6 |
| HG105–HG107 | Entry-only no-read deadline rule; R14 adoption conditions; E6 publication outcomes | §§3.6, 7, 8 |
| **Second narrow check, attempt 9 (HG108–HG109)** | Repair 8: | |
| HG108 | Display rule explicit: `checking` only while admission is blocked (`mustClean` or obligation) and the live request is pending; Retry only for a published `incomplete` with no claim; otherwise normal display | §3.6 |
| HG109 | R14 "may adopt" | §7 |
| HG66, HG70 | Non-blocking (O-22): Expo-wrapper boundary test with mocked `NativeRequest.start`, installed-SDK cross-record reuse and overdue-timer-with-latch cases added at implementation | §8 |
| G21 | Reconcile on a per-record chain; tri-state ticker normalized by the next reconcile | §3.3, C3 |
| G26 | Synchronous SDK callback; delivery on the platform macrotask, one drain at a time, rechecked per listener | §3.4, C6, C7, C12 |
| G64 | AppState installed with replay precedence and guarded sampling; disposal cleans up (attempt part: HOST-3) | §3.2, §3.4, C2, C8 |
| G69 | `sessionEventRev` incremented synchronously on the SDK's stack; `sessionConfirmed` | §3.4, §3.6, C7, E4 |
| G19(a) | Events during a persist failure dropped, queued ones fenced per listener; tokens refused for good; the next action ends the session (O-21) | §3.4, §3.6, C9, E10, E11 |
| G18 | SDK classifiers only; `ended` = no failed read in this call, fresh raw evidence on a `readSuspect` record, and no usable session; `endSession` re-checks itself, closes admission first, cleans with verified cleanup | §3.6, E1, E6, E8 |
| G73 (host side) | Absolute deadline on termination reads carried into `endSession`; triggers and lock release handed to HOST-3 | §3.6, §3.8 item 6, E2, E12 |
| G10(b) | First issuer wins; ids as tombstones; refusal at issue and at dispatch | §3.5, D8, D20 |
| B1 / G17 | `db.retry: false` plus `X-Retry-Count` refused at dispatch | §3.5, D4 |
| O-11 | No persist-failure event; flag, ticker stop, dispatch abort and event drop only | §1, §3.3, §3.4, C4, E10 |
| TAW-57 P3 ×6 | 2, 3, 4, 6 fixed; 1, 5 no change, with reasons | §3.8, F4 |
| Sprint findings S1-1–S1-48, S2-1–S2-38, S3-1–S3-49, S4-1–S4-41 | Closed in sprints S1–S4 (records in `.clh/evidence/TAW-62/`). The recovery items S3-15, S3-30–S3-32, S3-35, S3-43–S3-49, S4-7, S4-8, S4-28–S4-30, S4-41 are **withdrawn** with recovery (O-21) | as cited |

## 10. Contract conformance and criteria mapping

| Criterion / item | Section | Tests |
|---|---|---|
| **H2-AC1** Isolation (events and clients) | §§3.3, 3.4, 4 Q1–Q2 | C2–C5, C8, C9 |
| **H2-AC2** Token ownership at dispatch (responses: HOST-3, §3.8 item 4) | §§3.5, 3.6, 4 Q3 | D2–D20, E7 |
| **H2-AC3** Contract implemented and unit-tested against the installed SDK | §§3.4–3.6, 3.8 | C6–C13, D1–D20, E1–E12, E14–E16, F5; HOST-1 T7, T10, T12 |
| — H2 ownership: `ownerHandle`/`isOwner` (HOST-1), `accessToken` revalidation, `dataFetch` dispatch refusal and abort, `db.retry: false` | §§3.5, 3.8 | HOST-1 T7, T10, T12; D1–D20 |
| — H8 event bridge | §3.4 | C6–C13 |
| — A3 `sessionOf` | §3.6 | E5 |
| — G10(b) bearer uniqueness | §3.5 | D8, D20 |
| — session classification, end, cleanup Retry, persist failure (O-21) | §3.6 | E1–E12, E14–E16, F5 |
| **H2-AC4** No app behaviour change; existing tests unchanged | §§3.1, 3.8, 5, 6 | C1, E16, F1–F4 |
| TAW-57 P3 ×6 | §3.8 | F4 |
| R-4 allowlist check | §5 | F1, F2 |
