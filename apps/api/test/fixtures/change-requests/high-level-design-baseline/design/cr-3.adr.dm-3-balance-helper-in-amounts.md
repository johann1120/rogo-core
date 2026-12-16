---
id: dm-3-balance-helper-in-amounts
crNumber: 3
title: invoiceBalance() lives beside invoiceTotal() in server/amounts/
status: proposed
reversibility: two_way
supersedes: []
supersededBy: null
areas: [amounts, invoicing, getting-paid, dashboard]
tags: [api-contract, rounding]
date: 2026-10-11
---

# invoiceBalance() lives beside invoiceTotal() in server/amounts/

## Context

Triage question qd1: four readers need one number — the detail read, the payment endpoint's guard and 201 body, the dashboard's outstanding sum (server/dashboard/routes.ts:16 sums invoiceTotal today) and the auto-paid check. server/amounts/total.ts computes money from the Invoice type via a type-only import, and the amounts area's policy claims "how money on an invoice is computed". std.api-conventions forbids storing a computed field.

## Decision

Add server/amounts/balance.ts exporting paymentTotal(inv) and invoiceBalance(inv) = Math.round((invoiceTotal(inv) − paymentTotal(inv)) * 100) / 100, reading payments as inv.payments ?? []. It imports the Invoice type only, as total.ts does. invoiceTotal() and its tests are not touched.

## Consequences

One rounding rule in one place, so the balance a person is shown and the balance the guard compares cannot disagree. The amounts area owns money maths, so getting-paid and dashboard import server/amounts/ the way server/dashboard/routes.ts already does. The type-only import means no runtime cycle between invoices/store.ts and amounts/balance.ts. The cost is a second file in the amounts area for a five-line function.
