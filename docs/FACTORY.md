# Factory specialist droids

Factory loads the project definitions in `.factory/droids/` as native `Task` subagent types. The main Factory session owns coordination, phase gates, and evidence review. The application does not launch droids or depend on Factory.

| `subagent_type` | Assignment |
| --- | --- |
| `investigator` | Inspects the baseline source and incident evidence without shell or edit tools. Reports the root cause and reproduction commands for the main session to run. |
| `repair-agent` | Edits assigned application files only, after the baseline defect is reproducible and the acceptance suite is frozen. Returns the patch rationale and actual check results. |
| `validation-agent` | Authors independent tests and fixtures before repair. After freeze, runs the identical suite on the baseline and candidate, checks hashes, and reviews the diff without edits. |

Each definition sets `model: inherit`, an explicit tool allowlist, and `mcpServers: []`. Factory supplies `TodoWrite` and `Skill` to custom droids by default; the role prompts prohibit loading additional skills. Factory does not expose `Task` inside subagents. The repair and validation prompts constrain file ownership; their edit and shell permissions are not filesystem isolation.

## Invoke from a Factory session

In an ordinary Factory session opened at this repository, `/droids` lists the project definitions. To delegate, ask the parent to call its native `Task` tool with the exact `subagent_type`, a short `description`, and a self-contained `prompt`. Do not pass a `complexity` override if the child should use the parent's active model.

If the main workstream session cannot select a project `subagent_type`, use `droid exec` as a launch adapter. Give it one named `Task` and no direct work. The main session still passes the evidence, decides when each phase may begin, and verifies the resulting files and logs.

Read-only example, run from the repository root:

```sh
droid exec --cwd "$PWD" --output-format stream-json --only-tools Task,LS \
  'Adapter only: call the native Task tool exactly once with subagent_type "investigator", description "Probe project investigator", and prompt "Configuration smoke check only. Use LS on the project .factory/droids directory. Make no changes, run no commands, and return your standard seven-line handoff." Do no work directly. Let the background report arrive and forward it without substituting another droid.' \
  > /tmp/kddi-investigator-probe.jsonl
```

For a real assignment, replace the smoke prompt with the phase, contract or evidence paths, allowed files, commands, and expected handoff. The outer tool allowlist also applies to the child. For an Opus parent, use:

| Phase | CLI flags beyond `--cwd` and `--output-format` |
| --- | --- |
| Investigation | `--only-tools Task,Read,Grep,Glob,LS` |
| Test authoring or application repair | `--auto medium --only-tools Task,Read,Grep,Glob,LS,Create,Edit,Execute` |
| Post-freeze validation | `--auto medium --only-tools Task,Read,Grep,Glob,LS,Execute` |

For a GPT parent, replace `Create,Edit` with `ApplyPatch`; inspect the available options using `droid exec --model <model-id> --list-tools`. Keep the original frozen test files and a separate hash record; withholding edit tools does not constrain what a shell command can write. Do not use unsafe permission bypasses.

## Verify the Task actually ran

Retain the `stream-json` output. For each launch, check for a `tool_call` with `toolId: "Task"` and the requested `parameters.subagent_type`, then a `tool_result` with the same `id`, `isError: false`, and a child `task_id`. Check for the automatic `Background task completed.` message with that same `task_id` and the child's seven-line report. A successful process exit, a launch acknowledgment, or a parent summary alone does not prove child completion. Application claims still require the underlying results and diff.

## Configuration smoke check

Droid CLI 1.24.0 launched all three named specialists using Opus 5.5. Each invocation allowed only `Task,LS`, exited 0 with empty stderr, and returned a seven-line handoff. These checks listed the three definitions; they did not investigate, repair, or validate the application.

| Droid | Parent session ID | Child task ID |
| --- | --- | --- |
| `investigator` | `937a3443-aaf0-49c5-adaf-27c9e3223373` | `9a19c4dd-2a32-49eb-8e03-7ad7a3810250` |
| `repair-agent` | `213f911d-10bd-438e-8ccd-f3ee46faa44a` | `16613214-c4e0-47da-a383-b2c6f05f1c98` |
| `validation-agent` | `a7e681cb-e439-4017-9637-4e710461aec2` | `e2bca84f-ef59-4493-ac23-1d2be76edb6a` |

The workstream Shared File Space archive `evidence/factory-setup-smoke.zip` contains the raw configuration smoke streams. Keep application workflow records separate.

References: [Factory custom droids](https://docs.factory.com/harness/subagents), [Droid Exec](https://docs.factory.com/droid-exec/overview).
