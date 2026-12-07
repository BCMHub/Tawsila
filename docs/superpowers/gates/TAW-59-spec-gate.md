# TAW-59 spec gate (HOST-2)

Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md (authoring card TAW-62, scope revision 2: sprint-authoring trial). Before this gate the document was written and reviewed in four scoped sprints, S1–S4. Their records are in .clh/evidence/TAW-62/s{1..4}-*-last.md, and the sprint ledger is in .clh/evidence/TAW-62/accounting-TAW-62.md. Owner exceptions: Fable as the Codex-role reviewer for the S3 and S4 closing checks; the S3 round-5 re-check deferred to this gate. Gate reviewer (owner, 2026-12-07): Codex gpt-6.2-sol (high); if the OpenAI content filter stops a run, Claude Fable runs that attempt. Counters start at attempt 1.
Criteria snapshot: .clh/evidence/TAW-62/criteria-TAW-59-rev1.md sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962.
Spec revision at gate start: afff94a:23453e8de422ca5c660de6ce1d522bd8dd2d6fbd

Attempt: 1   Round: final sprint revision (Claude)
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: afff94a:23453e8de422ca5c660de6ce1d522bd8dd2d6fbd
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Raw output: .clh/evidence/TAW-62/spec-gate-1-raw.jsonl (no last message)
Usage: not reported; charged conservatively at 227,587 (largest full spec gate run, attempt 4; owner decision O-33, integration review 1 finding)
Started: 2026-12-07T09:49:52Z  Ended: 2026-12-07T09:52:58Z (start corrected from 09:16Z per integration review 1)
Notes: Codex stopped with "You've hit your usage limit ... try again at 12:46 PM" (local) before producing a verdict. Fail closed: technical failure, no findings. Consecutive technical failures for this document: 1.
Verdict: TECHNICAL-FAILURE

Attempt: 2   Round: final sprint revision (Claude), retry after technical failure
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: afff94a:23453e8de422ca5c660de6ce1d522bd8dd2d6fbd
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: HG1–HG24. P0: HG1 (bearer check before Expo fetch's async dispatch), HG2 (recovery check can end the owner after a failed SDK reread). P1: HG3–HG14 (chain-fence allowance, same-token grant admission, recovery operation lifetime, timed-settlement races, recovery result table, unchecked bridge sessions, response-observer failures, HOST-1 cleanup clock path, termination budget, derive error mapping, TAW-9 epoch contract, expired-fixture test setup). P2: HG15–HG21. P3: HG22–HG24. Partial: S3-47 partly resolved, S3-48 open (same-token), S3-49 fixed for existing waiters, S3-46 resolved for committed-token cases.
Criteria mapping: H2-AC1 covered except C2 regression (HG17); H2-AC2 open on HG1; H2-AC3 open on HG2–HG14; H2-AC4 covered at spec level.
Raw output: .clh/evidence/TAW-62/spec-gate-2-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-2-last.md
Usage: 210,561 (input 4,876,595 − cached 4,692,992 + output 26,958). Codex cumulative for TAW-62: 1,805,348 / 3,300,000.
Started: 2026-12-07T10:49:24Z  Ended: 2026-12-07T10:59:30Z
Notes: Consecutive technical failures reset to 0. Several findings need owner decisions before repair (HG10 needs a HOST-1 cleanup.ts change outside §5 allowed paths; HG12 derive behaviour; HG13 TAW-9 contract; HG1/HG19 transport scope or residuals). Stopped to ask the owner. Verdict counts: P0=2 P1=12 P2=7 P3=3.
Verdict: FAIL

Owner decisions after attempt 2 (2026-12-07 ~11:10Z, "Yes"): O-21 — a failed session save ends the session at the next action; background recovery, chain fence, recoverPersist, failureRev and epochs withdrawn. O-22 — from attempt 3, only behaviour/safety findings block; test-setup and wording findings are settled during implementation (as O-18 on TAW-61).
Repair 1 (Claude): f0d50e3, blob 2d45f854d8b0409f81d03eb41d39da73713b159c. HG1-HG24 dispositioned in spec §9.

Attempt: 3   Round: repair 1 (Claude)
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: f0d50e3:2d45f854d8b0409f81d03eb41d39da73713b159c
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: prior HG1–HG24: 13 RESOLVED, 5 NO LONGER APPLY (HG3, HG4, HG5, HG9, HG19), 6 OPEN via new items (HG1, HG6, HG11, HG12, HG15, HG21). New HG25–HG51. Blocking (behaviour/safety, O-22): P0 HG25 (Expo iOS native submit after the JS abort check); P1 HG26 (RN fetch ignores redirect 'error'), HG27 (Expo body read on abort), HG28 (endSession no-read branch inside a round), HG29 (expired budget before SDK I/O), HG30 (late timer handle on disposal), HG31 (readSuspect veto too broad), HG32 (pending read after failure can refresh), HG33–HG37 (HOST-3/TAW-9 handoff obligations), HG38 (O-21 end across restart). Non-blocking: HG51 (P1 wording, O-1 "one stable data client"), P2 ×10, P3 ×2.
Raw output: .clh/evidence/TAW-62/spec-gate-3-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-3-last.md
Usage: 206,416 (input 3,200,447 − cached 3,017,728 + output 23,697). Codex cumulative for TAW-62: 2,011,764 / 3,300,000.
Started: 2026-12-07T11:17:19Z  Ended: 2026-12-07T11:26:06Z
Notes: Blocking count flat (14 → 14). Three findings are in Expo's native iOS/Android code, five are obligations on HOST-3/TAW-9 specs, one asks for durability across restart. Stopped to ask the owner (scope of H2-AC2's dispatch boundary, where handoff obligations are gated, O-21 across restart). Verdict counts: blocking P0=1 P1=13.
Verdict: FAIL

Owner decisions after attempt 3 (2026-12-07 ~11:28Z): O-23 — dispatch = hand-off past Expo fetch's JavaScript abort check; native window and body cancel are residual R15; React Native's fetch unsupported. O-24 — HOST-3/TAW-9 obligations (HG33–HG37, HG42) recorded as required inputs, gated by TAW-63 and the TAW-9 update. O-25 — R14 widened to a restart after an O-21 end (HG38).
Repair 2 (Claude): c8d4813, blob f572ef60ce5d03512dd210bac2556e1ba0c16b16. HG25–HG51 dispositioned in spec §9.

Attempt: 4   Round: repair 2 (Claude)
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: c8d4813:f572ef60ce5d03512dd210bac2556e1ba0c16b16
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: prior open items: 28 RESOLVED (corrected from 26 per integration review 1); OPEN HG31, HG36 (P1, downstream under O-24), HG39, HG40 (P2), HG49 (P3). New HG52–HG70. Blocking (behaviour/safety, this card): P0 HG54 (bearer canonical form; OkHttp trims header whitespace); P1 HG52 (retryCleanup refused with no owner), HG53 (handle-bound façade can dispatch with a caller-set key bearer), HG55 (ownership recheck after the raw evidence read), HG56 (NaN deadline or clock sample), HG57 (ordinary end: restart before queued marker/deletes run). Downstream under O-24 (non-blocking here): P1 HG31, HG36, HG60–HG64; P2 HG65. Other non-blocking: P2 HG39, HG40, HG58, HG59, HG66–HG68, HG70; P3 HG49, HG69.
Raw output: .clh/evidence/TAW-62/spec-gate-4-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-4-last.md
Usage: 227,587 (input 4,096,970 − cached 3,895,296 + output 25,913). Codex cumulative for TAW-62: 2,239,351 / 3,300,000.
Started: 2026-12-07T11:33:03Z  Ended: 2026-12-07T11:42:40Z
Notes: Blocking count 14 → 6. HG57 needs an owner decision (extend O-20/R14 to the pending-write window, or add a durable boundary). Stopped to ask. Verdict counts: blocking P0=1 P1=5.
Verdict: FAIL

Owner decisions after attempt 4 (2026-12-07 ~11:45Z): O-26 — R14 widened to a restart before an ordinary end's queued marker write and deletes run (HG57); "Yes, repair and run attempt 5".
Repair 3 (Claude): 7cdfd27, blob 20a0915a22341bc10aca9bf27e484671c6478d71. HG52–HG70 dispositioned in spec §9.

Attempt: 5   Round: repair 3 (Claude)
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: 7cdfd27:20a0915a22341bc10aca9bf27e484671c6478d71
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: prior open items: 19 RESOLVED (corrected from 22 per integration review 1); OPEN HG39, HG40 (P2), HG67 (P2), HG68, HG69 (P3). New HG71–HG81. Blocking (behaviour/safety, this card): P1 HG71 (timed end can return timeout after committing signedOut), HG72 (opts.deadline re-read after validation). Downstream under O-24: P1 HG73–HG75. Other non-blocking: P2 HG76–HG80; P3 HG81.
Raw output: .clh/evidence/TAW-62/spec-gate-5-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-5-last.md
Usage: 192,280 (input 2,874,927 − cached 2,708,352 + output 25,705). Codex cumulative for TAW-62: 2,431,631 / 3,300,000.
Started: 2026-12-07T12:28:37Z  Ended: 2026-12-07T12:38:07Z
Notes: Blocking count 6 → 2, both in-card and local. Repaired automatically (auto-run rule). Verdict counts: blocking P0=0 P1=2.
Verdict: FAIL

Attempt: 6   Round: repair 4 (Claude)
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: b9da141:ad76616e787c204fe124b3e88f80cd15fc163aef
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: prior: 11 RESOLVED; OPEN HG71 (P1), HG74 (P1 downstream), HG40, HG67, HG80 (P2). New HG82–HG91. Blocking (behaviour/safety, this card): P1 HG71 (COMMIT END clears the timer before setting settled; a reentrant clearTimeout can still resolve timeout), HG82 (ordinary end: marker write fails + delete held + exit → same user re-adopted; not covered by R14 a/c), HG83 (reentrant injected clock consumes a Retry deadline before attachment in HOST-1 cleanup). Downstream under O-24: P1 HG74, HG85, HG86. Other non-blocking: P2 HG40, HG67, HG80, HG84, HG87–HG90; P3 HG91.
Raw output: .clh/evidence/TAW-62/spec-gate-6-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-6-last.md
Usage: 223,846 (input 4,896,047 − cached 4,698,112 + output 25,911). Codex cumulative for TAW-62: 2,655,477 / 3,300,000.
Started: 2026-12-07T12:39:17Z  Ended: 2026-12-07T12:49:09Z
Notes: Blocking 2 → 3. HG82 needs an owner residual decision; HG71/HG83 come from a test clock that re-enters the host inside its own calls. One more attempt (~2.88M) fits before the 3.1M stop-and-ask. Stopped to ask. Verdict counts: blocking P0=0 P1=3.
Verdict: FAIL

Owner decisions after attempt 6 (2026-12-07 ~12:55Z): O-27 — R14 as one general rule (restart before all of an end's marker write and deletes have landed; HG82). O-28 — injected clock must not re-enter the host; HOST-1 cleanup.ts unchanged (HG71/HG83). "Yes, repair and run attempt 7" (last attempt before the 3.1M stop-and-ask).
Repair 5 (Claude): a14407e, blob ca70c6e3c1853a3ee56548b26de76815719ff903. HG82–HG91 dispositioned in spec §9.

Attempt: 7   Round: repair 5 (Claude)
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: a14407e:ca70c6e3c1853a3ee56548b26de76815719ff903
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: prior: 10 RESOLVED (incl. HG71, HG82), HG83 NO LONGER APPLIES (O-28); OPEN HG86 (P1 downstream), HG40, HG84 (P2), HG87 (P2 wording). New HG92–HG102. Blocking (behaviour/safety, this card): P1 HG92 (deadline checked before COMMIT END's clock clear; time can pass during the clear), HG93 (a later outcome posted during the end notification hides the pending end-cleanup outcome while admission stays closed; HOST-1 selection), HG94 (clock contract omits finite timestamps; O-21 end reaches cleanup registration with NaN). Downstream under O-24: P1 HG86, HG98–HG101. Other non-blocking: P2 HG40, HG84, HG87, HG95–HG97; P3 HG102.
Raw output: .clh/evidence/TAW-62/spec-gate-7-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-7-last.md
Usage: 224,572 (input 4,734,535 − cached 4,536,960 + output 26,997). Codex cumulative for TAW-62: 2,880,049 / 3,300,000.
Started: 2026-12-07T12:53:05Z  Ended: 2026-12-07T13:03:36Z
Notes: Blocking trend 14 → 6 → 2 → 3 → 3. Last attempt within the 3.1M stop-and-ask line; stopped to ask the owner. Verdict counts: blocking P0=0 P1=3.
Verdict: FAIL

Owner decision after attempt 7 (2026-12-07 ~13:08Z): O-29 — "Fix + narrow check": HG92–HG94 repaired and verified by a Codex check scoped to those fixes and the lines changed since a14407e, instead of another full-document gate; if it finds no blocking item in scope, the spec gate closes (owner exception).
Repair 6 (Claude): 0c989ad, blob 7d32f11249865c6f8fd51d53522bbe843cb795ff. HG92–HG102 dispositioned in spec §9.

Attempt: 8   Round: repair 6 (Claude); narrow check, O-29
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: 0c989ad:7d32f11249865c6f8fd51d53522bbe843cb795ff
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Scope: HG92–HG94 and the diff a14407e..0c989ad.
Findings: HG92, HG94 RESOLVED; HG93 OPEN via HG103. Blocking in scope: P1 HG103 ("Used unchanged" still lists selectOutcome), HG104 (pending preference pins a Retry after an older clean reopens admission). Non-blocking: P2 HG105, HG106; P3 HG107.
Raw output: .clh/evidence/TAW-62/spec-gate-8-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-8-last.md
Usage: 120,266 (input 757,032 − cached 646,784 + output 10,018). Codex cumulative for TAW-62: 3,000,315 / 3,300,000.
Started: 2026-12-07T13:50:10Z  Ended: 2026-12-07T13:53:55Z
Notes: Both blocking items are in the new HG93 selection rule. Repaired (repair 7). Another narrow check (~120K) would cross the 3.1M stop-and-ask line; stopped to ask. Verdict counts: blocking in scope P0=0 P1=2.
Verdict: FAIL

Owner 2026-12-07 ~13:58Z: "Yes, one more narrow check" (crosses the 3.1M stop-and-ask line, under the 3.3M budget). Repair 7: 4fc1ce9, blob 39412059db02e7d840e66afd2d07c88280f35744.

Attempt: 9   Round: repair 7 (Claude); second narrow check, O-29
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: 4fc1ce9:39412059db02e7d840e66afd2d07c88280f35744
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Scope: HG93, HG103–HG107 and the diff 0c989ad..4fc1ce9.
Findings: HG93, HG103, HG105, HG106, HG107 RESOLVED; HG104 OPEN via HG108. Blocking in scope: P1 HG108 (display rule still prescribes `checking` for a pending request after admission reopened; must key on admission being blocked). Non-blocking: P2 HG109 (R14 "may adopt").
Raw output: .clh/evidence/TAW-62/spec-gate-9-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-9-last.md
Usage: 83,816 (input 739,377 − cached 662,784 + output 7,223). Codex cumulative for TAW-62: 3,084,131 / 3,300,000.
Started: 2026-12-07T13:55:31Z  Ended: 2026-12-07T13:58:18Z
Notes: One blocking item, a display-rule wording that Codex prescribed precisely; applied as repair 8. Stopped to ask the owner as promised. Verdict counts: blocking in scope P0=0 P1=1.
Verdict: FAIL

Owner 2026-12-07 ~14:02Z: "One last narrow check". Repair 8: 53e39c0, blob a2fa0c7a9ac343e2e9974254757cb9e75f6d25d5.

Attempt: 10   Round: repair 8 (Claude); final narrow check, O-29
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: 53e39c0:a2fa0c7a9ac343e2e9974254757cb9e75f6d25d5
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Scope: HG104, HG108, HG109 and the diff 4fc1ce9..53e39c0.
Findings: HG104, HG108, HG109 RESOLVED. New: HG110 (P3, wording: recap of the display rule omits "and the selected end request is pending").
Raw output: .clh/evidence/TAW-62/spec-gate-10-raw.jsonl; last message .clh/evidence/TAW-62/spec-gate-10-last.md
Usage: 79,342 (input 631,010 − cached 558,336 + output 6,668). Codex cumulative for TAW-62: 3,163,473 / 3,300,000.
Started: 2026-12-07T13:59:24Z  Ended: 2026-12-07T14:02:00Z
Notes: Spec gate closed under O-29 (full gate attempts 2–7, narrow checks 8–10). After the PASS, HG110's wording (one phrase in §3.6's display recap) and the status line were applied; no other change. Next: owner approval of the spec.
Verdict: PASS

Owner approval 2026-12-07 ~14:05Z: "Specs approved" — TAW-59 spec approved at e9778c8 (blob b32bd4156e32500777470b0ce97cc82fd987f256), including §3.8 item 12 as required inputs for TAW-63/TAW-9 and the O-1 reading. Budget raised to 4.0M Codex (stop-and-ask 3.8M) for the plan.

Integration note (2026-12-07 ~18:20Z): the docs gate on candidate 929ca24 failed (.clh/evidence/TAW-62/docs-gate-929ca24.txt): record format, and the attempt-10 PASS was bound to blob a2fa0c7a while the approved spec is blob b32bd415 (HG110 wording and status line applied after the PASS). Owner decision O-32 ("Codex for both, 4.3M"): earlier blocks reformatted (counts moved from the verdict lines to the Notes lines, check type moved from the Attempt lines to the round text; no facts changed), and a Codex narrow check of the post-PASS change, recorded as attempt 11. Budget 4.3M Codex, stop-and-ask 4.2M.

Attempt: 11   Round: post-PASS wording (HG110) on the approved revision; narrow check, O-32
Document: docs/superpowers/specs/2026-12-07-TAW-59-host-clients-design.md
Revision: e9778c8:b32bd4156e32500777470b0ce97cc82fd987f256
Card binding: criteria snapshot rev 1 H2-AC1..H2-AC4 sha256 88817e31de369f9db8ec3c66fcbf57bfbad2b32ea25fbee53b4c152a02479962; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=0 P2=0 P3=1
Criteria mapping: H2-AC1 -> §§3.3–3.4, 4, 8; H2-AC2 -> §§3.5–3.6, 4, 8; H2-AC3 -> §§3.4–3.6, 3.8, 8; H2-AC4 -> §§3.1, 3.8, 5–6, 8
Raw output: .clh/evidence/TAW-62/postpass-check-raw.jsonl (last message postpass-check-last.md)
Usage: 55842 tokens   Started: 2026-12-07T18:20:52Z  Ended: 2026-12-07T18:22:21Z
Notes: Scope = diff 53e39c0..e9778c8 (one run also covered the plan, attempt 7 there; usage charged once, here). HG110 RESOLVED. HG111 (P3 wording: the status line could read as if the attempt-10 PASS covered e9778c8) left unapplied so the approved blob is unchanged; settled in implementation or a later edit. Codex cumulative for TAW-62: 3,853,874 / 4,300,000.
Verdict: PASS
