---
id: rule.fixture-data-fictional
title: Seed and test data is fictional
description: Names, companies and emails in data/seed.json and the tests under server/ use invented values and .example domains.
kind: rule
status: active
concerns: [privacy, testing]
activities:
  coder: >
    When adding clients or invoices to data/seed.json or a test, invent the
    person and company and use an email under a .example domain, as the
    existing rows do.
  reviewer: >
    Reject the change if added fixture data carries a real-looking personal
    email or a real company. Cite the row.
severity: blocking
modality: must
evidence: cite_file
paths: [data, server]
remedy: Replace the value with an invented name and an @something.example address.
---

## Statement

Every person, company and email address in `data/seed.json` and in the
`*.test.ts` files under `server/` is invented, and every email uses a
`.example` domain.

## Why

The seed is committed and copied into every worktree and every PR on a public
test repository. The existing rows (`rosa@acmefreight.example`,
`ana@x.example`) set the pattern; keeping it means nothing here ever needs a
privacy review.
