---
id: check.harness-change
title: Every harness change says what it costs outside itself
description: A design that adds, bumps or re-shapes a harness answers, part by part, what it touches — and names the places that must stay untouched.
kind: checklist
status: active
concerns: [architecture, boundaries, dependencies, process]
activities:
  detailed_design: >
    Walk every numbered item and write the answers into the detailed design's narrative under
    a `### Harness impact` section, specific to this change; an item that does not apply gets
    "not applicable" and one line why. In documentConformance, answer each item by its number:
    holds, citing that section (design/detailed-design.md#Harness impact in the CR docs
    folder), never an existing file, since the answer is what the detailed design says; or
    not_applicable with the reason.
  planner: >
    Carry the answers into phases: the pin and the image rebuild are a step, the shared ACP
    change is a step before the launch profile that uses it, the seed and the catalog are a
    step, and the release gate is the phase's gate. Answer each item by its number in
    documentConformance, citing the step that carries it (plan.yaml#P2.S3 in the CR docs
    folder).
  coder: >
    Implement what the design answered for each item, as the plan's steps carry it; an item
    the design answered "nothing" stays untouched. In documentConformance, answer each item
    by its number: holds, citing the file that shows it landed and naming in the reason the
    test that shows it, or not_applicable with the reason.
  reviewer: >
    Attest every item of the producer's answers by its id (check.harness-change#n). On a
    design review, dispute an item the Harness impact section leaves unanswered or answers
    in general terms rather than for this change; each must_fix names the item it fails. On
    a code review, check each answer landed and that the items answered "nothing" really are
    untouched in the diff.
# The high-level design names no files: these items are answered file by file, in the detailed
# design (_plans/mvp-rework/07-design-split.md). Both halves are role `designer`, and the
# architect's concerns overlap this document's, so it is excluded by name.
excludeActivities: [solution_architect]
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
remedy: Add a "Harness impact" section to the detailed design that answers each item for this change, or marks it not applicable with a reason.
denyHint: The design has no Harness impact section, or it leaves items unanswered; name which.
owner: platform
---

## Items

1. **Which of the five parts does it touch?** Say which of a harness's five parts this change
   touches, and what each gains. A part left alone is stated as left alone.
   - The id in `harnessIdSchema`.
   - The capability declaration.
   - The catalog entries.
   - The runtime folder.
   - The adapter.
2. **Does the harness id set change?** Say whether the id set changes.
   - The id set is `harnessIdSchema`.
   - If it does, the capability declaration lands in the same change, or boot fails.
   - If it does, nothing else in the repo enumerates the ids.
3. **Shared code holds only what every harness needs.** Say what goes in the shared folder and what
   goes in this harness's own folder. A change to the shared code that only one harness can use is
   on the wrong side of that line.
   - The shared folder, `harnesses/acp/`, takes what goes there because every harness needs it.
   - The harness's own folder, `harnesses/<id>/`, takes what goes there because only this one does.
4. **Which launch profile fields does it need?** Say which fields the harness needs and what it puts
   in each. Anything the contract cannot express is named, with what the contract would have to
   gain.
   - The fields: command, args, env, per-run files, config options, tool-name map, `resume`,
     `close`, `stateDir`, `provider`.
5. **What configuration does it add?** Name the environment variables the change adds, such as
   provider routes or a credential.
   - Confirm that no harness settings file is tracked, mounted or copied into an image.
   - Confirm that the per-run document is built in `files(run)`.
6. **What state does the harness keep, and why?** Say what the harness keeps in its data folder and
   why resume needs it, and what stays in the container. Any new mount, volume or host path is named
   here, with the reason it is unavoidable.
   - Kept state lives under `$DATA_DIR/harness/<id>/`.
7. **What does it ask of the box, compose or deploy?** Say what the change asks of a machine, a
   compose file, a Dockerfile or the deploy recipe. The expected answer is nothing; anything else
   is named with its reason.
   - The deploy recipe is `_rogo/deploy.sh`.
8. **Which session modes does it declare and use?** Say which modes the harness declares, and which
   this change exercises.
   - The modes are `headless`, `auto_session` and `user_session`.
   - For `user_session`, say what the developer is told to run and how they deliver.
9. **Do its runs report a cost?** Say whether runs on this harness report a USD figure. If not, the
   design says so.
   - Then the result is "not priced": a `NULL` in `agent_sessions.api_cost_usd`, which is not the
     same as zero.
   - Then `rogo_activity_unpriced_total` will rise.
10. **What shows a failed run, and is it alerted?** Say which line a failed run produces, per mode,
    and whether an alert covers it. Do not claim a hosted failure is alerted on, or carries fields
    it does not.
    - A **headless** run logs one `harness.run.error` (`AcpHeadlessRunner.ts`,
      `ClaudeAgentSdkRunner.ts`) with `harness`, `provider`, `model`, `errorClass` and `reason`.
    - The one Grafana rule on it (`docker/grafana/provisioning/alerting/harness.yaml`) matches
      only `rate_limited` / `exhausted` / 429.
    - A **hosted** session (`auto_session`, `user_session`) does not emit `harness.run.error`.
    - It logs `acp.session.boot_failed` (`{err, harness, correlationId}`) or
      `acp.session.prompt_failed` (`{err}` only) from `AcpSession.ts` — no provider, model or
      reason.
    - No Grafana rule matches either of the hosted lines.
    - Say which of these this change's failures land on.
11. **Which tests prove the change?** Name the spec case that lands, and what the harness smoke run
    is expected to show. A behaviour only the rig test can see is called out as such.
    - The case lands in the `AcpSession` spec, against the fake ACP agent.
    - The smoke run is `pnpm harness:smoke -- --harness <id>`.
    - The rig test is `cr:test`.
12. **Which gates apply, and which seeds go stale?** The change sits under an agents folder, so the
    full gate is necessary and the rig test is the gate. Say whether the headless path changes, and
    so which rig test seeds go stale and get rebuilt.
    - The folder is a domain's `infrastructure/agents/`.
    - `pnpm check:all` is necessary; `pnpm cr:test` is the gate.

## Why

The reason this architecture exists is that the last harness was added without these
questions being asked, and the answers arrived one at a time: a host folder found during a
deploy, mounts over files the image already carried, four operator variables, three
enumerations of the id set, and a broken production deploy on a path that moved. Every item
above is one of those, turned into a question that costs a sentence at design time.

The section is short when the answer is "nothing new" — it still has to say so, per item,
so the reviewer knows it was considered rather than missed.
