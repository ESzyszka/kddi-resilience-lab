# KDDI Satellite-to-AI Resilience Lab

A local, synthetic prototype for field inspections. A technician submits a note and a mock asynchronous worker returns a deterministic summary. If the server accepts the inspection but the browser never sees the reply, retrying must not create a second job. The broken checkpoint deliberately does; the repaired checkpoint recovers and reuses the first job.

The application is ordinary deterministic code. Factory coordinates the separate engineering workflow: reproduce the defect, investigate it read-only, patch the application, then have an independent validator run the acceptance suite frozen before the repair.

## Setup

Use Node.js 20 or newer (with npm), a browser, and Git. The shell examples use Bash and `curl`; the ZIP setup also uses `unzip`. The application has no dependencies to install, no credentials, and no external APIs.

If you received the ZIP, run these commands from the directory where you saved it. `source/` in the ZIP is the final tracked snapshot for browsing; clone the included local Git bundle to access both checkpoints and their history. No network fetch is needed.

```bash
unzip kddi-resilience-lab.zip -d kddi-resilience-lab-package
git clone ./kddi-resilience-lab-package/kddi-resilience-lab.bundle kddi-resilience-lab
cd kddi-resilience-lab
```

If you already have the repository, go to its root instead. Check the prerequisites:

```bash
node --version
npm --version
git --version
```

## Run the application

Start the server in a terminal and keep it running. `PORT=0` chooses a free loopback port and prints the actual URL.

```bash
PORT=0 npm start
```

1. Open the printed URL in a browser. Enter a synthetic note under **Inspection notes**, such as `Check relay antenna`. Choose **Normal** and click **Submit inspection**. Look for one request ID, one job ID, and a completed summary.
2. Choose **Response lost after acceptance** and submit. Follow the **Event log** from job creation to socket loss and recovery. The broken browser immediately retries with the same request ID and tracks a second job; reloading finds the first job. The repaired browser checks the saved request ID first and tracks the original job with only one POST. Refresh on the same origin to check that reload also recovers that job without another POST.
3. Choose **Processing unavailable once** and submit. The event log is more reliable than a live glance for catching the retry window. Look for `retry-wait`, then a second processing start, both on the same job ID.

## Compare the checkpoints

Use detached local Git worktrees rather than switching or resetting your current branch. Run from the repository root:

```bash
LAB=$(mktemp -d)
git worktree add --detach "$LAB/baseline" lab-baseline
git worktree add --detach "$LAB/repaired" lab-repaired

(cd "$LAB/baseline" && npm run replay -- normal --expect baseline)
(cd "$LAB/baseline" && npm run replay -- response-lost --expect baseline)
(cd "$LAB/repaired" && npm run replay -- response-lost --expect corrected)
(cd "$LAB/repaired" && npm run replay -- processing-unavailable --expect corrected)
```

Each replay starts a fresh loopback server. `--expect` checks the appropriate outcome for the checkpoint; the replay requests themselves are the same. To compare browser behavior side by side, print the temporary directory with `printf '%s\n' "$LAB"`. Set `LAB` to that value in each of two separate terminals, then run:

```bash
# Terminal 1
cd "$LAB/baseline" && PORT=4317 npm start
# Terminal 2
cd "$LAB/repaired" && PORT=4318 npm start
```

Open `http://127.0.0.1:4317/` and `http://127.0.0.1:4318/`. If a port is already in use, start with `PORT=0` instead and use the printed URL. Ports are distinct origins, so browser storage stays separate.

For the lost-reply comparison, the replay sends the same request ID and payload twice. The first request receives **no HTTP status, headers, or body**: the fault closes the HTTP socket after acceptance, before writing the response. `GET /api/requests/{requestId}` can still retrieve that accepted job. The second POST is deliberate, even against the repaired checkpoint. This exercises server deduplication separately from browser recovery, so expect two submissions for the repaired replay but one for the repaired browser.

Expected counters for one scenario on an empty server, after all jobs complete:

| Scenario | Logical inspections | HTTP submission attempts | Jobs created | Processing attempts |
| --- | ---: | ---: | ---: | ---: |
| Normal, one POST | 1 | 1 | 1 | 1 |
| Lost reply + explicit POST replay, broken | 1 | 2 | 2 | 2 |
| Lost reply + explicit POST replay, repaired | 1 | 2 | 1 | 1 |
| Worker unavailable, one POST | 1 | 1 | 1 | 2 |

The broken repeat returns `202` and a different job ID; the repaired repeat returns `200` with the original job ID. The repaired API returns `409` for a different normalized payload (text or scenario) under the same request ID. A worker retry is not another submission or another job. The worker fault delays attempt 2 by at least 1,000 ms in the lab; that is a fixture setting, not a network measurement.

### Tests, diff, and reset

Run the same frozen acceptance suite on both checkpoints. Run these as separate commands in an interactive terminal; do not use `set -e` here, since a failing baseline suite is expected. Independent validation reported 4 passed, 5 failed, and 0 skipped on `lab-baseline` (exit `1`), and 9 passed, 0 failed, and 0 skipped on `lab-repaired` (exit `0`). A successful baseline replay only means the scenario reproduced the expected broken behavior, not that the baseline meets the contract.

```bash
(cd "$LAB/baseline" && npm test); printf 'baseline test exit: %s\n' "$?"
(cd "$LAB/repaired" && npm test); printf 'repaired test exit: %s\n' "$?"
git diff --exit-code lab-baseline lab-repaired -- test
git --no-pager diff --stat lab-baseline lab-repaired
git --no-pager diff lab-baseline lab-repaired -- server.js public/app.js
```

The test-only diff should have no output and exit `0`. The full diff is the checkpoint-to-checkpoint patch, not a comparison with uncommitted changes.

Reset the server by stopping it with Ctrl+C in the terminal where you started it, then starting it again. Refreshing a page does not reset server metrics or events. For a clean browser demo, also open a new private window (close previous private windows first, since they may share storage) or clear site data for the demo origin. Keep the same browser profile and origin if demonstrating reload recovery; do not restart the server for that shot.

To confirm that a restarted process is fresh, set `URL` to its printed URL and inspect the counters and event list:

```bash
URL=http://127.0.0.1:4318
curl -fsS "$URL/api/metrics"; printf '\n'
curl -fsS "$URL/api/events"; printf '\n'
```

After stopping both servers, clean up the temporary checkouts from the repository root. Git refuses to remove a dirty worktree without force; review any local changes rather than discarding them.

```bash
git worktree remove "$LAB/baseline"
git worktree remove "$LAB/repaired"
rmdir "$LAB"
```

## Boundaries

This is a hypothetical KDDI-inspired scenario. It has no access to KDDI infrastructure and does not reproduce real Starlink behavior. The socket close and one failed processing attempt simulate two different failure modes. The lab uses one process and in-memory jobs, metrics, and events. It does not provide restart durability or coordination across replicas. It has no real AI model, external services, authentication, or production network controls.

See the [application contract](docs/CONTRACT.md), [Factory specialist configuration](docs/FACTORY.md), [engineering records](evidence/WORKFLOW.md), [eight-minute presenter notes](docs/PRESENTER.md), and [saved rehearsal](evidence/rehearsal/README.md).
