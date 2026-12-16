# Decisions — CR-3 Record a payment against an invoice

## One-way doors

None.

## Two-way doors

**dm-3-balance-helper-in-amounts — invoiceBalance() lives beside invoiceTotal() in server/amounts/**

- context: Triage question qd1: four readers need one number — the detail read, the payment endpoint's guard and 201 body, the dashboard's outstanding sum (server/dashboard/routes.ts:16 sums invoiceTotal today) and the auto-paid check. server/amounts/total.ts computes money from the Invoice type via a type-only import, and the amounts area's policy claims "how money on an invoice is computed". std.api-conventions forbids storing a computed field.
- decision: Add server/amounts/balance.ts exporting paymentTotal(inv) and invoiceBalance(inv) = Math.round((invoiceTotal(inv) − paymentTotal(inv)) * 100) / 100, reading payments as inv.payments ?? []. It imports the Invoice type only, as total.ts does. invoiceTotal() and its tests are not touched.
- consequences: One rounding rule in one place, so the balance a person is shown and the balance the guard compares cannot disagree. The amounts area owns money maths, so getting-paid and dashboard import server/amounts/ the way server/dashboard/routes.ts already does. The type-only import means no runtime cycle between invoices/store.ts and amounts/balance.ts. The cost is a second file in the amounts area for a five-line function.
- derived requirement **D1** (Four readers of one derived figure drift the moment one of them rounds differently, and R1-AC2 and R3-AC4 both depend on a single basis.)
  - Every balance reported to a client — the detail read, the payment endpoint's 201 body, the dashboard's outstanding sum and the auto-paid check — comes from invoiceBalance() in server/amounts/balance.ts.
  - No second module computes total minus payments anywhere under server/ or src/.

**dm-3-guard-and-flip-in-integer-cents — Over-payment guard and auto-paid flip both compare integer cents**

- context: Triage question qd2: the flip can be defined as "rounded balance is 0", "sum of payments >= total" or "amount === balance". Money is float by design (ref.known-limitations) and a 3 × 0.10 line set sums to 0.30000000000000004, so subtracting three 0.10 payments leaves 2.78e-17 — an unrounded comparison would never say zero and R2's flip would be missed. R2-AC9 says a negative balance can never be persisted.
- decision: Both checks work in integer cents, cents(x) = Math.round(x * 100). The route rejects with 400 when cents(amount) > cents(invoiceBalance(inv)). After the payment is appended, the status becomes paid when cents(the new invoiceBalance()) is 0. No epsilon and no raw float comparison anywhere.
- consequences: The guard and the flip read the identical number the response shows, so a person is never told a balance they cannot pay to zero. Float residue under half a cent closes the invoice instead of leaving it at 2.78e-17. The trade: sub-cent inputs round for the comparison, so 0.001 reads as 0 and is rejected, and a payment that differs from the balance by less than half a cent is treated as exact.
- derived requirement **D2**: The amount-vs-balance guard and the auto-paid check compare Math.round(x * 100) integers, never raw float differences and never an epsilon. (The invariant R2-AC9 and the flip in R2 both depend on a stated comparison basis; with floats unrounded this is the triage's named failure.)
- derived requirement **D3** (These are the cases raw float arithmetic gets wrong, and no seed row exercises them — the seed's totals are whole numbers.)
  - A test pays a 3 × 0.10 invoice (invoiceTotal() = 0.30000000000000004) in three 0.10 payments and asserts the balance reads 0.20 after the first and the status is paid after the third.
  - A test asserts a payment one cent above the remaining balance returns 400 and records no payment.

**dm-3-payments-absent-normalized-at-read — Absent payments are normalised at the read edge, not in load()**

- context: MC1: a live data/db.json holds invoices with no payments key, and persist() rewrites the whole file with no version field and no migration (server/store/db.ts:30-35, ref.known-limitations). R1-AC3 requires such a record to load and read as fully unpaid. Web code would otherwise have to handle payments being undefined on every render.
- decision: load() and persist() stay untouched. The stored payments key is optional and is created only by addPayment(). Every read projection spreads the record and sets payments: inv.payments ?? [] plus the computed balance, so the wire always carries an array; balance is never written back to the record.
- consequences: Pre-change files load and read as fully unpaid with balance equal to total, and saving an invoice that never got a payment cannot add the key. The web mirror types payments and balance as optional because the list endpoint keeps its old projection, so only the detail read and the 201 body carry them. The cost: reads spread an array per invoice, which is noise at this scale.
- derived requirement **D5** (R1-AC3 is an invariant over a file shape no current test touches; without a case the backwards-compatibility promise is unverified.)
  - A test reads an invoice whose stored record has no payments key and asserts the response carries payments as an empty array and balance equal to its total.
  - A test asserts that after an unrelated mutation of that invoice, the in-memory record from getInvoice() still has no own payments key.

**dm-3-add-payment-single-mutation — addPayment() is a store mutation; the route never edits the array**

- context: MC5: updateInvoice() Object.assigns a Partial<Invoice> and persists (server/invoices/store.ts:35-41), and it is the function the PATCH route already calls. If the route built the array and pushed it through updateInvoice, or persisted twice, the payments list could be dropped or written half-done. arch.layering says the area's store owns every read and write of its record and that each mutation calls persist().
- decision: Add addPayment(id, { amount, paidAt, note? }) to server/invoices/store.ts: find the invoice, push the payment with newId("pay"), apply the paid flip from invoiceBalance(), call persist() once, return the record (undefined when the id is unknown). The POST route calls it and never assembles the array; updateInvoice stays exactly as it is.
- consequences: One persist per recorded payment and one writer of the payments array. The PATCH route still passes only status and notes, so it cannot clobber payments — but that is a property of a shared Object.assign path, so it gets a test rather than an assumption. Cost: the store now imports the balance helper, which is fine because that import is type-erased in the helper's own direction.
- derived requirement **D4**: A test records a payment and then PATCHes the invoice's status, and asserts the payments array and the balance survive the PATCH unchanged. (updateInvoice's Object.assign path is the coupling risk the triage named; one case proves the shared mutation cannot drop the array.)

**dm-3-paidat-accepts-date-or-timestamp — paidAt accepts a date or a timestamp and is stored as ISO**

- context: Intake question fr2: the request fixes the field name and the default (now) but not the wire shape. Every other date on the record is an ISO timestamp (data/seed.json:31-32), the web's date input yields YYYY-MM-DD, and src/invoices/raising/NewInvoicePage.tsx:34 already converts one with new Date(value).toISOString().
- decision: The endpoint accepts any string Date.parse can read — a YYYY-MM-DD date or a full ISO timestamp — and stores new Date(value).toISOString(). An omitted or empty paidAt defaults to now. A non-string or an unparseable string is a 400 with an actionable lowercase sentence.
- consequences: The form's date input and an API client's timestamp both work, and the stored shape matches issuedAt/dueAt so the detail page keeps displaying dates with slice(0, 10). A date-only value lands at UTC midnight, which is the same calendar day the person typed. Cost: the API is permissive about formats, so each acceptance needs its own case (D6).
- derived requirement **D6** (rule.api-change-has-test covers what a route accepts and rejects, and neither format case is in R4's list of four.)
  - A test posts a YYYY-MM-DD paidAt and a full ISO paidAt and asserts both come back stored as ISO timestamp strings.
  - A test posts an unparseable paidAt and asserts 400 with an { error } body and that no payment was recorded.

**dm-3-record-payment-form-local-state — Record payment form keeps local state and re-reads on success**

- context: MC8: a failed save must show the server's sentence inline and keep the typed amount, date and note (std.web-conventions; src/invoices/raising/NewInvoicePage.tsx:39-41 shows the pattern). src/invoices/InvoiceDetailPage.tsx:13-16 already owns a reload() that re-reads the invoice through the area's api.ts.
- decision: A new src/invoices/getting-paid/RecordPaymentForm.tsx owns amount, date and note in local useState, posts through recordPayment() in that folder's api.ts, renders failures through <ErrorText> without clearing the fields, and calls the page's existing reload() on success instead of writing the 201 body into state. The form is not rendered for a draft invoice.
- consequences: Balance, the paid badge and the payments list all come from one read path, so they cannot disagree after a payment; the cost is one extra GET per recorded payment. Hiding the form for drafts is a convenience only — the server's 409 stays the control. A component owning its own fields means the page cannot prefill or reset it, which nothing asks for.
