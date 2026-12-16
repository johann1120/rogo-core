# Plan: Invoice exports and refund audit

Rogo: ledgerly · Ledgerly · ledgerly-web · local
Rogo format: 2

> **SOLID requirements:** every phase of this plan is built and reviewed against these.
> - **S** — one reason to change per module.

## Progress

- [ ] P1 Add the export table
- [ ] P2 Export from the list
- [ ] P3 Audit each refund
- [ ] P4 One money formatter

## Goal

Operators export invoices and audit refunds.

## Rogo grid

| Phase | Work item | Functional area | Depends on | Override |
|---|---|---|---|---|
| P1 | W1 Export invoices as CSV | invoicing | | |
| P2 | W1 Export invoices as CSV | invoicing | | |
| P3 | W2 Refunds leave no audit line | refunds | W1 — the audit line names the export batch | |
| P4 | W3 Two money formatters | invoicing | TD-7 — the old formatter is retired there first | |

Grid check: chk_0001 · sha256:0000 · 2026-11-20 · clean

## Product area A1 — Billing exports

Area: 5b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6
Parent: none

## Product area A2 — Refund audit

Area: new
Parent: A1

Every refund leaves an audit line an auditor can follow. Risk: the audit table grows with refunds.

## Work item W1 — Export invoices as CSV

Kind: request
Type: Feature
Product areas: A1, A2, A1
Functional areas: invoicing

### What's needed

An operator exports the invoices of a month as one CSV file.

Goal of the plan: operators export invoices and audit refunds.

### Why it matters

Accounting asks for the month's invoices every month.

### Done when

- AC1 The export table holds one row per invoice line.
- AC2 The invoice list has an Export button that downloads the month's CSV.

### Phase P1 — Add the export table

Covers: AC1

The export reads from its own table, filled when an invoice is issued.

1. Add the `invoice_exports` table.
2. Fill it in the issue path.

> **Run rules:** use agents smart — do not overdo it.

### Phase P2 — Export from the list

Covers: AC2

1. Add the Export button.
2. Stream the CSV.

## Work item W3 — Two money formatters

Kind: tech_debt
Category: Code
Product areas: 5b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6
Functional areas: invoicing

### What it is

Invoices and reports format money with different helpers.

### What it costs

Every currency fix is made twice.

### Done when

- AC1 One formatter formats money everywhere.

### Phase P4 — One money formatter

Covers: AC1

1. Move the reports to the invoice formatter.
2. Delete the old one.

## Work item W2 — Refunds leave no audit line

Kind: bug
Severity: High
Environment: Production, eu-west
Product areas: A2
Functional areas: refunds, invoicing

### What happened

A refund issued from the admin leaves no audit line.

### What should happen

Every refund writes one audit line.

### Done when

- AC1 The audit line names the refund, who issued it and the export batch
  it was exported in.

### Phase P3 — Audit each refund

Covers: AC1

1. Write the audit line in the refund path.
2. Name the export batch.

## Notes

Not a Rogo section: free text the digest leaves out.
