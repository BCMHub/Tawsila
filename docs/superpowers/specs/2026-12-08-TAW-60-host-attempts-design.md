# TAW-60 (HOST-3) design: sign-in attempts and app switch-over

- Implementation card: TAW-60 (lane Critical). Authoring card: TAW-63 (lane Standard). Gate key: TAW-60.
- Written against main `fd8a8e3`: HOST-1 (`docs/superpowers/specs/2026-12-06-TAW-57-host-core-design.md`) and HOST-2 (`docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md`) are merged. Source text: TAW-57 round 4 (`9f192c0`, `docs/superpowers/specs/2026-12-05-TAW-57-design.md`) §§3.9 (provider side), 3.10–3.12, 3.15, 5, 6, 8.
- **Status of this revision: sprint S1 draft** (attempt lifecycle on the host). §§3.10–3.13 and the S2/S3 rows of §§5–10 are placeholders for sprints S2 (provider, derive, remount, Retry wiring) and S3 (call sites, email hook, production wiring, scope, existing-test inventory).
- Line references are to main `fd8a8e3` unless stated. "SDK" is the installed `@supabase/auth-js` 2.118.0 (`apps/mobile/node_modules/@supabase/auth-js/dist/main/`).

## 1. Owner decisions in force

| Id | Decision |
|---|---|
| O-1 | Option 1: one standalone auth client per sign-in attempt or session; one stable data client (HOST-2). |
| O-2 | TAW-7's compensation is replaced by retire-and-clear; its product guarantees stay (H3-AC1). |
| O-3 | B1–B5 accepted, B6 information only, U1 (a): keep `verified-v1`. |
| O-8 | A Google sheet whose promise never settles keeps today's behaviour (provider stays `authenticating`, no host state held). Recovery is TAW-54. |
| O-9 | B7: the app opens once `verified-v1` is saved and read back; otherwise `account_provision_error` + `failed` + Retry. Read with O-36. |
| O-10 | Seat-request protection stays with TAW-9. |
| O-21 | A failed save ends the session at the next action (HOST-2). The record's `persistFailed` never clears. Read with O-35. |
| O-23–O-27 | HOST-2 residual decisions (R14, R15) carried unchanged. |
| O-34 | TAW-9's §3.8 item 9 and item 12 inputs (HG36 ×2, HG60, HG75, HG98, TAW-9's part of HG85) are a handoff to TAW-9's spec update, recorded on the TAW-9 card. This spec does not design them. |
| O-35 | Every provider or screen path that observes `unpersisted` or `session not persisted`, automatic or account action, calls `endSession(h)`; a remounted provider does so on mount. The host never signs out by itself; merged HOST-2 code is unchanged on this point. Replaces O-11's timing. |
| O-36 | B7 reads "shown until a Retry confirms it is saved": a failed or stalled `verified-v1` save shows `account_provision_error` + `failed` + Retry; Retry writes and reads back again; a late success is ignored. |
| O-37 | Provider mounted once (`app/_layout.tsx` 108). On remount, host-owned states render from the snapshot; owner states show `checking` and run a fresh derive that never publishes before the `verified-v1` readback. |
| O-38 | Email hook: drop the `sessionEventRev`/`sessionConfirmed` fences; keep `readRev`, the `isOwner(h)`/mounted check, clear on loss, `event.email` only. |
| O-39 | Sign-out from the storage-failure error screen (HG31 exit) moves to TAW-52. |
| O-40 | Only behaviour/safety findings against the H3 criteria block a gate; test choreography and wording settle during implementation. |
| O-42 | TAW-59 P3 notes 1, 2, 4 are hardening tasks in the plan, not spec design. |

## 2. Verified facts (S1)

- **F1** `state.ts` 11: `HostState` already contains `'attempt'`; nothing sets it today. `core.canAdmit()` (311–319) requires `state = signedOut`, no `current`/`leaving`, no obligation, no `mustClean`, no `mustNormalize`, not disposed.
- **F2** `state.ts` 285–297: `tokenOwner()` is `core.current` when live; `ownerHandle()`/`isOwner()` read it; handles are minted only by `makeOwner` (299–303).
- **F3** `views.ts` 153–163 `retire()`: marks retired, clears `current`/`leaving`/`provisional` when they hold the record, drops its handle, snapshots `drain` from in-flight storage operations, calls the `retired` hook. `retireLive()` (165–170) retires `provisional`, `current`, `leaving` on dispose (`index.ts` 79).
- **F4** `views.ts` 87–100 live `setItem`: a failed write always counts `failures.write`; it sets `persistFailed` (and calls the hook) **only if** the record is the token owner. `getItem` counts read/shape failures and sets `readSuspect` on a failed main-key read (57–85).
- **F5** `clients.ts` 183–186 `adopted(r)`: attaches the event bridge and reconciles the ticker. Events and the ticker exist only for a record that went through `adopted`.
- **F6** `session.ts` 264–280 `endOwner(record)`: under `core.endOwner`, sets `mustClean`, queues marker `signed-out-v1`, retires the record, sets `state = signedOut`, posts `ended:<seq>` and enqueues its cleanup (fallback on refusal). `endSession(h)` (299–322) ends whichever record is `tokenOwner()` for `h`, whatever `core.state` is.
- **F7** `state.ts` 451–462 `claimRetry`: accepts only an `ended` outcome with `obligation: 'incomplete'`, `result: 'incomplete'` and a matching request seq; the claim binds to the retry request's seq in `commitAttach` (549–551) and is released in `applyPublication` only when **that** seq publishes (562) or by `releaseRetryClaim` on refusal.
- **F8** `cleanup.ts`: `enqueue(tag, outcomeId)` (161–176) runs behind the queue tail without waiting for any record's in-flight storage; `reserve` + `runReserved(res, drain, …)` (178–207) waits for `prev` and the given `drain` before publishing; `fallback` (209–217) publishes `incomplete` at once. Attaching to an outcome ID that has no stored outcome is allowed (`installAttachment`, `state.ts` 533–541); the obligation then points to that ID.
- **F9** `installGuard.ts` 41–122 marker: one FIFO for `write`, `readAfterWrites`, `classify`; `queueWrite` swallows errors; `known()` is `'unknown'` while a write is pending.
- **F10** SDK `GoTrueClient.js` 1742–1776 `signInWithIdToken`: one `POST /token?grant_type=id_token`; on success `_saveSession` then `_notifyAllSubscribers('SIGNED_IN')`; resolves `{ data, error }`; throws only non-auth errors. It does not await `initializePromise`. `getSession()` (2415) reads the session from storage through the client's storage view.
- **F11** SDK `GoTrueAdminApi.js` 67–86 `admin.signOut(jwt, scope)`: one `POST /logout?scope=…` with the JWT; no storage access. `startup.ts` 357–374 already revokes through a dead client (`newDeadClient`, no storage) and disposes it.
- **F12** Today (`AuthProvider.tsx` 103, 225–250): provider sheet first, then exchange under a 15 s timer started after the sheet (`begin`); exchange error → `signed_out` + `offline`/`failed` (`temporary`: no status or ≥ 500 → `offline`); timeout before commit → `signed_out` + `provider_failed`; after commit → derive.

## 3. Design

### 3.1 Units and changes to merged code (S1)

New module `features/auth/host/attempt.ts` (attempt lifecycle), composed in `index.ts` in HOST-2 mode only (HOST-1 mode keeps no attempt API; nothing in the app uses HOST-1 mode after the switch-over). Changes to merged code, each required by this section:

| File | Change |
|---|---|
| `state.ts` | `core.attempt: AttemptSlot \| null` (§3.2); `Snapshot` gains `attempt: Readonly<{ id: string; phase: Phase; notice: Notice }> \| null`, built from the slot; `claimRetry` also accepts `kind: 'abandon'` (HOST-2 §3.8 item 8); the Retry-claim release rule (§3.7). |
| `views.ts` | `retire(core, r)`: if `core.attempt?.record === r`, clear the slot (`core.attempt = null`). `retireLive` also retires `core.attempt?.record`. An attempt timer still armed after the slot is gone finds no slot with its `id` and does nothing; the attempt module clears it whenever it ends the slot itself. |
| `index.ts` | compose `attempt.ts` after `session`; add its members to the frozen host (§3.12 lists them). |

Nothing else in HOST-1 or HOST-2 code changes in S1.

### 3.2 Attempt slot, phases and the snapshot

`AttemptSlot = { id, phase, record, deadline, timer, deriveSeq, derive, exchangeToken, abandoned, revoked, outcomeId, notice }`.

- `id`: `'attempt:' + n` (host counter). `outcomeId`: `'abandon:' + n`, reserved at admission (the `abandon:` prefix is refused for external outcome input, HOST-2 P3 note 2).
- `phase`: `preparing` → `exchanging` → `provisioning` → (`promoting` ↔ `held`). Only `preparing` and `exchanging` can abandon (§3.6). The attempt ends by abandonment, by promotion (§3.5), by its record's retirement (an `endSession` on the owner, or dispose), and in no other way.
- `record`: the attempt's own client record, `null` until §3.3 step 5. Before `provisioning` it is **not** the token owner (`core.current` stays `null`, no handle, no bridge, no ticker, F2, F5). From `provisioning` on it is `core.current` with a handle (§3.4).
- `core.state = 'attempt'` for the whole slot lifetime; the snapshot's `attempt` field exposes `{ id, phase, notice }` (`notice` is set only in `held`: `'failed'` or `'offline'`). Every slot change is one `core.commit`, so subscribers see each phase.

**Owner check.** `live(id, phase)` is true only if `!core.disposed`, `core.attempt?.id === id`, `core.attempt.phase === phase`, and, while `phase` is `preparing`, `exchanging` or `provisioning`, `clock.now() < slot.deadline` (G81: the admission deadline bounds initial work only). Every continuation re-checks it after each `await` and before each state change; a false check returns `'stale'` and changes nothing.

### 3.3 Admission and initial work (H7, G6, HG62, HG63)

The provider runs `providers.google()` first, as today; no host state exists while the sheet is open (O-8). Pre-admission failure: §3.6.

1. **Admission**, synchronous: `host.beginAttempt()` returns `null` (provider shows today's busy path) unless `core.canAdmit()` and the host is not in a transition, round or clock call. Otherwise one commit: slot `{ phase: 'preparing', deadline: now + 15 000, deriveSeq: 0 }`, `state = 'attempt'`; arm the attempt timer (§3.8). Returns `id`.
2. `host.exchange(id, { token, nonce })` → `Promise<{ kind: 'provisioning'; handle } | { kind: 'abandoned'; notice } | { kind: 'stale' }>` runs steps 3–7. It never rejects; an unexpected throw abandons with `failed`.
3. **Marker first (HG63).** If `marker.known() !== 'notVerified'`, `await marker.write('signed-out-v1')`. Rejection → abandon (`failed`). So a restart during or after the exchange takes the start-up cleaning path; no uncommitted attempt is ever adopted.
4. **Pre-clear (HOST-2 §3.8 item 3).** `req = queue.enqueue({ kind: 'preclear', attempt: id }, slot.outcomeId)`; it runs behind any pending cleanup (F8). Enqueue refusal, or a result other than `clean` → abandon (`failed`).
5. **Create.** `r = newRecord(...)`; set `slot.record = r` synchronously (dispose and abandonment now retire it); `live` check; `await r.client.initialize()`; `live` check.
6. **Exchange.** One commit: `phase = 'exchanging'`. `base = failuresOf(r)`. `p = r.client.signInWithIdToken({ provider: 'google', token, nonce })`. Attach once: `p.then(res => { if (res.data?.session) noteExchangeToken(slot, res.data.session.access_token) }, noop)` (§3.6). Await `p`:
   - `error` → abandon (`offline` if the error has no status or status ≥ 500, else `failed`; F12); thrown → abandon (`offline`); no session → abandon (`failed`).
7. **Readback and hand-off (HG62).** `s = await r.client.getSession()` (F10: reads storage through `r`'s view). Hand-off only if `live(id, 'exchanging')`, `s.data.session?.access_token === exchangeToken`, no error, and `changed(r, base, op)` is false for `read`, `shape`, `write` and `remove`. Otherwise abandon (`failed`). Hand-off is one `core.commit`: `phase = 'provisioning'`, `core.current = r`, `h = core.makeOwner(r)`, `core.callHook('adopted', r)` (bridge, ticker; HOST-2 §3.8 item 2). Return `{ kind: 'provisioning', handle: h }`.

After hand-off a failed save of `r` sets `persistFailed` (F4) and HOST-2's persist-failure handling applies; the provider then ends the session (O-35, §3.11).

### 3.4 Provisioning, derive fencing and hold (G23, B3)

The provider derives with `h` through HOST-2 (`readSession(h, 'derive')`, `dataClient(h)`); the attempt adds only fencing:

- `host.beginDerive(id)` → `{ seq, deadline } | null`: allowed in `provisioning` and `held` (`live`); increments `slot.deriveSeq`; `deadline = now + 15 000`, and in `provisioning` `min(deadline, slot.deadline)`. The phase does not change: a held Retry derive stays `held` with its own deadline (G81).
- `host.hold(id, seq, notice)`: if `seq === slot.deriveSeq` and the phase is `provisioning`, `promoting` or `held` → one commit: `phase = 'held'`, `slot.notice = notice` (`'failed'` or `'offline'`), `deriveSeq += 1`. Else no-op. The provider calls it when a derive ends in `account_provision_error` (row error, read error, timeout).
- `held` keeps `r` as token owner: Retry starts a new derive (`beginDerive`); the marker stays `signed-out-v1`, so a restart in `held` cleans storage and the user signs in again (B3).
- A stale derive (its `seq` no longer equals `slot.deriveSeq`) changes nothing: it never promotes, holds or abandons.
- In `provisioning`/`promoting`/`held` nothing abandons. The attempt ends by promotion, or by `endSession(h)` (O-35 or a `ended` read), which retires `r` and so clears the slot (§3.1, F6).

### 3.5 Promotion (G66, HG74, HG101, B7 as O-36)

`host.promote(id, seq)` → `Promise<'committed' | 'failed' | 'stale'>`, called by the provider when a live derive reaches `ready_to_browse` or `needs_profile`, **before** publishing it (HG33, HG74):

1. Synchronously: requires `seq === slot.deriveSeq`, phase `provisioning` or `held`, `isOwner(h)`, `sessionStatus(h) === 'ok'`; else `'stale'`. One commit: `phase = 'promoting'`. The derive's deadline (from `beginDerive`) bounds the rest.
2. `await marker.write('verified-v1')` (verdict ignored), then `bytes = await marker.readAfterWrites()` — the same FIFO, so the read sees the write's physical result (HG101).
3. At settlement, or at the derive deadline, whichever first (timer through `callClock`; the later one is inert):
   - still `live(id, 'promoting')`, `seq === slot.deriveSeq`, `sessionStatus(h) === 'ok'`, before the deadline, and `bytes === 'verified-v1'` → one commit: `state = 'signedIn'`, `core.attempt = null` (clear the timer), `core.current` and its handle, bridge, ticker and data bindings **unchanged** (no new handle, no second `adopted` call; HOST-2 HG21). Return `'committed'`; only now may the provider publish the route.
   - slot no longer this attempt or `seq` changed → `'stale'` (nothing changes; a late write is ignored, O-36).
   - otherwise (write or read rejected, other bytes, deadline) → `hold(id, seq, 'failed')`; return `'failed'`. The user sees `account_provision_error` + `failed` + Retry; Retry derives again and promotes again.
4. A late `verified-v1` that lands after `'failed'` changes nothing in this process. A restart follows the disk (H3-AC1, B3): `verified-v1` adopts the user's own saved session; anything else cleans.

There is no `committing`, `commitFailed` or `commitRev` state: the attempt is not `signedIn` until the marker is confirmed.

### 3.6 Abandonment and revocation (G24, B6, HG86, G78)

`abandon(id, notice)` — internal, and `host.abandon(id, notice)` for the provider (unmount or revision change while `preparing`/`exchanging`, notice `null`). Allowed only in `preparing` or `exchanging` (any `live` deadline state, including at or after the deadline: the timer's own abandon is authorized, G81). Idempotent: one transition, later calls no-op.

One `core.commit`:
1. `slot.abandoned = true`; if `slot.record`, `retire(core, r)` (no ownership loss: `r` was never owner).
2. `core.attempt = null` (timer cleared), `state = 'signedOut'`.
3. `seq = ++core.nextSeq`; `core.post({ id: slot.outcomeId, kind: 'abandon', seq, notice, canRetry: false })`.
4. Cleanup: `res = queue.reserve({ kind: 'abandon', attempt: id }, slot.outcomeId)`; `queue.runReserved(res, r?.drain ?? null, noop)`; on throw `queue.fallback(res, r?.drain ?? null, noop)` (as HOST-1's sign-out run; the cleanup waits for `r`'s in-flight storage, F8).
5. If `slot.exchangeToken` is set, revoke (below).

**Revocation, either order (HG86).** `noteExchangeToken(slot, t)` sets `slot.exchangeToken = t` and revokes if `slot.abandoned`. Revocation runs at most once per slot (`slot.revoked`): a dead client (`newDeadClient`, no storage, F11) sends `admin.signOut(t, 'local')`; every error is caught; the dead client is disposed in `finally`. It has no storage effect and does not wait for anything. A hand-off attempt never revokes.

**Pre-admission failure (G78).** `host.noteSignInFailure(notice)`: allowed only while `state === 'signedOut'` and not in a transition; posts `{ id: 'abandon:' + n, kind: 'abandon', seq, notice, canRetry: false, result: 'clean' }` with no request. It supersedes an earlier outcome as the newest (a dominating obligation keeps precedence, F7/`selectOutcome`). The provider calls it for `cancelled`, `unavailable`, `offline`, `provider_failed` from the sheet.

**Late continuations.** After abandonment a late `initialize`, exchange or readback fails `live` and stops; it cannot claim the slot, change a phase or enqueue. The retired record's view ignores later writes (`views.ts` 88) and delivers no events (never adopted). A hung `p` holds nothing: the next admission does not wait for it; its later session is revoked by the rule above.

### 3.7 Cleanup outcomes and the Retry claim (G65 host side, TAW-59 final review finding 3)

- An abandonment's cleanup is attached to `abandon:<n>`; a pre-clear request is attached to the same ID before the outcome exists (F8). A pre-clear `incomplete` always abandons, whose own cleanup (higher seq) then decides the obligation.
- `claimRetry` accepts `kind ∈ { ended, abandon }` with the same other conditions; `retryCleanup` is unchanged.
- **Release rule (finding 3).** `applyPublication(seq, …)` releases a bound claim when `seq >= retryClaim.seq` (today: only `===`). A publication at or above the claimed seq means the claimed request can no longer publish first (`canPublish`, `state.ts` 556–559), so the claim cannot be honoured; keeping it would block every later Retry. Safety: a claim is taken only against the live selection (F7), so releasing it cannot allow a second Retry on a superseded outcome. Reachability: in HOST-3 a higher seq can publish while a claim is held only if a new cleanup is enqueued meanwhile; admission is closed while an obligation exists (F1) and `endSession` needs an owner, so no HOST-3 path creates it today. The rule makes the claim safe if one is added later.

### 3.8 Deadlines (attempt part of H10)

| Deadline | Value | Bounds | On expiry |
|---|---|---|---|
| attempt deadline | 15 s from admission | `preparing`, `exchanging`, `provisioning` | `preparing`/`exchanging` → abandon (`provider_failed`, F12); `provisioning` → `hold(id, slot.deriveSeq, 'failed')` |
| derive deadline | 15 s from `beginDerive` (capped by the attempt deadline in `provisioning`) | a derive in `provisioning`/`held`, and its promotion | derive: the provider's `account_provision_error` mapping (S2); promotion: `failed` → `held` |
| Google sheet | none | before admission | none (O-8, TAW-54) |

The attempt timer is armed through `core.callClock` at admission and cleared when the slot ends. It never fires a transition inside a round: its callback checks `core.inRound()` and defers (`core.defer`).

### 3.9 Disposal

`dispose()` retires the attempt record through `retireLive` (§3.1), which clears the slot; the timer is cleared by an `onDispose` hook. Every pending `exchange`/`promote` continuation then resolves `'stale'`. No outcome is posted and nothing is enqueued after disposal.

### 3.10 Provider integration and derive disposition — *S2 placeholder*

### 3.11 Remount (O-37) and Retry wiring (G11, G65, G73, G85) — *S2 placeholder*

### 3.12 Public API — *S2/S3 placeholder*

S1 adds: `beginAttempt`, `exchange`, `beginDerive`, `hold`, `promote`, `abandon`, `noteSignInFailure`, and `snapshot().attempt`.

### 3.13 Call sites, email hook, production wiring — *S3 placeholder*

## 4. Why an abandoned or failed attempt cannot become usable (H3-AC1, TAW-7 guarantees)

- **In the process:** an abandoned record is retired before the transition delivers (§3.6 step 1); it was never owner, so no handle, token, event or data request exists for it. A record that reached `provisioning` is owner but the app sees no route until promotion confirms the marker (§3.5).
- **After a restart:** the marker is `signed-out-v1` before the exchange can save anything (§3.3 step 3) and stays so until promotion (§3.5), so start-up cleans any attempt that did not promote. A promotion whose write landed late is the user's own confirmed session (O-36).
- **On the server:** an exchanged session that is not handed off is revoked, best effort, in either order (§3.6).
- **Next attempt:** admission needs no obligation; its pre-clear runs behind the previous cleanup and must verify clean before a new session is written (§3.3 step 4).

## 5. Data and scope — *S3 placeholder*

## 6. Observable behaviour changes — *S2/S3 placeholder*

S1 contributes: B6 (revocation through a dead client), B7 as read by O-36 (§3.5), and a short `checking` while an abandonment's cleanup is pending before `signed_out` + its notice (S2 table).

## 7. Residuals

HOST-2's R6, R9, R12–R15 carry unchanged. S1 adds none. Not a residual: a promotion whose marker write lands after `'failed'` makes a restart adopt the user's own session (O-36).

## 8. Tests (S1)

Real host in HOST-2 mode with the installed `AuthClient` (`fetch` intercepted), real `secureStorage` over an inspectable map, real marker over a mocked file, fake AppState, injectable clock. Per O-40 the behaviour each case asserts is binding; set-up details settle in the plan.

| Id | Behaviour |
|---|---|
| A1 | Admission refused (returns `null`, no state change) when `canAdmit()` is false, in a round, or during a clock call; accepted → `state = 'attempt'`, `phase = 'preparing'`. |
| A2 | Marker: a non-`notVerified` marker is written `signed-out-v1` before any exchange request; a rejected write abandons with `failed` and sends no `/token` request. |
| A3 | Pre-clear: queued behind a pending cleanup; `incomplete` or refusal abandons with `failed` and no `/token` request. |
| A4 | Exchange errors map to `offline`/`failed` as today; a thrown exchange → `offline`; no session → `failed`. |
| A5 | Readback: a failed write, read or shape on `r` during the exchange, or a different stored token, abandons with `failed` and revokes. |
| A6 | Hand-off: `phase = 'provisioning'`, `ownerHandle()` returns the new handle, the bridge is attached and the ticker reconciled; before hand-off `ownerHandle()` is `null` and `r` delivers no events. |
| A7 | Attempt deadline: in `preparing`/`exchanging` abandons with `provider_failed`; in `provisioning` holds with `failed`; a success arriving after the deadline cannot hand off. |
| A8 | Derive fencing: a stale `seq` cannot hold or promote; `hold` increments `deriveSeq`; a held Retry derive gets its own deadline and can promote after the attempt deadline. |
| A9 | Promotion success: `state = 'signedIn'`, same handle, façade from `dataClient(h)` still valid, bridge and ticker untouched (HG21/HG47 identity test); the route is published only after `'committed'`. |
| A10 | Promotion failure: rejected write, wrong bytes, or deadline → `held` + `failed`, `'failed'` returned; a later `verified-v1` changes nothing; Retry derives and promotes. |
| A11 | Promotion fenced: `endSession(h)` or a newer derive during `promoting` → `'stale'`, no state change; marker order leaves `signed-out-v1` last after `endSession`. |
| A12 | Abandonment: one transition (record retired, slot cleared, `state = signedOut`, `abandon:<n>` posted, cleanup waits for `r.drain`); idempotent; unmount in `preparing`/`exchanging` abandons; nothing abandons in `provisioning`/`held`. |
| A13 | Revocation, both orders: abandonment then late session; session then failed readback. Exactly one `/logout?scope=local` each, through a dead client; none after hand-off. |
| A14 | Retry claim: an `abandon` outcome with an incomplete cleanup can be retried; a bound claim is released by a publication of a higher seq (unit test on `core`). |
| A15 | `noteSignInFailure` posts a clean `abandon` outcome only while `signedOut`; it does not override a dominating obligation. |
| A16 | Dispose during each phase: record retired, slot cleared, timer cleared, pending calls resolve `'stale'`, nothing posted or enqueued afterwards. |
| A17 | Restart after an attempt that did not promote takes the cleaning path (marker `signed-out-v1`). |

## 9. Findings disposition (S1)

| Finding | Where |
|---|---|
| G6 admission | §3.3 step 1 |
| G23 who may abandon, derive fencing | §3.4, §3.6 |
| G24 revocation | §3.6 |
| G66 publication fenced by the live derive; commit across persist failure | §3.5 (no commit state; persist failure ends the session, O-21/O-35) |
| G78 pre-admission failure | §3.6 |
| G81 deadline scope, held Retry deadline | §3.2 owner check, §3.4, §3.8 |
| HG21/HG47 promotion identity | §3.5, A9 |
| HG62 attempt entry readback | §3.3 step 7 |
| HG63 marker before exchange | §3.3 step 3 |
| HG74, HG101 durable promotion | §3.5 |
| HG86 revocation either order | §3.6 |
| HOST-2 §3.8 items 2, 3, 8 (attempt owner, new sessions, `abandon` claim) | §§3.1, 3.3, 3.7 |
| HOST-2 P3 note 5 (`finish()` during start-up) | No change: every S1 publication path requires `signedOut` or `attempt` state, never `starting`/`cleaning` |
| TAW-59 final review finding 3 | §3.7 |
| G11, G65 (provider side), G73, G80, G85 | S2/S3 |

## 10. Contract conformance and criteria mapping — *placeholder (filled at S3)*
