---
id: rule.status-vocabulary-in-sync
title: Invoice status values live in four places and change together
description: Adding or renaming an invoice status updates the server type, the web type, the badge styles and the outstanding rule in one change.
kind: rule
status: active
concerns: [data-model, state, conventions]
activities:
  detailed_design: >
    If the change adds, renames or removes an invoice status, list all four
    places named in the statement in the detailed design's files.
  coder: >
    When you touch the status union, update server/invoices/store.ts,
    src/invoices/api.ts, the .badge classes in src/ui/styles.css and
    isOutstanding() in server/invoices/getting-paid/outstanding.ts in the same
    change. Run npm run typecheck.
  reviewer: >
    Reject the change if the status union differs between
    server/invoices/store.ts and src/invoices/api.ts, or if a status has no
    .badge style. Cite the files.
# Answered file by file: the high-level design names no files.
excludeActivities: [solution_architect]
severity: blocking
modality: must
evidence: cite_file
paths: [server/invoices/store.ts, src/invoices/api.ts, src/ui/styles.css, server/invoices/getting-paid/outstanding.ts]
remedy: Update every listed location so the four agree, then run typecheck.
denyHint: The invoice status vocabulary is inconsistent across server, web, styles or the outstanding rule.
examples:
  good: [server/invoices/store.ts, src/invoices/api.ts, src/ui/styles.css, server/invoices/getting-paid/outstanding.ts]
---

## Statement

The set of invoice statuses is defined identically in `server/invoices/store.ts`
(`Invoice.status`), `src/invoices/api.ts` (`Invoice.status`),
`src/ui/styles.css` (`.badge.<status>`) and `isOutstanding()` in
`server/invoices/getting-paid/outstanding.ts`, which decides what the dashboard
counts as money still to collect.

## Why

Nothing enforces the union across the server/web boundary: the types are
duplicated (see arch.layering) and `PATCH /api/invoices/:id` accepts any string
as a status. A value added on one side shows up as an unstyled badge, a wrong
outstanding total, or a type error nobody sees until the build. Today the set
is `draft`, `sent`, `paid`, `overdue`, and `sent` and `overdue` count as
outstanding.
