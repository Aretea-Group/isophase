Run artifacts written by release 1.2.1 against the local lab (Mock Sentinel over the Kusto Emulator,
Claude Haiku 5.5), captured 2026-12-29 for PRD-16 AC6.

| File | How it was made |
|---|---|
| `completed.json` | `investigate --alert <id>`, finished |
| `failed.json` | the same with `INVESTIGATOR_TIMEOUT_MS=3000` |
| `unreadable.json` | `--alert` with an id the source does not have |
| `interrupted.json` | a sweep, SIGINT during its second alert |
| `killed.json` | a sweep, SIGKILL during its first alert |
| `sigterm.json` | `--watch`, SIGTERM during its first alert: 1.2.1 left it `running` |

Statuses, times, error names, limits, usage and structure are as written. Changed afterwards: alert
ids are `<file>-<position>`, titles, error messages and the model's text are removed, and the two
sweeps keep the first five of their 154 planned alerts.
