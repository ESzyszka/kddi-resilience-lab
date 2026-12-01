# Saved demo rehearsal

This is a saved command and headless Chrome rehearsal, not a live trace or a timed spoken run. The eight-minute [run of show](../../docs/PRESENTER.md) is a presentation plan. Test and replay durations below measure the lab commands only, not satellite performance or time to an accepted fix.

- Run: December 1, 2026 at `21:33:49 UTC`. The rehearsal driver exited `0`; it measured **28.376 seconds** through command, browser, and cleanup steps.
- Broken checkpoint: `lab-baseline` at `dbe833b1bb6eb09d5d9198b8765a830afcebc392`.
- Accepted checkpoint: `lab-repaired` at `4a538804b88b1132f618fa529589f8ca0f43e759`.
- Environment: Node.js `24.22.3`, npm `11.19.1`, Git `2.43.0`, and `agent-browser` `0.37.1` using local headless Chrome.

The [full command log](commands.log) records commands, outputs, per-command wall times, and exit codes. `<repo>` replaces the local repository path; ephemeral ports and paths are kept as observed. The `-15` server stops were deliberate `SIGTERM` shutdowns between scenarios, not failed checks.

The terminal replay deliberately sends a second POST; the repaired browser looks up the saved request before considering a retry. Counters below are **logical inspections / HTTP submission attempts / jobs created / processing starts**. Each scenario starts with a fresh server.

| Rehearsed case | Observed counters | Observed result |
| --- | --- | --- |
| Baseline normal, browser and CLI | `1 / 1 / 1 / 1` | `job-1` completed with `Inspection reviewed: Check relay antenna`; replay exited `0`. |
| Baseline lost reply, browser | `1 / 2 / 2 / 2` | The browser showed `job-2`. Reload recovered `job-1` by the same request ID without adding another submission. |
| Baseline lost reply, explicit CLI replay | `1 / 2 / 2 / 2` | First POST got no HTTP reply (`ECONNRESET`); repeat returned `202` and `job-2`; replay exited `0`. |
| Repaired lost reply, explicit CLI replay | `1 / 2 / 1 / 1` | First POST got no HTTP reply (`ECONNRESET`); repeat returned `200` and original `job-1`; replay exited `0`. |
| Repaired lost reply, browser and reload | `1 / 1 / 1 / 1` | The original request ID and `job-1` survived reload with the same summary and counters. |
| Repaired worker unavailable once, browser and CLI | `1 / 1 / 1 / 2` | `retry-wait`, one processing attempt, and no summary before the retry; then the same job completed on attempt 2. Replay exited `0`. |

Stopping and starting the repaired server on the same port restored all four counters to zero and `/api/events` to `[]`. The same browser origin still held its saved request, but the new server had no job for it. The two README demo ports also started together with zeroed counters.

`npm test` exited `1` on `lab-baseline` (4 passed, 5 failed, 0 skipped) and `0` on `lab-repaired` (9 passed, 0 failed, 0 skipped). `git diff --exit-code lab-baseline lab-repaired -- test` exited `0` with no output. `git diff --check` exited `0`. The checkpoint diff is limited to `server.js` and `public/app.js`.

For the Factory show-and-tell, the rehearsal examined the saved native `Task` call, matching successful launch, and matching automatic completion for the investigator, repair agent, and both validation assignments. No agents were relaunched to create this rehearsal. See the [engineering records](../WORKFLOW.md) for the separate investigator, repair, and independent validation evidence.
