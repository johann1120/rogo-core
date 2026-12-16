---
id: std.web-styling
title: Web styling — semantic tokens, shared components, the brand
description: How apps/web is styled — colours from semantic tokens only, every control from the shared ui components, the logo lockup and the spacing scale — and which parts a lint already enforces.
kind: standard
status: active
concerns: [ui, style, conventions]
activities:
  detailed_design: >
    Name the shared components a new screen is built from; a new primitive is a file under
    apps/web/src/shared/components/ui in the shape of button.tsx, never a dependency.
  coder: >
    Style with semantic tokens and the shared ui components, as the Conventions say. pnpm lint
    (lint:style, no-restricted-syntax) refuses raw palette colours, hex literals, dark: variants
    and raw form controls; the rest is yours to keep.
  reviewer: >
    Attest each Convention by its id; dispute one the work breaks, citing the file.
  code_review_l1: &code-review >
    Check the changed components use the shared ui components unstyled (layout classes only),
    literal class strings and the token spacing; cite the file for a dispute.
  code_review_l2: *code-review
  code_review_l3: *code-review
excludeActivities: [solution_architect]
paths:
  - apps/web
severity: advisory
evidence: cite_file
delivery: summary
owner: platform
---

## Summary

`apps/web` takes its colours from two places only — the semantic Tailwind utilities defined in
`apps/web/app/globals.css` and the maps in `apps/web/src/shared/lib/status.ts` — and every
control from the shared components in `apps/web/src/shared/components/ui`. Dark mode flips
tokens through the `.dark` class on `<html>`; classes never change. The brand appears only
through `<Logo>`. `pnpm lint:style` and eslint's `no-restricted-syntax` already refuse raw
palette utilities, raw white/black surfaces, hex literals, `dark:` variants, viewport-minus
heights and raw `<button>` / `<input>` / `<textarea>` / `<select>`; the Conventions below are
the part no lint sees.

## Conventions

1. [code] **Class strings are literal.** A Tailwind class is written whole in the source;
   `bg-${tone}` is never built at run time, because Tailwind cannot generate a class it never
   saw.
   - A variant is chosen from a map of literal strings (`status.ts`, `cva`).
2. [code] **A shared component is the one definition.** Buttons, pills, inputs, textareas,
   selects, labels and fields come from `@/shared/components/ui`, restyled by nothing but layout.
   - A `className` may set width, margin or a size tweak; never its border, padding or focus ring.
   - A chrome-less button is a `<Button>` variant (`ghost` with `h-auto p-0`, or `link`).
3. [code] **A label names its control.** `<Label htmlFor>` points at the control's `id`; a raw
   `<label>` only wraps its control.
4. [design] **A new primitive copies button.tsx.** It is a file in `shared/components/ui` built
   from `cn()`, semantic tokens, `data-slot` and a `ComponentProps` spread (`cva` for variants).
   - No new dependency and no `shadcn add`: the repo follows the shadcn/ui pattern, it installs
     no component library.
5. [code] **The brand is the full lockup.** The wordmark is `<Logo>` (`@/shared/components/Logo`)
   — never bare "rogo", never purple or red brand surfaces, never a gradient; amber (`accent`) is
   the only brand accent.
6. [code] [non-blocking] **Spacing comes from the scale.** Layout uses flex or grid `gap`, not
   margin chains: cards `p-4`, page sections `gap-6`, forms `gap-3`, radii `rounded-sm|md|lg`.
7. [code] **Canvas code reads tokens.** Chart and canvas code (React Flow and the like) reads
   `var(--color-…)` or the `status.ts` helpers, never a hex value.
8. [code] [non-blocking] **A soft chip is its token, faded.** A soft chip or banner is
   `bg-<token>/10..15` with `text-<token>`, plus `border-<token>/30` on a banner.
   - E.g. `bg-warning/10 border-warning/30 text-warning`.

## Rationale

The token system is what lets the theme and dark mode change in one file. A shared component
that a caller restyles is two definitions of one thing, and they drift. The lint covers what a
pattern match can find; these conventions are what a reviewer reads for.
