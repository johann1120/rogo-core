# Review summary — CR-3 Record a payment against an invoice

## Summary

- The Invoice record gains an optional payments array of { id, amount, paidAt, note? }; balance stays off the record and is computed on every read by invoiceBalance() in server/amounts/balance.ts.
- One new endpoint, POST /api/invoices/:id/payments, sits in the getting-paid router beside the PATCH it mirrors and behind requireAuth: it validates, then calls one store mutation that appends the payment, flips the status at a zero balance and persists once.
- GET /api/invoices/:id gains payments and balance in its projection; the list read keeps its current shape and carries neither.
- The dashboard's outstanding figure becomes the sum of invoiceBalance() over the same sent-and-overdue set, so isOutstanding() and the four-place status vocabulary are untouched.
- On the web, a RecordPaymentForm component under src/invoices/getting-paid/ posts through that folder's api.ts, and the detail page lists payments and the balance, refreshing through its existing reload().
- Every behaviour gets a named case in server/invoices/getting-paid/getting-paid.test.ts: R4's four, the 401 the auth rule demands, and the rounding, format and backwards-compatibility cases these decisions oblige.

## Coverage state

- 11 requirement(s) satisfied by a component
- 0 deliberately not addressed
- 6 derived by design decisions
- 0 blocking open question(s)

## Must read

- `design.md` — the design itself
- `alternatives.md` — what else was weighed, and why not
- `risks.md` — what could go wrong and who owns it

## Audit trail

- `decisions.md` — the ADRs this design proposes
- `traceability.md` — requirement × component coverage and verification
- `open-questions.md` — what is still unsettled

## What changed

First submission on record — the workflow did not report a revision number.

## Critic findings

_Pending._
