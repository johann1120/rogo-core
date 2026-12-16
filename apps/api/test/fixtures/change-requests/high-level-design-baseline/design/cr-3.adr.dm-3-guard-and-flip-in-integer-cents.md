---
id: dm-3-guard-and-flip-in-integer-cents
crNumber: 3
title: Over-payment guard and auto-paid flip both compare integer cents
status: proposed
reversibility: two_way
supersedes: []
supersededBy: null
areas: [amounts, getting-paid]
tags: [rounding, status-vocabulary, invariants]
date: 2026-10-11
---

# Over-payment guard and auto-paid flip both compare integer cents

## Context

Triage question qd2: the flip can be defined as "rounded balance is 0", "sum of payments >= total" or "amount === balance". Money is float by design (ref.known-limitations) and a 3 × 0.10 line set sums to 0.30000000000000004, so subtracting three 0.10 payments leaves 2.78e-17 — an unrounded comparison would never say zero and R2's flip would be missed. R2-AC9 says a negative balance can never be persisted.

## Decision

Both checks work in integer cents, cents(x) = Math.round(x * 100). The route rejects with 400 when cents(amount) > cents(invoiceBalance(inv)). After the payment is appended, the status becomes paid when cents(the new invoiceBalance()) is 0. No epsilon and no raw float comparison anywhere.

## Consequences

The guard and the flip read the identical number the response shows, so a person is never told a balance they cannot pay to zero. Float residue under half a cent closes the invoice instead of leaving it at 2.78e-17. The trade: sub-cent inputs round for the comparison, so 0.001 reads as 0 and is rejected, and a payment that differs from the balance by less than half a cent is treated as exact.
