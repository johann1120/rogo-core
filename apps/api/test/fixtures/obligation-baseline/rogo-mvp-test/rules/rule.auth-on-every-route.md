---
id: rule.auth-on-every-route
title: Every data route requires the bearer token
description: All /api routes except health and login pass through requireAuth.
kind: rule
status: active
concerns: [security, authn-authz, api-contract]
activities:
  designer: >
    Any new endpoint is designed behind requireAuth. If a design needs an
    unauthenticated route, name it and say why in the risks.
  coder: >
    Register every new /api route with the requireAuth middleware from
    server/auth/auth.ts, as the existing routes in each area's routes.ts do.
    Add a test that the route returns 401 without a token.
  reviewer: >
    Reject the change if a new or changed /api route other than /api/health and
    /api/auth/login is registered without requireAuth. Cite the route line.
severity: blocking
modality: must
evidence: cite_file
paths: [server]
remedy: Add requireAuth as the second argument of the route registration.
denyHint: A data route is reachable without a bearer token; cite the route in its routes.ts.
examples:
  good: [server/invoices/routes.ts, server/auth/auth.test.ts]
---

## Statement

Every `/api` route other than `/api/health` and `/api/auth/login` is registered
with the `requireAuth` middleware from `server/auth/auth.ts`.

## Why

`requireAuth` is the only thing between the network and the invoice data. The
token is a placeholder (see README, Known limitations), which is exactly why
the gate has to be uniform: when real auth lands it replaces one middleware,
not a hunt through the routes. The test "rejects requests without a token" in
`server/auth/auth.test.ts` pins the behaviour for the invoice list; new routes
get the same test in their own area.

## Examples

### Do

```ts
router.get("/api/invoices", requireAuth, (req, res) => { ... });
```

### Don't

```ts
router.get("/api/invoices/export", (req, res) => { ... });
```
