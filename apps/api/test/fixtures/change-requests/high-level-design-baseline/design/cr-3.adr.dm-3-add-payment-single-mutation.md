---
id: dm-3-add-payment-single-mutation
crNumber: 3
title: addPayment() is a store mutation; the route never edits the array
status: proposed
reversibility: two_way
supersedes: []
supersededBy: null
areas: [invoicing, getting-paid]
tags: [layering, persistence, coupling]
date: 2026-10-11
---

# addPayment() is a store mutation; the route never edits the array

## Context

MC5: updateInvoice() Object.assigns a Partial<Invoice> and persists (server/invoices/store.ts:35-41), and it is the function the PATCH route already calls. If the route built the array and pushed it through updateInvoice, or persisted twice, the payments list could be dropped or written half-done. arch.layering says the area's store owns every read and write of its record and that each mutation calls persist().

## Decision

Add addPayment(id, { amount, paidAt, note? }) to server/invoices/store.ts: find the invoice, push the payment with newId("pay"), apply the paid flip from invoiceBalance(), call persist() once, return the record (undefined when the id is unknown). The POST route calls it and never assembles the array; updateInvoice stays exactly as it is.

## Consequences

One persist per recorded payment and one writer of the payments array. The PATCH route still passes only status and notes, so it cannot clobber payments — but that is a property of a shared Object.assign path, so it gets a test rather than an assumption. Cost: the store now imports the balance helper, which is fine because that import is type-erased in the helper's own direction.
