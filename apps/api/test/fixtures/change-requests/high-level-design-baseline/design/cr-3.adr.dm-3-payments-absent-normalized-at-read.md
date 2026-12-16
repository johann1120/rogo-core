---
id: dm-3-payments-absent-normalized-at-read
crNumber: 3
title: "Absent payments are normalised at the read edge, not in load()"
status: proposed
reversibility: two_way
supersedes: []
supersededBy: null
areas: [keeping-your-data, invoicing]
tags: [backwards-compat, api-contract, persistence]
date: 2026-10-11
---

# Absent payments are normalised at the read edge, not in load()

## Context

MC1: a live data/db.json holds invoices with no payments key, and persist() rewrites the whole file with no version field and no migration (server/store/db.ts:30-35, ref.known-limitations). R1-AC3 requires such a record to load and read as fully unpaid. Web code would otherwise have to handle payments being undefined on every render.

## Decision

load() and persist() stay untouched. The stored payments key is optional and is created only by addPayment(). Every read projection spreads the record and sets payments: inv.payments ?? [] plus the computed balance, so the wire always carries an array; balance is never written back to the record.

## Consequences

Pre-change files load and read as fully unpaid with balance equal to total, and saving an invoice that never got a payment cannot add the key. The web mirror types payments and balance as optional because the list endpoint keeps its old projection, so only the detail read and the 201 body carry them. The cost: reads spread an array per invoice, which is noise at this scale.
