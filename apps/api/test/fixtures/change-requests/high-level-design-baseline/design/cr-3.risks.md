# Risks and analyses — CR-3 Record a payment against an invoice

## Risk register

| Id | Risk | Severity | Owner | Trigger | Disposition |
| --- | --- | --- | --- | --- | --- |
| pre-change-data-file | A data/db.json written before this change is loaded by the new code: if any path assumes the payments key exists — server or web — a live install breaks on startup or shows an empty balance where a figure belongs. | medium | operator | Starting the server against a pre-change data/db.json errors, or a saved invoice that never received a payment grows a payments key. | mitigated — load() and persist() are untouched, absence is normalised at the read edge (payments: []), and D5 tests both the unpaid read and the key staying absent after another mutation. |
| stored-shape-one-way-door | Once any payment is recorded, the new key exists in real data, so reverting the commit no longer undoes the change — reading payments back needs the code or the file reshaped by hand. | high | requester | A follow-up request wants payments stored elsewhere, editable, voidable, or removed altogether. | accepted |
| concurrent-persist-loss | persist() rewrites the one file whole with no locking, so two processes or two open browsers recording payments at the same time can lose one of them. | medium | operator | Ledgerly is run with more than one server process, or two people record payments between reloads. | accepted |
| sub-cent-rounding-residue | Comparing in rounded cents means an input like 0.001 reads as 0 and is rejected, and a payment differing from the balance by under half a cent closes the invoice, so stored payments can sum to slightly more or less than the raw total. | low | design | A case shows a displayed balance disagreeing with the amount the endpoint accepted or rejected. | accepted |
| paid-invoice-hides-remaining-balance | isOutstanding() counts only sent and overdue, so an invoice marked paid by hand while a balance remains drops out of the dashboard's outstanding total even though the money is still owed. | medium | requester | The dashboard understates what is owed because an invoice was marked paid before it was paid in full. | accepted |
| duplicate-payment-on-resubmit | With no idempotency key, a submit clicked twice on a slow connection records two identical payments. | low | design | A payments list shows two identical rows for one real payment. | mitigated — The form disables its submit button while the request is in flight and reloads the invoice after each success; the residual case is a retry after a lost response, which the payments list then shows. |
| malformed-body-default-error | A request body that is not valid JSON makes express's body parser throw before the route runs, so the reply is express's default 400 HTML page rather than the { error } shape every other failure uses. | low | design | A client posts a malformed body and gets HTML where every other failure is JSON. | accepted |
| no-payment-audit-trail | A payment row carries amount, paidAt and note but no author or created-at, so a disputed entry cannot be traced to whoever recorded it. | low | requester | More than one person uses Ledgerly and a payment record is disputed. | accepted |
| paidat-client-supplied | paidAt is accepted from the client, so a backdated or future-dated payment is stored as typed and the list is no longer a record of when money arrived. | low | requester | Payment dates need to be trusted for anything beyond the person's own bookkeeping. | accepted |
| payments-file-growth | Payments are append-only and the whole file is rewritten on every save, so many small payments on one invoice grow every write for the rest of the file's life. | low | operator | A save becomes visibly slow, or data/db.json grows large enough to make restarts sluggish. | accepted |

## Threat model (STRIDE)

| Element | Threat | Scenario | Resolution |
| --- | --- | --- | --- |
| POST /api/invoices/:id/payments | spoofing | A caller with no bearer token posts a payment to move a client's invoice to paid. | mitigation — requireAuth is the middleware argument on the registration, exactly as on the PATCH beside it, and a named 401 case sits in the area's test file (R2-AC6). |
| POST /api/invoices/:id/payments | tampering | A client sends id: "pay_1" or a whole payments array in the body, planting ids or replacing the list in one request. | mitigation — The route destructures only amount, paidAt and note, assigns the id with newId("pay") in the store, and never accepts an array; addPayment() is the sole writer of payments. |
| Payment record | repudiation | A payment row is disputed and the record shows amount, paidAt and note but nobody can say who entered it or when. | accepted risk — no-payment-audit-trail |
| Payment record | tampering | A user backdates paidAt to a past month to make a period look collected, and the list presents it as fact. | accepted risk — paidat-client-supplied |
| Invoice list read | info_disclosure | Payment data becomes reachable through the list endpoint a client renders on every navigation, exposing what each client has paid in one response. | mitigation — The list projection is explicitly unchanged: payments and balance appear only on the single-invoice read and the 201 body, both behind requireAuth. |
| POST /api/invoices/:id/payments | elevation | A client bypasses the web UI, which hides the form for drafts, and records a payment against a draft or an over-payment to force the paid status. | mitigation — Both are server-side checks in the route: 409 for draft and the integer-cents balance guard for the amount, so hiding the form is convenience, not the control. |
| data/db.json with an appended payments array | dos | A client loops 0.01 payments against one invoice, and every save rewrites a growing single file for the rest of its life. | accepted risk — payments-file-growth |

## Failure matrix

| Dependency | Mode | Behaviour | Resolution |
| --- | --- | --- | --- |
| server/store/db.ts persist() | error | The record is appended in memory, writeFileSync throws on a full or read-only disk, and the request dies as a 500 while the next restart loses the payment. | mitigation — addPayment() persists before returning and the route answers 201 only after persist() returns, so a failed write is never reported as a recorded payment; the web shows the failure and keeps the typed amount. |
| server/store/db.ts persist() | timeout | The synchronous whole-file write blocks the single process, so the request hangs rather than failing. | mitigation — Unchanged from every existing mutation: one small JSON file, written before the response, so a slow disk stalls the process rather than half-applying a payment. |
| server/store/db.ts persist() | partial_failure | Two processes each append a payment and each rewrite the whole file, so the later write silently drops the earlier payment. | accepted risk — concurrent-persist-loss |
| express.json() body parser | error | A malformed body throws before the route runs, and express's default handler answers 400 with HTML instead of the { error } shape every other failure uses. | accepted risk — malformed-body-default-error |
| express.json() body parser | partial_failure | A body arrives with amount present but note omitted, or with extra keys, and the route must neither invent a note nor accept planted fields. | mitigation — note is optional in the stored payment and omitted rather than written as undefined, and only the three named keys are read from req.body ?? {}. |
| express.json() body parser | timeout | A client opens the request and stops sending bytes, so the handler never runs and the payment is never half-recorded. | mitigation — No new exposure: every store mutation happens after the body is fully parsed, so nothing is written until validation is complete — the same as POST /api/invoices today. |
| float arithmetic in invoiceBalance() | error | An unrounded subtraction on a 3 × 0.10 invoice leaves 2.78e-17, so the balance never reads 0 and the invoice never becomes paid. | derived requirement — D2 |
| float arithmetic in invoiceBalance() | partial_failure | A guard comparing raw floats can accept an amount that leaves a residue the response then shows as a zero balance over a non-zero stored remainder. | derived requirement — D3 |
| float arithmetic in invoiceBalance() | timeout | The arithmetic is a bounded reduce over one invoice's lines and payments; it cannot stall independently of the file write. | mitigation — No async work in the derivation: paymentTotal() and invoiceTotal() are synchronous reduces over arrays whose size is bounded by the invoice's own balance. |
| server/invoices/store.ts getInvoice() | error | The id matches no invoice and the mutation would create an orphan payment. | mitigation — The route calls getInvoice() first and answers notFound() before any validation or store write, and addPayment() re-checks and returns undefined rather than creating a record. |
| server/invoices/store.ts getInvoice() | partial_failure | The invoice is found but its stored record predates the change and carries no payments key at all. | derived requirement — D5 |
| server/invoices/store.ts getInvoice() | timeout | The read is a find over the already-parsed in-memory array, so it cannot time out; the first read of the process pays the file parse. | mitigation — load() caches the parsed db at module level, so only the first request in a process reads the file; unchanged by this design. |

## Capacity math

- **Precision of the payment guard** — `cents(x) = Math.round(x * 100); reject when cents(amount) > cents(balance). Exactness holds while cents(amount) < Number.MAX_SAFE_INTEGER.` = exact — 264,000 « 9.0e15
  - largest payable balance on the seed = 2640 dollars = 264000 cents (`data/seed.json` — inv_1002's single line is quantity 24 at unitPrice 110, the largest invoice a payment test can address.)
  - MAX_SAFE_INTEGER = 9007199254740991 (`server/amounts/total.ts` — The file's comment records that money is handled as float doubles, so integer-exact arithmetic is the only safe comparison basis.)
  - headroom: the cents basis stays exact up to roughly $90 trillion on one invoice
- **Dashboard outstanding after one partial payment** — `outstanding = Σ invoiceBalance(inv) over isOutstanding(inv.status)` = 5510 (6010 before the payment)
  - sent invoice balance = 2640 − 500 = 2140 (`data/seed.json` — inv_1002 is the sent invoice the payment cases target.)
  - overdue invoice balance = 3370 (`data/seed.json` — inv_1003 is overdue with lines 32 × 85 plus 650 and receives no payment in the scenario.)
  - isOutstanding() set = sent, overdue (`server/invoices/getting-paid/outstanding.ts` — The function returns true for sent or overdue, unchanged by this design.)
  - headroom: matches R3-AC3 exactly; paid and draft invoices contribute nothing
- **Rounding residue at the auto-paid boundary** — `residue = |rawBalance − invoiceBalance(inv)|; the flip fires on Math.round(rawBalance * 100) === 0` = ≤ $0.005 per invoice, and 0 at the flip
  - raw total of a 3 × 0.10 invoice = 0.30000000000000004 (`server/amounts/total.ts` — invoiceTotal() is a plain reduce of quantity × unitPrice over floats, which produces this residue for 3 × 0.10.)
  - raw balance after three 0.10 payments = 2.78e-17 (`server/invoices/store.ts` — lines is the array invoiceTotal sums, the figure those payments are subtracted from.)
  - headroom: float noise can never keep a fully paid invoice open on status
