# Traceability — CR-3 Record a payment against an invoice

## Coverage

| Requirement | Satisfied by | State |
| --- | --- | --- |
| D1 | invoiceBalance() in server/amounts/, Dashboard outstanding sums balances | satisfied |
| D2 | invoiceBalance() in server/amounts/, addPayment() store mutation | satisfied |
| D3 | getting-paid API test cases | satisfied |
| D4 | addPayment() store mutation, getting-paid API test cases | satisfied |
| D5 | Invoice.payments on the stored record, Single-invoice read gains payments and balance, getting-paid API test cases | satisfied |
| D6 | POST /api/invoices/:id/payments, getting-paid API test cases | satisfied |
| R1 | Invoice.payments on the stored record, Payment type in the web mirror, invoiceBalance() in server/amounts/, Single-invoice read gains payments and balance | satisfied |
| R2 | addPayment() store mutation, POST /api/invoices/:id/payments, Single-invoice read gains payments and balance, conflict() 409 helper | satisfied |
| R3 | Dashboard outstanding sums balances, recordPayment() web API call, RecordPaymentForm component, InvoiceDetailPage payments and balance | satisfied |
| R4 | getting-paid API test cases | satisfied |
| R5 | Invoice.payments on the stored record, POST /api/invoices/:id/payments | satisfied |

## Not addressed

None — every requirement is answered by a component.

## Verification

| Requirement | Method | AC shape | Strategy |
| --- | --- | --- | --- |
| R1 | test | example | Cases in server/invoices/getting-paid/getting-paid.test.ts: inv_1002 (total 2640) with one 500 payment reports balance 2140; an invoice built in-test as 3 × 0.10 reads 0.20 after one 0.10 payment; an invoice with no payments key reads balance equal to total. |
| R2 | test | protocol | The route's named cases walk the whole contract through createApp(): 201 with the full read shape, 400 for amount 0, negative, above balance or an unparseable paidAt, 409 draft with nothing persisted, 401 without the token, 404 unknown id, paidAt defaulted to now within a minute, and status paid at a zero balance. |
| R3 | demonstration | example | Manual walk of the running app: sign in, open INV-0002, record 500 with a note and see the row with money(amount), the date and the balance; then submit 99999 and see the server's sentence inline with 99999, the date and the note still in the fields; the dashboard reads 5,510.00 against 6,010.00 before the payment. |
| R4 | test | invariant | npm test passes with a named case for each of R4's four scenarios plus the 401 and 404 cases, and the file's two existing PATCH cases still run. |
| R5 | inspection | invariant | The diff is walked against the boundary: files only under server/ and src/, data/seed.json absent from it, package.json dependencies unchanged, README, husky, deploy.yaml and _rogo/ untouched, and data/db.json never in the diff. |
| D1 | inspection | invariant | Search server/ for a total-minus-payments computation: the only definition is invoiceBalance() in server/amounts/balance.ts, and the detail read, the POST route, addPayment() and server/dashboard/routes.ts all import it. |
| D2 | analysis | invariant | Read the guard and the flip: both take Math.round(x * 100) integers, no raw subtraction is compared and no epsilon appears; checked against the residues the float case produces (0.19999999999999998 becomes 20 cents, 2.78e-17 becomes 0). |
| D3 | test | example | An in-test invoice of 3 × 0.10 raised via POST /api/invoices and marked sent is paid three times at 0.10: 0.20 after the first and still sent, status paid with balance 0 after the third; one cent above a remaining balance returns 400. |
| D4 | test | invariant | Record a 500 payment on inv_1002, then PATCH its status to overdue, and assert the response and the record from getInvoice() still carry one payment and balance 2140. |
| D5 | test | example | GET /api/invoices/inv_1001 (no payments key in the seed) asserts payments [] and balance equal to its total 4520; then PATCH its notes and assert the in-memory record still has no own payments key. |
| D6 | test | example | POST paidAt "2026-08-15" and paidAt "2026-08-15T10:00:00.000Z" and assert both come back as ISO timestamp strings on the same calendar day; POST paidAt "last tuesday" and assert 400 with an { error } body and no payment recorded. |

## Impact neighbors

No historical co-change partners found.

_0 commit(s) scanned._
