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

1. Routes are declared in `src/main.tsx`; authenticated routes sit inside the
   `RequireAuth` (`src/auth/RequireAuth.tsx`) + `Layout` (`src/ui/Layout.tsx`)
   element. Navigation links go in `Layout.tsx`.
2. A page owns its state with `useState`/`useEffect` and loads through its
   area's `api.ts` functions in an effect. There is no global store; keep it
   that way until a screen needs shared state.
3. Failed requests: catch, `setError(String(err))`, render
   `<ErrorText error={error} />`. Keep the form's typed values so the person
   can retry.
4. While loading render `<p>Loading…</p>`; never render an empty table as if it
   were the result.
5. Money is always `money(n)`; dates display as `iso.slice(0, 10)`.
6. Styling: existing classes (`card`, `row`, `grid`, `badge`, `secondary`,
   `stat-label`, `error`). Inline `style` only for one-off flex sizing, as the
   line-item row does. No new dependencies (see rule.no-new-dependencies).
7. Forms: every input has a preceding `<label>`; buttons that do not submit are
   `type="button"`.
8. Named exports, function components, `type` imports for types.
