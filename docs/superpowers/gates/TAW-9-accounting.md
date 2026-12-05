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
