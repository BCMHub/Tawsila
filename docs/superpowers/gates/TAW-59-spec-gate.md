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
Started: 2026-12-07T09:16Z  Ended: 2026-12-07T09:52:58Z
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
Notes: Consecutive technical failures reset to 0. Several findings need owner decisions before repair (HG10 needs a HOST-1 cleanup.ts change outside §5 allowed paths; HG12 derive behaviour; HG13 TAW-9 contract; HG1/HG19 transport scope or residuals). Stopped to ask the owner.
Verdict: FAIL (P0=2 P1=12 P2=7 P3=3)

Owner decisions after attempt 2 (2026-12-07 ~11:10Z, "Yes"): O-21 — a failed session save ends the session at the next action; background recovery, chain fence, recoverPersist, failureRev and epochs withdrawn. O-22 — from attempt 3, only behaviour/safety findings block; test-setup and wording findings are settled during implementation (as O-18 on TAW-61).
Repair 1 (Claude): f0d50e3, blob 2d45f854d8b0409f81d03eb41d39da73713b159c. HG1-HG24 dispositioned in spec §9.
