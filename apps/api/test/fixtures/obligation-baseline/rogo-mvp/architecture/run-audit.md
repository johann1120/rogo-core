---
id: arch.run-audit
title: Run audit — the standard rule checks on every sealed run record, kept for Grafana
description: How the Run Audit Service runs the versioned audit check set on each sealed run record through the Run Analysis Service, and keeps the results as derived data Grafana reads.
kind: architecture
status: active
concerns: [architecture, boundaries, persistence, data-model, audit, testing]
activities:
  designer: >
    Design against the Constraints below and cite the ones your design touches. A design that
    reads a run record outside the Run Analysis Service, changes a check without a new set
    version, keeps an audit as a second record, lets Grafana read past the run_audit views, or
    files work from an audit is a breach; change this document first if the design needs it.
  planner: >
    A new check is one step: its module, its registration and its id in a new set version
    (audit@N+1). Storage, triggers, Grafana and the CR page are each a step of their own, and
    none of them edits a check.
  coder: >
    Follow the Constraints. Write a check as a pure function of its RecordView, one module per
    check under run-insights/core/run-audit/checks; read records only through RunAnalysisService.runChecks;
    give Grafana views only, as grafana_rogo_ro.
  reviewer: >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. An import of
    run-insights/core/run-record, a check that reads a store or the clock, an edited check under an existing
    set version, a Grafana query on a table outside the run_audit views, or an audit that creates
    a work item are each a rejection on their own.
functionalAreas: [run-audit]
paths:
  - apps/api/src/run-insights/core/run-audit
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/run-insights/core/run-analysis/checks/rule-check.ts
    - apps/api/src/run-insights/core/run-analysis/checks/record-view.ts
owner: platform
---

## Summary

The **Run Audit Service** (`run-insights/core/run-audit`, in the run-insights domain) runs the standard rule checks on every sealed run
record and keeps the results: were the documents delivered and answered, did every review sign
off, was a gate skipped, what did the run cost. The audit area owns *what* is checked — one
module per check under `checks/`, and the versioned sets (`audit@1`) in `check-sets.ts`, defined
on the analysis service's check registry. The **Run Analysis Service**
(`arch.run-record-and-analysis`) owns *how* checks run and are stored: it builds each record's
`RecordView`, runs the set, and stores the outcomes, their rows and their findings as one
analysis. The audit service turns that analysis into an audit in the `run_insights` schema, which
Grafana reads through views.

## Constraints

1. **Checks are pure and versioned.** A check reads only its view of the record, so the same
   record always gives the same outcome. A new or changed check means a new set version; an
   existing set's list never changes.
   - A check reads only its `RecordView` (`rule.rule-checks-are-pure`).
   - A check's id carries its version (`documents.unanswered@1`), and its thresholds are
     constants of that version.
   - A new set version looks like `audit@2`.
2. **An audit is derived and rebuildable.** It is rebuilt from the run record whenever the checks
   change, and is never kept as a second record beside it. The run record is never touched.
   - Findings stay in the analysis service's findings, under the audit's analysis.
3. **Records are read only through the Run Analysis Service.** The audit area never imports the
   run record itself.
   - It reaches records by `runChecks` and the reads the service offers: `findingsOf`,
     `finalRecordsSince`.
   - It never imports `run-insights/core/run-record`.
4. **Grafana reads only the run audit's views.** It connects as its own role, and that role's
   grants are the check.
   - The views are in `run_insights`; the role is `grafana_rogo_ro`.
   - Rule: `rule.grafana-reads-run-audit-only`.
5. **The audit never creates work.** It reports; a person or a retrospective decides what to do.

## Rationale

- One reader of records keeps the customer scoping, the view and the storage of answers in one
  place; the audit adds only the questions.
- Versioned sets make an audit reproducible: a failure under `audit@1` means the same thing next
  month, and a rebuild under `audit@2` sits beside it instead of rewriting it.
- Views behind a role with no table grants keep Grafana from depending on, or reading, anything
  the audit does not publish.

## Details

- The design, with every check, table and view: `_plans/cr-retro/run-audit-service.md`.
- The record and its analysis: `arch.run-record-and-analysis`.
