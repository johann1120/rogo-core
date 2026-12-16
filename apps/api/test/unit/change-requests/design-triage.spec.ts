// `design_triage` — the gate rules (G1–G7), the routing derivation, the
// renderer, and the LSP obligation that every canned payload survives its own
// gate. Pure functions with hand-built fixtures: no ports, no worktree.

import type { CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { designTriageContract } from '../../../src/change-requests/core/activities/design-triage/contract.js';
import type { DesignTriageGateContext } from '../../../src/change-requests/core/activities/design-triage/gate.js';
import {
  compiledRigor,
  designTriageGateReason,
} from '../../../src/change-requests/core/activities/design-triage/gate.js';
import { nullDesignTriagePayload } from '../../../src/change-requests/core/activities/design-triage/null-payload.js';
import { renderDesignTriageDocs } from '../../../src/change-requests/core/activities/design-triage/renderers.js';
import {
  deriveAssuranceLevel,
  deriveRouting,
} from '../../../src/change-requests/core/activities/design-triage/routing.js';
import type { SubmitDesignTriageInput } from '../../../src/change-requests/core/activities/design-triage/schema.js';
import { submitDesignTriageSchema } from '../../../src/change-requests/core/activities/design-triage/schema.js';
import type { ContractScenario } from '../../../src/change-requests/core/structured-contract/index.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';

// ── fixtures ───────────────────────────────────────────────────────────────

function area(id: string, rigor: 'minimal' | 'full' | null): CompiledArea {
  return {
    dir: id,
    areas: [id],
    area: id,
    coversSubfolders: true,
    name: id,
    purpose: 'fixture',
    features: [],
    sensitivity: 'normal',
    rigor,
    maturity: null,
    contractSurface: false,
    risk: null,
    parent: null,
    crossCutting: false,
    depth: 0,
    sourceFile: `${id}/_rogo/policy.yaml`,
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

function ctx(over: Partial<DesignTriageGateContext> = {}): DesignTriageGateContext {
  return {
    areaIndex: index(area('arithmetic', null), area('reliability', 'full')),
    assessmentAreas: [{ area: 'arithmetic', role: 'primary' }],
    requirementIds: ['R1', 'R2'],
    acceptedDecisionIds: ['dm-9-queue-over-cron'],
    knownAnalysisKinds: ['threat_model', 'failure_modes', 'capacity'],
    assuranceLevelPin: null,
    documentProfile: {
      schemaVersion: 1,
      profileDigest: 'e3b0c44298fc1c14',
      warnings: [],
      entries: [],
    },
    ...over,
  };
}

function payload(over: Partial<SubmitDesignTriageInput> = {}): SubmitDesignTriageInput {
  return submitDesignTriageSchema.parse({
    request: { restated: ['Add a subtract operation.'] },
    verdict: { depth: 'full', confidence: 'high', reason: ['Public API surface moves.'] },
    rigor: { readings: [{ area: 'arithmetic', rigor: null }], judgedWithoutDeclaredClass: true },
    mustCover: [{ id: 'C1', point: 'How subtraction is exposed', location: 'src/index.js' }],
    requiredAnalyses: [],
    risks: [],
    questions: { forDesign: [], forRequester: [] },
    decisions: [],
    ...over,
  });
}

// ── the wire's tolerance for "nothing proposed" ────────────────────────────

describe('scopeProposal accepts null as absent', () => {
  // Observed on the rig: four identical triage runs passed and the fifth died
  // on `scopeProposal: null` — the model's way of saying it proposes nothing,
  // which `.optional()` rejected. A whole run lost to a synonym for absence.
  it('parses a submission that spells "no proposal" as null', () => {
    expect(() => payload({ scopeProposal: null })).not.toThrow();
  });

  it('reads null exactly as absent — same gate answer, same document', () => {
    const withNull = payload({ scopeProposal: null });
    const absent = payload();
    expect(designTriageGateReason(withNull, ctx())).toBe(designTriageGateReason(absent, ctx()));
    expect(render(withNull)).toBe(render(absent));
  });
});

// ── G2 known analysis contract ─────────────────────────────────────────────

describe('G2 — analysis contract', () => {
  it('allows a demanded analysis the design can discharge', () => {
    const p = payload({
      requiredAnalyses: [{ kind: 'failure_modes', target: 'entry points', reason: 'bad input' }],
    });
    expect(designTriageGateReason(p, ctx())).toBeNull();
  });

  it('rejects a kind the registry does not know', () => {
    const p = payload({
      requiredAnalyses: [{ kind: 'capacity', target: 'x', reason: 'y' }],
    });
    const reason = designTriageGateReason(p, ctx({ knownAnalysisKinds: ['failure_modes'] }));
    expect(reason).toMatch(/capacity/);
  });

  it('rejects demanding an analysis below depth full', () => {
    const p = payload({
      verdict: { depth: 'minimal', confidence: 'high', reason: ['small'] },
      requiredAnalyses: [{ kind: 'failure_modes', target: 'x', reason: 'y' }],
    });
    expect(designTriageGateReason(p, ctx())).toMatch(/FULL design/);
  });
});

// ── G3 rigor floor ─────────────────────────────────────────────────────────

describe('G3 — rigor floor', () => {
  const touchingReliability = ctx({
    assessmentAreas: [{ area: 'reliability', role: 'primary' }],
  });

  it('allows a depth at or above the declared floor', () => {
    const p = payload({
      rigor: {
        readings: [{ area: 'reliability', rigor: 'full' }],
        judgedWithoutDeclaredClass: false,
      },
    });
    expect(designTriageGateReason(p, touchingReliability)).toBeNull();
  });

  it('rejects a depth below the floor the area declares', () => {
    const p = payload({
      verdict: { depth: 'minimal', confidence: 'high', reason: ['looks small'] },
      rigor: {
        readings: [{ area: 'reliability', rigor: 'full' }],
        judgedWithoutDeclaredClass: false,
      },
    });
    const reason = designTriageGateReason(p, touchingReliability);
    expect(reason).toMatch(/reliability/);
    expect(reason).toMatch(/below that floor/);
  });
});

// The assessment's areas, the first primary.
function classified(...ids: string[]): DesignTriageGateContext['assessmentAreas'] {
  return ids.map((id, i) => ({ area: id, role: i === 0 ? 'primary' : 'touched' }));
}

// A minimal triage reading one area with no declared class.
function triage(id: string): SubmitDesignTriageInput {
  return payload({
    verdict: { depth: 'minimal', confidence: 'high', reason: ['small'] },
    rigor: { readings: [{ area: id, rigor: null }], judgedWithoutDeclaredClass: true },
  });
}

// Functional-area-hierarchy 2.2 / 2.4: a functional area's floor is the strictest over every
// folder it covers — its own and its descendants', or its nearest ancestor's when it has none —
// and a former id answers for what it became. Before, it was the defining folder's alone.
describe('G3 — rigor floor over the hierarchy', () => {
  const FILES: Record<string, string> = {
    '_rogo/functional-area-list.yaml': `functionalAreas:
  - id: billing
    name: Billing
    purpose: Money in.
  - id: invoicing
    name: Invoicing
    purpose: Raising invoices.
    parent: billing
    formerly: [invoices]
  - id: invoice-pdf
    name: Invoice PDF
    purpose: Rendering one.
    parent: invoicing
  - id: payments
    name: Payments
    purpose: Taking payment.
    parent: billing
`,
    'server/billing/_rogo/policy.yaml': 'functionalArea: billing\nmaturity: mature\nrisk: low\n',
    'server/invoicing/_rogo/policy.yaml':
      'functionalArea: invoicing\nmaturity: mature\nrisk: low\n',
    'server/payments/_rogo/policy.yaml':
      'functionalArea: payments\nrigor: full\nmaturity: mature\nrisk: low\ncontractSurface: true\n',
  };
  const byPath = new Map(Object.entries(FILES));
  const areaIndex = compileAreaIndexFromFiles([...byPath.keys()], (path) =>
    Promise.resolve(byPath.get(path) ?? null),
  );

  it('a parent answers to the floor a child declares; a child not to its sibling’s', async () => {
    const rigor = compiledRigor({
      areaIndex: await areaIndex,
      assessmentAreas: classified('billing', 'invoicing', 'invoice-pdf', 'invoices', 'gone'),
    });
    expect(Object.fromEntries(rigor)).toEqual({
      billing: 'full',
      invoicing: null,
      // Folderless: its nearest ancestor's coverage (invoicing's), not billing's.
      'invoice-pdf': null,
      // A former id answers for what it became.
      invoices: null,
      gone: null,
    });
  });

  it('rejects a minimal design of the parent whose child declares rigor full', async () => {
    const p = payload({
      verdict: { depth: 'minimal', confidence: 'high', reason: ['looks small'] },
      rigor: { readings: [{ area: 'billing', rigor: 'full' }], judgedWithoutDeclaredClass: false },
    });
    const reason = designTriageGateReason(
      p,
      ctx({ areaIndex: await areaIndex, assessmentAreas: classified('billing') }),
    );
    expect(reason).toMatch(/billing/);
    expect(reason).toMatch(/below that floor/);
  });

  it('the L1 discount holds only when every covered folder earns it', async () => {
    const compiled = await areaIndex;
    expect(deriveAssuranceLevel(triage('invoicing'), compiled)).toBe(1);
    // Folderless leaf: its nearest ancestor's folders, which earn it.
    expect(deriveAssuranceLevel(triage('invoice-pdf'), compiled)).toBe(1);
    // The parent covers payments' contract surface, so it no longer earns it.
    expect(deriveAssuranceLevel(triage('billing'), compiled)).toBe(2);
  });
});

// ── G3b migration floors the depth ─────────────────────────────────────────

describe('G3b — a migration floors the depth at full', () => {
  const migrationRisk = {
    risk: 'Every stored invoice gains a payments field',
    location: 'server/store/db.ts:30',
    kind: 'migration' as const,
  };

  it('rejects a minimal depth when the analyst names a migration risk', () => {
    // The rig's case: no area declares a rigor class, so G3 has no floor to
    // enforce and the depth was pure analyst judgment.
    const p = payload({
      verdict: { depth: 'minimal', confidence: 'high', reason: ['additive field'] },
      risks: [migrationRisk],
    });
    const reason = designTriageGateReason(p, ctx());
    expect(reason).toMatch(/server\/store\/db\.ts:30/);
    expect(reason).toMatch(/one-way door/);
    expect(reason).toMatch(/raise it to 'full'/i);
  });

  it('allows a full depth carrying the same migration risk', () => {
    const p = payload({ risks: [migrationRisk] });
    expect(designTriageGateReason(p, ctx())).toBeNull();
  });

  it('leaves a minimal depth alone when no risk is a migration', () => {
    const p = payload({
      verdict: { depth: 'minimal', confidence: 'high', reason: ['additive field'] },
      risks: [{ ...migrationRisk, kind: 'compatibility' as const }],
    });
    expect(designTriageGateReason(p, ctx())).toBeNull();
  });
});

// ── G4 citation honesty ────────────────────────────────────────────────────

describe('G4 — citation honesty', () => {
  it('rejects a missing reading', () => {
    const p = payload({ rigor: { readings: [], judgedWithoutDeclaredClass: true } });
    expect(designTriageGateReason(p, ctx())).toMatch(/missing: arithmetic/);
  });

  it('rejects a reading for an area the assessment never classified', () => {
    const p = payload({
      rigor: {
        readings: [
          { area: 'arithmetic', rigor: null },
          { area: 'styling', rigor: null },
        ],
        judgedWithoutDeclaredClass: true,
      },
    });
    expect(designTriageGateReason(p, ctx())).toMatch(/styling/);
  });

  it('rejects a misquoted class', () => {
    const p = payload({
      rigor: {
        readings: [{ area: 'reliability', rigor: 'minimal' }],
        judgedWithoutDeclaredClass: false,
      },
    });
    const reason = designTriageGateReason(
      p,
      ctx({ assessmentAreas: [{ area: 'reliability', role: 'primary' }] }),
    );
    expect(reason).toMatch(/misquotes area 'reliability'/);
  });

  it('rejects a judged-without-class flag that contradicts the map', () => {
    const p = payload({
      rigor: {
        readings: [{ area: 'reliability', rigor: 'full' }],
        judgedWithoutDeclaredClass: true,
      },
    });
    const reason = designTriageGateReason(
      p,
      ctx({ assessmentAreas: [{ area: 'reliability', role: 'primary' }] }),
    );
    expect(reason).toMatch(/judgedWithoutDeclaredClass/);
  });

  it('needs no reading for the unmapped pseudo-area', () => {
    const p = payload({ rigor: { readings: [], judgedWithoutDeclaredClass: true } });
    expect(
      designTriageGateReason(p, ctx({ assessmentAreas: [{ area: 'unmapped', role: 'primary' }] })),
    ).toBeNull();
  });
});

// ── G5 assumptions ─────────────────────────────────────────────────────────

describe('G5 — assumption present', () => {
  it('allows a blocking question with no assumption', () => {
    const p = payload({
      questions: {
        forDesign: [],
        forRequester: [{ id: 'RQ1', question: 'Which currency?', blocking: true }],
      },
    });
    expect(designTriageGateReason(p, ctx())).toBeNull();
  });

  it('rejects a non-blocking question with no assumption to proceed on', () => {
    const p = payload({
      questions: {
        forDesign: [],
        forRequester: [{ id: 'RQ1', question: 'Which currency?', blocking: false }],
      },
    });
    expect(designTriageGateReason(p, ctx())).toMatch(/RQ1/);
  });
});

// ── G6 scope-verb grounding ────────────────────────────────────────────────

describe('G6 — scope verbs', () => {
  it('allows a split over real requirement ids', () => {
    const p = payload({
      scopeProposal: {
        verb: 'split',
        slices: [
          { title: 'A', rationale: 'a', requirementIds: ['R1'] },
          { title: 'B', rationale: 'b', requirementIds: ['R2'] },
        ],
      },
    });
    expect(designTriageGateReason(p, ctx())).toBeNull();
  });

  it('rejects a split naming a requirement that does not exist', () => {
    const p = payload({
      scopeProposal: {
        verb: 'split',
        slices: [
          { title: 'A', rationale: 'a', requirementIds: ['R1'] },
          { title: 'B', rationale: 'b', requirementIds: ['R99'] },
        ],
      },
    });
    expect(designTriageGateReason(p, ctx())).toMatch(/R99/);
  });

  it('cannot check a split when nothing upstream recorded a requirement set', () => {
    // The one membership rule (`unknownRequirementIds`): an unknown set skips
    // the check — "we failed to look" is not evidence a slice invented an id.
    const p = payload({
      scopeProposal: {
        verb: 'split',
        slices: [
          { title: 'A', rationale: 'a', requirementIds: ['R1'] },
          { title: 'B', rationale: 'b', requirementIds: ['R99'] },
        ],
      },
    });
    expect(designTriageGateReason(p, ctx({ requirementIds: [] }))).toBeNull();
  });

  it('allows a decline citing an accepted decision', () => {
    const p = payload({
      scopeProposal: {
        verb: 'decline',
        contradictsDecision: 'dm-9-queue-over-cron',
        reason: ['Settled in CR-9.'],
      },
    });
    expect(designTriageGateReason(p, ctx())).toBeNull();
  });

  it('rejects a decline citing a decision nobody made', () => {
    const p = payload({
      scopeProposal: {
        verb: 'decline',
        contradictsDecision: 'dm-99-invented',
        reason: ['Because.'],
      },
    });
    expect(designTriageGateReason(p, ctx())).toMatch(/dm-99-invented/);
  });

  it('leaves defer ungrounded on purpose — the event is prose', () => {
    const p = payload({
      scopeProposal: { verb: 'defer', untilEvent: 'after the migration', reason: ['ordering'] },
    });
    expect(designTriageGateReason(p, ctx())).toBeNull();
  });
});

// ── G7 supersedes ──────────────────────────────────────────────────────────

describe('G7 — supersedes real', () => {
  const decision = {
    slug: 'subtract-in-core',
    title: 'Subtraction lives in core',
    context: 'Two call sites wanted it.',
    decision: 'Put it in core.',
    consequences: 'One implementation.',
    reversibility: 'two_way' as const,
    areas: [],
    tags: [],
  };

  it('allows a decision superseding an accepted one', () => {
    const p = payload({
      decisions: [{ ...decision, supersedes: 'dm-9-queue-over-cron' }],
    });
    expect(designTriageGateReason(p, ctx())).toBeNull();
  });

  it('rejects a decision superseding one that does not exist', () => {
    const p = payload({ decisions: [{ ...decision, supersedes: 'dm-404-nope' }] });
    expect(designTriageGateReason(p, ctx())).toMatch(/dm-404-nope/);
  });
});

// ── routing ────────────────────────────────────────────────────────────────

describe('deriveRouting', () => {
  it('hoists the depth — the level, which is the whole verdict', () => {
    const p = payload({
      verdict: { depth: 'minimal', confidence: 'high', reason: ['typo'] },
      mustCover: [],
    });
    expect(deriveRouting(p)).toEqual({ depth: 'minimal', rigorFloor: null });
  });

  it('reports the strongest floor the readings carry', () => {
    const p = payload({
      rigor: {
        readings: [
          { area: 'arithmetic', rigor: 'minimal' },
          { area: 'reliability', rigor: 'full' },
        ],
        judgedWithoutDeclaredClass: false,
      },
    });
    expect(deriveRouting(p).rigorFloor).toBe('full');
  });

  it('reports a full floor for a migration even when no area declares a class', () => {
    // Otherwise the doc says "no floor" while G3b had just enforced one.
    const p = payload({
      risks: [
        { risk: 'stored shape changes', location: 'server/store/db.ts:30', kind: 'migration' },
      ],
    });
    expect(deriveRouting(p).rigorFloor).toBe('full');
  });
});

// ── renderer ───────────────────────────────────────────────────────────────

function render(p: SubmitDesignTriageInput): string {
  const docs = renderDesignTriageDocs({
    crNumber: 7,
    crSlug: 'add-subtract',
    crTitle: 'Add subtract',
    payload: p,
    routing: deriveRouting(p),
    today: '2026-08-24',
  });
  expect(docs).toHaveLength(1);
  expect(docs[0]?.relativePath).toBe('_rogo/change-requests/CR-7-add-subtract/design/triage.md');
  expect(docs[0]?.artifactType).toBe('design_triage_doc');
  return docs[0]?.content ?? '';
}

describe('renderDesignTriageDocs', () => {
  it('renders the full document', () => {
    const md = render(
      payload({
        requiredAnalyses: [
          { kind: 'failure_modes', target: 'entry points', reason: 'bad input history' },
        ],
        risks: [{ risk: 'Format is depended on', location: 'src/index.js', kind: 'compatibility' }],
        questions: {
          forDesign: [{ id: 'Q1', question: 'Reserved names?' }],
          forRequester: [
            {
              id: 'RQ1',
              question: 'Show in summary?',
              blocking: false,
              assumptionIfUnanswered: 'Yes, like the existing one.',
            },
          ],
        },
      }),
    );
    expect(md).toMatchInlineSnapshot(`
      "# Design triage — CR-7 Add subtract

      ## Request

      - Add a subtract operation.

      ## Verdict

      **full** (confidence: high) — Public API surface moves.

      ## Rigor

      No touched area declares a rigor class — depth judged by the analyst.

      ## The design must cover

      - [ ] C1 — How subtraction is exposed (src/index.js)

      ## Required analyses

      - **failure_modes** on entry points — bad input history

      ## Risks

      - **compatibility** at src/index.js — Format is depended on

      ## Questions — design settles

      - Q1 — Reserved names?

      ## Questions — for the requester

      - RQ1 — Show in summary? · assumes if unanswered: Yes, like the existing one.
      "
    `);
  });

  it('names empty sections explicitly rather than omitting them', () => {
    const md = render(
      payload({
        verdict: { depth: 'minimal', confidence: 'high', reason: ['typo'] },
        mustCover: [],
      }),
    );
    expect(md).toContain('Nothing — no obligations beyond the depth verdict.');
    expect(md).toContain('None demanded.');
    expect(md).toContain('None identified at triage.');
  });

  it('states the depth plainly — there is no skip to warn about', () => {
    const md = render(
      payload({
        verdict: { depth: 'minimal', confidence: 'low', reason: ['probably nothing'] },
        mustCover: [],
      }),
    );
    expect(md).toContain('**minimal** (confidence: low)');
    expect(md).not.toContain('Awaiting human confirm');
  });

  it('reports the applied floor when areas declared one', () => {
    const md = render(
      payload({
        rigor: {
          readings: [{ area: 'reliability', rigor: 'full' }],
          judgedWithoutDeclaredClass: false,
        },
      }),
    );
    expect(md).toContain('- reliability — declared rigor: full');
    expect(md).toContain('Floor applied: full');
  });

  it('renders a scope proposal under its never-auto-applied banner', () => {
    const md = render(
      payload({
        scopeProposal: {
          verb: 'decline',
          contradictsDecision: 'dm-9-queue-over-cron',
          reason: ['Settled in CR-9.'],
        },
      }),
    );
    expect(md).toContain('> Proposed to the human — never auto-applied.');
    expect(md).toContain('**decline** — contradicts accepted decision `dm-9-queue-over-cron`');
  });
});

// ── null payloads (conventions L) ──────────────────────────────────────────

describe('null payloads', () => {
  const scenarios: ContractScenario[] = ['minimal', 'full'];

  // 15-functional-domain-gates: the Null intake names the map's top-level functional area on a mapped
  // repository, so the canned triage owes a reading for it. The Null host does not normalise; the
  // contract's `nullPayload` fills `rigor` as `normalise` does for a real submit.
  it.each(
    scenarios,
  )('%s through the contract reads every classified area and passes', (scenario) => {
    const mapped = ctx({ requirementIds: ['R1', 'R2'], acceptedDecisionIds: [] });
    expect(designTriageGateReason(nullDesignTriagePayload(scenario), mapped)).toMatch(
      /missing: arithmetic/,
    );
    const canned = designTriageContract.nullPayload(scenario, mapped);
    expect(canned.rigor).toEqual({
      readings: [{ area: 'arithmetic', rigor: null }],
      judgedWithoutDeclaredClass: true,
    });
    expect(designTriageGateReason(canned, mapped)).toBeNull();
    expect(canned.verdict.depth).toBe(scenario);
  });
});
