# Phase 1 of 3 — Payments API, balance helper and store mutation

CR-3, plan phase `server-core`. Rendered by Rogo from `_rogo/change-requests/CR-3-record-payments-against-invoices-cr-test-2026-09-25t17-17-26-094/plan.yaml`, which is the plan: this file is its slice for this phase and says nothing the plan does not. Each step's final status goes in the submit (`steps`); `report_step` is live progress; both are kept in plan.yaml.

## Delivers

- An optional payments list on the Invoice record, in both type mirrors, plus a single invoiceBalance() helper feeding the detail read, the guard, the flip and the dashboard
- POST /api/invoices/:id/payments behind requireAuth: 404, 400 (amount, paidAt, note) and 409-draft validation, an integer-cents guard, the auto-paid flip and a 201 in the full read shape
- GET /api/invoices/:id returns payments and balance while the list projection carries no payments
- addPayment() as the sole writer of payments, one persist per call, with rollback on a failed persist
- Dashboard outstanding summed from balances over the same sent and overdue set
- Named Supertest cases beside the route for R4's four scenarios, the 401 and 404 cases and the must-fix and decision cases

## Satisfies

R1, R2, R3, R4, R5, D1, D2, D3, D4, D5, D6

## Files in scope

- `server/amounts/balance.ts`
- `server/invoices/store.ts`
- `server/invoices/getting-paid/routes.ts`
- `server/invoices/getting-paid/getting-paid.test.ts`
- `server/invoices/routes.ts`
- `server/errors/http.ts`
- `server/dashboard/routes.ts`
- `server/dashboard/dashboard.test.ts`
- `src/invoices/api.ts`

## Steps

Work them in this order. A step starts once the steps it comes after are done.

### sc-1 — Add the cents-rounded balance helper

- Comes after: nothing — it opens the phase
- Files: `server/amounts/balance.ts`

Does:
- Create server/amounts/balance.ts exporting paymentTotal(inv), summing the payment amounts, and invoiceBalance(inv) as the invoice total minus that sum, rounded via Math.round(x * 100) / 100, reading payments as inv.payments ?? [].
- Import only the Invoice type from the store, as total.ts does, so no runtime import cycle appears.

Done means:
- npm run typecheck passes with balance.ts in place.
- A search of server/ finds no second total-minus-payments computation, so the helper is the single definition.

### sc-2 — Add payments to the Invoice type and addPayment()

- Comes after: sc-1
- Files: `server/invoices/store.ts`

Does:
- Add a Payment type of { id, amount, paidAt, note? } and an optional payments array to the Invoice interface in server/invoices/store.ts, leaving load() and persist() untouched.
- Add addPayment(id, { amount, paidAt, note? }): find the invoice and return undefined for an unknown id, push the payment with a newId("pay") id, set status to paid only when invoiceBalance() rounds to zero cents, call persist() once and return the record.
- Roll back on persist failure: if persist() throws, remove the appended payment, restore the previous status and let the error surface instead of a recorded payment.

Done means:
- addPayment is the only function writing invoice.payments, and updateInvoice keeps its current signature and body.
- A failed persist leaves the in-memory record exactly as it was before the call.

### sc-3 — Add the conflict 409 helper

- Comes after: sc-2 (the step before it)
- Files: `server/errors/http.ts`

Does:
- Add conflict(res, message) to server/errors/http.ts answering 409 with the same { error } JSON body shape as badRequest, unauthorized and notFound.

Done means:
- conflict() sets a 409 status and a lowercase-sentence { error } body matching the other helpers.

### sc-4 — Mirror payments and balance in the web types

- Comes after: sc-2
- Files: `src/invoices/api.ts`

Does:
- Add the same Payment interface, an optional payments field and an optional computed balance field to the web Invoice in src/invoices/api.ts, so the detail read and the 201 body type-check against both mirrors.

Done means:
- npm run typecheck passes with both mirrors carrying payments, and nothing under src/ imports from server/.

### sc-5 — Add the POST payment route

- Comes after: sc-1, sc-2, sc-3
- Files: `server/invoices/getting-paid/routes.ts`

Does:
- Register POST /api/invoices/:id/payments on the getting-paid Router behind requireAuth, reading only amount, paidAt and note from the body and ignoring any client-supplied id or payments array.
- Answer in order: 404 for an unknown invoice; 400 when amount is not a finite number above zero cents, when paidAt is not a parseable string, or when note is not a string within 500 characters; 400 when the amount in cents exceeds the current balance in cents; 409 via conflict() for a draft invoice.
- On success, call addPayment() once and return 201 with the full read shape: stored fields, payments, total, balance and the embedded client.

Done means:
- The payment id always comes from newId("pay"), and omitted or empty paidAt is stored as now with accepted dates and timestamps stored as ISO strings.

### sc-6 — Project payments and balance on the reads

- Comes after: sc-1
- Files: `server/invoices/routes.ts`

Does:
- Extend the GET /api/invoices/:id projection in server/invoices/routes.ts with payments: inv.payments ?? [] and balance: invoiceBalance(inv) alongside total and client.
- Destructure payments out of the GET /api/invoices list projection so it never carries them, keeping that response otherwise unchanged.

Done means:
- An invoice stored without the payments key reads as payments [] and balance equal to its total.
- After a payment is recorded, the list response for that invoice carries no payments key while the detail read does.

### sc-7 — Sum balances on the dashboard

- Comes after: sc-1
- Files: `server/dashboard/routes.ts`, `server/dashboard/dashboard.test.ts`

Does:
- Change server/dashboard/routes.ts to accumulate outstanding with invoiceBalance(inv) instead of invoiceTotal(inv) over the same isOutstanding() set, leaving count and byStatus as they are.
- Extend server/dashboard/dashboard.test.ts with a case that records a payment on inv_1002 and asserts outstanding drops to 5510 instead of 6010.

Done means:
- With inv_1002 part-paid 500 and inv_1003 untouched, /api/summary reports outstanding 5510 while count and byStatus are unchanged.

### sc-8 — Write the R4 contract cases

- Comes after: sc-5, sc-6
- Files: `server/invoices/getting-paid/getting-paid.test.ts`

Does:
- Add the named cases to server/invoices/getting-paid/getting-paid.test.ts: a 'records a payment and returns 201 with the invoice' happy path on inv_1002 with balance 2140 and status sent, a 400 over-payment, a 400 for amount 0, a 409 on draft inv_1004 with nothing persisted, and a full payment returning 201 with status paid and balance 0.
- Add the 401-without-token case, the 404-unknown-id case, and a case asserting an omitted paidAt lands within one minute of the request time.

Done means:
- npm test passes with every R4 scenario named in a case while the file's two existing PATCH cases still run.

### sc-9 — Write the must-fix and format cases

- Comes after: sc-8
- Files: `server/invoices/getting-paid/getting-paid.test.ts`

Does:
- Add a case posting a non-string note and a note over 500 characters asserting 400 with nothing stored, and a case asserting the invoice list carries no payments key after a payment is recorded.
- Add the paidAt cases: a YYYY-MM-DD date and a full ISO timestamp both stored as ISO strings, and an unparseable value returning 400 with an { error } body and nothing recorded.

Done means:
- cond-note-validation and cond-list-omits-payments each have their named case, and the D6 paidAt cases assert their statuses.
- npm test is green with the new cases.

### sc-10 — Write the float and persistence cases

- Comes after: sc-9, sc-7
- Files: `server/invoices/getting-paid/getting-paid.test.ts`

Does:
- Add the integer-cents cases: a 3 × 0.10 invoice paid in three 0.10 payments reading 0.20 after the first and paid after the third, plus a payment one cent above the remaining balance returning 400.
- Add a case where a payment then a status PATCH keeps the payments and balance intact, and a case where a stored record without the payments key reads as fully unpaid and gains no key after an unrelated mutation.
- Add the persist-failure case: force persist() to throw and assert the response is not 201, no payment is recorded and the record keeps its previous status.

Done means:
- D3, D4 and D5 each have their named case, and cond-persist-rollback has its named case.
- npm test is green with the whole suite.

## Beyond code

- Design-review must_fix: note validation (cond-note-validation) with the named 400 case.
- Design-review must_fix: list projection omits payments (cond-1 / cond-list-omits-payments) with the list test.
- Design-review must_fix: persist-failure rollback in addPayment (cond-persist-rollback) with a named test.
- No migration and no seed change: payments absence normalised at the read edge; data/seed.json unchanged (R5-AC2); the float cases are built in-test.
- Rollout note: reverting the code leaves payments and paid flips in data/db.json (one-way door) — no data reshaping is available as rollback.
