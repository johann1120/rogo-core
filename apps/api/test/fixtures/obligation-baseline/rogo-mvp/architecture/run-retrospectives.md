---
id: arch.run-retrospectives
title: Run retrospectives — standard looks back at a run, and who acts on what they find
description: How typed retrospectives of a CR's run go through the Run Analysis Service, keep their follow-ups, and turn a finding into work only on a person's accept.
kind: architecture
status: active
concerns: [architecture, boundaries, persistence, data-model, security]
activities:
  designer: >
    Design against the Constraints below and cite the ones your design touches. A design that
    reads a run record or the analysis tables directly, copies an analysis's state into the
    retrospective, runs a retrospective automatically on anything but a completed CR, or files
    a work item without a person's accept is a breach; change this document first if the
    design needs it.
  planner: >
    A new retrospective type is one step: its module and its registration, its analysis kind
    joining the one kinds factory. A phase that touches proposals or decisions names the
    customer guard and the fingerprint scope it relies on.
  coder: >
    Follow the Constraints. Read runs only through RunAnalysisService, as a service asker
    carrying the CR's customer; derive a retrospective's state from its analysis; file work
    only through TechDebtFiler from a person's accept.
  reviewer: >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. An import
    of run-insights/core/run-record or run-insights/core/run-audit, a stored copy of an analysis's state or synopsis, an
    automatic or offered run on a blocked or paused CR, a work item created outside
    TechDebtFiler, or a route keyed by a retrospective or finding that takes its customer from
    the request are each a rejection on their own.
functionalAreas: [run-retrospectives]
paths:
  - apps/api/src/run-insights/core/run-retrospectives
  - apps/api/src/run-insights/infrastructure
  - apps/api/src/run-insights/features/run-retrospectives
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/run-insights/core/run-analysis/RunAnalysisService.ts
    - apps/api/src/run-insights/core/run-analysis/kinds/run-question.ts
owner: platform
---

## Summary

A **run retrospective** is one standard look back at one change request's run, of one **type**
(`workflow_improvement@1`, `cost@1`, the next one). It runs its type's rule checks as evidence,
then asks a model the type's question through the **Run Analysis Service**
(`arch.run-record-and-analysis`), and keeps a link to that analysis. The answer is a synopsis and
findings in the analysis's own finding terms, each finding citing the record and the code.

The **Run Retrospective Service** (`run-insights/core/run-retrospectives`, in the run-insights domain) stores the request, starts it, and
lets a **reconciler** notice when its analysis ended and announce it. A person or a bot asks
**follow-up questions** inside a retrospective; each one is an analysis of its own, kept in order
with the retrospective. **Bots propose** a work item for a finding; **a person decides**: accept
(Tech debt is filed, or the item already accepted for the same finding is linked), not now, or
reconsider. The service files nothing on its own.

## Constraints

1. **A type is a module plus a registration.** It names its categories, the checks it runs
   first, its analysis kind and when it runs. Its payload is the shared synopsis-and-findings
   shape with its own categories.
   - Its kind joins the one kinds factory both the api and the worker build from.
2. **A retrospective runs automatically only on completion.** It runs automatically only when a
   change request completes, and is offered on a failed or cancelled one, run if the person picks
   it. By hand it runs on any change request with a record, any time.
   - It is never run automatically or offered on a blocked or paused CR.
3. **Every question and answer is stored.** A bot's are stored too. A follow-up is an analysis of
   its own, ordered by a follow-up row.
4. **Findings are acted on only by a person's decision.** A bot proposes; a person accepts, says
   not now, or reconsiders a "not now".
   - Only `TechDebtFiler`, called from a person's accept, creates a work item
     (`rule.retrospectives-never-file-work`).
5. **Runs are read only through the Run Analysis Service.** It reads as a service asker carrying
   the change request's customer, so its cross-run tools stay inside the customer whose people and
   bots read the output.
   - The asker kind is `service`.
   - Never `run-insights/core/run-record`, `run-insights/core/run-audit` or the analysis area's
     stores.
6. **A retrospective's state is its analysis's.** State, synopsis, failure and cost are read from
   the analysis; nothing is copied.
   - A `failure` is stored only when it never reached an analysis.
7. **Retrospectives stay inside one customer.** A route keyed by a retrospective or a finding
   takes the owner from the stored row, never from the request. Recurrence and decisions are
   scoped per customer.
   - They are also scoped per repository for `target_*` findings.
8. **Automatic retrospectives run one at a time.** Automatic work holds at most one analysis
   lease. The reconciler starts the next automatic retrospective only when none is running.
   - The lease kind is `analysis`.

## Rationale

- One analysis per retrospective and per follow-up keeps the answer, its citations and its cost
  where every other question about runs keeps them, and keeps the record's one reader the
  analysis service.
- State read from the analysis, never copied, means the two cannot disagree; a 15 s reconciler
  is the only coupling, and it can be replaced by a notice without touching either side.
- Work items are a person's commitment of the team's time; a bot that wants one says why, and a
  person decides once, for every run the same finding recurs in.

## Details

- The design, with every table, route and type: `_plans/cr-retro/run-retrospective-service.md`.
- The record and its analysis: `arch.run-record-and-analysis`.
