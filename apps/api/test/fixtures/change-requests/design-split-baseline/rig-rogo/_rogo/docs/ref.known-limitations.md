---
id: ref.known-limitations
title: Known limitations are deliberate
description: The rough edges Ledgerly ships with on purpose, so a change request does not fix them by accident.
kind: reference
status: active
concerns: [process, data-model, authn-authz, persistence, performance]
activities:
  analyst: >
    When a request touches one of these, ask whether the requester wants it
    changed or wants to work around it. Do not fold a fix into the request.
  designer: >
    Treat each item as a boundary. Design within it unless the request names
    it; if you have to cross one, say which and why in the design risks.
  planner: Keep any phase that changes one of these separate from the rest.
severity: info
delivery: summary
---

## The list

The README's "Known limitations" section is the source; this is why each one
is there.

- Auth is one hardcoded user and a static bearer token
  (`server/auth/auth.ts`). Real auth is a separate request, not a side effect
  of another change.
- Money is floating point (`invoiceTotal` in `server/amounts/total.ts`).
  Tests assert exact integer totals, so rounding changes break them.
- Persistence is one JSON file rewritten on every mutation (`persist()` in
  `server/store/db.ts`). There is no locking and no migration.
- No pagination on any list endpoint.
- Any status transition is accepted by `PATCH /api/invoices/:id`
  (`server/invoices/getting-paid/routes.ts`), including paid back to draft.
  The web only offers draft to sent, sent or overdue to paid.
- Overdue is set by hand. Nothing flips `sent` to `overdue` on the due date.
- Ids from `newId()` (`server/store/db.ts`) use a process-local counter, so
  two processes can collide.

## Why it matters here

This repository is the pipeline's manual test target. Requests are kept small
and fully specified so a run has a crisp pass or fail. A change that quietly
also fixes one of these makes the run's diff harder to judge.
