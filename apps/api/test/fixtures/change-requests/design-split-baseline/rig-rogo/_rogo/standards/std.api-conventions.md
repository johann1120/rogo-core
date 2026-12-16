---
id: std.api-conventions
title: HTTP API conventions
description: Status codes, error shape, validation order and response shapes used by every route under server/.
kind: standard
status: active
concerns: [api-contract, error-handling, conventions]
activities:
  detailed_design: >
    Specify each new endpoint as method, path, request body, success status and
    the 4xx cases, using the conventions below, in the detailed design's
    interface changes, and list the routes.ts of its area folder in its files.
  coder: >
    Follow the conventions for every route you add or change. Validate before
    you mutate, fail through the helpers in server/errors/http.ts, 201 on
    create.
  reviewer: >
    Point out deviations from the conventions with the route named. A wrong
    status code or an error body without an error field is a rejection; wording
    is a suggestion.
# Answered file by file: the high-level design names no routes unless they are the change.
excludeActivities: [solution_architect]
severity: advisory
paths: [server, src]
examples:
  good: [server/clients/routes.ts]
---

## Summary

Routes are thin: parse the body with `?? {}`, validate, call the store, respond
with JSON. Errors are `{ error: string }` with a 4xx status, produced by the
helpers in `server/errors/http.ts`. Creates return 201 with the created object.
Reads return the stored object plus computed fields.

## Conventions

1. Success: `200` with the object or array; `201` for `POST` that creates.
2. Failure: `badRequest(res, message)` for invalid input, `unauthorized(res)`
   for a missing or wrong token, `notFound(res)` for an unknown id. Body is
   always `{ error: "<lowercase sentence>" }`.
3. Validate all input before calling any store function. A route never persists
   a half-valid object.
4. Read `req.body ?? {}` and `req.query`; treat every field as `unknown` until
   checked. Query filters accept only strings.
5. Computed fields are added at the edge: `total` via `invoiceTotal()`
   (`server/amounts/total.ts`), `client` embedded on the single-invoice read.
   The store never stores a computed field.
6. Ids are opaque strings from `newId(prefix)` (`server/store/db.ts`); invoice
   numbers come from `nextInvoiceNumber()`
   (`server/invoices/raising/numbering.ts`). Clients never send either.
7. Routes live on an express `Router` in their area's `routes.ts`, mounted in
   `server/app.ts`. Every route change is mirrored in that area's
   `src/<area>/api.ts` with a typed return.

## Examples

```ts
router.post("/api/clients", requireAuth, (req, res) => {
  const { name, email, company } = req.body ?? {};
  if (!name || !email) {
    badRequest(res, "name and email are required");
    return;
  }
  res.status(201).json(addClient({ name, email, company: company ?? "" }));
});
```
