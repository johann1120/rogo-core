# Design — CR-3 Record a payment against an invoice

## Context

- An invoice record is id, number, clientId, status, issuedAt, dueAt, lines and optional notes — nothing about money collected (server/invoices/store.ts:9-18), and no payments concept exists anywhere under server/ or src/.
- Persistence is one JSON file rewritten whole by persist(), with no version field and no migration (server/store/db.ts:30-35), so an already-running data/db.json holds invoices that have no payments key at all.
- Computed fields are added at the read edge today: GET /api/invoices/:id spreads the stored record plus total and the embedded client (server/invoices/routes.ts:25), while invoiceTotal() sums lines as floats (server/amounts/total.ts:6).
- The dashboard's outstanding figure adds invoiceTotal() over the isOutstanding() statuses (server/dashboard/routes.ts:16), and server/dashboard/dashboard.test.ts:19 asserts that sum exactly.
- The getting-paid router holds only PATCH /api/invoices/:id, which passes status and notes into updateInvoice() and accepts any transition (server/invoices/getting-paid/routes.ts:9-14).
- The detail page renders client, dates, notes and the line-item table with a total row (src/invoices/InvoiceDetailPage.tsx:44-71) and owns reload(), which re-reads the invoice through src/invoices/api.ts.
- server/errors/http.ts is the one place failures are worded — badRequest, unauthorized, notFound — and there is no 409 helper yet.
- Blocking rules frame the change: requireAuth on every new route, a named Supertest case beside the route, no new dependencies, fictional fixtures, and a status vocabulary that lives in four places.

## Goals

- An invoice carries an append-only payments list that a pre-change data/db.json can load unchanged
- One endpoint records a payment, refuses bad amounts and draft invoices, and moves the invoice to paid at a zero balance
- The dashboard's outstanding number is what is still owed, not what was billed
- A person can read payments and record one on the invoice detail page, and a failed save costs them nothing they typed
- Every new behaviour is named by a test case that npm test runs

## Non-goals

- Deleting, editing or voiding a recorded payment
- Storing balance on the record or changing invoiceTotal() and its exact-total tests
- Changing PATCH /api/invoices/:id or adding a general status-transition guard (paid back to draft stays possible)
- Flipping sent invoices to overdue on the due date
- Payments or balance on the invoice list endpoint, or new columns on InvoicesPage
- New dependencies, README or CI changes, and seed payments in data/seed.json

## Approach

- The Invoice record gains an optional payments array of { id, amount, paidAt, note? }; balance stays off the record and is computed on every read by invoiceBalance() in server/amounts/balance.ts.
- One new endpoint, POST /api/invoices/:id/payments, sits in the getting-paid router beside the PATCH it mirrors and behind requireAuth: it validates, then calls one store mutation that appends the payment, flips the status at a zero balance and persists once.
- GET /api/invoices/:id gains payments and balance in its projection; the list read keeps its current shape and carries neither.
- The dashboard's outstanding figure becomes the sum of invoiceBalance() over the same sent-and-overdue set, so isOutstanding() and the four-place status vocabulary are untouched.
- On the web, a RecordPaymentForm component under src/invoices/getting-paid/ posts through that folder's api.ts, and the detail page lists payments and the balance, refreshing through its existing reload().
- Every behaviour gets a named case in server/invoices/getting-paid/getting-paid.test.ts: R4's four, the 401 the auth rule demands, and the rounding, format and backwards-compatibility cases these decisions oblige.

Payments become part of the invoice the record already is. `Invoice` gains `payments?: Payment[]` where a `Payment` is `{ id, amount, paidAt, note? }`, the id assigned server-side by `newId("pay")`. Nothing computed is stored: the balance is `invoiceTotal(inv)` minus the sum of the payment amounts, rounded to cents, produced by one helper so the four readers — the detail read, the payment endpoint's guard, the auto-paid check and the dashboard sum — see the same number. `invoiceTotal()` and the tests that assert its exact totals are not touched, which keeps the repo's float limitation exactly where it is today.

Backwards compatibility is a property of where absence is handled, not of a migration. `load()` and `persist()` stay untouched, the stored key is created only by the payment mutation, and every read projects `payments: inv.payments ?? []` alongside `balance`. A pre-change `data/db.json` therefore loads, reads as fully unpaid with `balance == total`, and cannot gain the key by being saved for any other reason. Two tests pin that pair of promises.

The endpoint is the only new public surface. The route reads `{ amount, paidAt?, note? }` and nothing else, so a client cannot send its own id or a whole payments array. Order is fixed: `requireAuth`, then 404 for an unknown invoice, then input validation (amount a finite number above 0, paidAt parseable, amount no greater than the remaining balance), then the draft refusal as a 409 from a new `conflict()` helper, then the mutation. Both comparisons happen in integer cents — `Math.round(x * 100)` — which is what makes the invariant and the flip survive a `3 × 0.10` invoice whose raw total is 0.30000000000000004: the residue under half a cent closes the invoice instead of leaving it at 2.78e-17 unpaid, and no over-payment slips past the guard.

One store mutation does the work: `addPayment(id, payment)` pushes, applies the paid flip, calls `persist()` once and returns the record. `updateInvoice()` and the PATCH route are unchanged, and because that route only ever passes `status` and `notes`, the payments array cannot be dropped through the shared `Object.assign` path — a claim that carries a test rather than an assumption.

On the web, the money story stays at the read edge too: `src/invoices/api.ts` mirrors the record change and adds the two computed fields, `src/invoices/getting-paid/api.ts` gains `recordPayment()` over the shared `request()`, and a new `RecordPaymentForm.tsx` owns its three inputs locally, shows the server's sentence through `<ErrorText>` without clearing what was typed, and calls the page's `reload()` on success. Existing `card`, `table`, `label` and `.error` classes cover the layout, so `src/ui/styles.css` does not change and no badge styling is disturbed. No new folder appears, so no new `_rogo/policy.yaml` is owed and `server/app.ts` needs no new mount — `gettingPaidRoutes()` is already wired.

**Recording one payment**

```mermaid
sequenceDiagram
    participant F as RecordPaymentForm (src/invoices/getting-paid/)
    participant R as POST /api/invoices/:id/payments (getting-paid/routes.ts)
    participant B as server/amounts/balance.ts
    participant S as addPayment() in server/invoices/store.ts
    participant D as server/store/db.ts persist()
    F->>R: { amount, paidAt?, note? } + bearer token
    R->>R: requireAuth -> 401 unauthorized(res)
    R->>S: getInvoice(id) -> 404 notFound(res)
    R->>R: amount > 0 and paidAt parses -> 400
    R->>B: invoiceBalance(inv)
    R->>R: cents(amount) > cents(balance) -> 400
    R->>R: status is draft -> 409 conflict(res, msg)
    R->>S: addPayment(id, { amount, paidAt, note })
    S->>S: push newId(pay) payment
    S->>B: invoiceBalance(updated)
    S->>S: status = paid when cents(balance) === 0
    S->>D: persist() once
    S-->>R: updated Invoice
    R-->>F: 201 { ...stored, payments, total, balance, client }
    F->>F: onChanged() -> reload() -> GET /api/invoices/:id
```

## Components

- **Invoice.payments on the stored record** (modified)
  - Gains an optional payments array whose entries are { id, amount, paidAt, note? }, so an invoice that has never been paid keeps the record shape it has today.
  - Keeps every computed field off the record: balance is never a property of the stored Invoice.
  - Is the server half of the type pair that must change in one commit with src/invoices/api.ts.
  - satisfies: R1, D5, R5
  - area: `invoicing`, `keeping-your-data`
  - `server/invoices/store.ts:9` — The Invoice interface today holds id, number, clientId, status, issuedAt, dueAt, lines and optional notes, with no payments field.
  - `server/store/db.ts:30` — The comment above persist() states that rewriting the whole file is why a stored-shape change is a one-way door.
  - `data/seed.json:39` — inv_1002 is a stored invoice with no payments key, the shape that must keep loading and read as fully unpaid.
- **Payment type in the web mirror** (modified)
  - Adds a Payment interface and an optional payments field to the web Invoice, matching the server record in the same change.
  - Adds the computed balance as an optional field, because only the detail read and the 201 body carry it — the list projection does not.
  - Stays a duplicated wire type: nothing under src/ imports from server/.
  - satisfies: R1
  - area: `invoicing`
  - `src/invoices/api.ts:4` — The file comment states it mirrors Invoice and InvoiceLine from server/invoices/store.ts plus the fields the API computes at the edge.
  - `src/invoices/api.ts:12` — The web Invoice already carries the stored fields plus the computed total and an optional client, so balance joins the same pattern.
- **invoiceBalance() in server/amounts/** (new)
  - Exports paymentTotal(inv), summing the payment amounts with the payments key read as possibly absent.
  - Exports invoiceBalance(inv) as invoiceTotal(inv) minus paymentTotal(inv), rounded to two decimals via Math.round(x * 100) / 100.
  - Is the single definition of the balance that the detail read, the payment endpoint, the auto-paid check and the dashboard all call.
  - Leaves invoiceTotal() and its exact-total assertions alone.
  - satisfies: R1, D1, D2
  - area: `amounts`
  - `server/amounts/total.ts:1` — The existing amounts module imports the Invoice type only and sums lines as floats, the pattern balance.ts follows to avoid a runtime cycle with the store.
  - `server/dashboard/routes.ts:16` — The dashboard adds invoiceTotal(inv) per outstanding invoice, the call site that becomes invoiceBalance(inv).
- **addPayment() store mutation** (new)
  - Finds the invoice by id, returning undefined when there is none, so the route can answer 404 before touching anything.
  - Appends the payment with an id from newId("pay") and a paidAt the route already normalised.
  - Sets status to paid in the same mutation when the balance after appending rounds to zero cents, and only then.
  - Calls persist() exactly once, after both the append and the status flip.
  - Is the only writer of the payments array; updateInvoice() keeps its current signature and body.
  - satisfies: R2, D2, D4
  - area: `invoicing`, `getting-paid`
  - `server/invoices/store.ts:35` — updateInvoice() Object.assigns a Partial<Invoice> onto the found record and persists, the shared path the new mutation avoids so payments cannot be clobbered.
  - `server/store/db.ts:42` — newId(prefix) is the repo's only id generator, producing opaque prefixed strings.
- **POST /api/invoices/:id/payments** (new)
  - Registers on the existing getting-paid Router behind requireAuth, beside the PATCH it mirrors, so server/app.ts gains no new mount.
  - Reads only amount, paidAt and note from req.body ?? {}, ignoring any client-supplied id or payments array.
  - Validates in order: 404 unknown invoice, 400 amount not a finite number above 0, 400 paidAt not parseable, 400 amount above the remaining balance in integer cents, 409 draft.
  - Normalises an omitted or empty paidAt to now and an accepted date or timestamp to an ISO string.
  - Calls addPayment() once and responds 201 with the full read shape: stored fields, payments, total, balance and the embedded client.
  - satisfies: R2, D6, R5
  - area: `getting-paid`
  - `server/invoices/getting-paid/routes.ts:9` — The PATCH route in this file is registered with requireAuth and builds a Partial<Invoice> from status and notes, the shape the new POST follows.
  - `server/auth/auth.ts:12` — requireAuth is the middleware that compares the bearer header and answers unauthorized() when it does not match.
  - `server/app.ts:23` — gettingPaidRoutes() is already mounted after the invoice readers, so the new POST is reachable without wiring changes.
- **Single-invoice read gains payments and balance** (modified)
  - Projects payments: inv.payments ?? [] and balance: invoiceBalance(inv) onto the detail response beside the existing total and client.
  - Answers a read of an invoice stored without the payments key with an empty array and a balance equal to total.
  - Leaves GET /api/invoices and its projection unchanged, so the list still returns stored fields plus total only.
  - satisfies: R1, R2, D5
  - area: `invoicing`
  - `server/invoices/routes.ts:25` — The detail read already spreads the record and adds total via invoiceTotal() plus the embedded client at the edge.
  - `server/invoices/routes.ts:16` — The list read maps each invoice to the spread record plus total; this design leaves that line untouched.
- **conflict() 409 helper** (new)
  - Adds conflict(res, message) to server/errors/http.ts, answering 409 with the same { error: "<lowercase sentence>" } body as the other helpers.
  - Keeps the wording of the draft refusal in the one file that decides how failures are spoken.
  - satisfies: R2
  - area: `when-something-goes-wrong`
  - `server/errors/http.ts:6` — badRequest, unauthorized and notFound each set a 4xx status and a JSON { error } body; conflict() follows the same two-line shape.
- **Dashboard outstanding sums balances** (modified)
  - Adds invoiceBalance(inv) instead of invoiceTotal(inv) while accumulating outstanding over the same isOutstanding() set.
  - Leaves isOutstanding(), the status vocabulary and the response fields unchanged, so the "Outstanding (sent + overdue)" label still describes what it computes.
  - Keeps count and byStatus exactly as they are.
  - satisfies: R3, D1
  - area: `dashboard`
  - `server/dashboard/routes.ts:16` — The loop adds invoiceTotal(inv) for each outstanding invoice, the single expression this change replaces.
  - `server/invoices/getting-paid/outstanding.ts:7` — isOutstanding() returns true for sent or overdue and stays as it is, per the status-vocabulary rule.
  - `src/dashboard/DashboardPage.tsx:28` — The stat is labelled "Outstanding (sent + overdue)", which remains accurate once the sum is over balances.
- **recordPayment() web API call** (modified)
  - Adds recordPayment(id, { amount, paidAt?, note? }) to the getting-paid area's api.ts, returning the typed Invoice.
  - Posts through the shared request(), so the bearer header, JSON encoding and 401 redirect stay in one place.
  - Turns a non-2xx response into the Error whose message is the server's { error } sentence.
  - satisfies: R3
  - area: `getting-paid`
  - `src/invoices/getting-paid/api.ts:4` — setInvoiceStatus in this file already calls request() with a method and JSON body and types the Invoice it gets back.
  - `src/errors/errorFromResponse.ts:4` — A failed response becomes an Error carrying the server's error field, which is the text the form must show.
- **RecordPaymentForm component** (new)
  - Lives in src/invoices/getting-paid/ beside StatusActions and takes the invoice plus an onChanged callback from the detail page.
  - Keeps amount, date and note in local useState and never clears them when the save fails, so a retry costs nothing typed.
  - Renders the failure through <ErrorText error={...} /> above the submit button, using the existing .error class.
  - Calls recordPayment() then onChanged() on success, letting the page's reload() refresh balance, status and the payments list from the server.
  - Disables its submit button while a request is in flight, and renders nothing for a draft invoice.
  - satisfies: R3
  - area: `getting-paid`, `when-something-goes-wrong`
  - `src/invoices/getting-paid/StatusActions.tsx:6` — The existing component in this folder takes an invoice and an onChanged callback and awaits its api call before reloading, the pattern this form follows.
  - `src/invoices/raising/NewInvoicePage.tsx:39` — The existing form catches a failed save, calls setError(String(err)) and leaves its typed fields untouched, rendering through ErrorText.
  - `src/ui/styles.css:35` — label, input, .card, table and .error already exist, so the form needs no new styling.
- **InvoiceDetailPage payments and balance** (modified)
  - Renders a Payments card listing each payment's money(amount), paidAt.slice(0, 10) and note when present, with an empty-state row when there are none.
  - Adds a Balance row under the total row, shown through money(), read from the invoice the page already holds.
  - Mounts RecordPaymentForm under the payments card and passes the page's existing reload() as onChanged.
  - Keeps loading, error and money rendering on the paths the page already uses.
  - satisfies: R3
  - area: `invoicing`
  - `src/invoices/InvoiceDetailPage.tsx:13` — The page already owns reload(), which re-reads the invoice through getInvoice() and sets state — the callback the form needs.
  - `src/invoices/InvoiceDetailPage.tsx:67` — The line-item table ends in a total row rendered with money(invoice.total), where the balance row joins.
- **getting-paid API test cases** (modified)
  - Gains the four named cases R4 requires: 201 happy path on inv_1002, 400 over-payment, 409 draft on inv_1004, and the auto-transition to paid at a zero balance.
  - Gains the 401-without-token and 404-unknown-id cases the auth and api-convention rules demand for a new route.
  - Gains the cases the decisions oblige: paidAt in both accepted formats and an unparseable one, the 3 × 0.10 invoice paid in three payments, a one-cent over-payment, a payment surviving a later status PATCH, and a record with no payments key reading as fully unpaid.
  - Keeps each case built through createApp() with resetForTests() in beforeEach, so nothing touches data/db.json.
  - Builds the float case in-test — POST /api/invoices then a status PATCH to sent — rather than adding a seed row.
  - satisfies: R4, D3, D4, D5, D6
  - area: `getting-paid`
  - `server/invoices/getting-paid/getting-paid.test.ts:14` — The file holds two PATCH cases built on createApp() with the DEMO_TOKEN header and resetForTests(), the harness every new case reuses.
  - `server/dashboard/dashboard.test.ts:19` — The dashboard case asserts the exact outstanding sum, the test this change updates to a sum of balances.

## Map proposal

None — every component lands in a declared area.

## Interface changes

- **POST /api/invoices/:id/payments** — New. Body { amount, paidAt?, note? }. 201 with the full read shape: stored fields plus payments, total, balance and the embedded client. 401 without a token; 404 unknown id; 400 for a non-numeric or non-positive amount, an amount above the remaining balance, or an unparseable paidAt; 409 for a draft invoice.
  - `server/invoices/getting-paid/routes.ts:9` — The route joins the PATCH in this file, which is registered with requireAuth and answers notFound() for an unknown id.
  - `server/errors/http.ts:14` — notFound shows the { error } body shape every failure case above follows.
- **GET /api/invoices/:id** — Response gains payments (an array, empty when the stored record has no key) and balance (a cents-rounded number). Stored fields, total and the embedded client are unchanged, and the status union is unchanged.
  - `server/invoices/routes.ts:25` — The projection line that spreads the record and adds total and client is where payments and balance join.
- **GET /api/invoices** — Unchanged by design: no payments, no balance, the same spread-record-plus-total mapping, so InvoicesPage needs nothing.
  - `server/invoices/routes.ts:16` — The list maps each invoice to the spread record plus total, and this change does not touch that expression.
- **PATCH /api/invoices/:id** — Unchanged. It still accepts any status value and copies only status and notes, which is why it can neither write nor erase payments; no transition guard is added behind the payment flip.
  - `server/invoices/getting-paid/routes.ts:11` — The route builds a Partial<Invoice> from status and notes only, and a comment notes that any transition is accepted.
- **GET /api/summary** — Response fields unchanged; the outstanding number is now the sum of balances over sent and overdue invoices instead of the sum of their totals.
  - `server/dashboard/routes.ts:18` — The route responds with count, byStatus and outstanding, the same three fields this change recomputes.
- **recordPayment() in src/invoices/getting-paid/api.ts** — New exported function posting to /api/invoices/:id/payments with a JSON body and a typed Invoice return, calling the shared request().
  - `src/invoices/getting-paid/api.ts:4` — setInvoiceStatus in the same file is the exact shape this addition copies: request() with a method, a JSON body and an Invoice return type.

## Data model changes

- **Invoice.payments?: Payment[]** — Optional array on the stored record, entries { id: string; amount: number; paidAt: string; note?: string }. Absent means no payments; only addPayment() creates the key. balance is not a stored field.
  - `server/invoices/store.ts:9` — The Invoice interface is the record's whole stored shape and gains the optional field here.
  - `server/store/db.ts:22` — load() JSON.parses data/db.json straight into Db, so a record without the new key must read as valid and unpaid.
- **Persisted files written before the change** — No migration and no backfill: an existing data/db.json keeps its invoices key-free until one receives a payment, and a save caused by any other mutation does not add the key.
  - `server/store/db.ts:33` — persist() writes the in-memory object as it stands, so nothing rewrites a record's fields and an absent key stays absent.
- **Web mirror fields** — src/invoices/api.ts gains interface Payment and, on Invoice, payments?: Payment[] and balance?: number alongside the existing total and optional client.
  - `src/invoices/api.ts:12` — The web Invoice duplicates the server record plus edge-computed fields, which is where the optional payments and balance belong.
- **data/seed.json** — Unchanged. Every test row is built in-test or already exists (inv_1002 sent, inv_1004 draft), so no fixture with a real-looking identity is added.
  - `data/seed.json:63` — inv_1004 is the draft row the 409 case uses, and the seed's emails all sit on .example domains.

## Assumptions

- The 201 body is the full GET /api/invoices/:id read shape: stored fields, payments, total, balance and the embedded client.
  - asked nobody: Intake's fr1 (non-blocking): the detail page already reads invoice.total and invoice.client, so a thinner body would force a second request. (req §36)
- paidAt accepts a YYYY-MM-DD date or a full ISO timestamp, is stored as an ISO string, and an unparseable value is a 400.
  - asked nobody: Intake's fr2 (non-blocking): every other date on the record is an ISO timestamp in data/seed.json and the web already converts date inputs that way. (req §36)
- R4's four scenarios are a minimum: the 401-without-token case the blocking auth rule demands is in scope, as are the cases these decisions oblige.
  - asked nobody: Intake's fr3 (non-blocking); rule.api-change-has-test would reject the route without them anyway. (req §36)
- No invoice status is added, renamed or removed — paid is only newly reachable by an automatic path — so none of the four places that define the status set is in this change's file list.
  - asked nobody: The request names no new status and the four badge classes already exist in src/ui/styles.css. (req §36)
- A payment against an invoice whose balance is already 0 is a 400 for exceeding the remaining balance of 0, not a 409.
  - asked nobody: Intake settled that only draft is a state conflict, so a zero balance is an amount the guard rejects. (req §36)
- One server process serves the file, as today, so no locking or atomic write is introduced.
  - asked nobody: ref.known-limitations lists the absence of locking as deliberate and the request says nothing about concurrency. (req §36)

**Adopted by Rogo.** The design triage asked the requester these questions and marked them non-blocking. Rogo adopted the assumption stated with each, and this design proceeds on it:

- `fr1` Confirm the 201 body from POST /api/invoices/:id/payments is the full invoice read shape — stored fields, computed total and balance, embedded client — so the detail page can update in place.
  - adopted: Design proceeds on the full GET /api/invoices/:id shape, computed fields included, with the embedded client.
- `fr2` What shape should the API accept for paidAt — a date (YYYY-MM-DD) as the form sends, a full ISO timestamp, or both?
  - adopted: Both date and timestamp are accepted and stored as an ISO string, like issuedAt/dueAt; an invalid value is a 400.
- `fr3` Is R4's list of four test cases a minimum — is the 401-without-token case that rule.auth-on-every-route requires for every new route in scope?
  - adopted: R4 is a minimum list; the 401-without-token case is included in the named test set.
