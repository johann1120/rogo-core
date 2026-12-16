// Builds the Claude Design bundle for apps/web: one standalone preview HTML
// per card under design-system/out/, each rendering the real tokens from
// app/globals.css in a light panel and a dark panel. Run with
// `pnpm --filter @rogo/web design-system:build`; push with the DesignSync
// tool (localDir = apps/web). No dependencies — plain Node.
//
// The previews are hand-mirrored from the primitives in src/shared/components/ui
// and the maps in src/shared/lib/status.ts. When one of those changes, change the
// matching block here and rebuild — the bundle is a rendering of the code,
// never a second source of truth.

/* eslint-disable security/detect-non-literal-fs-filename -- every path derives from this file's own location */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(here, '..');
const outDir = path.join(here, 'out');

// ── Tokens: lifted verbatim from app/globals.css ───────────────────────────

const globals = readFileSync(path.join(webRoot, 'app/globals.css'), 'utf8');

function block(selector) {
  const start = globals.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`globals.css: no "${selector} {" block`);
  const end = globals.indexOf('\n}', start);
  return (
    globals
      .slice(start + selector.length + 2, end)
      .split('\n')
      .map((l) => l.trim())
      // A real declaration only — a comment line that happens to start with
      // `--accent;` would otherwise swallow the declaration after it.
      .filter((l) => /^--[\w-]+:/.test(l))
      .join('\n  ')
  );
}

const LIGHT = block(':root');
const DARK = block('.dark');

const tokenNames = LIGHT.split('\n')
  .map((l) => l.trim())
  .filter((l) => /^--[\w-]+:/.test(l))
  .map((l) => l.slice(2, l.indexOf(':')));

const tokensCss = `/* RogoRails tokens — generated from apps/web/app/globals.css. Do not edit. */
:root {
  color-scheme: light;
  ${LIGHT}
}
.dark {
  color-scheme: dark;
  ${DARK}
}
`;

// ── Base CSS: the primitives' Tailwind classes, spelled out ────────────────
// Every value maps 1:1 to a utility used in src/shared/components/ui/*.tsx.

const FONT_SANS =
  'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const FONT_MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const BRAND_FONT = '"Avenir Next", Avenir, Futura, "Segoe UI", system-ui, sans-serif';
const BRAND_MONO = '"SF Mono", ui-monospace, "Cascadia Code", Menlo, Consolas, monospace';

const tint = (token, pct) => `color-mix(in oklab, var(--${token}) ${pct}%, transparent)`;

const TONES = ['primary', 'accent', 'destructive', 'success', 'warning', 'info'];
const CHIP_TOKENS = [
  'destructive',
  'success',
  'warning',
  'info',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
];

const baseCss = `
*, *::before, *::after { box-sizing: border-box; border-color: var(--border); }
html, body { margin: 0; }
body { font-family: ${FONT_SANS}; font-size: 14px; line-height: 1.25rem; -webkit-font-smoothing: antialiased; background: var(--background); color: var(--foreground); }

/* Two panels per card — the token flip IS the design system. */
.panel { background: var(--background); color: var(--foreground); padding: 1.25rem 1.5rem 1.5rem; }
.panel + .panel { border-top: 1px solid var(--border); }
.cap { font-size: 0.6875rem; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted-foreground); margin-bottom: 0.75rem; }

/* layout helpers (flex/grid gap, never margin chains) */
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }
.row-2 { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
.stack { display: flex; flex-direction: column; gap: 0.75rem; }
.stack-6 { display: flex; flex-direction: column; gap: 1.5rem; }
.grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.75rem; }
.grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.75rem; }
.muted { color: var(--muted-foreground); }
.xs { font-size: 0.75rem; line-height: 1rem; }
.sm { font-size: 0.875rem; line-height: 1.25rem; }
.base { font-size: 1rem; line-height: 1.5rem; }
.lg { font-size: 1.125rem; line-height: 1.75rem; }
.xl2 { font-size: 1.5rem; line-height: 2rem; }
.medium { font-weight: 500; }
.semibold { font-weight: 600; }
.mono { font-family: ${FONT_MONO}; }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
h1, h2, h3, p { margin: 0; }
.h1 { font-size: 1.5rem; line-height: 2rem; font-weight: 600; }
.h2 { font-size: 1.125rem; line-height: 1.75rem; font-weight: 600; }
.h3 { font-weight: 600; }

/* card — rounded-lg border bg-card p-4 */
.card { border: 1px solid var(--border); border-radius: calc(var(--radius) + 2px); background: var(--card); color: var(--card-foreground); padding: 1rem; }
.card-3 { padding: 0.75rem; }

/* Button — src/shared/components/ui/button.tsx */
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; white-space: nowrap; border-radius: var(--radius); font-size: 0.875rem; line-height: 1.25rem; font-weight: 500; height: 2.25rem; padding: 0.5rem 1rem; border: 1px solid transparent; background: transparent; color: inherit; font-family: inherit; cursor: pointer; transition: background-color 150ms, color 150ms; }
.btn:disabled { pointer-events: none; opacity: 0.5; }
.btn-default { background: var(--primary); color: var(--primary-foreground); }
.btn-default:hover { background: ${tint('primary', 90)}; }
.btn-destructive { background: var(--destructive); color: var(--destructive-foreground); }
.btn-destructive:hover { background: ${tint('destructive', 90)}; }
.btn-success { background: var(--success); color: var(--success-foreground); }
.btn-success:hover { background: ${tint('success', 90)}; }
.btn-outline { border-color: var(--border); background: transparent; }
.btn-outline:hover { background: var(--muted); }
.btn-secondary { background: var(--secondary); color: var(--secondary-foreground); }
.btn-secondary:hover { background: ${tint('secondary', 80)}; }
.btn-ghost:hover { background: var(--muted); }
.btn-link { color: var(--info); text-underline-offset: 4px; }
.btn-link:hover { text-decoration: underline; }
.btn-sm { height: 2rem; padding: 0 0.75rem; font-size: 0.75rem; line-height: 1rem; }
.btn-lg { height: 2.5rem; padding: 0 1.5rem; }
.btn-icon { width: 2.25rem; height: 2.25rem; padding: 0; }
.btn-text { height: auto; padding: 0; }
.focus { box-shadow: 0 0 0 2px ${tint('ring', 50)}; }

/* Input / Textarea / Select — share border, radius and ring with Button */
.input, .textarea, .select { width: 100%; border-radius: var(--radius); border: 1px solid var(--border); background: var(--card); color: inherit; font: inherit; font-size: 0.875rem; line-height: 1.25rem; padding: 0.375rem 0.75rem; outline: none; transition: border-color 150ms; }
.textarea { padding: 0.5rem 0.75rem; line-height: 1.5rem; resize: vertical; min-height: 5.5rem; }
.select { width: auto; }
.input::placeholder, .textarea::placeholder { color: var(--muted-foreground); }
.input:disabled, .textarea:disabled, .select:disabled { cursor: not-allowed; opacity: 0.5; }
.invalid { border-color: var(--destructive); }

/* Label / Field / FieldHint */
.label { user-select: none; font-size: 0.75rem; line-height: 1rem; font-weight: 500; text-transform: uppercase; letter-spacing: 0.025em; color: var(--muted-foreground); }
.field { display: flex; flex-direction: column; gap: 0.375rem; }
.hint { font-size: 0.75rem; line-height: 1rem; color: var(--muted-foreground); }
.hint-error { color: var(--destructive); }

/* Pill — src/shared/components/ui/pill.tsx + maps in src/shared/lib/status.ts */
.pill { display: inline-block; border-radius: 0.25rem; padding: 0.125rem 0.5rem; font-size: 0.75rem; line-height: 1rem; font-weight: 500; }
.chip-muted { background: var(--muted); color: var(--muted-foreground); }
${CHIP_TOKENS.map((t) => `.chip-${t} { background: ${tint(t, 15)}; color: var(--${t}); }`).join('\n')}

/* Banner — bg-<tone>/10 border-<tone>/30 text-<tone> */
.banner { border-radius: 0.25rem; border: 1px solid; padding: 0.5rem 0.75rem; font-size: 0.875rem; line-height: 1.25rem; }
${['info', 'warning', 'destructive', 'success'].map((t) => `.banner-${t} { border-color: ${tint(t, 30)}; background: ${tint(t, 10)}; color: var(--${t}); }`).join('\n')}

/* Dialog — native <dialog>, drawn open here */
.backdrop { position: relative; min-height: 15rem; background: ${tint('foreground', 20)}; display: grid; place-items: center; border-radius: var(--radius); }
.dialog { border: 1px solid var(--border); border-radius: calc(var(--radius) + 2px); background: var(--card); color: var(--foreground); box-shadow: 0 10px 15px -3px rgb(0 0 0 / .1), 0 4px 6px -4px rgb(0 0 0 / .1); width: min(90%, 28rem); }
.dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; border-bottom: 1px solid var(--border); padding: 0.625rem 1rem; }
.dialog-body { padding: 1rem; }

/* Disclosure — native <details> */
details > summary { cursor: pointer; }

/* Markdown — src/shared/components/ui/markdown.tsx */
.md { display: flex; flex-direction: column; gap: 0.5rem; }
.md code { border-radius: calc(var(--radius) - 2px); background: var(--muted); padding: 0.125rem 0.25rem; font-family: ${FONT_MONO}; font-size: 0.9em; }
.md a { color: var(--info); text-decoration: underline; text-underline-offset: 4px; }
.md blockquote { margin: 0; border-left: 2px solid var(--border); padding-left: 0.75rem; color: var(--muted-foreground); }
.md ul, .md ol { margin: 0; padding-left: 1.25rem; }
.md hr { border: 0; border-top: 1px solid var(--border); }

/* Nav — app/(authed)/layout.tsx + NavLink */
.header { border-bottom: 1px solid var(--border); }
.nav { display: flex; align-items: center; justify-content: space-between; padding: 0.75rem 1.5rem; }
.nav-links { display: flex; align-items: center; gap: 1.5rem; font-size: 0.875rem; }
.navlink { border-bottom: 2px solid transparent; padding-bottom: 0.125rem; color: var(--muted-foreground); text-decoration: none; }
.navlink:hover { color: var(--foreground); }
.navlink.active { border-color: var(--accent); color: var(--foreground); }

/* Logo — src/shared/components/Logo.tsx (byte-for-byte the same lockup as landing) */
.logo { position: relative; display: inline-flex; align-items: baseline; font-family: ${BRAND_FONT}; font-weight: 600; text-transform: lowercase; letter-spacing: -0.02em; line-height: 1; }
.logo .disc { display: inline-block; width: 0.58em; height: 0.58em; margin: 0 0.025em; transform: translateY(0.03em); border-radius: 9999px; background: var(--brand-amber); }
.logo .rails { position: absolute; top: 100%; right: 0.06em; margin-right: -0.34em; margin-top: 0.55em; font-family: ${BRAND_MONO}; font-size: 0.27em; font-weight: 500; letter-spacing: 0.34em; text-transform: uppercase; color: var(--muted-foreground); line-height: 1; }

/* Table — the list pages */
table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
thead { text-align: left; color: var(--muted-foreground); }
th { padding: 0.5rem 0; font-weight: 500; }
td { padding: 0.5rem 0; }
tr { border-bottom: 1px solid var(--border); }

/* Workflow node states — src/shared/lib/status.ts NODE_STATE */
.node { display: inline-flex; align-items: center; gap: 0.5rem; border: 2px solid var(--border); border-radius: var(--radius); background: var(--card); padding: 0.375rem 0.75rem; font-size: 0.75rem; }
.swatch { height: 2.75rem; border-radius: var(--radius); border: 1px solid var(--border); display: flex; align-items: flex-end; padding: 0.25rem 0.5rem; font-size: 0.6875rem; font-family: ${FONT_MONO}; }
.rail { border-left: 2px solid var(--border); padding: 0.25rem 0.75rem; }
`;

// ── Pieces ─────────────────────────────────────────────────────────────────

const logo = (size) =>
  `<span class="logo" role="img" aria-label="RogoRails" style="font-size:${size}"><span aria-hidden="true" style="display:contents">r<span class="disc"></span>go<span class="rails">rails</span></span></span>`;

const pill = (cls, text) => `<span class="pill ${cls}">${text}</span>`;

// class strings from status.ts → preview classes
const chipClass = (tw) => {
  if (tw.startsWith('bg-muted')) return 'chip-muted';
  const m = /^bg-([a-z0-9-]+)\/15/.exec(tw);
  return m ? `chip-${m[1]}` : 'chip-muted';
};

const chipRow = (entries) =>
  `<div class="row-2">${Object.entries(entries)
    .map(([k, tw]) => pill(chipClass(tw), k.replaceAll('_', ' ')))
    .join('')}</div>`;

// The maps, copied from src/shared/lib/status.ts. Keep in sync.
const CR_STATUS_CHIP = {
  draft: 'bg-muted text-muted-foreground',
  cancelled: 'bg-muted text-muted-foreground',
  requirements: 'bg-chart-1/15 text-chart-1',
  design: 'bg-chart-1/15 text-chart-1',
  design_review: 'bg-chart-1/15 text-chart-1',
  planning: 'bg-chart-2/15 text-chart-2',
  plan_review: 'bg-chart-2/15 text-chart-2',
  implementation: 'bg-chart-3/15 text-chart-3',
  final_review: 'bg-chart-3/15 text-chart-3',
  completed: 'bg-success/15 text-success',
  blocked: 'bg-warning/15 text-warning',
  'waiting for you': 'bg-info/15 text-info',
  paused: 'bg-warning/15 text-warning',
  failed: 'bg-destructive/15 text-destructive',
};
const REQUEST_KIND_CHIP = {
  bug: 'bg-destructive/15 text-destructive',
  feature: 'bg-success/15 text-success',
  change: 'bg-info/15 text-info',
  chore: 'bg-muted text-muted-foreground',
  '—': 'bg-muted text-muted-foreground',
};
const ENTITY_CHIP = {
  client: 'bg-chart-3/15 text-chart-3',
  customer: 'bg-chart-1/15 text-chart-1',
  product: 'bg-success/15 text-success',
  project: 'bg-warning/15 text-warning',
  repository: 'bg-muted text-muted-foreground',
};
const DECISION_SOURCE_CHIP = {
  owner: 'bg-info/15 text-info',
  code: 'bg-muted text-muted-foreground',
  default: 'bg-warning/15 text-warning',
  carried: 'bg-chart-5/15 text-chart-5',
};
const SEVERITY_CHIP = {
  blocking: 'bg-destructive/15 text-destructive',
  high: 'bg-destructive/15 text-destructive',
  major: 'bg-warning/15 text-warning',
  medium: 'bg-warning/15 text-warning',
  minor: 'bg-info/15 text-info',
  low: 'bg-muted text-muted-foreground',
  nit: 'bg-muted text-muted-foreground',
};
const LEVEL_CHIP = {
  L1: 'bg-muted text-muted-foreground',
  L2: 'bg-info/15 text-info',
  L3: 'bg-warning/15 text-warning',
};
const REVIEW_VERDICT = {
  approved: 'bg-success/15 text-success',
  'approved with conditions': 'bg-info/15 text-info',
  'revision requested': 'bg-warning/15 text-warning',
  deferred: 'bg-muted text-muted-foreground',
  'on hold': 'bg-warning/15 text-warning',
  killed: 'bg-destructive/15 text-destructive',
};
const VERDICT_CHIP = {
  'Ready to build': 'bg-success/15 text-success',
  'Ready once you answer below': 'bg-warning/15 text-warning',
  'Not proceeding': 'bg-destructive/15 text-destructive',
  'Already covered by another request': 'bg-info/15 text-info',
  'Not now': 'bg-muted text-muted-foreground',
  'Needs splitting up': 'bg-chart-4/15 text-chart-4',
};
const DISPOSITION_CHIP = {
  accept: 'bg-success/15 text-success',
  edit: 'bg-info/15 text-info',
  question: 'bg-warning/15 text-warning',
  flag: 'bg-destructive/15 text-destructive',
};
const SECTION_STATUS_CHIP = {
  modified: 'bg-warning/15 text-warning',
  added: 'bg-success/15 text-success',
  removed: 'bg-destructive/15 text-destructive',
};
const DEPTH_CHIP = { minimal: 'bg-info/15 text-info', full: 'bg-warning/15 text-warning' };
const REFUTATION_CHIP = {
  survives: 'bg-info/15 text-info',
  refuted: 'bg-muted text-muted-foreground',
  unevaluable: 'bg-warning/15 text-warning',
};
const NODE_STATE = {
  pending: { ring: 'border', dot: 'muted-foreground', icon: '○' },
  active: { ring: 'info', dot: 'info', icon: '●' },
  success: { ring: 'success', dot: 'success', icon: '✓' },
  invalid: { ring: 'warning', dot: 'warning', icon: '!' },
  failed: { ring: 'destructive', dot: 'destructive', icon: '✕' },
  waiting: { ring: 'info', dot: 'info', icon: '⚑' },
  blocked: { ring: 'warning', dot: 'warning', icon: '⚠' },
  skipped: { ring: 'border', dot: 'muted-foreground', icon: '⤳' },
};

const swatch = (token, fg) =>
  `<div class="swatch" style="background:var(--${token});color:var(--${fg ?? 'foreground'})">${token}</div>`;

const labelled = (title, body) =>
  `<div class="stack" style="gap:.375rem"><div class="xs muted">${title}</div>${body}</div>`;

// ── Cards ──────────────────────────────────────────────────────────────────

const cards = [
  {
    path: 'brand/logo',
    group: 'Brand',
    name: 'Wordmark',
    subtitle: 'Full lockup only — never bare "rogo"',
    width: 640,
    body: `
      <div class="row" style="gap:3rem;align-items:flex-end;padding-bottom:1.25rem">
        ${logo('1.75rem')}${logo('2.5rem')}${logo('4rem')}
      </div>
      <p class="xs muted" style="margin-top:.75rem">Amber disc = brand constant (#E09400), the same in both themes. RAILS tucked under-right in mono. Sized via font-size. The header renders it at 1.75rem.</p>`,
  },
  {
    path: 'colors/surfaces',
    group: 'Colors',
    name: 'Surfaces & text',
    subtitle: 'background, card, popover, muted, secondary, border, input',
    width: 720,
    body: `
      <div class="grid-4">
        ${swatch('background')}${swatch('card')}${swatch('popover')}${swatch('muted')}
        ${swatch('secondary')}${swatch('border')}${swatch('input')}
        <div class="swatch" style="background:var(--foreground);color:var(--background)">foreground</div>
      </div>
      <div class="stack" style="margin-top:1rem;gap:.25rem">
        <div>Foreground text on background.</div>
        <div class="muted">Muted foreground: secondary copy, labels, table headers, timestamps.</div>
      </div>`,
  },
  {
    path: 'colors/semantic',
    group: 'Colors',
    name: 'Semantic tones',
    subtitle: 'primary, accent, destructive, success, warning, info — solid and soft',
    width: 720,
    body: `
      <div class="grid-3">
        ${TONES.map((t) => swatch(t, `${t}-foreground`)).join('')}
      </div>
      <div class="xs muted" style="margin:1rem 0 .5rem">Soft form (bg-&lt;tone&gt;/15 + text-&lt;tone&gt;) — how chips and banners use the same six tones</div>
      <div class="row-2">
        ${['destructive', 'success', 'warning', 'info'].map((t) => pill(`chip-${t}`, t)).join('')}
        ${pill('chip-muted', 'muted')}
      </div>
      <p class="xs muted" style="margin-top:.75rem">Amber (accent) is the only brand accent: active nav underline, focus ring, the logo disc. Never a purple or red brand surface, never a gradient.</p>`,
  },
  {
    path: 'colors/chart',
    group: 'Colors',
    name: 'Chart & phase colours',
    subtitle: 'chart-1..5 also code the CR lifecycle phases',
    width: 720,
    body: `
      <div class="grid-4" style="grid-template-columns:repeat(5,minmax(0,1fr))">
        ${[1, 2, 3, 4, 5].map((n) => swatch(`chart-${n}`, 'background')).join('')}
      </div>
      <div class="grid-4" style="grid-template-columns:repeat(5,minmax(0,1fr));margin-top:.75rem" class="xs muted">
        <div class="xs muted">requirements · design · design review</div>
        <div class="xs muted">planning · plan review</div>
        <div class="xs muted">implementation · final review</div>
        <div class="xs muted">split verdict</div>
        <div class="xs muted">carried decision</div>
      </div>`,
  },
  {
    path: 'type/scale',
    group: 'Type',
    name: 'Type scale',
    subtitle: 'System sans; five sizes; one label style',
    width: 720,
    body: `
      <div class="stack" style="gap:1rem">
        ${labelled('h1 — text-2xl font-semibold', '<h1 class="h1">Change requests</h1>')}
        ${labelled('h2 — text-lg font-semibold', '<h2 class="h2">Plan progress</h2>')}
        ${labelled('h3 / card title — font-semibold', '<h3 class="h3">Design review</h3>')}
        ${labelled('body — text-sm (the default)', '<p class="sm">The pipeline proceeds against the plan as written. Each condition is checked at its checkpoint.</p>')}
        ${labelled('meta — text-xs text-muted-foreground', '<p class="xs muted">updated 4 min ago · L2 · 3 files</p>')}
        ${labelled('form label — text-xs uppercase tracking-wide muted', '<span class="label">Repository</span>')}
        ${labelled('code — font-mono in a muted box', '<span class="md"><code>apps/api/src/agent-execution/core/domain/agent.ts</code></span>')}
      </div>`,
  },
  {
    path: 'spacing/rhythm',
    group: 'Spacing',
    name: 'Spacing & radius',
    subtitle: 'gap-3 forms · gap-4 cards · gap-6 sections · rounded-sm/md/lg',
    width: 720,
    body: `
      <div class="stack-6">
        ${labelled('page section: gap-6 between cards, each card p-4', `<div class="stack-6" style="gap:1.5rem"><div class="card">card p-4</div><div class="card">card p-4</div></div>`)}
        ${labelled('form: gap-3 between fields, gap-1.5 label→control', `<div class="stack"><div class="field"><span class="label">Title</span><input class="input" value="Add retry to webhook"></div><div class="field"><span class="label">Kind</span><select class="select"><option>bug</option></select></div></div>`)}
        ${labelled('radius: sm (code chips) · md (buttons, inputs) · lg (cards, dialogs) — all from --radius 0.375rem', `<div class="row"><div style="width:3rem;height:3rem;border:1px solid var(--border);border-radius:calc(var(--radius) - 2px)"></div><div style="width:3rem;height:3rem;border:1px solid var(--border);border-radius:var(--radius)"></div><div style="width:3rem;height:3rem;border:1px solid var(--border);border-radius:calc(var(--radius) + 2px)"></div></div>`)}
      </div>`,
  },
  {
    path: 'buttons/variants',
    group: 'Buttons',
    name: 'Buttons',
    subtitle:
      'default (ink) · destructive · success · outline · secondary · ghost · link · 4 sizes',
    width: 720,
    body: `
      <div class="stack" style="gap:1rem">
        ${labelled(
          'variants',
          `<div class="row-2">
          <button class="btn btn-default">Start</button>
          <button class="btn btn-destructive">Cancel request</button>
          <button class="btn btn-success">Approve</button>
          <button class="btn btn-outline">Edit</button>
          <button class="btn btn-secondary">Secondary</button>
          <button class="btn btn-ghost">Ghost</button>
          <button class="btn btn-link">View diff</button>
        </div>`,
        )}
        ${labelled(
          'sizes — sm · default · lg · icon',
          `<div class="row-2">
          <button class="btn btn-default btn-sm">Small</button>
          <button class="btn btn-default">Default</button>
          <button class="btn btn-default btn-lg">Large</button>
          <button class="btn btn-outline btn-icon" aria-label="Close">×</button>
        </div>`,
        )}
        ${labelled(
          'states — disabled · focus-visible ring (ring/50, 2px)',
          `<div class="row-2">
          <button class="btn btn-default" disabled>Disabled</button>
          <button class="btn btn-outline" disabled>Disabled</button>
          <button class="btn btn-default focus">Focused</button>
          <button class="btn btn-outline focus">Focused</button>
        </div>`,
        )}
        ${labelled('text button — ghost, h-auto p-0 (a chrome-less button is a Button variant, never a raw element)', `<div class="row-2"><button class="btn btn-ghost btn-text sm">Show all 12 files</button></div>`)}
      </div>`,
  },
  {
    path: 'forms/fields',
    group: 'Forms',
    name: 'Fields',
    subtitle: 'Field + Label + Input / Textarea / Select · hint · error · disabled',
    width: 720,
    body: `
      <div class="stack" style="max-width:32rem">
        <div class="field"><label class="label" for="a">Title</label><input class="input" id="a" placeholder="What should change?"></div>
        <div class="field"><label class="label" for="b">Description</label><textarea class="textarea" id="b" placeholder="Markdown is fine."></textarea><p class="hint">Say what is wrong and what done looks like.</p></div>
        <div class="row" style="align-items:flex-end">
          <div class="field"><label class="label" for="c">Kind</label><select class="select" id="c"><option>bug</option><option>feature</option><option>change</option><option>chore</option></select></div>
          <div class="field"><label class="label" for="d">Repository</label><select class="select" id="d"><option>shyfox/rogo/_repos/rogo-mvp</option></select></div>
        </div>
        <div class="field"><label class="label" for="e">Branch</label><input class="input invalid" id="e" value="feature/mvp main"><p class="hint hint-error">A branch name cannot contain spaces.</p></div>
        <div class="field"><label class="label" for="f">Owner</label><input class="input" id="f" value="jack" disabled></div>
        <div class="row-2"><input class="input focus" value="control and button share one border, radius and ring" style="max-width:20rem"><button class="btn btn-default">Create</button></div>
      </div>`,
  },
  {
    path: 'forms/markdown-editor',
    group: 'Forms',
    name: 'Markdown editor',
    subtitle: 'Textarea + toolbar + Write | Preview — still plain markdown underneath',
    width: 720,
    body: `
      <div class="stack" style="gap:.5rem;max-width:36rem">
        <div class="row-2" style="gap:.25rem">
          <div class="row-2" style="gap:.125rem;border:1px solid var(--border);border-radius:var(--radius);padding:.125rem">
            <button class="btn btn-ghost btn-sm" style="height:1.75rem;min-width:1.75rem;padding:0 .375rem;font-weight:700">B</button>
            <button class="btn btn-ghost btn-sm" style="height:1.75rem;min-width:1.75rem;padding:0 .375rem;font-style:italic;font-family:serif">I</button>
            <button class="btn btn-ghost btn-sm mono" style="height:1.75rem;min-width:1.75rem;padding:0 .375rem">&lt;&gt;</button>
            <button class="btn btn-ghost btn-sm" style="height:1.75rem;min-width:1.75rem;padding:0 .375rem">H</button>
            <button class="btn btn-ghost btn-sm" style="height:1.75rem;min-width:1.75rem;padding:0 .375rem">•</button>
            <button class="btn btn-ghost btn-sm" style="height:1.75rem;min-width:1.75rem;padding:0 .375rem">1.</button>
            <button class="btn btn-ghost btn-sm" style="height:1.75rem;min-width:1.75rem;padding:0 .375rem">❝</button>
            <button class="btn btn-ghost btn-sm" style="height:1.75rem;min-width:1.75rem;padding:0 .375rem">🔗</button>
          </div>
          <div style="flex:1"></div>
          <button class="btn btn-secondary btn-sm">Write</button><button class="btn btn-ghost btn-sm">Preview</button>
        </div>
        <textarea class="textarea" style="min-height:7rem">## What changed

- Webhook retries **three times** with backoff
- See \`apps/api/src/features/webhooks\`</textarea>
      </div>`,
  },
  {
    path: 'chips/cr-status',
    group: 'Chips',
    name: 'CR status',
    subtitle: 'Pill + crStatusChip() — one colour per lifecycle phase family',
    width: 720,
    body: `${chipRow(CR_STATUS_CHIP)}
      <p class="xs muted" style="margin-top:.75rem">Blue family = requirements/design, indigo = planning, violet = implementation, green = done, amber = blocked/paused, red = failed, muted = draft/cancelled. "waiting for you" is derived (blocked + open ticket).</p>`,
  },
  {
    path: 'chips/kinds-and-entities',
    group: 'Chips',
    name: 'Kind, entity, provenance',
    subtitle: 'requestKindChip · ENTITY_CHIP · DECISION_SOURCE_CHIP',
    width: 720,
    body: `
      <div class="stack" style="gap:1rem">
        ${labelled('request kind — what was filed, orthogonal to status', chipRow(REQUEST_KIND_CHIP))}
        ${labelled('org entity', chipRow(ENTITY_CHIP))}
        ${labelled('decision provenance — who resolved it', chipRow(DECISION_SOURCE_CHIP))}
      </div>`,
  },
  {
    path: 'chips/review',
    group: 'Chips',
    name: 'Review vocabulary',
    subtitle: 'severity · level · verdicts · disposition · section status · depth · refutation',
    width: 720,
    body: `
      <div class="stack" style="gap:1rem">
        ${labelled('severity (findings, risks, issues)', chipRow(SEVERITY_CHIP))}
        ${labelled('assurance level — rises in weight, not alarm', chipRow(LEVEL_CHIP))}
        ${labelled('review verdict (design / plan / prose reviewer)', chipRow(REVIEW_VERDICT))}
        ${labelled('intake verdict — in the owner’s words', chipRow(VERDICT_CHIP))}
        ${labelled('reviewer disposition per section', chipRow(DISPOSITION_CHIP))}
        ${labelled('redline section status (unchanged gets no chip)', chipRow(SECTION_STATUS_CHIP))}
        ${labelled('design depth', chipRow(DEPTH_CHIP))}
        ${labelled('L3 refutation outcome', chipRow(REFUTATION_CHIP))}
      </div>`,
  },
  {
    path: 'feedback/banners',
    group: 'Feedback',
    name: 'Banners',
    subtitle: 'The one soft box: bg-tone/10 · border-tone/30 · text-tone',
    width: 720,
    body: `
      <div class="stack" style="gap:.5rem">
        <div class="banner banner-info">The analyst is reading the repository. This usually takes a minute.</div>
        <div class="banner banner-warning">The worktree has uncommitted changes. Resume will discard them.</div>
        <div class="banner banner-destructive">The developer session failed: exit 137 (out of memory).</div>
        <div class="banner banner-success">Pull request #42 opened on rogo-mvp-test.</div>
      </div>`,
  },
  {
    path: 'status/workflow',
    group: 'Status',
    name: 'Workflow & diff status',
    subtitle: 'NODE_STATE rings · activity dots · op badges · diff lines · severity rails',
    width: 720,
    body: `
      <div class="stack" style="gap:1rem">
        ${labelled(
          'workflow node states — ring + glyph',
          `<div class="row-2">${Object.entries(NODE_STATE)
            .map(
              ([k, v]) =>
                `<span class="node" style="border-color:var(--${v.ring})"><span style="color:var(--${v.dot})">${v.icon}</span>${k}</span>`,
            )
            .join('')}</div>`,
        )}
        ${labelled('activity run dots', `<div class="row"><span><span style="color:var(--success)">●</span> completed</span><span><span style="color:var(--info)">●</span> in progress</span><span><span style="color:var(--warning)">●</span> blocked</span><span><span style="color:var(--destructive)">●</span> failed</span><span><span class="muted">●</span> pending</span></div>`)}
        ${labelled('file operation badges', `<div class="row mono xs"><span><b style="color:var(--success)">A</b> apps/web/src/lib/x.ts</span><span><b style="color:var(--warning)">M</b> apps/api/src/core/y.ts</span><span><b style="color:var(--destructive)">D</b> old.ts</span><span><b style="color:var(--info)">R</b> moved.ts</span><span><span style="color:var(--success)">+42</span> <span style="color:var(--destructive)">−7</span></span></div>`)}
        ${labelled(
          'unified diff lines',
          `<pre class="mono xs" style="margin:0;padding:.5rem .75rem;border:1px solid var(--border);border-radius:var(--radius);background:var(--card)"><span style="color:var(--info)">@@ -12,6 +12,8 @@</span>
 export function retry() {
<span style="color:var(--destructive)">-  return once();</span>
<span style="color:var(--success)">+  return withBackoff(once, 3);</span>
 }</pre>`,
        )}
        ${labelled('notification severity rails', `<div class="stack" style="gap:.25rem"><div class="rail sm" style="border-color:var(--destructive)">blocker · worktree missing</div><div class="rail sm" style="border-color:var(--warning)">warning · review took 3 rounds</div><div class="rail sm">info · PR opened</div></div>`)}
      </div>`,
  },
  {
    path: 'overlays/dialog',
    group: 'Overlays',
    name: 'Dialog',
    subtitle: 'Native <dialog>: card surface, header rule, × ghost, body scrolls inside',
    width: 720,
    body: `
      <div class="backdrop">
        <div class="dialog">
          <div class="dialog-head"><h2 class="sm semibold truncate">apps/api/src/agent-execution/core/domain/agent.ts</h2><button class="btn btn-ghost btn-sm btn-text" style="padding:.25rem" aria-label="Close">×</button></div>
          <div class="dialog-body stack">
            <p class="sm">Content scrolls inside the dialog; the page behind never scrolls. Focus returns to the opener on close.</p>
            <div class="row-2" style="justify-content:flex-end"><button class="btn btn-outline">Cancel</button><button class="btn btn-default">Save</button></div>
          </div>
        </div>
      </div>`,
  },
  {
    path: 'layout/disclosure',
    group: 'Layout',
    name: 'Disclosure',
    subtitle: 'Native <details>/<summary> — the only collapsible',
    width: 640,
    body: `
      <div class="stack">
        <details class="card card-3" open><summary class="sm semibold">Phase 2 — plan review <span class="pill chip-success" style="margin-left:.5rem">approved</span></summary><p class="sm muted" style="margin-top:.5rem">The plan stands as written. The pipeline proceeds against it.</p></details>
        <details class="card card-3"><summary class="sm semibold">Phase 3 — implementation <span class="pill chip-chart-3" style="margin-left:.5rem">in progress</span></summary></details>
      </div>`,
  },
  {
    path: 'content/markdown',
    group: 'Content',
    name: 'Rendered markdown',
    subtitle: 'What the Markdown component can draw — nothing more',
    width: 720,
    body: `
      <div class="md sm" style="max-width:36rem">
        <h2 class="h2">Why the webhook retries</h2>
        <p>GitHub delivers once. A cold worker misses it, so we <strong>retry three times</strong> with backoff and log the <em>delivery id</em> each time.</p>
        <ul><li>Retry lives in <code>features/webhooks</code></li><li>Backoff is 1s, 4s, 16s</li></ul>
        <blockquote>Idempotency is on the delivery id, not the payload.</blockquote>
        <p>See <a href="#">the GitHub docs</a>. Only http(s) links become anchors.</p>
        <hr>
      </div>`,
  },
  {
    path: 'layout/app-shell',
    group: 'Layout',
    name: 'App shell',
    subtitle: 'Header rule · logo · nav with accent underline · page title · card',
    width: 960,
    body: `
      <div style="border:1px solid var(--border);border-radius:var(--radius);overflow:hidden">
        <header class="header"><nav class="nav">
          <div class="nav-links"><span style="display:flex;align-items:center;transform:translateY(-6px)">${logo('1.75rem')}</span><a class="navlink active" href="#">Requests</a><a class="navlink" href="#">Org</a><a class="navlink" href="#">Agents</a><a class="navlink" href="#">Assignments</a></div>
          <div class="row sm"><span class="muted">🔔</span><span class="muted">jack@shyfox.ai</span><a class="muted" href="#" style="text-decoration:none">Sign out</a></div>
        </nav></header>
        <main style="padding:2rem 1.5rem" class="stack-6">
          <div class="row" style="justify-content:space-between"><h1 class="h1">Change requests</h1><button class="btn btn-default">New request</button></div>
          <div class="card stack">
            <table><thead><tr><th>Title</th><th>Kind</th><th>Status</th><th class="xs">Updated</th></tr></thead><tbody>
              <tr><td>Retry webhook deliveries</td><td>${pill('chip-destructive', 'bug')}</td><td>${pill('chip-chart-3', 'implementation')}</td><td class="xs muted">4 min ago</td></tr>
              <tr><td>Phase-by-phase plan page</td><td>${pill('chip-success', 'feature')}</td><td>${pill('chip-info', 'waiting for you')}</td><td class="xs muted">1 h ago</td></tr>
              <tr><td>Rename fleet_state</td><td>${pill('chip-muted', 'chore')}</td><td>${pill('chip-success', 'completed')}</td><td class="xs muted">yesterday</td></tr>
            </tbody></table>
          </div>
        </main>
      </div>`,
  },
  {
    path: 'layout/card-and-table',
    group: 'Layout',
    name: 'Card & table',
    subtitle: 'rounded-lg border bg-card p-4 · muted thead · border-b rows',
    width: 720,
    body: `
      <div class="stack-6">
        <div class="card stack">
          <div class="row" style="justify-content:space-between"><h2 class="h3">Design review</h2>${pill('chip-info', 'L2')}</div>
          <p class="sm muted">Two findings survived refutation. The developer sees them next.</p>
          <div class="row-2"><button class="btn btn-outline btn-sm">Open review</button><button class="btn btn-ghost btn-sm">Redo phase</button></div>
        </div>
        <div class="card" style="padding:.75rem">
          <table><thead><tr><th>File</th><th style="width:5rem">Op</th><th style="width:6rem;text-align:right">Lines</th></tr></thead><tbody>
            <tr><td class="mono xs">apps/api/src/features/webhooks/retry.ts</td><td><b class="xs" style="color:var(--success)">A</b></td><td class="mono xs" style="text-align:right"><span style="color:var(--success)">+42</span> <span style="color:var(--destructive)">−0</span></td></tr>
            <tr><td class="mono xs">apps/api/src/features/webhooks/index.ts</td><td><b class="xs" style="color:var(--warning)">M</b></td><td class="mono xs" style="text-align:right"><span style="color:var(--success)">+3</span> <span style="color:var(--destructive)">−7</span></td></tr>
          </tbody></table>
        </div>
      </div>`,
  },
];

// ── Emit ───────────────────────────────────────────────────────────────────

const esc = (s) => s.replaceAll('"', '&quot;');

function page(card) {
  return `<!-- @dsCard group="${esc(card.group)}" name="${esc(card.name)}" subtitle="${esc(card.subtitle)}" width="${card.width}" -->
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${card.name} — RogoRails</title>
<style>
${tokensCss}
${baseCss}
</style>
</head>
<body>
<section class="panel"><div class="cap">light</div>${card.body}</section>
<section class="panel dark"><div class="cap">dark</div>${card.body}</section>
</body>
</html>
`;
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'tokens.css'), tokensCss);

const manifest = [];
for (const card of cards) {
  const file = path.join(outDir, 'components', card.path, 'index.html');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, page(card));
  manifest.push({
    name: card.name,
    subtitle: card.subtitle,
    group: card.group,
    path: `components/${card.path}/index.html`,
    viewport: { width: card.width },
  });
}
writeFileSync(path.join(outDir, 'cards.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const readme = readFileSync(path.join(here, 'README.md'), 'utf8');
writeFileSync(path.join(outDir, 'README.md'), readme);

process.stdout.write(
  `design-system: ${cards.length} cards, ${tokenNames.length} tokens → ${outDir}\n`,
);
