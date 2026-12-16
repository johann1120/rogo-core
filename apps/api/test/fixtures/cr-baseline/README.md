# CR baseline — what reads a change request today, frozen

Phase 1 of `_plans/one-cr-store.md`, taken before the plan changed anything. Its spec,
`test/unit/change-requests/cr-baseline.spec.ts`, runs in the api's `default` vitest project, so it
is part of `pnpm check` (stage `test:api`). It is fake-only: no Postgres, no Docker, no child
process (`test/_helpers/no-child-process.ts`).

**The rule.** Every phase of the plan re-checks this baseline. A golden moves only where the
spec's header lists the difference with the phase that makes it — CR-wide answers (phase 2),
designing read from `stopAfter` (phase 7.6), the exported CR folder (phase 9). A difference no
phase lists is a bug.

## The seeded change requests

`seeds.ts`, written into one world (`world.ts`): the integration harness (`buildTestApp`, the real
Express app with every port on its fake) plus the fakes it leaves out — `TestPersonAsks` and
`FakeStepIns`, both reading the harness's run history. Each CR is made through the gateway with the
Null intake, its branch cut, started by `ann` on today's default definition (frozen); its records,
run history (runs, steps, rounds, placed records), asks, step-ins, redo requests, tickets and events
go into their fakes; its state is written through the projection port, one `cr.state.changed`
event per write; its finished steps are delivered through `deliverStepFiles` into the worktree.

| Folder | CR | What it stands for |
|---|---|---|
| `asks/` | CR-1 | The architect asks (`asked` record, `ask_wait` park on the ask), the person answers (ticket resolved, `ask_answer` input), the re-run delivers, the design review approves, then the detailed design asks in its turn and waits |
| `redo/` | CR-2 | An answered ask of the architect; a design review that sends the design back once (round 2, `send_back`) and approves; the detailed design delivered; then a person's redo of the solution design with an instruction: the redo request applied, a new round `openedBy: redo`, `roundRedos`, the state cleared from the step (`clearFor` `redo`) |
| `step-in/` | CR-3 | The architect running, a person steps in: the record closed `stepped_in`, the step-in row `stopped` with its anchor, the CR parked `stepped_in` on it |
| `two-runs/` | CR-4 | Run 1: an answered ask, then the architect fails and the CR fails. Started over from its first step: the restart's redo request, generation 1 reserved (`reserveRestart` from the cleared failed state), run 2 (`reason: restart`); the design, the detailed design, and the closer merges a PR — completed, sealed and audited |
| `multi-phase/` | CR-5 | The whole design and plan, `plan.yaml` rendered and retained under the planner, two phases: phase 1 planned, developed, reviewed, verified, CI'd, committed (its changes recorded) and closed; phase 2 planned and its developer running |
| `parallel-deliveries/` | CR-6 | The solution design's panel — two members delivering side by side, then the consolidator — and the gate's three reviewers (L1, L2, L3) delivering into one worktree at once; started with `stopAfter: detailed_design`, not yet reached |
| `recovered-generation/` | CR-7 | The detailed design fails on a lost worker and parks; `recover_cr` reserves generation 1 from the detailed design on (same run), files its redo request, and the step runs again in a new round |

Ids are `uid(scenario, n)` (`cb<scenario>-0000-4000-8000-<n>`); times are minutes after
2026-10-01 08:00Z (`at`); the clock is fixed at 12:00Z (`NOW`, `vi.useFakeTimers({ toFake:
['Date'] })`), so every time a fake takes is that one. The CR ids, the intake records' ids and the
fake commit shas are the fakes' counter's (`fakeUuid`, `fakeSha`, reset by `buildTestApp`):
deterministic, so kept as they are — a change in how many ids the harness mints before a seed moves
them all at once, and such a diff is an offset, not behaviour.

## What is pinned

`<scenario>/<read model>.json`, one per read model (`capture.ts`):

| File | Read through | What |
|---|---|---|
| `detail.json` | `GET /api/change-requests/:id` | The row the CR page opens with, its projection beside it |
| `snapshot.json` | `GET /api/change-requests/:id/snapshot` | The CR page's read model: definitions, phases and their records, runs → steps → rounds → records (the page's timeline), tickets, problem, parked gate, plan, stop, gate budgets, gate checkpoints, in-flight state |
| `events.json` | `GET /api/change-requests/:id/events` | The timeline's event replay, from the event log |
| `explain-cr.json` | `explain_cr` (`explainCr`) | `says`, the facts and next action, problem, attempt, workflow, redo preview, redo requests, freshness |
| `cr-timing.json` | `cr_timing` (`crTiming`) | `buildTimingReport` over the records, runs, phases and sessions, read from the store as `PrismaCrTiming.report` reads its tables (no agent turns or model requests: the store keeps none) |
| `cr-audit.json` | `cr_audit` (`crAudit`) | The real Run Audit Service over the real Run Analysis Service (the current audit set), auditing the record below; `not_recorded` for a CR whose run has not ended |
| `facts.json` | `DispatchService.factsOf`, `FakePipelineFacts.byIds` | The Dispatcher's facts for the CR (its `DispatchChangeRequest`, `designing`, `waiting`; or its unmerged entry) and the pipeline facts the in-flight view derives them from |
| `run-record.json` | `RunRecorder.seal` / `.snapshot` | The CR's run record — sealed when its run ended, a snapshot otherwise — its manifest and the content of every part it names, read from sources over the store as `PrismaRunSources` reads its tables |
| `asks.json` | `IPersonAskStore.listForChangeRequest`, `askPersonRunOf` | The asks the store lists for the CR, and for each ask's step and the later design steps what a run of it is told the person answered (`priorItems`) and has asked so far |
| `folder.json` | the fake worktree | The CR folder — every file under `_rogo/change-requests/CR-<n>-<slug>/` with its sha256, size and whether a delivery committed it |

Normalised: every id a fake mints with `randomUUID` would read `<random-n>` in the order it first
appears (`normalised`); none does today. Nothing else is rewritten.

## The store contracts (Phase 1.3)

`test/port-contracts/CrStateProjection.contract.ts`, run against `FakeCrStateProjection` in the
gate (`CrStateProjection.fake.spec.ts`), holds today's guarantees of `PrismaCrStateProjection` as
cases a later Postgres run uses unchanged: a repeated save applied once (its time and its one
event), a stale save refused, an old generation fenced after a restart, the event appended in the
state's transaction (an append that fails moves nothing; another writer on the stream loses
nothing; two writers on one sequence: one applies), parked controls, gate budgets, accepted-delivery
identity and parallel-delivery isolation (now the exporter's, `cr-folder-export.ts`). A Postgres harness provides the
same `ProjectionContractHarness`: `documents` (`PrismaProducedDocumentRepository`),
`failNextEventAppend` (an insert into `shared.event_log` made to fail inside the write's
transaction) and `appendOther` (an `appendEventIn` on `cr/<id>` from another transaction).

## Re-recording

From `apps/api`:

```
ROGO_BASELINE_WRITE=1 pnpm exec vitest run --project default test/unit/change-requests/cr-baseline.spec.ts
pnpm exec biome format --write test/fixtures/cr-baseline
git diff --stat test/fixtures/cr-baseline
```

Then list in the phase every golden that moved and why, and add it to the spec's header. JSON is
compared by value (biome's whitespace does not count). A read model added or retired moves
`READ_MODELS` in `capture.ts` on purpose; a golden left over for one no longer read fails the spec
until it is removed.
