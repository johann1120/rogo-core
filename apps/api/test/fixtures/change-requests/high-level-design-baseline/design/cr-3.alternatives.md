# Alternatives — CR-3 Record a payment against an invoice

## Do nothing

**alt-do-nothing — Leave manual Mark paid alone**

- No payments concept: the person presses Mark paid on the detail page when the money arrives, as StatusActions.tsx already offers.
- The invoice keeps one status and no amounts collected, and the dashboard keeps summing invoiceTotal() over sent and overdue.
- Partial payments stay invisible: either the invoice is paid or it still shows its whole total as outstanding.
- The person records what they actually received in the invoice notes field, which the PATCH route already edits.

- pro: Zero new stored shape, so no one-way door and no backwards-compatibility obligation.
- pro: No new endpoint, no new web component and no new test surface.
- pro: The dashboard's meaning stays exactly what its label says today.
- con: Part-payment is the case the request exists for, and this leaves it with nowhere to go.
- con: Notes text is the only record of money received, so no amount can be summed or audited.
- con: Nothing can move an invoice to paid on the evidence of payments, so outstanding stays wrong until the person remembers to click.

Why rejected:

- R1 to R3 ask for a payment list, a derived balance and a form; nothing here delivers them.
- The absence of a payment record is the defect, not a cost this design was trying to avoid.


## Alternatives considered

**alt-sibling-collection — Payments as a top-level collection in the db**

- Db gains a payments array beside clients and invoices, each row carrying an invoiceId foreign key.
- server/invoices/store.ts reads and writes it, or a new server/payments folder with its own policy.yaml owns that record.
- The detail read filters the collection by invoiceId to project payments, and the dashboard filters it to subtract what has come in.
- addPayment() pushes onto that array, so the Invoice record and its web mirror stay exactly as they are.

- pro: The invoice record's stored shape is untouched, so a pre-change db.json is genuinely unchanged.
- pro: A payment gets its own id and can later be edited, voided or refunded without restructuring anything.
- pro: Reporting across all payments needs no walk of every invoice.
- con: A larger stored-shape change: a new top-level key every existing reader must tolerate being absent, which is the same compatibility problem moved one level up.
- con: Every balance read, the guard and the dashboard now join two collections instead of reading one record, in a repo with no query layer.
- con: It adds a folder and a functional area to a code map the request did not ask to grow.

Why rejected:

- The request states the invoice carries payments[], and an invoice is one JSON record here — filtering a sibling array per read costs more than the optional field it avoids.
- It does not dodge the one-way door: a new top-level key is at least as much of a stored shape as a nested optional one.
- The new folder would need its own area in the map, and nothing there claims payments today.

**alt-stored-balance — Store the balance on the invoice**

- Invoice gains payments plus a stored balance number, written by the store on every mutation.
- addPayment() appends the payment and sets balance to total minus amount in one persist(); the dashboard sums the stored balance directly.
- The detail read stops computing anything and returns what is stored, the way it returns status and dueAt.
- A guard in the store rejects an amount that would drive the stored balance below zero.

- pro: Reads get cheaper and dumber: the dashboard's outstanding sum is one reduce with no recomputation.
- pro: The number shown at write time is the number stored, so no two code paths can disagree afterwards.
- pro: A later list endpoint could show balance without touching every invoice's lines.
- con: std.api-conventions forbids the store holding a computed field, and every other money figure here is derived at the edge.
- con: Invoices written before the change have no balance, so a backfill becomes part of a change whose whole compatibility story was absent-means-none.
- con: Any later change to line items or totals silently invalidates the stored figure, and nothing recomputes it.

Why rejected:

- It trades a two-line helper for a migration and a denormalised field that can drift from its own lines.
- The rounding rule it saves still has to live in exactly one place, so the saved complexity is nominal.

**alt-route-side-mutation — Assemble the payments array in the route and PATCH it**

- No new store function: the route calls getInvoice(), builds a new array from the record plus the payment, and passes it to updateInvoice().
- The status flip is a second updateInvoice() call when the new balance is zero, or the same patch with both fields set.
- The existing 404 and Object.assign behaviour in updateInvoice() does the record writing.
- The web and the tests see the same responses as the chosen design.

- pro: Fewest new symbols in the repo: one route, no store export, no signature to document.
- pro: The PATCH route's shape is already familiar, so the diff reads like a sibling of it.
- pro: Nothing changes in server/invoices/store.ts beyond the type.
- con: arch.layering puts every write of a record in its area's store, so a route assembling a stored array is a rejected pattern, not a shortcut.
- con: Two updateInvoice() calls means two whole-file writes for one logical payment, and the second can fail leaving a paid invoice with a balance.
- con: Passing payments through a Partial patch makes the field droppable by whatever route reuses updateInvoice() next — the coupling the triage named.

Why rejected:

- It moves the record's invariant out of the only function allowed to write the record.
- It buys nothing the single store mutation does not already provide, and costs a second persist on the flip path.

**alt-web-computed-balance — Send payments only and let the web compute the balance**

- The detail response carries payments but no balance; src/invoices/api.ts or the page computes total minus the sum, rounding locally.
- The over-payment guard moves into the form, which compares what was typed against the locally computed balance, and the server re-checks.
- The dashboard keeps summing invoiceTotal() server-side, since the list endpoint carries no payments to subtract.
- Rounding then exists twice: once in TypeScript for the browser, once in the store's guard.

- pro: The API response gains one field instead of two, and the list endpoint needs nothing.
- pro: The form can reject a bad amount before any round trip, so the person sees it sooner.
- pro: Fewer server-side helpers: no amounts/balance.ts and no new import from the dashboard.
- con: R1-AC2 and R2-AC9 become unenforceable: a client-side guard is advice, and a stored balance could still go negative.
- con: R3's dashboard change is server-side work regardless, so the summing logic exists twice by necessity rather than once.
- con: Two rounding implementations drift the first time someone touches one of them, which is what D1 exists to prevent.

Why rejected:

- The request asks for the balance as a property of the invoice, and only the server can be the authority on whether a payment exceeds what is left.
- R3's dashboard change means the derivation is server-side anyway, so the read should hand out the same number.
