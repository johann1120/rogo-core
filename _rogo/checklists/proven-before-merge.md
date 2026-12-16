---
id: check.proven-before-merge
title: Everything this change promises is done and proven before merge, by this change alone
description: Designs and plans promise what this change's code, tests and verification prove before merge, never another change request's outcome, a deployment, a copied instance or a person's demonstration.
kind: checklist
status: active
concerns: [process, testing]
activities:
  solution_architect: >
    Answer each item for the requirements you satisfy, your conditions and your work beyond code,
    citing the design's Coverage section — the one the design renders for its requirements
    (design/design.md#Coverage at minimal depth, design/traceability.md#Coverage at full). A "done when" line
    that fails item 1 goes in notAddressed with its reason — never a component, a condition or a
    work-beyond-code entry.
  detailed_design: >
    Answer each item for the detail you leave: every work-beyond-code entry and every spec in your
    verification, citing design/detailed-design.md. An entry or spec that fails item 2 or 3 is
    removed, or the requirement it serves goes in notAddressed with its reason.
  planner: >
    Answer item 4 for every step of every phase, citing plan.yaml. Never write a step that fails
    it: an entry you were handed that cannot be done in the developer's sandbox is the design's
    defect — say which, in this item's answer, and leave it unplanned.
  reviewer: >
    Attest each item against the requirements, conditions, work beyond code, verification and
    steps. Dispute any item that one of them fails, naming it (D7, BC4, P1.S17). A dispute here is a
    must_fix: the work goes back; it is never carried forward as a condition.
functionalAreas: []
paths:
  - _rogo
requestKinds: []
severity: blocking
evidence: cite_file
answeredInWork: true
delivery: inline
remedy: Drop or mark not addressed every promise this change cannot keep before merge on its own, then re-submit.
denyHint: Something this change promises needs another change request, a deploy or a person; name it.
owner: platform
---

## Items

1. [architect] [must] **Every requirement is shown by this change alone.** Each "done when" line the design
   satisfies is shown by this change's own code, tests or verification, before merge.
   - Not by another change request's outcome, state or redo.
   - Not by a deployed system, a dev copy of prod, a preview or production.
   - Not by a person running or demonstrating something.
   - To hold: no satisfied requirement names another change request (`CR-<n>`) or an instance
     (deploy, dev copy, preview, prod) as how it is shown; each such line is in notAddressed.
2. [design] [must] **Work beyond code is done before merge, by the pipeline.** Every work-beyond-code entry
   and every condition is done by the developer in its sandbox, or checked by local verification
   or code review.
   - None needs a deploy, a managed copy, a login, a running stack, a redo or a person.
   - To hold: no work-beyond-code entry or condition names a deploy, a copy of an instance,
     another change request, a redo, or a person's action.
3. [design] [must] **Every named spec runs where it is named.** Each spec the design gives to
   verification runs in managed verification on its lease, as the repository is today.
   - A spec that only runs inside a deployed worker image, a production image or a configured
     login is not named as verification's.
   - To hold: no spec in verification needs the worker's own image, a deployed supervisor, a
     subscription login or an instance to run its cases; one that does is not listed.
4. [design] [must] **Every plan step can be done in the developer's sandbox.** Each step of each phase is
   done by the developer, there.
   - It names the files it changes, or a command in its doneMeans the sandbox runs.
   - It needs no deploy, copy of an instance, running stack, login, other change request or
     person.
   - To hold: every step with `files: []` names a sandbox command in its doneMeans, and no step's
     doneMeans names a deploy, a copy of an instance, another change request or a person.
5. [judgement] **Nothing waits on another change request.** No component, condition or step
   assumes another change request is merged, redone, parked or still open when this one runs.
   - To hold: no part of the design or plan names another change request as something it needs;
     an order between change requests is the work chain's, not this design's.