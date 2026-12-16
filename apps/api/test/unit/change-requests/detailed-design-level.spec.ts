// The detailed design at its level (design-levels-adoption Phase 6):
//
//   6.1  one trace check, `design.trace`, registered once and declared on every level with a
//        parent: the detail's files name the architect's components, its interface and data-model
//        changes the interfaces they realise, a plan's phases the detail's files — advisory: what it
//        finds is recorded for the reviewer, the submit is accepted
//   6.2  plain answers: what the detailed designer is asked for has no table `rows`; a stored table
//        answer still parses; a document item that asks for a table is a lint error
//   6.3  the lighter failure matrix: a row per dependency, no mode or citations owed; a stored
//        matrix a row per mode still parses and renders as it did
//   6.4  a component, a risk or a D-id the high-level design lacks is refused with "raise an open
//        question" (today's refusals, re-homed); an interface it lacks is the trace check's
//   6.6  a detail on a high-level design approved before interfaces has nothing to realise; a
//        revise of a detail delivered before the change, table answers and all, passes its gate
//        with those fields carried

import type { DocumentConformance, SubmitDetailedDesignInput } from '@rogo/api-schemas';
import {
  askedDetailedDesignSchema,
  storedDetailedDesignSchema,
  submitDetailedDesignSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import type {
  DetailedDesignGateContext,
  HighLevelView,
} from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import {
  DETAILED_DESIGN_GATE_CHECK_IDS,
  detailedDesignGateFindings,
  detailedDesignRecordedChecks,
} from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { nullDetailedDesignPayload } from '../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { renderDetailedDesignDocs } from '../../../src/change-requests/core/activities/detailed-design/renderers.js';
import { advertisedDetailedDesignSchema } from '../../../src/change-requests/core/activities/detailed-design/tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanRecordedChecks } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import type { SubmitReleasePlanInput } from '../../../src/change-requests/core/activities/release-plan/schema.js';
import {
  foundSomething,
  recordedChecksIn,
  renderRecordedChecks,
} from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { LEVEL_REGISTRY } from '../../../src/change-requests/core/levels/registry.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import { traceCheck } from '../../../src/change-requests/core/structured-contract/checks/trace.js';
import {
  type GateContextInput,
  getStructuredContract,
  judgeGate,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { lintObligationItems } from '../../../src/governance/core/obligation-ledger/item-lint.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';
import {
  detailGateContext,
  recorded,
  storedDetail,
} from '../../fixtures/behaviour-baseline/cr-14.js';

beforeAll(() => {
  registerActivityContracts();
});

const EXISTING = new Set(['README.md', 'src/index.js']);

const NO_MAP: DetailedDesignGateContext['areaIndex'] = {
  format: 'none',
  areas: [],
  definitions: [],
  hubs: [],
  warnings: [],
  errors: [],
  hierarchyErrors: [],
};

// The canned high-level design's view: two keyed components, RISK-1 and D1 in its registers, and
// the two interfaces the canned architect names.
function highLevel(over: Partial<HighLevelView> = {}): HighLevelView {
  return {
    components: [
      {
        key: 'P1',
        name: 'Arithmetic entry point',
        change: 'modified',
        satisfies: ['R1', 'D1'],
        areas: ['unmapped'],
      },
      {
        key: 'P2',
        name: 'Second operation',
        change: 'new',
        satisfies: ['R1'],
        areas: ['unmapped'],
      },
    ],
    proposedAreas: [],
    riskIds: ['RISK-1'],
    derivedIds: ['D1'],
    interfaceIds: ['I1', 'I2'],
    ...over,
  };
}

function gateContext(over: Partial<DetailedDesignGateContext> = {}): DetailedDesignGateContext {
  return {
    triage: { depth: 'full', requiredAnalyses: ['failure_modes'] },
    highLevel: highLevel(),
    requirementIds: ['R1', 'R2'],
    listing: listingOf(EXISTING),
    fileExists: (relPath) => EXISTING.has(relPath),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: NO_MAP,
    ...over,
  };
}

function canned(ctx = gateContext()): SubmitDetailedDesignInput {
  return nullDetailedDesignPayload('full', ctx);
}

function codes(payload: SubmitDetailedDesignInput, ctx = gateContext()): string[] {
  return detailedDesignGateFindings(payload, ctx).map((finding) => finding.code);
}

// The canned detail with these interface changes, each grounded in the one file it cites.
function withInterfaceChanges(
  changes: { name: string; realises?: string }[],
  ctx = gateContext(),
): SubmitDetailedDesignInput {
  return {
    ...canned(ctx),
    interfaceChanges: changes.map((change) => ({
      name: change.name,
      change: 'Made concrete as a route.',
      citations: [{ path: 'README.md', justification: 'The entry point the route serves.' }],
      ...(change.realises !== undefined && { realises: change.realises }),
    })),
  };
}

function without(record: object, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([field]) => field !== key));
}

// ── 6.1 the trace check ──────────────────────────────────────────────────────

describe('`design.trace`: one check for every level with a parent (6.1)', () => {
  it('is registered once, advisory, and declared on every level whose declaration names a parent', () => {
    expect(LEVEL_REGISTRY.check('design.trace')).toBe(traceCheck);
    expect(traceCheck.mode).toBe('advisory');
    for (const level of LEVEL_REGISTRY.levels) {
      const declared = level.checks.includes('design.trace');
      expect(declared, level.id).toBe(level.parent !== null);
    }
    expect(LEVEL_REGISTRY.levels.filter((level) => level.parent !== null).map((l) => l.id)).toEqual(
      ['detailed_design', 'planner', 'developer'],
    );
  });

  it('reports an id the parent lacks and a part that names none, per kind', () => {
    const result = traceCheck.run(
      {
        references: [
          { kind: 'component', part: 'file src/a.ts', ids: ['P1'], required: true },
          { kind: 'component', part: 'file src/b.ts', ids: ['P1', 'P9'], required: true },
          { kind: 'interface', part: 'interfaceChanges Route', ids: [], required: true },
          { kind: 'interface', part: 'dataModelChanges Row', ids: [], required: false },
          { kind: 'interface', part: 'interfaceChanges Hook', ids: ['I7'], required: true },
        ],
      },
      { parentLevel: 'architect', parentIds: { component: ['P1', 'P2'], interface: ['I1'] } },
    );
    expect(result.findings).toEqual([
      {
        rule: 'trace_unknown',
        kind: 'component',
        parentLevel: 'architect',
        entries: ['file src/b.ts → P9'],
        known: ['P1', 'P2'],
      },
      {
        rule: 'trace_unknown',
        kind: 'interface',
        parentLevel: 'architect',
        entries: ['interfaceChanges Hook → I7'],
        known: ['I1'],
      },
      {
        rule: 'trace_missing',
        kind: 'interface',
        parentLevel: 'architect',
        parts: ['interfaceChanges Route'],
      },
    ]);
    expect(
      result.items.filter((item) => item.outcome === 'flagged').map((item) => item.id),
    ).toEqual(['file src/b.ts', 'interfaceChanges Route', 'interfaceChanges Hook']);
  });

  it('skips a kind the parent has no ids of, and everything when no parent is on record (6.6)', () => {
    const delivery = {
      references: [
        { kind: 'interface', part: 'interfaceChanges Route', ids: [], required: true },
        { kind: 'interface', part: 'interfaceChanges Hook', ids: ['I7'], required: true },
      ],
    };
    const noInterfaces = traceCheck.run(delivery, {
      parentLevel: 'architect',
      parentIds: { component: ['P1'], interface: [] },
    });
    expect(noInterfaces).toMatchObject({ findings: [], items: [] });
    expect(traceCheck.run(delivery, { parentLevel: 'architect', parentIds: null })).toMatchObject({
      findings: [],
      items: [],
    });
  });
});

describe('the detailed design traces to the high-level design (6.1)', () => {
  it('an untraced interface is reported, in advisory mode: the submit is accepted', () => {
    const payload = withInterfaceChanges([
      { name: 'Operation route' },
      { name: 'Result event', realises: 'I9' },
    ]);
    expect(codes(payload)).toEqual([]);
    expect(detailedDesignContract.gate(payload, gateContext())).toBeNull();
    expect(judgeGate(detailedDesignContract, payload, gateContext())).toBeNull();

    // Every check of the gate is recorded in full (plan-review-on-the-shared-doer-reviewer-base
    // 4.1); the trace check is the one that found something.
    const recorded = recordedChecksIn(detailedDesignContract.toOutput(payload, gateContext()));
    expect(recorded.map((check) => check.checkId)).toEqual([...DETAILED_DESIGN_GATE_CHECK_IDS]);
    expect(recorded.filter((check) => foundSomething(check))).toEqual([
      {
        checkId: 'design.trace',
        describe: traceCheck.describe,
        mode: 'advisory',
        codes: ['trace_unknown', 'trace_missing'],
        findings: [
          {
            rule: 'trace_unknown',
            kind: 'interface',
            parentLevel: 'architect',
            entries: ['interfaceChanges Result event → I9'],
            known: ['I1', 'I2'],
          },
          {
            rule: 'trace_missing',
            kind: 'interface',
            parentLevel: 'architect',
            parts: ['interfaceChanges Operation route'],
          },
        ],
        items: [
          // Every part it looked at, the clear ones included.
          ...['src/P1.ts', 'src/P1.spec.ts', 'src/P2.ts', 'src/P2.spec.ts'].map((id) => ({
            kind: 'part',
            id,
            outcome: 'clear',
          })),
          {
            kind: 'part',
            id: 'interfaceChanges Operation route',
            outcome: 'flagged',
            codes: ['trace_missing'],
          },
          {
            kind: 'part',
            id: 'interfaceChanges Result event',
            outcome: 'flagged',
            codes: ['trace_unknown'],
          },
        ],
      },
    ]);
    // What the detailed design reviewer's brief shows of it.
    const shown = renderRecordedChecks(recorded, LEVEL_REGISTRY.checksOf('detailed_design')) ?? '';
    expect(shown).toContain('- `design.trace` (advisory):');
    expect(shown).toContain('part `interfaceChanges Result event`: flagged (trace_unknown)');
  });

  it('a detail realising the high-level design’s interfaces finds nothing; its brief reads as before', () => {
    const payload = withInterfaceChanges([{ name: 'Operation route', realises: 'I1' }]);
    // Recorded all the same, every check clear (plan-review-on-the-shared-doer-reviewer-base 4.1).
    const recorded = detailedDesignRecordedChecks(payload, gateContext());
    expect(recorded.map((check) => check.checkId)).toEqual([...DETAILED_DESIGN_GATE_CHECK_IDS]);
    expect(recorded.filter((check) => foundSomething(check))).toEqual([]);
    for (const output of [
      detailedDesignContract.toOutput(payload, gateContext()),
      detailedDesignContract.toOutput(canned(), gateContext()),
    ]) {
      const saved = recordedChecksIn(output);
      expect(saved.map((check) => check.checkId)).toEqual([...DETAILED_DESIGN_GATE_CHECK_IDS]);
      expect(saved.filter((check) => foundSomething(check))).toEqual([]);
    }
    // The rendered change names what it realises.
    const [doc] = renderDetailedDesignDocs({
      crNumber: 7,
      crSlug: 'x',
      crTitle: 'X',
      payload,
      highLevel: highLevel(),
    });
    expect(doc?.content).toContain(
      '- **Operation route** (realises I1) — Made concrete as a route.',
    );
  });

  it('`realises` is an interface id or nothing', () => {
    const [change] = withInterfaceChanges([{ name: 'Route', realises: 'I1' }]).interfaceChanges;
    const parses = (realises: unknown) =>
      submitDetailedDesignSchema.safeParse({
        ...canned(),
        interfaceChanges: [{ ...change, realises }],
      }).success;
    expect(parses('I1')).toBe(true);
    expect(
      submitDetailedDesignSchema.safeParse({
        ...canned(),
        interfaceChanges: [without(change ?? {}, 'realises')],
      }).success,
    ).toBe(true);
    expect(parses('P1')).toBe(false);
    expect(parses('route')).toBe(false);
  });

  it("a plan's phase file the detailed design does not list is reported; a stated deviation is not", () => {
    const ctx = {
      detailedDesignTold: true,
      designFiles: [{ path: 'src/a.ts', status: 'new', designStatus: 'new', areas: [] }],
    } as unknown as ReleasePlanGateContext;
    const plan = {
      phases: [
        {
          id: 'P1',
          files: [
            { path: 'src/a.ts', status: 'new' },
            { path: 'src/b.ts', status: 'new' },
            { path: 'src/c.ts', status: 'new', notInDesignReason: 'The fixture the spec reads.' },
          ],
        },
      ],
    } as unknown as SubmitReleasePlanInput;
    expect(releasePlanRecordedChecks(plan, ctx).filter((check) => foundSomething(check))).toEqual([
      expect.objectContaining({
        checkId: 'design.trace',
        codes: ['trace_unknown'],
        findings: [
          {
            rule: 'trace_unknown',
            kind: 'file',
            parentLevel: 'detailed_design',
            entries: ['phase P1 file src/b.ts → src/b.ts'],
            known: ['src/a.ts'],
          },
        ],
        items: [
          { kind: 'part', id: 'phase P1 file src/a.ts', outcome: 'clear' },
          {
            kind: 'part',
            id: 'phase P1 file src/b.ts',
            outcome: 'flagged',
            codes: ['trace_unknown'],
          },
        ],
      }),
    ]);
    // An untold planner has no detailed design to trace to: recorded, finding nothing.
    expect(
      releasePlanRecordedChecks(plan, {
        ...ctx,
        detailedDesignTold: false,
        designFiles: [],
      }).filter((check) => foundSomething(check)),
    ).toEqual([]);
  });
});

// ── 6.2 plain answers ────────────────────────────────────────────────────────

// An answer row as a detailed design stored it before 6.2: a table item answered with its rows and
// a reply to the retired judge.
const TABLE_ROW: DocumentConformance = {
  documentId: 'check.side-effects',
  status: 'holds',
  items: [
    {
      n: 3,
      status: 'holds',
      locator: '_rogo/change-requests/CR-7-x/design/detailed-design.md#Side effects',
      rows: [
        [
          { column: 'step', value: 'write the row' },
          { column: 'test', value: '`apps/api/test/unit/a.spec.ts`' },
        ],
      ],
      judgeReply: 'The table walks every crash point.',
    } as NonNullable<DocumentConformance['items']>[number],
  ],
};

const PLAIN_ROW: DocumentConformance = {
  documentId: 'check.side-effects',
  status: 'holds',
  items: [
    {
      n: 8,
      status: 'holds',
      locator: '_rogo/change-requests/CR-7-x/design/detailed-design.md#Side effects',
    },
  ],
};

// A checklist whose one item, at `level`, asks for a table.
function tableChecklist(level: string): Parameters<typeof lintObligationItems>[0] {
  return {
    id: 'check.x',
    kind: 'checklist',
    sourceFile: '_rogo/checklists/x.md',
    body: [
      '## Items',
      '',
      `1. [${level}] **Every crash point has a recovery.** One row per crash point.`,
      '   - Answer: table — step (text) · test (test)',
    ].join('\n'),
  } as unknown as Parameters<typeof lintObligationItems>[0];
}

describe('checklist answers are plain answers (6.2)', () => {
  it('a plain answer row parses as the detail submits it', () => {
    const parsed = submitDetailedDesignSchema.parse({
      ...canned(),
      documentConformance: [PLAIN_ROW],
    });
    expect(parsed.documentConformance).toEqual([PLAIN_ROW]);
    expect(
      askedDetailedDesignSchema.parse({ ...canned(), documentConformance: [PLAIN_ROW] })
        .documentConformance,
    ).toEqual([PLAIN_ROW]);
  });

  it('an old stored table answer still parses, its rows and its reply kept', () => {
    const stored = storedDetailedDesignSchema.parse({
      ...canned(),
      documentConformance: [TABLE_ROW],
    });
    expect(stored.documentConformance).toEqual([TABLE_ROW]);
  });

  it('what the detailed designer is asked for has no rows: the advertised answer item is plain', () => {
    for (const option of advertisedDetailedDesignSchema.options) {
      const row = option.shape.documentConformance.unwrap().element;
      const item = row.shape.items.unwrap().element;
      expect(Object.keys(item.shape)).toEqual(['n', 'status', 'locator', 'locators', 'reason']);
    }
    expect(JSON.stringify(advertisedDetailedDesignSchema.toJSONSchema())).not.toContain(
      'Answer: table',
    );
  });

  it('the document lint refuses a table item, whatever its level', () => {
    for (const level of ['must', 'non-blocking']) {
      const { errors } = lintObligationItems(tableChecklist(level));
      expect(errors, level).toEqual([
        expect.stringContaining('`check.x#1` asks for its answer as a table'),
      ]);
    }
  });
});

// ── 6.3 the failure matrix, lighter ──────────────────────────────────────────

describe('error handling as guidance: one row per dependency (6.3)', () => {
  it('a failure row without a mode — or a resolution — is accepted', () => {
    const payload: SubmitDetailedDesignInput = {
      ...canned(),
      analyses: {
        failureMatrix: [
          { dependency: 'the provider', behavior: 'A failed call is retried once, then parked.' },
          {
            dependency: 'the store',
            behavior: 'A failed write leaves the reminder unsent.',
            resolution: { kind: 'derived_requirement', requirementId: 'D1' },
          },
        ],
      },
    };
    expect(submitDetailedDesignSchema.safeParse(payload).success).toBe(true);
    expect(codes(payload)).toEqual([]);
    const [doc] = renderDetailedDesignDocs({
      crNumber: 7,
      crSlug: 'x',
      crTitle: 'X',
      payload,
      highLevel: highLevel(),
    });
    expect(doc?.content).toContain('| Dependency | Behaviour | Resolution |');
    expect(doc?.content).toContain(
      '| the provider | A failed call is retried once, then parked. | — |',
    );
  });

  it('the canned detail writes one row per dependency', () => {
    expect(canned().analyses?.failureMatrix).toHaveLength(1);
    expect(canned().analyses?.failureMatrix?.[0]).not.toHaveProperty('mode');
  });

  it('what the detailed designer is asked for owes no mode and takes no citations', () => {
    const [full, minimal] = advertisedDetailedDesignSchema.options;
    for (const analyses of [full.shape.analyses, minimal.shape.analyses.unwrap()]) {
      const row = analyses.shape.failureMatrix.unwrap().element;
      expect(Object.keys(row.shape)).toEqual(['dependency', 'behavior', 'mode', 'resolution']);
      expect(row.shape.mode.def.type).toBe('optional');
    }
  });

  it('a payload stored before the change — a row per mode, each cited — still parses and renders as it did', () => {
    const raw = recorded('detailed_design.cycle-1');
    const stored = storedDetail(raw);
    const matrix = stored.analyses?.failureMatrix ?? [];
    expect(matrix).toHaveLength(15);
    expect(matrix[0]).toMatchObject({ mode: 'timeout', citations: [expect.any(Object)] });
    expect(storedDetailedDesignSchema.safeParse(raw).success).toBe(true);
    const [doc] = renderDetailedDesignDocs({
      crNumber: 14,
      crSlug: 'x',
      crTitle: 'X',
      payload: stored,
      highLevel: null,
    });
    expect(doc?.content).toContain('| Dependency | Mode | Behaviour | Resolution |');
    expect(doc?.content).toContain(
      '(cites `apps/api/src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.ts:50`',
    );
  });
});

// ── 6.4 new structure is an open question ────────────────────────────────────

// The canned detail with one failure row, resolved as `resolution` says.
function resolvedTo(resolution: Record<string, string>): SubmitDetailedDesignInput {
  return {
    ...canned(),
    analyses: {
      failureMatrix: [{ dependency: 'the provider', behavior: 'Parked on failure.', resolution }],
    },
  } as SubmitDetailedDesignInput;
}

describe('what the high-level design lacks is an open question (6.4)', () => {
  it('a new component is refused, with the open-question reason', () => {
    const payload = canned();
    const [file] = payload.files;
    if (file === undefined) throw new Error('no file');
    const invented = {
      ...payload,
      files: [...payload.files, { ...file, path: 'src/new.ts', components: ['P3'] }],
    };
    const refusal = judgeGate(detailedDesignContract, invented, gateContext());
    expect(refusal?.codes).toContain('dd_component_unknown');
    expect(refusal?.reason).toContain('raise an open question naming it');
  });

  it('a risk or a D-id the high-level design lacks is refused, with the open-question reason', () => {
    const risk = judgeGate(
      detailedDesignContract,
      resolvedTo({ kind: 'accepted_risk', riskId: 'RISK-9' }),
      gateContext(),
    );
    expect(risk?.codes).toEqual(['resolution_unknown_risk']);
    expect(risk?.reason).toContain('raise an open question naming the risk');
    const derived = judgeGate(
      detailedDesignContract,
      resolvedTo({ kind: 'derived_requirement', requirementId: 'D9' }),
      gateContext(),
    );
    expect(derived?.codes).toEqual(['resolution_unknown_derived']);
    expect(derived?.reason).toContain('raise an open question naming the requirement');
  });
});

// ── 6.6 in-flight change requests ────────────────────────────────────────────

describe('an old high-level design followed by a new detailed design (6.6)', () => {
  const store = createInMemoryStore();
  store.changeRequests.set('cr-1', { id: 'cr-1', title: 'CR' } as never);
  // The architect hydrates its draft from the record; with none on it, nothing was submitted yet.
  store.activityRecords.set('record-1', {
    id: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  beforeEach(() => {
    registerAssurancePinResolver(new FakeAssurancePinResolver(store));
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    registerDocumentCatalog(new FakeDocumentCatalog());
  });

  afterEach(() => {
    resetAssurancePinResolver();
    resetDecisionMemory();
    resetCoChangeIndex();
    resetDocumentCatalog();
  });

  // The canned triage and high-level design upstream of the detail, the architect's record shaped
  // by `shape` — what the gatherer hands the detail's `buildGateContext`.
  async function detailContext(
    shape: (payload: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<DetailedDesignGateContext> {
    const base: GateContextInput = {
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      changeRequestId: 'cr-1',
      activityRecordId: 'record-1',
      persister: new FakeArtifactPersister(store),
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      priorOutputs: {
        request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }], areas: [] } },
      },
    };
    const triage = getStructuredContract('design_triage@1');
    const triageCtx = await triage.buildGateContext(base);
    const withTriage = {
      ...base,
      priorOutputs: {
        ...base.priorOutputs,
        design_triage: unwrapPriorOutput(
          triage.toOutput(triage.nullPayload('full', triageCtx), triageCtx),
        ),
      },
    };
    const architect = getStructuredContract('solution_design@1');
    const architectCtx = await architect.buildGateContext(withTriage);
    const output = architect.toOutput(architect.nullPayload('full', architectCtx), architectCtx);
    const { payload } = output;
    return detailedDesignContract.buildGateContext({
      ...withTriage,
      priorOutputs: {
        ...withTriage.priorOutputs,
        solution_architect: unwrapPriorOutput({ ...output, payload: shape(payload) }),
      },
    });
  }

  it('a high-level design with interfaces hands the detail their ids', async () => {
    const ctx = await detailContext((payload) => payload);
    expect(ctx.highLevel?.interfaceIds).toEqual(['I1']);
  });

  it('one approved before interfaces has nothing to realise: the detail runs, nothing reported', async () => {
    const ctx = await detailContext((payload) => without(payload, 'interfaces'));
    expect(ctx.highLevel?.interfaceIds).toEqual([]);
    const detail = nullDetailedDesignPayload('full', ctx);
    const payload: SubmitDetailedDesignInput = {
      ...detail,
      interfaceChanges: [
        {
          name: 'Operation route',
          change: 'Made concrete as a route.',
          citations: [{ path: 'README.md', justification: 'The entry point the route serves.' }],
        },
      ],
    };
    expect(detailedDesignContract.gate(payload, ctx)).toBeNull();
    // Every check recorded, none finding anything (plan-review-on-the-shared-doer-reviewer-base 4.1).
    expect(
      detailedDesignRecordedChecks(payload, ctx).filter((check) => foundSomething(check)),
    ).toEqual([]);
    expect(
      recordedChecksIn(detailedDesignContract.toOutput(payload, ctx)).filter((check) =>
        foundSomething(check),
      ),
    ).toEqual([]);
  });
});

// CR-14's cycle 1 as stored, one of its answers a table answer as a detail before 6.2 gave it;
// its failure matrix a row per mode, each cited, as before 6.3.
function oldDetail(): SubmitDetailedDesignInput {
  const stored = storedDetail(recorded('detailed_design.cycle-1'));
  const [first, ...rest] = stored.documentConformance;
  if (first === undefined) throw new Error('no answer row');
  const [item, ...items] = first.items ?? [];
  if (item === undefined) throw new Error('no answer');
  return {
    ...stored,
    documentConformance: [
      {
        ...first,
        items: [{ ...item, rows: [[{ column: 'part', value: 'the pricing route' }]] }, ...items],
      },
      ...rest,
    ],
  };
}

// The high-level design CR-14's detail answers to: its components, risks and D-ids as the
// detail names them, no interfaces (it predates them).
function cr14Context(base: SubmitDetailedDesignInput): DetailedDesignGateContext {
  const keys = [
    ...new Set([...base.files, ...base.otherArtifacts].flatMap((line) => line.components)),
  ];
  const resolutions = [
    ...(base.analyses?.failureMatrix ?? []),
    ...(base.analyses?.strideRows ?? []),
  ].flatMap((row) => (row.resolution === undefined ? [] : [row.resolution]));
  const revise: ReviseBase = {
    baseRecordId: 'cr14-detailed-design-c1',
    baseDigest: payloadDigest(base),
    basePayload: base,
    failedList: [],
  };
  return detailGateContext(null, {
    highLevel: {
      components: keys.map((key) => ({ key, name: key, change: 'modified', satisfies: [] })),
      proposedAreas: [],
      riskIds: resolutions.flatMap((r) => (r.kind === 'accepted_risk' ? [r.riskId] : [])),
      derivedIds: resolutions.flatMap((r) =>
        r.kind === 'derived_requirement' ? [r.requirementId] : [],
      ),
    },
    revise,
  });
}

describe('a revise of a detailed design delivered before the change (6.6)', () => {
  it('the envelope merges onto it, is read by the submit schema with its old fields, and passes its gate', () => {
    const base = oldDetail();
    const ctx = cr14Context(base);
    const merged = mergeRevise(detailedDesignContract, ctx, {
      base: { recordId: ctx.revise?.baseRecordId, digest: ctx.revise?.baseDigest },
      edits: [
        { op: 'replace', part: 'summary', value: [...base.summary, 'The revise names the route.'] },
      ],
      fixes: [],
    });
    if (merged.kind !== 'merged') throw new Error(`not merged: ${merged.kind}`);
    const parsed = detailedDesignContract.schema.safeParse(merged.payload);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const payload = parsed.data;
    // The table answer and the cited failure rows carried, not stripped.
    expect(payload.documentConformance[0]?.items?.[0]).toHaveProperty('rows');
    expect(payload.analyses?.failureMatrix?.[0]).toMatchObject({
      mode: 'timeout',
      citations: [expect.any(Object)],
    });
    expect(judgeGate(detailedDesignContract, payload, ctx)).toBeNull();
    // Stored with them.
    const output = detailedDesignContract.toOutput(payload, ctx);
    const stored = storedDetailedDesignSchema.parse(output.payload);
    expect(stored.documentConformance[0]?.items?.[0]).toHaveProperty('rows');
  });

  it('a whole old detail submitted as it was is accepted too', () => {
    const base = oldDetail();
    const ctx = cr14Context(base);
    const parsed = detailedDesignContract.schema.safeParse(without(base, 'fixes'));
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(judgeGate(detailedDesignContract, parsed.data, ctx)).toBeNull();
  });
});
