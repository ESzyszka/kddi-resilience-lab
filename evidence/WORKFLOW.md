# Before-and-after execution evidence

The same frozen acceptance suite passed **4 of 9** tests on `lab-baseline` and **9 of 9** on `lab-repaired`, with no skips on either ref. In the lost-reply replay, the original POST lost its HTTP response on both refs. The explicit repeat changed from `202` and a duplicate job to `200` and the original job.

This index is also published by itself as `workflow-evidence.md` in Shared File Space. Its relative links point to the supporting files in the repository and complete evidence archive.

## Baseline incident

`lab-baseline`: `dbe833b1bb6eb09d5d9198b8765a830afcebc392`.

The [incident packet](workflow/baseline-incident.md) records the synthetic request and job IDs, the failed corrected replay gate, the captured counters and events, and the baseline source paths. The linked logs are saved output from executed runs, not live terminal sessions.

The read-only `investigator` identified unconditional job creation after lookup on the server and a browser recovery branch that resubmits before lookup. The report's `needs_changes` status describes the intentional baseline defects, not an unsuccessful Task. No shell commands or edits were made by the investigator. The main session reran `npm run replay -- response-lost --expect corrected` against the baseline and observed exit `1` with `202 !== 200`.

## Repair and replay comparison

`lab-repaired`: `4a538804b88b1132f618fa529589f8ca0f43e759`, tagged after the independent gate. The baseline-to-repaired diff changes only `server.js` and `public/app.js` (10 insertions, 11 deletions). On the server, a matching normalized payload returns `200` with the existing snapshot; changed text or scenario returns `409`. In the browser, a missing reply goes to request lookup before any repeat POST. The diff passed `git diff --check`; `git diff --exit-code` on the frozen test and fixture exited `0` with no output.

The `repair-agent` ran `npm run replay -- <scenario> --expect corrected` for each scenario on the patched files before the commit. All three exited `0`. These are repair self-checks, not independent validation. Counters are logical inspections / submissions / jobs / processing starts:

| Scenario | Saved baseline replay | Saved repair self-check |
| --- | --- | --- |
| Normal | [`1/1/1/1`](baseline/replay-normal.log) | [`1/1/1/1`](workflow/repair-selfcheck-replay-normal.log) |
| Lost reply, explicit same-ID POST | [`1/2/2/2`, `202` and new `job-2`](baseline/replay-response-lost.log) | [`1/2/1/1`, `200` and original `job-1`](workflow/repair-selfcheck-replay-response-lost.log) |
| Worker unavailable once | [`1/1/1/2`, same `job-1`](baseline/replay-processing-unavailable.log) | [`1/1/1/2`, same `job-1`](workflow/repair-selfcheck-replay-processing-unavailable.log) |

The repair specialist also ran `node --check` on `server.js`, `public/app.js`, and `scripts/replay.js`, all exit `0`. Its [spec self-check](workflow/repair-selfcheck-acceptance.log) ran `node --test --test-reporter=spec test/acceptance.test.mjs` and exited `0`: 9 passed, 0 failed, 0 skipped. That run did not open the browser.

The [main-session rerun on the detached candidate commit](workflow/main-candidate.log) independently reproduced the self-check numbers: spec suite 9 passed, 0 failed, 0 skipped; all three corrected scenario counters matched; the frozen hash check passed. The suite, all replays, and the hash check exited `0`. This is separate from the named validation assignment.

The presenter separately exercised the repaired UI in Chrome. Lookup found the accepted job without another POST, ending at `1/1/1/1`, and reloading kept tracking that job. The CLI intentionally sends a second POST to verify the `200` replay, so it ends at `1/2/1/1`. The browser observation is from rehearsal, not from the Node suite or CLI replay.

## Frozen acceptance suite

The `validation-agent` wrote the suite from the contract before repair. Its [pre-repair spec output](workflow/acceptance-pre-repair.log) records 4 passed, 5 failed, 0 skipped, exit `1`, from `node --test --test-reporter=spec test/acceptance.test.mjs`. The log shows repeat acceptance instead of replay or conflict, including replay during `retry-wait`. The main session then checked the application and tests against `lab-baseline` and [reran the normal replay, lost-reply replay, and spec suite](workflow/main-baseline.log) with exits `0`, `0`, and `1` respectively. The replay's success in baseline mode means it verified the defect; it does not mean the corrected gate passed.

Frozen SHA-256 values:

```text
db5c49ccd1efcdd7476a375b79ccd54966701fdd36bf6df6a97d76e49dad9827  test/acceptance.test.mjs
e94cd31794b0450ff3ee632b6bf7d38bffd0d7be07f51f24764fe15e13693f37  test/fixtures/inspections.json
```

## Independent acceptance gate

After repair, a new `validation-agent` Task ran the same frozen suite in clean, detached worktrees at the two commits listed above. It made no repository edits. The [before](workflow/independent-pre-state.txt) and [after](workflow/independent-post-state.txt) captures show identical test, fixture, package, replay-script, and contract hashes on both refs, with nine test cases and no skip, only, or todo markers. Only the two application files differ between refs.

| Ref | Executed command | Exit | Saved result |
| --- | --- | ---: | --- |
| `lab-baseline` | `node --test --test-reporter=spec test/acceptance.test.mjs` | 1 | [4 passed, 5 failed, 0 skipped](workflow/independent-baseline-test.log) |
| `lab-repaired` | `node --test --test-reporter=spec test/acceptance.test.mjs` | 0 | [9 passed, 0 failed, 0 skipped](workflow/independent-candidate-test.log) |
| `lab-baseline` | `npm run replay -- response-lost --expect baseline` | 0 | [`202`, `job-2`, `1/2/2/2`](workflow/independent-baseline-replay-response-lost.log) |
| `lab-repaired` | `npm run replay -- response-lost --expect corrected` | 0 | [`200`, `job-1`, `1/2/1/1`](workflow/independent-candidate-replay-response-lost.log) |
| `lab-repaired` | `npm run replay -- normal --expect corrected` | 0 | [`1/1/1/1`](workflow/independent-candidate-replay-normal.log) |
| `lab-repaired` | `npm run replay -- processing-unavailable --expect corrected` | 0 | [Same job from `retry-wait` to completion on attempt two, `1/1/1/2`](workflow/independent-candidate-replay-processing-unavailable.log) |

Exit fields are transcribed from the validator's [recorded exit files](workflow/independent-exits.txt). The suite and replays exercise the HTTP API; the validator reviewed the browser change statically and did not run Chrome. The specialist report predates the `lab-repaired` tag.

## Factory assignments

The Factory configuration smoke runs in [the setup documentation](../docs/FACTORY.md#configuration-smoke-check) confirmed that the named droids load. They are separate from the actual implementation workflow and are not evidence of application behavior or specialist assignment completion.

These sanitized CLI stream excerpts preserve the native `Task` call and matching successful launch result, plus the automatic completion record with the specialist's report. They omit the parent summary, system header, tool metadata unrelated to the assignment, launch prompt, and background notification boilerplate. The launch result alone does not prove completion.

| Actual assignment | Native call ID | Child session ID | CLI exit |
| --- | --- | --- | ---: |
| [`validation-agent`: freeze independent tests](workflow/task-validation-freeze.jsonl) | `call_34e07565d8b284f0_0` | `a1bf6f25-8b89-4a5d-ad67-68f9de1d0e96` | 0 |
| [`investigator`: diagnose duplicate work read-only](workflow/task-investigator.jsonl) | `call_9051fa57ae66b30f_0` | `ffb6d023-69f1-4d00-8ea2-69600f4d2f22` | 0 |
| [`repair-agent`: repair acceptance and lookup-first recovery](workflow/task-repair.jsonl) | `call_fc7d7615569456c5_0` | `9652280c-9933-4120-8aa6-7c870c05515c` | 0 |
| [`validation-agent`: run frozen gate on both refs](workflow/task-validation-final.jsonl) | `call_ab503d94c9865379_0` | `4e46bc88-ce79-42e6-b2d1-d3d84a5deb73` | 0 |
