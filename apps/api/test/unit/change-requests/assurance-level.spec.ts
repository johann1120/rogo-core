// The assurance level (review-levels Phase 2): the floor, the monotonic
// raise, the escape hatch, and the two derivations that feed them.
//
// The properties worth pinning are the ones a later phase would break
// quietly: that an absent level is 2 and never 1, that a raise is a max and
// never an assignment, that a pin is not raisable, and that unlabelled code
// cannot earn the L1 discount.

import type { CompiledArea, CompiledAreaIndex, SubmitDesignTriageInput } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { deriveAssuranceLevel } from '../../../src/change-requests/core/activities/design-triage/routing.js';
import {
  ASSURANCE_LEVEL_KEY,
  ASSURANCE_PINNED_KEY,
  DEFAULT_ASSURANCE_LEVEL,
  hoistedAssuranceLevel,
  hoistedAssurancePinned,
  hoistedTouchedAreas,
  raiseAssurance,
  resolveAssurance,
} from '../../../src/change-requests/core/domain/assurance-level.js';
import { touchedAreasOf } from '../../../src/governance/core/code-map-driven-governance/touched-areas.js';

function area(id: string, over: Partial<CompiledArea> = {}): CompiledArea {
  return {
    dir: id,
    areas: [],
    area: id,
    coversSubfolders: true,
    name: id,
    purpose: '',
    features: [],
    sensitivity: 'normal',
    rigor: null,
    maturity: 'mature',
    contractSurface: false,
    risk: 'low',
    parent: null,
    crossCutting: false,
    depth: 0,
    sourceFile: `${id}/_rogo/policy.yaml`,
    ...over,
  };
}

function index(...areas: CompiledArea[]): CompiledAreaIndex {
  return {
    format: areas.length > 0 ? 'folders' : 'none',
    areas,
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  };
}

function triage(over: Partial<SubmitDesignTriageInput> = {}): SubmitDesignTriageInput {
  return {
    request: { restated: ['x'] },
    verdict: { depth: 'minimal', confidence: 'high', reason: ['small'] },
    rigor: { readings: [{ area: 'billing', rigor: null }], judgedWithoutDeclaredClass: false },
    mustCover: [],
    requiredAnalyses: [],
    risks: [],
    questions: { forDesign: [], forRequester: [] },
    decisions: [],
    ...over,
  };
}

describe('the floor and the raise', () => {
  it('resolves to L2 when nothing hoisted a level', () => {
    expect(resolveAssurance([null, {}, { depth: 'minimal' }])).toEqual({
      level: DEFAULT_ASSURANCE_LEVEL,
      pinned: false,
    });
    expect(DEFAULT_ASSURANCE_LEVEL).toBe(2);
  });

  it('takes the first hoisted level, then only ever raises it', () => {
    expect(
      resolveAssurance([{ [ASSURANCE_LEVEL_KEY]: 1 }, { [ASSURANCE_LEVEL_KEY]: 3 }]).level,
    ).toBe(3);
    expect(
      resolveAssurance([{ [ASSURANCE_LEVEL_KEY]: 3 }, { [ASSURANCE_LEVEL_KEY]: 1 }]).level,
    ).toBe(3);
  });

  it('lets a hoisted L1 win over the default floor', () => {
    expect(resolveAssurance([{ [ASSURANCE_LEVEL_KEY]: 1 }]).level).toBe(1);
  });

  it('raiseAssurance is max, not assignment', () => {
    expect(raiseAssurance(3, 1)).toBe(3);
    expect(raiseAssurance(1, 2)).toBe(2);
  });

  it('a pin wins outright and is reported as pinned', () => {
    const resolved = resolveAssurance([
      { [ASSURANCE_LEVEL_KEY]: 3 },
      { [ASSURANCE_LEVEL_KEY]: 1, [ASSURANCE_PINNED_KEY]: true },
    ]);
    expect(resolved).toEqual({ level: 1, pinned: true });
  });

  it('ignores a hoisted value that is not a level', () => {
    expect(resolveAssurance([{ [ASSURANCE_LEVEL_KEY]: 'high' }]).level).toBe(2);
    expect(resolveAssurance([{ [ASSURANCE_LEVEL_KEY]: 4 }]).level).toBe(2);
  });

  // Plan 2.4: the level and its pin read through `projectStepOutput` — a level record's
  // `forWorkflow` part first, a flat record's top level after.
  it('reads a level and its pin from forWorkflow first, the top level after', () => {
    expect(hoistedAssuranceLevel({ forWorkflow: { [ASSURANCE_LEVEL_KEY]: 1 } })).toBe(1);
    expect(
      hoistedAssuranceLevel({
        [ASSURANCE_LEVEL_KEY]: 3,
        forWorkflow: { [ASSURANCE_LEVEL_KEY]: 1 },
      }),
    ).toBe(1);
    expect(hoistedAssuranceLevel({ [ASSURANCE_LEVEL_KEY]: 3, forWorkflow: {} })).toBe(3);
    expect(hoistedAssurancePinned({ forWorkflow: { [ASSURANCE_PINNED_KEY]: true } })).toBe(true);
    expect(
      hoistedAssurancePinned({
        [ASSURANCE_PINNED_KEY]: true,
        forWorkflow: { [ASSURANCE_PINNED_KEY]: false },
      }),
    ).toBe(false);
    expect(
      resolveAssurance([
        { forWorkflow: { [ASSURANCE_LEVEL_KEY]: 3 } },
        { forWorkflow: { [ASSURANCE_LEVEL_KEY]: 1, [ASSURANCE_PINNED_KEY]: true } },
      ]),
    ).toEqual({ level: 1, pinned: true });
  });

  it('reads hoisted areas, and nothing else', () => {
    expect(hoistedTouchedAreas({ touchedAreas: ['billing', 7, null] })).toEqual(['billing']);
    expect(hoistedTouchedAreas({})).toEqual([]);
  });
});

describe('deriveAssuranceLevel (design triage)', () => {
  const mapped = index(area('billing'));

  it('grants L1 when every discount condition holds', () => {
    expect(deriveAssuranceLevel(triage(), mapped)).toBe(1);
  });

  it('refuses the discount to an unlabelled area', () => {
    expect(deriveAssuranceLevel(triage(), index())).toBe(2);
  });

  it('refuses the discount when more than one area is touched', () => {
    const two = triage({
      rigor: {
        readings: [
          { area: 'billing', rigor: null },
          { area: 'login', rigor: null },
        ],
        judgedWithoutDeclaredClass: false,
      },
    });
    expect(deriveAssuranceLevel(two, index(area('billing'), area('login')))).toBe(2);
  });

  // five-signal-design-triage Phase 2: how much DESIGN a change needs is not
  // the same question as how independent its REVIEWER must be. A thoroughly
  // designed change in one mature, low-risk, non-contract area still earns the
  // discount — what denies it is what the change MOVES.
  it('lets a full-depth design keep the discount — depth no longer bears on the level', () => {
    const full = triage({ verdict: { depth: 'full', confidence: 'high', reason: ['big'] } });
    expect(deriveAssuranceLevel(full, mapped)).toBe(1);
  });

  // cr-throughput-review-and-verification 5.1: a door the triage already knows raises the CR to L3.
  it('escalates to L3 on a one-way door, at any depth', () => {
    const oneWay = triage({
      decisions: [
        {
          slug: 'store-the-new-shape',
          title: 'Store the new shape',
          context: 'Existing rows do not carry it.',
          decision: 'Write it on every new row.',
          consequences: 'Old rows stay without it.',
          reversibility: 'one_way',
          areas: [],
          tags: [],
        },
      ],
    });
    expect(deriveAssuranceLevel(oneWay, mapped)).toBe(3);
  });

  it('refuses the discount to a contract surface, a legacy area, or a risky one', () => {
    expect(deriveAssuranceLevel(triage(), index(area('billing', { contractSurface: true })))).toBe(
      2,
    );
    expect(deriveAssuranceLevel(triage(), index(area('billing', { maturity: 'legacy' })))).toBe(2);
    expect(deriveAssuranceLevel(triage(), index(area('billing', { risk: 'high' })))).toBe(2);
  });

  // cr-throughput-review-and-verification 5.1 reversed this: it used to be "escalates to L3
  // when a touched area declares rigor: full". An area's class is the strictest over every
  // folder it covers; the developer's diff decides L3 from the folders it actually touched
  // (touched-areas-escalation.baseline.spec.ts). The class still floors the design depth (G3).
  it('does not escalate to L3 when a touched area declares rigor: full — the diff decides', () => {
    const declared = triage({
      rigor: { readings: [{ area: 'billing', rigor: 'full' }], judgedWithoutDeclaredClass: false },
    });
    expect(
      deriveAssuranceLevel(declared, index(area('billing', { rigor: 'full', risk: 'high' }))),
    ).toBe(2);
  });

  // With the escalation gone, a `full` reading still refuses the discount: a `full` area whose
  // every folder is mature, low-risk and no contract surface stays at L2, never L1.
  it('refuses the discount to a rigor: full area that meets every other condition', () => {
    const declared = triage({
      rigor: { readings: [{ area: 'billing', rigor: 'full' }], judgedWithoutDeclaredClass: false },
    });
    expect(deriveAssuranceLevel(declared, index(area('billing', { rigor: 'full' })))).toBe(2);
  });

  it('escalates to L3 on a migration risk, discount conditions or not', () => {
    const migrating = triage({
      risks: [
        { risk: 'backfills the ledger', location: 'prisma/schema.prisma', kind: 'migration' },
      ],
    });
    expect(deriveAssuranceLevel(migrating, mapped)).toBe(3);
  });
});

describe('touchedAreasOf (developer)', () => {
  const mapped = index(area('billing', { dir: 'src/billing' }), area('core', { dir: 'src/core' }));

  it('names the declared areas the change landed in, sorted', () => {
    expect(touchedAreasOf(mapped, ['src/core/a.ts', 'src/billing/b.ts']).areas).toEqual([
      'billing',
      'core',
    ]);
  });

  it('reports unclaimed for a file no area covers', () => {
    expect(touchedAreasOf(mapped, ['scripts/x.sh']).areas).toEqual(['unclaimed']);
  });

  it('demands L3 when a touched area declares rigor: full', () => {
    const strict = index(area('billing', { dir: 'src/billing', rigor: 'full' }));
    expect(touchedAreasOf(strict, ['src/billing/b.ts']).level).toBe(3);
  });

  it('demands nothing when no touched area declares a floor', () => {
    expect(touchedAreasOf(mapped, ['src/core/a.ts']).level).toBeNull();
  });

  // Functional-area-hierarchy 2.2: a folder may carry several functional areas — each counts.
  it('names every functional area of a file whose folder carries several', () => {
    const shared = index(
      area('billing', { dir: 'src/billing', areas: ['billing', 'reports'] }),
      area('core', { dir: 'src/core' }),
    );
    expect(touchedAreasOf(shared, ['src/billing/b.ts', 'src/core/a.ts']).areas).toEqual([
      'billing',
      'core',
      'reports',
    ]);
  });

  // Functional-area-hierarchy 2.2 (decision 1.5): with a central list, a file only the root's
  // policy governs is unclaimed, though the root names `shared`.
  it('reports unclaimed for a file only the root policy governs in the central format', () => {
    const central: CompiledAreaIndex = {
      ...index(area('shared', { dir: '' }), area('billing', { dir: 'src/billing' })),
      format: 'central',
    };
    expect(touchedAreasOf(central, ['README.md', 'src/billing/b.ts']).areas).toEqual([
      'billing',
      'unclaimed',
    ]);
  });
});
