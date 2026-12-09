# TAW-9 plan gate record (append-only)

Attempt: 1   Round: plan 1
Document: docs/superpowers/plans/2026-12-05-TAW-9-logout.md
Revision: 35f1c68 (HEAD 2760d74):ca58cda1281e001b6e5f10ed69e573f342ab6111
Spec revision: e6dcaf851eab66a544f598be87e87d4df21ababf (spec gate PASS, attempt 20)
Card binding: authoringCard=TAW-51 implCard=TAW-9; criteria sha256 470f7bd85c51328e35b2559a0833a1f4fcb2860c415fd7235c1aba85ee9f12ad
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (effort high)
Findings: P0=0 P1=22 P2=0 P3=0   (P-G1..P-G22: dispatch checklist placement; host binding/adapter; tap publication; SDK verdict shape/deadline; marker observation and T4 holds; watchdog dedupe; H5 retry semantics; start-up recovery mutation in render; owner-bound callers incomplete; resume reference validation; seat code assembly errors; dispatch tests vacuous; iOS ingress ordering/closed buffer; Android manifest filter composition; Android Gradle/module lifecycle; two-runtime harness teardown; SDK/flow evidence depth; red/green ordering; Welcome/provider tests; sheet/Profile tests; source scan and paths; integration/device commands)
Criteria mapping: AC1 -> 0, 6-7, 9-15; AC2 -> 0, 5-10, 12-15; AC3 -> 6, 14-15; AC4 -> 2-9, 13-15; AC5 -> 0-1, 10-11, 13, 15
Raw output: /Users/sherifehab/Developer/Tawsila/.clh/evidence/TAW-51/plan-gate-1-raw.txt (final message plan-gate-1-last.md)
Usage: 174,547 tokens   Started: 2026-12-05T08:17:27Z  Ended: 2026-12-05T08:24:17Z
Verdict: FAIL

Attempt: 2   Round: plan 2 (authored by Codex under the owner's one-time exception)
Document: docs/superpowers/plans/2026-12-05-TAW-9-logout.md
Revision: 95eecfa8e094107f79096dac9d9ac42d28a7aac5:6393e326aa39c1d79d1593b0dee11da27f59f4da
Spec revision: e6dcaf851eab66a544f598be87e87d4df21ababf
Author: Codex (GPT-6 variant not reported)   Reviewer: Claude claude-opus-5-5 (independent; owner exception)
Findings: P0=0 P1=1 P2=1 P3=1   (RESOLVED P-G1..P-G22; NEW PG2-1 P1 iOS delivery identity cannot satisfy spec T8 row 3 with the installed URL-only bridge — owner decision + spec/plan amendment; PG2-2 P2 Android D-7 needs a session (TAW-13); PG2-3 P3 Board remount condition)
Criteria mapping: AC1 -> 5, 7, 8, 10; AC2 -> 4-7, 9, 10; AC3 -> 5, 10; AC4 -> 1-7, 10; AC5 -> 0, 7, 8, 10
Raw output: /Users/sherifehab/Developer/Tawsila/.clh/evidence/TAW-51/plan-gate-2-claude-raw.md
Usage: not metered per review; estimate ~120,000 Claude tokens   Started: 2026-12-05T15:30:26Z  Ended: 2026-12-05T15:32:39Z
Verdict: FAIL

Attempt: 3   Round: plan 3 (authored by Codex under the owner's exception)
Document: docs/superpowers/plans/2026-12-05-TAW-9-logout.md
Revision: f0948a4b1b1bbabbca6bef928b23dcd6b1a69ed0:af9a404946f3d0b0920eed1e31d4478886015281
Spec revision: 801cd66e9ebea1101878c2045eeac8574a499b3b (spec gate attempt 21 PASS)
Author: Codex (owner exception)   Reviewer: Claude claude-opus-5-5 (independent)
Findings: P0=0 P1=0 P2=0 P3=0   (RESOLVED PG2-1, PG2-2; PG2-3 no change)
Criteria mapping: AC1 -> 5, 7, 8, 10; AC2 -> 4-7, 9, 10; AC3 -> 5, 10; AC4 -> 1-7, 10; AC5 -> 0, 7, 8, 10
Raw output: /Users/sherifehab/Developer/Tawsila/.clh/evidence/TAW-51/gate-r21-claude-raw.md
Usage: combined with spec attempt 21; estimate ~60,000 Claude tokens total   Started: 2026-12-05T15:40:35Z  Ended: 2026-12-05T15:41:25Z
Verdict: PASS
Approved: (pending owner document approval binding spec 801cd66e, plan af9a4049, criteria 470f7bd8…, Figma 2j3vO1USLBA8XiRpQKCF3H section 300:2829)

Approved: owner (Sherif Ehab) 2026-12-05T15:48:27Z https://app.notion.com/p/42b94bb42447816d984feb13e75d7f01 authoringCard=TAW-51 implCard=TAW-9 spec=801cd66e9ebea1101878c2045eeac8574a499b3b plan=af9a404946f3d0b0920eed1e31d4478886015281 authoringScopeDigest=n/a(manual; no harness card JSON for this manually run card, TAW-5/TAW-8/TAW-29 precedent) implCriteriaHash=470f7bd85c51328e35b2559a0833a1f4fcb2860c415fd7235c1aba85ee9f12ad figma=2j3vO1USLBA8XiRpQKCF3H section 300:2829 (TAW-47; W1 308:3377/308:3464 and V1 308:3419/308:3506 approved 2026-12-04; no revision id recorded)
Owner words (this session, 2026-12-05T15:48:27Z): "approve spec 801cd66e and plan af9a4049 (A1). Record the Codex-author / Claude-review exception (A2). Close TAW-51 with its independent review and push (A3). Approve contract changes A4. O2 wording as recommended. O4-1 to O4-4 approved. Accept R2-a, R2-b, R3, R6, R8, R9a, R9b, R10 and G53."
Checklist A: (1) lane Critical for TAW-9 confirmed, TAW-51 is a docs card; (2) spec gate last block attempt 21 PASS for 801cd66e; (3) plan gate last block attempt 3 PASS, spec revision 801cd66e; (4) AC1-AC5 mapped exactly once in both; (5) no open P0/P1, no unresolved stall; attempts after stops were owner-authorized; (6) gate files, raw outputs and accounting persisted per attempt under .clh/evidence/TAW-51; (7) least-privilege n/a (no table or privileged function).
Independence exception (A2, owner-recorded): spec rounds 19-21 and plan rounds 2-3 were authored by Codex under the owner's one-time exceptions of 2026-12-04/05; Claude reviewed them independently (spec attempts 19-21, plan attempts 2-3). Spec rounds 1-18 and plan round 1 were authored by Claude/Fable and reviewed by Codex. This departs from authoring-workflow section 2 "Claude authors, Codex reviews" for these rounds only; no vendor reviewed its own work.
Owner decisions bound to this approval (recorded here; the gated documents are not edited, so their blobs stay bound):
- O2 L4 wording: "You're signed out on this phone. We couldn't confirm this with Tawsila, but your session was removed here."
- O3 residuals ACCEPTED: R2-a, R2-b, R3, R6, R8, R9a, R9b, R10. G53 (R9a wording should name the start-up rewrite window) accepted as wording; carry into the next spec edit.
- O4 scope for TAW-9 approved: O4-1 caller paths (TripsScreen, RequestSeatScreen, RequestDetailScreen, RideDetailRoute, app/ride/[id]/request.tsx); O4-2 Android ride-link module (modules/ride-link-intake, plugins/withRideLinkIntake.cjs, app.json); O4-3 test fixture src/__tests__/auth/signOutHarness.tsx; O4-4 Android half of D-7 runs after TAW-13 delivers Android sign-in.
- A4 contract changes approved for TAW-57/TAW-58: A5 (extended), A6, A7, Round 20 neutral-marker rewrite, and G10(b) assignment to TAW-57.

Correction and clarification (2026-12-05T15:53:01Z, append-only; from TAW-51 close-out diff review 1):
- Attempt 1 revision: the reviewer named HEAD 2760d74 as the reviewed revision (plan blob ca58cda1, unchanged). 35f1c68 is the authoring commit of that same blob (provenance only).
- Lane reassessment before the plan gate (authoring-workflow section 1(a)): not recorded at the time. Reassessed now: TAW-9 stays Critical (auth/session and persistence triggers). The plan adds an Android native module and manifest change, which is another Critical-class trigger, already covered by the Critical lane and approved in O4-2. No demotion. This is recorded as a late reassessment.
- Scope of the approval relative to the document text: the approval above supersedes these passages without editing the gated blobs:
  - spec section 6 and section 9 O3 ("all pending; none accepted"): R2-a, R2-b, R3, R6, R8, R9a, R9b and R10 are ACCEPTED;
  - spec section 9 O2 and the Figma L4 frame text "We couldn’t reach Tawsila": replaced by the approved O2 copy;
  - spec "proposes A7" and the A5/A6/Round 20 "proposed" wording: approved as contract changes for TAW-57/TAW-58 (A4);
  - plan line 46 ("Include it ... or keep the driver local"): the fixture path apps/mobile/src/__tests__/auth/signOutHarness.tsx is APPROVED (O4-3);
  - plan line 29 ("O3 residuals ... remain pending"): superseded as above;
  - G53 stays deferred to the next spec edit.
  The O4 approval is a document-level scope decision. It does not replace TAW-9's own implementation approval and scope digest, which are still required after TAW-51 and TAW-57 are DONE (Checklist B).
- Approval bindings: authoringScopeDigest=n/a(manual) follows the recorded precedent for manually run authoring cards (TAW-29, TAW-5, TAW-8 approval lines in this repository). The Figma binding is file 2j3vO1USLBA8XiRpQKCF3H, section 300:2829, as approved by the owner on 2026-12-04 (W1/V1), with no version ID recorded. Both remain open for owner confirmation (see TAW-51 close-out report). Until confirmed, the Approved line above stands, with these two bindings marked as precedent-based.
- Independent coverage of the Codex-authored accounting lines (reviewer-coverage rule): Claude reviewed the Codex-authored entries in TAW-9-accounting.md (round 19 start and close-out, round 20 start and close-out, plan round 2 start and close-out, round 21 start and close-out) against the gate records and evidence at candidate bae5c0a+corrections. Times, commits and blobs match, and unreported usage is charged at the full reservation (95,000; 32,000; 160,000; round 21 per its entry). No finding.
- Personal data: the owner's name appears as approver, as in every earlier Tawsila gate record (the owner's chosen practice). No redaction is made, because redacting would rewrite gated blobs.

Owner confirmation (2026-12-05T15:59:00Z, this session): the owner was asked to confirm both bindings (authoringScopeDigest=n/a(manual), following the TAW-29/TAW-5/TAW-8 precedent; and the Figma binding of file 2j3vO1USLBA8XiRpQKCF3H, section 300:2829, as approved 2026-12-04, with no version ID) and replied "yes". Both bindings are confirmed and no longer open.

Correction 2 (2026-12-05T16:03:48Z, append-only; from TAW-51 close-out diff review 2):
- Lane reassessment before the plan gate: contemporaneous evidence exists in the gated plan itself. Plan rounds 2 and 3 (blobs 6393e326 and af9a4049, line 5) state "LANE: Critical — auth/session ownership, durable cleanup and native routing change", and this reassessment was reviewed at plan gates 2 and 3 before the document approval. The plan-gate-1 brief also recorded "lane Critical: auth/session". The late note in Correction 1 confirms that reassessment; it does not replace it. Checklist A item 1 rests on these records.
- Checklist A item 6 is qualified as follows. Gate files and raw reviewer outputs were persisted per attempt. Accounting was persisted per attempt in the external ledger, .clh/evidence/TAW-51/accounting-TAW-51.md. The committed ledger was created at round 19 and back-filled as a roll-up (see TAW-9-accounting.md). Context occupancy for Claude session 1 was not recorded and cannot be recovered.
- O8 and R10: the approval accepts R10, so the O8 status "R10 remains pending" (spec section 9) and the R10 mentions in spec section 8 and plan line 29 are superseded: R10 is ACCEPTED.
- O4 coverage of the remaining spec section 5 paths: apps/mobile/src/app/+native-intent.tsx and apps/mobile/src/features/rides/pendingSharedRide.ts (G37 JS link intake, plan Task 4) were not named in the owner's O4 decision. They remain PROPOSED and must be approved in TAW-9's later exact-scope approval (Checklist B).
- Coverage of the Codex-authored accounting lines: the exact commits reviewed and the result are persisted in .clh/evidence/TAW-51/closeout-claude-coverage-raw.md (commits d02d4ff, 8071e4c, 95eecfa, f0948a4; no finding). This replaces the "bae5c0a+corrections" wording in Correction 1.
- Evidence paths: earlier blocks cite absolute paths under the owner's local checkout. Read them relative to the evidence root, as .clh/evidence/TAW-51/<file>. They are not rewritten, to keep the record append-only.

Correction 3 (2026-12-05T16:08:37Z): Checklist A item 6 is qualified again. The committed ledger now carries a verbatim copy of the external ledger entries (TAW-9-accounting.md appendix). The remaining persistence gaps are: no per-session close-out was recorded for Claude session 1, so it is charged at a conservative estimate; and Claude review usage is estimated, not metered. New records use evidence-root-relative paths. Publishing a sanitized copy of the older absolute paths needs owner approval (P2, open).

Correction 4 (2026-12-05T16:18:44Z, from TAW-51 close-out diff review 4):
- Checklist A item 6: the remaining gaps are that Claude segments S1-S3 and the Claude reviews are charged as estimates (unmetered), and no contemporaneous close-out was written for S1 or S2. See TAW-9-accounting.md, Corrections 4.
- A2 history: the round 7 draft (Fable, commit bc77b81) was never submitted to a gate. The owner paused it, and round 8 replaced it. "Codex reviewed spec rounds 1-18" therefore means the rounds actually submitted (attempts 1-17).
- O4-4 sequencing is settled by the owner's decision. Plan line 272 calls it an "open owner item"; that is superseded. The Android release evidence (D-7 Android) is still due after TAW-13 delivers Android sign-in.

Attempt: 4   Round: TAW-67 plan gate attempt 1 of 2 (lean plan against the built host; FULL review)
Document: docs/superpowers/plans/2026-12-05-TAW-9-logout.md
Revision: 7ef37f4:dbc2364efd9a4f5d2b567401d6556d2a6ef0a1e3
Spec revision: 38f21e2:f8fcc2c3776d815ec4b5bd02871eecead6ec2dcd (owner-approved 2026-12-09 with R14, O-64)
Card binding: authoringCard=TAW-67 implCard=TAW-9; criteria sha256 470f7bd85c51328e35b2559a0833a1f4fcb2860c415fd7235c1aba85ee9f12ad
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=16 P2=12 P3=1
Criteria mapping: AC1–AC5 mapped; D-7 Android release sequence UNCOVERED (PG17)
Raw output: .clh/evidence/TAW-67/plan-gate-1-raw.jsonl; last message .clh/evidence/TAW-67/plan-gate-1-last.md
Usage: 214,171 tokens (input 3,484,659 − cached 3,296,640 + output 26,152)   Started: 2026-12-09T10:41:02Z  Ended: 2026-12-09T10:50:38Z
Notes: Blocking: PG1–PG11, PG13–PG17. Non-blocking: PG12, PG18–PG29. Attempts used: 1 of 2.
Verdict: FAIL

Attempt: 5   Round: TAW-67 plan gate attempt 2 of 2, LAST (narrow: PG1–PG29 and lines changed 7ef37f4..6ffbd0f)
Document: docs/superpowers/plans/2026-12-05-TAW-9-logout.md
Revision: 6ffbd0f:c3ac6025175b93037ea0f7f941404edc5ccbcff6
Spec revision: 38f21e2:f8fcc2c3776d815ec4b5bd02871eecead6ec2dcd
Card binding: as attempt 4
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=2 P1=6 P2=8 P3=1
Raw output: .clh/evidence/TAW-67/plan-gate-2-raw.jsonl; last message .clh/evidence/TAW-67/plan-gate-2-last.md
Usage: 196,138 tokens (input 3,465,868 − cached 3,295,104 + output 25,374)   Started: 2026-12-09T10:52:26Z  Ended: 2026-12-09T11:01:43Z
Notes: RESOLVED: PG1, PG5–PG8, PG10, PG12–PG15, PG17–PG22, PG24, PG27–PG29. Still open blocking: PG2, PG3, PG4, PG9, PG11, PG16. New blocking: PG32, PG33 (P0). Non-blocking open/new: PG23, PG25, PG26, PG30, PG31, PG34–PG37. Plan gate cap 2/2 reached → STOP; owner decides (Tier 2).
Verdict: FAIL

Attempt: 6   Round: TAW-67 plan gate attempt 3 (owner-approved extra after the cap, O-65; narrow: attempt-2 open/new findings and lines changed 6ffbd0f..6b67a1b)
Document: docs/superpowers/plans/2026-12-05-TAW-9-logout.md
Revision: 6b67a1b:c909bd4f262e6a1b121ea8771e9debbde96669f8
Spec revision: 38f21e2:f8fcc2c3776d815ec4b5bd02871eecead6ec2dcd
Card binding: as attempt 4
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=3 P2=4 P3=0
Raw output: .clh/evidence/TAW-67/plan-gate-3-raw.jsonl; last message .clh/evidence/TAW-67/plan-gate-3-last.md
Usage: 176,945 tokens (input 2,520,212 − cached 2,362,880 + output 19,613)   Started: 2026-12-09T11:04:14Z  Ended: 2026-12-09T11:11:30Z
Notes: Blocking: PG4, PG9 (open), PG38 (new). Non-blocking: PG23, PG30, PG39, PG40. Blocking trend 16 → 8 → 3. O-65 extra attempt used → STOP; owner decides (Tier 2). Spend 3,799,495 of HARD 3.9M.
Verdict: FAIL

Attempt: 7   Round: TAW-67 plan gate attempt 4 (second owner-approved extra, O-66; narrow: attempt-3 open/new findings and lines changed e06429d..ad0014b)
Document: docs/superpowers/plans/2026-12-05-TAW-9-logout.md
Revision: ad0014b:059f841586f0aa12685e0b52e67b1cbecff0a2a4
Spec revision: 38f21e2:f8fcc2c3776d815ec4b5bd02871eecead6ec2dcd
Card binding: as attempt 4
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=0 P2=3 P3=1
Raw output: .clh/evidence/TAW-67/plan-gate-4-raw.jsonl; last message .clh/evidence/TAW-67/plan-gate-4-last.md
Usage: 163,391 tokens (input 2,242,588 − cached 2,095,488 + output 16,291)   Started: 2026-12-09T11:13:40Z  Ended: 2026-12-09T11:19:49Z
Notes: Non-blocking, carried to implementation as notes (the plan is not edited after this PASS): PG23 (invoke the retained and remounted signIn callbacks during the hold before checking the counters), PG41 (staged [stage:9] cases live in signOutFlow.test.tsx; Task 3.3 replay uses only the filtered commands), PG42 (superseded-reference case: assert zero host mutations, allow the snapshot read), PG43 (Task 13.1 reuses the Task 5 ownerSql.ts helper). Blocking trend 16 → 8 → 3 → 0.
Verdict: PASS
Approved: (pending owner document approval binding spec f8fcc2c3776d815ec4b5bd02871eecead6ec2dcd, plan 059f841586f0aa12685e0b52e67b1cbecff0a2a4, criteria 470f7bd8…, Figma 2j3vO1USLBA8XiRpQKCF3H section 300:2829)
Approved: owner (Sherif Ehab) 2026-12-09T11:31:15Z https://app.notion.com/p/43194bb424478199a40ed944c3147ad9 authoringCard=TAW-67 implCard=TAW-9 spec=f8fcc2c3776d815ec4b5bd02871eecead6ec2dcd plan=059f841586f0aa12685e0b52e67b1cbecff0a2a4 authoringScopeDigest=bd027ac2b94673418624b9aed257264f5a5a42bd2852d31890c0f654f10af31f implCriteriaHash=470f7bd85c51328e35b2559a0833a1f4fcb2860c415fd7235c1aba85ee9f12ad figma=2j3vO1USLBA8XiRpQKCF3H section 300:2829

Owner exception O-67 (2026-12-09, "Exception, skip final review"): TAW-67 is integrated although the docs gate (CLH-Mobile scripts/tawsila_docs_gate.py, output .clh/evidence/TAW-67/docs-gate-3403da3.txt) fails on three record-format items only: (1) the TAW-51 spec-gate block 'Attempt: 18' records a result word the current gate does not accept (on main since 1efa7b2, before the stricter gate of CLH-19/20; the file is append-only); (2) the spec gate's final block is FAIL because the spec was closed by owner acceptance of R14 (O-64), not by a PASS; (3) the plan PASS block (plan gate attempt 7) has no criteria-mapping line; the reviewer's mapping is in .clh/evidence/TAW-67/plan-gate-4-last.md. The independent exact-commit review is skipped by the same decision (cap 4.1M); the spec and plan content was reviewed in spec gate attempts 22–28 and plan gate attempts 4–7.
