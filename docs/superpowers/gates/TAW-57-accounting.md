# TAW-57 (HOST-1) authoring accounting — TAW-61

The external ledger is `.clh/evidence/TAW-61/accounting-TAW-61.md`, outside the worktree; raw reviewer outputs are stored beside it. This in-repository record (CLH-Mobile `docs/process/authoring-workflow.md` §7) summarizes that ledger and records the close-out corrections. The provenance (TAW-51, TAW-58) is in the spec header.

## Session

- **Card and session:** authoring card TAW-61 for implementation card TAW-57 (HOST-1, Critical). One attended Claude Code session (claude-opus-5-5), started 2026-12-06T06:31:16.990Z on the manual worktree `.clh-worktrees/TAW-61-authoring`, branch `spec/TAW-61`, base `82dfcfe`.
- **Context:** context occupancy was not reported. The session continued across one context compaction and one Claude usage-limit pause (owner: resume after 12:09 local).
- **Approved scope:** revision 1, approved 2026-12-06T06:08Z. The exact text is saved at `.clh/evidence/TAW-61/taw61-approved-scope.txt`, SHA-256 `188ee97305fcf42a5b280be41165ca719036ea9b60099709ae530a2f4bb8001f`. Its source is the TAW-61 Notion card's *Authorization Evidence* property as written at approval, unchanged as of 2026-12-06T16:10Z.

## Budget history (owner decisions)

The budget was Codex-only until the last decision, which made it combined:

| Decision | Budget |
|---|---|
| Scope approval | 1.0M |
| Raise after spec attempt 8 | 1.5M |
| Raise after spec attempt 11 | 2.0M |
| Raise after plan attempt 2 | 3.0M |
| Raise after plan attempt 5 | 3.3M |
| Raise for the close-out review | 3.6M |
| Combined budget, 2026-12-06T16:32Z | **5.5M**: Codex plus the Claude Opus and Fable advisory reviews and the Fable repair |

## Usage

Codex usage is as reported by `codex exec` ("tokens used"). Claude Opus and Fable usage is the subagent token count each run reported. Claude orchestration usage in the main session was not metered. It is reported separately here and is not part of the 5.5M combined budget as the owner defined it.

| Work | Model | Reported tokens |
|---|---|---|
| Spec gate attempts 1–12 (attempt 2 technical failure; PASS at 12) | Codex gpt-6.2-sol high | 1,382,865 |
| Plan gate attempts 1–8 (PASS at 8), cross-challenge, Sprint A/B/C scoped reviews and final checks | Codex gpt-6.2-sol high | 1,898,950 |
| Close-out review 1 | Codex gpt-6.2-sol high | 138,290 |
| Close-out decision consult (owner-requested) | Codex gpt-6.2-astra max | 66,790 |
| **Codex subtotal** | | **3,486,895** |
| Advisory review, plan round 3, and its cross-challenge (owner-requested) | Claude Opus 5.5 | 151,437 + 166,188 |
| Advisory review, plan round 4 (owner-requested) | Claude Opus 5.5 | 228,332 |
| Plan round 4 repair (one-off owner exception) | Fable | 208,350 |
| Advisory review, plan attempt 5 (owner-requested) | Fable | 183,952 |
| **Advisory and repair subtotal** | | **938,259** |
| **Combined total before close-out review 2** | | **4,425,154 of 5.5M** |
| Claude orchestration (main session) | claude-opus-5-5 | not metered |

The per-attempt timestamps, usage and verdicts are in the gate records and the external ledger.

## Close-out corrections (from close-out review 1 and the Astra decision consult)

### Stall stop recorded late

In the spec gate, finding G91 was raised at attempt 1 and was still open after the repairs reviewed at attempts 3 and 4. The framework's stall stop was therefore **due after attempt 4**. It was **recorded only after attempt 6**, when it was reported to the owner.

- **Attempts 5 and 6 ran without a contemporaneous owner authorization** for continuing past that stop. This is a process deviation by the author.
- The owner's subsequent decision after attempt 6 ("Fix + standard reviewer") authorized continuation from that point.
- **Owner disposition (2026-12-06T16:44:25Z):** "Accept retroactively". The owner accepted the continuation through spec attempts 5 and 6, consistent with the later "Fix + standard reviewer" decision.

### Owner-message timestamps were estimates

In the external ledger, many owner-decision times were written as estimates after the fact (for example "08:48Z" for the Fable exception), so several appear **after** the machine-timestamped actions they authorized. The authoritative order is the conversation, where the owner's message precedes each action. The machine timestamps of commits and gate starts are exact.

| Owner message (ledger time, estimated) | Action it authorized (exact machine time) |
|---|---|
| "Fix + standard reviewer" (07:22Z) | spec attempt 7 start 07:19:49Z |
| "Raise budget by 500K" (07:32Z) | spec attempt 9 start 07:29:20Z |
| cross-challenge request (08:35Z) | challenge start 08:26:24Z |
| Fable repair exception (08:48Z) | Fable commit 08:44:25Z; plan attempt 4 start 08:45:10Z |
| "Start with your recommendations" (13:30Z) | Sprint B closing review start 13:20:28Z |
| Sprint B option 1 (13:30Z) | Sprint B final check start 13:29:06Z |
| "Ok agreed" for Sprint C (13:40Z) | Sprint C review start 13:36:19Z |
| final review with Fable and Sol (13:48Z) | plan attempt 5 start 13:42:50Z |
| O-18 (15:05Z) | plan attempt 7 start 15:01:22Z |
| "Raise by 300k" (16:12Z) | close-out review 1 start 16:10:23Z |

None of these actions ran without the owner's prior message in the conversation. Only the recorded times are wrong.

### Other corrections

- **Spec gate mapping.** The final spec gate block (attempt 12) maps H1-AC2 without §3.10. The reviewer's raw PASS mapping (`.clh/evidence/TAW-61/spec-gate-12-last.md`) is the complete one: H1-AC2 → §§3.4, 3.6–3.10, 8. This record supersedes the abbreviated line.
- **SA13.** The plan's disposition table lists SA13 under O-15. The governing text is the plan's Global constraints, which fold SA13 into SB15 under O-16. O-16 governs.
- **Lane reassessment.** TAW-57 is Critical, as recorded on its Notion card ("LANE: Critical — auth/session") at the owner-approved split on 2026-12-06. It was reconfirmed when TAW-61's scope was approved at 06:08Z ("TAW-57 stays Critical"), before the spec and plan gates. TAW-61 itself is a Standard docs card.
- **PG37 follow-up.** The P2 found at plan attempt 8 was to apply the Task 9.1 statement allowlist at module scope and keep the export-reference scan recursive. It is recorded as a PROPOSED follow-up for TAW-57 implementation on the TAW-57 card. Owner disposition: settle during implementation.
- **SA4, deferred under O-14 (Astra decision consult, option B).** The implementer's test for `dispose()` called from inside `clock.setTimeout` during registration must cover both outcomes of arming after disposal: the timer returns, or arming throws. In each case it checks that:
  - the staged attachment is rolled back;
  - any returned timer is cleared;
  - zero adapter submissions occur;
  - an existing reservation settles after its required waits.

  The final close-out review gives the independent disposition of this deferral.
- **Approval binding.** The 16:08:55Z `Approved:` line recorded `authoringScopeDigest=n/a(manual…)`, as in the TAW-51 precedent. A fresh owner approval binding the digest above is appended to the plan gate record. The earlier line is kept as history.
