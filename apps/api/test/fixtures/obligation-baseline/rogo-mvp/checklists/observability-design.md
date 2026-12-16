---
id: check.observability-design
title: Every design says how its change will be seen and proven
description: A design names the log lines, events, spans, metrics, audit facts and alerts its change adds, or says for each why none is needed.
kind: checklist
status: active
concerns: [observability, logging, audit]
activities:
  detailed_design: >
    Walk every numbered item and write the answers into the detailed design's narrative under
    a `### Observability` section, specific to this change; an item that does not apply gets
    "not applicable" and one line why. In documentConformance, answer each item by its number:
    holds, citing that section (design/detailed-design.md#Observability in the CR docs folder),
    never an existing file; or not_applicable with the reason. This checklist is unscoped:
    never answer the whole document not_applicable.
  planner: >
    Carry the design's Observability answers into the phases that implement them: a phase
    that adds a log line, event, span, metric, audit fact, dashboard panel or alert names it
    in its steps, so the code review can check it landed. Answer each item by its number in
    documentConformance, citing the step that carries it (plan.yaml#P2.S3 in the CR docs
    folder).
  coder: >
    Implement each signal the design named for its items — the log line, event, span,
    metric, audit fact, panel or alert — as designed. In documentConformance, answer each
    item by its number: holds, citing the file that shows it landed and naming in the reason
    the test that shows it, or not_applicable with the reason. This checklist is unscoped:
    never answer the whole document not_applicable.
  reviewer: >
    Attest every item of the producer's answers by its id (check.observability-design#n). On
    a design review, dispute an item the Observability section leaves unanswered, vague, or
    "add logging later"; each must_fix names the item it fails. On a code review, check each
    signal the design named was implemented as designed and that a failure of the change
    would be findable by the line or finding the design named. On a presentation-only
    change the e2e smoke spec answers item 7; ask no production check.
# The high-level design names no files: these items are answered file by file, in the detailed
# design (_plans/mvp-rework/07-design-split.md). Both halves are role `designer`, and the
# architect's concerns overlap this document's, so it is excluded by name.
excludeActivities: [solution_architect]
functionalAreas: []
paths: []
requestKinds: []
severity: blocking
evidence: cite_file
answeredInWork: true
delivery: inline
remedy: Add an "Observability" section to the detailed design that answers each item for this change, or marks it not applicable with a reason (for item 7 on a presentation-only change, the e2e smoke spec that fails naming the regression).
denyHint: The design has no Observability section, or it answers in generalities; name the items it leaves unanswered.
owner: platform
---

## Items

1. **Which log lines does it add or change?** Name the lines the change adds or changes, each with
   its level and its fields. Every line carries the correlation id, and none carries a secret, a
   token or personal data.
   - Every line goes through `getLogger()`, which is how it carries the correlation id.
2. **Which events mark its key moments?** Name the structured events that mark the change's start,
   outcome and failure, so its logs tell the story without reading code.
   - The events are `logSessionEvent` names and the canonical wide event's fields.
   - The story is read with `pnpm logs corr <id>`.
3. **Which span does the new work run under?** Say whether the new work runs under an existing span
   or needs its own, and which attributes it sets.
   - The existing spans: HTTP request, Temporal activity, agent turn.
   - It uses the helpers in `apps/api/src/platform/infrastructure/otel`.
4. **What about it is worth counting or timing?** Say what about the change is worth counting or
   timing, and where that number comes from.
   - What to count or time: rate, errors, latency, tokens, cost, queue depth.
   - Where it comes from: Tempo's RED metrics, an exporter Prometheus scrapes, or an app metric.
5. **Does it change an audit fact?** Say whether the change adds, removes or changes a fact, a field
   or a subject id in the audit events. If so, name the fixture line added and the version bump.
   - The audit events are `@rogo/audit-events`.
   - A question about a finished run is a run audit check instead (`arch.run-audit`): a new check
     module in a new set version.
6. **What does an operator see or get woken by?** Say what an operator needs to see or be woken by,
   and whether an existing panel or alert already covers it.
   - A new panel or alert is a provisioned file under `docker/grafana/provisioning/`.
7. **A failure of this change can be seen.** Name the log line, finding or alert that would show
   this change failing in production. "No logs for a failure" is itself a defect.
   - A presentation-only change is one where no api, persisted shape or event contract moves.
   - For such a change, the signal is the e2e smoke spec that fails naming the regression, and no
     production check is required.
   - Such a change answers `not_applicable`, naming that spec in the reason.
8. **Its logs and spans stay affordable.** Add no new high-cardinality Loki label, and say the
   expected line and span volume. Nothing outlives Loki's and Tempo's retention except a fact in
   the record.
   - Retention is 30 days on prod, and 72 h on local, develop and e2e.

## Why

A change that cannot be seen cannot be operated, and a change that cannot be proven cannot
be audited. Deciding the signals at design time is cheap; discovering their absence during
an incident or an audit is not. The section is short when the answer is "nothing new": it
still has to say so, per item, so the reviewer knows it was considered.
