---
id: arch.improvement-suggestions
title: Improvement suggestions — the top things to improve, read across retrospectives
description: How a suggestion run reads open retrospective findings, open work, CRs in flight and commits, and asks one analysis for the top N improvements, filing nothing.
kind: architecture
status: active
concerns: [architecture, boundaries, persistence, security]
activities:
  designer: >
    Design against the Constraints below and cite the ones your design touches. A design that
    reads findings around the Run Retrospective Service, copies an analysis's state or answer into
    the history table, lets a System start or read a run across customers, or files work from a
    suggestion is a breach; change this document first if the design needs it.
  planner: >
    A new signal the suggestions weigh is one step: a read-only context tool registered for the
    kind, or a field the candidate pre-pass reads through an existing service. A phase that
    touches scope names the lease and the owner it relies on.
  coder: >
    Follow the Constraints. Read findings only through RunRetrospectiveService.findingsAcross,
    ask the model only through RunAnalysisService (owner 'none' across customers), and keep the
    history row free of state, answer and cost.
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. A read of the
    retrospective or analysis tables from improvement-suggestions, a stored copy of an analysis's
    state or answer, a work item filed from a suggestion, a run across customers stored under one
    customer, or an exclusion with no reference are each a rejection on their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [improvement-suggestions]
paths:
  - apps/api/src/run-insights/core/improvement-suggestions
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/run-insights/core/run-retrospectives/RunRetrospectiveService.ts
    - apps/api/src/run-insights/core/run-analysis/RunAnalysisService.ts
owner: platform
---

## Summary

An **improvement suggestion run** reads across retrospectives and answers the top N things to
improve. The **Improvement Suggestion Service** (`run-insights/core/improvement-suggestions`)
builds a **candidate set** from the open retrospective findings — grouped, counted and ranked —
then asks the Run Analysis Service (`arch.run-record-and-analysis`) one analysis of the kind
`improvement_suggestions@1`. The model weighs each candidate against the open work items, the
change requests in flight, the commits since it was last seen and Rogo's running source, and
answers the top N and what it left out, each exclusion naming its work item, change request or
commit. A history table keeps every run: who asked, with what, and the candidates it was given.

## Constraints

1. [judgement] **A suggestion run is an analysis.** Its state, answer, cost and failure are the
   analysis's, read and never copied.
   - The kind is `improvement_suggestions@1`, registered in the one kinds factory.
   - The history row holds no state, answer or cost column (`arch.run-retrospectives` #6's rule).
   - Whether a run has ended is read from the Run Analysis Service, never from the history store.
   - To hold: the spec that keeps it — `apps/api/test/unit/run-insights/improvement-suggestion-service.spec.ts`
     — exists and passes at code review.
2. [judgement] **Findings are read only through the Run Retrospective Service.** The service reads
   `findingsAcross` and nothing under the retrospective or analysis stores. It files nothing and
   decides nothing on a finding (`rule.retrospectives-never-file-work`).
   - To hold: the spec that keeps it exists and passes at code review.
3. [judgement] **One run at a time per scope.** A scope is the pinned customer, or every customer.
   A start holds the scope's lease; a start that finds a run of its scope still going answers that
   run.
   - The lease is `run_insights.improvement_suggestion_leases`; it frees itself when it expires.
   - To hold: the spec that keeps it — two concurrent starts in one scope start one analysis —
     exists and passes at code review.
4. [judgement] **A run across customers is a person's, and has no owner.** It is started and read
   with `rogo.view` Rogo-wide (`rogo-x`), never by a System. Its analysis has no customer and no
   change request (`owner: 'none'`), so no customer's people or Systems can read it.
   - A pinned caller starts and reads its own customer's runs only (`OUTSIDE_CUSTOMER`).
   - To hold: the spec that keeps it — `apps/api/test/unit/run-insights/analysis-owner.spec.ts` —
     exists and passes at code review.
5. [judgement] **Recurrence is grouped where the code is shared.** `rogo_*` findings are grouped
   across customers by key — Rogo's own code, the one exception to `arch.run-retrospectives` #7,
   on the operator's read only. `target_*` findings stay grouped per customer and repository.
   - To hold: the spec that keeps it — `apps/api/test/unit/run-insights/improvement-candidates.spec.ts`
     — exists and passes at code review.
6. [judgement] **The answer cites the record only.** A claim about Rogo's current code is stated in
   the item's `why`, uncited: code citations resolve only at commits a record names.
   - To hold: the kind's instructions say so, and its gate resolves every citation against the
     record (`apps/api/test/unit/run-insights/improvement-suggestions-kind.spec.ts`).
7. [judgement] **Every exclusion names its reference.** `covered_by_work_item` names an open work
   item, `covered_by_cr` a change request in flight, `stopped_after_commit` a commit after the
   candidate was last seen. The kind's gate check refuses a reference it read and found wrong; one
   it could not read is not checked.
   - To hold: the spec that keeps it — `apps/api/test/unit/run-insights/improvement-suggestions-kind.spec.ts`
     — exists and passes at code review.

## Rationale

- One analysis per run keeps the answer, its citations, its cost and its transcript where every
  other question about runs keeps them; the history table adds only what the analysis does not
  know — who asked, with what, and the candidates.
- The candidate pre-pass is pure and cheap; the model judges coverage and fixes, which needs
  reading, but every reference it names is checked before its answer is accepted.
- Owner-less across customers, because an answer drawn from every customer's runs belongs to the
  operator, never to whichever customer's record came first.

## Details

- The plan: `_plans/tech-debt-from-retros/top-improvements-tool.md`.
- The analysis: `arch.run-record-and-analysis`; the findings: `arch.run-retrospectives`.
