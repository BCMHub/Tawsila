# TAW-9 authoring accounting

Earlier sessions are recorded in the TAW-51 evidence ledger and the append-only spec gate history.

## Spec revision 19 · attended authoring · TAW-51 for TAW-9

- Started 2026-12-04T20:11:02Z on the clean authoring branch at `dd27fb9`. The source spec is `199dc3f:59ccca3c5612937a46e7a43b5ccd3ccfd1adffef`.
- Sherif Ehab approved in this conversation: “Have Codex write this spec revision as a one-time exception, with an independent reviewer still required.” This authorization covers the logout spec repair only. The separate review budget remains paused. Authoring marker: TAW-51.
- Author: Codex (GPT-6, attended). Reserved estimate: 95,000 authoring tokens including source inspection and output. Review attempts remain at 17, with 2,219,194 reported Codex gate tokens and 1,037,387 historical Fable authoring tokens. This session is tracked separately as authoring.

## Review attempts 18 and 19

- Attempt 18 (Codex gpt-6.2-sol, started 2026-12-05T07:11:36Z): stopped by the owner before a result. No usage reported. Partial raw kept in evidence. Codex gate cumulative stays at 2,219,194 as reported.
- Attempt 19 (Claude claude-opus-5-5, independent review under the owner's one-time authorization): 2026-12-05T07:26:42Z to 2026-12-05T07:36:49Z. Usage not metered per review; estimate ~180,000 Claude tokens. Verdict FAIL, P1=1 (G52). The Codex review budget stays paused.

## Round 20 · TAW-51 authoring for TAW-9 · G52

- Started 2026-12-05T07:55:49Z UTC on HEAD `57f613b` (spec `51e862fa742be84fe30b02ea51cbe16ec362ce6c`). Codex (gpt-6.2-sol), attended authoring. Reserved 32,000 tokens for the owner-authorized G52 repair and checks.

- Authoring finished 2026-12-05T07:57:35Z UTC. G52 repair and mechanical checks complete. Candidate spec blob `e6dcaf851eab66a544f598be87e87d4df21ababf`. Usage was unmetered. Charged the full 32,000-token authoring reservation as a conservative estimate. Independent review pending.

## Review attempt 20

- Attempt 20 (Claude claude-opus-5-5, independent review of round 20): 2026-12-05T08:01:13Z to 2026-12-05T08:02:07Z. Usage not metered per review; estimate ~40,000 Claude tokens. Verdict PASS (P0=0, P1=0, P3=1 G53). The Codex review budget stays paused.

## Plan authoring (Claude)

- 2026-12-05T08:03Z to 08:12:14Z. Claude claude-opus-5-5 authored `docs/superpowers/plans/2026-12-05-TAW-9-logout.md` against spec blob e6dcaf85 (owner "approved"). Commit 35f1c68, plan blob ca58cda1281e001b6e5f10ed69e573f342ab6111. Usage not metered; estimate ~120,000 Claude tokens. Plan gate not started (reviewer choice pending; Codex review budget paused).
- Plan gate attempt 1 (Codex gpt-6.2-sol): 174,547 tokens, FAIL P1=22. Codex gate cumulative 2,393,741.

## Plan round 2 · TAW-51 authoring for TAW-9

- Started 2026-12-05T15:14:46Z UTC on HEAD `9eeee36`. Codex (GPT-6 API session, exact variant not reported), attended authoring under Sherif Ehab’s 2026-12-05 one-time exception. Reserved 160,000 tokens (conservative input and output estimate). Existing authoringOpen: TAW-51.

- Finished 2026-12-05T15:28:26Z UTC. Round 2 authoring candidate `6393e326aa39c1d79d1593b0dee11da27f59f4da` against spec `e6dcaf851eab66a544f598be87e87d4df21ababf`. Mechanical coverage, scratch typecheck and installed transport probes passed. iOS delivery identity and delivered-host requirements are recorded in the plan. Usage was unmetered. Charged the full 160,000-token authoring reservation as a conservative estimate, separate from the 2,393,741-token Codex gate ledger. Independent review remains pending.
- Plan gate attempt 2 (Claude, 2026-12-05T15:32:39Z): FAIL P1=1 (PG2-1 iOS delivery identity, owner decision). Estimate ~120K Claude.

## Spec round 21 and plan round 3 · TAW-51 authoring for TAW-9

- Started 2026-12-05T15:35:15Z UTC on HEAD `b854da2`. Codex (GPT-6 API session, exact variant not reported), attended authoring under Sherif Ehab’s 2026-12-05 one-time exception. Reserved 64,000 tokens (conservative input and output estimate). Existing authoringOpen: TAW-51.

- Finished 2026-12-05T15:39:32Z UTC. Spec round 21 candidate `801cd66e9ebea1101878c2045eeac8574a499b3b` and plan round 3 candidate `af9a404946f3d0b0920eed1e31d4478886015281`. Document checks and installed Router commit-boundary probe passed. PG2-1 uses the owner’s iOS first-commit rule; PG2-2 sequences the Android release evidence after TAW-13. Usage was unmetered. Charged the full 64,000-token reservation as a conservative authoring estimate, separate from gate usage. Independent review remains pending.
- Spec gate 21 + plan gate 3 (Claude, 2026-12-05T15:41:25Z): both PASS. Estimate ~60K Claude.

## Roll-up and corrections (2026-12-05T15:53:01Z, from TAW-51 close-out diff review 1)

The per-attempt detail for spec attempts 1-17, the Fable sessions and the Claude authoring sessions is in the external ledger .clh/evidence/TAW-51/accounting-TAW-51.md, written contemporaneously. The committed roll-up follows.

| Item | Usage |
|---|---|
| Spec gate attempts 1-17 (Codex gpt-6.2-sol, reported) | 2,219,194 |
| Spec gate attempt 18 (Codex, cancelled, not reported) | 130,000 (estimate, full reservation) |
| Plan gate attempt 1 (Codex, reported) | 174,547 |
| TAW-51 diff review 1 (Codex, reported) | 102,030 |
| **Codex review total** | **2,625,771** |
| Spec attempts 19, 20, 21 and plan attempts 2, 3 (Claude reviews, not metered) | ~400,000 (estimates: 180,000 + 40,000 + 120,000 + 60,000) |
| Fable authoring (rounds 3-7, 14) | 1,037,387 (reported) |
| Codex authoring (spec 19-21, plan 2-3) | 95,000 + 32,000 + 160,000 + round 21 entry (estimates) |
| Claude authoring sessions (rounds 1-2, 8-13, 15-18, plan 1) | not metered per session; context occupancy not recorded for session 1 (gap noted) |

Combined review budget: Codex 2,625,771 plus Claude ~400,000. The owner's 300K cap for remaining spec work was exceeded under explicit owner instructions after the cap (rounds 19-21 and the plan, 2026-12-05).

## Corrections 2 (2026-12-05T16:03:48Z, from TAW-51 close-out diff review 2)

- Attempt 18 charge basis: the 130,000 figure is a reconstructed estimate. Before starting attempt 18 (2026-12-05T07:11:36Z), Claude told the owner the review "should cost about 130K Codex tokens". No numeric reservation was written to the evidence at that time; spec-gate-18-start.txt holds only the timestamp. The basis is attempts 16 and 17 (131,828 and 126,390), and the estimate is charged in full because no usage was reported.
- Spec round 19 close-out (Codex), restated from the external ledger: finished 2026-12-05T07:15:54Z, commit d02d4ff, spec blob 51e862fa; usage not reported; 95,000 charged (the full reservation).
- Codex authoring for spec round 21 and plan round 3: 64,000 charged (the full reservation, commit f0948a4). Codex authoring total: 95,000 + 32,000 + 160,000 + 64,000 = 351,000 (estimates).
- Claude session 1 (2026-12-03T20:12:50Z to the session's compaction on 2026-12-04): close-out not recorded at the time. Tokens and context occupancy are unrecoverable and recorded as unknown; no figure is charged.
- TAW-51 diff review 2 (Codex, reported): 102,503. Codex review total: 2,728,274.

## Appendix: per-session and per-attempt entries copied from the external ledger (2026-12-05T16:08:37Z)

Copied from .clh/evidence/TAW-51/accounting-TAW-51.md as it stood at 2026-12-05T16:08:37Z. Absolute paths are rewritten relative to the repository root. The entries are reproduced as originally written.

### TAW-51 accounting (authoring card A for TAW-9)

authoringOpen: TAW-51 (attended serialization check under repo-admin, 2026-12-03T20:12:50.559Z): state root entries ["evidence","locks","spike"]; locks held during check: 1 (this one); no reservations, checkpoints or invocations exist; no harness card is prepared or dispatched for the Tawsila repo; no other authoring card is open. No stale marker.

- Session 1 (Claude, claude-opus-5-5): started 2026-12-03T20:12:50.559Z. Budget: compact; Codex stop-and-ask at 1,000,000 cumulative. Gate routing: read from CLH task_routing before each dispatch.
- Owner standing order 2026-12-03T20:19:31Z: "continue without asking till spec and plan pass" (covers gate rounds and the 1M stop-and-ask threshold until both gates PASS; stall stops still reported).
- Spec gate attempt 1 (round 1): started 2026-12-03T20:19:01Z, Codex CLI 0.171.0, gpt-6.2-sol, effort high (task_routing critical_plan_gate), codex exec --sandbox read-only, stdin /dev/null, timeout 25 min; spec commit 1e7dd07 blob d1fac18511eaac1a5ed012309fad893bb7529ee9; criteria sha256 470f7bd8…12ad.
  - ended 2026-12-03T20:21:59Z; reported 80,777; FAIL (P0=0 P1=12). Cumulative Codex: 80,777 / 1,000,000.
- Spec gate attempt 2 (round 2): started 2026-12-03T20:27:05Z; same command; spec commit 78df92c blob 9cc8bfbab0b6814838480d6d4c8b6cd71a54ce0b.
- Owner decision 2026-12-03T20:29:05Z: "lets use fabel instead of opus 5.5 as higher model since we have a huge p1" — Fable authors the TAW-9 spec/plan repairs from round 2's findings on (Codex stays reviewer; Fable tokens reported separately).
  - ended 2026-12-03T20:33:52Z; reported 115,987; FAIL (P0=0 P1=13; P1 12→13, 3 resolved, 4 new). Cumulative Codex: 196,764 / 1,000,000.
- Owner decision 2026-12-03T20:40:07Z: F7 (sign-out from needs_profile / account_provision_error) delegated to Fable: "give the raised point to fabel to decide since its a technical scenario".
- Round 3 revision authored by a Fable subagent (owner: "lets use fabel instead of opus 5.5"), ended 2026-12-03T20:49:55Z: 213,447 tokens, reported separately (authoring, outside the Codex ceiling). Orchestrator reviewed before commit b24a42c.
- Spec gate attempt 3 (round 3): started 2026-12-03T20:49:55Z; same command; spec commit b24a42c blob 9bd297994f0a6b7b2cfbe98494fe82481c6c770f.
  - ended 2026-12-03T20:54:31Z; reported 87,958; FAIL (P0=0 P1=9; 13→9, progressing). Cumulative Codex: 284,722 / 1,000,000.
- Round 4 revision by the same Fable subagent, ended 2026-12-03T21:03:54Z: Fable cumulative 293,078 tokens (this run ~79,631), reported separately. Orchestrator reviewed before commit a76a58a.
- Spec gate attempt 4 (round 4): started 2026-12-03T21:03:54Z; same command; spec commit a76a58a blob e922abb8804763d7008330ee062f156da642fc91.
  - ended 2026-12-03T21:08:20Z; reported 113,910; FAIL (P0=0 P1=11; 9→11 not falling; F1, F5 open after >2 repairs = stall; continued under the owner's standing order, reported). Cumulative Codex: 398,632 / 1,000,000.
- Owner decision 2026-12-04T06:47:12Z: "why u review fabel work i guess no need its double work" — Fable drafts go straight to the Codex gate after a mechanical check only (file scope, decisions table unchanged, file complete).
- Round 5 revision by the same Fable subagent (interrupted by a usage limit, resumed), ended 2026-12-04T06:47:31Z: Fable cumulative 349,828 tokens, reported separately. Mechanical check only (owner rule) before commit 45c32d8.
- Spec gate attempt 5 (round 5): started 2026-12-04T06:47:31Z; same command; spec commit 45c32d8 blob 715f4bb41e6475424934903e5d8c81f5ae4d0b97.
  - ended 2026-12-04T06:51:47Z; reported 96,834; FAIL (P0=1 P1=12; long-standing F1, F5 resolved; new structural findings). Cumulative Codex: 495,466 / 1,000,000.
- Owner instruction 2026-12-04T06:54:16Z: "after this round stop and give me summary and the path of the specs" — stop after round 6 (Fable repair + Codex gate) and report.
- Round 6 revision by the same Fable subagent, ended 2026-12-04T06:56:14Z; mechanical check only; commit ca70f2e.
- Spec gate attempt 6 (round 6): started 2026-12-04T06:56:14Z; same command; spec commit ca70f2e blob c91d247721cc9031d341fab14d55a3351c6b4f92.
  (Fable cumulative after round 6 draft: 388,754 tokens.)
  - ended 2026-12-04T07:00:41Z; reported 158,470; FAIL (P0=0 P1=12). Cumulative Codex: 653,936 / 1,000,000. STOPPED on owner instruction.
- Owner resume instruction 2026-12-04T07:07:07Z (pasted brief, verbatim text kept in session): resume TAW-51 authoring; another spec repair + Codex review cycle; Critical lane kept; Fable authors, Codex reviews, mechanical check only; Fable to reconcile the whole session lifecycle (transition table) and address all 12 round-6 P1s; V1 product need approved (not wording/frame — design needed before UI verification); R2 NOT accepted (redefine and present 5 points); present every changed message before/after + V1 wording; fix L4 wording; no reduced guarantees without explicit owner approval; stop rule applies; after spec PASS author plan + plan gate; no push, integration, implementation; stop before document approval.
- Owner instruction 2026-12-04T07:13:19Z: "dont start codex review before my approval" — after Fable's draft: mechanical check + commit, then STOP and wait for the owner's approval before running Codex round 7.
- Round 7 revision by a fresh Fable subagent (owner resume brief), ended 2026-12-04T07:38:05Z; mechanical check only (scope: spec file only; D1-D4 unchanged; AC1-AC5 mapped once; file complete); commit bc77b81 blob 6cf79c1b0450b0504d06b221f46202ae78d0fe7d. Codex round 7 NOT started — waiting for owner approval.
  (Fable round-7 agent: 306,006 tokens; Fable cumulative TAW-51: 694,760.)
- Owner instruction 2026-12-04T07:57:50Z: PAUSE spec repairs, plan authoring and gates; Claude (not Fable) performs a read-only architecture challenge (options A standard signOut, B standard + narrow fixes, C round 7) and delivers one consolidated report. No spec edits, no repair loop.
- Architecture challenge report written by Claude 2026-12-04T08:05:19Z: .clh/evidence/TAW-51/architecture-challenge-report.md (recommendation: replace round 7 with Option B). Read-only; spec unchanged at bc77b81; no gate run.
- Amended architecture assessment (v2) by Claude 2026-12-04T08:15:45Z: .clh/evidence/TAW-51/architecture-challenge-report-v2.md (answers owner points 1-8; v1 kept). Read-only; no spec change, no gate.
- Owner direction 2026-12-04T08:29:04Z: "Proceed with Option B ... Use Claude as the rewrite author and Codex as the independent reviewer" (8 points to resolve in the spec; run the exact-revision spec gate; if it passes, continue to plan + plan gate; no residual accepted).
- Round 8 spec authored by Claude (claude-opus-5-5), commit 4b9dcd3 blob 780da34924f370da2e08a110aa979492631d9eb1 (D1-D4 rows verbatim after follow-up commit).
- Spec gate attempt 7 (spec round 8): started 2026-12-04T08:29:28Z; gpt-6.2-sol effort high (task_routing critical_plan_gate), read-only, timeout 25 min; spec commit ae7a87c blob 476a83b7683eede65dbe44dad330f82610158d3e (after D4-row verbatim fixes 8b303a6, ae7a87c).
  - ended 2026-12-04T08:34:22Z; reported 127,505; FAIL (P0=0 P1=11, first round of the Option B design). Cumulative Codex: 781,441 / 1,000,000 (owner standing order of 2026-12-03 to continue through the threshold until both gates pass; framework stall rule applies).
- Round 9 spec authored by Claude, commit 5c61e5d blob 5bd00d546e5417713d068d13f179fdd4be9d4612 (repairs G1-G11; lineage isolation).
- Spec gate attempt 8 (spec round 9): started 2026-12-04T08:39:42Z; gpt-6.2-sol effort high, read-only, timeout 25 min; spec commit 5c61e5d blob 5bd00d546e5417713d068d13f179fdd4be9d4612.
  - ended 2026-12-04T08:45:18Z; reported 129,353; FAIL (P0=0 P1=15; rose from 11; G12 architectural). Cumulative Codex: 910,794 / 1,000,000. STOPPED to report to the owner.
- Owner direction 2026-12-04T08:59:15Z: Option 1 (isolated auth clients per sign-in attempt/session, one stable data client obtaining the current token) selected as the basis for a SCOPE PROPOSAL only; options 2 and 3 not selected; broader auth improvements to PROPOSED follow-up cards; final scope approval, gates and implementation authorization remain separate.
- Option 1 scope proposal written by Claude 2026-12-04T09:00:08Z: .clh/evidence/TAW-51/option-1-scope-proposal.md (no spec/card change, no gate).
- Owner approval 2026-12-04T09:31:58Z: Option 1 and C1-C13 approved as basis for the spec rewrite with corrections (narrow allowed paths; C10 dispatch boundary; retirement/cleanup ownership; accessToken revalidation; remount in all pending phases; typed-API verification); replace TAW-7 compensation with retire-and-clear; create FU1-FU4 PROPOSED; record TAW-9 scope revision 2 (proposed, AC unchanged); Claude authors, Codex reviews; gate then plan; standing order covers threshold; no residual/UI accepted; no implementation.
- Round 10 spec (Option 1) authored by Claude, commit c1848ab blob 0c31307efa22550e2bde19782094739f6ad808f8. Notion: TAW-53..56 created PROPOSED (FU1-FU4); TAW-9 scope revision 2 recorded as proposed with narrowed Allowed Paths.
- Spec gate attempt 9 (spec round 10): started 2026-12-04T09:40:26Z; gpt-6.2-sol effort high, read-only, timeout 25 min; spec commit c1848ab blob 0c31307efa22550e2bde19782094739f6ad808f8.
  - ended 2026-12-04T09:46:16Z; reported 150,074; FAIL (P0=0 P1=15; 5 resolved, 1 N/A, 9 open, 6 new). Cumulative Codex: 1,060,868 / 1,000,000 (past threshold under the owner's standing order). STALL per framework rule (P1 not falling for two consecutive rounds: 11, 15, 15). STOPPED to report.

## 2026-12-04 round 11 / spec gate attempt 10
- Owner: "start round 11" (after compaction). Claude authored round 11 (commit 89d7c81, blob e99a1464), repairing G2-G6, G8-G11, G13, G17-G21.
- Codex gate attempt 10: 155,271 tokens (14:04:01Z-14:10:08Z). P1=16 (10 resolved, 10 open, 6 new G22-G27). FAIL.
- Codex cumulative: 1,216,139. Fable cumulative unchanged: 694,760.
- Stall stop (P1 15 -> 16). Narrower-scope proposal sent to owner; no further rounds without owner direction.

## 2026-12-04 split drafts
- Owner approved preparing split drafts only (no Notion change, no status promotion, no implementation). Draft: .clh/evidence/TAW-51/split-drafts-TAW-9.md. No Codex run. Serialization conflict found (framework §3: one open authoring card) — owner to choose S1/S2/S3.
- Owner "OK APPROVED" (2026-12-04): split approved with defaults (S1, O5 off, B2–B5, U1 a, further attempts allowed). Notion: TAW-57 (auth host, PROPOSED, dep TAW-58) and TAW-58 (its authoring card, PROPOSED, dep TAW-51) created; TAW-9 scope rev 3 recorded proposed (dep TAW-57, narrowed paths; status READY unchanged); TAW-51 change log updated (IN PROGRESS unchanged). No implementation, push or integration.

## 2026-12-04 round 12 (logout only, after split)
- Owner "go ahead". Claude authored round 12: commit 18e62d4, blob b500788d (spec narrowed to logout against TAW-57 contract H1–H10; repairs G8, G10, G19b, G22, G25; carries G4, consumes G5). No Codex run yet — gate attempt 11 awaits owner approval.
- Owner 2026-12-04: Codex gates now run automatically after each round ("yes please"); supersedes "dont start codex review before my approval".
- Gate attempt 11 (round 12, 18e62d4): 113,406 tokens, P1=9 P2=1, FAIL.
- Round 13 (e2fb417, blob 1d0e774f; contract amendments A1-A3 appended to split record). Gate attempt 12: 133,642 tokens, P1=9, FAIL. Stall stop: G10 open after two repairs; P1 9 -> 9.
- Codex cumulative: 1,463,187 (passed the 1.25M mark; owner standing order covers). Fable unchanged 694,760.
- Owner 2026-12-04: "lets handoff to fabel and then codex review" → round 14 authored by Fable (one-off OK), then Codex gate 13. Approved L3 sheet design kept (no design change authorized).
- Round 14 (Fable): 342,627 subagent tokens (Fable separate line; Fable cumulative 1,037,387). Commit a4501ca blob 68055be59d9a3fb46d0f4874dd85b30233bd2098; amendment A4 appended to split record.
- Gate attempt 13 (round 14 a4501ca): 163,030 tokens, P1=6, FAIL. Stall stop (G10 open after a further repair). Codex cumulative 1,626,217.
- 2026-12-04: owner approved Figma W1/V1 → D5 (progress on Welcome, L3 retired, O1 resolved). Figma frames W1 308:3377/308:3464, V1 308:3419/308:3506. Round 15 (Claude) 47b57b1 blob 893bf0ad; gate attempt 14 started 16:06Z. Notion TAW-9 change log updated.
- Gate attempt 14 (round 15 47b57b1): 140,125 tokens, P1=7 P2=1, FAIL, stall stop. Codex cumulative 1,766,342.
- Round 16 (Claude) 7c77729 blob 8587c3565f42964f17a9e479ec3bb0a52cef23b2: unmount first, then end the session.
- Gate attempt 15 (round 16 7c77729): 194,634 tokens, P1=9, FAIL, stall stop. Codex cumulative 1,960,976.
- Round 17 (Claude) 1cde920 blob bbaaf435dbe33ab43848affe7bb022c6e5df70e8: D6 reload; A5 appended. Budget cap for remaining spec work: 300K Codex tokens (to ~2.26M cumulative).
- Gate attempt 16 (round 17): 131,828 tokens, P1=9. Owner "continue": one more round in the cap (~168K left). Codex cumulative 2,092,804.
- Round 18 (Claude) 199dc3f blob 59ccca3c5612937a46e7a43b5ccd3ccfd1adffef; A6 + G10(b) appended.
- Gate attempt 17 (round 18 199dc3f): 126,390 tokens, P1=6, FAIL. 300K cap reached (Codex cumulative 2,219,194). Paused; awaiting owner decision.

## Spec revision 19 · attended authoring · TAW-51 for TAW-9

- Started 2026-12-04T20:11:02Z on the clean authoring branch at `dd27fb9`. The source spec is `199dc3f:59ccca3c5612937a46e7a43b5ccd3ccfd1adffef`.
- Sherif Ehab approved in this conversation: “Have Codex write this spec revision as a one-time exception, with an independent reviewer still required.” This authorization covers the logout spec repair only. The separate review budget remains paused. Authoring marker: TAW-51.
- Author: Codex (GPT-6, attended). Reserved estimate: 95,000 authoring tokens including source inspection and output. Review attempts remain at 17, with 2,219,194 reported Codex gate tokens and 1,037,387 historical Fable authoring tokens. This session is tracked separately as authoring.

- Revision 19 author close-out, verified 2026-12-05T07:15:54Z. Commit `d02d4ff282b59eae61689eac331cf4ed30ce3c46`, spec blob `51e862fa742be84fe30b02ea51cbe16ec362ce6c`. Usage was not separately reported. Charge the full 95,000-token authoring reservation as an estimate, outside the separate review ledger. Mechanical checks and test results are in `round-19-author-checks.md`. This entry records no new review spend or verdict.
- Round 19 (Codex, owner one-time exception) d02d4ff blob 51e862fa; author estimate 95,000 tokens.
- Gate attempt 18 (Codex): stopped by the owner, no result, usage not reported.
- Gate attempt 19 (Claude independent review, 2026-12-05T07:36:49Z): P1=1 (G52), FAIL. Claude usage not metered; estimate ~180K.

## Round 20 · TAW-51 authoring for TAW-9 · G52

- Started 2026-12-05T07:55:49Z UTC on HEAD `57f613b` (spec `51e862fa742be84fe30b02ea51cbe16ec362ce6c`). Codex (gpt-6.2-sol), attended authoring. Reserved 32,000 tokens for the owner-authorized G52 repair and checks.

- Authoring finished 2026-12-05T07:57:35Z UTC. G52 repair and mechanical checks complete. Candidate spec blob `e6dcaf851eab66a544f598be87e87d4df21ababf`. Usage was unmetered. Charged the full 32,000-token authoring reservation as a conservative estimate. Independent review pending.
- Round 20 (Codex) 8071e4c blob e6dcaf85; author charged 32,000 (estimate).
- Gate attempt 20 (Claude independent review, 2026-12-05T08:02:07Z): PASS, P1=0, P3=1 (G53). Claude usage estimate ~40K.
- Plan (Claude) 35f1c68 blob ca58cda1; estimate ~120K Claude. Plan gate pending owner reviewer choice.
- Plan gate attempt 1 (Codex gpt-6.2-sol, high) started 2026-12-05T08:17:27Z; reserved estimate 200,000 tokens (owner OK 'start codex review with Sol 6.2').
- Plan gate attempt 1: 174,547 tokens, FAIL P1=22. Codex cumulative 2,393,741.

## Plan round 2 · TAW-51 authoring for TAW-9

- Started 2026-12-05T15:14:46Z UTC on HEAD `9eeee36`. Codex (GPT-6 API session, exact variant not reported), attended authoring under Sherif Ehab’s 2026-12-05 one-time exception. Reserved 160,000 tokens (conservative input and output estimate). Existing authoringOpen: TAW-51.

- Finished 2026-12-05T15:28:26Z UTC. Round 2 authoring candidate `6393e326aa39c1d79d1593b0dee11da27f59f4da` against spec `e6dcaf851eab66a544f598be87e87d4df21ababf`. Mechanical coverage, scratch typecheck and installed transport probes passed. iOS delivery identity and delivered-host requirements are recorded in the plan. Usage was unmetered. Charged the full 160,000-token authoring reservation as a conservative estimate, separate from the 2,393,741-token Codex gate ledger. Independent review remains pending.
- Local authoring commit `95eecfa8e094107f79096dac9d9ac42d28a7aac5`, confined to the plan and Git accounting record.
- Plan gate attempt 2 (Claude independent review of Codex plan round 2, owner 'yes start it') started 2026-12-05T15:30:26Z; reserved estimate 150,000 Claude tokens.
- Plan gate attempt 2 (Claude, 2026-12-05T15:32:39Z): FAIL P1=1 (PG2-1 iOS delivery identity, owner decision). Estimate ~120K Claude.

## Spec round 21 and plan round 3 · TAW-51 authoring for TAW-9

- Started 2026-12-05T15:35:15Z UTC on HEAD `b854da2`. Codex (GPT-6 API session, exact variant not reported), attended authoring under Sherif Ehab’s 2026-12-05 one-time exception. Reserved 64,000 tokens (conservative input and output estimate). Existing authoringOpen: TAW-51.

- Finished 2026-12-05T15:39:32Z UTC. Spec round 21 candidate `801cd66e9ebea1101878c2045eeac8574a499b3b` and plan round 3 candidate `af9a404946f3d0b0920eed1e31d4478886015281`. Document checks and installed Router commit-boundary probe passed. PG2-1 uses the owner’s iOS first-commit rule; PG2-2 sequences the Android release evidence after TAW-13. Usage was unmetered. Charged the full 64,000-token reservation as a conservative authoring estimate, separate from gate usage. Independent review remains pending.
- Verified local authoring commit `f0948a4b1b1bbabbca6bef928b23dcd6b1a69ed0` containing only the two documents and Git accounting record.
- Spec gate 21 + plan gate 3 (Claude, 2026-12-05T15:41:25Z): both PASS. Estimate ~60K Claude.
- 2026-12-05T15:48:27Z: owner approved documents (spec 801cd66e, plan af9a4049) and decisions A2, A4, O2, O3, O4; approval line in TAW-9-plan-gate.md.
- TAW-51 diff review attempt 1 (Codex gpt-6.2-sol) started 2026-12-05T15:48:44Z; reserved 80,000 tokens (owner A3).
- TAW-51 diff review attempt 1 (Codex): 102,030 tokens, FAIL (P0=1 P1=6 P2=3; records only). Corrections appended 2026-12-05T15:53:01Z. Attempt 18 charged 130,000 estimate. Codex review total 2,625,771.
- 2026-12-05T15:59:00Z: owner confirmed digest n/a(manual) and Figma section binding ("yes"). Diff review attempt 2 next; reserved 100,000.
- 2026-12-05T16:03:48Z: diff review 2 (Codex) 102,503 tokens, FAIL P1=5 (records); corrections 2 appended; Claude coverage raw written. Codex review total 2,728,274. Diff review 3 next; reserved 100,000.

## Corrections 3 (2026-12-05T16:08:37Z, from TAW-51 close-out diff review 3)

- Claude session 1 (2026-12-03T20:12:50Z to compaction, 2026-12-04), conservative estimate: 1,000,000 Claude tokens. It covered spec rounds 1-2 and 8-13, the architecture reports, and the gate orchestration for attempts 1-12. Basis: an upper-bound context-window turnover over about 16 hours of attended work. Actual tokens and context occupancy are unrecoverable.
- Claude independent review of the Codex accounting lines (close-out coverage, .clh/evidence/TAW-51/closeout-claude-coverage-raw.md, written 2026-12-05T16:04Z): not metered; 20,000 Claude tokens charged (estimate).
- TAW-51 diff review 3 (Codex, reported): 111,028. Codex review total: 2,839,302.
- Combined Claude review estimate: 400,000 + 20,000 = 420,000. Claude authoring sessions: session 1 at 1,000,000 (estimate); later sessions not metered per session (the same basis applies).

## Corrections 4 (2026-12-05T16:18:44Z, from TAW-51 close-out diff review 4)

Claude session boundaries. These are segments of attended Claude work, separated by context compactions. The Corrections 3 wording "rounds 1-2 and 8-13" is corrected below.

| Segment | Span | Work | Charge (estimate; not metered) |
|---|---|---|---|
| S1 | 2026-12-03T20:12:50Z to compaction before round 11 (2026-12-04 ~13:55Z) | spec rounds 1, 2, 8, 9, 10; Fable orchestration for rounds 3-7; architecture reports v1/v2; gate attempts 1-9 | 1,000,000 (replaces the Corrections 3 charge; not additional) |
| S2 | 2026-12-04 ~13:55Z to compaction (~20:00Z) | spec rounds 11-13 and 15-18; split drafts; Figma W1/V1; Fable orchestration for round 14; gate attempts 10-17 | 1,000,000 |
| S3 | 2026-12-04 ~20:00Z to close-out (2026-12-05) | orchestration of Codex rounds 19-21 and plan rounds 2-3; plan round 1 authoring (120,000, charged earlier); reviews (420,000, charged earlier); close-out records | 300,000 (orchestration and records, excluding the separately charged plan and reviews) |

Claude total (estimates): authoring and orchestration 2,300,000 + plan round 1 120,000 + reviews 420,000 = 2,840,000. Actual tokens and context occupancy for S1-S3 are unrecoverable; these are conservative estimates.

Diff review results:

| Attempt | Revision | Verdict | Findings | Usage |
|---|---|---|---|---|
| 1 | ea5f68f..bae5c0a | FAIL | P0=1 P1=6 P2=3 P3=0 | 102,030 |
| 2 | ea5f68f..1db70a9 | FAIL | P0=0 P1=5 P2=3 P3=0 | 102,503 |
| 3 | ea5f68f..1efa7b2 | FAIL | P0=0 P1=2 P2=1 P3=0 | 111,028 |
| 4 | ea5f68f..e011125 | FAIL | P0=0 P1=1 P2=4 P3=0 | 106,920 |

Codex review total: 2,946,222.

## Close-out review PASS (2026-12-05T16:21:31Z)

| Attempt | Revision | Verdict | Findings | Usage |
|---|---|---|---|---|
| 5 | ea5f68f..303be3c | PASS | P0=0 P1=0 P2=2 P3=0 | 86,549 |

Raw output: .clh/evidence/TAW-51/diff-review-5-last.md. Codex review total: 3,032,771. Combined review total, Codex plus estimated Claude reviews of 420,000: about 3,452,771. Open P2 (owner): use evidence-root-relative paths and role attribution in a sanitized publication copy; the originals stay append-only.
