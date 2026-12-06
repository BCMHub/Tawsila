# TAW-57 plan gate (HOST-1)

Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md (authoring card TAW-61), implementing spec docs/superpowers/specs/2026-12-06-TAW-57-host-core-design.md blob 2e58db450d6c9c8aff97552144cad6a4b855e32c (spec gate attempt 12 PASS).

Attempt: 1   Round: 1 (Claude)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 86f2208:3cc22ff758064817c27b1bb7ca2c2299de91821e
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; spec blob 2e58db450d6c9c8aff97552144cad6a4b855e32c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=11 P2=0 P3=0
Criteria mapping: H1-AC1 -> Tasks 4, 5, 8; H1-AC2 -> Tasks 1, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-1-raw.txt (last message plan-gate-1-last.md)
Usage: 141914 tokens   Started: 2026-12-06T07:54:11Z  Ended: 2026-12-06T07:58:36Z
Notes: NEW PG1-PG11.
Verdict: FAIL

Attempt: 2   Round: 2 (Claude)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 56cb4c5:042765c5c6c7125d4228cb1261c4efeb5921846c
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; spec blob 2e58db450d6c9c8aff97552144cad6a4b855e32c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=13 P2=0 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-2-raw.txt (last message plan-gate-2-last.md)
Usage: 117645 tokens   Started: 2026-12-06T08:02:05Z  Ended: 2026-12-06T08:06:47Z
Notes: RESOLVED PG3, PG5, PG6, PG7, PG8. OPEN PG1, PG2, PG4, PG9, PG10, PG11. NEW PG12-PG18. P1 11 -> 13. Next attempt would pass the 1.75M stop-and-ask point; reported to the owner.
Verdict: FAIL

Attempt: 3   Round: 3 (Claude)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: f39bc04:932e2a2a1123cacb4a73305321b7e7067be8d6c5
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; spec blob 2e58db450d6c9c8aff97552144cad6a4b855e32c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=13 P2=0 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-3-raw.txt (last message plan-gate-3-last.md)
Usage: 107303 tokens   Started: 2026-12-06T08:15:20Z  Ended: 2026-12-06T08:20:13Z
Notes: Owner-requested parallel advisory review by Claude Opus 5.5 (same brief + test efficiency): .clh/evidence/TAW-61/plan-review-3-opus.md, P1=3 P2=3 P3=1. RESOLVED PG3-PG9, PG12-PG14, PG16. OPEN PG1, PG2, PG10, PG11, PG15, PG17, PG18. NEW PG19-PG24. P1 13 -> 13. Owner: present results only, no repair until decided.
Verdict: FAIL

Attempt: 4   Round: 4 (Fable, one-off owner exception)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 153ad05:dd21f7e1cfee2eeabedf7ea67032a61787bffceb
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; spec blob 2e58db450d6c9c8aff97552144cad6a4b855e32c; Figma revision n/a
Author: Fable (owner exception 2026-12-06T08:48Z)   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=7 P2=0 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-4-raw.txt (last message plan-gate-4-last.md)
Usage: 153261 tokens   Started: 2026-12-06T08:45:10Z  Ended: 2026-12-06T08:50:52Z
Notes: Parallel owner-requested Opus review: PASS, P3=4 (plan-review-4-opus.md). RESOLVED PG10, PG11, PG17-PG22, PG24, OPG19, OPG21-OPG25, E1-E10. OPEN PG1, PG2/OPG20, PG15, PG23. NEW PG25-PG27. P1 13 -> 7. Results presented to the owner; no repair until decided.
Verdict: FAIL

Attempt: 5   Round: 5 (Claude; scoped sprints A-C closed by owner decisions O-13..O-17)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 583890d:bf55e8c376b69e0f50105335bf01c06603fb26ec
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; spec blob 2e58db450d6c9c8aff97552144cad6a4b855e32c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=4 P2=0 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-5-raw.txt (last message plan-gate-5-last.md)
Usage: 161594 tokens   Started: 2026-12-06T13:42:50Z  Ended: 2026-12-06T13:49:11Z
Notes: Final full review. Parallel owner-requested Fable review (same brief): PASS, P2=1 P3=3 (plan-review-5-fable.md). RESOLVED PG2, PG15, PG23, PG25, PG26; DEFERRED-BY-OWNER PG1 (part), PG27 (part) under O-17. NEW PG28-PG31. Scoped sprint reviews: plan-sprintA/A2/A3/B/B2/B3/C-last.md. Results presented to the owner.
Verdict: FAIL

Attempt: 6   Round: 6 (Claude)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 1cc8632:e24b1f356724f43ab9997be194dbd393d573000c
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; spec blob 2e58db450d6c9c8aff97552144cad6a4b855e32c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=5 P2=0 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-6-raw.txt (last message plan-gate-6-last.md)
Usage: 141929 tokens   Started: 2026-12-06T14:53:58Z  Ended: 2026-12-06T14:59:04Z
Notes: RESOLVED PG29, PG30, FPG28-FPG31; carry-forward resolutions intact. OPEN PG28 (test placement/mutation), PG31 (toString vs Babel). NEW PG32 (unsubscribe under guard), PG33 (first start() during a delivery round), PG34 (synchronous dead-client factory throw). Presented to the owner.
Verdict: FAIL

Attempt: 7   Round: 7 (Claude)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 8fac751:80d495e4e024b44cbab1e0b974e873c19762cca3
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; spec blob 2e58db450d6c9c8aff97552144cad6a4b855e32c; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=1 P2=2 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-7-raw.txt (last message plan-gate-7-last.md)
Usage: 131084 tokens   Started: 2026-12-06T15:01:22Z  Ended: 2026-12-06T15:05:18Z
Notes: Final full review under owner decision O-18 (only behaviour or bypassable-control findings block). RESOLVED PG28, PG31, PG32, PG34; earlier resolutions intact; T1-T22 mapped. OPEN PG33 (D_start must be measured from the accepted start() call, O-18(a)). NEW P2: PG35, PG36. Presented to the owner.
Verdict: FAIL

Attempt: 8   Round: 8 (Claude)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 79f4298:38781e949c3b07c8a6ef2eb6f09ffed255363896
Spec revision (plan gate only): 2f2d2b1:2e58db450d6c9c8aff97552144cad6a4b855e32c
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=0 P2=1 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-8-raw.txt
Usage: 142254 tokens   Started: 2026-12-06T15:47:57Z  Ended: 2026-12-06T15:50:45Z
Notes: Final confirmation under owner decision O-18 after the full review of attempt 7. PG33, PG35, PG36 RESOLVED; attempt-7 resolutions intact; T1-T22 indexed once. Remaining P2 PG37 (apply the Task 9.1 statement allowlist at module scope) and the owner-deferred items O-13..O-17 are recorded for implementation.
Verdict: PASS
Approved: owner (Sherif Ehab) 2026-12-06T16:08:55Z https://app.notion.com/p/42e94bb42447814aabacf38fc59addbb authoringCard=TAW-61 implCard=TAW-57 spec=2e58db450d6c9c8aff97552144cad6a4b855e32c plan=38781e949c3b07c8a6ef2eb6f09ffed255363896 authoringScopeDigest=n/a(manual; no harness card JSON for this manually run card, TAW-51 precedent) implCriteriaHash=eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4 figma=n/a
Approved: owner (Sherif Ehab) 2026-12-06T16:44:25Z https://app.notion.com/p/42e94bb42447814aabacf38fc59addbb authoringCard=TAW-61 implCard=TAW-57 spec=2e58db450d6c9c8aff97552144cad6a4b855e32c plan=38781e949c3b07c8a6ef2eb6f09ffed255363896 authoringScopeDigest=sha256:188ee97305fcf42a5b280be41165ca719036ea9b60099709ae530a2f4bb8001f(.clh/evidence/TAW-61/taw61-approved-scope.txt) implCriteriaHash=eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4 figma=n/a

Attempt: 9   Round: 9 (Claude; SA4 written into the plan by owner decision after close-out review 2)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 68aeafd:19c4ccbb4c66cf3e85c2a4bc6f80b086eab8bfc2
Spec revision (plan gate only): 2f2d2b1:2e58db450d6c9c8aff97552144cad6a4b855e32c
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=1 P2=2 P3=1
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-9-raw.txt (last message plan-gate-9-last.md)
Usage: 111079 tokens   Started: 2026-12-06T16:52:48Z  Ended: 2026-12-06T16:57:00Z
Notes: Full review under O-18. SA4 RESOLVED. NEW PG38 (P1, O-18(b): ordinary cleanup re-entered during timer arming can run out of creation order), PG39, PG37 carried (P2), PG40 (P3).
Verdict: FAIL

Attempt: 10   Round: 10 (Claude)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 03c6c1e:c807f38a47967d4a68558a584d1b30127d1e3e89
Raw output: .clh/evidence/TAW-61/plan-gate-10-raw.txt (no last message)
Usage: 91669 tokens   Started: 2026-12-06T16:57:59Z  Ended: 2026-12-06T16:59:56Z
Notes: Codex gpt-6.2-sol (high) stopped with a usage-limit error (retry after 7:21 PM local) before producing a verdict. Fail closed: technical failure, no findings. Consecutive technical failures for this document: 1.
Verdict: TECHNICAL-FAILURE

Attempt: 11   Round: 10 (retry of attempt 10 technical failure)
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: 03c6c1e:c807f38a47967d4a68558a584d1b30127d1e3e89
Spec revision (plan gate only): 2f2d2b1:2e58db450d6c9c8aff97552144cad6a4b855e32c
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=1 P2=2 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-11-raw.txt (last message plan-gate-11-last.md)
Usage: 141205 tokens   Started: 2026-12-06T17:23:29Z  Ended: 2026-12-06T17:28:01Z
Notes: Full review under O-18. PG38, PG39, PG40, PG37 RESOLVED. NEW PG41 (P1, O-18(b): finishSignOut re-entered from an injected clock.now() during reserve can create a second reservation), PG42, PG43 (P2).
Verdict: FAIL

Owner decision O-19 (2026-12-06, answer "Fix and then close without further reviews"): plan round 11 (aa85d45, blob 8b7c007dda12afc1ac9a582e65cbe2afd0e42905) repairs PG41 (as a whole class: injected clock calls are non-reentrant for every host operation), PG42 and PG43. By owner decision, no further plan gate and no further close-out review run. This is a recorded deviation: the final plan revision has no PASS gate at its exact revision (the last full gate, attempt 11 on 03c6c1e, found P1=1, PG41, now repaired but not re-reviewed). The implementer of TAW-57 treats Task 7.1b and mutation 7.3 (o) as the check of the PG41 repair.

Attempt: 12   Round: 11 (Claude; narrow confirmation by owner exception to O-19, "One narrow PG41 check")
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: aa85d45:8b7c007dda12afc1ac9a582e65cbe2afd0e42905
Spec revision (plan gate only): 2f2d2b1:2e58db450d6c9c8aff97552144cad6a4b855e32c
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=1 P2=1 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-12-raw.txt (last message plan-gate-12-last.md)
Usage: 68698 tokens   Started: 2026-12-06T17:48:49Z  Ended: 2026-12-06T17:50:54Z
Notes: Narrow review of round 11 only. PG41, PG42, PG43 RESOLVED. NEW PG44 (P1: the clock guard refuses a cached finishSignOut, which spec 3.8 requires to return the same request), PG45 (P2: mutation 5.3 (m) masked by the clock guard).
Verdict: FAIL

Attempt: 13   Round: 12 (Claude; final narrow confirmation by owner decision, "One last narrow check")
Document: docs/superpowers/plans/2026-12-06-TAW-57-host-core.md
Revision: a57d5b3:ef78c33bb7891ae83d787e02e6059d5fdac1c316
Spec revision (plan gate only): 2f2d2b1:2e58db450d6c9c8aff97552144cad6a4b855e32c
Card binding: criteria snapshot rev 3 H1-AC1..H1-AC4 sha256 eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4; Figma revision n/a
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (high)
Findings: P0=0 P1=0 P2=0 P3=0
Criteria mapping: H1-AC1 -> Tasks 1, 4, 5, 7, 8; H1-AC2 -> Tasks 1, 2, 5, 6, 7, 8; H1-AC3 -> Tasks 1-9; H1-AC4 -> Tasks 0, 2, 9
Raw output: .clh/evidence/TAW-61/plan-gate-13-raw.txt (last message plan-gate-13-last.md)
Usage: 39737 tokens   Started: 2026-12-06T18:02:49Z  Ended: 2026-12-06T18:03:53Z
Notes: Narrow review of round 12 (attempt 11 was the last full review; attempts 12-13 narrow by owner decision O-19 and its exceptions). PG44, PG45 RESOLVED; PG41 remains closed; no new findings.
Verdict: PASS
Approved: owner (Sherif Ehab) 2026-12-06T18:04:40Z https://app.notion.com/p/42e94bb42447814aabacf38fc59addbb authoringCard=TAW-61 implCard=TAW-57 spec=2e58db450d6c9c8aff97552144cad6a4b855e32c plan=ef78c33bb7891ae83d787e02e6059d5fdac1c316 authoringScopeDigest=188ee97305fcf42a5b280be41165ca719036ea9b60099709ae530a2f4bb8001f implCriteriaHash=eddcacb1004b3e3cab5073680c5d1792f789952a7099b777a1c0999607c8e1f4 figma=n/a
