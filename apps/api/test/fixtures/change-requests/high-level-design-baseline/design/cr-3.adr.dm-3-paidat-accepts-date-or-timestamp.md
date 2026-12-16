---
id: dm-3-paidat-accepts-date-or-timestamp
crNumber: 3
title: paidAt accepts a date or a timestamp and is stored as ISO
status: proposed
reversibility: two_way
supersedes: []
supersededBy: null
areas: [getting-paid, invoicing]
tags: [api-contract]
date: 2026-10-11
---

# paidAt accepts a date or a timestamp and is stored as ISO

## Context

Intake question fr2: the request fixes the field name and the default (now) but not the wire shape. Every other date on the record is an ISO timestamp (data/seed.json:31-32), the web's date input yields YYYY-MM-DD, and src/invoices/raising/NewInvoicePage.tsx:34 already converts one with new Date(value).toISOString().

## Decision

The endpoint accepts any string Date.parse can read — a YYYY-MM-DD date or a full ISO timestamp — and stores new Date(value).toISOString(). An omitted or empty paidAt defaults to now. A non-string or an unparseable string is a 400 with an actionable lowercase sentence.

## Consequences

The form's date input and an API client's timestamp both work, and the stored shape matches issuedAt/dueAt so the detail page keeps displaying dates with slice(0, 10). A date-only value lands at UTC midnight, which is the same calendar day the person typed. Cost: the API is permissive about formats, so each acceptance needs its own case (D6).
