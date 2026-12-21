# Glossary

The words below mean the same thing in the code, in tickets, on the UI and in the docs. Each entry
says what the term names and, where it has one, the type or folder that holds it. Paths are
relative to `apps/api/src/` unless they start with `packages/`, `_rogo/` or `scripts/`; schemas
named with `@rogo/api-schemas` live in `packages/api-schemas/src/`.

**Assurance level.** How far a change request's reviewers sit from its author and what evidence
they bring: 1, 2 or 3, with 2 as the floor when nothing says otherwise. It only rises during a run
unless an operator pins it (`AssuranceLevel`, `change-requests/core/domain/assurance-level.ts`).

**By policy.** An act Rogo takes for a product whose work policy sets accept, start or release to
automatic: it is the act a person would take, made in the name of the person who set the mode and
only while they still control the product's work, and recorded as by policy
(`WorkByPolicy`, `product/core/policy/work-by-policy.ts`; the policy is `ProductWorkPolicy`).

**auto_session.** A session mode: Rogo starts a hosted session as soon as the ticket exists and
streams it to the UI, where the person answers. The default for `cr_intake` (`Mode`,
`agent-execution/core/domain/execution-profile.ts`).

**Change request (CR).** One governed change to one repository, carried from design through review,
implementation and merge by a Temporal workflow; numbered `CR-<n>`. Its facts are the CR store's
(`ICrStore`, `change-requests/core/ports/CrStore.port.ts`; the domain is `change-requests/`).

**Code map.** What a target repository writes under `_rogo/` to describe itself: the central list
`_rogo/functional-area-list.yaml` and a `_rogo/policy.yaml` per folder that has something to say.
Rogo reads it to choose what an agent reads and to see where a change landed
(`governance/core/code-map-driven-governance/`; [`../features/code-map.md`](../features/code-map.md)).

**Control document.** A Markdown document under a target repository's `_rogo/` whose frontmatter
`kind` is `rule`, `architecture`, `standard`, `checklist` or `reference`. Rogo compiles them,
delivers the relevant ones into an activity's prompt and extracts obligations from them
(`DOCUMENT_KINDS`, `@rogo/api-schemas` `governance/documents.ts`;
`governance/core/document-driven-governance/`).

**Customer release.** A commit of a repository that a customer has been given: everything merged
up to it is in their hands. Recorded per repository with when and who or what said so; the first
source is a Delivery operator marking it. A change request is in a customer release when its merge
commit is an ancestor of a recorded one. Not "released", which is a held change request let go
(`CustomerReleases`, `change-requests/core/customer-releases/`).

**Decision.** A design decision a change request recorded, kept per repository by the CR store and
exported to `_rogo/decisions/<id>.md` (ids such as `dm-1-…`); later change requests read the files
at their branch's base (`ICrStore.decisions`; `governance/core/design-decision-driven-governance/`).

**Design triage.** The first step of a change request's workflow. It reads the intake's output and
decides the design depth — `minimal` skips the detailed design, `full` runs it — along with risks
and required analyses (`design_triage`, `change-requests/core/activities/design-triage/`;
`designDepthSchema`, `@rogo/api-schemas` `change-requests/design/triage.ts`).

**Dispatcher.** The feature that watches a customer's open work and says what runs next, what
overlaps and what has gone out of date. It changes work only through a short list of acts
(`DispatchService`, `dispatch/core/`; `rule.dispatcher-acts-only-on-its-list`).

**Doer / reviewer.** The two sides of a level: the doer delivers the level's work, and its reviewers
judge it. Every level's record follows one contract, `DoerDelivery` and `ReviewerVerdict`
(`@rogo/api-schemas` `governance/delivery.ts`; `_docs/mvp_design_workflow_engine.md` §6.6).

**Epic.** The work item kind for work that needs more than one change request: it has as many as
its plan names. A Request, Bug or Tech debt item becomes an Epic when intake finds it needs several
(`workItemKindSchema`, `@rogo/api-schemas` `work-tracking/work-items/work-item.ts`;
`work-tracking/core/work-items/convert-to-epic.ts`).

**Execution profile.** Everything about how an agent runs: its mode, harness, model, effort and
caps. An agent row's `type` says only who it is (`model | human | system`); everything else comes
from the profile (`ExecutionProfile`, `agent-execution/core/domain/execution-profile.ts`; the
catalogue, `profile-catalog.ts`).

**Fork.** A copy of a running headless session that a person can ask questions while the original
keeps running: the `copy` mode of a step-in (`stepInModeSchema`, `@rogo/api-schemas`
`change-requests/step-ins.ts`; `change-requests/core/step-in/RunCopyChat.ts`).

**Product area.** A content-bearing node at any depth under one product, with at most one parent
in the same customer/product. Work items may link directly to several areas; ancestor/product
rollups deduplicate them. `PRODUCT_AREA_SYNC_DEPTH` (customer setting, default 1) requires explicit
repository-qualified mappings through N levels; deeper custom areas remain valid. Former features
become ordinary child areas with their ids/content preserved by an offline operator conversion
(`product/core/areas/`; [`../../_rogo/architecture/product.md`](../../_rogo/architecture/product.md)).

**Functional area.** A named part of a target repository, one node of the hierarchy in
`_rogo/functional-area-list.yaml`; folders point at areas from their `policy.yaml`. Areas decide
what an agent is told, which known facts reach it and how much process a change needs
(`governance/core/code-map-driven-governance/area-map.ts`). Product-area mappings name a repository
and this identity; the central list remains authoritative, including Product-originated additions
published by the canonical governance writer.

**Gate.** Two uses. In the workflow, a gate is a level's review cycle — producer, validators,
revise — and a step of kind `gate_cycle`. In the repository, a gate is a verification command:
`pnpm check:quick`, `pnpm check`, `pnpm e2e:smoke`, `pnpm check:all` (`scripts/check.sh`,
`scripts/gate-stages.json`).

**Harness.** The program that runs an agent's loop — `claude_code`, `dsh`, `codex`, `grok`, or
`none` for agents that run no model. A harness is adapters, a capability declaration and catalogue
entries; its id set is written once (`harnessIdSchema`, `@rogo/api-schemas`
`agent-execution/agent.ts`; `agent-execution/infrastructure/agents/harnesses/`, and
`harness-runtimes/` at the repository root; `arch.code-harness#3`).

**headless.** A session mode: Rogo runs the model unattended inside a Temporal activity. The
default for every unattended step (`Mode`, `agent-execution/core/domain/execution-profile.ts`).

**Intake.** The conversation that turns a work item into the change requests that do it: an
analyst asks the person questions, drafts a proposal, and the approved version creates and links
the change requests (`cr_intake`; `IntakeService`, `change-requests/core/cr-intake/`).

**Known fact.** A claim a document refuted, accepted by a person on the change request page and
told to every later change request in its functional area; written into `_rogo/facts/<area>.md`
and flagged for retirement once its source stops saying it (`IKnownFactStore`,
`governance/core/ports/KnownFacts.port.ts`; [`../features/known-facts.md`](../features/known-facts.md)).

**Level.** One doer, its reviewers per assurance level, its parent level and its stage. Four are
declared: `architect`, `detailed_design`, `planner`, `developer` (`LevelDefinition`,
`change-requests/core/doer-reviewer/level.ts`; the list, `change-requests/core/levels/levels.ts`).

**Next action.** One choice offered for something that waits — a park, a ticket, an ask, an
intake, a work item, a Dispatcher finding, an agent approval — with what it keeps or drops. Every
surface reads and acts through one feature ([`../features/next-actions.md`](../features/next-actions.md);
`shared/core/next-actions/registry.ts`; `@rogo/api-schemas` `shared/next-actions.ts`).

**Obligation.** One item a doer answers and its reviewers attest, extracted from the control
documents it was delivered: a rule gives one, a checklist one per item, a standard or architecture
document one per convention or constraint (`obligationSchema`, `@rogo/api-schemas`
`governance/obligations.ts`).
- *Ledger* — the list of obligations computed once for the doer and handed to each of its
  reviewers verbatim, with one digest both compare (`governance/core/obligation-ledger/ledger.ts`).
- *Levels* — `must` (a dispute sends the work back), `judgement` (sends it back only through a
  blocking finding with a checkable `toHold`), `explain` (a condition, or a send-back where the
  verdict has no conditional form), `non-blocking` (a note), `guideline` (listed only)
  (`OBLIGATION_LEVELS`).
- *Stages* — `architect`, `design`, `code`: an item tagged with a stage is on that stage's lists
  only, an untagged one on every list (`OBLIGATION_STAGES`;
  `governance/core/obligation-ledger/stage.ts`).

**Owner hold.** A product owner's hold on a request: nothing of it starts, by any path, until they
resume it, and the change requests it paused resume with it. A person's pause of one change
request is a different thing (`RequestHolds`, `product/core/ports/RequestHolds.port.ts`; the
start chain refuses it as `OWNER_HOLD`, and a held draft reads `owner_hold`).

**Panel.** Several agents running one step together: members work on their own and a consolidator
merges their work, as both designs do where subscription assignments are seeded
(`agent-execution/core/assignments/resolve-panels.ts`; `change-requests/core/domain/producer-panel.ts`).

**Park.** A change request stopped and waiting, with a kind that says on what — `error`,
`gate_blocked`, `exhausted`, `stepped_in`, `ask_wait`, `stop_point` and six more (`CR_PARK_KINDS`,
`@rogo/api-schemas` `change-requests/cr-state-values.ts`).

**Redo.** Running a change request again from an earlier step: the branch returns to the head that
step's latest run started from and a new generation starts (`CrRecovery.redoFrom`,
`change-requests/core/ports/CrRecovery.port.ts`; `change-requests/core/pipeline/redo/`;
`rule.redo-through-a-request`, `rule.redo-returns-the-branch`).

**Rig.** The manual-testing setup: the real GitHub repository `rogo-mvp-test`, the GitHub App,
webhook and Funnel, and real agents. Local and develop govern only it, and `pnpm cr:test` runs
against it ([`../environments.md`](../environments.md); `apps/api/scripts/scenarios/rogo-mvp-test/`).

**sample-repo.** The bare git fixture automated tests run against,
`file://$DATA_DIR/fixtures/sample-repo.git`, built and registered only in the e2e stack
(`apps/api/scripts/make-fixture-repo.sh`; `ROGO_SEED_SAMPLE_REPO` in `apps/api/prisma/seed.ts`).

**Seed.** Two uses. `apps/api/prisma/seed.ts` seeds a database with its repositories, org tree,
agents and activities — the one recreatable source of those rows. A `cr:test` seed is a change
request captured at a step boundary, from which `pnpm cr:test -- --from <step>` starts a new one
(`change-requests/infrastructure/seeds/FsSeedStore.ts`, under `$DATA_DIR/cr-test/seeds/`).

**Step-in.** A person joining a running headless step: it stops at its next tool boundary (the
change request parks `stepped_in`), the person talks with the step's own session, then carries it
on — the `steer` mode — or asks a fork (`StepInService`, `change-requests/core/step-in/`).

**user_session.** A session mode: the person opens their own editor (VS Code over Remote-SSH),
runs the harness the profile names, and delivers with the `/rogo-verdict` skill; Rogo holds no
session (`Mode`, `agent-execution/core/domain/execution-profile.ts`).

**Work item.** What product management keeps per customer: an Initiative, Epic, Request, Bug or
Tech debt item, with a status set by hand. Change requests do its work (`workItemKindSchema`,
`@rogo/api-schemas` `work-tracking/work-items/work-item.ts`; `work-tracking/core/work-items/`).
