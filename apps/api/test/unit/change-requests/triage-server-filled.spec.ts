// The triage fields Rogo fills itself (pipeline-efficiency #9): design
// triage's `rigor` and planning triage's `designWasSkipped` +
// `thinnestSlice.phaseId`. Each contract's `normalise` writes them from the
// gate context, its `advertisedSchema` stops asking for them, and the gate
// rules that used to refuse a wrong transcription (G4, P2, P4) stay as the
// backstop.
//
// The fixtures are CR-3's two triage payloads exactly as develop stored them
// (the ledgerly-payments scenario on `rogo-mvp-test`, 2026-09-25). The model
// now sends them WITHOUT the filled fields; the submit gate must accept that
// and store, value for value, what CR-3's model transcribed by hand.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import type { DesignTriageGateContext } from '../../../src/change-requests/core/activities/design-triage/gate.js';
import { designTriageGateReason } from '../../../src/change-requests/core/activities/design-triage/gate.js';
import { designTriageContract } from '../../../src/change-requests/core/activities/design-triage/index.js';
import { submitDesignTriageSchema } from '../../../src/change-requests/core/activities/design-triage/schema.js';
import {
  advertisedDesignTriageSchema,
  filledRigor,
  normaliseDesignTriage,
} from '../../../src/change-requests/core/activities/design-triage/server-filled.js';
import type { PlanningTriageGateContext } from '../../../src/change-requests/core/activities/planning-triage/gate.js';
import { planningTriageGateReason } from '../../../src/change-requests/core/activities/planning-triage/gate.js';
import { planningTriageContract } from '../../../src/change-requests/core/activities/planning-triage/index.js';
import { submitPlanningTriageSchema } from '../../../src/change-requests/core/activities/planning-triage/schema.js';
import {
  advertisedPlanningTriageSchema,
  normalisePlanningTriage,
} from '../../../src/change-requests/core/activities/planning-triage/server-filled.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  gateSubmit,
  outputSchemaSection,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/triage',
);

function fixture(name: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as Record<string, unknown>;
}

// A copy of `record` without `keys` — what the model sends now, from what
// CR-3's model sent then.
function without(record: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
}

// ── design triage fixtures ─────────────────────────────────────────────────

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

function designCtx(over: Partial<DesignTriageGateContext> = {}): DesignTriageGateContext {
  return {
    areaIndex: index(area('arithmetic', null), area('reliability', 'full')),
    assessmentAreas: [{ area: 'arithmetic', role: 'primary' }],
    requirementIds: ['R1', 'R2'],
    acceptedDecisionIds: [],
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

// A design triage as the model now writes it: every judgement field, no `rigor`.
function designAsSent(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    request: { restated: ['Add a subtract operation.'] },
    verdict: { depth: 'full', confidence: 'high', reason: ['Public API surface moves.'] },
    mustCover: [{ id: 'C1', point: 'How subtraction is exposed', location: 'src/index.js' }],
    requiredAnalyses: [],
    risks: [],
    questions: { forDesign: [], forRequester: [] },
    decisions: [],
    ...over,
  };
}

// CR-3's world: the six areas its intake classified, in its order, none of
// which declares a rigor class — plus one the change never touched.
const CR3_AREAS = [
  { area: 'getting-paid', role: 'primary' },
  { area: 'dashboard', role: 'primary' },
  { area: 'invoicing', role: 'touched' },
  { area: 'amounts', role: 'touched' },
  { area: 'keeping-your-data', role: 'touched' },
  { area: 'when-something-goes-wrong', role: 'touched' },
] as const;

function cr3DesignCtx(): DesignTriageGateContext {
  return designCtx({
    areaIndex: index(...CR3_AREAS.map((a) => area(a.area, null)), area('styling', null)),
    assessmentAreas: CR3_AREAS.map((a) => ({ ...a })),
    requirementIds: ['R1', 'R2', 'R3', 'R4', 'R5'],
  });
}

// ── planning triage fixtures ───────────────────────────────────────────────

function planningCtx(over: Partial<PlanningTriageGateContext> = {}): PlanningTriageGateContext {
  return {
    requirementIds: ['R1', 'R2', 'D1'],
    designWasSkipped: false,
    riskIds: ['RISK-1'],
    planningConditions: [],
    ...over,
  };
}

// A planning triage as the model now writes it: no `designWasSkipped`, and a
// thinnest slice that carries only its `why`.
function planningAsSent(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    request: { restated: ['Add a second arithmetic operation.'] },
    phases: [
      { id: 'P1', goal: 'Add the operation end to end.', satisfies: ['R1'] },
      {
        id: 'P2',
        goal: 'Harden the derived input handling.',
        satisfies: ['D1'],
        after: [{ phaseId: 'P1', why: 'The operation must exist first.' }],
      },
    ],
    thinnestSlice: { why: ['It exercises the whole path.'] },
    carriedQuestions: [],
    ...over,
  };
}

function cr3PlanningCtx(): PlanningTriageGateContext {
  return planningCtx({
    requirementIds: ['R1', 'R2', 'R3', 'R4', 'R5', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'],
    designWasSkipped: false,
    riskIds: ['stored-shape-one-way-door', 'sub-cent-rounding-residue', 'pre-change-data-file'],
  });
}

// ── the submit tool and the prompt ─────────────────────────────────────────

const RECORD_ID = 'record-1';

function seededStore() {
  const store = createInMemoryStore();
  const now = new Date('2026-09-25T00:00:00.000Z');
  store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'triage',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  return store;
}

function toolsOf<TPayload, TCtx>(contract: StructuredContract<TPayload, TCtx>) {
  const config = contract.buildTools({
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-3-x',
    activityRecordId: RECORD_ID,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(seededStore()),
    priorOutputs: {},
  });
  const submit = config.sessionTools.tools.find((tool) => tool.name === contract.submitTool);
  if (submit === undefined) throw new Error(`no ${contract.submitTool} tool`);
  return { config, submit };
}

// The submit tool wrapped in the real `gateSubmit` — repair, `normalise`,
// parse, gate — with every refusal collected.
function gatedSubmit<TPayload, TCtx>(contract: StructuredContract<TPayload, TCtx>, ctx: TCtx) {
  const { config, submit } = toolsOf(contract);
  const refused: string[] = [];
  const gated = gateSubmit(submit, contract, ctx, (_rejection, reason) => {
    refused.push(reason);
    return Promise.resolve();
  });
  return {
    call: (sent: Record<string, unknown>) => gated.handler(sent, toolContext()),
    refused,
    submitted: () => config.state.submitted(),
  };
}

function toolContext(): SessionToolContext {
  return {
    callId: 'call-1',
    emitEvent: () => {
      // The triage tools emit nothing these tests read.
    },
    awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
  };
}

type JsonSchema = {
  properties?: Record<string, JsonSchema>;
  required?: string[];
} & Record<string, unknown>;

// What the MCP host publishes for the submit tool in `tools/list`.
function publishedTool(contract: StructuredContract<never, never>): JsonSchema {
  const { submit } = toolsOf(contract);
  return z.toJSONSchema(z.object(submit.inputSchema), {
    io: 'input',
    unrepresentable: 'any',
  }) as JsonSchema;
}

// The schema as the output-schema section prints it: compact for a tool call,
// indented for a file a person writes (pipeline-efficiency #11).
function shown(schema: z.ZodType, mode: 'tool' | 'file' = 'tool'): string {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  return mode === 'tool' ? JSON.stringify(json) : JSON.stringify(json, null, 2);
}

function asAnyContract<TPayload, TCtx>(
  contract: StructuredContract<TPayload, TCtx>,
): StructuredContract<never, never> {
  return contract as unknown as StructuredContract<never, never>;
}

// ── 9a — design triage: `rigor` ────────────────────────────────────────────

describe('design triage — normalise fills rigor from the area index', () => {
  it('writes one reading per classified area with its compiled class, and the flag', () => {
    const ctx = designCtx({
      assessmentAreas: [
        { area: 'arithmetic', role: 'primary' },
        { area: 'reliability', role: 'touched' },
      ],
    });
    expect(normaliseDesignTriage(designAsSent(), ctx)['rigor']).toEqual({
      readings: [
        { area: 'arithmetic', rigor: null },
        { area: 'reliability', rigor: 'full' },
      ],
      judgedWithoutDeclaredClass: false,
    });
  });

  it('overwrites whatever the model still sends — a misquote, an extra area, a wrong flag', () => {
    const sent = designAsSent({
      rigor: {
        readings: [
          { area: 'reliability', rigor: 'minimal' },
          { area: 'styling', rigor: null },
        ],
        judgedWithoutDeclaredClass: true,
      },
    });
    const ctx = designCtx({ assessmentAreas: [{ area: 'reliability', role: 'primary' }] });
    expect(normaliseDesignTriage(sent, ctx)['rigor']).toEqual({
      readings: [{ area: 'reliability', rigor: 'full' }],
      judgedWithoutDeclaredClass: false,
    });
  });

  it('overwrites a rigor the model sent in the wrong shape altogether', () => {
    const sent = designAsSent({ rigor: 'no class declared anywhere' });
    expect(normaliseDesignTriage(sent, designCtx())['rigor']).toEqual({
      readings: [{ area: 'arithmetic', rigor: null }],
      judgedWithoutDeclaredClass: true,
    });
  });

  it('skips the unmapped pseudo-area, reads an area once, and reads an unmapped id as null', () => {
    const ctx = designCtx({
      assessmentAreas: [
        { area: 'unmapped', role: 'primary' },
        { area: 'arithmetic', role: 'touched' },
        { area: 'arithmetic', role: 'touched' },
        { area: 'not-in-the-map', role: 'touched' },
      ],
    });
    expect(filledRigor(ctx)).toEqual({
      readings: [
        { area: 'arithmetic', rigor: null },
        { area: 'not-in-the-map', rigor: null },
      ],
      judgedWithoutDeclaredClass: true,
    });
  });

  it('reads nothing, judged without a class, when no area was classified', () => {
    expect(filledRigor(designCtx({ assessmentAreas: [] }))).toEqual({
      readings: [],
      judgedWithoutDeclaredClass: true,
    });
  });

  it('never mutates what the model sent', () => {
    const sent = designAsSent({ rigor: { readings: [], judgedWithoutDeclaredClass: false } });
    const before = structuredClone(sent);
    normaliseDesignTriage(sent, designCtx());
    expect(sent).toEqual(before);
  });
});

describe('design triage — G4 passes with rigor filled', () => {
  const worlds: [string, DesignTriageGateContext][] = [
    ['no class declared', designCtx()],
    [
      'one area declares full',
      designCtx({
        assessmentAreas: [
          { area: 'arithmetic', role: 'primary' },
          { area: 'reliability', role: 'touched' },
        ],
      }),
    ],
    [
      'unmapped, a repeat and an area the map lacks',
      designCtx({
        assessmentAreas: [
          { area: 'unmapped', role: 'primary' },
          { area: 'reliability', role: 'touched' },
          { area: 'reliability', role: 'touched' },
          { area: 'not-in-the-map', role: 'touched' },
        ],
      }),
    ],
    ['nothing classified', designCtx({ assessmentAreas: [] })],
    ['CR-3', cr3DesignCtx()],
  ];

  it.each(worlds)('%s', (_label, ctx) => {
    const payload = submitDesignTriageSchema.parse(normaliseDesignTriage(designAsSent(), ctx));
    expect(designTriageGateReason(payload, ctx)).toBeNull();
  });

  it('still refuses an unfilled misquote — the backstop for a hand-written result.json', () => {
    const ctx = designCtx({ assessmentAreas: [{ area: 'reliability', role: 'primary' }] });
    const handWritten = submitDesignTriageSchema.parse(
      designAsSent({
        rigor: {
          readings: [{ area: 'reliability', rigor: 'minimal' }],
          judgedWithoutDeclaredClass: false,
        },
      }),
    );
    expect(designTriageGateReason(handWritten, ctx)).toMatch(/misquotes area 'reliability'/);
  });

  it('leaves the floor to G3: a filled full class still refuses a minimal depth', () => {
    const ctx = designCtx({ assessmentAreas: [{ area: 'reliability', role: 'primary' }] });
    const payload = submitDesignTriageSchema.parse(
      normaliseDesignTriage(
        designAsSent({ verdict: { depth: 'minimal', confidence: 'high', reason: ['small'] } }),
        ctx,
      ),
    );
    expect(designTriageGateReason(payload, ctx)).toMatch(/below that floor/);
  });
});

describe('design triage — the model is not asked for rigor', () => {
  it('the advertised schema is the stored one minus rigor, and nothing else', () => {
    const stored = Object.keys(submitDesignTriageSchema.shape);
    expect(Object.keys(advertisedDesignTriageSchema.shape)).toEqual(
      stored.filter((key) => key !== 'rigor'),
    );
    expect(designTriageContract.advertisedSchema).toBe(advertisedDesignTriageSchema);
  });

  it('the submit tool publishes no rigor', () => {
    const published = publishedTool(asAnyContract(designTriageContract));
    expect(Object.keys(published.properties ?? {})).not.toContain('rigor');
    expect(published.required).not.toContain('rigor');
    expect(JSON.stringify(published)).not.toContain('judgedWithoutDeclaredClass');
  });

  it("the prompt's output-schema section shows the advertised schema; a file still shows rigor", () => {
    const tool = outputSchemaSection(designTriageContract, 'tool');
    expect(tool).toContain(shown(advertisedDesignTriageSchema));
    expect(tool).not.toContain('"rigor"');
    expect(tool).not.toContain('judgedWithoutDeclaredClass');
    expect(tool).not.toContain('"readings"');
    // A person's result.json never passes through `normalise`: it is shown all.
    expect(outputSchemaSection(designTriageContract, 'file')).toContain(
      'judgedWithoutDeclaredClass',
    );
  });
});

describe('design triage — through the real submit gate', () => {
  it("accepts CR-3's payload sent without rigor, and stores the rigor CR-3 transcribed", async () => {
    const stored = fixture('cr-3-design-triage.json');
    const gate = gatedSubmit(designTriageContract, cr3DesignCtx());

    await gate.call(without(stored, 'rigor'));

    expect(gate.refused).toEqual([]);
    // Value for value: what Rogo filled is what CR-3's model grepped six
    // policy files to write.
    expect(gate.submitted()).toEqual(submitDesignTriageSchema.parse(stored));
  });

  it('accepts a rigor the model still sends in the wrong shape, replaced by the filled one', async () => {
    const gate = gatedSubmit(designTriageContract, designCtx());
    await gate.call(designAsSent({ rigor: 'none of the areas declare a class' }));
    expect(gate.refused).toEqual([]);
    expect(gate.submitted()?.rigor).toEqual({
      readings: [{ area: 'arithmetic', rigor: null }],
      judgedWithoutDeclaredClass: true,
    });
  });
});

// ── 9b — planning triage: `designWasSkipped`, `thinnestSlice.phaseId` ──────

describe('planning triage — normalise fills the told flag and the first phase', () => {
  it('writes designWasSkipped from what the workflow told, and names the first phase', () => {
    const filled = normalisePlanningTriage(planningAsSent(), planningCtx());
    expect(filled['designWasSkipped']).toBe(false);
    expect(filled['thinnestSlice']).toEqual({
      phaseId: 'P1',
      why: ['It exercises the whole path.'],
    });
    expect(
      normalisePlanningTriage(planningAsSent(), planningCtx({ designWasSkipped: true })),
    ).toMatchObject({
      designWasSkipped: true,
    });
  });

  it('overwrites a wrong flag and a slice naming a later phase', () => {
    const sent = planningAsSent({
      designWasSkipped: true,
      thinnestSlice: { phaseId: 'P2', why: ['The hardening is the thin part.'] },
    });
    const filled = normalisePlanningTriage(sent, planningCtx({ designWasSkipped: false }));
    expect(filled['designWasSkipped']).toBe(false);
    expect(filled['thinnestSlice']).toEqual({
      phaseId: 'P1',
      why: ['The hardening is the thin part.'],
    });
  });

  it('follows the order of phases — the judgement is which phase goes first', () => {
    const sent = planningAsSent({
      phases: [
        { id: 'api-first', goal: 'The endpoint works.', satisfies: ['R1'] },
        { id: 'P1', goal: 'The page shows it.', satisfies: ['R2'] },
      ],
    });
    expect(normalisePlanningTriage(sent, planningCtx())['thinnestSlice']).toMatchObject({
      phaseId: 'api-first',
    });
  });

  it('leaves a missing slice or unreadable phases for the schema to refuse', () => {
    const noSlice = planningAsSent();
    delete noSlice['thinnestSlice'];
    expect(normalisePlanningTriage(noSlice, planningCtx())).not.toHaveProperty('thinnestSlice');

    const noPhases = planningAsSent({ phases: 'P1 then P2' });
    expect(normalisePlanningTriage(noPhases, planningCtx())['thinnestSlice']).toEqual({
      why: ['It exercises the whole path.'],
    });

    const idless = planningAsSent({ phases: [{ goal: 'x', satisfies: ['R1'] }] });
    expect(normalisePlanningTriage(idless, planningCtx())['thinnestSlice']).toEqual({
      why: ['It exercises the whole path.'],
    });
  });

  it('never mutates what the model sent', () => {
    const sent = planningAsSent({ thinnestSlice: { phaseId: 'P2', why: ['x'] } });
    const before = structuredClone(sent);
    normalisePlanningTriage(sent, planningCtx());
    expect(sent).toEqual(before);
  });
});

describe('planning triage — design_told and thinnest_not_first pass with the fields filled', () => {
  it.each([false, true])('design was skipped: %s', (skipped) => {
    const ctx = planningCtx({ designWasSkipped: skipped });
    // Sent with both fields wrong, so a pass is the filler's doing.
    const sent = planningAsSent({
      designWasSkipped: !skipped,
      thinnestSlice: { phaseId: 'P2', why: ['It exercises the whole path.'] },
    });
    const payload = submitPlanningTriageSchema.parse(normalisePlanningTriage(sent, ctx));
    expect(planningTriageGateReason(payload, ctx)).toBeNull();
  });

  it('still refuses an unfilled mismatch — the backstop for a hand-written result.json', () => {
    const handWritten = submitPlanningTriageSchema.parse({
      ...planningAsSent(),
      designWasSkipped: true,
      thinnestSlice: { phaseId: 'P1', why: ['x'] },
    });
    expect(planningTriageGateReason(handWritten, planningCtx())).toMatch(/designWasSkipped/);
    const wrongSlice = submitPlanningTriageSchema.parse({
      ...planningAsSent(),
      designWasSkipped: false,
      thinnestSlice: { phaseId: 'P2', why: ['x'] },
    });
    expect(planningTriageGateReason(wrongSlice, planningCtx())).toMatch(/thinnestSlice names P2/);
  });

  it('leaves thinnest_depends to the model: a first phase that waits is still refused', () => {
    const sent = planningAsSent({
      phases: [
        {
          id: 'P2',
          goal: 'Harden the input handling.',
          satisfies: ['D1'],
          after: [{ phaseId: 'P1', why: 'The operation must exist first.' }],
        },
        { id: 'P1', goal: 'Add the operation end to end.', satisfies: ['R1'] },
      ],
    });
    const payload = submitPlanningTriageSchema.parse(normalisePlanningTriage(sent, planningCtx()));
    expect(planningTriageGateReason(payload, planningCtx())).toMatch(/cannot depend on anything/);
  });
});

describe('planning triage — the model is not asked for them', () => {
  it('the advertised schema drops designWasSkipped and keeps only thinnestSlice.why', () => {
    const stored = Object.keys(submitPlanningTriageSchema.shape);
    expect(Object.keys(advertisedPlanningTriageSchema.shape)).toEqual(
      stored.filter((key) => key !== 'designWasSkipped'),
    );
    expect(Object.keys(advertisedPlanningTriageSchema.shape.thinnestSlice.shape)).toEqual(['why']);
    expect(planningTriageContract.advertisedSchema).toBe(advertisedPlanningTriageSchema);
  });

  it('the submit tool publishes neither', () => {
    const published = publishedTool(asAnyContract(planningTriageContract));
    expect(Object.keys(published.properties ?? {})).not.toContain('designWasSkipped');
    expect(published.required).not.toContain('designWasSkipped');
    const slice = published.properties?.['thinnestSlice'];
    expect(Object.keys(slice?.properties ?? {})).toEqual(['why']);
    expect(slice?.required).toEqual(['why']);
  });

  it("the prompt's output-schema section shows the advertised schema; a file still shows both", () => {
    const tool = outputSchemaSection(planningTriageContract, 'tool');
    expect(tool).toContain(shown(advertisedPlanningTriageSchema));
    expect(tool).not.toContain('designWasSkipped');
    const json = z.toJSONSchema(advertisedPlanningTriageSchema, {
      io: 'input',
      unrepresentable: 'any',
    }) as JsonSchema;
    expect(Object.keys(json.properties?.['thinnestSlice']?.properties ?? {})).toEqual(['why']);

    const file = outputSchemaSection(planningTriageContract, 'file');
    expect(file).toContain('designWasSkipped');
    expect(file).toContain(shown(submitPlanningTriageSchema, 'file'));
  });
});

describe('planning triage — through the real submit gate', () => {
  it("accepts CR-3's payload sent without either field, and stores what CR-3 echoed", async () => {
    const stored = fixture('cr-3-planning-triage.json');
    const slice = without(stored['thinnestSlice'] as Record<string, unknown>, 'phaseId');
    const gate = gatedSubmit(planningTriageContract, cr3PlanningCtx());

    await gate.call({ ...without(stored, 'designWasSkipped'), thinnestSlice: slice });

    expect(gate.refused).toEqual([]);
    expect(gate.submitted()).toEqual(submitPlanningTriageSchema.parse(stored));
    expect(gate.submitted()?.thinnestSlice.phaseId).toBe('server-core');
  });

  it('refuses a missing thinnestSlice on the field the model writes, never on a filled one', async () => {
    const sent = planningAsSent();
    delete sent['thinnestSlice'];
    const gate = gatedSubmit(planningTriageContract, planningCtx());

    await expect(gate.call(sent)).rejects.toThrow(/thinnestSlice/);
    expect(gate.refused).toHaveLength(1);
    expect(gate.refused[0]).toMatch(/^submit_planning_triage schema invalid — thinnestSlice: /);
    expect(gate.refused[0]).not.toMatch(/designWasSkipped/);
    // The example is the ADVERTISED shape: `{ why }`, never the filled `phaseId`.
    expect(gate.refused[0]).toContain('"why"');
    expect(gate.refused[0]).not.toContain('phaseId');
  });
});
