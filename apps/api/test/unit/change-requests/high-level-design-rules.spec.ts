// The shared high-level design checks (_plans/high-level-design/plan.md, 2.2) and their two
// adapters: cr-intake's `GateFinding` and the design gate's one folded finding.
//
// Two rules only. `hld_reference_unknown`: a view names a component the parent does not have —
// every key in a change map, and in a flow or contract every string shaped like a key (either
// prefix, on either parent); any other string there is an outside party. `hld_view_empty`: a view
// that marks everything unchanged, or a blank Mermaid source. No rule counts views, forces a kind
// by shape, or checks altitude.

import type {
  HighLevelDesign,
  HighLevelDesignView,
  HighLevelDesignViewOf,
} from '@rogo/api-schemas';
import { designHighLevelDesignSchema, epicHighLevelDesignSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  highLevelDesignGateFinding,
  renderDesignGateFinding,
} from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { fromHighLevelDesignFindings } from '../../../src/change-requests/core/cr-intake/gate/rules.js';
import { checkHighLevelDesign } from '../../../src/change-requests/core/domain/high-level-design.js';

const KEYS = ['P1', 'P2', 'P3'];

function hld(...views: HighLevelDesignView[]): HighLevelDesign {
  // Every fixture is a valid design-side payload first: the checks see only what zod passed.
  return designHighLevelDesignSchema.parse({
    profile: { shape: 'feature', scale: 'medium' },
    headline: 'Payments are recorded against invoices.',
    views,
  });
}

const changeMap: HighLevelDesignViewOf<'change_map'> = {
  kind: 'change_map',
  title: 'Parts',
  why: 'Where payments live.',
  components: [
    { key: 'P1', change: 'new' },
    { key: 'P2', change: 'changed' },
  ],
  links: [{ from: 'P1', to: 'P2', label: 'records', change: 'new' }],
};

const flow: HighLevelDesignViewOf<'flow'> = {
  kind: 'flow',
  title: 'Paying',
  why: 'The order of calls.',
  actors: ['The person', 'P1', 'GitHub'],
  steps: [
    { from: 'The person', to: 'P1', what: 'pays', change: 'new' },
    { from: 'P1', to: 'GitHub', what: 'reports', change: 'unchanged' },
  ],
};

const contract: HighLevelDesignViewOf<'contract'> = {
  kind: 'contract',
  title: 'Payment event',
  why: 'What the ledger receives.',
  between: ['P2', 'Ledger service'],
  carries: [{ item: 'amount', change: 'added', note: 'in cents' }],
};

describe('checkHighLevelDesign', () => {
  it('passes a design whose views name only its components and show a change', () => {
    expect(checkHighLevelDesign(hld(changeMap, flow, contract), { componentKeys: KEYS })).toEqual(
      [],
    );
  });

  it('passes no views at all: the headline can be enough', () => {
    expect(checkHighLevelDesign(hld(), { componentKeys: [] })).toEqual([]);
  });

  describe('hld_reference_unknown', () => {
    it('finds a change map key the parent does not have, once, naming every place', () => {
      const view: HighLevelDesignView = {
        ...changeMap,
        components: [...changeMap.components, { key: 'P7', change: 'new' }],
        links: [{ from: 'P7', to: 'P2', label: 'calls', change: 'new' }],
      };
      const findings = checkHighLevelDesign(hld(view), { componentKeys: KEYS, at: 'highLevel' });
      expect(findings).toEqual([
        {
          rule: 'hld_reference_unknown',
          path: 'highLevel.views[0].components[2].key',
          message:
            'highLevel.views[0].components[2].key and highLevel.views[0].links[0].from name "P7", ' +
            "which is not one of the components' keys (P1, P2, P3). A view draws only the " +
            'components already listed: use one of those keys, or list the component in ' +
            '`components` first.',
        },
      ]);
    });

    it("finds a key-shaped flow actor and step end, and tells an outside party's plain name apart", () => {
      const view: HighLevelDesignView = {
        ...flow,
        actors: ['The person', 'P9', 'GitHub'],
        steps: [
          { from: 'The person', to: 'P9', what: 'pays', change: 'new' },
          { from: 'P9', to: 'GitHub', what: 'reports', change: 'new' },
        ],
      };
      const [finding, ...rest] = checkHighLevelDesign(hld(view), { componentKeys: KEYS });
      expect(rest).toEqual([]);
      expect(finding?.rule).toBe('hld_reference_unknown');
      expect(finding?.path).toBe('views[0].actors[1]');
      expect(finding?.message).toBe(
        'views[0].actors[1], views[0].steps[0].to and views[0].steps[1].from name "P9", which ' +
          "is not one of the components' keys (P1, P2, P3). A view draws only the components " +
          'already listed: use one of those keys, or list the component in `components` first. ' +
          "An outside party (the person, GitHub) is written by its plain name, never in a key's " +
          'shape.',
      );
    });

    it("flags the Epic's K-key in a design's flow: either prefix counts as a reference", () => {
      const view: HighLevelDesignView = { ...flow, actors: ['The person', 'K1', 'P1'] };
      const findings = checkHighLevelDesign(hld(view), { componentKeys: KEYS });
      expect(findings.map((f) => [f.rule, f.path])).toEqual([
        ['hld_reference_unknown', 'views[0].actors[1]'],
      ]);
    });

    it("finds a contract side that is key-shaped but not the parent's", () => {
      const view: HighLevelDesignView = { ...contract, between: ['P4', 'Ledger service'] };
      expect(checkHighLevelDesign(hld(view), { componentKeys: KEYS }).map((f) => f.path)).toEqual([
        'views[0].between[0]',
      ]);
    });

    it('says there are no keys when the parent has none', () => {
      const [finding] = checkHighLevelDesign(hld(changeMap), { componentKeys: [] });
      expect(finding?.message).toContain("is not one of the components' keys (there are none)");
    });

    it('reads Epic plans the same way, with K-keys', () => {
      const epic = epicHighLevelDesignSchema.parse({
        profile: { shape: 'system', scale: 'large' },
        headline: 'Two repositories share one payment contract.',
        views: [
          {
            kind: 'change_map',
            title: 'System',
            why: 'Who changes.',
            components: [{ key: 'K1', change: 'new' }],
            links: [{ from: 'K1', to: 'K3', label: 'calls', change: 'new' }],
          },
        ],
      });
      expect(
        checkHighLevelDesign(epic, { componentKeys: ['K1', 'K2'], at: 'plan.highLevel' }).map(
          (f) => f.path,
        ),
      ).toEqual(['plan.highLevel.views[0].links[0].to']);
    });
  });

  describe('hld_view_empty', () => {
    const cases: [string, HighLevelDesignView][] = [
      [
        'change_map',
        {
          ...changeMap,
          components: [{ key: 'P1', change: 'unchanged' }],
          links: [{ from: 'P1', to: 'P2', label: 'reads', change: 'unchanged' }],
        },
      ],
      ['flow', { ...flow, steps: flow.steps.map((step) => ({ ...step, change: 'unchanged' })) }],
      [
        'wireframe',
        {
          kind: 'wireframe',
          title: 'Card',
          why: 'What the person sees.',
          surface: 'Step card',
          before: [
            {
              label: 'Header',
              layout: 'row',
              change: 'unchanged',
              items: [{ label: 'Title', type: 'heading', change: 'unchanged' }],
            },
          ],
          after: [{ label: 'Header', layout: 'row', change: 'unchanged', items: [] }],
        },
      ],
      [
        'before_after',
        {
          kind: 'before_after',
          title: 'Names',
          why: 'Old to new.',
          surface: 'Guides',
          elements: [{ element: 'Guide', change: 'unchanged', before: 'A', after: 'A' }],
        },
      ],
      [
        'lifecycle',
        {
          kind: 'lifecycle',
          title: 'Payment',
          why: 'Its states.',
          entity: 'Payment',
          states: [
            { name: 'Open', note: '', change: 'unchanged' },
            { name: 'Paid', note: '', change: 'unchanged' },
          ],
          moves: [{ from: 'Open', to: 'Paid', when: 'settled', change: 'unchanged' }],
        },
      ],
      [
        'data_shape',
        {
          kind: 'data_shape',
          title: 'Invoice',
          why: 'What is stored.',
          entities: [
            {
              name: 'Invoice',
              change: 'unchanged',
              fields: [{ name: 'total', change: 'unchanged', note: '' }],
            },
          ],
        },
      ],
      [
        'contract',
        { ...contract, carries: [{ item: 'amount', change: 'unchanged', note: 'in cents' }] },
      ],
      [
        'mermaid',
        {
          kind: 'mermaid',
          title: 'Other',
          why: 'Something else.',
          shows: 'A free diagram.',
          mermaid: '   \n ',
        },
      ],
    ];

    it.each(cases)('finds a %s that shows no change', (kind, view) => {
      const findings = checkHighLevelDesign(hld(view), { componentKeys: KEYS });
      expect(findings).toHaveLength(1);
      expect(findings[0]?.rule).toBe('hld_view_empty');
      expect(findings[0]?.path).toBe('views[0]');
      expect(findings[0]?.message.startsWith(`views[0] (${kind} "`)).toBe(true);
      expect(findings[0]?.message).toContain('or drop the view');
    });

    it('says what to mark, per kind', () => {
      const [first, second] = cases;
      expect(
        checkHighLevelDesign(hld(first?.[1] ?? changeMap), { componentKeys: KEYS })[0]?.message,
      ).toBe(
        'views[0] (change_map "Parts") marks every component and link unchanged, so it shows no ' +
          'change. Mark the components and links that are new, changed or removed, or drop the ' +
          'view if the change has nothing to show here.',
      );
      expect(
        checkHighLevelDesign(hld(second?.[1] ?? flow), { componentKeys: KEYS })[0]?.message,
      ).toBe(
        'views[0] (flow "Paying") marks every step unchanged, so it shows no change. Mark the ' +
          'steps that are new, changed or removed, or drop the view if the change has nothing ' +
          'to show here.',
      );
    });

    it('keeps a view where one mark shows a change', () => {
      const wire: HighLevelDesignView = {
        kind: 'wireframe',
        title: 'Card',
        why: 'What the person sees.',
        surface: 'Step card',
        before: [{ label: 'Header', layout: 'row', change: 'unchanged', items: [] }],
        after: [
          {
            label: 'Header',
            layout: 'row',
            change: 'unchanged',
            items: [{ label: 'Redo', type: 'button', change: 'added' }],
          },
        ],
      };
      expect(checkHighLevelDesign(hld(wire), { componentKeys: KEYS })).toEqual([]);
    });
  });

  it('reports both rules on one view, references first', () => {
    const view: HighLevelDesignView = {
      ...changeMap,
      components: [{ key: 'P8', change: 'unchanged' }],
      links: [],
    };
    expect(
      checkHighLevelDesign(hld(changeMap, view), { componentKeys: KEYS }).map((f) => [
        f.rule,
        f.path,
      ]),
    ).toEqual([
      ['hld_reference_unknown', 'views[1].components[0].key'],
      ['hld_view_empty', 'views[1]'],
    ]);
  });
});

describe('the adapters', () => {
  const view: HighLevelDesignView = {
    ...changeMap,
    components: [{ key: 'P8', change: 'unchanged' }],
    links: [],
  };
  const findings = checkHighLevelDesign(hld(view), { componentKeys: KEYS, at: 'highLevel' });

  it("cr-intake: each finding becomes a GateFinding under the caller's where", () => {
    expect(fromHighLevelDesignFindings('plan', findings)).toEqual(
      findings.map((f) => ({ where: 'plan', rule: f.rule, message: f.message })),
    );
  });

  it('solution design: no finding, no gate finding', () => {
    expect(highLevelDesignGateFinding([])).toBeNull();
  });

  it('solution design: one finding renders bare, in the re-submit voice', () => {
    const [only] = findings;
    const gate = highLevelDesignGateFinding(only === undefined ? [] : [only]);
    expect(gate).not.toBeNull();
    if (gate === null) return;
    expect(renderDesignGateFinding(gate)).toBe(`${only?.message ?? ''} Then re-submit.`);
  });

  it('solution design: several findings fold into one, one bullet each', () => {
    const gate = highLevelDesignGateFinding(findings);
    expect(gate).toEqual({ rule: 'high_level_design', findings });
    if (gate === null) return;
    expect(renderDesignGateFinding(gate)).toBe(
      [
        'The high-level design fails 2 checks. Fix each, then re-submit:',
        ...findings.map((f) => `- ${f.message}`),
      ].join('\n'),
    );
  });
});
