# Behaviour baseline — what every doer and reviewer is shown, frozen

Step 0.0 of `_plans/design-review-rework/verified-review-cycle.md`, taken before the plan changed
anything. Every spec that reads this folder runs in the api's `default` vitest project, so it is
part of `pnpm check` (stage `test:api`).

**The rule.** Every phase of the plan re-checks this baseline. For an activity that does not adopt
claims, nothing here moves. For the detailed design and its reviewers, every file that moves is
listed in the phase that moves it, with why — a difference no phase lists is a bug.

## What is pinned

| Files | Spec | What |
|---|---|---|
| `submit-tools/<activity>.json` | `test/unit/change-requests/behaviour-baseline.spec.ts` | Every session tool the run is handed, composed as the engine composes it, each with its description and its input schema exactly as `tools/list` publishes it; the submit tool first. A doer with a revise variant has its revise run's tools beside them (`reviseRun`). |
| `prompts/<activity>.md` | same | The rendered prompt for one fixed input: the system prompt (`PromptResolver` over `_docs/prompts`), the output schema section appended to it (tool mode, file mode — what a person or a `user_session` writes `result.json` against — and the revise variant's), and the user message (`buildUserMessage`). |
| `legacy/detailed-design-delivery.json` | `legacy-detailed-design-delivery.spec.ts` | A stored detailed design without `claims` (CR-14 cycles 1 and 2) through `normalise`, the submit and stored schemas, the protocol lookup, the doer adapter (decisions, parts, `partsAt`, `partValue`, `apply`, `whatChanged`), its answers, `toOutput`, `render`, and the gate history (`gateDeliveriesOf`, rounds). |
| `legacy/revise-merge.json` | `legacy-revise-merge.spec.ts` | `revise-merge.ts` on CR-14's real revise: a whole payload (tool on a revise and on a first run, a person's `result.json` text), the envelope that rebuilds cycle 2 from cycle 1 (tool and file text — it merges to cycle 2 exactly), every refusal, `mergeAnswers`, the revise variant's tool and schema sections (by digest), and the revise scope rule on cycle 2. |
| `legacy/failed-list.json`, `legacy/failed-list.md`, `legacy/revise-brief.md` | `legacy-failed-list-recheck.spec.ts` | The failed-list path under both `review-and-ship.recheckScope` settings — the unit mirror of `test/e2e/gate-dispute-failed-list.e2e.spec.ts` on CR-14's detailed-design gate: the reviewer's stamped list, the list read back off a stamp and off a person's verdict, the revise bound, the rendered `failed_list` section and "Your previous work" section, and what the cycle-2 reviewer carries and owes under `all` and under `failed` (and when a cited file moves). |
| `legacy/resume-redo.json`, `legacy/cycle-briefs.md` | `legacy-resume-redo.spec.ts` | What a run sees after the next round, a park resume and a redo of the detail: the protocol's view of the run (`protocolRunState`), the revise base, the confirms a reviewer may carry, and the cycle brief each side is shown. The workflow side is `gate-redo-resume-baseline.spec.ts`. |

Held elsewhere and part of this baseline, unchanged here:

- `test/unit/governance/gate-corpus.baseline.spec.ts` (`test/fixtures/gate-corpus/`) — every gate
  that reads a citation, per locator; rewrite with `ROGO_BASELINE_WRITE=1` (its header).
- `test/unit/governance/obligation-ledger-baseline.spec.ts` and `obligation-ledger.spec.ts`
  (`test/fixtures/obligation-baseline/`) — every obligation's id, level and digest; refresh as
  that folder's README says.
- `test/unit/change-requests/gate-redo-resume-baseline.spec.ts`, `recheck-scope.spec.ts`,
  `revise-merge.spec.ts`, `failed-list.spec.ts` — the same paths on hermetic inputs.

All of them were green when this baseline was recorded.

## Completion-policy baseline (2026-11-13)

Plan: `_plans/_archive/one-completion-policy-for-doers-reviewers-and-closure-2026-11-13.md`,
step 1.1. Captured before changing completion behavior, from HEAD
`9f618dab165f284c97047729d0dd17a0228c8c3b` plus the operator's existing working-tree changes.
No production copy or subprocess is needed. The new `completion-policy/*.json` pins use the
existing compare/record helper and are exercised by `completion-policy.baseline.spec.ts`.

Every pin records the controlled README-only delivery/plan/tree/generation identity, its exact
runner facts, observed output and invocation trace. `disposition: preserved` means no intended
change. `phase-2` names the phase allowed to correct that row, with behavioral proof; keep the
before outcome visible when recording its intentional correction. Never regenerate unrelated pins.

| Pin / existing proof | Observed before outcome | Disposition / owning phase |
|---|---|---|
| `verification-pass.json` | Completion accepts; managed verification approves; one call each | Preserved |
| `verification-skip.json` | Explicit skip accepted by both consumers | Preserved |
| `verification-failure.json` | Both fail; completion issues blanket repair instruction | Phase 2: classify attribution and bound the action |
| `verification-timeout.json` | Timeout diagnostics become blanket repair instruction | Phase 2: execution-limit diagnosis/handoff |
| `verification-environment.json` | Completion requests repair; managed verification parks | Phase 2: preserve environment ownership |
| `verification-mixed.json` | Environment and code failures become a single rejection/repair | Phase 2: retain both causes and routes |
| `verification-empty.json` | Completion accepts; managed verification parks | Phase 2: unavailable evidence consistently |
| `host-normal.json` | Accepted submission survives; runner/verification invoked once | Preserved |
| `host-unavailable.json` | Accepted submission survives; unavailable fact retained | Preserved |
| `host-repeating-repair.json` | Three identical checks, two nudges, then `no_progress` drops accepted report | Phase 2: retain non-repairable handoff; preserve genuine repair protection |
| Circumstances C40 (`it.fails`) | Honest blocked submit retained; code review can approve it | Phase 2.5; Phase 5 extends closure/aggregate agreement |
| `close-phase.spec.ts` | Blocked final steps park; unreadable/missing statuses remain distinct | Phase 3 exact identities, Phase 5 shared conditions |
| `behaviour-baseline.spec.ts` | All 19 activity prompts/tools and pinned records/readers unchanged | Phase 7 rendering; only documented earlier consumer migrations may change their own rows |
| `gate-exhaustion-baseline.spec.ts`, `gate-history-builder.baseline.spec.ts` | Gate exhaustion and recorded verdict history unchanged | Preserved unless a named route correction requires an explicit row update |
| `verification-command-selection.baseline.spec.ts` | Exact command/options resolution unchanged | Phase 2 ownership extraction preserves selection |
| `submission-waivers.spec.ts`, `snapshot-gate-override.spec.ts` | Bound waiver/override handling unchanged | Phase 3 input binding; retain separate authorizations |
| `phase-closer-override.int.spec.ts`, `override-review.baseline.int.spec.ts` | Readable closer acceptance and exhausted-gate override unchanged | Phase 3 binding; Phase 5 consumes authorization |
| `headless-host.baseline.spec.ts`, `headless-host-follow-ups.spec.ts`, `headless-host-no-progress.spec.ts`, `headless-host-no-progress-stored.spec.ts`, `completion-checks.spec.ts` | Host normal/deadline/unavailable/no-progress and independent check allowances unchanged | Phase 2 retained handoff; preserve generic protection |

Before-change execution: the 16 existing named suites passed **324 tests**, after rerunning only
the four loopback suites outside the sandbox's denied `listen(127.0.0.1)` boundary. The new
pin comparison and circumstances run passed **41 tests plus 1 expected failure** (42 total).
These are targeted fake-backed suites, not a full gate or e2e result. Companion real-process and
Temporal-sim cases retain their post-deploy placement.

### Phase 1 intentional declaration addition

Newly frozen level and aggregate rows now carry `completion_policy` in source tables and
`completionPolicy` in parsed definitions (`revision: completion-v1`, the level's declared sources).
The historical `doer-reviewer/before-phase-1.json` capture stays unchanged; the step-table suite
removes only that additive field to prove the earlier byte shape and hash, and separately proves
that source and parsed rows retain the declared policy while the historical rows have none.

The seven `cr-baseline` scenarios intentionally refresh only snapshot/facts declarations, their
derived definition hash (`a3256a9e…` → `b76b1569…`) in snapshot/facts/events/cr-audit,
and each run-record's events-part digest. A recursive JSON comparison found exactly **126 added
declarations, 51 derived definition-hash changes and 7 events-part digest changes**, across 29
files. No runtime outcome, event ordering, accepted record, authorization, prompt, verification
result or completion-policy before-outcome pin changed.

## The fixed input

- **CR-3 on the rig** for the prompts: the stored records in `../prior-outputs/cr-3/`, each
  activity handed the prior outputs it declares that CR-3 recorded; the documents an activity
  declares resolved by the real resolver over the rig's compiled `_rogo/`
  (`../obligation-baseline/rogo-mvp-test`); the phase activities on CR-3's first planned phase.
  CR-3 predates the design split, so its `detailed_design` prior output is CR-14's cycle 1, built
  by the real contract's `toOutput`. What the gatherer reads off a worktree (code map, history,
  gate history, functional area list) is not part of the input.
- **CR-14** for the legacy paths, `cr-14/`: rogo-mvp's own detailed-design gate, copied from
  `_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/steps/`
  at `85090d79` — `default-cr-4--detailed_design/cycle-1`, `default-cr-5--detailed_design/cycle-2`
  and `default-cr-5--detailed_design_review_l3/cycle-1`, each `result.json`. Biome-formatted, so
  JSON-equal to the source rather than byte-equal. The doer's list is built from
  `../obligation-baseline/rogo-mvp` over the documents the detail answered (`cr-14.ts`); the
  cited files' bytes are not recorded, so their digests are stand-ins.

The activities: `design_triage`, `solution_architect`, `design_review_l1..3`, `detailed_design`,
`detailed_design_review_l1..3`, `planning_triage`, `release_planner`, `plan_review_l1..3`,
`developer`, `code_review_l1..3`, `cr_reviewer` — every live doer and reviewer whose contract is a
change request's. The feature contracts (`cr_intake@1`, `merge_resolution@1`, `run_question@1`)
are no gate's doer or reviewer and are not pinned.

## The doer/reviewer records (plan-review-on-the-shared-doer-reviewer-base, step 0.4)

Real `activity_records` rows of every level and side, and what today's readers answer over them,
so every phase of `_plans/design-review-rework/plan-review-on-the-shared-doer-reviewer-base.md`
can tell the diffs it meant from the ones it did not.

**How they were captured.** From a copy of prod (`pnpm copy:from prod --fresh`, compose project
`rogo-copy`, `_docs/environments.md` → "A copy of prod"), on 2026-11-08, with
`apps/api/scripts/capture-doer-reviewer-baseline.ts`:

```
pnpm --filter @rogo/api exec tsx scripts/capture-doer-reviewer-baseline.ts [--container rogo-copy-postgres-1]
pnpm exec biome format --write test/fixtures/behaviour-baseline/doer-reviewer   # from apps/api
```

It runs `psql` inside the copy's Postgres container in a read-only transaction
(`default_transaction_read_only=on`), SELECT only, and rewrites `doer-reviewer/records/`: per CR a
`cr.json` (the change request with its `definition_snapshot`, its phases, runs and the caps of the
agents its records ran on) and one file per record, named
`<activityType>.[r<run>-][p<phase>-]c<cycle>[-<seat>][-<status>]` from its own step key (the run
only on a CR that ran more than once); `records/index.json` lists them with their ids and why each
CR was taken. The records are named by id in the script's `MANIFEST` (CR-16 whole, by its number),
so a re-capture of the same prod reproduces the same files — CR-2, CR-13 and CR-17 re-captured
from a fresher dump pinned identically.

**Scrubbed:** the copy's source root reads `/srv/rogo/source/`, any other `/Users/<name>` reads
`/home/operator`; emails and anything shaped like a credential read `[scrubbed]` (none were
found); `outputData.toolCalls` — the run's draft of its tool calls, read only to resume an open
draft, by no reader of a finished record — keeps each call's `tool` with its `input` as `{}` (the
draft schema's shape, without tens of MB of inputs). Nothing else is trimmed: every column and
key a reader reads is as prod stored it.

**What is in it** (rogo-mvp's CRs on prod):

| CR | Records | Stands for |
|---|---|---|
| CR-2 | 13 | assurance L1: design and plan gates that went back once (`design_review_l1`, `plan_review_l1` rejected, revised, approved), a phase developer and `code_review_l1`, the final review |
| CR-13 | 14 | L2: both designs' panel consolidators, `design_review_l2`, `detailed_design_review_l2`, `plan_review_l2`, developers with `deliveredTree` and `fixes` after a failed verification, `code_review_l2`, the final review |
| CR-16 | 18 | the whole CR, both runs: the solution design's panel (members, one failed, and the consolidator) and `design_review_l3`, then the redo's design, its detailed design panel (an `asked` consolidator record and the delivered one), `detailed_design_review_l3` and the release plan |
| CR-17 | 11 | L3: the detailed design's consolidator and its rejecting `detailed_design_review_l3`, the plan and `plan_review_l3`, an L3 code review that sent back and approved the revise, the final review that sent the developer back (`finalFix`) and approved |

Not in prod, so not here: a `detailed_design_review_l1` record (no CR ran its detailed design at
L1), a doer record with recorded `checks` (`doer-reviewer/recorded-checks.ts`: no advisory check
has flagged a delivery yet), and CR-16's plan review (it had not run when the copy was taken).
`behaviour-baseline.spec.ts` asserts each of these, so a re-capture that finds one says so.

**What is pinned** under `doer-reviewer/pinned/`, compared by value with `pinned.ts`:

| Files | Spec | Readers |
|---|---|---|
| `workflow/cr-<n>.json` | `test/unit/change-requests/behaviour-baseline.spec.ts` | `projectStepOutput`, `toldAssuranceLevel`, the hoisted assurance, `hoistOutput` (through the gate's write, `state-gate.ts`), `projectReviseOutputs`, `resolveAssurance` |
| `timing/cr-<n>.json` | same | `cr:timing`'s per-activity rows (`buildTimingReport` over the records alone — no turns, sessions or requests) |
| `run-audit/cr-<n>.json` | same | the obligation ledger, every attempt's obligation reads, the review gates and cycle (through the registered contracts' reads), and `obligations.unanswered`, `.unattested` (@1, @2), `.disputed`, `.ledger_mismatch`, `findings.off_list`, `run.obligation_ledger`, `doer.claims` |
| `bench/cr-<n>.json` | same | the design measurers (`design.input`, `.timing`, `.pricing`, `.levels`, `.execution`) |
| `review-protocol/`, `failed-list/`, `convergence/` | `stored-review-records-baseline.spec.ts` (e)–(g) | the protocol lookup's reads per record; each review's failed list (agent, verification, person) and what each revise was handed; `roundProgressOf` / `convergenceDecisionOf` over the real rounds |
| `code-review/cr-<n>.json` | `code-review-stored-legacy.spec.ts` | every code review through the stored schema, the deliverable spec and the protocol lookup, and the gate history the next developer and reviewer are shown |
| `web/models/cr-<n>/*.json` | `apps/web/src/change-requests/components/cr-detail/doerReviewerBaseline.spec.ts` | `gateCycleModel`, `obligationLedgerModel`, `obligationTitles`, `stepHeadline`, `stepPanelKit`, `PanelSection.panelItemCount`, `lib/panel` |
| `web/panels/cr-<n>/*.json` | `…/cr-detail/doerReviewerBaseline.panels.spec.tsx` (jsdom, api stubbed) | the visible text and api calls of `ReviewPanel`, `DeveloperPanel` and `PanelSection` over each record |

The web specs read the records and pins from disk (`cr-detail/__fixtures__/doerReviewerRecords.ts`),
never importing across apps. Re-record with `UPDATE_BEHAVIOUR_BASELINE=1` on the three api specs
(from `apps/api`) and the two web specs (`pnpm --filter @rogo/web exec vitest run …`), then format
the folder with biome — and list in the phase every file that moved and why.

## Re-recording

From `apps/api`:

```
UPDATE_BEHAVIOUR_BASELINE=1 pnpm exec vitest run --project default \
  test/unit/change-requests/behaviour-baseline.spec.ts test/unit/change-requests/legacy-*.spec.ts
pnpm exec biome format --write test/fixtures/behaviour-baseline
git diff --stat test/fixtures/behaviour-baseline
```

Then list in the phase every file that moved and why. JSON is compared by value (biome's
whitespace does not count); `.md` byte for byte. A new activity, or one retired, moves
`PINNED_ACTIVITIES` in `behaviour-baseline.spec.ts` on purpose; a file left over for an activity
no longer pinned fails the spec until it is removed.

`pinned.ts` is the one compare-or-record helper; `cr-14.ts` builds CR-14's gate from the copies.

## What moved it

- **design-levels-adoption Phase 10** (size guides, the size measured): `prompts/solution_architect.md`
  and `prompts/detailed_design.md` — each gains a "Size" section before its guardrails (about 2 pages
  and ~10 claims; about 3 pages and ~25 claims), a guide never a gate, its pages and claims recorded in
  the run record (10.1); `prompts/design_review_l1..3.md` and `prompts/detailed_design_review_l1..3.md`
  — one sentence after "format is never a finding": a design far past its guide may be called out as
  a judgement (a `note_down`), its size alone never sends it back. `legacy/detailed-design-delivery.json`
  — `toOutput` of CR-14's cycle-1 and cycle-2 detail gains `size` (`pages` 17.3 and 19.2, `characters`
  51919 and 57687, `claims` 0: the deliveries predate claims), stamped by the system from the rendered
  documents. No submit tool and no user message moved: the size is never asked of the model. Outside
  this folder the same step moved the architect's resolved prompt
  (`high-level-design-baseline/architect/solution_architect.resolved.md` and its bytes, hash and
  template SHA in `high-level-design-contract-baseline.spec.ts.snap`) and the three design reviews'
  resolved prompts in `review-panels-prompt-baseline.spec.ts.snap`, by the same text. Every other file
  here, the step tables and the definition hash are unchanged.
- **design-levels-adoption Phase 9** (the detailed design skipped at depth `minimal`):
  `prompts/release_planner.md` and `submit-tools/release_planner.json` — the submit gains a phase's
  optional `components` (the high-level design's P-keys the phase builds, 9.2) and a step's optional
  `verifies` (the requirement ids its specs show, 9.3), each described as "only when no detailed design
  ran", in the whole submit and the revise variant's whole-payload section alike; the prompt says what
  the planner does when no detailed design ran (place every component, choose its own files, carry
  `verifies`) in "What you have", guardrails 1 and 9 and "Done means". The user message did not move:
  CR-3's planner is told `detailedDesign: true`, so its brief is the detailed design's, as before.
  Outside this folder the same step moved the `release_plan@1` schema sections of
  `review-panels-contract-baseline.spec.ts.snap` (revise variant) and
  `settings-registry-contract-baseline.spec.ts.snap` (tool and file mode), and the step tables:
  rows 4 and 5 gain `skip_at_depth` (minimal), row 6 `depth_parameters` (`detailedDesign: 'skipped'`
  at minimal), so the default definition's hash moved — `doer-reviewer-step-tables.spec.ts` compares
  the before-Phase-1 capture with exactly that change applied. No other file here, and no reviewer's
  prompt or tools, moved.
- **design-levels-adoption Phase 8** (reviewers judge their level only): `prompts/design_review_l1.md`,
  `_l2.md`, `_l3.md` — each gains "What this review asks" (right approach? risks named? verifiable?;
  files, schemas and mechanics are the detailed design's), the `note_down` for a defect below the level
  (passed into the detailed design's brief, never a send-back; note_downs alone are an approve) and
  "format is never a finding" (8.2); the `comments` and `upstreamConformance` lines of the output
  contract name the kind. `prompts/detailed_design_review_l1.md`, `_l2.md`, `_l3.md` — the same, with
  their four questions (builds on the solution design? interfaces fit? requirements traced?
  buildable?), the approach not re-judged and the note passed into the developer's brief.
  `submit-tools/design_review_l1..3.json`, `submit-tools/detailed_design_review_l1..3.json`,
  `submit-tools/plan_review_l1..3.json` and the schema sections of `prompts/plan_review_l1..3.md` and of
  the six design-review prompts — the agent comment kinds gain `note_down` with its description, a
  must_fix's "a defect no obligation covers" reads "at your level … a defect below your level is a
  note_down", and the verdict's description says a send-back needs a comment that is not a note_down
  (8.1). No user message moved: CR-3's reviews hold no note_down, so no doer is shown a "Passed down
  from" section. Every other file here, the step tables and the definition hash are unchanged.
- **design-levels-adoption Phase 7** (the developer and code review on the framework):
  `prompts/developer.md` and `submit-tools/developer.json` — the submit gains `deviations` (the design
  or plan guidance the code departs from, what it does instead and why, 7.3), in the whole submit and the
  revise envelope alike, named in the submit tool's description; the prompt gains "The design, as
  guidance" (requirements and their specs hold, the rest is guidance, a deviation is recorded; `[code]`
  items are the developer's; a note passed down is guidance) and the `deviations` line of its output
  contract. `prompts/code_review_l1.md`, `_l2.md`, `_l3.md` — each gains "The design, at your level":
  requirement specs at the last phase and the submit's recorded check, `[code]` items judged against the
  diff, deviations weighed and never disputed for departing, code review the bottom level (7.2, 7.4). No
  code review's user message moved: CR-3's developer record states no deviation and records no check, so
  the new brief sections are left out. The step tables, the definition hash and every other file here
  are unchanged.
- **design-levels-adoption Phase 6** (the detailed design at its level): `prompts/detailed_design.md`
  and `submit-tools/detailed_design.json` — the prompt is rewritten to the level (its question, what it
  takes, what it delivers, what it never contains, 6.5); the submit tool's description names
  `realises: I<n>` and the lighter failure matrix; the schema sections show answer items without
  table `rows` (6.2), interface and data-model changes with `realises` (6.1) and a failure row of
  `dependency`, `behavior`, an optional `mode` and `resolution`, no citations (6.3). `legacy/revise-merge.json`
  moved only in the digests of the revise variant's and the whole contract's submit tools and schema
  sections; every merge, refusal and the scope rule read the same. No reviewer's prompt or tools embed
  the detailed design's submit schema, so no other file moved. Outside this folder the same step moved
  `../change-requests/detailed-design/cr-7.detailed-design.md` (the canned failure matrix is one row
  per dependency, without a mode column) and the `detailed_design@1` revise submit in
  `review-panels-contract-baseline.spec.ts.snap`. The pins retired by 6.2 — `table-claim-recheck.spec.ts`
  and `table-answers.spec.ts`, with the modules they tested — are replaced by
  `detailed-design-level.spec.ts` ("checklist answers are plain answers") and
  `test/unit/governance/level-checklists.spec.ts` (this repo's rewritten checklists, moved from
  `table-answers.spec.ts`).
- **design-levels-adoption Phase 5** (the solution architect at its level): `prompts/solution_architect.md`
  and `submit-tools/solution_architect.json` — the submit gains `interfaces` (I-ids between components,
  5.1) and the prompt and the submit tool's description name them; the prompt says the architect never
  writes files, symbols, schemas, mechanics or verification (5.3). The schema sections show the submit
  without `interfaceChanges`, `dataModelChanges`, `verification` and `analyses`, which had already been
  left out of the advertised shape (5.2). No reviewer's prompt or tools embed the architect's submit
  schema, so no other file moved. Outside this folder the same step moved
  `../gate-corpus/d-rows.json` (the canned design renders `Interfaces` in place of `Interface changes`
  and `Data model changes`, so the list of the design's sections changed in five places).
- **design-levels-adoption Phase 4** (the `_rogo` documents rewritten to the levels): nothing in this
  folder moved. The prompts embed the rig's documents through the frozen copies in
  `../obligation-baseline/rogo-mvp-test`, and CR-14's list is built from `../obligation-baseline/rogo-mvp`;
  neither copy was refreshed, so no prompt, tool or ledger here changed. The live documents' lists per
  level are pinned instead by `test/unit/governance/obligation-stages.spec.ts` ("the three level
  checklists, on the real lists") and `table-answers.spec.ts` ("this repo's rewritten checklists",
  since Phase 6 in `test/unit/governance/level-checklists.spec.ts`).

### Phase 2 intentional completion corrections

The ten original pins are retained under `completion-policy/before-completion-policy/`.
The current pins change only the six rows already labeled `phase-2`: failed, timed-out,
environment, mixed and empty verification, and repeated diagnosis through the actual host.
All source identities, verification inputs and completion/managed invocation sequences stay the
same. Pass, explicit skip, normal host and unavailable-host pins remain unchanged.

Unknown attribution now permits one bounded diagnosis; the next identical result retains the
accepted report and an environment/person handoff after two verification calls (one model run,
one follow-up), versus three calls and a discarded report before. Timeout/environment/mixed and
missing execution evidence hand off without prescribing unrelated edits; every cause remains
visible. C40 is now a passing real-contract regression: blocked S1 refuses an approval and names
`plan.step:S1` plus its `person_correction` route. Genuine repair loops remain covered by the
existing no-progress suites, using repairable evidence.

### Phase 4 intentional provenance corrections

Reviewer prompt pins replace the broad `_rogo/` review exemption with the generated-export
policy: CR export folders and decision files proven against their current retained revision are
exports; authored governance and edited or unproven decision files remain reviewable. No prompt
schema, submit contract or invocation trace changes in these pins. The original completion-policy
before-capture directory stays unchanged.

Delivery trees now carry `cr-docs-folder+checks-env+proven-exports@2`; older markers retain their
explicit compatibility behavior. Verification fingerprints carry `delivery-artifacts@2`: the whole
CR docs folder is left out, so a review document or the committer's `plan.yaml` written after the
checks no longer stales their receipt; an `@1` receipt reads as stale. Changed-path projections and checkpoint inputs use provenance,
so an unreported authored governance edit counts for revise bounds and cited-input invalidation.

### Phase 3 input binding

The same six correction pins now retain full prepared conditions/evidence, source payload
digests and a subject digest for a separately recorded person acceptance. Unknown historical
generation, policy and execution identity stay null. Original captures and command/model/host
invocation sequences are unchanged. New current receipts identify an explicit current assessment;
history order is never an authorization selector. Canonical planner deliveries replace mutable
plan exports at modern semantic boundaries; historical recency is a named compatibility path.

The CR read-model pins change only additive frozen completion capabilities and their derived
definition hashes/event digests. Phase 3's regression cases cover same-generation accepted plan
revisions, unaccepted newer outputs, missing/failed sources, complete owed step sets, empty plans,
final-fix manifests, generation changes, altered payloads, stale tree/environment fingerprints,
and idempotent bound person acceptance. The original replay corpus remains unchanged.

### Phase 6 contextual send-back correction

Code-review tool/prompt descriptions and two review-contract snapshot descriptions now permit a
prepared mandatory completion condition to support a send-back without a fabricated model
finding. Payload-only coherence remains in the schema; the contextual empty-send-back decision
belongs to the common gate. Ordinary empty or note-only send-backs remain refused. This is the
only Phase 6 tool-description delta; original completion captures remain unchanged.

### Phase 7 saved completion presentation

Thirteen reviewer prompt templates name prepared mandatory system conditions alongside the
independent domain review and ledger attestations. Their pins and reviewer prompt snapshot
replace obligation-only and unconditional no-dispute approval prose. A system-owned condition
does not invent a model finding or promote advisory guidance.

The shared repository-document no-rows wording also appears in the `design_triage.md` and
`planning_triage.md` prompt pins: fifteen prompt files in total. Those two changes repeat shared
wording; they introduce no triage policy. The final advertised plan/design tool descriptions also
name the same prepared mandatory send-back reason. Their nine current tool/prompt pins and
matching reviewer snapshots change description text only; payload shapes and captured historical
records remain unchanged. The common saved projection follows only explicit current/source/handoff
pointers and renders historical submission, review and completion facts separately. Dedicated
projection, component, prompt/document, MCP and audit tests prove the new presentation rather
than rewriting the original runtime captures.
