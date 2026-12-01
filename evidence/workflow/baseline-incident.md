# Baseline incident: duplicate work after an accepted submission loses its reply

Baseline: `lab-baseline` (`dbe833b1bb6eb09d5d9198b8765a830afcebc392`).

Source: the [baseline lost-reply replay](../baseline/replay-response-lost.log). It uses synthetic data and a fresh loopback server. The replay sends the same payload on both POSTs and checks that no response headers arrived before `ECONNRESET` (`scripts/replay.js:15–43,67–90`).

```sh
npm run replay -- response-lost --expect baseline
npm run replay -- response-lost --expect corrected
```

The first command's saved log verified the intentionally broken behavior, with exit `0` in the main-session rerun. The [corrected gate log](../baseline/replay-corrected-gate.log) shows `202 !== 200`; the main session reran that check against `lab-baseline` and observed exit `1`.

| Observation | Saved result |
| --- | --- |
| Request ID and scenario | `inspection-response-lost`, `response-lost` |
| Initial POST | No HTTP response; `ECONNRESET` |
| Request lookup immediately after loss | Existing `job-1`, `queued` |
| Same-ID, same-payload POST | `202`, new `job-2`, `queued`; expected `200` and the current snapshot of `job-1` |
| Completion | Both `job-1` and `job-2` completed, each with one processing attempt and the summary `Inspection reviewed: Check relay antenna` |
| Final request lookup | `job-1`, `completed` |
| Final counters | `logicalInspections=1`, `submissionAttempts=2`, `jobsCreated=2`, `processingAttempts=2` |

Events 2–3 show creation of `job-1` followed by the lost response. Events 4–5 show a second submission for that same request and the creation of `job-2`. Events 6–9 show both jobs processing and completing. The incident is duplicate acceptance and work, not a second loss of the HTTP response or a worker retry.

Baseline code pointers: `server.js:112–138` finds the first job, but creation and scheduling are unconditional. The first-job index is only set when no earlier job exists (`server.js:127–128`), and request lookup reads that index (`server.js:153–157`). The lost-reply branch destroys the socket only after the initial job has been registered (`server.js:127–134`).

The [read-only investigator report](task-investigator.jsonl) confirmed the server cause and identified a second problem: `public/app.js:100–108,167` takes a demonstration branch that retries before looking up the request. The [baseline browser capture](../baseline/browser-transport-probe.log) shows the resulting `job-2` acknowledgment and, after reload, lookup of the same request ID returning the original `job-1`. Per the contract, look up first after losing a reply. If the accepted job is found, keep tracking it without another POST (`1/1/1/1` in that isolated flow). If lookup returns `404` and the retry budget permits, retry with the same saved ID and payload. This clarifies the final caveat in the investigator's preserved report.

Controls from separate fresh runs: [normal](../baseline/replay-normal.log) finished at `1/1/1/1`; [worker unavailable](../baseline/replay-processing-unavailable.log) observed `retry-wait` with one attempt and completed the same job on attempt two, at `1/1/1/2`. Counter order: logical inspections / submissions / jobs / processing starts.

The independent [pre-repair acceptance run](acceptance-pre-repair.log) reproduced the duplicate with its own request ID `accept-lost-retry-1`: the replay returned `202` and `job-2` instead of HTTP `200` for the original job. The same suite also caught multiple `202`s under overlap, `202` instead of `409` on a payload conflict, and a duplicate `202` on replay during `retry-wait`. Result: 4 passed, 5 failed, 0 skipped, exit `1`.
