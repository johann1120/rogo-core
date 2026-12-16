---
id: check.harness-change
title: Every harness change says what it costs outside itself
description: A design that adds, bumps or re-shapes a harness says which part changes and where it lands; code review checks, part by part, what the diff touches and what stays untouched.
kind: checklist
status: active
concerns: [architecture, boundaries, dependencies, process]
activities:
  solution_architect: >
    Answer item 13 in the design: which of a harness's five parts the change touches, and which
    it leaves alone, citing the design's section that says so (design/design.md in the CR docs
    folder). The files are the detailed design's; items 1-12 are the code's.
  detailed_design: >
    Answer item 14 in a `### Harness impact` section of the narrative: whether each per-harness
    difference the change adds lands in the capability declaration or in the launch profile, and
    in which file. Cite that section (design/detailed-design.md#Harness impact in the CR docs
    folder), never an existing file. Items 1-12 are the code's, judged against the diff.
  planner: >
    Carry the answers into phases: the pin and the image rebuild are a step, the shared ACP
    change is a step before the launch profile that uses it, the seed and the catalog are a
    step, and the release gate is the phase's gate. Answer item 14 by its number in
    documentConformance, citing the step that carries it (plan.yaml#P2.S3 in the CR docs
    folder).
  coder: >
    Implement what the design answered for each item, as the plan's steps carry it; an item
    the design answered "nothing" stays untouched. In documentConformance, answer each item
    by its number: holds, citing the file that shows it landed and naming in the reason the
    test that shows it, or not_applicable with the reason.
  reviewer: >
    Attest every item by its id (check.harness-change#n); dispute one that does not hold, citing
    the place.
  code_review_l1: &code-review >
    Attest every item by its id (check.harness-change#n) against the diff: each part touched
    lands as designed, the parts the design left alone are untouched, and item 3 only on its To
    hold. A must_fix names the item and the file.
  code_review_l2: *code-review
  code_review_l3: *code-review
# Each level has its own item: the architect item 13 (which part), the detailed design item 14
# (declaration or launch profile), code review items 1-12 against the diff.
excludeActivities: []
functionalAreas: [harnesses, agents, traces]
paths:
  - apps/api/src/agent-execution/infrastructure/agents
  - harness-runtimes
  - apps/api/src/agent-execution/core/domain/execution-profile.ts
  - apps/api/src/agent-execution/core/domain/profile-catalog.ts
  - apps/api/src/infrastructure/wiring.ts
  - packages/api-schemas/src/agent-execution/agent.ts
  - apps/api/src/models/infrastructure/agents
  - apps/api/src/change-requests/infrastructure/agents
requestKinds: []
severity: blocking
evidence: cite_file
answeredInWork: true
delivery: inline
remedy: Say in the design which harness part the change touches and, in the detailed design's "Harness impact" section, whether it lands in the capability declaration or the launch profile.
denyHint: The design does not say which harness part changes, or the diff touches a part the design left alone; name which item.
owner: platform
---

## Items

The architect answers item 13 and the detailed design item 14, one question each at its level.
Items 1–12 are what code review checks against the diff.

1. [code] **Each touched part gains only what it needs.** Of a harness's five parts, the ones the
   change touches gain what the design named, and the others are untouched.
   - The id is in `harnessIdSchema`; the capability declaration in `execution-profile.ts`; the
     catalog entries in `profile-catalog.ts`; the runtime folder is `harness-runtimes/<id>/`;
     the adapter is `harnesses/<id>/`.
2. [code] **A changed id set lands with its declaration.** When the harness id set changes, the
   capability declaration lands in the same change.
   - The id set is `harnessIdSchema`. Without the declaration, boot fails; nothing else in the
     repo enumerates the ids.
3. [code] [judgement] **Shared code holds only what every harness needs.** A file the change puts
   under the shared folder is used by more than one harness.
   - To hold: each file the diff adds under `harnesses/acp/` is used by two harnesses, or by one
     and an accepted decision.
   - The shared folder, `harnesses/acp/`, takes what every harness needs; the harness's own
     folder, `harnesses/<id>/`, takes what only this one does.
4. [code] **The launch profile holds the harness.** What this harness puts in each launch profile
   field fits the contract, and what the contract cannot express changes the contract.
   - The fields: `command`, `args`, `env`, per-run files, config options, tool-name map,
     `resume`, `close`, `stateDir`, `provider`.
   - A field the contract cannot express changes `LaunchProfile` for every harness.
5. [code] **The configuration it adds is named.** Each environment variable the change adds, such
   as a provider route or a credential, is documented, and no settings file is tracked.
   - Documented in `.env.example`.
   - No harness settings file is tracked, mounted or copied into an image.
   - The per-run document is built in `files(run)`.
6. [code] **The state it keeps is named.** Each path the harness keeps is in its data folder and
   needed by resume, with no new mount, volume or host path.
   - Kept state lives under `$DATA_DIR/harness/<id>/`; what is not kept stays in the container.
7. [code] **What it asks of the box is named.** A machine, compose file, Dockerfile or deploy
   recipe change has its reason. The expected answer is none.
   - The deploy recipe is `_rogo/deploy.sh`.
8. [code] **Each session mode it declares is exercised.** The modes the harness declares are on
   its capability declaration, and each mode the change touches is exercised.
   - The modes: `headless`, `auto_session`, `user_session`.
   - Declared on the capability declaration in `execution-profile.ts`.
   - For `user_session`, the change says what the developer is told to run and how they deliver.
9. [code] **Whether its runs report a cost is said.** Runs on this harness report a USD figure, or
   record it as not priced.
   - Not priced: a `NULL` in `agent_sessions.api_cost_usd`, which is not the same as zero, and
     `rogo_activity_unpriced_total` rises.
10. [code] **A failed run's line and alert are named.** For each mode, a failed run produces its
    line, and the change claims an alert only where one covers it.
    - A **headless** run logs one `harness.run.error`. An ACP harness's
      (`AcpHeadlessRunner.ts`, level error) carries `model`, `attempt`, `purpose`,
      `activityType`, `err`, `provider`, `errorClass` and `sessionId` — no `reason`. Claude
      Code's (`ClaudeAgentSdkRunner.ts`, level warn) carries `provider: null`, `credential`,
      `errorClass` and `reason`, beside the run's fields.
    - The one Grafana rule on it (`docker/grafana/provisioning/alerting/harness.yaml`) matches
      only `rate_limited` / `exhausted` / 429.
    - A **hosted** session (`auto_session`, `user_session`) does not emit `harness.run.error`.
      It logs `acp.session.boot_failed` or `acp.session.prompt_failed` from `AcpSession.ts`,
      each `{err, harness, model, sessionId}` with `correlationId` and `ticketId` where the
      session has them — no provider, no error class, no reason.
    - No Grafana rule matches either of the hosted lines.
11. [code] **The tests that prove it are named.** Each behaviour the change adds has its spec case,
    and the harness smoke run shows it. A behaviour only the rig test can see is called out.
    - The case lands in the `AcpSession` spec, against the fake ACP agent.
    - The smoke run is `pnpm harness:smoke -- --harness <id> --model <provider/model>`. Only
      dsh may leave `--model` out: it runs the default headless producer's model
      (`apps/api/scripts/harness-smoke.ts`); every other harness refuses to start without it.
    - The rig test is `cr:test`.
12. [code] **Which gates apply, and which seeds go stale?** The change sits under an agents
    folder, so the full gate is necessary and the rig test is the gate. Say whether the headless
    path changes, and so which rig test seeds go stale and get rebuilt.
    - The folder is a domain's `infrastructure/agents/`.
    - `pnpm check:all` is necessary; `pnpm cr:test` is the gate.
13. [architect] **The design says which harness part changes.** The approach names which of a
    harness's five parts the change touches, and which it leaves alone.
    - The parts: the id, the capability declaration, the catalog entries, the runtime folder,
      the adapter (`arch.code-harness`).
    - A new harness is a launch profile on the shared driver, never a session implementation.
14. [design] **Each difference lands in a declaration or a profile.** The design says, for each
    per-harness difference the change adds, whether it is a field of the capability declaration
    or of the launch profile.
    - The answer is the design's "Harness impact" section, with the file it lands in.
    - A behaviour that differs per harness is never a branch on a harness id
      (`arch.code-harness#3`).

## Why

The reason this architecture exists is that the last harness was added without these
questions being asked, and the answers arrived one at a time: a host folder found during a
deploy, mounts over files the image already carried, four operator variables, three
enumerations of the id set, and a broken production deploy on a path that moved. Every item
above is one of those, turned into a question.

Asked of the detailed design as tables — a row per part, field and mode, a claim in every cell —
they were argued over before a line of code existed, and item 10's own text was once wrong and
three reviews repeated it. Each design level now answers one question at its level — the
architect which part changes, the detailed design whether it is the declaration or the profile —
and the item-by-item checks are code review's, against the diff
(`_plans/design-review-rework/design-levels.md`).
