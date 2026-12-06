# TAW-57 (HOST-1) design: auth host core — start-up, stored session, cleanup, sign-out primitives

- Implementation card: **TAW-57 = HOST-1**, scope revision 3 (proposed 2026-12-06, TAW-57 split), `LANE: Critical — auth/session`. Acceptance criteria H1-AC1–H1-AC4 (Notion, read 2026-12-06; snapshot `.clh/evidence/TAW-61/criteria-TAW-57-rev3.md`).
- Authoring card: **TAW-61** (docs only, branch `spec/TAW-61`, local), scope revision 1 approved by the owner 2026-12-06T06:08Z. Claude authors, Codex gates.
- **Split.** Owner-approved split of the original TAW-57 (`.clh/evidence/TAW-58/split-drafts-TAW-57.md`, approved 2026-12-06): **HOST-1** (this card, TAW-57) builds the host core as library code; **HOST-2** (TAW-59) adds auth-client lifecycle (ticker, AppState, events), session reads, persist-failure handling and the stable data client; **HOST-3** (TAW-60) adds sign-in attempts and switches the app over. Nothing in this card is used by the running app (H1-AC4); the app behaves exactly as today until HOST-3.
- Base: `main` 82dfcfe. Packages (`apps/mobile/package-lock.json`): `@supabase/supabase-js` 2.118.0, `@supabase/auth-js` 2.118.0, `expo-secure-store` 58.0.2, `expo-file-system` 58.0.10, `expo-modules-core` as resolved. "SDK n" = line n of `@supabase/auth-js/dist/main/GoTrueClient.js`.
- **Consumer.** TAW-9 (logout) spec `docs/superpowers/specs/2026-12-03-TAW-9-design.md` and plan `docs/superpowers/plans/2026-12-05-TAW-9-logout.md` (on main). This card implements the host-contract items TAW-9 consumes from HOST-1 and changes none of them.
- **Provenance.** Derived from TAW-57 spec round 4 (`docs/superpowers/specs/2026-12-05-TAW-57-design.md` @ 9f192c0, blob 45a2f9d4, local branch `spec/TAW-58`), §§2, 3.1–3.6, 3.13–3.16, 4. Its gate history: TAW-58 attempts 1–5 (`docs/superpowers/gates/TAW-57-spec-gate.md` @ 13c9dbe; findings `.clh/evidence/TAW-58/spec-gate-{1..5}-last.md`, G1–G87), itself derived from TAW-9 spec rounds 1–11 (TAW-51, G1–G27) and the split record `.clh/evidence/TAW-51/split-drafts-TAW-9.md` (contract H1–H10, amendments A1–A7, Round 20, G10(b)). Usage: TAW-58 Codex 888,034; TAW-51 Codex 1,216,139, Fable 694,760.

## 1. Owner decisions in force

| Id | Decision |
|---|---|
| O-1 | Architecture **Option 1**: one standalone auth client per sign-in attempt or session; one stable data client (HOST-2). |
| O-2 | TAW-7's compensation is replaced by retire-and-clear (HOST-3 removes it; this card builds the clear). |
| O-3 | B2 (20 s start-up deadline + Retry) and B4 (malformed stored session cleared) accepted; U1 option (a): an existing `verified-v1` marker is trusted once. These behaviours are built and unit-tested here and become visible when HOST-3 wires the host. |
| O-4 | No residual accepted; no reduced guarantee adopted. |
| O-5 | Contract amendments approved 2026-12-05T15:48:27Z: A5 (extended), A6, A7, Round 20, G10(b) (G10(b) → HOST-2). |
| O-6 | `settleSignOut` (A1 second half) and a requester-owned `ResultTracker` (A2) are **not built**; the host keeps the result-ordering rule (§3.4). Outcome IDs and `postOutcome` are kept. |
| O-7 | Small single-purpose modules under `features/auth/host/`. |
| O-8, O-9, O-10, O-11 | Apply to HOST-2/HOST-3 (provider phase, commit marker, seat requests, idle persist failure). Nothing in this card depends on them. |
| S-1 | (2026-12-06) TAW-57 split into HOST-1/2/3; this card is library-only (H1-AC4). |
| O-12 | (Owner, 2026-12-06, TAW-61 gate finding G83: "Treat as fresh install") If at start-up the marker's text cannot be read **and** `exists` reports it missing, start-up treats it as a fresh install (§3.6 step 3). Neither platform's API certifies absence (§2 N3), so in a rare storage fault the stored login is cleared (the user signs in again) and a pending TAW-9 sign-out notice may not show. Accepted residual R12 (§7); nothing unsafe follows (storage is cleared; the marker is never adopted). |

## 2. Verified facts

SDK and packages:
- T3 `supabase-js` re-exports `@supabase/auth-js`. `AuthClient` (`GoTrueClient`) has `constructor(options)` with `url`, `headers`, `storageKey`, `storage`, `persistSession`, `autoRefreshToken`, `detectSessionInUrl`, `fetch`, `skipAutoInitialize` (GoTrueClient.d.ts 164). supabase-js builds its auth client with `url = <project>/auth/v1`, `headers = { Authorization: 'Bearer <key>', apikey: <key> }` (`supabase-js/dist/index.cjs` 837–860).
- T4 Public methods used here: `initialize()`, `signOut`, `getSession`, `admin.signOut(jwt, scope)`, `dispose()`.
- T5 Several auth clients on one storage key warn only when `window` and `document` exist (SDK 173; `lib/helpers.js` 51); React Native has no `document`.
- S0 With `skipAutoInitialize: true` the constructor (SDK 160–300) makes no storage call, timer or subscription; `BroadcastChannel` only when `isBrowser()` (SDK 270). The first storage read is at `initialize()` or the first public method that loads the session.
- S1 `signOut` awaits `initializePromise`, then `_signOut` (3417–3459): loads the session (2521), may refresh it (2540–2547), sends `admin.signOut(access_token, scope)`; `_removeSession` (4421–4438) awaits the main-key delete, then reads the code-verifier index before the auxiliary deletes; a rejecting delete rejects `signOut`.
- S4 `dispose()` removes the visibility callback, stops the ticker and clears subscribers (4630–4637); it cancels no request or storage operation already started.
- S5 With `autoRefreshToken: false`, `_recoverAndRefresh` does not refresh (4129) and `initialize` starts no ticker (4722–4729).
- S6 All in-memory refresh state belongs to one instance (4191–4215, 104–116).
- S7 `getSession()` reads storage on every call (2521).
- S10 On a permanent (non-retryable) refresh failure the SDK re-reads the main key and removes the session unless that re-read shows an access token that is still valid (4295–4317, "proactive-preserve"). A re-read answered `null` — including a view's `null` for a failed read — therefore leads to `_removeSession`. A session whose access token has actually expired is removed after a permanent failure.
- S12 `__loadSession` treats a falsy `expires_at` as not expired (2540–2547).

Native:
- N1 expo-secure-store 58.0.2: iOS delete throws unless every alias reports success or not-found (`ios/SecureStoreModule.swift` 43–58). Android delete removes the key from the SecureStore preferences and the legacy default preferences and throws unless both commits succeed (`SecureStoreModule.kt` 59–66, 248–258, 386–395). A resolved delete proves the legacy alias is gone; a null read alone does not.
- N2 expo-file-system 58.0.10: `File.write` and `File.text` are native `AsyncFunction`s that return promises. The write is not atomic (`ios/FileSystemFile.swift` 117) and is not fsynced.
- N3 `File.text()` throws on any read failure, including a missing file (iOS `FileSystemFile.swift` 159–162; Android `FileSystemFile.kt` 151–156); the error does not reliably distinguish the two. `File.exists` first checks the module's **path permission** and then asks the filesystem: iOS `checkPermission(.read)` then `FileManager.fileExists` (`FileSystemFile.swift` 35–43); Android `checkPermission(READ)` then `java.io.File.isFile()` (`FileSystemFile.kt` 37–42). The permission check is path-based and deterministic: paths inside the app's own document and cache directories always carry read and write permission (iOS `expo-modules-core/ios/FileSystemUtilities/FileSystemUtilities.swift`; Android `expo-modules-core/.../services/FilePermissionService.kt` 18–45, `filesDir`/`cacheDir`). The marker lives in `Paths.document`. So for the marker, `exists === true` proves the file exists, and `exists === false` means the filesystem did not report a regular file there: missing, a fault on the stat call, or on Android a canonicalization `IOException` that `getInternalPathPermissions` turns into "no permission" (`FilePermissionService.kt` 18–27). `exists === false` therefore never certifies absence; §3.6 acts on it only under owner decision O-12.

App (`apps/mobile/src`, main 82dfcfe):
- A3 `features/auth/secureStorage.ts`: one FIFO for every native call (20–27); accepts only `sb-…-auth-token` and its `-code-verifier`, `-flows-code-verifier`, `-user` keys (28–30); two banks of 128 chunk slots; a read of an unswept key sweeps both banks; `getItem` of a missing key resolves `null`; `removeItem` propagates native rejection (110–133). Invariant P: a resolved `removeItem` then a `getItem` resolving `null` proves no manifest or chunk of that key remains readable (12 tests in `__tests__/auth/secureStorage.test.ts`).
- A4 `features/auth/installGuard.ts` 1–19: exports `createInstallGuard` and `installGuard` (`isFreshInstall`, `markVerified`), used today by `AuthProvider`; `read()` = `file.exists ? file.text() : null`; `write()` does not await `File.write`.
- A5 Today no module other than `AuthProvider` and its tests imports `installGuard`.

## 3. Design

### 3.1 Units and the HOST-2/HOST-3 seams

New modules in `apps/mobile/src/features/auth/host/`, each tested alone:

| Module | Job | Contract |
|---|---|---|
| `state.ts` | Host record, synchronous transitions, transition guard, owner handles, ownership-loss hook, `snapshot`/`subscribe`, outcome channel, `canAdmit()` | H1, H2 (handles), H3, H6 |
| `views.ts` | Per-client storage view over the raw adapter: live/dead, failure counters, Shape, read-suspect removal guard | A-AC1 storage part |
| `cleanup.ts` | Serialized cleanup queue, verified four-key run, `D_clean`, result ordering, fallback run | H5, A4, A6 |
| `startup.ts` | Start-up decision, absolute deadline, generation, marker classification and normalization, restart | H1/A5, H10, Round 20, B2, B4, U1 |
| `signOut.ts` | `beginSignOut`, `failedSince`, `finishSignOut` (no UI) | H4, A1 first half, A6, Revision 19 |
| `index.ts` | `createAuthHost(deps)` | §3.12 |

`installGuard.ts` gains an **additive** export `createMarker(file)` and the production `marker` (§3.10). Its existing exports and behaviour are unchanged, because today's `AuthProvider` still uses them (A5); HOST-3 switches the provider over.

`createAuthHost(deps)` takes `{ newAuthClient, rawStorage, storageKey, marker, clock, lifecycle }`. Tests inject the installed `AuthClient` with intercepted `fetch`, the real `secureStorage` adapter over an inspectable map, the real marker queue over a mocked `File`, and a controllable clock. No production instance is exported in this card (H1-AC4); HOST-3 creates it.

**Seams for HOST-2/HOST-3** (defined here, used later; each has a no-op or minimal default so this card is complete on its own):
- `deps.lifecycle = { adopted(r), signOutAccepted(r), retired(r), persistFailed(r) }`, called synchronously inside the transitions and view callbacks named in §3.2–§3.8. HOST-1's default: `retired(r)` appends `r.client.dispose()` to the record's chain (caught); the others do nothing. HOST-2 replaces it with ticker reconcile, the event bridge (H8) and the persist-failure signal. **Hook failure (G103):** every lifecycle call is made inside its own `try/catch`; an exception is caught, counted in `host.lifecycleErrors` (readable by tests) and never aborts, reorders or skips any later step of the transition that called it: ownership-loss listeners still run, the guard is still cleared, subscribers are still notified, `beginSignOut` still returns its ticket and `finishSignOut` still submits its request. `retire(r)` therefore never throws.
- Record fields `persistFailed`, `failures.suppressedRemove` and the view's main-key write hook (§3.3) are maintained here; HOST-2 consumes them.
- `canAdmit()` (§3.2) is the HOST-1 half of H7; HOST-3's `beginAttempt` adds the attempt slot.
- Outcome kinds `abandon` and `ended` are part of the type; they are posted only by HOST-2/HOST-3 code. Cleanup Retry for them (`retryCleanup`) is HOST-2's.

### 3.2 Host state, ownership and the loss hook (H1, H2 handles, H3)

One host per `createAuthHost` call. Every transition is synchronous; no transition spans an await. Subscribers are notified once, after the whole transition.

- `state ∈ starting | startFailed | cleaning | signedOut | signingOut | attempt | signedIn` (H1). In this card no transition enters `attempt` (HOST-3).
- `current`: the adopted client record, or none. `leaving`: the record a sign-out is removing, or none.
- **Token owner** = `current` (HOST-3 adds the attempt client). `leaving` is never the token owner.
- **Handles.** A record receives a fresh opaque handle object when it becomes token owner (§3.6 hand-off). `ownerHandle()` returns the token owner's handle or null. `isOwner(h)` is true iff `h` is the token owner's handle and its record is not retired. Handles are never reused.
- **Transition guard and internal operations.** Every transition that ends a token owner runs in this order, synchronously: (1) set `inTransition`; while it is set every **public** operation is refused (public transitions return null or throw their definite refusal; queries answer from the updated state); the transition itself uses internal `_post(outcome)` and `_enqueue(tag)`, which bypass the guard; (2) install the new ownership: owner cleared, record moved to `leaving` or retired, handle invalidated, state changed, outcome posted, request enqueued if any; (3) call every `onOwnershipLost` listener with the old handle (`isOwner(old)` is already false; a throwing listener is caught and the rest still run); (4) clear the guard; (5) notify subscribers once.
- **Ownership losses in this card:** sign-out acceptance (§3.8). HOST-2 adds `sessionEnded`; HOST-3 adds the loss of a `provisioning`/`held` attempt client. **Start-up retirement** of a client that never reached hand-off is **not** an ownership loss: that client never became token owner, never received a handle, and never had its events or tokens exposed, so no listener runs (H3 interpretation, recorded in §9). Runtime disposal (`dispose()`) removes all listeners before retiring, so no listener runs.
- `snapshot()` → frozen `{ state, outcome, startupMarker }` (H1, A5; HOST-3 adds `attemptPhase`). It is replaced only by a transition, so identical calls between transitions return the same object. `subscribe(fn)` → unsubscribe. **Notification isolation (G97):** notification happens after the transition is committed and after any value the transition returns (such as a sign-out ticket) has been created; each subscriber is called in its own `try/catch`, a throwing subscriber is skipped and the rest still receive the same snapshot, and nothing a subscriber does can undo the transition or prevent the caller from receiving its return value.
- `canAdmit()` is true iff `state = signedOut`, no `current`, no `leaving`, no dominating `incomplete` outcome (§3.5), `mustNormalize` clear (§3.6) and not disposed. It is false in `signingOut` (H7).

### 3.3 Storage views

`newClient()` creates a record `{ id, client, view, retired: false, failures: { read: 0, shape: 0, write: 0, remove: 0, suppressedRemove: 0 }, readSuspect: false, persistFailed: false, chain }` and constructs `new AuthClient({ url, headers, storageKey, storage: view, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true })` (T3, S0, S5). Construction makes no storage call (S0). Views never reject.

| Call | Live view | Dead view |
|---|---|---|
| `getItem(k)` | Forwarded. Rejection → resolves `null`, `failures.read++`; if `k` is the main key, `readSuspect = true`. Adapter result `null` → resolves `null`, **no counter** (genuine absence, G84). For the main key, a non-null string must pass **Shape**; otherwise resolves `null`, `failures.shape++`. Auxiliary keys are returned as read. **Liveness recheck (G88):** when the adapter settles, the counters above are updated first (accounting is kept for every forwarded operation), and then, if the record was retired meanwhile, the view resolves `null` instead of the bytes. So no read forwarded before retirement hands stored data to the SDK after it. For the main key the view also records the last settled read's kind in `r.lastMain ∈ 'valid' | 'null' | 'failed' | 'shape'` (used by §3.6 step 4). | Resolves `null`; adapter untouched. |
| `setItem(k, v)` | Forwarded. Rejection → resolves, `failures.write++`; if `k` is the main key and the record is the token owner, then synchronously in the catch, in this order: `persistFailed = true`; `deps.lifecycle.persistFailed(r)` (G101; caught per §3.1); only then does the view's promise resolve to the SDK. | Resolves; adapter untouched. |
| `removeItem(k)` | If `readSuspect` and `k` is one of the four session keys: not forwarded, resolves, `failures.suppressedRemove++`. Otherwise forwarded; rejection → resolves, `failures.remove++`. | Resolves; adapter untouched. |

**Shape.** The main-key value is accepted iff it is JSON whose top level is an object with `access_token` a non-empty string, `refresh_token` a non-empty string, `expires_at` a finite number greater than 0 (S12), and `user` an object whose `id` is a non-empty string. Anything else — including the JSON text `null`, malformed JSON and wrong types — is a shape failure. A missing key (adapter `null`) is never a shape failure (G84).

**Read-suspect removal guard (G74).** Once a main-key read of a record has failed, `readSuspect` stays set **for the life of that record**; nothing clears it. While set, the view forwards no removal of the four session keys. So the SDK, which may decide to remove the session after the view answered a failed read with `null` (S10, S1), can never delete a stored session on the strength of a read that failed, at any point of `_removeSession` (main delete, verifier-index read, auxiliary deletes), however other reads interleave. Removal of a session that must go is always done by the host's verified cleanup after retirement (§3.4), which never goes through a view. `suppressedRemove` lets HOST-2 tell "the SDK wanted to remove" apart from a completed removal.

**Failure counters.** Counters never reset. The internal `failuresOf(r)` returns a copy; `changed(r, snap, op)` compares. A record's counters are read only for that record. Counters of a retired record stay readable for as long as anything holds the record (Revision 19).

**Retirement** `retire(r)`, synchronous and idempotent: the view becomes dead; `r` is removed from `current`/`leaving`; its handle stops satisfying `isOwner`; `deps.lifecycle.retired(r)` runs. Retirement cancels no native operation the view already forwarded; those keep their adapter FIFO slots (A3), ahead of anything enqueued later. **In-flight set (G100):** each view keeps the set of adapter promises it has forwarded and that have not settled yet (added when forwarded, removed when settled); `retire(r)` freezes a copy, `r.drain = allSettled(copy)`, which resolves exactly when everything `r` forwarded has settled.

### 3.4 Cleanup queue (H5, A4, A6)

**Queue.** The host keeps `tail: Promise<void>` (initially resolved) and `nextSeq`. Every cleanup — queued or fallback — becomes the new tail **synchronously** when it is created, so cleanups run one at a time in creation order and none can start from an earlier tail than one already handed out.

`host.cleanup(tag)` (public) and `_enqueue(tag)` (internal) create a request `{ seq, tag, result }` in this order (G91):
1. `seq` (allocated by the caller or `++nextSeq`);
2. **register** before submitting: create the request record (`seq`, `tag`, `outcomeId`, absolute `D_clean`), record it as its outcome's latest request (§3.5) and arm its deadline timer. If any of this throws, the partial registration is undone (timer cleared, map entries deleted; these steps do not throw) and the call throws: a **definite refusal**, nothing was submitted;
3. **submit**: `run = tail.then(physicalRun)`; `tail = run.then(noop, noop)`. These two statements cannot throw (`tail` is always a native promise), so every accepted request has a deadline and an outcome from the moment it can run.
A public `cleanup` therefore throws only before submission.

`tag = { kind: 'startup' | 'signout' | 'preclear' | 'abandon' | 'ended' | 'retry', run?, attempt? }`. In this card the public `host.cleanup` accepts only `kind: 'signout'` with a `run`, and only while `state = signingOut` and the sign-out ticket has been finished (§3.8; Revision 19); otherwise it throws synchronously before submission. `startup` requests are internal.

**Physical run.** `removeItem` on the raw adapter for `k`, `k-user`, `k-code-verifier`, `k-flows-code-verifier`, then `getItem` for each; every key is attempted. `clean` iff all four removals resolved and all four reads resolved `null`; otherwise `incomplete` (A4: over the app adapter this also certifies that no chunk slot of either bank remains for those keys, Invariant P; N1 covers the Android legacy alias). `result` settles only when the run has physically finished; no deadline settles it (A6). A native operation that never settles leaves `result` pending (R9).

**Host-owned deadline (G91).** `D_clean` = creation + 15 s **absolute**, per request, held in the request record (created before submission, §3.4 step 2, and for the fallback before its barrier). Publication paths, all applying the ordering rule below and each publishing a given request's deadline at most once:
- the request's own timer, armed at registration for exactly `D_clean` (`clock.setTimeout(…, D_clean - now)`); failure to arm it is a registration failure (definite refusal) on the normal path;
- **late completion:** when a completion is processed at `clock.now() ≥ D_clean` and its deadline has not been published, the deadline (`incomplete`) is published first in the same transition and the completion then replaces it; so a completion arriving between the cutoff and an overdue timer never suppresses the deadline;
- a **backstop ticker** armed once by `createAuthHost` (`clock.setInterval(tick, 250 ms)`; if it cannot be armed, `createAuthHost` throws and no host exists; `dispose()` clears it) publishes any deadline whose own timer could not be armed (only the fallback, whose arming failure is caught) within 250 ms of `D_clean`.
**Run binding.** A request's outcome binding is a plain field `outcomeId` (from `tag.run`, or the start-up outcome), set when the record is created; publication looks the outcome up through `head(outcomeId)` at publish time. There is no separate attachment step that can fail.

**Result ordering (H5, G5).** For the host's outcome view, `published` = the highest `seq` that has published a deadline or a completion. A completion of `n` publishes if `n > published`, or `n === published` and what was published for `n` was its own deadline (a completion **replaces its own deadline**). A deadline of `n` publishes `incomplete` only if `n > published`. Anything else is ignored, so an older completion never replaces a newer published result.

**Fallback run (A6, G62).** Used only by `finishSignOut` (§3.8) when the normal request is refused (step 2 throws) after its `seq` was allocated. Synchronously, before `finishSignOut` returns:
1. create the request record (`seq`, `tag`, `outcomeId = tag.run`, absolute `D_clean`; plain object creation), then a **barrier** `B` — a promise resolved only by the fallback itself — and set `prev = tail; tail = B` (plain assignments, cannot throw). From this moment every later request starts only after `B` resolves;
2. `result = prev.then(directRun)`, where `directRun` submits, one at a time in order, the same four `removeItem` and four `getItem` calls to the raw adapter, and keeps the promise of every call it has submitted;
3. `directRun` ends when **every call it submitted has settled**. Then `B` resolves and `result` resolves **`incomplete`**, whatever the calls observed (A6: an internal error never reports `clean`; a later `host.cleanup` can certify clean).
`directRun` starts only after `prev` **and** the leaving record's `drain` (§3.3, in-flight set) have settled, so the fallback itself certifies that every operation the leaving client forwarded has finished, independently of its own calls (G100). If a call cannot be submitted (a synchronous adapter throw, at the first call or after some were forwarded), `directRun` stops submitting, waits for every call it already submitted to settle, and then resolves `B` and `result` (`incomplete`). Drain is certified by `drain` in every case, so a one-shot submission failure never strands the queue: TAW-9 gets `incomplete` and its Retry (`host.cleanup`) runs next. A native operation that never settles still leaves `drain`, `B` and `result` pending (R9). The returned `result` is this one promise for the life of the request; it is never replaced. After step 1 the fallback records itself as its outcome's latest request and tries to arm its deadline timer (each caught); if arming fails, the backstop ticker publishes its deadline. Either way its `incomplete` reaches the run's outcome by `D_clean` (at most 250 ms late only when the timer could not be armed) while its physical `result` and the barrier stay pending until drain is certified (G91). Publication of the completion is also chained on `result` itself.

### 3.5 Outcome channel (H6)

```ts
type OutcomeInput = { id: string; kind: 'signout'; phase: string; [extra: string]: unknown };   // host.postOutcome
type Outcome = {
  id: string;
  kind: 'startup' | 'signout' | 'abandon' | 'ended';   // abandon/ended: HOST-2/HOST-3
  seq: number;                                          // posting order
  notice: Notice | null;                                // today's Notice values; 'signout': null
  canRetry: boolean;
  phase?: string;                                       // 'signout' only
  request?: { seq: number; tag: CleanupTag };           // latest cleanup attached
  result?: 'pending' | 'clean' | 'incomplete';          // published result of that request (§3.4)
  superseded?: true;                                    // replaced by a restart successor (§3.5 lineage, §3.6)
  data?: Record<string, unknown>;                       // 'signout': posted extra fields; 'startup': predecessor, startupMarker
};
```

`host.postOutcome(o)` accepts only `kind: 'signout'`; it stores `notice: null`, `canRetry: false`, `phase`, and the extra fields as `data`. Re-posting an existing `id` updates it in place and keeps its `seq` (A2). The host posts `startup` itself.

**Attachment and identity.** A request is attached to an outcome by `tag.run` (sign-out; the outcome with that ID) or by the internal transition that created it (start-up). Attaching sets `request` and `result: 'pending'`; publication (§3.4) sets `result`. A request attached to an outcome keeps that outcome's `id`, so TAW-9's old-runtime Retry (`host.cleanup({kind:'signout', run})`) updates the same run ID.

**Lineage (G77).** A start-up outcome created by `restart()` names its predecessor (`data.predecessor`), and the predecessor is marked `superseded`. `head(id)` follows successors from `id` to the one outcome in that chain that is not superseded. Every publication for a request attached to an outcome is applied to `head(attachedId)`, so a request created under a predecessor still reports to the visible successor.

**Cleanup obligation (H6, G77).** The host keeps one `obligation`: `{ seq, outcomeId } | null`, separate from any outcome's latest request. When a request publishes `incomplete` (deadline or completion) and its `seq` is ≥ `obligation.seq` (or there is none), `obligation = { seq, outcomeId: attachedId }`. When a request publishes `clean`, `obligation = null` if its `seq` is greater than `obligation.seq`, **or** its `seq` equals `obligation.seq` and the obligation was set by that same request's deadline (a clean completion replacing its own deadline, §3.4; G77). An older request's clean completion never clears it. Nothing else changes it: attaching a new request, a restart or a superseding outcome never clears it.

**Selection (H6).** `snapshot().outcome` is: (1) while `obligation` is set, `head(obligation.outcomeId)`, presented with `result: 'incomplete'` and, for host kinds, `notice: 'failed'`, `canRetry: true` (for `signout` the host sets only `result`, and TAW-9 renders it); (2) otherwise the newest-`seq` non-superseded outcome. The outcome's own `request`/`result` fields keep describing its latest attached request; the dominance shown to consumers comes only from `obligation`.

### 3.6 Start-up (H1/A5, B2, B4, U1, Round 20)

1. **`host.start()`**, once per host (later calls return null): `gen = ++startGen`; `state = starting`; posts the generation's start-up outcome `{ id, kind: 'startup', notice: null, canRetry: false, result: 'pending', data: {} }` with `_post` in the same transition (a subscriber sees its ID in the first snapshot); `D_start = clock.now() + 20 s` **absolute**. After every await below the continuation checks `!disposed`, `gen === startGen`, `state ∈ {starting, cleaning}` **and** `clock.now() < D_start`; if any fails it retires any client it created, enqueues nothing and publishes nothing (a result processed after its cutoff is refused even if the timer has not run yet; the timer then publishes `startFailed`).
2. **Marker classification.** `m = await marker.classify()` (§3.10) observed for `D_marker` (5 s from submission, inside `D_start`). **Marker cutoff (G90):** the continuation that receives the result also checks `clock.now() < D_marker`; a result processed at or after `D_marker` is treated exactly like "still pending at `D_marker`" (it is recorded, below, but authorizes nothing), even if the `D_marker` timer has not run yet. Results:
   - **`{ value }`** — the file's text was read;
   - **`{ absent }`** — `text()` failed **and** a subsequent `exists` on the same queue returned `false`;
   - **`{ unreadable }`** — `text()` failed and `exists` returned `true` or threw;
   - **still pending at `D_marker`**.
   **Pinning (G77, G94).** The host keeps one `pinned` classification for the runtime, which only ever moves **up** this order: `'unknown'` < `'absent'` < a non-run value < a TAW-9 run value. Once a run value is pinned it never changes, whatever later reads return (a failed normalization may have left `signed-out-v1` or torn bytes on disk). Every settled classification, including one whose generation is stale, updates `pinned` under this rule (recording is not publishing). **Only the current generation publishes** (G99): a classification that settles for a stale generation updates `pinned` privately and publishes nothing. Each generation, after its pre-wait (step 7) and its own classification and **before** any cleanup, normalization or adoption, compares `pinned` with the lineage head's `data.startupMarker`; if they differ, one transition sets `snapshot().startupMarker = pinned`, writes it into the head as `data.startupMarker`, and notifies. So a run value first read by a timed-out generation is published by the next one even when that generation reads the same bytes again. Later reads drive only the current start-up decision (step 3), never `data.startupMarker`. So a successful successor after a rejected rewrite that changed the bytes still exposes the original run value.
3. **Decision on the marker.**
   - **pending at `D_marker`**, or **`unreadable`** → `startFailed`, outcome `notice: 'failed'`, `canRetry: true`. **Storage and the marker are left intact** (no cleanup, no revocation, no write): a file that exists but cannot be read may hold a TAW-9 run value, and only a later successful read can recover its classification (G83). Retry (`restart()`) reclassifies.
   - **`{ value: 'verified-v1' }`** with `mustNormalize` clear → step 4.
   - **`{ value: v }`, `v` a TAW-9 run value** (`signed-out-unconfirmed-v1`, `signed-out-unconfirmed-reload-v1`, `signed-out-reload-v1`) → `mustNormalize = true` (Round 20); step 5.
   - **any other `{ value }`** (`signed-out-v1`, unrecognized bytes) → step 5, no marker write.
   - **`absent`** → treated as a fresh install (**O-12**): step 5, **no marker write**. The first launch completes with the file as it is; the marker is written for the first time by HOST-3's sign-in (its "not verified" write, before any credential is saved) or by TAW-9. If `exists` reported `false` because of a fault while the file really holds a value, the stored login is cleared (the user signs in again) and a run value's notice may not show (R12); start-up never overwrites the file, so a later start-up that reads it still classifies it.
   `mustNormalize` is a host field, set when any recorded classification is a run value, and cleared only by a successful normalization (step 5). While it is set, `canAdmit()` is false and a later `verified-v1` read cannot take step 4.
4. **Verified path (U1 (a)).** `p = await rawStorage.getItem(k)`:
   - rejected → `startFailed` + `failed` + Retry, **zero cleanup and zero revocation**; the session is kept (a transient I/O failure must not destroy a healthy session). Retry repeats the read.
   - `null` → step 5 with no snapshot (an interrupted earlier removal may have left auxiliary keys or chunks).
   - fails Shape → step 5 with `p` as the snapshot (B4).
   - valid → `s = newClient()`; take `snap = failuresOf(s)`; `res = await s.client.initialize()`; continuation checks (step 1). Then, in order: if `s` recorded a `read` failure since `snap` → retire `s`, `startFailed` + Retry, zero cleanup (as a rejected pre-read); else if it recorded a `shape` failure or a `remove` failure, or `s.lastMain === 'null'` (the main key vanished between pre-read and `initialize`, G89), or `s.lastMain` is not `'valid'` → retire `s`, step 5 with no snapshot; else if `res.error` → retire `s`, `startFailed` + Retry, zero cleanup. Only when `s.lastMain === 'valid'` (the SDK's own `initialize` read a Shape-valid session through the live view) and nothing failed does start-up reach the **hand-off**, one transition: `current = s`, fresh handle, `state = signedIn`, outcome `result: 'clean'`, `notice: null`, `deps.lifecycle.adopted(s)`. Start-up ends here; `D_start` no longer applies.
5. **Cleaning path.** `state = cleaning`; if no snapshot was taken, one raw `getItem(k)` for the revocation snapshot (a rejection only means no snapshot: cleanup is already decided). `req = _enqueue({ kind: 'startup' })` attached to the start-up outcome; a synchronous refusal gives this generation `startFailed` + `failed` + Retry at once (no unhandled rejection; Retry submits a fresh request). If the snapshot parses as JSON with a non-empty string `access_token`, send `admin.signOut(access_token, 'local')` through a throwaway `AuthClient` whose view is dead from construction (never initialized); best effort, not awaited, rejection caught (B6 style; no storage effect). Await `req.result` until `D_start`:
   - `incomplete` → `startFailed`, outcome `notice: 'failed'`, `canRetry: true`, `result: 'incomplete'` (dominates, §3.5).
   - `clean` and `mustNormalize` → **normalize**: `await marker.write('signed-out-v1')`, then `await marker.readAfterWrites()` must return exactly `signed-out-v1`, each observed until `D_start`. Success → `mustNormalize = false`, `signedOut`, outcome `result: 'clean'`, `notice: null`. Rejection, timeout or mismatch → `startFailed` + `failed` + Retry; `mustNormalize` stays set.
   - `clean` otherwise → `signedOut`, outcome `result: 'clean'`, `notice: null`.
6. **Deadline.** If `D_start` passes before the hand-off or step 5's decision: retire any start-up client; `state = startFailed`; outcome `notice: 'failed'`, `canRetry: true`. A cleanup already enqueued keeps running and publishes to the outcome under §3.4.
7. **`host.restart()`** from `startFailed` only (else null), single-flight (a call while one restart is still in its pre-wait joins it): in one transition `gen = ++startGen`, `state = starting`, fresh `D_start`, and a **successor** start-up outcome is posted (§3.5): `{ id: new, kind: 'startup', notice: null, canRetry: false, data: { predecessor: oldId, startupMarker: old.data.startupMarker } }`; the predecessor is marked `superseded`. Through the lineage rule (§3.5) every later publication of a request attached to the predecessor applies to the successor, and an `obligation` naming the predecessor resolves to the successor: an outstanding `incomplete` stays dominant under the successor's ID until a later cleanup publishes `clean`, including when the predecessor's request publishes `incomplete` only during the successor's pre-wait, and including after the successor attaches its own request (attachment never clears the obligation). A retained callback for the old ID matches no visible outcome (G77). The restart then awaits `marker.idle()` and the cleanup queue's current tail (every physical operation already submitted, including a classification that missed `D_marker`, has settled and been recorded), inside `D_start`, and repeats steps 2–6 for the new generation. If the successor fails at any step, it is published as `startFailed` under the successor ID, still dominated by any obligation. `mustNormalize` is never cleared by a re-read.
8. No auth client initializes before the decision, and construction touches no storage (S0), so no SDK start-up work can act on a session that must be cleared.

TAW-9 derives L4/L5 from `data.startupMarker` of the successful start-up outcome (following `data.predecessor` across restarts). A later cold start from `signed-out-v1` shows plain Welcome (Round 20).

### 3.7 Deadlines (H10, HOST-1 part)

| Deadline | Value | Bounds | On expiry |
|---|---|---|---|
| `D_start` | 20 s absolute from `start()`/`restart()` | `starting`, `cleaning`, normalization | `startFailed` + `failed` + Retry (B2) |
| `D_marker` | 5 s from enqueue, inside `D_start` | start-up classification | still pending → `startFailed` + Retry, storage and marker intact |
| `D_clean` | 15 s from creation, per request | each request's published result | `incomplete` published (§3.4) |

The attempt and derive deadlines are HOST-3's; TAW-9 owns `D_sdk` and `D_total`.

### 3.8 Sign-out primitives (H4, A1 first half, A6, Revision 19) — no UI

- **`host.beginSignOut(initialOutcome)`**, synchronous. Precondition: `state = signedIn`, `current` set, no attempt, not in a transition, not disposed; `initialOutcome` valid `postOutcome` input. Otherwise null, nothing changes. One transition in the §3.2 order: guard; `leaving = current`, `current = none`, `state = signingOut`, handle invalidated; `deps.lifecycle.signOutAccepted(leaving)` (HOST-2: stop the ticker, detach events); the view stays **live** so the SDK `signOut` can work; `_post(initialOutcome)`; ownership-loss listeners; guard cleared; one notification. Returns an **opaque ticket** (G92): a frozen object `{ client: leaving.client, snapshot: <frozen copy of failuresOf(leaving)> }`. The host keeps the record and its own baseline copy in a private `WeakMap` keyed by the ticket object; nothing reachable from the ticket can change the baseline or the record. `client` is exposed because TAW-9 calls its `signOut` (TAW-9 plan Task 0.3, H4); `snapshot` is informational only.
- **`host.failedSince(ticket, op)`**, `op ∈ read | shape | write | remove`: whether `op` failed on the ticket's record since the **host-held** baseline. A ticket the host did not issue throws `TypeError('unknown ticket')` (a programming error, never a silent "no failure"). Readable before and after retirement and after physical drain.
- **`host.finishSignOut(ticket, tag)`**, never throws (A6); accepted once per issued ticket (a second call returns the first request; an unknown ticket returns a request whose `result` resolves `incomplete` at once and which submits nothing). `seq = ++nextSeq` first; then retire `leaving` (never throws, §3.1 hook failure); then `_enqueue` with that `seq`; if it refuses (§3.4 step 2), the fallback run (§3.4) with the same `seq`. The returned `{ seq, tag, result }` always has a numeric `seq`. Its `result` settles only after every adapter operation the leaving client forwarded before retirement has settled (they precede it in the adapter FIFO) and the cleanup has physically run. The result publishes to the run's outcome (§3.5). The host **stays in `signingOut`** (A5); TAW-9 reloads the runtime.
- **`host.cleanup(tag)` in `signingOut`** after `finishSignOut`: a distinct storage-only request with its own `seq` and physical result, queued behind the finish request (or its fallback) (§3.4). Sign-in stays closed (`canAdmit()` false).

### 3.9 Runtime disposal (test seam)

`host.dispose()`: synchronously sets `disposed`; removes every subscriber and ownership-loss listener; clears the deadline ticker; retires every live record; bumps `startGen`. Every host continuation checks `!disposed` first and makes no further host or adapter call when it fails. Native work already submitted is not cancelled: forwarded adapter operations, queued cleanups and marker operations still settle, and their promises (`marker.idle()`, a request's `result`) still resolve. Every public operation on a disposed host returns null or refuses.

### 3.10 Marker queue (H9, A5, A7)

`installGuard.ts` adds `createMarker(getFile)` and `marker = createMarker(async () => { const { File, Paths } = await import('expo-file-system'); return new File(Paths.document, 'install-session-guard'); })`. **Lazy native access (G93):** creating `marker` at module load constructs no `File` and touches no native module, so importing `installGuard.ts` (as `app/_layout.tsx` does today) behaves exactly as before; `getFile` runs inside the first queued operation, and its failure fails only that operation (a `write` rejects with `submitted: false`; `readAfterWrites` rejects with `absent-or-unreadable`; `classify` **fulfils** `{ unreadable: true }`), and the next operation calls `getFile` again. The marker is one FIFO of native file operations:
- `write(value): Promise<void>` awaits `File.write` (N2). A native rejection rejects it with `submitted: true` (the file may have changed); a synchronous throw while preparing the native call rejects it with `submitted: false`. The queue continues after any rejection.
- `queueWrite(value): void` is `write` with its rejection observed internally.
- `readAfterWrites(): Promise<string>` takes its place on the FIFO, after every earlier operation settled, and returns `await file.text()`; if `text()` throws it **rejects** with `{ code: 'absent-or-unreadable' }` (A7, unchanged for TAW-9; it never returns `null` and never answers from a cache).
- `classify(): Promise<{ value } | { absent: true } | { unreadable: true }>` takes one FIFO place and **never rejects** (G96): `getFile()`; `text()`; on success `{ value }`; if `text()` throws it reads `exists` in the same queued step: `false` → `{ absent: true }`; `true` or a throw → `{ unreadable: true }` (N3). If `getFile()` fails or anything else in the step throws, it fulfils `{ unreadable: true }`. Used only by start-up.
- `idle(): Promise<void>` resolves when every operation submitted so far has settled.
- `known(): 'verified' | 'notVerified' | 'unknown'`: `verified` after a fulfilled `verified-v1` write or a classification `{ value: 'verified-v1' }`; `notVerified` after a fulfilled write of any other value or a classification with any other value; `unknown` while a write is pending, after a rejected write, or after an `absent`/`unreadable` classification or a rejected read.
- No deadline inside the queue: a caller's timeout never releases or skips an in-flight operation.

Values: `verified-v1`; `signed-out-v1` (neutral); TAW-9 run values `signed-out-unconfirmed-v1`, `signed-out-unconfirmed-reload-v1`, `signed-out-reload-v1`. **Restart rule:** a stored session is adopted only if the file reads exactly `verified-v1`, `mustNormalize` is clear, and the stored value passes Shape. A resolved write means the native API returned, not an fsync (R6).

### 3.11 Lifecycle (this card)

| State | Storage access | Late work that can finish, and why it is harmless | Reached by |
|---|---|---|---|
| `starting` | start-up client during `initialize` only | a retired start-up client's `initialize`: dead view, stale generation | `start()`, `restart()` |
| `startFailed` | none | pending classification or cleanup I/O, awaited by `restart()` | §3.6 |
| `cleaning` | raw cleanup only | the throwaway revocation (dead view, no storage effect) | §3.6 step 5 |
| `signedOut` | none | retired clients' work reaches dead views | §3.6 |
| `signedIn` | `current` (live view) | — | hand-off |
| `signingOut` | `leaving` view live until `finishSignOut` | the leaving client's `signOut` (live until retirement, then dead) | `beginSignOut` |

### 3.12 Public API of this card

`createAuthHost(deps)` → `{ start, restart, snapshot, subscribe, ownerHandle, isOwner, onOwnershipLost, canAdmit, postOutcome, cleanup, beginSignOut, failedSince, finishSignOut, dispose }`; `marker` and `createMarker` from `installGuard.ts`. HOST-2 adds `sessionOf`, `accessToken`, `dataFetch`, `sessionEnded`, `retryCleanup`, events; HOST-3 adds attempts and wires the production instance. Not built (O-6): `settleSignOut`, a requester-owned `ResultTracker`.

## 4. Why a retired client cannot affect stored data (H1-AC1)

- **P1** Every SDK storage operation of a client goes through its own view (S6, §3.3). The client is built with no storage call (S0). From `retire(r)` its view is dead: nothing it does later reaches the adapter, and a read it forwarded earlier returns `null` to it if it settles after retirement (G88).
- **P2** What `r` forwarded before retirement precedes, in the adapter FIFO (A3), any cleanup created after retirement; its writes settle before the cleanup deletes and verifies (§3.4, §3.8).
- **P3** Cleanups run strictly in creation order, including the fallback (§3.4), so a later cleanup never interleaves with an earlier one.
- **P4** While a record is read-suspect its view forwards no session-key removal, so a failed read can never lead the SDK to delete a stored session (§3.3).
- **P5** No elapsed-time, JWT-lifetime or SDK-internal timing assumption is used. A native operation that never settles blocks its queue and every requester reaches its host deadline (R9).

## 5. Scope

- **Allowed paths (proposed for TAW-57 scope revision 3):** `apps/mobile/src/features/auth/host/{state,views,cleanup,startup,signOut,index}.ts` (new); `apps/mobile/src/features/auth/installGuard.ts` (additive exports only); new `apps/mobile/src/__tests__/auth/host/**`; `apps/mobile/src/__tests__/auth/installGuard.test.ts` (new cases only).
- No other app file changes. No network effect except the best-effort `admin.signOut` of a start-up leftover, which runs only in tests in this card. No database, schema or privileged function; least-privilege check not applicable.
- **Not in scope:** client lifecycle, events, session reads, persist-failure handling, data client (HOST-2); attempts, provider, call sites, removal of TAW-7 compensation, existing-test changes (HOST-3); sign-out UI and run (TAW-9).

## 6. Observable behaviour changes

None in the running app (H1-AC4): no app module imports the new code, and `installGuard.ts`'s existing exports are unchanged. B2, B4 and U1 (a) are implemented and unit-tested here; they become visible in HOST-3, which carries A-AC6.

## 7. Residuals (O-4: none accepted, except R12 accepted by the owner as O-12)

| Id | Trigger | Effect | Preventable here? |
|---|---|---|---|
| R6 | Power loss undoes a write or delete reported complete | Unknown | Not from JavaScript |
| R9 | A native secure-storage or marker-file operation never settles | Nothing clears or normalizes until restart; every requester reaches its deadline; Retry stays available or busy (TAW-9 stays busy while its drain is pending) | No |
| R12 | (Accepted by the owner, O-12) Marker text unreadable **and** reported missing while the file exists (storage fault) | Treated as a fresh install: stored login cleared, user signs in again; a pending TAW-9 sign-out notice (L4/L5) may not show | No: neither platform's API certifies absence (§2 N3) |

## 8. Tests

Unit tests use the real host modules, views, cleanup queue and marker queue, the real `secureStorage` adapter over an inspectable raw map (with injectable native rejections and holds), the **installed** `AuthClient` with `fetch` intercepted, a mocked expo-file-system `File`, and a controllable clock. "Clean" means no raw key with the session prefix. The runner fails on any unhandled rejection (T17).

- **T1 Views.** **G101:** a rejected main-key `setItem` on the token owner → `persistFailed` set, then `lifecycle.persistFailed(r)` called, then the SDK's write promise resolves (call order asserted); a throwing `persistFailed` hook is counted and the write still resolves. Live forward; dead views never touch the adapter; rejections resolve and count per record and operation; a retired record's counters stay readable. **G88:** a main-key `getItem` forwarded while live and held across `retire` → the SDK receives `null`, the read is still counted (a rejection still increments `read`). **G84:** main-key adapter `null` → `null`, no counter; JSON text `null`, malformed bytes, wrong types → `shape++`; read rejection → `read++` and `readSuspect`. Through the installed SDK: `signOut` on a record whose storage holds no session → that record's `shape` and `read` counters unchanged (TAW-9's L5 "no stored session" case).
- **T2 Shape.** Rejected at the view and at the start-up pre-read: not JSON; `expires_at` 0, negative, non-finite; `refresh_token` null or empty; missing `user`; `user.id` empty or non-string. Each → cleaning path (B4).
- **T3 Cleanup run (A4).** Four keys removed and read back; orphan chunks in both banks end clean; an Android-style delete rejection followed by a `null` read → `incomplete`; a write forwarded before retirement settles before the cleanup's deletes and is removed; a public `cleanup` refused outside `signingOut`/before `finishSignOut` submits nothing. **G91:** deadline-timer arming or outcome attachment throwing → synchronous refusal, no adapter call, no request left registered; every accepted request with a held physical operation publishes `incomplete` at `D_clean`.
- **T4 Isolation (H1-AC1), installed SDK, operations held on c1 and released after c1 was retired and a cleanup completed clean, with a different session then written to storage through the raw adapter:** (a) **retired write guard (G102):** store empty; `c1.refreshSession({ refresh_token })` with the token response held; retire c1; release → the installed SDK calls `setItem` on c1's dead view (asserted on the view) and the adapter receives nothing; (b) a refresh with a permanent failure; (c) `_removeSession` from a late `signOut`; In each, the later stored session is byte-identical afterwards and the adapter received no call from c1 after retirement. **(d) Held forwarded read (G88, G95), separate schedule:** c1's `getSession` storage read is forwarded and held in the native mock; c1 is retired; a cleanup is created → it is still waiting (the held read owns an earlier FIFO slot); the read is released → the installed SDK's `getSession` returns no session; then the cleanup runs and verifies clean.
- **T5 Ordering (H5, G5, G77).** Cleanup 1 times out, cleanup 2 times out, 1 completes clean → still `incomplete`; 2 completes clean → `clean`; a completion replaces its own deadline — through `snapshot()` and `canAdmit()`: a start-up cleanup whose deadline published `incomplete` then completes clean before `D_start` → obligation cleared, `signedOut`, `canAdmit()` true; an older request's clean completion after a newer deadline → obligation kept, `canAdmit()` false; a deadline of `n` after `n+1` completed is ignored; requests run strictly in creation order.
- **T6 Read-suspect guard (G74, G98).** Installed SDK, session with a still-valid access token inside the refresh margin, `refreshSession()` answered with a permanent error, and the fault injected on the SDK's **post-refresh re-read** (S10) → the refresh request was sent, the view answered that re-read `null`, the SDK attempted `_removeSession`, and the removal was suppressed (`suppressedRemove > 0`); the stored session is unchanged. With reads succeeding between the main delete and the auxiliary deletes of `_removeSession` (an SDK read and a direct `getSession` on the same client) → still no removal forwarded. Control: a session whose access token has **actually expired**, permanent refresh error, no read fault → the SDK's removal is forwarded and the keys are removed.
- **T7 Start-up.** Adoption: `verified-v1` + valid session → hand-off, handle issued, `lifecycle.adopted` once (U1). Rejected verified pre-read → `startFailed`, zero cleanup, zero revocation; Retry with a valid read → adopted. A read failure during the start-up client's `initialize` → `startFailed`, zero cleanup. Bytes changed to malformed between pre-read and `initialize` → cleaning path. **G89:** main key deleted between the pre-read and `initialize` (installed SDK `initialize` resolves with no session) → no handle issued, `ownerHandle()` null, cleaning path verifies all four keys, `signedOut`. **G90:** a classification result delivered after 5 s while the `D_marker` timer is delayed → treated as pending: `startFailed`, nothing enqueued, no adoption; the value is recorded and Retry uses it. `verified-v1` + empty main key with auxiliary residue → all four keys verified, `signedOut`; residue whose removal fails → `startFailed` + Retry, outcome `incomplete`. Non-verified value with a leftover session → one revocation request, no refresh. Classification pending at `D_marker` → `startFailed`, storage and marker intact; it later returns `verified-v1` → Retry adopts; it later returns a run value → recorded, Retry cleans and normalizes. **G83:** `text()` rejects and `exists` is true (unreadable) with a run value on disk → `startFailed`, no cleanup, no marker write, the bytes unchanged; Retry with the read succeeding → cleaning, normalization, outcome carries the run value. `text()` rejects and `exists` false (fresh install, O-12) → cleanup, `signedOut`, **no marker write**, `startupMarker: 'absent'`, `canAdmit()` true. Normalization: each run value → cleanup, rewrite, verified read-back, `canAdmit()` true; **G99:** generation A's classification held past `D_marker` → `startFailed`; Retry starts B while A's read is still held; A's read then returns a run value (recorded privately, nothing published by A); B's own read returns the same bytes → B publishes the run value to its outcome and `snapshot()` before its cleanup is enqueued. **G94:** a rewrite rejected after changing the bytes to `signed-out-v1` → `startFailed`; Retry reads `signed-out-v1`, cleans and normalizes → the successful successor's `data.startupMarker` and `snapshot().startupMarker` are still the original run value; rewrite rejected after changing bytes, rewrite timing out, read-back mismatch → `startFailed`, `canAdmit()` false, Retry waits for the in-flight write and redoes cleanup and normalization; once `mustNormalize` is set a later `verified-v1` read takes the cleaning path. `initialize()` stalling → `startFailed` at `D_start`, late completion ignored. A result processed after `D_start` while the timer is delayed → refused, then `startFailed`. Start-up `_enqueue` refusing synchronously → `startFailed` at once, no unhandled rejection, Retry submits a fresh request. No storage call between `new AuthClient` and `initialize()`. Pinning: a subscriber sees the outcome ID in the first snapshot and `data.startupMarker` before the cleanup is enqueued.
- **T8 Restart lineage and obligation (G77), through a subscriber.** (a) A start-up cleanup publishes `incomplete` (A dominates) → `restart()` → B dominates with `data.predecessor = A` and `incomplete`; A superseded; B fails before enqueueing (classification pending) → B shown `startFailed`, `failed` + Retry; a retained callback holding A's ID matches no visible outcome. (b) A's cleanup is still running when `startFailed` is reached by `D_start`; `restart()` → B; A's request then publishes `incomplete` during B's pre-wait → B (not A) dominates with `incomplete`; B then fails → still `incomplete` under B. (c) B attaches its own request while the obligation is set → the snapshot still shows B with `incomplete` until B's request publishes `clean`. (d) A second restart → C with `predecessor = B`; C's cleanup clean → obligation cleared, `signedOut`, C clean, the original run value still in `data.startupMarker`.
- **T9 Marker queue (A7).** Through `createMarker` with a mocked `File`: writes run in FIFO order and are awaited; a held write delays `readAfterWrites` and `classify`; a write rejected after changing bytes → the queue continues and the read returns the bytes on disk; `readAfterWrites` rejects with `absent-or-unreadable` when `text()` throws and never returns `null`; `classify` returns `absent`/`unreadable` per `exists`, and `unreadable` when `exists` throws; synchronous native-call failure → `submitted: false`; a caller's timeout does not release the in-flight write; `known()` transitions; `idle()` waits for every submitted op. **G93:** importing `installGuard.ts` (and creating `marker`) calls neither `import('expo-file-system')` nor `new File`; the first operation does; a `getFile` failure fails that operation per §3.10 and the next operation retries `getFile`. **G96:** through start-up with the lazy factory failing on the first `classify` → `classify` fulfils `unreadable`, `startFailed`, storage and marker untouched, no unhandled rejection; the queue continues; Retry with the factory working classifies normally. The existing `installGuard.test.ts` cases pass unchanged.
- **T10 Ownership-loss hook (H3).** On sign-out acceptance: fires synchronously, once, after the ownership change and before subscribers; inside it `isOwner(old)` is false and a re-entrant `beginSignOut`, `postOutcome` and `cleanup` are refused; a throwing listener does not stop the transition or the other listeners; the single notification sees the posted outcome. **G97:** a subscriber that throws during the `beginSignOut` notification → the other subscribers still receive the snapshot, `beginSignOut` returns a usable ticket, and `finishSignOut(ticket, …)` completes. **G87:** start-up retirement before hand-off (deadline, generation change, `initialize` read failure) → `ownerHandle()` stayed null throughout, no handle was ever issued for that client, no listener ran.
- **T11 Disposal.** `dispose()` removes subscribers and listeners; pending start-up continuations publish nothing and make no adapter call; a forwarded write held across `dispose()` still settles and resolves `marker.idle()` and a request `result`.
- **T12 Sign-out primitives (H4, A6, Revision 19).** `beginSignOut` refused outside `signedIn` and during a transition; accepted: `signingOut`, owner null, `canAdmit()` false, `signOutAccepted` called, outcome posted, one notification. `failedSince(ticket, 'read' | 'shape')` reports failures during the SDK `signOut` and stays readable after retirement and drain. `finishSignOut` twice → one request; its result waits for a held write forwarded before retirement; host stays `signingOut`. **G92:** the ticket is frozen and exposes only `client` and a frozen `snapshot`; mutating or replacing `ticket.snapshot` (in a non-strict copy) does not change `failedSince`; a forged ticket object → `failedSince` throws, `finishSignOut` returns an `incomplete` request that submitted nothing. **G62:** with `_enqueue` forced to throw: the request has a numeric `seq`; with an earlier cleanup still running, the fallback starts only after it; a `host.cleanup` submitted immediately after `finishSignOut` returns starts only after the fallback's run settled (no interleaving of their adapter calls); with every fallback delete and read succeeding the result is `incomplete`; **G91:** a request created between backstop ticks with its timer running on schedule → `incomplete` published exactly at `D_clean`; a completion processed after `D_clean` while the timer is overdue → the deadline is published first and the completion then replaces it; with registration failing (`_enqueue` refusal) and the fallback's timer arming also failing while a native call is held → `incomplete` reaches the run's outcome within 250 ms of `D_clean` while the physical `result` and the barrier stay pending until the held call and the fallback's calls settle; **G100:** the fallback's first submission throwing once, with the leaving client's forwarded operations already settled → `result` `incomplete`, barrier released, and a following `host.cleanup` (TAW-9 Retry) runs and verifies clean; **G103:** `signOutAccepted` throwing → the loss listeners still run, the guard is released, `beginSignOut` returns a usable ticket; `retired` throwing during `finishSignOut` → a request is still returned and runs; with the direct run's **first** submission throwing, the result and the queue barrier stay pending and a later request publishes `incomplete` at its deadline; with a submission throwing **after** one held call was forwarded and a later `host.cleanup` already created → the later request does not start until the held call settles, then the fallback resolves `incomplete` and the later request runs. A sign-out cleanup deadline followed by an old-runtime `host.cleanup({kind:'signout', run})` → the dominating outcome keeps the run's ID and the later clean result clears dominance.
- **T13 Admission predicate.** `canAdmit()` false in every state except `signedOut`; false with a dominating `incomplete` outcome or `mustNormalize`; true after a later clean result.
- **T14 No app change (H1-AC4).** The full existing suite passes unchanged; a source scan shows no app module outside `features/auth/host/` and the new `installGuard.ts` exports imports the host.
- **T17 No unhandled rejections** across T1–T14.

## 9. Findings and contract notes

| Item | Status here | Where |
|---|---|---|
| G62 | Fallback barrier installed as the queue tail before `finishSignOut` returns and kept until every submitted call settled; one stable `result`; always `incomplete` | §3.4, §3.8, T12 |
| G74 | Read-suspect guard is permanent for the record; no clearing path to race | §3.3, T6 |
| G77 | Host-level `obligation` separate from latest request; lineage routes predecessor publications to the visible successor; cleared by a clean completion that replaces its own deadline | §3.5, §3.6 step 7, T5, T8 |
| G83 | `unreadable` or pending → `startFailed`, marker and storage intact; `absent` → fresh install by owner decision O-12 (residual R12 accepted), no marker write | §1, §2 N3, §3.6 steps 2–3, §3.10, §7, T7 |
| G84 | Adapter `null` is genuine absence, not a shape failure | §3.3, T1 |
| G87 | Pre-hand-off retirement is not an ownership loss; tested as zero handles and no listener; the post-hand-off loss is sign-out acceptance | §3.2, T10 |
| G88 | View rechecks liveness when a forwarded read settles; counters kept | §3.3, §4, T1, T4 |
| G94 | `pinned` classification only moves up; a run value stays pinned across the lineage | §3.6 step 2, T7 |
| G99 | Stale generations record `pinned` privately; each generation publishes it before acting | §3.6 step 2, T7 |
| G100 | Leaving record's in-flight `drain` certifies drain for the fallback | §3.3, §3.4, T12 |
| G101 | `lifecycle.persistFailed(r)` seam, called after the flag and before the SDK's write resolves | §3.1, §3.3, T1 |
| G102 | T4(a) uses a refresh that reaches `setItem` on the dead view | T4 |
| G103 | Lifecycle hook exceptions caught; transitions, tickets and requests unaffected | §3.1, §3.8, T12 |
| G95 | T4(d) on its own schedule: cleanup waits behind the held read | T4 |
| G96 | `classify` never rejects; acquisition failure → `unreadable` | §3.10, T9 |
| G97 | Subscriber exceptions isolated; return values created before notification | §3.2, T10 |
| G98 | S10 qualified (proactive-preserve); T6 faults the post-refresh re-read; control uses an expired session | §2 S10, T6 |
| G89 | Hand-off requires a Shape-valid main-key read by `initialize` itself; vanished key → cleaning path | §3.6 step 4, T7 |
| G90 | Classification result checked against the `D_marker` cutoff, not only `D_start` | §3.6 step 2, T7 |
| G91 | Absolute per-request deadline: own timer, late-completion-first rule, backstop ticker; run binding is a plain field | §3.4, T3, T12 |
| G92 | Opaque frozen ticket; record and baseline private to the host | §3.8, T12 |
| G93 | Marker's native access deferred to the first queued operation | §3.10, T9 |
| G2, G3, G5, G27, G60, G61, G63, G70, G71, G76, G81 (start-up/cleanup parts) | Carried from round 4, resolved there | §3.3–§3.6, §3.10, T2, T5, T7, T9, T12 |
| G18, G19(a), G21, G26, G64, G69, G73, G10(b) | HOST-2 | — |
| G6, G11, G23, G24, G65, G66, G67 (attempt parts), G68, G72, G78, G79, G80, G82, G85, G86 | HOST-3 (G86 resolved by O-11) | — |
| G8, G10(a), G19(b), G22, G25 | TAW-9 | — |

**H3 interpretation (G87).** The split lists "start-up retirement" among ownership losses. In this design a start-up client becomes token owner only at the hand-off transition, which also ends start-up; every start-up retirement happens before that point, when no handle exists and nothing depends on the client, so it is not an ownership loss and the hook does not run. After hand-off the adopted client is `current` and its losses are the general ones (sign-out acceptance here; `sessionEnded` in HOST-2). TAW-9 relies only on the hook firing on every loss of a handle it could have observed, which holds.

## 10. Contract conformance and criteria mapping

| Contract item | Section | Test |
|---|---|---|
| H1 state, snapshot, subscribe; A5 `startupMarker` | §3.2, §3.6 | T7, T8, T12 |
| H2 `ownerHandle`, `isOwner` (rest HOST-2) | §3.2 | T7, T10, T12 |
| H3 ownership-loss hook | §3.2, §9 | T10 |
| H4 `beginSignOut(initialOutcome)`, `failedSince`, `finishSignOut`; A1 first half; A6 | §3.8 | T12 |
| H5 cleanup, `D_clean`, ordering; A4 | §3.4 | T3, T5, T12 |
| H6 outcome channel, IDs, `postOutcome`, precedence | §3.5 | T8, T12 |
| H7 (HOST-1 half: `canAdmit`) | §3.2 | T13 |
| H9 marker; A5 values, awaitable `write`; A7 `readAfterWrites` | §3.10 | T9 |
| H10 `D_start`, `D_marker`, `D_clean` | §3.7 | T5, T7 |
| Round 20 normalization | §3.6 | T7 |
| Revision 19 use after retirement | §3.3, §3.8 | T12 |
| A1 `settleSignOut`, A2 requester-owned `ResultTracker` | not built (O-6) | — |

| Criterion | Covered by |
|---|---|
| H1-AC1 Isolation (storage) | §3.3, §3.4, §4; T1, T3, T4, T6 |
| H1-AC2 Bounded and recoverable | §3.4, §3.6, §3.7; T5, T7, T8, T17 |
| H1-AC3 Contract implemented and unit-tested | §3.2–§3.10, §10; T1–T13 |
| H1-AC4 No app behaviour change | §3.1, §5, §6; T9 (existing cases), T14 |
