# TAW-9 spec gate (authoring card TAW-51, implementation card TAW-9, lane Critical)

Attempt: 1   Round: 1
Document: docs/superpowers/specs/2026-12-03-TAW-9-design.md
Revision: 1e7dd07:d1fac18511eaac1a5ed012309fad893bb7529ee9
Card binding: scope digest n/a (manual; no harness card JSON); criteria snapshot TAW-9 AC1-AC5 rev 1 + D1, sha256 470f7bd85c51328e35b2559a0833a1f4fcb2860c415fd7235c1aba85ee9f12ad; Figma 300:2829 (TAW-47 approved 2026-12-03)
Author: Claude claude-opus-5-5   Reviewer: Codex gpt-6.2-sol (effort high)
Findings: P0=0 P1=12 P2=0 P3=0   (F1 relaunch recovery not durable; F2 SDK signOut facts wrong for expired-offline; F3 timeout does not cancel SDK call; F4 queue/compensation/remount liveness; F5 silent derive and deferred events overwrite outcome; F6 purge/verify contract too weak; F7 entry states vs UI; F8 one notice for two outcomes; F9 Google sign-out API unverified; F10 tests can pass vacuously; F11 AC3/revocation tests underspecified; F12 AuthScreen/focus out of scope)
Criteria mapping: AC1 -> 1 D1, 3.1, 3.2, 4, 5; AC2 -> 3.1, 3.2, 4, 5; AC3 -> 3.1 step 8, 3.2, 5; AC4 -> 5 T1-T7; AC5 -> 1, 3.2, 5
Raw output: /Users/sherifehab/Developer/Tawsila/.clh/evidence/TAW-51/spec-gate-1-raw.txt (final message spec-gate-1-last.md)
Usage: 80,777 tokens   Started: 2026-12-03T20:19:01Z  Ended: 2026-12-03T20:21:59Z
Verdict: FAIL
