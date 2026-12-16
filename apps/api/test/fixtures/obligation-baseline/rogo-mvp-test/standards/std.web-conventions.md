---
id: std.web-conventions
title: Web app conventions
description: How pages, state, errors, loading and money are done in the React app under src/.
kind: standard
status: active
concerns: [ui, state, error-handling, accessibility, style, conventions]
activities:
  detailed_design: >
    List a new screen as a page in its area's folder under src/, its route in
    src/main.tsx and the functions of that area's api.ts it calls, in the
    detailed design's files.
  coder: >
    Follow these conventions in any file under src/. Reuse the classes in
    src/ui/styles.css; do not add a styling library or CSS-in-JS.
  reviewer: >
    Point out deviations with the file named. A page calling fetch directly or
    a form that loses typed input on a failed save is a rejection; class naming
    and layout are suggestions.
# Answered file by file: the high-level design names no files.
excludeActivities: [solution_architect]
severity: advisory
paths: [src]
examples:
  good: [src/invoices/raising/NewInvoicePage.tsx, src/invoices/InvoiceDetailPage.tsx]
---

## Summary

One page per file in its area's folder under `src/`
(`src/invoices/InvoicesPage.tsx`), named exports, hooks for state, the area's
`api.ts` for data, and the classes in `src/ui/styles.css` for looks. Errors
render through `<ErrorText>` (`src/errors/ErrorText.tsx`), loading as
"Loading…", money through `money()` (`src/amounts/money.ts`).

## Conventions

1. **All routes are declared in one file.** Authenticated routes sit inside the sign-in guard and
   the layout.
   - Routes are declared in `src/main.tsx`.
   - Authenticated routes sit inside the `RequireAuth` (`src/auth/RequireAuth.tsx`) + `Layout`
     (`src/ui/Layout.tsx`) element.
   - Navigation links go in `Layout.tsx`.
2. **A page owns its own state.** A page keeps its state in hooks and loads its data through its
   area's API functions in an effect. There is no global store; keep it that way until a screen
   needs shared state.
   - State is `useState`/`useEffect`; the data comes from the area's `api.ts` functions.
3. **A failed request shows its error and keeps input.** Keep the form's typed values so the
   person can retry.
   - Catch, `setError(String(err))`, render `<ErrorText error={error} />`.
4. **Loading never looks like an empty result.** While loading render `<p>Loading…</p>`; never
   render an empty table as if it were the result.
5. **Money and dates have one format each.** Money is always `money(n)`; dates display as
   `iso.slice(0, 10)`.
6. **Styling reuses the existing classes.** Inline `style` only for one-off flex sizing, as the
   line-item row does. No new dependencies (see rule.no-new-dependencies).
   - The classes: `card`, `row`, `grid`, `badge`, `secondary`, `stat-label`, `error`.
7. **Forms label inputs and mark non-submit buttons.** Every input has a preceding `<label>`;
   buttons that do not submit are `type="button"`.
8. **Components are named functions with type-only imports.** Named exports, function
   components, `type` imports for types.
