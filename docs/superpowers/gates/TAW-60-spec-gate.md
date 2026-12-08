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

Attempt: 2   Round: repair 1, narrow check (GT1–GT17 and changed lines)
Document: docs/superpowers/specs/2026-12-08-TAW-60-host-attempts-design.md
Revision: 0c95689:cf7712a1d24e3d55e5c12b90f4c56d24290cece1
Card binding: criteria snapshot rev 1 H3-AC1..H3-AC4 sha256 b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=5 P2=2 P3=0
Criteria mapping: H3-AC1 -> §§3.3–3.7, 3.10–3.13, 4, 8; H3-AC2 -> §§3.2, 3.4–3.5, 3.7–3.11, 8; H3-AC3 -> §§3.1–3.11, 8, 10; H3-AC4 -> §§1, 3.13, 6, 8
Raw output: .clh/evidence/TAW-63/spec-gate-2-raw.jsonl; last message .clh/evidence/TAW-63/spec-gate-2-last.md
Usage: 121,286 tokens (input 1,052,484 − cached 941,056 + output 9,858)   Started: 2026-12-08T11:40:33Z  Ended: 2026-12-08T11:44:16Z
Notes: GT1, GT2, GT4–GT6, GT8–GT10, GT13, GT16, GT17 RESOLVED. Blocking BEHAVIOUR/SAFETY P1: GT3 (endSlot settlement wording), GT7 (queued refresh starvation), GT11 (event cutoff must be host-side for remounts), GT12 (post-dispatch outcomes and C2), GT18 (stale sheet finalizer). Non-blocking: GT14, GT15. All technical. Consecutive technical failures: 0. Attempts used: 2 of 4.
Verdict: FAIL

Attempt: 3   Round: repair 2 and pre-edits, narrow check (GT3, GT7, GT11, GT12, GT14, GT15, GT18 and changed lines)
Document: docs/superpowers/specs/2026-12-08-TAW-60-host-attempts-design.md
Revision: 37520ce:e8f39340ce95bc59b58ee6ce1ce696a7ce6d80e5
Card binding: criteria snapshot rev 1 H3-AC1..H3-AC4 sha256 b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=1 P2=1 P3=0
Criteria mapping: H3-AC1 -> §§3.3–3.7, 3.10–3.13, 4, 8; H3-AC2 -> §§3.2, 3.4–3.5, 3.7–3.11, 8; H3-AC3 -> §§3.1–3.11, 8, 10; H3-AC4 -> §§1, 3.10, 3.13, 6, 8
Raw output: .clh/evidence/TAW-63/spec-gate-3-raw.jsonl; last message .clh/evidence/TAW-63/spec-gate-3-last.md
Usage: 132,173 tokens (input 1,449,312 − cached 1,327,104 + output 9,965)   Started: 2026-12-08T13:14:49Z  Ended: 2026-12-08T13:18:45Z
Notes: GT3, GT11, GT12, GT14, GT18 RESOLVED. Blocking BEHAVIOUR/SAFETY P1: GT19 (aged derive overtaking termination contradicts O-46; GT7 still open through it). Non-blocking: GT20 (restart wording; GT15). Consecutive technical failures: 0. Attempts used: 3 of 4.
Verdict: FAIL

Attempt: 4   Round: repair 3, narrow check (GT19, GT20 and changed lines)
Document: docs/superpowers/specs/2026-12-08-TAW-60-host-attempts-design.md
Revision: 4f8571a:38afc00ddebbf42db4fc0f913a6f9e8859c7e132
Card binding: criteria snapshot rev 1 H3-AC1..H3-AC4 sha256 b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=3 P2=1 P3=0
Criteria mapping: H3-AC1 -> §§3.3–3.7, 3.10–3.13, 4, 8; H3-AC2 -> §§3.2, 3.4–3.5, 3.7–3.11, 8; H3-AC3 -> §§3.1–3.11, 8, 10; H3-AC4 -> §§1, 3.10, 3.13, 6, 8
Raw output: .clh/evidence/TAW-63/spec-gate-4-raw.jsonl; last message .clh/evidence/TAW-63/spec-gate-4-last.md
Usage: 72,371 tokens (input 400,645 − cached 333,056 + output 4,782)   Started: 2026-12-08T13:35:00Z  Ended: 2026-12-08T13:36:57Z
Notes: GT19 RESOLVED. Blocking BEHAVIOUR/SAFETY P1 introduced by the repair-3 queue-timeout fallback: GT21 (timeout can close protected routes for a valid user), GT22 (Retry on that screen is a no-op behind termination), GT23 (per-call timeout drops a shared item). Non-blocking: GT20. Attempt cap (O-41: 4) reached; no further attempt without the owner. Consecutive technical failures: 0.
Verdict: FAIL

Attempt: 5   Round: repair 4 (O-49 scope cut), narrow check (GT20–GT23 and changed lines); owner exception O-49 to the 4-attempt cap
Document: docs/superpowers/specs/2026-12-08-TAW-60-host-attempts-design.md
Revision: 06e376a:cb59e6c4385f7ded97941b9dbd1496257119791d
Card binding: criteria snapshot rev 1 H3-AC1..H3-AC4 sha256 b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=1 P2=0 P3=0
Criteria mapping: H3-AC1 -> §§3.3–3.7, 3.10–3.13, 4, 8; H3-AC2 -> §§1, 3.2, 3.4–3.5, 3.7–3.11, 7, 8; H3-AC3 -> §§3.1–3.11, 8, 10; H3-AC4 -> §§1, 3.10, 3.13, 6, 8
Raw output: .clh/evidence/TAW-63/spec-gate-5-raw.jsonl; last message .clh/evidence/TAW-63/spec-gate-5-last.md
Usage: 92,412 tokens (input 738,177 − cached 651,776 + output 6,011)   Started: 2026-12-08T13:49:12Z  Ended: 2026-12-08T13:51:38Z
Notes: GT20, GT21, GT22, GT23 RESOLVED. Blocking BEHAVIOUR/SAFETY P1: GT24 (repair-4 restart wording "otherwise cleans" overrides HOST-1's storage-preserving startFailed branches). Consecutive technical failures: 0. No further attempt without the owner (O-49 allowed one).
Verdict: FAIL

Attempt: 6   Round: repair 5, narrow check (GT24 and changed lines); budget decision O-50 (last attempt)
Document: docs/superpowers/specs/2026-12-08-TAW-60-host-attempts-design.md
Revision: 58f6f17:dedaf33e231d4ec8dbd7d7299a16fc06d78edd0b
Card binding: criteria snapshot rev 1 H3-AC1..H3-AC4 sha256 b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=1 P2=0 P3=0
Criteria mapping: H3-AC1 -> §§3.3–3.7, 3.10–3.13, 4, 8; H3-AC2 -> §§1, 3.2, 3.4–3.5, 3.7–3.11, 7, 8; H3-AC3 -> §§3.1–3.11, 8, 10; H3-AC4 -> §§1, 3.10, 3.13, 6, 8
Raw output: .clh/evidence/TAW-63/spec-gate-6-raw.jsonl; last message .clh/evidence/TAW-63/spec-gate-6-last.md
Usage: 71,071 tokens (input 312,241 − cached 244,096 + output 2,926)   Started: 2026-12-08T13:53:22Z  Ended: 2026-12-08T13:54:38Z
Notes: GT24 RESOLVED. Blocking BEHAVIOUR/SAFETY P1: GT25 (the repair-5 paraphrase of HOST-1 start-up also catches the revocation snapshot read on the cleaning path). Per O-50 the spec loop stops here and is reported to the owner. Consecutive technical failures: 0.
Verdict: FAIL

Attempt: 7   Round: repair 6, narrow check (GT25 and changed lines); budget decision O-51 (last attempt)
Document: docs/superpowers/specs/2026-12-08-TAW-60-host-attempts-design.md
Revision: 09a4a35:80058d43d94b3823afc0361d6e5cdf4fc2d3662e
Card binding: criteria snapshot rev 1 H3-AC1..H3-AC4 sha256 b609f0b431a5a8b162115674893e9eff8e7b3e57ecf7e8f0c8ebaceb514e691c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=0 P2=0 P3=0
Criteria mapping: H3-AC1 -> §§3.3–3.7, 3.10–3.13, 4, 8; H3-AC2 -> §§1, 3.2, 3.4–3.5, 3.7–3.11, 7, 8; H3-AC3 -> §§3.1–3.11, 8, 10; H3-AC4 -> §§1, 3.10, 3.13, 6, 8
Raw output: .clh/evidence/TAW-63/spec-gate-7-raw.jsonl; last message .clh/evidence/TAW-63/spec-gate-7-last.md
Usage: 52,946 tokens (input 280,500 − cached 229,376 + output 1,822)   Started: 2026-12-08T13:55:36Z  Ended: 2026-12-08T13:56:34Z
Notes: GT25 RESOLVED; no new finding in scope. Spec gate closed (full attempt 1; narrow checks 2–7 under O-40, O-49, O-50, O-51). The spec is not edited after this PASS; any later change needs a re-check. Next: owner approval of the spec.
Verdict: PASS

Owner approval 2026-12-08T14:19:01Z: "approved" — TAW-60 spec approved at 09a4a35 (blob 80058d43d94b3823afc0361d6e5cdf4fc2d3662e), the exact revision of the attempt-7 PASS, including owner decisions O-1..O-49 (O-50 and O-51 are gate-budget decisions by Fable under the owner's delegation, recorded in the accounting, not spec content), residuals R16 and R17, and follow-ups TAW-65 and TAW-66. The binding approval line (spec and plan blobs, scope digest, criteria hash) is recorded after the plan gate. Next: plan.
