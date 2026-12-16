---
id: checklist.pr-review
title: Before a change is called done
description: What the final reviewer walks before a Ledgerly change request is approved for merge.
kind: checklist
status: active
concerns: [process, testing, documentation]
activities:
  cr_reviewer: >
    Walk every item and report each as met or not met with the evidence. An
    unmet item under Tests or Dependencies is a rejection; the rest are
    findings for the operator.
  closer: Confirm the items were reported before closing.
severity: advisory
---

## Items

1. **Tests pass and cover every server change.** `npm test` passes, and every server behaviour
   change has a case naming it in the `*.test.ts` beside the route (rule.api-change-has-test).
2. **Types check and agree on both sides.** `npm run typecheck` passes, and `Client` / `Invoice`
   agree between `server/<area>/store.ts` and `src/<area>/api.ts`.
3. **Dependencies are unchanged.** `package.json` gained nothing (rule.no-new-dependencies).
4. **Auth guards every new API route.** Every new `/api` route has `requireAuth`
   (rule.auth-on-every-route).
5. **Code landed in its area's folder.** Code landed in the folder of the area the request named.
   - A new folder carries a `_rogo/policy.yaml`, or the design says why it stays unclaimed.
6. **Docs keep the known limitations current.** If the change removed or added a known
   limitation, the README's "Known limitations" list says so.
7. **The data file stays out; fixtures are fictional.** `data/db.json` is not in the diff; fixture
   rows are fictional.
8. **The diff stays in the named areas.** The diff touches only the areas the request named;
   anything else is called out.

## Why

The repo has no CI. This list is the gate, and the pipeline's own test runs
need it to be the same list every time.
