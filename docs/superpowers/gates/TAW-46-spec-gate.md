# TAW-46 spec gate (authoring card TAW-48)

Append-only, one block per attempt (CLH docs/process/templates/gate-block.md). Raw reviewer outputs and briefs are kept outside the worktree in the Tawsila checkout under .clh/evidence/TAW-46/.

LANE (implementation card): LANE: Critical — schema migrations, an auth.users trigger and service_role privilege changes on the shared hosted project (confirmed by the owner 2026-12-02). Authoring card TAW-48: LANE: Standard — documentation.

Attempt: 1   Round: 1
Document: docs/superpowers/specs/2026-12-02-TAW-46-design.md
Revision: c2dfc89:5f1395210741c5b73c3abf14fa247b0f22386dca
Card binding: authoring card TAW-48 scope revision 2; criteria snapshot TAW-46 AC1-AC9 (scope revision 2) sha256 57cf3ec360245bb260efa7c04594c748609dd1449a7677594db61601c5b8fd50; Figma n/a
Author: Claude Opus 5.5   Reviewer: Codex CLI 0.171.0, gpt-6.2-sol, reasoning effort high (task_routing critical_plan_gate)
Findings: P0=1 P1=18 P2=1 P3=0 (P0: F1 CLI login-role bootstrap is a hosted write before the AC4 backup. P1: F2 AC1 rationale and project-target match; F3 Checklist B and worktree binding; F4 dump coverage/consistency; F5 restore unverified; F6 effective push role and privileges checked too late; F7 service_role SELECT depends on default ACLs; F8 deletion target and signup window; F9 push failure handling vs once-only; F10 scheduler clock/window; F11 throwaway Auth proof ordering and approvals; F12 WhatsApp comparison can pass after a change; F13 evidence allowlist and personal data; F14 AC9 loads must be owner-run; F15 device flow to two usable accounts; F16 phone flag checks and exact reversal; F17 legal/catalogue reversal; F18 test ride cancellation timing; F19 close-out partial states. P2: F20 overstated facts)
Criteria mapping: exhaustive, AC1 to AC9 each mapped once, none UNCOVERED
Raw output: .clh/evidence/TAW-46/spec-gate-1-raw.txt (Tawsila checkout); brief spec-gate-1-brief.md; last message spec-gate-1-last.md
Usage: 95,733 tokens (reported by Codex CLI)   Started: 2026-12-02T19:3xZ   Ended: 2026-12-02T19:47:55Z
Verdict: FAIL

Attempt: 2   Round: 2
Document: docs/superpowers/specs/2026-12-02-TAW-46-design.md
Revision: fd753d2:550ce7f1d78db4975fe54308208c224c0d84343d
Card binding: authoring card TAW-48 scope revision 2; criteria snapshot TAW-46 AC1-AC9 (scope revision 3) sha256 8f8cec19646ad75a88d1658aed27b586987d4c192662aedd53760f63cef471af; Figma n/a
Author: Claude Opus 5.5   Reviewer: Codex CLI 0.171.0, gpt-6.2-sol, reasoning effort high (task_routing critical_plan_gate)
Findings: P0=1 P1=20 P2=0 P3=0 (round 1: F1 (owner D9), F3, F20 resolved; F2, F4-F19 open (P1). New: P0 F21 Simulator Google sign-in before the backup is a hosted write; P1 F22 execution worktree link/toolchain paths; F23 drill isolation and disposal; F24 per-checkpoint recovery and rollback wording)
Criteria mapping: exhaustive, AC1 to AC9 each mapped once, none UNCOVERED
Raw output: .clh/evidence/TAW-46/spec-gate-2-raw.txt (Tawsila checkout); brief spec-gate-2-brief.md; last message spec-gate-2-last.md
Usage: 77,360 tokens (reported by Codex CLI)   Started: 2026-12-02T19:5xZ   Ended: 2026-12-02T19:58:53Z
Verdict: FAIL
Owner decision after this round: D10 "Mac practice restore" (local drill proves the backup; hosted restore follows the documented procedure and stays unproven, risk accepted by the owner).

Attempt: 3   Round: 3
Document: docs/superpowers/specs/2026-12-02-TAW-46-design.md
Revision: 6612463:b76dba598162bec662accb9b4e41b52e049beec4
Card binding: authoring card TAW-48 scope revision 2; criteria snapshot TAW-46 AC1-AC9 (scope revision 3) sha256 8f8cec19646ad75a88d1658aed27b586987d4c192662aedd53760f63cef471af; Figma n/a
Author: Claude Opus 5.5   Reviewer: Codex CLI 0.171.0, gpt-6.2-sol, reasoning effort high (task_routing critical_plan_gate)
Findings: P0=1 P1=21 P2=0 P3=0 (resolved: F1, F3, F16, F19, F20. Open P1: F2, F4-F15, F17, F18, F21-F24. New: P0 F26 ride status is 'scheduled' not 'open'; P1 F25 intra-experiment FK wa_messages->wa_contacts; F27 Add user does not exercise end-user sign-up)
Criteria mapping: exhaustive, AC1 to AC9 each mapped once, none UNCOVERED
Raw output: .clh/evidence/TAW-46/spec-gate-3-raw.txt (Tawsila checkout); brief spec-gate-3-brief.md; last message spec-gate-3-last.md
Usage: 85,906 tokens (reported by Codex CLI)   Started: 2026-12-02T20:2xZ   Ended: 2026-12-02T20:31:57Z
Verdict: FAIL
Stall rule (CLH-16 review pass rule): P1 did not fall for two consecutive rounds (18, 20, 21) and F2, F4-F15, F17, F18 stayed open after two repairs. Escalated to the owner before round 4.

Attempt: 4   Round: 4
Document: docs/superpowers/specs/2026-12-02-TAW-46-design.md
Revision: 9f5e467:8c8e2b71e92a870a8fe1c071b6ad44d245dd204b
Card binding: authoring card TAW-48 scope revision 2; criteria snapshot TAW-46 AC1-AC9 (scope revision 3) sha256 8f8cec19646ad75a88d1658aed27b586987d4c192662aedd53760f63cef471af; Figma n/a
Author: Claude Fable (repair dcf3b51, owner-requested one-off after the round-3 stall) and Claude Opus 5.5 (D11 edit)   Reviewer: Codex CLI 0.171.0, gpt-6.2-sol, reasoning effort high (task_routing critical_plan_gate)
Findings: P0=0 P1=14 P2=0 P3=0 (resolved: F1, F3, F7, F8, F10, F11, F13, F15, F16, F18-F22 partly, F25-F27; open P1: F2, F4, F5, F6, F9, F12, F14, F17, F23, F24; new P1: F28 migration window before W2, F29 allowlist projections, F30 launch legal/community exact keys, F31 single-batch guarded phone update)
Criteria mapping: exhaustive, AC1 to AC9 each mapped once, none UNCOVERED
Raw output: .clh/evidence/TAW-46/spec-gate-4-raw.txt (Tawsila checkout); brief spec-gate-4-brief.md; last message spec-gate-4-last.md
Usage: 94,297 tokens (reported by Codex CLI)   Started: 2026-12-02T20:5xZ   Ended: 2026-12-02T21:04:04Z
Verdict: FAIL

Attempt: 5   Round: 5
Document: docs/superpowers/specs/2026-12-02-TAW-46-design.md
Revision: 3fd9cb1:0b7aa8a215f344fbe99e055e458f2ab3963141ae
Card binding: authoring card TAW-48 scope revision 2; criteria snapshot TAW-46 AC1-AC9 (scope revision 3) sha256 8f8cec19646ad75a88d1658aed27b586987d4c192662aedd53760f63cef471af; Figma n/a
Author: Claude Fable (owner-requested repair)   Reviewer: Codex CLI 0.171.0, gpt-6.2-sol, reasoning effort high (task_routing critical_plan_gate)
Findings: P0=1 P1=12 P2=0 P3=0 (open P1: F4, F5, F23, F24, F29; new: P0 F32 private folder used before it is created; P1 F33 trigger enablement and secret hash canonical form; F34 app reopen side effects; F35 SQL Editor role transitions qualified before W1; F36 bind request to the W10 rider; F37 R3/R4 retest entry states; F38 community removal or replacement at launch; F39 launch guards inside the transactions)
Criteria mapping: exhaustive, AC1 to AC9 each mapped once, none UNCOVERED
Raw output: .clh/evidence/TAW-46/spec-gate-5-raw.txt (Tawsila checkout); brief spec-gate-5-brief.md; last message spec-gate-5-last.md
Usage: 85,526 tokens (reported by Codex CLI)   Started: 2026-12-02T21:0xZ   Ended: 2026-12-02T21:19:20Z
Verdict: FAIL

Attempt: 6   Round: 6
Document: docs/superpowers/specs/2026-12-02-TAW-46-design.md
Revision: 141d5a1:ebfc9deb0ba60a7637d19b5760acc96980126b99
Card binding: authoring card TAW-48 scope revision 2; criteria snapshot TAW-46 AC1-AC9 (scope revision 3) sha256 8f8cec19646ad75a88d1658aed27b586987d4c192662aedd53760f63cef471af; Figma n/a
Author: Claude Fable (owner-requested repair)   Reviewer: Codex CLI 0.171.0, gpt-6.2-sol, reasoning effort high (task_routing critical_plan_gate)
Findings: P0=1 P1=15 P2=0 P3=0 (open P1: F4, F5, F23, F24, F26, F39; new: P0 F40 drill managed-schema export carries the auth trigger without its function; P1 F41 rewrite rules and historical FK inventory; F42 W2 settlement; F43 W5/W6 guards inside the transaction; F44 W1/W7-W13 recovery branches; F45 query-role RLS visibility; F46 paused project restore before backup; F47 drill password and Docker storage; F48 manifest differences vs allowlist; F49 R1/R5 recovery wording)
Criteria mapping: exhaustive, AC1 to AC9 each mapped once, none UNCOVERED
Raw output: .clh/evidence/TAW-46/spec-gate-6-raw.txt (Tawsila checkout); brief spec-gate-6-brief.md; last message spec-gate-6-last.md
Usage: 82,972 tokens (reported by Codex CLI)   Started: 2026-12-03T05:3xZ   Ended: 2026-12-03T05:44:46Z
Verdict: FAIL
Stall rule: P1 rose (12 to 15) and F4, F5, F23, F24 stayed open after more than two repairs. Escalated to the owner before round 7.

Owner shrink (2026-12-03): TAW-46 scope revision 4 (D12): existing tawsila-dev data is test data; simple backup, restore documented not rehearsed; WhatsApp presence check only; AC8/AC9 moved to TAW-49. Criteria snapshot rev4 sha256 d4cee294bcadcff5018b872fb914d7a1953665fb9f20d7c1ea5b3c2e038ba0ba.

Attempt: 7   Round: 7
Document: docs/superpowers/specs/2026-12-02-TAW-46-design.md
Revision: a1b6718:be8cca4e8e56103c3279f463660344414719581e
Card binding: authoring card TAW-48; criteria snapshot TAW-46 AC1-AC7 (scope revision 4) sha256 d4cee294bcadcff5018b872fb914d7a1953665fb9f20d7c1ea5b3c2e038ba0ba; Figma n/a
Author: Claude Fable (owner-requested slim-down)   Reviewer: Codex CLI 0.171.0, gpt-6.2-sol, reasoning effort high (task_routing critical_plan_gate)
Findings: P0=0 P1=14 P2=0 P3=0 (open: F5, F9, F37, F41, F42, F44, F49; new: F50 link bootstrap vs wrapper; F51 backup completeness details; F52 raw-output paths; F53 fresh run folder and ACLs; F54 cron visibility and identities; F55 Metro/env used at W3; F56 service_role schema USAGE)
Criteria mapping: exhaustive, AC1 to AC7 each mapped once, none UNCOVERED
Raw output: .clh/evidence/TAW-46/spec-gate-7-raw.txt (Tawsila checkout); brief spec-gate-7-brief.md; last message spec-gate-7-last.md
Usage: 122,529 tokens (reported by Codex CLI)   Started: 2026-12-03T05:5xZ   Ended: 2026-12-03T06:08:41Z
Verdict: FAIL
Stall rule: F5, F9, F37, F41, F42, F44, F49 open after more than two repairs. Escalated to the owner.

Lane change (2026-12-03): owner moved TAW-46 to LANE: Standard ("Move to Standard lane"); no further spec/plan gate. Owner then asked: "give it final review by codex". Final runbook review (Standard-lane bar: concrete errors only), Codex CLI 0.171.0, gpt-6.2-sol, high, read-only:
- Attempt 1 a2ad513:5cceebec: FAIL P0=2 P1=6 (R1-R8), fixed in 747fee9.
- Attempt 2 747fee9:737a90b8: FAIL P0=1 (R1 dotenv precedence), fixed in 8da5f11.
- Attempt 3 8da5f11:d2305ce0: FAIL P1=1 (R9 dump output format), fixed in 2dbb5d0.
- Attempt 4 2dbb5d0:3439afe6: FAIL P1=2 (R10 restore target, R11 job window), fixed in 4d304c8.
- Attempt 5 4d304c8:56e29dde71a67881d62fe8b0db65ce1b25ce0212: PASS (P0=0 P1=0 P2=0 P3=0; mapping AC1-AC7 exhaustive). Raw outputs .clh/evidence/TAW-46/final-review-1..5-raw.txt.
- Owner-requested Fable quick read-only review of 4d304c8: no blocking issues; grep -c exit-code trap and two setup gaps; owner: "yes apply the fixes and run codex". Fixed in 1f0df7f.
- Attempt 6 1f0df7f:227d1c87: FAIL P1=1 (expo run:ios launches the app), P2=1; fixed in 85258c0.
- Attempt 7 85258c0:a84a7d7e: FAIL P1=1 (no iOS workspace in a fresh worktree); fixed in e3d573f and 353fd07.
- Attempt 8 353fd07:6d7681cdd52365345f7733526ce5a2dba9807041: PASS (P0=0 P1=0 P2=0 P3=1: two README citations should read supabase/README.md:55 and supabase/README.md:23; left as recorded so the approved blob stays unchanged). Mapping AC1-AC7 exhaustive. This is the runbook blob for the owner's approval.
