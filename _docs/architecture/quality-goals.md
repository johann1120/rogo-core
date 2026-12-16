# Quality goals

Rogo runs long, unattended change requests on real models, so four qualities matter more than the
rest: a change request in flight survives a restart of the code that runs it, the verification
gate gives the same answer wherever the work is done, a failure can be explained from what the run
wrote down, and every fact about a change request has one writer. Each goal below is told as an
arc42 quality scenario — stimulus, response, measure — with the gate or check that measures it and
the price the repo pays for it. The measurable limits, and which of them a gate already holds,
are the rule set's: `arch.quality-goals` (`_rogo/architecture/quality-goals.md`).

| # | Goal | Measured by |
|---|---|---|
| Q1 | An in-flight change request survives a worker restart | `pnpm test:replay`, the deploy guard, the workflow-task sweep |
| Q2 | The gate runs on fakes, on a Mac and on the Linux worker | `pnpm check`, `no-child-process.ts` |
| Q3 | Every failure is explained from its own log | `pnpm logs cr <id>`, `rogo/no-silent-catch`, the logger lint |
| Q4 | A change request's facts have one writer | `rogo/cr-facts-through-the-store`, the CR store's port contract |

## Q1 — An in-flight change request survives a worker restart

- **Stimulus.** The worker restarts — a deploy, `pnpm worker:restart`, a crash — while change
  requests are in flight, and the code it comes back with may differ from the code their histories
  were recorded on.
- **Response.** Temporal replays each workflow's history against the current code and the change
  request carries on from where it stood. A change that alters the command sequence is guarded by
  a `wf.patched('<id>')` marker, so older histories take the old branch; a change the corpus
  rejects bumps `WORKFLOW_VERSION`
  (`apps/api/src/change-requests/infrastructure/temporal/workflows/version.ts`, 10 today), and the
  task queue becomes `rogo-v<N>`.
- **Measure.** `pnpm test:replay` (the `test:replay` stage of `pnpm check`,
  `apps/api/test/replay/temporal-replay.spec.ts`) replays every history in
  `apps/api/test/fixtures/histories/` in one batch with `Worker.runReplayHistories`; a divergence
  fails the gate before it reaches a stack. At deploy, `_rogo/deploy.sh` refuses a
  `WORKFLOW_VERSION` change, or any change to a `temporal/` folder, while change requests are in
  flight, unless the operator passes `--force`. On a running stack the invariant sweep (`platform/features/invariants/workflowTaskSweep.ts`)
  logs `workflow.task.failing` for every workflow that cannot replay, and the system status shows
  it as the `workflows.replay` check.
- **Trade-off.** Every workflow edit carries either a marker or a version bump with a refreshed
  corpus (`pnpm histories:capture`). Markers accumulate — the api source names about twenty patch ids —
  and retiring one takes two releases (`deprecatePatch` first). Workflow code runs in Temporal's
  sandbox, so everything it learns comes through activities. Version 10 dropped the `cr_state`
  table, so it could only be deployed with nothing in flight.

## Q2 — The gate runs on fakes, on a Mac and on the Linux worker

- **Stimulus.** `pnpm check` runs on a developer's Mac, or inside a change request's Linux worker
  (node-slim: no Docker, no python3, GNU coreutils), where the developer agent's work is checked.
- **Response.** Every stage gives the same answer in both places, because no gate spec starts a
  real process or needs a container: each port has a fake, and the real git, harness and script
  behaviour is tested after the develop deploy instead.
- **Measure.** `scripts/check.sh` runs the stages of `scripts/gate-stages.json` side by side and
  names every red one. `apps/api/test/_helpers/no-child-process.ts`, a setup file of the `default`
  and `isolated` vitest projects, replaces every `node:child_process` launcher with one that
  refuses, and fails the file in `afterAll` even when the caller swallowed the error. Specs whose
  subject is a real process are listed in `apps/api/test/_helpers/real-process-specs.ts` (the
  `real` project) and run in the post-deploy `tests` suite, beside the sim suite and the box set of
  `scripts/test-deploy.sh --post-deploy`. Each fake is held to its port's shared contract in
  `apps/api/test/port-contracts/`.
- **Trade-off.** A regression in real git or process handling surfaces only after a develop
  deploy, not at the gate. Every port carries a fake that has to keep up with its adapter. The e2e
  smoke set stays at eight files, so a UI change proves itself with a component test.

## Q3 — Every failure is explained from its own log

- **Stimulus.** A step fails or parks: a model's reply is refused, a subprocess exits non-zero, an
  activity times out, a submit is rejected until a ceiling stops it.
- **Response.** Every line the run causes carries its `changeRequestId` (and, inside a step,
  `activityRecordId`, `stepActivityType`, `stepAttempt`), written by the logger's mixin from the
  current run frame (`run-context.ts`, `logger.ts`). A failure line carries the error under `err`
  with its cause chain and, where the failure was decided on output, that output as `evidence`
  (`failureEvidence()`, at most 4096 characters, secret-scrubbed). Copies that outlive the logs'
  retention sit on the attempt: `activity_records.error_detail` and `last_rejection`.
- **Measure.** `pnpm logs cr <id> --level=warn` (and `cr_logs` on develop and prod) answers
  "why did it fail" without opening the code; `explain_cr` returns `problem.evidence` and
  `causeChain`. Lint holds the writing side: `rogo/no-silent-catch` refuses a catch that neither
  logs, rethrows nor names the error; `no-restricted-syntax` refuses `err: e.message` and
  `String(e)`, a value import of `pino` and `console` in runtime code.
- **Trade-off.** Log volume: develop and e2e run at `debug` — develop's lines bounded by 72 h of
  retention, e2e's kept only in its containers (it runs no Loki). Evidence
  is cut in the middle past 4 KB. Every catch costs a line, or a `silent-catch-ok:` comment with
  its reason, and a line written outside any frame carries no change request id.

## Q4 — A change request's facts have one writer

- **Stimulus.** Two writers reach one change request at once: a retried activity, an activity left
  over from a terminated execution, a person acting on the CR page, a sweep.
- **Response.** `ICrStore` (`change-requests/core/ports/CrStore.port.ts`) applies each `CrChange`
  in one transaction, fenced by the generation, the operation id's receipt and the document's
  version. A repeat returns its stored receipt and writes nothing; a stale version is refused with
  the current document; a write at another generation is refused for good. The durable event and
  the outbox row commit with the change.
- **Measure.** The eslint rule `rogo/cr-facts-through-the-store` reports any reach into a CR table
  outside the `PrismaCrStore*.ts` adapter; `apps/api/test/port-contracts/CrStore.contract.ts`
  holds the fake to the same rules; the replay corpus proves every checkpoint goes through
  `applyCrChangesFn`.
- **Trade-off.** A new CR fact is a new `CrChange` kind with its pure rule and a field on `CrView`,
  not a quick table. The older domain ports (`IRunHistory`, `IStepIns`, …) remain as adapters over
  the store, one indirection more, and cross-CR questions go through the index columns the store
  writes beside each document.

## See also

- [`../environments.md`](../environments.md) — the system status and where the post-deploy tests run.
- [`../observability-framework.md`](../observability-framework.md) — "Logging a run and its failures".
- [`../storage-layer.md`](../storage-layer.md) — "Facts, projections and stores kept separate".
- [`crosscutting.md`](crosscutting.md) — data, errors and logging, security across the domains.
