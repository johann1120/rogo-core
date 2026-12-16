---
id: dm-3-record-payment-form-local-state
crNumber: 3
title: Record payment form keeps local state and re-reads on success
status: proposed
reversibility: two_way
supersedes: []
supersededBy: null
areas: [getting-paid, when-something-goes-wrong]
tags: [web, state, std.web-conventions]
date: 2026-10-11
---

# Record payment form keeps local state and re-reads on success

## Context

MC8: a failed save must show the server's sentence inline and keep the typed amount, date and note (std.web-conventions; src/invoices/raising/NewInvoicePage.tsx:39-41 shows the pattern). src/invoices/InvoiceDetailPage.tsx:13-16 already owns a reload() that re-reads the invoice through the area's api.ts.

## Decision

A new src/invoices/getting-paid/RecordPaymentForm.tsx owns amount, date and note in local useState, posts through recordPayment() in that folder's api.ts, renders failures through <ErrorText> without clearing the fields, and calls the page's existing reload() on success instead of writing the 201 body into state. The form is not rendered for a draft invoice.

## Consequences

Balance, the paid badge and the payments list all come from one read path, so they cannot disagree after a payment; the cost is one extra GET per recorded payment. Hiding the form for drafts is a convenience only — the server's 409 stays the control. A component owning its own fields means the page cannot prefill or reset it, which nothing asks for.
