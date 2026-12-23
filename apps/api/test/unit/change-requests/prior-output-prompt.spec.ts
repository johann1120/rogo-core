// Each fact reaches a step once, in the form it uses (pipeline-efficiency #11).
//
// The prior outputs an activity declared are inlined into its prompt as JSON.
// On CR-3 that was 107–152 KB in every design review and planner — pretty-
// printed, with the design's payload a second time beside the rendered design
// documents the same prompt told the step to read. Three things shrink it:
//
// - the JSON is compact;
// - a value shown twice is shown once (a hoisted field equal to the payload's,
//   `structuredVerdict` = `payload`, the payload's `documentConformance`
//   beside the hoisted, stamped copy);
// - a consumer that declares `priorOutputPrompt` on its definition sees only
//   the fields it names.
//
// Only the prompt changes. The record the step receives — which its gate
// context and its prompt brief read — is never touched, and that is pinned
// here too. The CR-3 part builds each consumer's prior-output section from
// the develop DB's stored records (`test/fixtures/prior-outputs/cr-3/`; only
// persistence keys, `submitted` = `payload`, and the rendered documents'
// bodies — never inlined, headings kept for the anchors — are trimmed) and
// pins its size loosely, so it cannot silently grow back.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  ACTIVITY_TYPES,
  activityPriorOutputPrompt,
  activityTypeDefinition,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { renderDesignReviewBrief } from '../../../src/change-requests/core/activities/design-review/roster.js';
import { renderDesignReviewTargets } from '../../../src/change-requests/core/activities/design-review/targets.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { contextRequirementsSchema } from '../../../src/change-requests/core/domain/context-requirement-schema.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { priorOutputDirectivesAt } from '../../../src/change-requests/core/review-protocol/roster.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  PROMPT_SECTION_BUDGET_BYTES,
  userMessageSections,
} from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import {
  priorOutputSectionText,
  promptView,
} from '../../../src/change-requests/infrastructure/agents/execution/prior-output-prompt.js';
import { largeCompletionOutput } from '../../_helpers/developer-prompt-context.js';

beforeAll(() => {
  registerActivityContracts();
});

type Outputs = Record<string, Record<string, unknown>>;

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/prior-outputs/cr-3',
);

function cr3(type: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(path.join(FIXTURES, `${type}.json`), 'utf8')) as Record<
    string,
    unknown
  >;
}

// What the gatherer hands `type` on CR-3: every prior output it declares that
// CR-3 recorded (no design_review_l1 — CR-3 reviewed at L2).
function cr3PriorOutputs(type: string): Outputs {
  const recorded = new Set([
    'request_intake',
    'design_triage',
    'solution_architect',
    'planning_triage',
    'release_planner',
  ]);
  // A directive on a side of the activity's gate (`of`) names the default tables' gate's doers.
  const declared = contextRequirementsSchema
    .parse(activityTypeDefinition(type)?.contextRequirements ?? [])
    .flatMap((req) =>
      req.kind === 'prior_output'
        ? priorOutputDirectivesAt(req, type).map((named) => named.activity_type)
        : [],
    );
  return Object.fromEntries(
    declared.filter((prior) => recorded.has(prior)).map((prior) => [prior, cr3(prior)]),
  );
}

function context(activityType: string, priorOutputs: Outputs): AgentContext {
  const def = activityTypeDefinition(activityType);
  return {
    correlationId: 'corr-1',
    activityType,
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-3',
    changeRequestNumber: 3,
    changeRequestTitle: 'Record payments against invoices',
    changeRequestSlug: 'record-payments',
    changeRequestBranch: 'feature/cr-3-record-payments',
    repositoryId: 'repo-1',
    repositoryName: 'rogo-mvp-test',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-3-record-payments',
    activityRole: def?.role ?? 'analyst',
    activityOutputShape: def?.outputShape ?? 'structured',
    structuredContract: def?.structuredContract ?? null,
    stepKey: 'step-1/cycle-1',
    priorOutputs,
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
  };
}

// The objects the section inlines, keyed by prior activity type. A block is
// its `### <type>` heading, a blank line, the fence, and one line of JSON.
function blocks(text: string | null): Record<string, Record<string, unknown>> {
  const lines = (text ?? '').split('\n');
  return Object.fromEntries(
    lines.flatMap((line, i) => {
      if (!line.startsWith('### ')) return [];
      const json = lines.at(i + 3);
      const type = line.slice(4).split(' ')[0] ?? '';
      return json === undefined ? [] : [[type, JSON.parse(json) as Record<string, unknown>]];
    }),
  );
}

function sorted(list: Iterable<string>): string[] {
  return [...list].toSorted((a, b) => a.localeCompare(b));
}

function ids(list: { id: string }[] | undefined): string[] {
  return (list ?? []).map((entry) => entry.id);
}

function bytes(text: string | null): number {
  return text === null ? 0 : Buffer.byteLength(text, 'utf8');
}

// ── the generic rules ────────────────────────────────────────────────────────

describe('promptView — what every prompt drops', () => {
  it('prints compact JSON, one object per block', () => {
    const text = priorOutputSectionText('design_triage', {
      request_intake: { summary: 'ok', payload: { requirements: [{ id: 'R1' }] } },
    });
    expect(text).toContain(
      '```json\n{"summary":"ok","payload":{"requirements":[{"id":"R1"}]}}\n```',
    );
  });

  it('drops a hoisted field equal to the payload field of the same name', () => {
    const areas = [{ area: 'invoicing', role: 'primary' }];
    const shown = promptView({ areas, verdict: 'proceed', payload: { areas, verdict: { a: 1 } } });
    expect(shown).toEqual({ verdict: 'proceed', payload: { areas, verdict: { a: 1 } } });
  });

  it("drops a reviewer's `structuredVerdict` when it is the payload, and keeps it when not", () => {
    const payload = { verdict: 'approve', comments: [] };
    expect(promptView({ decision: 'approved', structuredVerdict: payload, payload })).toEqual({
      decision: 'approved',
      payload,
    });
    const human = { verdict: 'revise', comments: [{ id: 'c1' }] };
    expect(promptView({ structuredVerdict: human, payload })).toEqual({
      structuredVerdict: human,
      payload,
    });
  });

  it("shows the stamped `documentConformance` once — the hoisted rows, not the payload's", () => {
    const row = { documentId: 'arch.layering', status: 'holds', locator: 'server/a.ts' };
    const stamped = [{ ...row, severity: 'blocking', verified: 'checked' }];
    const output = { documentConformance: stamped, payload: { documentConformance: [row], x: 1 } };
    expect(promptView(output)).toEqual({ documentConformance: stamped, payload: { x: 1 } });
    // A view that leaves the stamped copy out keeps the payload's rows, rather
    // than showing neither.
    expect(promptView(output, { payload: 'all', hoisted: [] })).toEqual({
      payload: { documentConformance: [row], x: 1 },
    });
  });

  it('still names rendered documents instead of inlining them, and omits draft state', () => {
    const shown = promptView({
      prompt: 'the seed prompt',
      rejections: [],
      renderedDocuments: { 'risks.md': '# long', 'design.md': '# long' },
      payload: { a: 1 },
      submitted: { a: 1 },
    });
    expect(shown).toEqual({
      renderedDocuments:
        '[delivered as files — read them from the paths listed under "Change-request documents": design.md, risks.md]',
      payload: { a: 1 },
    });
  });
});

describe('promptView — a consumer view', () => {
  const output = {
    summary: 's',
    depth: 'full',
    documentConformance: [{ documentId: 'd', status: 'holds' }],
    renderedDocuments: { 'design.md': '# d' },
    payload: { components: ['big'], risks: [{ id: 'RK1' }], derivedRequirements: [{ id: 'D1' }] },
  };

  it('shows only the payload and hoisted fields it names', () => {
    expect(
      promptView(output, { payload: ['risks', 'derivedRequirements'], hoisted: ['depth'] }),
    ).toEqual({
      depth: 'full',
      payload: { risks: [{ id: 'RK1' }], derivedRequirements: [{ id: 'D1' }] },
    });
  });

  it('leaves the payload key out when no payload field is shown', () => {
    expect(promptView(output, { payload: [], hoisted: ['summary'] })).toEqual({ summary: 's' });
  });

  it("applies to the interactive intake's `submitted` shape too", () => {
    expect(
      promptView(
        { shape: 'assessment', submitted: { requirements: ['R1'], smells: ['long'] } },
        { payload: ['requirements'], hoisted: [] },
      ),
    ).toEqual({ submitted: { requirements: ['R1'] } });
  });

  it('marks a projected block, and leaves a block with nothing to show out', () => {
    const text = priorOutputSectionText('plan_review_l1', {
      solution_architect: output,
      planning_triage: { payload: { phases: [] } },
      // Nothing plan review's view names is on this record.
      request_intake: { verdict: 'proceed' },
    });
    expect(text).toContain('### solution_architect (the fields this step works from)');
    expect(text).toContain('### planning_triage\n');
    expect(text).not.toContain('### request_intake');
    expect(
      priorOutputSectionText('plan_review_l1', { request_intake: { verdict: 'x' } }),
    ).toBeNull();
  });

  it('never changes the record the step receives — its gate context reads that', () => {
    const priorOutputs = {
      solution_architect: structuredClone(output),
      design_triage: { depth: 'full', payload: { mustCover: [], decisions: [{ slug: 'x' }] } },
    };
    const before = structuredClone(priorOutputs);
    userMessageSections(context('design_review_l2', priorOutputs));
    expect(priorOutputs).toEqual(before);
  });

  it('gives the final review the scope verdict once — as its section, not as JSON', () => {
    const scopeVerdict = { kind: 'unclassified', reason: 'no intake areas', changedFiles: 3 };
    const sections = userMessageSections(
      context('cr_reviewer', {
        phase_committer: { summary: 'committed abc', sha: 'abc', committed: true, scopeVerdict },
      }),
    );
    const prior = sections.find((section) => section.name === 'prior_output')?.text ?? '';
    expect(blocks(prior)['phase_committer']).toEqual({
      summary: 'committed abc',
      sha: 'abc',
      committed: true,
    });
    expect(sections.map((section) => section.name)).toContain('scope_evidence');
  });
});

// ── the declared views ───────────────────────────────────────────────────────

// Top-level fields of a contract's payload schema — an object, or every
// option of a union.
function payloadFields(schema: z.ZodType): Set<string> {
  if (schema instanceof z.ZodObject) return new Set(Object.keys(schema.shape));
  if (schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion) {
    return new Set((schema.options as z.ZodType[]).flatMap((option) => [...payloadFields(option)]));
  }
  throw new Error(`payloadFields: unhandled schema ${schema.constructor.name}`);
}

describe('priorOutputPrompt on the definitions', () => {
  // A view is declared by prior activity type, or by the side of the reviewer's gate
  // (`priorOutputPromptBySide`, plan-review-on-the-shared-doer-reviewer-base 5.2).
  const withViews = ACTIVITY_TYPES.filter(
    (def) => def.priorOutputPrompt !== undefined || def.priorOutputPromptBySide !== undefined,
  );

  it('is declared by the reviewers, the planners and the final review', () => {
    expect(sorted(withViews.map((def) => def.type))).toEqual(
      sorted([
        'code_review_l1',
        'code_review_l2',
        'code_review_l3',
        'cr_reviewer',
        'design_review_l1',
        'design_review_l2',
        'design_review_l3',
        'detailed_design_review_l1',
        'detailed_design_review_l2',
        'detailed_design_review_l3',
        'plan_review_l1',
        'plan_review_l2',
        'plan_review_l3',
        'planning_triage',
        'release_planner',
        'test_determination',
      ]),
    );
  });

  it.each(
    withViews.map((def) => [def.type, def] as const),
  )('%s shapes only prior outputs it declares, by fields its producers submit', (_type, def) => {
    const declared = new Set(
      contextRequirementsSchema
        .parse(def.contextRequirements)
        .flatMap((req) =>
          req.kind === 'prior_output'
            ? priorOutputDirectivesAt(req, def.type).map((named) => named.activity_type)
            : [],
        ),
    );
    // The views by activity type, a side-keyed one resolved to the types on its side.
    for (const [prior, view] of Object.entries(activityPriorOutputPrompt(def.type))) {
      expect(declared, `${def.type} views ${prior} without declaring it`).toContain(prior);
      if (view.payload === 'all' || view.payload.length === 0) continue;
      const contractId = activityTypeDefinition(prior)?.structuredContract;
      expect(contractId, `${prior} has no contract to name payload fields of`).toBeDefined();
      const fields = payloadFields(getStructuredContract(contractId ?? '').schema);
      for (const field of view.payload) {
        expect(fields, `${def.type} → ${prior}.payload.${field}`).toContain(field);
      }
    }
  });

  it('code review’s views by the side of its gate are the views it named by type before (5.2)', () => {
    for (const type of ['code_review_l1', 'code_review_l2', 'code_review_l3']) {
      expect(activityPriorOutputPrompt(type)).toEqual({
        developer: { payload: [], hoisted: ['summary', 'documentConformance'] },
        solution_architect: { payload: [], hoisted: ['documentConformance'] },
        detailed_design: { payload: [], hoisted: ['documentConformance'] },
        release_planner: { payload: [], hoisted: ['documentConformance'] },
        test_determination: { payload: ['cases'], hoisted: [] },
      });
    }
  });

  it('planning triage no longer receives the design triage it never read', () => {
    expect(sorted(Object.keys(cr3PriorOutputs('planning_triage')))).toEqual([
      'request_intake',
      'solution_architect',
    ]);
  });
});

// ── CR-3, measured ───────────────────────────────────────────────────────────

// First-prompt `prior_output` bytes on CR-3 (the develop DB's recorded
// `promptBytes.sections.prior_output`, reproduced exactly by the code before
// #11 from these same records) and what the section is now. The ceilings are
// the after-size plus ~10%: a view that widens, or a record that grows a
// field every consumer is shown, fails here.
const CR3: [activityType: string, before: number, ceiling: number][] = [
  ['design_triage', 29_102, 24_500],
  ['solution_architect', 15_764, 15_000],
  ['design_review_l2', 106_599, 9900],
  ['planning_triage', 135_628, 20_000],
  ['release_planner', 127_363, 20_000],
  ['plan_review_l2', 151_963, 41_500],
];

describe("CR-3's first prompts — prior-output bytes", () => {
  it.each(CR3)('%s: was %i bytes, now under %i', (type, before, ceiling) => {
    const text = priorOutputSectionText(type, cr3PriorOutputs(type));
    expect(bytes(text)).toBeLessThan(ceiling);
    expect(bytes(text)).toBeLessThan(before);
    expect(bytes(text)).toBeLessThan(PROMPT_SECTION_BUDGET_BYTES);
  });

  it('every design reviewer is shown the same few fields, and of the design payload only what no document renders', () => {
    for (const type of ['design_review_l1', 'design_review_l2', 'design_review_l3']) {
      const shown = blocks(priorOutputSectionText(type, cr3PriorOutputs(type)));
      expect(sorted(Object.keys(shown['solution_architect'] ?? {}))).toEqual([
        'depth',
        'documentConformance',
        'oneWayDoor',
        'payload',
        'summary',
      ]);
      expect(Object.keys(shown['solution_architect']?.['payload'] ?? {})).toEqual([
        'mustCoverEcho',
      ]);
      expect(sorted(Object.keys(shown['design_triage']?.['payload'] ?? {}))).toEqual([
        'mustCover',
        'requiredAnalyses',
      ]);
    }
  });

  it('a design reviewer still attests the stamped rows, and is still told every anchor', () => {
    const priorOutputs = cr3PriorOutputs('design_review_l2');
    const shown = blocks(priorOutputSectionText('design_review_l2', priorOutputs));
    const rows = shown['solution_architect']?.['documentConformance'] as {
      severity?: string;
    }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.severity !== undefined)).toBe(true);
    // The anchors and must-answer ids come from the whole record, as before.
    const sections = userMessageSections(context('design_review_l2', priorOutputs));
    const brief = sections.find((section) => section.name === 'submit_ids')?.text;
    expect(brief).toBe(
      renderDesignReviewBrief(priorOutputs, {
        activityType: 'design_review_l2',
        stepParameters: {},
      }),
    );
    expect(brief).toContain(renderDesignReviewTargets(priorOutputs) ?? '');
    expect(brief).toContain('`design#approach`');
  });

  it('the planners are shown every id their gates check against', () => {
    const architect = cr3('solution_architect')['payload'] as Record<string, { id: string }[]>;
    const intake = cr3('request_intake')['payload'] as Record<string, { id: string }[]>;
    for (const type of ['planning_triage', 'release_planner', 'plan_review_l2']) {
      const text = priorOutputSectionText(type, cr3PriorOutputs(type)) ?? '';
      for (const id of [...ids(intake['requirements']), ...ids(architect['derivedRequirements'])]) {
        expect(text, `${type} is not shown ${id}`).toContain(`"id":"${id}"`);
      }
    }
    const triage = priorOutputSectionText('planning_triage', cr3PriorOutputs('planning_triage'));
    for (const id of ids(architect['risks'])) expect(triage).toContain(`"id":"${id}"`);
    // What no planner's gate or prompt reads is not inlined.
    for (const type of ['planning_triage', 'release_planner', 'plan_review_l2']) {
      const architectShown = blocks(priorOutputSectionText(type, cr3PriorOutputs(type)))[
        'solution_architect'
      ];
      const payload = (architectShown?.['payload'] ?? {}) as Record<string, unknown>;
      for (const field of ['alternatives', 'analyses', 'mustCoverEcho', 'components']) {
        expect(payload, `${type} is shown ${field}`).not.toHaveProperty(field);
      }
    }
  });

  it("plan review sees the plan's payload whole, and each producer's stamped rows once", () => {
    const shown = blocks(
      priorOutputSectionText('plan_review_l2', cr3PriorOutputs('plan_review_l2')),
    );
    const plan = shown['release_planner'] ?? {};
    expect(sorted(Object.keys(plan['payload'] as object))).toEqual([
      'deviations',
      'phases',
      'summary',
    ]);
    expect(plan).toHaveProperty('documentConformance');
    expect(plan).not.toHaveProperty('phases');
    expect(shown['solution_architect']).toHaveProperty('documentConformance');
  });

  // 08: the planner hoists the requirements no phase covers, and the reviewer's prompt starts from
  // them — a declared view shows only the fields it names, so the view names it.
  it("plan review is shown the plan's uncoveredRequirementIds", () => {
    const priorOutputs = {
      ...cr3PriorOutputs('plan_review_l2'),
      release_planner: { ...cr3('release_planner'), uncoveredRequirementIds: ['R5'] },
    };
    const shown = blocks(priorOutputSectionText('plan_review_l2', priorOutputs));
    expect(shown['release_planner']?.['uncoveredRequirementIds']).toEqual(['R5']);
  });

  // 08: the planner keeps the triage directive only for a frozen pre-08 table, read by code; its
  // prompt never shows the triage, and shows the design's risk register `revisitsRisks` names.
  it('the planner is shown no planning triage, and the risk register', () => {
    const priorOutputs = cr3PriorOutputs('release_planner');
    expect(priorOutputs).toHaveProperty('planning_triage');
    const text = priorOutputSectionText('release_planner', priorOutputs) ?? '';
    const shown = blocks(text);
    expect(shown).not.toHaveProperty('planning_triage');
    expect(text).not.toContain('### planning_triage');
    const architect = cr3('solution_architect')['payload'] as Record<string, { id: string }[]>;
    for (const id of ids(architect['risks'])) expect(text).toContain(`"id":"${id}"`);
  });
});

// 15-functional-domain-gates (15.8): the developer declares the CR's functional area list, and is
// shown it inline beside what its phase creates.
describe('the functional area list in the developer’s message', () => {
  it('the developer declares it', () => {
    const def = activityTypeDefinition('developer');
    expect(contextRequirementsSchema.parse(def?.contextRequirements)).toContainEqual({
      kind: 'functional_area_list',
    });
  });

  it('is its own section, with the phase’s functional areas to create on the phase line', () => {
    const sections = userMessageSections({
      ...context('developer', {}),
      functionalAreaList: '# Functional areas\n\n- `rounding` — new',
      phase: {
        phaseId: 'ph-1',
        phaseNumber: 1,
        totalPhases: 1,
        description: 'Round sums.',
        files: ['src/rounding/round.ts'],
        steps: [],
        createsFunctionalAreas: ['rounding'],
      },
    });
    expect(sections.find((s) => s.name === 'functional_area_list')?.text).toContain(
      '- `rounding` — new',
    );
    expect(sections.find((s) => s.name === 'phase')?.text).toContain(
      'Functional areas this phase creates (write each with write_functional_area): rounding',
    );
    expect(
      userMessageSections(context('developer', {})).some((s) => s.name === 'functional_area_list'),
    ).toBe(false);
  });
});

describe('Developer completion field selection', () => {
  it.each([
    'legacy',
    'modern',
  ] as const)('excludes raw assessments from %s records without changing the record', (layout) => {
    const stored = largeCompletionOutput();
    const record =
      layout === 'legacy'
        ? stored
        : writeDoerDelivery(
            deliveryContract({
              contractId: 'release_plan@1',
              side: 'doer',
              payloadSchema: z.unknown(),
            }),
            { summary: 'Accepted plan', payload: stored.payload },
            { identity: {}, completion: stored.completion },
          );
    const before = JSON.stringify(record);
    const flat = unwrapPriorOutput(record);
    expect(priorOutputSectionText('developer', { release_planner: flat })).toBeNull();
    expect(priorOutputSectionText('unregistered-consumer', { release_planner: flat })).toContain(
      'historical-proof:',
    );
    expect(flat['completion']).toBeDefined();
    expect(JSON.stringify(record)).toBe(before);
  });
});

describe('Developer reference-only default', () => {
  it('unknown and non-selected nested fields never cause a whole-record fallback', () => {
    for (const bytes of [10, 1_100_000]) {
      const record = {
        completion: { nested: 'x'.repeat(bytes) },
        payload: { unknown: 'y'.repeat(bytes) },
      };
      expect(priorOutputSectionText('developer', { future_producer: record })).toBeNull();
    }
  });
  it('explicit selected subtrees are complete, never silently trimmed mid-field', () => {
    const selected = { nested: { exact: 'value'.repeat(250_000) } };
    expect(
      promptView(
        { payload: { selected, omitted: 'noise' } },
        { payload: ['selected'], hoisted: [] },
      ),
    ).toEqual({ payload: { selected } });
  });
});
