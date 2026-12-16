---
id: rule.harness-id-not-branched
title: Only a harness's own adapter folder names it
description: Nothing outside apps/api/src/agent-execution/infrastructure/agents/harnesses/<id>/ and the composition root branches on a harness id; everything else reads the capability declaration.
kind: rule
status: active
concerns: [architecture, boundaries, conventions]
activities:
  designer: >
    Design against the capability declaration, never against a harness id. If a behaviour
    differs per harness, it is a field on HarnessCapabilities or on the launch profile —
    say which, and where the declaration gains it.
  coder: >
    Read the behaviour off harnessCapabilities(id) or the launch profile. A string literal
    'dsh', 'claude_code' or 'gemini' belongs only inside that harness's adapter folder or
    in the three register*() lines in wiring.ts.
  reviewer: >
    Reject a change that compares, switches on or enumerates a harness id outside that
    harness's adapter folder and the composition root; cite the file. A new enum of ids in
    the web, api-schemas or core is a rejection on its own.
functionalAreas: [harnesses, assignments, agents, admin-shell, traces]
paths:
  - apps/api/src
  - apps/web/src
  - packages/api-schemas/src
severity: blocking
modality: must_not
evidence: cite_file
delivery: inline
remedy: Move the behaviour onto HarnessCapabilities or the harness's launch profile and read it from there.
denyHint: A harness id is branched on outside its own adapter folder; name the file and line.
examples:
  good:
    - apps/api/src/agent-execution/core/domain/execution-profile.ts
    - apps/api/src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.ts
owner: platform
---

## Statement

A harness id is compared, switched on or enumerated only inside that harness's adapter
folder under `apps/api/src/agent-execution/infrastructure/agents/harnesses/<id>/` and in the composition
root `apps/api/src/infrastructure/wiring.ts`.

## Why

A harness is a choice, not a constant: adding one has to touch no mode, no caller and no
configuration. Every branch on an id is a place the next harness breaks, and the cost is
measurable — before this rule, the id set was written three times in `@rogo/api-schemas`,
twice more in the web, and behaviour keyed off the string `'dsh'` in the catalog, the
executor and the composition root, so the deploy, the images and the box all grew a
dsh-shaped piece. The declaration exists so the rest of the system can ask *what can this
harness do* instead of *which harness is this*.

The id set stays closed — `harnessIdSchema` in `@rogo/api-schemas`, with `HarnessId`
inferred from it and a boot assertion demanding a declaration for every member. Closing the
set is not the same as branching on it.

## Examples

### Do

`harnessCapabilities(profile.harness).usdMetered`, `getHeadlessRunner(config.harness)`,
`for (const harness of declaredHarnessIds())`.

### Don't

`if (harness === 'dsh')` in the catalog, the executor or a feature route; a `HARNESS_ORDER`
or label map in the web; a second `z.enum([...])` of the ids.
