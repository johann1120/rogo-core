---
id: rule.api-change-has-test
title: An API behaviour change comes with a Supertest case
description: Every change to a route's behaviour adds or updates a case in the test file beside that route (server/<area>/<area>.test.ts).
kind: rule
status: active
concerns: [testing, reliability]
activities:
  planner: >
    Give every phase that touches server/ a test step in the same phase, not a
    later "add tests" phase.
  coder: >
    For each route you add or change, add or update a case in the *.test.ts
    file in the same folder (e.g. server/invoices/raising/raising.test.ts)
    that builds the app with createApp(), resets the store with
    resetForTests(), and asserts the status code and body. Run npm test before
    you finish.
  reviewer: >
    Reject the change if a routes.ts or store.ts under server/ changed
    behaviour and no *.test.ts in that folder gained or changed a matching
    case. Name the test.
  verifier: Run npm test and npm run typecheck; both have to pass.
severity: blocking
modality: must
evidence: name_test
paths: [server]
remedy: Add a case to the area's *.test.ts that exercises the new behaviour end to end through createApp().
denyHint: A server behaviour change has no test naming it in the area's *.test.ts.
examples:
  good: [server/invoices/raising/raising.test.ts]
---

## Statement

A change to what a route accepts, rejects or returns is accompanied by a test
case in the `*.test.ts` file beside it (`server/<area>/<area>.test.ts`) that
exercises it through `createApp()`.

## Why

The API suite is the only automated check in the repo, and it runs in memory:
`resetForTests()` reloads `data/seed.json` before each case, so no test reads
or writes `data/db.json`. A behaviour change without a case is invisible to
`npm test`, and this repo's whole job is to give a pipeline run a crisp pass or
fail. Tests sit next to the routes so a change and its test land in the same
functional area.

## Examples

### Do

```ts
it("rejects an invoice without lines", async () => {
  const res = await request(createApp()).post("/api/invoices").set(auth).send({ clientId: "cl_acme", lines: [] });
  expect(res.status).toBe(400);
});
```

### Don't

Changing the 400 message in `server/invoices/raising/routes.ts` and leaving
`server/invoices/raising/raising.test.ts` untouched.
