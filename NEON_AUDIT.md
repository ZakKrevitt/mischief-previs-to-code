# Neon audit fixes, 2 December 2026

These fixes preserve the committed demo media and existing saved outputs. No paid provider calls were made during verification.

| Finding | Frequency (1–10) | Impact (1–10) | Score | Finding addressed |
| --- | --- | --- | --- | --- |
| 87 | 4 | 8 | 32 | test-run submits new paid takes when an earlier take is still in state "submitted" |
| 88 | 5 | 8 | 40 | Concurrent saveSession() calls can overwrite session.json with a stale snapshot and drop a newly saved jobId |
| 89 | 3 | 2 | 6 | AGENTS.md instructs users to run `npm run probe`, which does not exist |

Verification: 38 offline tests passed; TypeScript typecheck passed. Tests use local fixtures or mocked provider responses. Existing demo artifacts are unchanged.
