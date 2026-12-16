---
id: check.observability-design
title: Every design says how its change will be seen and proven
description: A design says how a failure of its change will be seen; code review checks the log lines, events, spans, audit facts, labels and alerts the change adds against the diff.
kind: checklist
status: active
concerns: [observability, logging, audit]
activities:
  detailed_design: >
    Answer item 12 in a `### Observability` section of the narrative, specific to this change:
    how each way it can fail in production will be seen. Cite that section
    (design/detailed-design.md#Observability in the CR docs folder). This checklist is
    unscoped: never answer the whole document not_applicable. Items 1-11 are the code's, judged
    against the diff.
  planner: >
    Carry the design's Observability answer into the phases that implement it: a phase that
    adds a signal, a dashboard panel or an alert names it in its steps, so the code review can
    check it landed. Answer item 12 by its number in documentConformance, citing the step that
    carries it (plan.yaml#P2.S3 in the CR docs folder).
  coder: >
    Implement each signal the design named for its items — the log line, event, span,
    metric, audit fact, panel or alert — as designed. In documentConformance, answer each
    item by its number: holds, citing the file that shows it landed and naming in the reason
    the test that shows it, or not_applicable with the reason. This checklist is unscoped:
    never answer the whole document not_applicable.
  reviewer: >
    Attest every item by its id (check.observability-design#n); dispute one that does not hold,
    citing the place. Items 4 and 9-11 are notes, never a send-back.
  code_review_l1: &code-review >
    Attest every item by its id (check.observability-design#n) against the diff: each signal the
    change adds goes the shared road, a failure of the change is findable by its signal, and no
    label or line breaks the items. A must_fix names the item and the file. Items 4 and 9-11 are
    notes, never a send-back.
  code_review_l2: *code-review
  code_review_l3: *code-review
# The high-level design names no signals: the detailed design answers item 12 and code review
# judges items 1-11 against the diff. The architect's concerns overlap this document's, so it is
# excluded by name.
excludeActivities: [solution_architect]
functionalAreas: []
paths: []
requestKinds: []
severity: blocking
evidence: cite_file
answeredInWork: true
delivery: inline
remedy: Add an "Observability" section to the detailed design that says how each way the change can fail will be seen (on a presentation-only change, the e2e smoke spec that fails naming the regression).
denyHint: The design has no Observability section, or the diff adds a signal off the shared roads; name which item.
owner: platform
---

## Items

The detailed design answers item 12, one question in its "Observability" section. Items 1–11 are
what code review checks against the diff.

1. [code] **Each log line goes through the logger.** A log line the change adds or changes is
   written through `getLogger()`, at a level that matches what happened, with structured fields.
   - Through `getLogger()`, which is how it carries the correlation id.
   - Levels: `debug`, `info`, `warn`, `error`.
2. [code] **Its key moments have events.** The change's start, outcome and failure each have the
   structured event that marks them.
   - The events are the session event names and the canonical wide event's fields
     (`std.telemetry-conventions#2`).
   - The story is read with `pnpm logs corr <id>`.
3. [code] **The new work runs under a span.** A new unit of work runs under a span, existing or
   its own, and sets its attributes.
   - The existing spans: HTTP request, Temporal activity, agent turn.
   - A new one uses the helpers in `apps/api/src/platform/infrastructure/otel`.
4. [code] [non-blocking] **What is worth counting or timing.** Say what about the change is worth
   counting or timing, and where that number comes from.
   - What to count or time: rate, errors, latency, tokens, cost, queue depth.
   - Where it comes from: Tempo's RED metrics, an exporter Prometheus scrapes, or an app metric.
5. [code] **An audit fact change is versioned.** A change that adds, removes or changes a fact, a
   field or a subject id in the audit events adds its fixture line and bumps the version.
   - The audit events are `@rogo/audit-events` (`packages/audit-events/src`).
   - A question about a finished run is a run audit check instead (`arch.run-audit`): a new check
     module in a new set version.
6. [code] **Each failure event has its alert or panel.** A failure event the change adds is
   covered by an alert or a panel, or says why none is needed.
   - An existing rule or panel is a provisioned file; a new one is a file under
     `docker/grafana/provisioning/`.
   - A web failure names the reporter mounted on its route; an api one has none.
7. [code] **A failure of this change can be seen.** Each way the change can fail in production has
   the signal that shows it. "No logs for a failure" is itself a defect.
   - A presentation-only change is one where no api, persisted shape or event contract moves.
   - For such a change, the signal is the e2e smoke spec that fails naming the regression, and no
     production check is required.
8. [code] **It adds no high-cardinality Loki label.** A label the change adds, and the Alloy file
   that adds it, keeps the label set low-cardinality.
   - A label added is checked against `arch.observability-framework#4`.
9. [code] [non-blocking] **An operator sees what they need.** Say what an operator needs to see or
   be woken by for this change.
10. [code] [non-blocking] **Its logs and spans stay affordable.** Say the expected line and span
    volume. Nothing outlives Loki's and Tempo's retention except a fact in the record.
    - Retention is 30 days on prod and 72 h on local and develop; the e2e stack runs no Loki or
      Tempo.
11. [code] [non-blocking] **No line carries a secret.** No line or span carries a secret, a token
    or personal data.
12. [design] **A failure of the change will be seen.** The design says, for each way the change
    can fail in production, how that failure will be seen.
    - The answer is the design's "Observability" section.
    - The signals that carry it, their names and their fields are the code's (items 1–8).
    - A presentation-only change names the e2e smoke spec that fails naming the regression.

## Why

A change that cannot be seen cannot be operated, and a change that cannot be proven cannot
be audited. Deciding at design time how a failure will be seen is cheap; discovering its
absence during an incident or an audit is not. The section is short when the answer is
"nothing new": it still has to say so.

Asked of the design as tables — a row per log line, span and alert, a claim in every cell — these
items were what CR-15's and CR-20's detailed design reviews disputed most, before a line of code
existed. The design now answers one question at its level; the signals are code, and code review
checks them against the diff (`_plans/design-review-rework/design-levels.md`).
