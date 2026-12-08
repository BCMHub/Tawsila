# TAW-60 (HOST-3) design: sign-in attempts and app switch-over

- Implementation card: TAW-60 (lane Critical). Authoring card: TAW-63 (lane Standard). Gate key: TAW-60.
- Written against main `fd8a8e3`: HOST-1 (`docs/superpowers/specs/2026-12-06-TAW-57-host-core-design.md`) and HOST-2 (`docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md`) are merged. Source text: TAW-57 round 4 (`9f192c0`, `docs/superpowers/specs/2026-12-05-TAW-57-design.md`) §§3.9 (provider side), 3.10–3.12, 3.15, 5, 6, 8.
- **Status of this revision: sprint S3 draft** (call sites, email hook, production wiring, scope, existing-test inventory, criteria mapping: §§3.13–3.14, 5, 8, 10). S1 and S2 CLOSED by the owner without a further check (O-43, O-46); the full-document spec gate after S3 re-checks all three sprints. No placeholders remain.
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
| O-43 | (Owner, 2026-12-08, after S1 review 2: "Simplify, close without check") A started `verified-v1` promotion cannot be cancelled: its own result decides; a raw same-user storage read replaces the event-revision check. HOST-2's clock contract (no throw, no host re-entry from `now`/`setTimeout`/`clearTimeout`) applies to HOST-3's timers. Provider-side items from S1 review 2 go to S2. `canAdmit()` stays as merged; attempt serialization lives in `beginAttempt`. S1 closes without a narrow check; the full spec gate re-checks it. |
| O-44 | (Owner, 2026-12-08, S2-18: "Keep today") A derive whose session read is conclusively refused keeps today's display — `account_provision_error` + `failed` (or `offline` after the query) with Retry; the owner is kept and Retry's re-derive ends it when the session is gone. HOST-2's proposed B8 (end at once) is **not** adopted. |
| O-45 | (Owner, 2026-12-08, S2-4: "Accept today's") A termination (expiry) check that times out or faults keeps today's display (current screen + `offline`, no Retry on protected screens); recovery is the next trigger. Owner exception to H3-AC2's "failures offer Retry" for this case only. |
| O-46 | (Owner, 2026-12-08, after S2 review 2: "Let Fable decide"; Fable chose "simplify, close without check" with additions; owner approved the observable change "Approve") (1) Google-sheet failure notices stay provider-local, as today (no host outcome; `noteSignInFailure` withdrawn). (2) One serial queue per mount with origin-bound items, flushed after an SDK delivery batch, termination before derive, same-kind items coalesced, stale-origin items dropped. (3) A `held` attempt re-derives only on Retry or remount, and (7) termination reads run only in `signedIn` — together the widened **B11**, approved. (4) A committed promotion publishes without the derive-deadline cutoff (mount, revision and invocation still checked). (5) Termination ends the session only on `ended` with cause `absent`; `refused`, `transient` (any reason, also on the confirming end) and `timeout` keep the screen with `offline` and owe a check; only a discard on the initial read is silent. (6) The deadline bounds settlement and publication, not the physical request. S2 closes without a narrow check; the full spec gate re-checks it. |


## 2. Verified facts (S1)

- **F1** `state.ts` 11: `HostState` already contains `'attempt'`; nothing sets it today. `core.canAdmit()` (311–319) requires `state = signedOut`, no `current`/`leaving`, no obligation, no `mustClean`, no `mustNormalize`, not disposed. `selectOutcome()` (431–449) puts an obligation first, then, while `mustClean` is set, the newest `ended` outcome whose request is `pending`, else the newest outcome.
- **F2** `state.ts` 285–303: `tokenOwner()` is `core.current` when live; `ownerHandle()`/`isOwner()` read it; handles are minted only by `makeOwner`.
- **F3** `views.ts` 153–163 `retire()`: marks retired, clears `current`/`leaving`/`provisional` when they hold the record, drops its handle, snapshots `drain` from in-flight storage operations, calls the `retired` hook. `retireLive()` (165–170) runs as the first dispose hook (`index.ts` 79).
- **F4** `views.ts` 57–100: the live view counts read/shape failures and sets `readSuspect` on a failed **main-key** read; a failed write counts `failures.write`, and a failed **main-key** write sets `persistFailed` (and calls the hook) only if the record is the token owner; a retired record's view ignores writes (88) and returns `null` for reads.
- **F5** `clients.ts` 143–165, 183–186: `adopted(r)` attaches the event bridge and reconciles the ticker. The bridge increments `sessionEventRev` synchronously inside the SDK callback for every owner event except `INITIAL_SESSION` (153). Events and the ticker exist only for a record that went through `adopted`.
- **F6** `session.ts` 264–280 `endOwner(record)`: under `core.endOwner`, sets `mustClean`, queues marker `signed-out-v1`, retires the record, sets `state = signedOut`, posts `ended:<seq>` and enqueues its cleanup (fallback on refusal). `endSession(h)` (299–322) ends whichever record is `tokenOwner()` for `h`, whatever `core.state` is. `retryCleanup` (324–331) checks only disposal, busy and `claimRetry`.
- **F7** `state.ts` 451–462, 549–551, 561–562: `claimRetry` accepts only an `ended` outcome with `obligation: 'incomplete'`, `result: 'incomplete'` and a matching request seq; the claim binds to the Retry request's seq in `commitAttach` and is released only when **that** seq publishes, or by `releaseRetryClaim` on refusal. A clean completion of an earlier request can reopen admission while a bound Retry is still pending (`src/__tests__/auth/host/session.test.ts` 826–857).
- **F8** `cleanup.ts`: `enqueue(tag, outcomeId)` (161–176) runs behind the queue tail; `reserve` + `runReserved(res, drain, …)` (178–207) runs the deletes and checks after `prev`, then waits for `drain` before its completion publication (its deadline publication can come first); `fallback` (209–217) publishes `incomplete` at once, then runs the direct deletes after `prev` and `drain`. Forwarded writes of a retired record reach the raw adapter FIFO before the cleanup's deletes (`secureStorage.ts` 20–26). Attaching to an outcome ID with no stored outcome is allowed (`state.ts` 533–541).
- **F9** `installGuard.ts` 41–122 marker: one FIFO for `write`, `readAfterWrites`, `classify`; `write` rejects with `submitted: true` when the file write started (the bytes may have changed); `queueWrite` swallows errors; `known()` is `'unknown'` while a write is pending.
- **F10** SDK `GoTrueClient.js` 1742–1776 `signInWithIdToken`: one `POST /token?grant_type=id_token`; on success `_saveSession` then `_notifyAllSubscribers('SIGNED_IN')`; with the default `throwOnError: false` it resolves `{ data, error }` for auth errors; an incomplete response resolves `AuthInvalidTokenResponseError` (status 500, `lib/errors.js` 129–139); a rejected fetch resolves `AuthRetryableFetchError` with status `0` (`lib/fetch.js` 119–130); an HTTP 200 with JSON `null` throws `TypeError` (S1-46). `getSession()` (2415–2427, 2513–2575) loads through storage and **can refresh** a token inside the refresh margin, saving a new one — so it is not a pure readback. `initialize()` (347–378) reads storage.
- **F11** SDK `GoTrueAdminApi.js` 67–86 `admin.signOut(jwt, scope)`: one `POST /logout?scope=…`; no storage. `startup.ts` 357–374 revokes through a dead client (`newDeadClient`, no storage) and disposes it.
- **F12** Today (`AuthProvider.tsx` 103, 225–250): sheet first, then the exchange under a 15 s timer started after the sheet; an exchange error whose status is falsy (none or `0`) or ≥ 500 → `signed_out` + `offline`; any other exchange failure (a definitive rejection, no session) and the timeout → `signed_out` + `provider_failed`; sheet results `cancelled`, `unavailable`, `offline` keep their notice; after the exchange → derive. A successful account query with no row → `account_provision_error` with notice `null` (140–147).

## 3. Design

### 3.1 Units and changes to merged code (S1)

New module `features/auth/host/attempt.ts`, composed in `index.ts` in HOST-2 mode only (HOST-1 mode has no attempt API). Changes to merged code:

| File | Change |
|---|---|
| `state.ts` | `core.attempt: { id; phase; notice } \| null` (the snapshot-visible part of the slot, §3.2); `Snapshot` gains `attempt` built from it; `selectOutcome()`'s pending-end rule also selects `abandon` (§3.6); `claimRetry` also accepts `abandon`; the Retry-claim release rule (§3.7); `core.retryPending()` (claim held). |
| `views.ts` | `retire(core, r)`: if `r` is the attempt's record, call the attempt module's `onRecordRetired(r)` (§3.9). |
| `session.ts` | `retryCleanup` is refused while `core.attempt !== null` (§3.7). |

`core.attempt` and `snapshot().attempt` are a **fresh frozen** `{ id, phase, notice }` built at each visible change; a retained snapshot never changes (S1-45). `canAdmit()` is unchanged (S1-34).
| `index.ts` | compose `attempt.ts` after `session`, register its dispose finalizer (§3.9), add its members to the frozen host. |

### 3.2 Attempt slot, phases and fences

The attempt module keeps one module-local slot reference `active` (it does not rely on `core.attempt` for its own bookkeeping, so a `retire()` or a dispose hook order cannot lose it). Slot: `{ id, phase, record, deadline, timer, derive, promotion, exchangeToken, abandoned, revoked, outcomeId, notice, result }`. `promotion` is at most one `{ seq, deadline, timer, resolve }` at a time (S1-39).

- **Identifiers (S1-26).** At admission `n = ++core.nextSeq`; `id = 'attempt:' + n`, `outcomeId = 'abandon:' + n`. One allocator, so no two outcomes share an ID. The `abandon:` prefix is refused for external outcome input (HOST-2 P3 note 2).
- **Phases:** `preparing` → `exchanging` → `provisioning` ⇄ `held`; `provisioning`/`held` → `promoting` → `signedIn` (slot ends) or `held`. A promotion never returns to `provisioning` (O-43). Only `preparing` and `exchanging` can abandon (§3.6). The attempt ends by abandonment, by promotion (§3.5), when its record is retired (an `endSession` on the owner), or by disposal; in no other way.
- **Record:** `null` until §3.3 step 5. Before `provisioning` it is **not** the token owner (`core.current` stays `null`, no handle, no bridge, no ticker; F2, F5). From hand-off on it is `core.current` with a handle.
- **Snapshot:** `core.state = 'attempt'` for the slot's whole life. `snapshot().attempt = { id, phase, notice }`; `notice` is set only in `held` (`'failed'`, `'offline'` or `null`). Every snapshot-visible change is one `core.commit`; private bookkeeping (`exchangeToken`, `revoked`, timers) is not committed and publishes nothing (S1-27).

**Clock contract (O-43).** HOST-3's timers use HOST-2's clock contract (HOST-2 §3.8): `now`, `setTimeout` and `clearTimeout` do not throw and never re-enter the host; production passes `Date.now` and platform timers. A test clock that breaks it is outside the contract. Timer callbacks still check that their slot or promotion is current before acting (S1-18, S1-37).

**Forward fence (S1-2, S1-38).** `fence(slot, phase, record?, seq?)` is true only if `!core.disposed`, `active === slot`, `slot.phase === phase`, the given record is `slot.record` and not retired, and the given derive seq is `slot.derive.seq`. It guards **forward work only**, and is evaluated (a) after every `await`, (b) after every `core.commit` returns (subscribers can call `abandon`, `endSession` or `dispose` during delivery), and (c) immediately before every SDK call, marker operation or cleanup submission. In `preparing`/`exchanging`/`provisioning` a forward step that submits new initial work, or accepts a result of it, also requires `clock.now() < slot.deadline`; if the deadline has passed it takes the expiry transition itself (§3.8) instead of waiting for the timer. A false fence ends the operation per "Settlement". **Terminal actions use their own predicates, not the fence:** abandonment's cleanup registration and revocation run on the slot object after `active` is cleared (§3.6); a committed promotion validates the record and handle, not `active` (§3.5); the dispose finalizer runs on the slot object (§3.9).

**Re-entry (S1-3).** Every new public mutator refuses while `core.inTransition` or `core.inClock > 0` (`beginAttempt` → `null`; `beginDerive` → `null`; `promote` → `'stale'`; `hold`, `expireDerive`, `abandon`, `invalidateDerive` → no-op). During a delivery round (`core.inRound()`): `beginAttempt`, `beginDerive` and `promote` refuse the same way (the provider calls them from async continuations, never from a subscriber); `abandon`, `hold`, `expireDerive` and `invalidateDerive` are deferred with `core.defer` and re-validated (fence) when they run. The attempt timer defers the same way.

**Settlement (S1-4).** Every way the slot ends goes through one function `endSlot(slot, how)` that, in order: makes the slot's timers and promotion inert (flags first, then `clearTimeout`); sets `active = null` and `core.attempt = null` if they still hold this slot; settles `slot.result` (the admission promise) and a pending promotion exactly once. `how` is: abandonment → `{ kind: 'abandoned', notice }`; promotion commit → the admission result was already settled at hand-off, the promotion settles `'committed'`; record retirement and disposal → admission result `{ kind: 'stale' }` if still pending, promotion `'stale'`. Results never reject. Settlement detaches: late physical work (a held marker write, initialize, grant or readback) keeps running, but its continuation finds the fence false and does nothing, except the token observer (§3.6), which only records the token for revocation.

### 3.3 Admission and initial work (H7, G6, HG62, HG63)

The provider runs `providers.google()` first, as today; no host state exists while the sheet is open (O-8).

1. **Admission (single flight, S1-1).** `host.beginAttempt({ token, nonce })` → `{ id, result: Promise<AttemptResult> } | null`, synchronous. Refused (`null`) unless `core.canAdmit()`, no Retry claim is held (`!core.retryPending()`, S1-34: attempt-specific, `canAdmit()` unchanged) and §3.2's re-entry rule allows it. Otherwise: create the slot object, then arm its attempt timer through `core.callClock` (clock contract), then one commit: slot `{ phase: 'preparing', deadline: now + 15 000 }`, `active = slot`, `core.attempt` and `state = 'attempt'`. Then fence (b). The initial work (steps 2–7) starts inside this call and is the only exchange this slot ever runs; there is no separate `exchange(id)` entry. `AttemptResult = { kind: 'provisioning'; handle } | { kind: 'abandoned'; notice } | { kind: 'stale' }`.
2. Steps 3–7 run as one async continuation. An unexpected throw anywhere abandons with `provider_failed`.
3. **Marker first (HG63).** If `marker.known() !== 'notVerified'`: fence (c), `await marker.write('signed-out-v1')`. Rejection → abandon (`provider_failed`). So a restart during or after the exchange reads a non-`verified-v1` marker unless the write itself failed — and a failed write abandons before any exchange.
4. **Pre-clear (HOST-2 §3.8 item 3).** Fence (c); `req = queue.enqueue({ kind: 'preclear', attempt: id }, slot.outcomeId)`; it runs behind any pending cleanup (F8). Enqueue refusal, or a result other than `clean` → abandon (`provider_failed`; the cleanup's own obligation, if any, adds `failed` + Retry, §3.7).
5. **Create.** Fence (c); `r = newRecord(...)`; `slot.record = r` synchronously (dispose and abandonment now retire it); `base = failuresOf(r)` (S1-20: the baseline is taken **before** initialization); `res = await r.client.initialize()`; `res.error` → abandon (`provider_failed`).
6. **Exchange.** One commit: `phase = 'exchanging'`; fence (b) and (c). `p = r.client.signInWithIdToken({ provider: 'google', token, nonce })`. The token observer is attached once, synchronously: `p.then(res => { if (res?.data?.session) noteExchangeToken(slot, res.data.session.access_token) }, noop)` (§3.6). Await `p`:
   - `error` whose status is falsy (none or `0`) or ≥ 500 → abandon (`offline`); any other `error`, or no session → abandon (`provider_failed`); thrown → abandon (`offline` if its status is falsy or ≥ 500, else `provider_failed`). This is today's `temporary` rule (F12, S1-13).
7. **Readback and hand-off (HG62, S1-15).** Fence (c); `raw = await r.view.getItem(storageKey)` — the record's own storage view, **not** SDK `getSession()` (which can refresh, F10). Hand-off only if fence (a) holds, `clock.now() < slot.deadline`, `raw` parses and passes Shape (`validSessionShape`), its `access_token === slot.exchangeToken`, and `changed(r, base, op)` is false for `read`, `shape`, `write` and `remove`. Otherwise abandon (`provider_failed`). Hand-off is one commit: `phase = 'provisioning'`, `core.current = r`, `h = core.makeOwner(r)`, `core.callHook('adopted', r)` (bridge, ticker; HOST-2 §3.8 item 2). Settle `result` with `{ kind: 'provisioning', handle: h }` inside the hand-off before its commit delivers, so a subscriber that disposes or ends the session during delivery finds the result already settled; the provider then re-checks `isOwner(h)` and the snapshot (S1-4). Bridge attachment starts the SDK's initial-session read, which HOST-2's R13 already covers (S1-41).

After hand-off a failed main-key save of `r` sets `persistFailed` (F4); HOST-2's handling applies and the provider ends the session (O-35; §3.4 status rule).

### 3.4 Provisioning, derive fencing and hold (G23, B3)

The provider derives with `h` through HOST-2 (`readSession(h, 'derive', { deadline })`, `dataClient(h)`); the attempt adds fencing only.

- `host.beginDerive(id)` → `{ seq, deadline } | null`: allowed in `provisioning` and `held` (fence, re-entry rule); refused in `promoting`. `seq = ++slot.derive.seq`; `deadline = now + 15 000`, and in `provisioning` `min(…, slot.deadline)`; `slot.derive = { seq, deadline }`. The phase does not change: a held Retry derive stays `held` with its own deadline (G81). The provider must pass this absolute deadline to `readSession`, to the `accounts` query's abort, to any confirming `endSession` and to `promote` (S1-6; HOST-2 HG37).
- `host.isDeriveCurrent(id, seq)` (S2-33): synchronous, read-only; true only if the active slot is `id` and `slot.derive.seq === seq`. The provider uses it before every follow-up step, after deferred dispatch and in its watchdog.
- `host.invalidateDerive(id, seq)` (S1-7): allowed in `provisioning` and `held`, and only if `seq === slot.derive.seq` (a deferred call keeps its captured seq and is refused on mismatch). Increments `slot.derive.seq` with no new deadline. The provider calls it on unmount and on revision change; a remounted provider then calls `beginDerive` (O-37). It does nothing to a running promotion (O-43): the remounted provider waits for the snapshot to leave `promoting`.
- `host.hold(id, seq, notice)`, `notice ∈ { 'failed', 'offline', null }` (S1-14: `null` for a successful query with no `accounts` row, as today): if `seq === slot.derive.seq`, the phase is `provisioning` or `held`, and `clock.now() < slot.derive.deadline` (a result-driven hold cannot replace the expiry disposition, S1-6) → one commit: `phase = 'held'`, `slot.notice = notice`, `slot.derive.seq += 1`. Else no-op. `host.expireDerive(id, seq)` is the deadline's own hold: exact ID and seq, phase `provisioning` or `held`, allowed only when `clock.now() >= slot.derive.deadline`, notice `'failed'`; it follows `hold`'s re-entry rules (deferred in a round, revalidated when it runs); the provider's deadline timer calls it (§3.10).
- **Timer at expiry (S1-5).** When the attempt deadline fires (§3.8) and the slot is still `active` in `provisioning`, the timer does `hold(id, slot.derive.seq, 'failed')` directly; the deadline is not re-checked, so the slot always leaves `provisioning`.
- `held` keeps `r` as token owner: Retry starts a new derive (`beginDerive`); the marker is not `verified-v1` (§3.3 step 3), so a restart in `held` cleans storage and the user signs in again (B3).
- A stale derive (seq ≠ `slot.derive.seq`) changes nothing: it never promotes or holds, and nothing abandons in these phases.
- **Status rule for the caller (S1-10, O-35).** At the completion or refusal of every derive read, data request and promotion, the provider samples `sessionStatus(h)`; on `'unpersisted'` it calls `endSession(h)` (with the derive's deadline) and nothing else. `promote` also returns `'unpersisted'` explicitly (§3.5). An `endSession` that ends the owner retires `r`, which ends the slot (§3.9).

### 3.5 Promotion (G66, HG33, HG74, HG101, B7 as O-36 and O-43)

`host.promote(id, seq, userId)` → `Promise<'committed' | 'failed' | 'unpersisted' | 'stale'>`, called when a live derive reaches `ready_to_browse` or `needs_profile`, **before** the route is published. `userId` is the user of the derive's session read. A started promotion cannot be cancelled (O-43): only its own result, record retirement (`endSession`) or disposal ends it.

1. **Entry, synchronous.** Re-entry rule; `seq === slot.derive.seq`; phase `provisioning` or `held`; `isOwner(h)`; `clock.now() < slot.derive.deadline` (S1-6). Else `'stale'`, nothing changes. `sessionStatus(h) === 'unpersisted'` → `'unpersisted'`, nothing changes. Otherwise create `slot.promotion = { seq, deadline: slot.derive.deadline, resolve }`, arm its timer at that deadline (clock contract), and one commit: `phase = 'promoting'`. While `promoting`, `beginDerive`, `invalidateDerive` and `hold` are refused and the attempt-deadline timer does nothing (the promotion has its own deadline, never later than the attempt deadline in `provisioning`, S1-29).
2. **Write, then the ordered read, whatever the write verdict (HOST-2 HG101).** `try { await marker.write('verified-v1') } catch {}`; then `bytes = await marker.readAfterWrites()` (same FIFO, so it reads the physical result, F9); a rejected read → `bytes = null`. Then `main = await r.view.getItem(storageKey)` (the record's own view: no refresh, F10).
3. **Settle** when step 2 finishes or the promotion timer fires, whichever comes first (the other is inert):
   - the slot is no longer `active`, or its record is retired → already settled `'stale'` by `endSlot` (§3.2), nothing else;
   - `sessionStatus(h) === 'unpersisted'` → internal `promoting → held` transition (notice `'failed'`), `'unpersisted'`; the provider ends the session (O-35);
   - before the deadline, `bytes === 'verified-v1'`, and `main` passes Shape with `user.id === userId` (S1-9: the stored session is still there — the SDK removes the main key before it notifies `SIGNED_OUT`; a refresh that kept the same user is fine) → one commit: `state = 'signedIn'`, `endSlot` (admission result already settled), `core.current`, its handle, bridge, ticker and data bindings **unchanged** (no new handle, no second `adopted`; HOST-2 HG21). After the commit returns, if the record was retired or the handle lost during delivery → `'stale'`; else `'committed'` (post-commit check on record and handle, not on `active`, S1-38).
   - otherwise (other bytes, a rejected read, no or different stored session, the deadline) → **internal** `promoting → held` transition (S1-28; not the public `hold`): one commit `phase = 'held'`, `notice = 'failed'`, `slot.derive.seq += 1`, timer cleared; then `'failed'`: `account_provision_error` + `failed` + Retry; Retry derives and promotes again.
4. The provider publishes the route only after `'committed'` and only if, at that moment, its mount and provider revision are live, its invocation was not invalidated, `isOwner(h)` and `sessionStatus(h) === 'ok'` (HOST-2 HG33). There is no derive-deadline cutoff after `'committed'` (O-46): the commit itself happened before the promotion deadline (§3.10).

There is no `committing`, `commitFailed` or `commitRev`: the app is not `signedIn` until the marker is confirmed. A `verified-v1` that lands after `'failed'` changes nothing in this process; a restart follows the physical marker (§4). If a promotion ends `'unpersisted'` or `'failed'` after its write was queued, a restart before the provider's `endSession` lands may adopt the stored bytes: they belong to the same user, which is HOST-2 R14's case (O-25/O-27), not a new residual (S1-33).

### 3.6 Abandonment and revocation (G24, B6, HG86)

`abandon(id, notice)` — internal, and `host.abandon(id, notice)` for the provider (unmount or revision change while `preparing`/`exchanging`, `notice = null`). Allowed only while `active === slot` in `preparing` or `exchanging`, at any time (the timer's abandon at expiry is allowed, G81). Idempotent.

One commit (`core.commit`); steps 4–5 act on the slot object, not on `active` (S1-38):
1. `slot.abandoned = true`; `endSlot(slot, abandoned)` (§3.2); if `slot.record`, `retire(core, r)` (never owner: no ownership loss).
2. `state = 'signedOut'`; `core.mustClean ??= { since: core.nextSeq }` (S1-11: admission stays closed until a later cleanup publishes clean).
3. `seq = ++core.nextSeq`; `core.post({ id: slot.outcomeId, kind: 'abandon', seq, notice, canRetry: false })`.
4. Cleanup: `res = queue.reserve({ kind: 'abandon', attempt: id }, slot.outcomeId)`; `queue.runReserved(res, r?.drain ?? null, noop)`; on throw `queue.fallback(res, r?.drain ?? null, noop)` (as HOST-1's sign-out run; F8: the deletes run after `prev`; the completion publication waits for `r.drain`; a deadline publication can come earlier; the fallback publishes `incomplete` at once).
5. If `slot.exchangeToken` is set, revoke.

**Selection (S1-11).** `selectOutcome()`'s pending-end rule (F1) also selects an `abandon` outcome whose request is `pending` while `mustClean` is set, so a later `postOutcome` cannot hide it; the obligation branch still comes first. The provider shows `checking` while it is selected and pending (§3.10).

**Revocation, either order (HG86).** `noteExchangeToken(slot, t)` records `t` and revokes if `slot.abandoned`. Revocation runs at most once per slot (`slot.revoked`): a dead client (`newDeadClient`, no storage, F11) sends `admin.signOut(t, 'local')`; every error is caught; the dead client is disposed in `finally`. No storage effect, nothing waits for it. A slot that handed off never revokes.

**Pre-admission failure (G78, O-46).** A Google-sheet failure (`cancelled`, `unavailable`, `offline`, `provider_failed`) or a blank token creates no host state: the provider publishes `signed_out` + the notice locally, as today (§3.10), and a new provider does not inherit it.

**Late continuations.** After abandonment, any late `initialize`, grant or readback finds the fence false and stops; it cannot claim a slot, change a phase or enqueue. The retired record's view ignores later writes and returns no session (F4); it never had a bridge. A hung grant holds nothing; its session is revoked when it arrives.

### 3.7 Cleanup outcomes and the Retry claim (G65 host side, TAW-59 final review finding 3)

- Abandonment cleanup is attached to `abandon:<n>`; a pre-clear request is attached to the same ID before the outcome exists (F8). A pre-clear that is not `clean` always abandons, and the abandonment's own cleanup (higher seq) then decides the obligation.
- `claimRetry` accepts `kind ∈ { ended, abandon }`, other conditions unchanged.
- **Mutual exclusion (S1-12, S1-34).** `beginAttempt` also requires `!core.retryPending()` (no Retry claim held), and `retryCleanup` is refused while `core.attempt !== null`. `canAdmit()` and the merged HOST-2 test (`session.test.ts` 826–857) are unchanged: after an older request completes clean, `canAdmit()` is true and `signed_out` is rendered while the Retry is still pending; a sign-in tap in that window is refused by `beginAttempt` and the provider renders the snapshot (§3.10). So a cleanup Retry and an attempt's pre-clear, exchange and hand-off never overlap on the shared keys.
- **Failure display (S1-35).** An `abandon` outcome with an `incomplete` obligation keeps today's compensation-failure screen: `account_provision_error` + `failed` + Retry (`AuthProvider.test.tsx` 256–274). An `ended` one shows `signed_out` + `failed` + Retry (B5). S2 implements both.
- **Release rule (finding 3, S1-22).** In `applyPublication(seq, …)`: `if (retryClaim !== null && retryClaim.seq !== null && seq >= retryClaim.seq) retryClaim = null` (today: only `===`). A publication at or above the claimed seq means the claimed request can no longer publish first (`canPublish`, `state.ts` 556–559); keeping the claim would block every later Retry. Safety: a claim is taken only against the live selection (F7), so the release cannot enable a Retry on a superseded outcome. Reachability: before this card, an older clean completion could reopen admission while a Retry was bound (F7), and an abandonment's fallback could then publish a higher seq; the mutual-exclusion rule above closes that path, and the release rule makes the claim safe if a path is added later (S1-47: the older-clean completion is merged behaviour; the higher-seq fallback came from this card's abandonment).

### 3.8 Deadlines (attempt part of H10)

| Deadline | Value | Bounds | On expiry |
|---|---|---|---|
| attempt deadline | 15 s from admission | accepting results of `preparing`, `exchanging`, `provisioning` work | timer (or a forward step that finds it passed): `preparing`/`exchanging` → abandon (`provider_failed`, F12); `provisioning` → `held` + `failed` (§3.4); `promoting`: nothing (the promotion's own deadline applies) |
| derive deadline | 15 s from `beginDerive` (capped by the attempt deadline in `provisioning`) | the derive's read, query, confirming end and promotion | derive: the provider's `account_provision_error` mapping (§3.10); promotion: internal `promoting → held` + `failed` |
| Google sheet | none | before admission | none (O-8, TAW-54) |

Timers are armed through `core.callClock` before the state that needs them is committed (§3.3 step 1, §3.5 step 1), under the clock contract (O-43). Timer callbacks check their slot or promotion is current and defer during rounds (§3.2).

### 3.9 Ending the slot by retirement or disposal (S1-16, S1-17)

- `onRecordRetired(r)` (called from `retire()`): if `active?.record === r` and the phase is `provisioning`, `promoting` or `held` (an `endSession` on the owner, F6), `endSlot(slot, retired)` inside the same transition (no separate commit; `endOwner`'s commit carries it). It cannot throw under the clock contract, so `endOwner` always completes (S1-37). In `preparing`/`exchanging`, only `abandon` and disposal retire the record, and both clear the slot themselves.
- **Dispose finalizer**, registered by the attempt module with `core.onDispose`: it keeps its own reference to the slot as of disposal (the module's `active`, captured before `retireLive` runs, or the slot `onRecordRetired` just ended), so it always runs, also for a record-less `preparing` slot. If the slot had not handed off, it sets `slot.abandoned = true` so that a token known now or arriving later is revoked through a dead client (no storage, no raw adapter); `endSlot(slot, disposed)` (no-op if already ended). It posts no outcome and enqueues nothing. The record itself is retired by `retireLive` (which also retires `active.record` if present). The last committed snapshot is what `snapshot()` returns after disposal (HOST-1 O-13, unchanged).

### 3.10 Provider integration and derive disposition (S2; H7 provider side, HOST-2 items 4–6, HG33, HG34, HG37, HG42, HG61, HG64, HG65, HG99)

**Interface.** `AuthProvider` keeps its public value (`state`, `notice`, `canRetry`, `signIn`, `retry`, `refresh`) and its `AuthState`/`Notice` types. Props: `host` (default: the production host, §3.13), `providers`. The `client`, `installGuard` and `timeoutMs` props are removed (the existing-test changes are listed in S3). On mount it calls `host.start()` (idempotent, `startup.ts` 182–188), subscribes to `host.subscribe` and `host.onEvent`, and renders from the snapshot at once (§3.11). **Clock (S2-14):** every provider deadline and timer uses the host's injected clock, exposed read-only as `host.clock` (`now`, `setTimeout`, `clearTimeout`; the same object the host uses, under the clock contract, O-43), so absolute deadlines are created and compared on one clock.

**Deadline contract (O-46, S2-38).** Every provider deadline bounds the invocation's settlement, display and publication; it does not bound a physical request already handed to the façade (a read-only GET dispatched just after the cutoff is dropped unseen).

**Budgets (S2-22).** Start-up: the host's 20 s (`D_start`). Sign-in: the attempt's 15 s from admission. Each derive: 15 s from its start (§3.4). Each cleanup request: 15 s to its publication (`D_clean`). Each termination round: 15 s.

**Rendering.** The published value is a pure function of the host snapshot plus the provider's local work. Host rows (first match):

| Snapshot | Published |
|---|---|
| `starting`, `cleaning` | `checking` |
| `startFailed` | `signed_out` + `failed` |
| `signingOut` | `checking` (TAW-9 renders its own run on top) |
| `signedOut`, selected outcome has an obligation and its `result` is `pending` (a Retry is running) | `checking` |
| `signedOut`, selected outcome has an obligation, kind `abandon` | `account_provision_error` + `failed` (today's compensation-failure screen, §3.7) |
| `signedOut`, selected outcome has an obligation, other kinds | `signed_out` + `failed` (B5) |
| `signedOut`, selected outcome's `result` is `pending` and `host.canAdmit()` is false (cleanup still blocks sign-in) | `checking` |
| `signedOut`, otherwise | `signed_out` + the provider's local sheet notice if one is set for this mount, else the selected outcome's `notice` (or `null`) |
| `attempt`, `preparing`/`exchanging` | `authenticating` |
| `attempt`, `provisioning`/`promoting` | `checking` |
| `attempt`, `held` | `account_provision_error` + `attempt.notice` |
| `signedIn` | the last display published for this owner handle (`checking` until the first) |

**Local overrides (S2-6, S2-25, S2-26).** While the Google sheet is open: `authenticating` — only while the snapshot is `signedOut` and `host.canAdmit()` is true; if a blocking host state takes over (a cleanup Retry publishes `incomplete`, start-up fails), the host row renders and the sheet's eventual result is ignored. A local sheet notice (O-46) shows only on the `signedOut` otherwise-row and is cleared by the next sign-in, by any host outcome newer than it, or by unmount. While an **explicit** derive runs — the initial derive of a handle, a remount derive, or a Retry — it publishes `checking`, overriding the `held` and `signedIn` rows. A **silent** derive (an owner event, `refresh()`) keeps the current display until its result. A termination fault or timeout (O-45) sets a local `offline` notice bound to the owner handle, shown over the `signedIn` display and cleared by a newer result for that handle or by ownership loss. `canRetry` keeps today's formula on the published value.

**Invocations and settlement (S2-7, S2-12, S2-16, S2-31).** Every async operation (sign-in, derive, termination) is an invocation bound to the mount, the provider revision and its origin (handle, or attempt ID and derive seq); its effects apply only while those hold (`isOwner(h)`; for an attempt `host.isDeriveCurrent(id, seq)` and the phase). Each invocation settles **exactly once** — by its result, by a caught throw or rejection (the step's fault, after the status rule), by its deadline, or by invalidation — and that single settlement updates the display, releases its lock and flushes the queue. Late results are observed and dropped. Every host call is wrapped (`try`/`catch` for synchronous throws such as `dataClient(h)`; `.catch` for rejections). **Public promises:** `signIn()` resolves when its sheet, admission and — on hand-off — the initial attempt derive (through promotion) have settled; `retry()` and `refresh()` resolve when the invocation they started, or were coalesced into, settles; Retry on `startFailed` resolves when the start-up publication and, on adoption, the initial owner derive have settled. None rejects; none waits on detached physical work (cleanup deletes, a stalled request); each is bounded by its action's budgets (`OnboardingFlow.tsx` 77 awaits `refresh()`).

**Status rule first (O-35, HG34, HG61, S2-9, S2-34).** Order at an invocation's entry, at each step's completion or refusal (success, error, abort, status `0`, `session not persisted`, throw) and at its deadline settlement: (1) check the invocation's own authority — mount, revision, not invalidated; if lost, drop silently; (2) for the invocation's original handle, if it is still owned and `host.sessionStatus(h)` is `'unpersisted'`, submit `host.endSession(h)` (the host's no-read end, allowed after the budget) and do nothing else — this runs even if the attempt's phase or seq changed meanwhile (e.g. the attempt timer moved it to `held`, or a promotion published `held` before returning `'unpersisted'`); (3) only then decide by phase, seq and deadline. This applies to automatic triggers too (O-35 replaces O-11's idle rule; HG35/HG61/HG73).

**Initial derive by observation (S2-1, S2-11, S2-27, S2-36).** The provider remembers `shown`: the owner handle whose display it last published. After each delivery batch it re-reads the live snapshot and queues (never starts directly) one explicit derive when: `state = signedIn` and `ownerHandle() !== shown` and none is queued or running for it (cold start, `restart()`, remount, a committed route that could not be published); or `state = attempt` in `provisioning` for an attempt ID this mount has not yet derived (the hand-off); or, **on mount only**, an attempt in `provisioning` or `held`. A `held` attempt observed live (after `hold`, `expireDerive` or a failed promotion) gets **no** automatic derive: it shows the held row with Retry (O-36, O-46). `promoting` queues nothing (O-43); the observer acts when the snapshot leaves it. **Ownership loss:** when a snapshot shows that a handle this mount bound work to is no longer owned, every invocation and queued item bound to it is invalidated at once (controllers aborted, timers cleared, displays not applied); the host is never disposed while a provider is mounted (S3 wiring).

**Sign-in (H7 provider side, S2-8, O-46).** `signIn(p)`: only if the mount is live, no sign-in invocation exists, the published state is `signed_out`, and the snapshot is `signedOut` with `host.canAdmit()` true (a retained button on `startFailed` or a blocking cleanup does nothing). It clears the local sheet notice, then `local = sheet`; `res = await providers[p]()`. One **sheet finalizer** runs on every exit (result, throw, stale) and clears `local`. If the invocation is stale (unmount, revision change, or a blocking host state took over, S2-25) → finalizer only. Sheet failure → local notice (today's mapping: `cancelled`, `unavailable`, `offline`, else `provider_failed`) → finalizer. Blank or missing `idToken` → local notice `provider_failed` → finalizer, no admission (S1-36). Else `a = host.beginAttempt({ token, nonce })` → finalizer; `null` → render the snapshot (never stuck in `authenticating`). If the invocation became stale during `beginAttempt`'s delivery → `host.abandon(a.id, null)`. Else await `a.result` (bounded by the attempt deadline): `abandoned`/`stale` → settle (the snapshot shows the outcome); `provisioning` → the observer queues the hand-off derive (only if the slot is still the same ID in `provisioning`) and `signIn()` resolves when that derive settles.

**Derive.** Kinds: **attempt** (`beginDerive(id)` → `{ seq, deadline }`; `null` → settle, nothing), **owner** (`signedIn`; provider-local seq, `deadline = host.clock.now() + 15 000`). **One budget per action (HG37, S1-31):** every step passes `{ deadline }`; a re-read after `'live'` or a token change reuses it; only a new action (a new trigger, Retry, `refresh()`, an observer start) gets a new budget. **Deadline timer (S1-30, S2-10, S2-12, S2-39, S2-40):** it fires at the absolute deadline on `host.clock`; if `host.clock.now()` is still before the deadline it re-arms for the remainder. Then the status-rule order (authority, persistence, phase/seq); if the binding is stale it settles silently; else it aborts the query's controller and settles with the timeout display: attempt → `host.expireDerive(id, seq)` (follows `hold`'s re-entry and deferral rules, exact ID and seq, revalidated when it runs, §3.4); if the host has already moved the attempt (attempt timer → `held`), the host's published row wins; owner → `account_provision_error` + `failed` (today). **Every step's timeout goes through this one settlement**: a `timeout` result from `readSession`/`endSession` (clamped to the same budget) is treated as the deadline firing, so a stalled first or second read shows the same display (S2-40). **Invalidation (S2-13):** on unmount, revision change, ownership loss of its handle, or supersession by a newer derive, the invocation's `AbortController` is aborted synchronously and its timer cleared (a stalled token lookup that resumes later finds the façade request aborted and dispatches nothing); a promotion or `endSession` already submitted continues (O-43, HG64). Before **every** follow-up step (query, re-read, confirming `endSession`, promotion, publication) the binding and the budget are checked (S1-32).

1. `r1 = await host.readSession(h, 'derive', { deadline })`:

   | `r1` | Action (today's display in brackets where it applies) |
   |---|---|
   | `session` | step 2 |
   | `ended`, cause `absent` | `host.endSession(h, { deadline })` → `'ended'`: render the snapshot (`signed_out`, today); `'live'`: back to step 1 (same budget); `transient` → error `offline`; `timeout` → error `failed`; `stale` → drop |
   | `ended`, cause `refused` | **error `failed`, owner kept (O-44)**; Retry re-derives; once the stored session is actually gone the read yields `absent` → end. (A statusless refusal showed `offline` today; both are the same screen with Retry, S2-45.) If the same SDK read also queued `SIGNED_OUT`, the queued termination then finds the session absent and ends it — today's behaviour too (today's queued `SIGNED_OUT` also clears to `signed_out`, S2-35) |
   | `unpersisted` | status rule (end) |
   | `transient`, reason `fault` | error `offline` |
   | `transient`, reason `discard` | error `failed` (today: the SDK's `AuthRefreshDiscardedError` has status 409 → `failed`, S2-17) |
   | `timeout` | error `failed` |
   | `stale` | drop |

2. `res = await host.dataClient(h).from('accounts').select('profile_completed_at').eq('user_id', r1.userId).abortSignal(controller.signal).maybeSingle()` (HOST-2 item 4).
3. **Post-query check (HG65):** `r2 = await host.readSession(h, 'derive', { deadline })`. `session` with `r2.accessToken === r1.accessToken` → step 4; `session` with another token → back to step 1 (same budget, today); `ended` `absent` → as step 1; `refused`, `transient` → error `offline` (today's post-query rule: any error → `offline`); `timeout` → the deadline settlement (`failed`); `unpersisted` → status rule; `stale` → drop.
4. **Map the envelope (S2-15):** `res.error` → error with today's classification of the error object (`!error.status || error.status >= 500` → `offline`, else `failed`; a PostgREST error object carries no `status`, so this is `offline`, as today); `res.data === null` with no error → error with notice `null` (no row, today); `res.data.profile_completed_at` set → `ready_to_browse`; else `needs_profile`.
5. **Outcome.** Error with notice `n`: attempt → `host.hold(id, seq, n)` (the snapshot shows it); owner → publish `account_provision_error` + `n`. Route: attempt → `host.promote(id, seq, r1.userId)`: `'committed'` → publish; `'failed'` → the snapshot shows `held` + `failed`; `'unpersisted'` → status rule; `'stale'` → drop. Owner → publish. **Publish (HG33, S2-11):** an owner route is published only if the invocation is current, `isOwner(h)`, `host.sessionStatus(h) === 'ok'` and the deadline has not passed; a route after `'committed'` uses §3.5 step 4's fence — mount, revision, invocation not invalidated, `isOwner(h)`, status `'ok'`; no deadline cutoff (O-46). Publishing sets `shown = h`. A dropped route schedules nothing itself; the observer starts one explicit owner derive if the owner is still live and not `shown`.

**Scheduling (O-46; S2-3, S2-5, S2-29, S2-30, S2-37, HG99).** One serial queue per mount. Every item carries its origin: provider revision, the owner handle (or attempt ID and derive seq) sampled **when the trigger happened** (the event's handle, the rendered snapshot for a button), and for Retry its action. Items are flushed only after the current SDK/host delivery batch has finished (never inside an `onEvent` or subscriber callback). At each flush: drop items whose origin no longer holds; a pending termination runs before any derive; same-kind items for the same origin coalesce into one; nothing starts while an invocation of the mount runs. Sources:
- Owner `SIGNED_OUT` event, `appActive`: a termination item (only while `state = signedIn`, O-46; in attempt phases the status rule still runs on each trigger, so O-35 holds). A second `SIGNED_OUT` while a round runs queues one more round for the same handle.
- Owner `auth` (other than `SIGNED_OUT`) and `recheck` events, and `refresh()`: a silent derive item for `signedIn`; plus a termination item first if a check is owed. In `attempt` phases they queue nothing (B11, O-46).
- Retry: an explicit action item (§3.11). Observer: an explicit derive item.
- `refresh()` while the published state is `signed_out` and nothing runs does nothing (today).

**Termination (HOST-2 item 6; HG42; G73 as O-45; O-46 rule 5).** Only while `state = signedIn`. One round at a time, bound to the mount, revision and handle, with one absolute budget: `t = await host.readSession(h, 'termination')`. Results: `session` → keep, clear the owed check; `ended` with cause `absent` → check the binding, then `host.endSession(h, { deadline: t.deadline })`: `'ended'` → render the snapshot; `'live'` → keep; any other end result → as `transient` below; `ended` with cause `refused`, `transient` (any reason, on the confirming end too) or `timeout` → keep the screen, local `offline` notice, a check is owed — except `transient` with reason `discard` on the **initial** read, which is silent (HG42); `unpersisted` → status rule; `stale` → drop, release only its own lock. A round always settles by its deadline. **O-45:** a timed-out or failed check keeps today's display (current screen + `offline`, no Retry on protected screens); the next trigger starts a fresh round.

### 3.11 Remount (O-37), unmount and Retry wiring (G11, G65, G85)

**Remount.** A provider never runs start-up again and never awaits before its first publication. It renders the snapshot at once — owner rows (`attempt` `provisioning`/`held`, `signedIn`) publish `checking` first (no flash of an old held error, S2-6) — and the observer (§3.10) starts the fresh explicit derive; `promoting` waits for the snapshot to leave it (O-43). The status rule runs on mount for the current owner, so a failed owner, including one in `promoting`, is ended at once (S2-9; `endSession` retires the record and the promotion settles `'stale'`). The snapshot's `attempt` field and `sessionStatus` are synchronous, so every row is distinguishable without a missed signal (G85).

**Unmount** (and a revision change of `host` or `providers`): every invocation of the mount becomes stale and is settled; controllers are aborted and timers cleared (S2-13); if the mount's sign-in owns a slot in `preparing`/`exchanging` → `host.abandon(id, null)`; if its derive owns an attempt derive → `host.invalidateDerive(id, seq)`; a running promotion and a submitted `endSession` continue (O-43, HG64). Subscriptions are removed; the public callbacks of the old mount do nothing.

**Retry dispatch (G65, G11, S2-37).** `retry()` queues an explicit action item bound to the current mount, revision and the rendered snapshot; the first matching row decides:

| Published / snapshot | `retry()` |
|---|---|
| an explicit derive, Retry or termination of this mount is running or queued, or the published state is `checking`/`authenticating` | nothing (no renewal of a running budget) |
| `startFailed` | `host.restart()` |
| `signedOut`, obligation with a published `incomplete` latest request (either failure display) | `host.retryCleanup(outcome.id, outcome.request.seq)` for the **rendered** outcome; `null` → nothing. The display follows the snapshot's publications (deadline or completion); `CleanupRequest.result` is never awaited (S1-40) |
| `attempt` `held` | an explicit attempt derive |
| `signedIn`, any published state (including `needs_profile`, `ready_to_browse`, `account_provision_error`) | an explicit owner derive (today's Retry re-derives from these states, G11) |
| anything else (a clean `signed_out`) | nothing |

G11's remount case (an incomplete cleanup surviving a remount) recovers through this Retry, not through a remount start-up; the existing test that expected remount recovery is a mechanism-specific change listed in S3.

### 3.12 Public API

See §3.14 (complete list).

### 3.13 Call sites, email hook and production wiring (S3; HOST-2 items 1, 4, 7, HG39, HG100, G80)

**Production host (HOST-2 item 1)** — `lib/supabase.ts` replaces today's shared SDK client with one memoized host, `getHost()`:
- `url`, `key` from `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`; missing → throws as today (the root shows the configuration screen, `_layout.tsx` 84–97).
- `storageKey` = today's `sb-<project ref>-auth-token` (`lib/supabase.ts` 11), so existing installs keep their stored session (U1 (a)).
- `newAuthClient: options => new AuthClient({ ...options, url: url + '/auth/v1', headers: { apikey: key, Authorization: 'Bearer ' + key } })` — the SDK's default fetch (the runtime's global `fetch`).
- `rawStorage: secureStorage`, `marker` (`installGuard.ts` 119), `clock: { now: Date.now, setTimeout, clearTimeout }` (platform timers; HOST-2 clock contract), `appState: AppState` (React Native's `AppState` satisfies `AppStateSource`, `clients.ts` 5–8), `dataUrl: url`, `publishableKey: key`, `fetch: globalThis.fetch` (Expo's `expo/fetch`; `EXPO_PUBLIC_USE_RN_FETCH` is never set, O-23). The existing `react-native-url-polyfill/auto` import stays as today; the plan's first task probes that `dataClient()` construction succeeds under it (HOST-2 item 1, HG69).
- The host is never disposed in production (it lives for the process; S2-36).

**Data call sites (HOST-2 item 4, B1).** `getSupabase()` keeps its name and becomes a thin shim `{ from(...), rpc(...) }`: each call samples `h = host.ownerHandle()` **when the request is built**, and returns `host.dataClient(h).from(...)` / `.rpc(...)` (anonymous `dataClient(null)` when signed out). Before returning it applies the status rule (O-35): if `h` is owned and `host.sessionStatus(h) === 'unpersisted'`, it calls `host.endSession(h)` (the façade then refuses the request, HOST-2 §3.5). So `features/rides/api.ts`, `rides/rideConfig.ts`, `requests/api.ts` and `onboarding/api.ts` are **unchanged**: their requests are handle-bound by construction, a request built for an owner is refused after that owner is lost (HOST-2 §3.5), and results for a lost owner reach only screens that the route guard has already unmounted (`Stack.Protected`, `_layout.tsx` 69–78). Their wrappers keep mapping a status-0 result to `uncertain` or a loading error, as today. `adaptAuthClient` is deleted (the provider uses the host directly, §3.10).

**`requests/attemptSession.ts`.** `getAttemptSession()`: `h = host.ownerHandle()`; `s = await host.sessionOf(h)`; returns `{ userId, accessToken }` only if `s` is not null and, in the continuation, `host.isOwner(h)` and `host.sessionStatus(h) === 'ok'`; otherwise `null`. Callers (`RideDetailRoute`, `TripsScreen`, `RequestSeatScreen`) are unchanged; the seat transport's own checks are TAW-9's (O-34).

**Email hook `onboarding/useSessionEmail.ts` (O-38, HG39).** On mount and whenever the snapshot's owner handle changes: `h = ownerHandle()`; if `null` → email `''`; else `rev = ++readRev`, `s = await host.sessionOf(h)`, applied only if `rev === readRev`, the hook is mounted and `host.isOwner(h)`. Host events (`host.onEvent`): an owner `auth` event applies its normalized `email` field (never a field of `event.session`) and bumps `readRev` (so an older read cannot overwrite it); `SIGNED_OUT` and ownership loss (`host.onOwnershipLost`) clear the email and bump `readRev`. No `sessionEventRev` or `sessionConfirmed` fence (O-38).

**Root (`app/_layout.tsx`, HG100).** The configuration builds `host = getHost()`, the three data APIs (unchanged factories over the shim) and the providers; `<AuthProvider host={host} providers={…}>`. The `onAuthStateChange` effect (98–107) is replaced by `host.onOwnershipLost(() => clearPendingAttempts())` (unsubscribed on unmount). `clearPendingAttempts` only clears in-memory state, so it is safe inside the host's guarded loss callback. Ownership loss covers every ordinary end, an O-21 end (which emits no SDK `SIGNED_OUT`) and a user switch (a new owner can only follow a loss). `AuthRoutes`' own `signed_out` clearing (54–63) stays.

**Shared test fixture (G80).** HOST-3 adds `__tests__/helpers/hostProviderFixture.tsx`: the real host in HOST-2 mode with the installed `AuthClient` (`fetch` intercepted), the real `secureStorage` over an inspectable `SecureStore` fake with per-key, per-operation fault injection (so the owner's own view and the raw adapter see the same faults), the real marker over a mocked file, a fake AppState, and the real `AuthProvider`. It covers HOST-3's provider tests and gives TAW-9's Task 5.1 (owner-view faults plus an accepted provider tap in one case) a fixture it can reuse; reconciling Task 5.1 with it is part of TAW-9's spec update (O-34 handoff list).

### 3.14 Public API (complete)

Host members used by the app after this card: HOST-1/HOST-2 as merged (`start`, `restart`, `snapshot`, `subscribe`, `ownerHandle`, `isOwner`, `onOwnershipLost`, `canAdmit`, `postOutcome`, `beginSignOut`, `failedSince`, `finishSignOut`, `cleanup`, `dispose`, `lifecycleErrors`, `onEvent`, `sessionEventRev`, `dataClient`, `accessToken`, `dataFetch`, `readSession`, `sessionOf`, `sessionStatus`, `endSession`, `retryCleanup`) plus this card's `beginAttempt`, `beginDerive`, `isDeriveCurrent`, `invalidateDerive`, `hold`, `expireDerive`, `promote`, `abandon`, `clock`, and `snapshot().attempt`. App modules: `getHost()`, the `getSupabase()` shim, `getAttemptSession()`, `useSessionEmail()`, `AuthProvider({ host, providers })`.

## 4. Why an abandoned or failed attempt cannot become usable (H3-AC1, TAW-7 guarantees)

- **In the process:** an abandoned record is retired inside the abandoning transition (§3.6); it was never owner, so no handle, token, event or data request exists for it. A record in `provisioning`/`held` is owner, but no route is published until promotion confirms the marker (§3.5).
- **After a restart** (S1-25), by physical marker value: `verified-v1` is written only by a promotion (§3.5); a pre-existing `verified-v1` is replaced by `signed-out-v1` before any exchange, and a failed replacement abandons before the exchange (§3.3 step 3). So an attempt that never reached §3.5 step 2 leaves a readable non-`verified-v1` marker (or a missing file), and start-up takes its cleaning path; an unreadable existing file takes `startFailed` (S1-25). A promotion whose write landed physically — even if this process reported `'failed'` or crashed before its readback — leaves `verified-v1`, and start-up adopts the user's own saved session (O-36).
- **On the server:** an exchanged session that does not hand off is revoked, best effort, whichever of token and abandonment (or disposal) comes first (§3.6, §3.9).
- **Next attempt:** admission needs no obligation, no pending `mustClean` and no Retry claim; its pre-clear runs behind the previous cleanup and must verify clean before a new session is written (§3.3 step 4, §3.7).

## 5. Data and scope

No database, migration, RPC, grant or dependency change; no new native module; no UI copy or design change. Least-privilege check: n/a (no table, no privileged function).

**Allowed paths for TAW-60** (checked against main `fd8a8e3`, R-4):
- `apps/mobile/src/features/auth/host/attempt.ts` (new), `host/state.ts`, `host/views.ts`, `host/session.ts`, `host/index.ts` (§3.1);
- `apps/mobile/src/features/auth/AuthProvider.tsx` (§§3.10–3.11);
- `apps/mobile/src/lib/supabase.ts` (§3.13);
- `apps/mobile/src/app/_layout.tsx` (§3.13);
- `apps/mobile/src/features/requests/attemptSession.ts` (§3.13);
- `apps/mobile/src/features/onboarding/useSessionEmail.ts` (§3.13);
- tests: `apps/mobile/src/__tests__/auth/**`, `apps/mobile/src/__tests__/helpers/fakeAuthClient.ts` (deleted when no test uses it), `apps/mobile/src/__tests__/helpers/hostProviderFixture.tsx` (new), `apps/mobile/src/__tests__/onboarding/sessionEmail.test.tsx`, `apps/mobile/src/__integration__/auth.integration.test.tsx`.

The data API modules (`features/rides/api.ts`, `rides/rideConfig.ts`, `requests/api.ts`, `onboarding/api.ts`), `installGuard.ts`, `secureStorage.ts`, `providers.ts`, the screens and every other file are **not** in scope and must stay byte-identical (§3.13 keeps them unchanged through the `getSupabase()` shim). The TAW-59 P3 hardening tasks (O-42) touch only `host/session.ts` and `host/data.ts`: `host/data.ts` is added to the allowed paths for those tasks only.

## 6. Observable behaviour changes

Each with a test (§8); the existing-test inventory is in §8.

| Id | Today | After | Basis | Test |
|---|---|---|---|---|
| B1 | Data GETs re-send up to 3 times on 503/520 or a dropped connection | One attempt; the existing `offline`/`failed` display | O-3 (HOST-2) | C2 (one request per build; HOST-2 D-tests) |
| B2 | Start-up has no deadline | Start-up settles within 20 s: `failed` + Retry, or an adopted owner that then runs its own 15 s derive | O-3 (HOST-1) | B3, B9 (HOST-1 start-up tests unchanged) |
| B3 | A provisioning error survives a restart (session re-derived) | After a restart in `held` reached by an ordinary provisioning failure, storage is cleared and the user signs in again; after a failed promotion the restart follows the physical marker (O-36); in-app Retry works as today | O-3, O-36 | A17 |
| B4 | A malformed stored session can be adopted or crash the SDK's first read | Cleared at start-up; Welcome when the cleanup verifies, else `startFailed` + Retry | O-3 (HOST-1) | HOST-1 start-up tests (unchanged) |
| B5 | Expiry: local clear then `signed_out`; a clear failure shows `offline` | Same when clean; an unverified cleanup shows `signed_out` + `failed` + Retry and sign-in is refused until a cleanup verifies | O-3 | B6 |
| B6 | An abandoned sign-in's late session is revoked with SDK `signOut` on the shared client | Revoked with `admin.signOut(token, 'local')` on a dead client; same request, no storage effect | O-3 | A13 |
| B7 | A successful sign-in opens the app; no marker is written at sign-in | The app opens once `verified-v1` is saved and read back; a failed or stalled promotion shows `account_provision_error` + `failed` + Retry until a Retry confirms it (O-36); a late physical success does not open the route in this process | O-9, O-36 | A9, A10, B3 |
| B9 | A background save that fails while idle changes nothing until the next account action (O-11) | The next **observed** status check — the app becomes active, `refresh()`, a remount, or an in-flight read/query completing — ends the session; the user signs in again. The failed owner itself emits no event | O-35 | B5 |
| B10 | A failed exchange shows `signed_out` + its notice at once | `checking` while the abandonment's cleanup runs, then `signed_out` + the same notice; if the cleanup is not verified by its 15 s deadline, `account_provision_error` + `failed` + Retry (today's compensation-failure screen) | O-2 | A12, B2, B6 |
| B11 | After sign-in, while `account_provision_error` is shown (missing row, temporary account error, derive timeout, failed promotion), an owner event re-derives silently and can open the app; an expiry check runs | In `held`, only Retry or a remount acts: background events neither re-derive nor run expiry checks; an expiry is acted on at Retry. Retry is always shown | O-36, **O-46 (owner approved)** | B8 |
| U1 (a) | Existing installs normally hold `verified-v1` (written at first launch) | An existing install with a readable `verified-v1` marker and an adoptable stored session is adopted on the first launch after the update, as today | O-3 | C1 |

Not changes: exchange and sheet notices are today's (F12; sheet notices stay provider-local, O-46); a refused derive keeps today's display (O-44, so HOST-2's proposed B8 is not adopted); the termination timeout keeps today's display (O-45); Retry still re-derives from signed-in screens (§3.11); derive notices for a discarded refresh are today's (§3.10).


## 7. Residuals

HOST-2's R6, R9, R12–R15 carry unchanged (S2 adds none); R13 also applies when bridge attachment at hand-off starts the SDK's initial-session read (S1-41); R14 covers a restart after a promotion ended `'failed'`/`'unpersisted'` with its write landed (§3.5, same user). S1 adds none. Not a residual: a promotion whose marker write lands after `'failed'` makes a restart adopt the user's own session (O-36).

## 8. Tests (S1: A1–A20; S2: B1–B13; S3: C1–C6 and the existing-test inventory)

Real host in HOST-2 mode with the installed `AuthClient` (`fetch` intercepted), real `secureStorage` over an inspectable map, real marker over a mocked file, fake AppState, injectable clock. Per O-40 the behaviour each case asserts is binding; set-up details settle in the plan. Unreachable defensive branches (a fulfilled no-session result, a thrown exchange) use a narrow method seam; reachable ones use the SDK's real classification (S1-24).

| Id | Behaviour |
|---|---|
| A1 | Admission: refused (`null`, nothing changed) when `canAdmit()` is false, a Retry claim is held (while `canAdmit()` stays true as merged), or in a transition, round or clock call; accepted → `state = 'attempt'`, `phase = 'preparing'`. A second `beginAttempt` while a slot exists returns `null`. |
| A2 | Marker: a non-`notVerified` marker is written `signed-out-v1` before any `/token` request; a rejected write abandons with `provider_failed` and sends no `/token` request. |
| A3 | Pre-clear: queued behind a pending cleanup; `incomplete` or refusal abandons and sends no `/token` request. |
| A4 | Exchange results map as today: status ≥ 500, none or `0` (a rejected fetch) → `offline`; 400 → `provider_failed`; SDK `AuthInvalidTokenResponseError` → `offline` (status 500); HTTP 200 with JSON `null` → thrown `TypeError` → `offline`. |
| A5 | (a) A failed `initialize` abandons with `provider_failed`, sends no grant and no revocation. (b) After the grant, a failed read, shape, write or remove on `r`, or a different stored token, abandons and revokes once. (c) The readback itself sends no refresh (no second `/token` before hand-off). |
| A6 | Hand-off: `phase = 'provisioning'`, `ownerHandle()` returns the new handle, bridge attached, ticker reconciled; before hand-off `ownerHandle()` is `null` and `r` delivers no events. |
| A7 | Attempt deadline: `preparing`/`exchanging` → abandon `provider_failed`, `result` settles at once even with a held marker write, pre-clear, initialize, grant or readback; `provisioning` → `held` + `failed`; a success after the deadline cannot hand off. |
| A8 | Derive fencing: a stale `seq` cannot hold or promote; `hold` increments the seq; a held Retry derive has its own deadline and can promote after the attempt deadline; `hold(…, null)` for a missing row. |
| A9 | Promotion success: `state = 'signedIn'`, same handle, `dataClient(h)` returns the same façade by reference; a data request dispatched through `dataClient(h)` before promotion is still pending and completes after it; bridge and ticker untouched; the route is published only after `'committed'` (HG21/HG47). |
| A10 | Promotion: a write that rejects before or after changing the file is decided by the ordered read; other bytes, a rejected read, or the deadline → `held` + `failed`; a later `verified-v1` changes nothing; Retry derives and promotes. |
| A11 | Promotion: `endSession(h)` or dispose during `promoting` → `'stale'` at once; `beginDerive`/`invalidateDerive`/`hold` refused while `promoting`; `persistFailed` → `held` + `'unpersisted'`; the main key removed (SDK sign-out) before the event → `held` + `'failed'`; a same-user refresh during promotion still commits; an expired derive deadline at entry → `'stale'` with no marker I/O; after `endSession` the marker's last write is `signed-out-v1`. |
| A12 | Abandonment: one transition (record retired, slot cleared, `state = signedOut`, `mustClean` set, `abandon:<n>` posted and selected while its cleanup is pending, cleanup ordered as F8); idempotent; unmount in `preparing`/`exchanging` abandons; nothing abandons in `provisioning`/`held`. |
| A13 | Revocation in both orders, and after disposal (token before and after dispose): exactly one `/logout?scope=local` through a dead client; none after hand-off. |
| A14 | Retry claim: an `abandon` outcome with an incomplete cleanup can be retried; Retry is refused during an attempt; admission is refused while a claim is held; a bound claim is released by a higher-seq publication (core unit test). |
| A15 | Consecutive attempt failures get distinct `abandon:<n>` IDs; a `postOutcome` hides neither an obligation nor a pending selected abandonment cleanup. |
| A16 | Dispose in each phase, including a record-less `preparing` slot and during the hand-off delivery: slot cleared, timers cleared, pending operations settled, nothing posted or enqueued afterwards, last committed snapshot returned, a retained earlier snapshot unchanged; no ownership-loss notification on dispose. |
| A17 | Restart, seeded with the actual marker bytes and session: a readable non-`verified-v1` marker or a missing file → cleaning path; an unreadable existing file → `startFailed`; a promotion whose write landed → adopts. |
| A18 | Re-entry: a subscriber calling `abandon`/`hold`/`invalidateDerive` during a round is deferred and re-validated; `beginAttempt`/`beginDerive`/`promote` in a round refuse; `canAdmit()` and `snapshot()` agree after each round. |
| A19 | Owner lifecycle while `held`: AppState changes reconcile the attempt owner's ticker; `endSession(h)` detaches the bridge and aborts its dispatches before one ownership-loss notification, and ends the slot. |
| A20 | TAW-7 next attempt: hold A's grant, time A out, run B to `'committed'`, then release A: exactly one revocation for A, B's storage and ownership unchanged, B adopted on restart (S1-43). |

Provider tests (S2) render the real `AuthProvider` over the real host as above and assert only the public value and observable effects:

| Id | Behaviour |
|---|---|
| B1 | Rendering: each row of §3.10's table from a seeded snapshot, published synchronously on mount; the three cleanup-Retry transitions (Retry running while sign-in is blocked → `checking`; the older request's clean publication reopens admission → the normal `signed_out` while the Retry is still pending; the later Retry publication → its display) (S2-44); `canRetry` per today's formula. |
| B2 | Sign-in: sheet → `authenticating`; sheet failure notices as today (provider-local, not inherited by a new provider; S2-43); a blocking host state during the sheet takes over the display and the sheet result is ignored (S2-25); blank token → `provider_failed`, no admission, not stuck; refused admission → snapshot rendered; a retained Sign in on `startFailed` or a blocking cleanup does nothing; a sheet settling after unmount changes nothing; unmount during `beginAttempt` delivery abandons the slot; two taps → one `/token` request. |
| B3 | Live start-up (not seeded): `starting` → adoption → one explicit owner derive → route; `restart()` the same. Attempt derive → promotion → route only after `'committed'`; missing row → `account_provision_error` + `null`; row error → `offline`; derive timeout in `held` → `failed` via `expireDerive`; a failed or stalled promotion shows Retry, a late physical success does not open the route, a successful Retry opens it only after readback. |
| B4 | Derive disposition per step 1's table at both read positions (first read and post-query), including `refused` → `failed`/`offline` with the owner kept and Retry then ending it (O-44), `discard` → `failed`, `absent` → `endSession` → snapshot; `'live'` and a token change re-read in the same budget; with the token lookup held, and separately the response body held, the public `retry()` settles at the deadline, nothing is dispatched afterwards, and a late answer is dropped. |
| B5 | Failed save (O-35): entry, completion, refusal and deadline settlement each end the session when `unpersisted`; also from `appActive` with no action (B9); a remount ends a failed owner on mount, including during `promoting`. |
| B6 | Cleanup displays: pending → `checking`; incomplete `ended` → `signed_out` + `failed`; incomplete `abandon` → `account_provision_error` + `failed`; the rendered Retry calls `retryCleanup` with the rendered outcome ID and request seq; a stalled native delete still lets the display follow the deadline publication; a second tap while a claim is held does nothing. |
| B7 | Termination (only `signedIn`): `SIGNED_OUT`/`appActive` → one round, after the delivery batch; a second `SIGNED_OUT` during a round is replayed after it; `session`/`'live'` keep; `absent` → end → snapshot; `refused`, `transient` (also on the confirming end) and `timeout` → `offline`, check owed, the next trigger starts a fresh round (O-45); initial-read `discard` silent; an obsolete round submits no end after a revision change or owner change; a refused derive followed by its own queued `SIGNED_OUT` ends at `signed_out` (S2-35). |
| B8 | Triggers: owner events and `refresh()` re-derive silently in `signedIn` (display kept until the result); `TOKEN_REFRESHED` and `SIGNED_OUT` in one delivery batch → termination first; items from an old owner are dropped after an owner change; `held` and other attempt phases ignore events and run no expiry check (B11), but a failed owner is still ended (O-35); `refresh()` resolves when its derive settles; `refresh()` while `signed_out` and idle does nothing. |
| B9 | Remount in each state (a live `held` reached after mount gets no automatic derive; a mount that first observes `held` derives once): host rows from the snapshot without start-up; owner rows → `checking` (no old error flash) + one explicit derive; `promoting` → waits, then `signedIn` route, `held` failure, or ownership loss; `startFailed` Retry → `restart()`. |
| B10 | Unmount in `preparing`/`exchanging` abandons; in `provisioning`/`held` invalidates and aborts the derive (zero late dispatch after a held token lookup resumes); during `promoting` the promotion completes and a remount publishes the route. |
| B11 | Retry dispatch per §3.11's table, including Retry from `needs_profile` and `ready_to_browse` (G11); a refused `retryCleanup` changes nothing; callbacks of an unmounted provider do nothing. |
| B12 | Publication fences (HG33): an owner route is dropped if ownership, `sessionStatus`, the invocation or the deadline changed before publication; a route after `'committed'` is published without a deadline cutoff but not after invalidation or a revision change; a dropped route leads to exactly one fresh explicit derive. |
| B13 | Every provider host call that throws synchronously or rejects settles its invocation once with the step's fault display; no unhandled rejection. |

Call-site tests (S3):

| Id | Behaviour |
|---|---|
| C1 | Production wiring: `getHost()` is memoized; missing env → the configuration screen; the storage key equals today's; an install whose secure storage holds today's session under that key and whose marker reads `verified-v1` starts `signedIn` and routes as today (U1 (a)). |
| C2 | `getSupabase()` shim: a request built while signed in carries the owner's token; one built signed out carries the publishable key only; a request built for an owner that is then lost is refused (status 0 path of the wrapper, as today); a request built for an `unpersisted` owner ends the session; the four API modules are byte-identical to main. |
| C3 | `getAttemptSession()`: owner's `{ userId, accessToken }`; `null` when signed out, after a loss during the read, or when `unpersisted`. |
| C4 | Email hook: reads on mount and on owner change; an `auth` event's email wins over an older read; `SIGNED_OUT` and ownership loss clear it; a read for a lost owner is not applied; no `event.session` field is read. |
| C5 | Root cutoff (HG100): `clearPendingAttempts` runs on an ordinary end, on an O-21 end (no SDK `SIGNED_OUT`) and on a user switch. |
| C6 | TAW-59 P3 hardening (O-42, plan tasks): a rejecting `classify` settles its operation; a throwing `abort()` does not skip the remaining controllers; an invalid `purpose` is refused. |

**Existing tests (H3-AC1, A-AC2 inventory).** Rule: every behaviour an existing test asserts is kept, except the changes in §6 and the owner decisions in §1; a test may change only its set-up (the fake shared SDK client → `hostProviderFixture`) and mechanism-specific assertions named here. The plan maps each assertion.
- **Unchanged:** every test under `__tests__/auth/host/` except `noAppChange.test.ts`; every test outside the auth paths (screens, data APIs, requests, rides, onboarding apart from `sessionEmail.test.tsx`), which mock `useAuth`, `getAttemptSession` or the APIs; `routing.test.tsx`, `providersUnavailable.test.ts` and `providers.test.ts` if they do not mount the provider over the fake client (the plan confirms per file).
- **Deleted:** `__tests__/auth/host/noAppChange.test.ts` (its purpose — no app import of the host before HOST-3 — ends with this card).
- **Re-based on the fixture, same assertions:** `AuthProvider.test.tsx`, `ownership.test.tsx`, `refresh.test.tsx`, `providerScreen.test.tsx`, `sessionEmail.test.tsx`, `auth.integration.test.tsx`; the `installGuard`/`client`/`timeoutMs` props go (§3.10).
- **Mechanism-specific assertion changes (named):** (1) TAW-7 compensation internals — "abandoned compensation: %s", "next exchange recovers pending compensation before creating a session", "a later tree waits for abandoned exchange compensation…", "exchange finishing after unmount is compensated without an account read", "retry refuses an abandoned session until compensation succeeds" — become the same guarantees through abandonment cleanup, pre-clear and the `abandon` Retry (§§3.6–3.7, A12–A14, A20); in "persistent-clear" recovery comes from Retry, not a remount (G11, §3.11). (2) Install-guard paths — "guard failure requires sign-in…", "expired offline session on fresh install is forcibly removed", integration "fresh install clears real SDK storage despite %s…" — become HOST-1's start-up marker path (B2, B4). (3) Termination through the shared client's `signOut({ scope: 'local' })` — "stale termination is ignored; genuine termination uses local scope once", "a revoked current session is terminated locally exactly once", integration "admin revocation signs out exactly once…" — become `endSession` + verified cleanup: the same single clear and `signed_out`, and no `/logout` request on expiry (HOST-2's end sends none; the session was already refused by the server). (4) Timer-based assertions using `timeoutMs` use the host's 15 s on fake timers. (5) Ordering assertions about events during sign-in ("SIGNED_OUT during exchange is checked after settlement", "compensation SIGNED_OUT preserves the provider failure banner") hold through the scheduler (§3.10): no attempt-phase event runs a check (B11). (6) "deferred SIGNED_OUT is processed when a silent refresh times out" holds with termination first.


## 9. Findings disposition (S1, S2, S3)

| Finding | Where |
|---|---|
| G6 admission | §3.3 step 1 |
| G23 who may abandon, derive fencing | §§3.4, 3.6 |
| G24 revocation | §3.6 |
| G66 publication fenced by the live derive; commit across persist failure | §3.5 (no commit state; persist failure ends the session, O-21/O-35) |
| G78 pre-admission failure | §3.6 (provider-local, O-46) |
| G81 deadline scope, timer transition at expiry, held Retry deadline | §§3.2, 3.4, 3.8 |
| HG21/HG47 promotion identity | §3.5, A9 |
| HG33 publish only for a saved session | §3.5 step 4 (S2 completes) |
| HG62 attempt entry readback | §3.3 step 7 |
| HG63 marker before exchange | §3.3 step 3 |
| HG74, HG101 durable promotion | §3.5 |
| HG86 revocation either order | §§3.6, 3.9 |
| HOST-2 §3.8 items 2, 3, 8 | §§3.1, 3.3, 3.7 |
| HOST-2 P3 note 5 (`finish()` during start-up) | No change: every S1 publication requires `signedOut` or `attempt`, never `starting`/`cleaning` |
| TAW-59 final review finding 3 | §3.7 |
| S1 review 1: S1-1 §3.3 step 1; S1-2 §3.2 fence; S1-3 §3.2 re-entry; S1-4 §3.2 settlement; S1-5 §3.4; S1-6 §§3.4–3.5; S1-7 §3.4 `invalidateDerive`; S1-8 §3.5 step 2; S1-9 §3.5 `rev`; S1-10 §3.4 status rule; S1-11 §3.6; S1-12 §3.7; S1-13 §3.3 step 6, F12; S1-14 §3.4; S1-15 §3.3 step 7; S1-16, S1-17 §3.9; S1-18 §§3.3, 3.5, 3.8; S1-19 §3.6; S1-20 §3.3 step 5; S1-21 F8, §3.6; S1-22 §3.7; S1-23 A9, A16, A19; S1-24 §8; S1-25 §4, A17; S1-26 §3.2; S1-27 F4, §3.2. S1 review 2 (O-43): S1-2 §3.2 forward fence deadline; S1-4 §§3.2, 3.3 step 7, 3.9; S1-6 §§3.4, 3.5; S1-7 §3.4; S1-9 §3.5 step 3; S1-13 F10, F12, §3.3; S1-18, S1-37 clock contract (O-43); S1-25 §4, A17; S1-28, S1-29, S1-33, S1-39 §3.5 (non-cancellable promotion); S1-30, S1-31, S1-32, S1-36, S1-40 → §3.10 (S2); S1-34 §3.7; S1-35 §3.7; S1-38 §3.2; S1-41 §7; S1-42 A5; S1-43 A20; S1-44 A9; S1-45 §3.1; S1-46 F10, A4; S1-47 §3.7 | |
| G11 remount recovery, Retry from `needs_profile` | §3.11 (Retry), B9, B11; the remount test change is listed in S3 |
| G65 cleanup display and Retry by outcome kind | §§3.10 table, 3.11, B6 |
| G73 termination timeout recovery | §3.10 Termination: every round ends by its deadline; recovery is the next trigger (O-45 exception) |
| G85 remount distinguishes owner states | §3.11 (snapshot `attempt` + `sessionStatus`) |
| HOST-2 item 4 (façade), item 5 (derive), item 6 (termination), item 8 (cleanup display) | §§3.10, 3.11 |
| HG33, HG34, HG37, HG42, HG61, HG64, HG65, HG99 | §3.10 (HG35, HG61, HG73 idle rules replaced by O-35) |
| S1-30, S1-31, S1-32, S1-36, S1-40 | §§3.10, 3.11 |
| S2 review 2 (O-46): S2-25 local overrides, sign-in; S2-26 local termination notice; S2-27, S2-28 observer + B11; S2-29, S2-30, S2-37 scheduling, Retry table; S2-31 public promises; S2-32 §3.5 step 4; S2-33 `isDeriveCurrent`; S2-34 status-rule order; S2-35 step 1 table; S2-36 ownership loss; S2-38 deadline contract; S2-39, S2-40 deadline timer; S2-41, S2-42 termination (O-46 rule 5); S2-43 provider-local sheet notices; S2-44 B1; S2-45 step 1 table; S2-46..S2-49 left to the plan (O-40) except S2-49 (§3.12) | §§1, 3.4–3.5, 3.10–3.12, 6, 8 |
| S2 review 1: S2-1, S2-11 observer; S2-2 rendering table; S2-3, S2-5 scheduling; S2-4 O-45; S2-6 local overrides; S2-7, S2-12, S2-16 invocations and settlement; S2-8 sign-in; S2-9 status rule first; S2-10 `expireDerive`, deadline timer; S2-13 invalidation; S2-14 `host.clock`; S2-15 envelope; S2-17 discard; S2-18 O-44; S2-19 §6 (B8 not adopted), B4; S2-20 B3/B7; S2-21 B9; S2-22 budgets, B2, B10, U1; S2-23 B3, B9; S2-24 B1, B4, B7, B10, B12 | §§3.10–3.11, 6, 8 |
| G80 shared fixture | §3.13 (TAW-9 reconciles Task 5.1, O-34) |
| HG100 root cutoff | §3.13, C5 |
| HG39 email | §3.13, C4 (with O-38) |
| HOST-2 items 1, 4, 7 | §3.13, C1–C4 |
| O-42 TAW-59 P3 notes 1, 2, 4 | §5, C6 (plan tasks) |

## 10. Contract conformance and criteria mapping

**H7** (sign-in attempt lifecycle): admission §3.3 step 1; marker and pre-clear §3.3 steps 3–4; exchange, readback, hand-off §3.3 steps 5–7; provisioning, fencing, hold §3.4; promotion §3.5; abandonment and revocation §3.6; Retry and cleanup §3.7; ending by retirement or disposal §3.9; provider side §§3.10–3.11. **H10** (attempt part): §3.8 and the derive budget in §3.10; termination and start-up budgets are HOST-2's and HOST-1's, consumed in §3.10.

| Criterion | Sections | Tests |
|---|---|---|
| H3-AC1 behaviour preserved | §§3.3–3.7, 3.10–3.11, 3.13, 4; §8 existing-test inventory | A1–A20, B1–B13, C1–C5, existing suites |
| H3-AC2 bounded results, Retry, no unhandled rejection | §§3.2 (settlement), 3.4, 3.5, 3.8, 3.10 (invocations, deadlines, termination with O-45), 3.11 | A7, A8, A10, A16, B3–B7, B13 |
| H3-AC3 H7 + attempt part of H10 implemented and tested | §§3.1–3.11, this section | A1–A20, B1–B13 |
| H3-AC4 observable changes limited to B1–B7, U1 (a), as amended by owner decisions (B9 by O-35, B10 by O-2, B11 by O-36/O-46; B8 not adopted, O-44) | §6 | as listed per row in §6, C1 |
