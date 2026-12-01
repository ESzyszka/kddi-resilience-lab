# KDDI Satellite-to-AI Resilience Lab contract

## Scope

One local process, Node.js 20+ ESM, built-in HTTP and `node:test`, and a browser UI. Use loopback and synthetic data only. No dependencies, Notion, or external APIs. All server state, fault tracking, metrics, and events are in memory and reset on a fresh process. Browser reload does not reset the server.

## HTTP and idempotency

`POST /api/inspections` takes an `application/json` body (parameters such as `charset` are allowed) with exactly these three string fields:

```json
{"requestId":"inspection-1","text":"Check relay antenna","scenario":"normal"}
```

- `requestId` is a case-sensitive ASCII ID matching `[A-Za-z0-9_-]{1,128}` in full, with no trimming. The request lookup uses the same ID.
- Normalize `text` with JavaScript `trim()` and reject an empty result. Preserve case and interior whitespace. No other text normalization.
- `scenario` is exactly `normal`, `response-lost`, or `processing-unavailable`. It is required and is not trimmed or case-folded.
- Wrong media type, malformed JSON, or an invalid body returns `400 {"error":"invalid_request"}` without changing metrics or events.

The first valid submission for a request ID creates a job. Register the normalized payload and its job synchronously (or atomically with equivalent behavior) before scheduling any processing. Once registered, a valid POST for the same request ID and equal normalized text **and** scenario returns `200` with the original job's current snapshot. A different normalized text **or** scenario returns `409 {"error":"request_conflict"}` without creating or changing a job. This also applies to overlapping POSTs. A new acceptance returns `202` with a queued snapshot, except when the response-lost fault below suppresses the reply.

`GET /api/jobs/{jobId}` and `GET /api/requests/{requestId}` return `200` with the current job snapshot or `404 {"error":"not_found"}` for an unknown ID. Request lookup must work after acceptance even if no POST reply arrived. The two GETs and successful POST replies all return the direct job object, without an envelope:

```json
{"jobId":"job-1","requestId":"inspection-1","state":"queued","result":null,"processingAttempts":0}
```

`jobId` is an opaque, unique, URL-safe string. Allowed states are `queued`, `processing`, `retry-wait`, `completed`, and `failed`. `result` is `null` except in `completed`, when it is `{"summary":"Inspection reviewed: Check relay antenna"}` using exactly `"Inspection reviewed: "` plus normalized text. `processingAttempts` counts starts on this job, including its first start. `completed` and `failed` are terminal. The scripted scenarios all finish `completed`; `failed` is reserved for terminal processing failure.

## Faults and recovery

- `normal`: `queued → processing → completed` with one processing attempt.
- `response-lost`: after registering the accepted job, emit `response-lost` and destroy the actual HTTP socket before writing any response headers or body. This happens once per request ID, without cancelling processing. The job follows the normal one-attempt path. A repeated submission retains the same request ID and normalized payload, and must not create a replacement job.
- `processing-unavailable`: attempt 1 enters `processing`, fails with `processing-unavailable`, and puts the job into `retry-wait`. The fixed retry delay is **1,000 ms**. Attempt 2 starts no sooner than 1,000 ms after entry into `retry-wait`; a busy event loop may run it later. Throughout the wait, reads show `retry-wait`, `result: null`, and `processingAttempts: 1`. The only retry is on the same job: `retry-wait → processing → completed`, ending at two attempts.

The UI creates one request ID per logical inspection and persists that ID with the submitted text and scenario before the first POST. Retain them through bounded submission retries and page reload or reconnect. With no acknowledged reply, or when resuming, look up the job by request ID first. If found, continue tracking it without another POST. If the UI retries an unresolved submission, use the same ID and payload; do not allocate a replacement ID.

## Metrics and events

`GET /api/metrics` returns a direct JSON object whose counters start at zero:

| Field | Counts |
| --- | --- |
| `logicalInspections` | Distinct request IDs in valid POSTs, including accepted requests whose replies are lost |
| `submissionAttempts` | Every valid POST, including replays, conflicts, and lost replies |
| `jobsCreated` | Created jobs |
| `processingAttempts` | All processing starts across all jobs, including same-job retries |

GETs do not change counters or emit events.

`GET /api/events` returns a direct JSON array in ascending `seq` order. Each event has `seq` (integer, starts at `1`, increments by `1`), `type`, `requestId`, and `jobId` (string or `null` when not yet known), plus these fields:

| `type` | Additional fields |
| --- | --- |
| `submission-attempt` | `scenario`; `jobId` is the registered job if already known, otherwise `null` |
| `job-created` | `state: "queued"` |
| `processing-started` | `state: "processing"`, `attempt` (1-based) |
| `processing-unavailable` | `state: "retry-wait"`, `attempt: 1`, `retryDelayMs: 1000` |
| `processing-completed` | `state: "completed"`, `attempt` |
| `processing-failed` | `state: "failed"`, `attempt` (only if terminal processing failure occurs) |
| `response-lost` | `state: "queued"`; occurs after `job-created` and before processing starts |

A valid POST emits `submission-attempt` before any creation or fault event for that POST. Replays and conflicts emit only `submission-attempt` for that POST; existing jobs can progress independently. A job's processing events follow its state transitions in order. Events from unrelated jobs may interleave.

## Acceptance and baseline

- Normal, lost-reply, and unavailable-worker paths each create one logical inspection and one job per distinct valid request ID. The final result is deterministic.
- Verify actual connection loss with no HTTP response and recover the same job by request ID, including after UI reload or reconnect. An explicit replay adds one submission attempt but no logical inspection, job, or worker attempt.
- With overlapping same-ID submissions, exactly one creates a job; normalized matches replay it and conflicting text or scenario receives `409`. Invalid submissions do not affect counters or events.
- Observe `retry-wait` before the retry, with no completion in that state. Verify both processing starts use the same job ID and the job completes on attempt 2.
- The intentionally broken baseline uses the same wire shapes, faults, and metrics but creates a new job on a valid repeated POST with the same request ID, returning `202` rather than replaying or rejecting it. Request lookup keeps pointing to the first job and response loss still occurs at most once per ID. Extra jobs and missed replay/conflict behavior are expected baseline failures, not acceptance criteria for the corrected implementation.
