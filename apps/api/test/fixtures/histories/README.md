# Temporal workflow history fixtures — the replay gate

`test/replay/temporal-replay.spec.ts` (`pnpm test:replay`, part of `pnpm check`) replays
every `*.json` history here against the CURRENT workflow code in ONE batch
(`Worker.runReplayHistories`). A code change that would break a workflow already in
flight fails the gate with the exact divergence — before it reaches a stack.

## The v10 corpus

WORKFLOW_VERSION 10 (one-cr-store Phase 8) keeps only ids in the workflow: every checkpoint is
`applyCrChangesFn` (the ops of one decision, through the CR store, its result the progress the
workflow decides on), a new run reads its progress through `readCrProgressFn` first, a
continue-as-new carries no state (`continues: true`), and a step's outputs are read by its accepted
attempt's placement (`loadStepOutputsFn` takes steps). The v9 CR corpus is retained under `v9/`
(and its `v9-before-*` intermediates beside it); those histories belong to `rogo-v9` and never
replay on the new queue — v10 is deployed with no CR in flight, no `worker-prev`. The two
independent workflow types (headless intake and run analysis) keep their histories at the root.
The root captures below are fresh, from the same scenarios and commands, now on v10.

Recaptured within v10 for one-cr-store 8.4 (no version bump: v10 has never run anywhere): the
progress names no attempt — a step's, a gate's and the park's record ids are read from the
attempts' placement — so an allocation no longer writes a checkpoint of its own, the gate's saved
memory (`failed_list`) carries no record ids, and `readCrProgressFn` returns each gate's records
read by placement (`gates`) beside the progress. Captured from one full sim run with every
`ROGO_*_CAPTURE_DIR` set to one directory, imported with `pnpm histories:capture --from-dir <dir>`
(the import loads `env.ts`: give it dummy `DATABASE_URL`, `REDIS_URL`, `TEMPORAL_ADDRESS`,
`WEB_ORIGIN`, `HEALTH_TOKEN` (16+ characters), `WEBHOOK_RECONCILE_INTERVAL_MS`, `AUTH0_ISSUER` and
`AUTH0_AUDIENCE`); the budget sims write theirs straight into this folder.

## The v9 corpus (retained under `v9/`)

WORKFLOW_VERSION 9 deliberately replaces the v8 CR interpreter with compact `CrState`,
checkpoint projection and park-bound Updates. The previous CR corpus is retained under `v8/`;
those histories belong to `rogo-v8` and never replay on the new queue. Its running workers and
readers must drain before v9 activation. The two independent workflow types (headless intake and
run analysis) keep their histories unchanged at the root and still replay in the current gate.

`cr-state-park-matrix.sim.spec.ts` starts the real interpreter from an explicitly retained
checkpoint for each of the 12 park kinds in rounds 1, 2 and 3. It checks exact memory, already
approved validators, producer count, assurance, check counters and escalation retention; only
the outstanding work executes. The round-2 histories are `park-<kind>-round2.json`. They exercise
resume, typed verdict/answer/carry-on/stop/preview release, and explicit override after an ordinary
resume of an exhausted park is refused. These fixtures prove checkpoint restoration; the natural
park-producing paths are exercised by the workflow simulations (`apps/api/test/sim/`, `test:api:sim`, run
after every develop deploy in the post-deploy `tests` suite, not in `pnpm check`) and the kept e2e smoke set (`pnpm e2e:smoke`: 3 api and 5 web
files on the one e2e stack, `rogo-e2e-1`; api behaviour beyond them is in
`apps/api/test/integration/`, on fakes).

`cr-state-continue-as-new.sim.spec.ts` lowers the isolated server's history suggestion threshold.
Its real 12-step run spans six executions; **every** execution is retained as
`continue-as-new-run<N>.json`, replayed separately, with stable generation, monotonic sequence,
new execution epochs and no repeated activity. The root corpus replay checks all of these plus
the unchanged independent workflow histories, with and without the production interceptor.

`interrupted-automatic-resume.json` comes from a natural worker-shutdown interruption during
a producer revision. The dispatcher resume loads its durable actor, increments that step's
automatic allowance once, and a duplicate delivery returns the applied receipt while another
step is parked. A later operator resume leaves the automatic allowance untouched.

`pause-after-verdict.json` and `pause-unpause-after-verdict.json` come from natural human
ticket waits. Accepted CR-wide controls remain queued while a verdict retires their admitted
park, then apply at the next scheduler boundary. The first also proves an applied duplicate
keeps its receipt while a newly delivered control naming the retired park is refused.

`gate-position-parallel-human-run1.json` records parallel reviewer dispatch, primary-ticket
ownership, handoff after the first verdict, a producer revise and the next human review.
`gate-position-cached-human-run<N>.json` retains every execution of a natural continue-as-new
while a human gate waits. Bounded notification Updates during verification grow the isolated
server history; cached restoration keeps the same activity and ticket without executing it again.
The continue-as-new exception must unwind the gate rather than become a missing verdict.

The intermediate unshipped captures changed by these checkpoint boundaries remain under
`v9-before-gate-position/`; the root contains fresh captures from the same scenarios.

`preview-redo-waiting.json` and `preview-redo-paused.json` record an operator redo leaving
a preview-capacity wait. The waiting lease is removed before the target runs; a paused redo
keeps its pause until explicitly released. `base-conflict-activity-run1.json` and
`base-conflict-parallel-gate-run1.json` retain the exact scheduled record when an execute call
throws. The resulting park identifies that conflict rather than an older record or a successful
parallel sibling, and resume completes without repeating the producer or approved sibling.
`base-conflict-parallel-rejection-run1.json` and `base-unchecked-parallel-rejection-run1.json`
record a typed target-base failure beside a genuine rejection in an authored `onBlock: fail`
gate. The prerequisite failure parks before any producer retry; resume retains that rejection
and performs the normal revision afterward. An unchecked base never invents a merge conflict.
The earlier unshipped captures without this typed marker remain under
`v9-before-base-check-marker/`.

`redo-implementation-phase-lifecycle.json`, `redo-phase-phase-lifecycle.json` and
`redo-later-phase-phase-lifecycle.json` exercise natural operator redo after two phases completed.
Real phase synthesis and the strict phase-transition activity expose stale persisted rows: the
implementation redo archives the exact old generation even when its target-base update conflicted,
while phase redos reset only their retained suffix and make the enclosing child runnable. Resume
finishes through legal transitions; the later-phase case keeps the completed first phase intact.
The redo's phase-effect stamp prevents conflict completion from superseding the fresh generation.

`gate-convergence-ask-resume-execution0-run1.json` and `gate-convergence-ask-override-execution0-run1.json`
(`test/sim/gate-convergence.sim.spec.ts`) carry the `gate-convergence-ask` marker
(verified-review-cycle 8.3): after a revise that claimed to fix the one concern sent back, the
next detailed-design round closes it and raises two new ones, so the gate parks on its question
(`gate_blocked`, cause `not_converging`) instead of revising — after the marker and the
`convergenceCheckpointsFn` read. Resume sends the revise anyway and the next round approves;
override accepts the work with no further revise. Captured with
`ROGO_DESIGN_CORRECTION_CAPTURE_DIR=<dir> pnpm --filter @rogo/api exec vitest run --project sim
test/sim/gate-convergence.sim.spec.ts`, then `pnpm histories:capture --from-dir <dir>`.

`gate-resume-completion-park-repark.json` (`test/sim/gate-resume-reruns-rejected.sim.spec.ts`,
the "parks again" story) was recorded before the `gate-resume-reruns-rejected` marker existed and
carries none: a gate whose `local_verification` rejects on missing evidence parks, Resume
re-enters the round, the kept rejection is read back without the check being asked, and the gate
parks again — two `executeActivityFn` calls in all. It is the proof that a change request parked
and resumed before the marker replays as it ran. It cannot be recaptured: the same story now asks
the check again.

`gate-resume-reasks-checks.json` is that story on the code that has the marker: Resume re-enters
the round, the marker is recorded, the check's kept rejection is forgotten and the check is asked
again — three `executeActivityFn` calls. Refresh it with
`ROGO_GATE_RESUME_CAPTURE_DIR=<dir> pnpm --filter @rogo/api exec vitest run --project sim
test/sim/gate-resume-reruns-rejected.sim.spec.ts`, then `pnpm histories:capture --from-dir <dir>`.

`merge-gate-checks-only.json` (`test/sim/merge-gate-checks-only.sim.spec.ts`, the story where the
check approves) is the merge gate as today's table names it: the developer, then
`local_verification` alone, then the step after the gate — three `executeActivityFn` calls and no
reviewer. Its definition is its own, so it replays whatever the table says later. Refresh it with
`ROGO_MERGE_GATE_CAPTURE_DIR=<dir> pnpm --filter @rogo/api exec vitest run --project sim
test/sim/merge-gate-checks-only.sim.spec.ts`, then `pnpm histories:capture --from-dir <dir>`.

`test-determination-panel.json` (`test/sim/test-determination.sim.spec.ts`, the level 3 story) is a
run whose definition holds the test determination step between the detailed design's review and
the planner: two members decide, the consolidator follows with their records, and the history
records the step's own marker, `test-determination-panel`. A history without the step never asks
the marker. Captured with `ROGO_TEST_DETERMINATION_CAPTURE_DIR=<this folder> pnpm --filter
@rogo/api exec vitest run --project sim test/sim/test-determination.sim.spec.ts`, which replays the
history before it writes it.

## Refreshing it

A breaking interpreter change requires a new workflow version and fresh real-server histories.
Non-breaking changes use `wf.patched` and retain existing histories unchanged. Shipped patch IDs
are retired with `wf.deprecatePatch`, never removed directly.

Capture the real ephemeral test server runs into an explicit directory, then import through the
same all-or-nothing batch replay gate used by live captures:

```bash
ROGO_PARK_CAPTURE_DIR=/tmp/rogo-v9-corpus ROGO_CAN_CAPTURE_DIR=/tmp/rogo-v9-corpus \
  pnpm --filter @rogo/api exec vitest run --project sim \
  test/sim/cr-state-park-matrix.sim.spec.ts test/sim/cr-state-continue-as-new.sim.spec.ts
ROGO_INTERRUPTED_CAPTURE_DIR=/tmp/rogo-v9-corpus \
  pnpm --filter @rogo/api exec vitest run --project sim \
  test/sim/worker-interrupted.sim.spec.ts -t 'automatic interrupted resume'
ROGO_PAUSE_CAPTURE_DIR=/tmp/rogo-v9-corpus \
  pnpm --filter @rogo/api exec vitest run --project sim \
  test/sim/cr-pause-verdict-race.sim.spec.ts
ROGO_GATE_POSITION_CAPTURE_DIR=/tmp/rogo-v9-corpus \
  pnpm --filter @rogo/api exec vitest run --project sim \
  test/sim/cr-gate-position.sim.spec.ts
ROGO_PREVIEW_REDO_CAPTURE_DIR=/tmp/rogo-v9-corpus \
  pnpm --filter @rogo/api exec vitest run --project sim \
  test/sim/preview-lease-wait.sim.spec.ts -t 'redo during the wait'
ROGO_REDO_PHASE_CAPTURE_DIR=/tmp/rogo-v9-corpus \
  pnpm --filter @rogo/api exec vitest run --project sim \
  test/sim/cr-redo-phase-lifecycle.sim.spec.ts
pnpm histories:capture --from-dir /tmp/rogo-v9-corpus
pnpm test:replay
```

Live stack captures still require explicit addresses; use the e2e stack `rogo-e2e-1` (api 4600,
temporal 7234, below) or another owned stack, never production.
The capture command replays the complete selected batch before it writes any fixture:

```bash
ROGO_API_URL=http://localhost:4600 TEMPORAL_ADDRESS=localhost:7234 \
  pnpm histories:capture <crNumber|workflowId>=<fixture-name>
```

## On-disk forms

Two, one decoder (`src/infrastructure/temporal/history-fixture.ts`): proto3 JSON where the
SDK can produce it, otherwise `{ "format": "protobufjs-object", "history": … }` — the SDK's
proto3 serializer rejects `json/plain` payload metadata, which every real history carries,
so most fixtures are in the second form.
