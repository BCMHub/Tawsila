# TAW-60 spec gate (HOST-3)

Document: docs/superpowers/specs/2026-12-08-TAW-60-host-attempts-design.md (authoring card TAW-63, scope revision 2). Before this gate the document was written and reviewed in three scoped sprints, S1–S3, each closed by an owner decision without a further check (O-43, O-46, O-48). Their records are in .clh/evidence/TAW-63/s{1..3}-review-*-last.md, and the sprint ledger is in .clh/evidence/TAW-63/accounting-TAW-63.md. Gate bar (owner O-40): only behaviour/safety findings against the H3 criteria block. Budget (owner O-41): hard 2.5M all-in, at most 4 spec gate attempts, narrow checks included. Gate reviewer: Codex gpt-6.2-sol (high), from CLH-Mobile policies/harness.json task_routing critical_plan_gate. Decision routing during the gate (owner, 2026-12-08): technical decisions go to Fable, product decisions to the owner. Counters start at attempt 1.
Criteria snapshot: .clh/evidence/TAW-63/criteria-TAW-60-rev1.md sha256 b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c.
Spec revision at gate start: d9480a7:15247c46492fa24c5cc6a693ad2c7e4c7993a28f

Attempt: 1   Round: final sprint revision (Claude), full document
Document: docs/superpowers/specs/2026-12-08-TAW-60-host-attempts-design.md
Revision: f997854:15247c46492fa24c5cc6a693ad2c7e4c7993a28f
Card binding: criteria snapshot rev 1 H3-AC1..H3-AC4 sha256 b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=12 P2=4 P3=1
Criteria mapping: H3-AC1 -> §§3.3–3.7, 3.10–3.13, 4, 8; H3-AC2 -> §§3.2, 3.4–3.5, 3.7–3.11, 8; H3-AC3 -> §§3.1–3.11, 8, 10; H3-AC4 -> §§1, 6, 8
Raw output: .clh/evidence/TAW-63/spec-gate-1-raw.jsonl; last message .clh/evidence/TAW-63/spec-gate-1-last.md
Usage: 215,176 tokens (input 3,946,921 − cached 3,756,032 + output 24,287)   Started: 2026-12-08T11:29:43Z  Ended: 2026-12-08T11:38:46Z
Notes: Blocking BEHAVIOUR/SAFETY P1: GT1–GT12 (scheduler and sign-in/restart hand-off, attempt-timer expiry before the first derive, promotion settlement and FIFO identity, sheet invalidation and notice scope, bounded refresh queue and follow-up coalescing, status check on refresh in attempt phases, refusal row vs B11, buffered-event phase boundary, post-dispatch success wording). Non-blocking: GT13–GT17. All technical (no product decision). Consecutive technical failures: 0. Attempts used: 1 of 4.
Verdict: FAIL
