# KDDI Satellite-to-AI Resilience Lab: presenter notes

## Eight-minute run of show

Preflight is outside the eight-minute slot. Follow the [README](../README.md) to prepare both checkpoints, keep the terminal font readable, and open the baseline and candidate evidence side by side. Start the browser demo with an empty server and fresh browser storage. Use the same synthetic text on both refs: `Check relay antenna`. Keep saved evidence available in case a live step runs long, and label it as a saved run.

Keep the [Factory specialist configuration](FACTORY.md) and [engineering records](../evidence/WORKFLOW.md) open separately. The configuration smoke checks are not evidence of investigation, repair, or acceptance. At the Factory cue, show an actual Task invocation and child completion alongside the underlying incident or check results. Running live agents during the demo is not required.

Keep the [incident packet](../evidence/workflow/baseline-incident.md), [investigator handoff](../evidence/workflow/task-investigator.jsonl), [repair handoff](../evidence/workflow/task-repair.jsonl), and [independent validation handoff](../evidence/workflow/task-validation-final.jsonl) open for that cue. In the investigator handoff, match the `task_id` in the launch result to the automatic completion message. Then use the incident packet and patch to show why the same request ID alone could not prevent duplication: the baseline still creates a new job on the repeat.

Queue these commands in separate terminal tabs from the prepared worktrees. Run the baseline normal browser step first; the replay commands each start on an empty server, so prior browser submissions do not affect their counters.

```bash
(cd "$LAB/baseline" && npm run replay -- response-lost --expect baseline)
(cd "$LAB/repaired" && npm run replay -- response-lost --expect corrected)
```

If pace is tight, skip the extra live worker submission rather than the independent test check. Show the event and `retry-wait` snapshot from the [saved rehearsal](../evidence/rehearsal/README.md) instead. The rehearsal exercised the commands and browser, not a timed spoken delivery.

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:45 | Inspection form | “A field technician submits an equipment note and wants one confirmation and one result. If the connection drops after acceptance, silence does not mean the server lost the note. A blind retry can create a second job.” This is a synthetic lab, not a KDDI integration or a Starlink network test. |
| 0:45–1:35 | Normal browser submission | Submit one note with `normal`. Point to the request ID, job ID, state, and deterministic `Inspection reviewed: …` summary. The browser, HTTP server, fault injector, and mock worker use deterministic code, not agents. |
| 1:35–2:45 | Broken replay, on an empty process | Select **Response lost after acceptance** in a fresh baseline browser origin, or run the explicit same-ID lost-reply replay at the baseline. Follow the first job creation, socket close, and second POST. Point to two `job-created` events with the same request ID and different job IDs. Read the four counters in order: logical inspections, HTTP attempts, jobs, processing attempts. Expected: `1 / 2 / 2 / 2`. |
| 2:45–4:10 | Real Factory handoffs | Show the baseline failure and the evidence-backed read-only diagnosis. Show which component owns job registration, the application-only patch handoff, and the validator’s frozen inputs. Explain the gates: reproduce and freeze before repair, then verify a stable candidate. Cite actual records; specialist summaries alone are not proof. Never present a simulated timeline or saved evidence as live agent progress. |
| 4:10–5:35 | Repaired replay, then recovery | Run the same scripted replay at the candidate. Expected: `1 / 2 / 1 / 1`; the explicit repeat returns the original job. Separately, submit the lost-reply case in a fresh repaired browser origin and reload the form on that origin. The browser looks up the request, so its expected counters are `1 / 1 / 1 / 1` even after reload. Point to the worker-unavailable timeline or its saved run: it has one job, a truthful `retry-wait` state, and two processing starts on the same job. |
| 5:35–6:45 | Diff and independent tests | Show how the repair uses the saved request ID and original job registration, returns the original job for a normalized match, and rejects mismatches with `409`. Show the unchanged tests, 4 passed / 5 failed on baseline and 9 passed / 0 failed on repair, with nothing skipped. Mention overlap, conflict, socket loss, waiting state, and reconnect. |
| 6:45–8:00 | Production tradeoffs and pilot | The prototype separates HTTP attempts, logical jobs, and worker attempts. It does not solve durable delivery or cross-replica coordination. Propose a small comparison against the customer’s current workflow. Close with the data you would collect, not a productivity or network claim. |

### Production questions to be ready for

- **Why a stable ID, not just retries?** A request ID ties all HTTP attempts to one logical inspection. A repaired client may recover via lookup without replay; the server must still handle replays and concurrency safely. A reused ID with different normalized input is a conflict, not a resubmission.
- **What does the outage simulate?** The real local HTTP socket closes after acceptance and before the response. It does not model any particular satellite link, RF behavior, latency, or packet-loss distribution. The worker fault is separate: one failed attempt, an explicit wait, then another attempt on the same job.
- **What would change in production?** Store a tenant-scoped idempotency key, normalized payload signature, and job reference in a durable transaction with a unique constraint; couple acceptance and enqueueing with an outbox or equivalent. Keep a durable client outbox for offline submission. Do not promise exactly-once effects from an at-least-once queue; make worker writes idempotent. Define retention and expiry, bounded retry/backoff, operational visibility, authentication and access control before using real data. Those are next steps, not functions of this demo.
- **What did Factory do?** It coordinated evidence-based engineering handoffs. The investigator did not change code; the repair role should not change acceptance tests; the validator tests both refs independently. File ownership is coordination, not sandbox isolation. The local replay does not require a Factory account or agent call.

### Proposed pilot

Pick a small set of comparable, representative resilience defects and define the acceptance criteria before assignment. Compare Factory-assisted work with the customer’s existing workflow, with comparable task difficulty and reviewer criteria; alternate assignments where practical. Use the same pass standard and record partial or blocked attempts separately.

| Measure | Record |
| --- | --- |
| Time to accepted fix | Elapsed time from receipt of the reproducible incident packet to reviewer acceptance of a stable candidate. Record waiting time and explain any blocked run. |
| Total human effort | Sum active minutes for investigation, implementation, prompting or coordination, review, rework, and reruns across all people. Do not substitute machine runtime for human effort. |
| Acceptance-test results | Capture the frozen suite version, before/after passes and failures, regressions, and the candidate commit. Preserve the evidence and any skipped tests. |
| Reviewer corrections | Count and classify substantive corrections reviewers require, including incorrect diagnosis, missing cases, weak evidence, and process exceptions. |

Report the sample size, spread, and caveats. Duplicate-job counts are lab correctness signals, not estimates of cost savings, productivity gains, or network performance.

### Four-hour preparation timebox

| Minutes | Scope |
| ---: | --- |
| 30 | Contract, interfaces, and specialist setup |
| 75 | Broken baseline and deterministic fault harness |
| 55 | Investigation and repair |
| 35 | Independent validation and execution evidence |
| 45 | Documentation, rehearsal, and packaging |

Cut visual polish and optional features first. Do not cut the reproduction gate, independent validation, or rehearsal. Allow at most two repair cycles within the timebox; disclose residual failures.
