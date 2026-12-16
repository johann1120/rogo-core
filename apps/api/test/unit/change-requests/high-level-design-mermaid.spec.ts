// @vitest-environment jsdom
//
// Each high-level design view as markdown (_plans/high-level-design/plan.md, 2.3), and every
// generated diagram through Mermaid's own parser (2.4: `mermaid.parse` runs in this spec under
// jsdom, the only api spec that needs a DOM).
//
// The labels are the nasty ones on purpose: quotes, brackets, pipes, `#`, braces, semicolons,
// newlines, backticks and Unicode. A `;` in a state diagram's transition label broke the first
// prototype's render; every such character now reaches Mermaid as an entity code, which Mermaid
// decodes when it draws.

import type { HighLevelDesignView, HighLevelDesignViewKind } from '@rogo/api-schemas';
import { designHighLevelDesignSchema, HIGH_LEVEL_DESIGN_VIEW_KINDS } from '@rogo/api-schemas';
import mermaid from 'mermaid';
import { describe, expect, it } from 'vitest';

import type { HighLevelDesignComponent } from '../../../src/change-requests/core/domain/high-level-design-mermaid.js';
import {
  mermaidText,
  OTHER_AREA,
  renderHighLevelDesignView,
} from '../../../src/change-requests/core/domain/high-level-design-mermaid.js';

const NASTY = 'Say "hi" [now] | #1 {x}; a\nb `c` — ünï 支付 🚀';
// The same characters, inside a 40-character cap.
const SHORT = '"a" [b] | #1 {c}; d\ne `f` ü支🚀';

const COMPONENTS: HighLevelDesignComponent[] = [
  { key: 'P1', name: 'Payment service', areas: ['payments'] },
  // Several areas: drawn under its first.
  { key: 'P2', name: 'Invoice "store" [v2]', areas: ['billing', 'payments'] },
  // None: drawn under Other, and Other comes last.
  { key: 'P3', name: 'Ledger; {sync} | #1', areas: [] },
  { key: 'P4', name: 'Ünïcode 支付 🚀' },
];

// Every fixture is a valid design-side view first.
function valid(view: HighLevelDesignView): HighLevelDesignView {
  const parsed = designHighLevelDesignSchema.parse({
    profile: { shape: 'feature', scale: 'large' },
    headline: 'h',
    views: [view],
  });
  const [only] = parsed.views;
  if (only === undefined) throw new Error('no view');
  return only;
}

const VIEWS: Record<HighLevelDesignViewKind, HighLevelDesignView> = {
  change_map: {
    kind: 'change_map',
    title: 'Parts',
    why: 'Where payments live.',
    components: [
      { key: 'P1', change: 'new' },
      { key: 'P2', change: 'changed' },
      { key: 'P3', change: 'removed' },
    ],
    links: [
      { from: 'P1', to: 'P2', label: SHORT, change: 'new' },
      { from: 'P2', to: 'P3', label: 'syncs; nightly', change: 'removed' },
      // A link end the view did not list: drawn, unmarked, in its own area.
      { from: 'P1', to: 'P4', label: 'reads', change: 'unchanged' },
    ],
  },
  flow: {
    kind: 'flow',
    title: 'Paying',
    why: 'The order of calls.',
    actors: ['The person: "payer"', 'P1', 'end'],
    steps: [
      { from: 'The person: "payer"', to: 'P1', what: NASTY, change: 'new' },
      { from: 'P1', to: 'end', what: 'reports %% not a comment', change: 'changed' },
      // A step end that is not an actor gets the next party id.
      { from: 'P1', to: 'GitHub', what: 'posts --> status', change: 'unchanged' },
      { from: 'P1', to: 'P2', what: 'old write', change: 'removed' },
    ],
  },
  lifecycle: {
    kind: 'lifecycle',
    title: 'Payment',
    why: 'Its states.',
    entity: 'Payment',
    states: [
      { name: 'Open', note: 'waiting; not yet "paid"', change: 'unchanged' },
      { name: 'Paid [final]', note: 'line one\nline two', change: 'new' },
    ],
    moves: [
      { from: 'Open', to: 'Paid [final]', when: 'settled; by bank {ok}', change: 'new' },
      // A state the list did not name gets the next state id.
      { from: 'Paid [final]', to: 'Refunded', when: 'refund | #2', change: 'changed' },
    ],
  },
  data_shape: {
    kind: 'data_shape',
    title: 'Invoice',
    why: 'What is stored.',
    entities: [
      {
        name: 'Invoice "v2"',
        change: 'changed',
        fields: [
          { name: 'amount_due', change: 'added', note: 'in cents; never negative' },
          { name: 'paid at (UTC)', change: 'changed', note: '' },
          { name: '2fa', change: 'removed', note: 'moved {elsewhere}' },
          { name: '支付', change: 'unchanged', note: 'kept' },
        ],
      },
      { name: 'Payment', change: 'new', fields: [] },
    ],
  },
  wireframe: {
    kind: 'wireframe',
    title: 'Step card',
    why: 'What the person sees.',
    surface: 'Step card | footer',
    before: [
      {
        label: 'Footer',
        layout: 'row',
        change: 'changed',
        items: [
          { label: 'Redo *all*', type: 'button', change: 'removed', note: 'too | wide' },
          { label: '`Retry`', type: 'link', change: 'moved' },
        ],
      },
    ],
    after: [
      {
        label: 'Footer',
        layout: 'row',
        change: 'changed',
        note: 'one\nline',
        items: [
          { label: 'Redo <step>', type: 'button', change: 'added' },
          { label: '`Retry`', type: 'link', change: 'moved' },
        ],
      },
    ],
  },
  before_after: {
    kind: 'before_after',
    title: 'Guides',
    why: 'Old to new names.',
    surface: 'Repository guides',
    elements: [
      { element: 'CLAUDE.md', change: 'moved', before: 'CLAUDE.md', after: 'AGENTS.md' },
      { element: 'Pipe | name', change: 'added', before: '', after: 'a_b [c]' },
      { element: 'Old note', change: 'removed', before: 'x\ny', after: '' },
    ],
  },
  contract: {
    kind: 'contract',
    title: 'Payment event',
    why: 'What the ledger receives.',
    between: ['P2', 'Bank | API'],
    carries: [
      { item: 'amount', change: 'added', note: 'in cents' },
      { item: 'ref_id', change: 'changed', note: '' },
    ],
  },
  mermaid: {
    kind: 'mermaid',
    title: 'Other',
    why: 'Something else.',
    shows: 'The *retry* timing',
    mermaid: 'gantt\n  title A\n  %% ``` inside\n',
  },
};

const BY_KIND = new Map<string, HighLevelDesignView>(Object.entries(VIEWS));

function render(kind: HighLevelDesignViewKind): string {
  const view = BY_KIND.get(kind);
  if (view === undefined) throw new Error(`no fixture for ${kind}`);
  return renderHighLevelDesignView(valid(view), COMPONENTS);
}

// The diagram inside a generated fence.
function source(markdown: string): string {
  const lines = markdown.split('\n');
  const open = lines.findIndex((line) => /^`{3,}mermaid$/.test(line));
  const close = lines.findLastIndex((line) => /^`{3,}$/.test(line));
  return lines.slice(open + 1, close).join('\n');
}

async function diagramType(markdown: string): Promise<string> {
  return (await mermaid.parse(source(markdown))).diagramType;
}

describe('renderHighLevelDesignView', () => {
  it('change_map: a flowchart, one subgraph per area, keys as ids, Other last', async () => {
    const md = render('change_map');
    expect(md).toMatchInlineSnapshot(`
      "\`\`\`mermaid
      flowchart LR
        subgraph a1["payments"]
          P1["Payment service (new)"]
        end
        subgraph a2["billing"]
          P2["Invoice #34;store#34; #91;v2#93; (changed)"]
        end
        subgraph a3["Other"]
          P3["Ledger#59; #123;sync#125; #124; #35;1 (removed)"]
          P4["Ünïcode 支付 🚀"]
        end
        P1 ==>|"#34;a#34; #91;b#93; #124; #35;1 #123;c#125;#59; d e #96;f#96; ü支🚀 (new)"| P2
        P2 -.->|"syncs#59; nightly (removed)"| P3
        P1 -->|"reads"| P4
      \`\`\`"
    `);
    expect(await diagramType(md)).toBe('flowchart-v2');
  });

  it('flow: a sequence diagram, keys for components and position ids for parties', async () => {
    const md = render('flow');
    expect(md).toMatchInlineSnapshot(`
      "\`\`\`mermaid
      sequenceDiagram
        autonumber
        participant x1 as The person#58; #34;payer#34;
        participant P1 as Payment service
        participant x2 as end
        participant x3 as GitHub
        participant P2 as Invoice #34;store#34; #91;v2#93;
        x1->>P1: Say #34;hi#34; #91;now#93; #124; #35;1 #123;x#125;#59; a b #96;c#96; — ünï 支付 🚀 (new)
        P1->>x2: reports #37;#37; not a comment (changed)
        P1->>x3: posts --#62; status
        P1--xP2: old write (removed)
      \`\`\`"
    `);
    expect(await diagramType(md)).toBe('sequence');
  });

  it('lifecycle: a state diagram with position ids and a `;` in a transition', async () => {
    const md = render('lifecycle');
    expect(md).toMatchInlineSnapshot(`
      "\`\`\`mermaid
      stateDiagram-v2
        state "Open" as s1
        s1 : waiting#59; not yet #34;paid#34;
        state "Paid #91;final#93; (new)" as s2
        s2 : line one line two
        s1 --> s2 : settled#59; by bank #123;ok#125; (new)
        state "Refunded" as s3
        s2 --> s3 : refund #124; #35;2 (changed)
      \`\`\`"
    `);
    expect(await diagramType(md)).toBe('stateDiagram');
  });

  it('data_shape: an ER diagram, identifiers for attribute names, the full name kept', async () => {
    const md = render('data_shape');
    expect(md).toMatchInlineSnapshot(`
      "\`\`\`mermaid
      erDiagram
        e1["Invoice #34;v2#34; (changed)"] {
          added amount_due "in cents#59; never negative"
          changed paid_at_UTC "paid at (UTC)"
          removed f_2fa "2fa#58; moved #123;elsewhere#125;"
          unchanged field "支付#58; kept"
        }
        e2["Payment (new)"]
      \`\`\`"
    `);
    expect(await diagramType(md)).toBe('er');
  });

  it('wireframe: before and after tables, marks kept as words', () => {
    expect(render('wireframe')).toMatchInlineSnapshot(`
      "Surface: Step card \\| footer

      **Before**

      | Region | Item | Type | Change | Note |
      | --- | --- | --- | --- | --- |
      | **Footer** (row) | — | — | changed | — |
      |  | Redo \\*all\\* | button | removed | too \\| wide |
      |  | \\\`Retry\\\` | link | moved | — |

      **After**

      | Region | Item | Type | Change | Note |
      | --- | --- | --- | --- | --- |
      | **Footer** (row) | — | — | changed | one line |
      |  | Redo \\<step\\> | button | added | — |
      |  | \\\`Retry\\\` | link | moved | — |"
    `);
  });

  it('before_after: one table, old → new', () => {
    expect(render('before_after')).toMatchInlineSnapshot(`
      "Surface: Repository guides

      | Element | Change | Before | After |
      | --- | --- | --- | --- |
      | CLAUDE.md | moved | CLAUDE.md | AGENTS.md |
      | Pipe \\| name | added | — | a\\_b \\[c\\] |
      | Old note | removed | x y | — |"
    `);
  });

  it('contract: the two sides by name, and a table of what crosses', () => {
    expect(render('contract')).toMatchInlineSnapshot(`
      "Between **Invoice "store" \\[v2\\]** and **Bank \\| API**

      | Item | Change | Note |
      | --- | --- | --- |
      | amount | added | in cents |
      | ref\\_id | changed | — |"
    `);
  });

  it("mermaid: its line, then its own fence, longer than any backtick run in the model's source", () => {
    expect(render('mermaid')).toMatchInlineSnapshot(`
      "The \\*retry\\* timing

      \`\`\`\`mermaid
      gantt
        title A
        %% \`\`\` inside
      \`\`\`\`"
    `);
  });

  it('covers every kind in the catalog', () => {
    expect(new Set(Object.keys(VIEWS))).toEqual(new Set(HIGH_LEVEL_DESIGN_VIEW_KINDS));
    for (const kind of HIGH_LEVEL_DESIGN_VIEW_KINDS) expect(render(kind)).not.toBe('');
  });

  it('draws a key the parent does not have as its own text, under Other', async () => {
    const md = renderHighLevelDesignView(
      valid({
        kind: 'change_map',
        title: 'Parts',
        why: 'w',
        components: [{ key: 'P9', change: 'new' }],
        links: [],
      }),
      COMPONENTS,
    );
    expect(md).toContain(`subgraph a1["${OTHER_AREA}"]`);
    expect(md).toContain('P9["P9 (new)"]');
    expect(await diagramType(md)).toBe('flowchart-v2');
  });

  it('every nasty label parses in every generated kind, the parser itself not being a no-op', async () => {
    await expect(mermaid.parse('flowchart LR\n  A[[[ -->')).rejects.toThrow();
    for (const kind of ['change_map', 'flow', 'lifecycle', 'data_shape'] as const) {
      const md = render(kind);
      // Outside its entity codes, no `;` and no backtick reaches Mermaid.
      expect(source(md).replaceAll(/#\d+;/g, '')).not.toMatch(/[;`]/);
      await expect(mermaid.parse(source(md))).resolves.toBeTruthy();
    }
  });
});

describe('mermaidText', () => {
  it('writes every syntax character as an entity code, on one line, Unicode kept', () => {
    expect(mermaidText(NASTY)).toMatchInlineSnapshot(
      `"Say #34;hi#34; #91;now#93; #124; #35;1 #123;x#125;#59; a b #96;c#96; — ünï 支付 🚀"`,
    );
  });
});
