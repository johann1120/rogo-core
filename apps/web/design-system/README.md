# RogoRails web app — design system

This is the design system of the RogoRails web app (`apps/web`), rendered from the
real code so that every mockup made in Claude Design can be built as-is. All rights
belong to Shyfox AI LLC.

Every card under `components/` shows one primitive or pattern in a light panel and a
dark panel. The dark panel is the same markup with the tokens flipped. That flip is
the whole theming model: components never carry per-theme classes.

## Sources of truth (in the app, not here)

- `source/app/globals.css` — every colour, radius and font token. The only file in
  the app where a raw colour value may appear.
- `source/components/ui/*.tsx` — the primitives. `Button`, `Pill`, `Input`,
  `Textarea`, `Select`, `Label`, `Field`/`FieldHint`, `Banner`, `Dialog`,
  `Disclosure`, `Markdown`, `MarkdownEditor`. Each is *the one definition* of its
  thing; nothing is hand-rolled inline.
- `source/lib/status.ts` — every status, severity, verdict and entity colour. A chip's
  colour comes from a map here, never from a component.
- `source/components/Logo.tsx` — the wordmark lockup.

## Rules a mockup must respect

- **Colours are semantic tokens only.** background, card, popover, muted, secondary,
  primary, accent, destructive, success, warning, info, border, input, ring,
  chart-1..5. No raw palette colours, no white/black, no hex, no gradients.
- **Amber (`accent`) is the only brand accent.** Active nav underline, focus ring, the
  logo disc (the disc uses the fixed `--brand-amber`, identical in both themes).
  Never a purple or red brand surface.
- **Primary buttons are ink** (near-black on light, near-white on dark), not amber.
- **Soft chips and banners** are `bg-<tone>/15 text-<tone>` (chips) and
  `bg-<tone>/10 border-<tone>/30 text-<tone>` (banners). Six tones, one shape.
- **One chip vocabulary per fact.** CR status, request kind, severity, review verdict,
  assurance level, disposition and so on each have a fixed map in `status.ts`. A
  mockup that needs a new status colour is asking for a new map entry, not a new colour.
- **Wordmark only via the full lockup**: `rogo` with a solid amber first o and small
  RAILS tucked under-right. Never bare "rogo".
- **Type:** system sans; h1 `text-2xl semibold`, h2 `text-lg semibold`, card titles
  `semibold`, body `text-sm`, meta `text-xs muted`. Form labels are `text-xs uppercase
  tracking-wide muted`. Code is mono in a muted box.
- **Spacing by gap, not margin.** Page sections `gap-6`, cards `p-4`, forms `gap-3`,
  label-to-control `gap-1.5`. Radii `sm` (code chips), `md` (buttons, inputs), `lg`
  (cards, dialogs), all derived from one `--radius` of 0.375rem.
- **Controls and buttons agree.** Input, Textarea, Select and Button share one border,
  radius and 2px `ring/50` focus ring, so a control and a button in one row line up.
- **Labels name their control.** Every label has a `for`; every field an `id`.
- **Native where the platform ships it.** `<select>`, `<dialog>`, `<details>`. No
  custom dropdown, overlay or accordion.
- **Overlays:** one Dialog — card surface, header rule with a `×` ghost button, body
  scrolls inside, page behind never scrolls.
- **Layout:** header with a bottom rule, logo at 1.75rem, nav links with a 2px accent
  underline when active, content in a `max-w-[96rem]` column with `px-6 py-8`.

## What the app is

RogoRails runs software change requests through an agent pipeline: intake →
requirements → design → design review → planning → plan review → implementation →
final review → pull request. Screens are dense, operational, text-first: lists of
requests, a request detail with activity cards per pipeline step, a phase-by-phase
plan page, agent session transcripts, review redlines. The UI's job is to make a
long-running, mostly automated process legible and to make the moments that need a
human ("waiting for you") impossible to miss.

## Regenerating

```
pnpm --filter @rogo/web design-system:build
```

writes `design-system/out/`. Push with Claude Code's DesignSync tool from `apps/web`.
