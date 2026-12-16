import type { CompiledDocument } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig } from '../../src/agent-execution/core/domain/agent.js';
import { PLAN_REVIEW_CONTRACT_ID } from '../../src/change-requests/core/activities/plan-review/tools.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { ContextGatherer } from '../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { resolveCrReadScope } from '../../src/governance/core/code-map-driven-governance/cr-read-scope.js';
import { resolveDocumentsForActivity } from '../../src/governance/core/document-driven-governance/resolve.js';
import { blockingClaimsOf } from '../../src/governance/core/obligation-ledger/attestation-rule.js';
import { getDecisionMemory } from '../../src/governance/core/ports/DecisionMemory.port.js';
import { getDocumentCatalog } from '../../src/governance/core/ports/DocumentCatalog.port.js';
import type { FakeDecisionMemory } from '../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import type { FakeDocumentCatalog } from '../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { gateDefinitionFixture } from '../_helpers/gate-definition-fixture.js';
import { Gate } from '../_helpers/review-gate.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const STUB_CONFIG: AgentConfig = {
  id: 'agent-stub',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

function seedPriorOutput(crId: string, output: Record<string, unknown>): void {
  (getPriorOutputReader() as FakePriorOutputReader).set(crId, 'request_intake', output);
}

// The analyst's area classification, as intake persists it: under `submitted`,
// because request_intake predates the structured contract.
function classifyAs(crId: string, areas: { area: string; role: string }[]): void {
  seedPriorOutput(crId, { shape: 'document', submitted: { areas } });
}

// A minimal compiled catalog document for the `documents` requirement tests.
function catalogDoc(id: string): CompiledDocument {
  return {
    id,
    title: 'A rule',
    description: 'A rule for tests.',
    kind: 'rule',
    status: 'active',
    concerns: ['logging'],
    activities: { designer: 'Design against it.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/${id}.md`,
    body: '## Statement\n\nIt holds.\n\n## Why\n\nBecause.',
    bodySections: [
      { heading: 'Statement', content: 'It holds.' },
      { heading: 'Why', content: 'Because.' },
    ],
    statement: 'It holds.',
    digest: 'aaaa1111',
  };
}

// A catalog document addressed to the plan reviewer.
function forReviewer(id: string): CompiledDocument {
  return { ...catalogDoc(id), activities: { plan_review_l2: 'Check it.' } };
}

describe('ContextGatherer (in-memory fake)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function seedCrWithFiles(files: Record<string, string>): Promise<string> {
    const cr = await createCrWithBranch(
      {
        repositoryId: TEST_IDS.repositoryId,
        title: 'CR with docs',
        requirements: files['requirements.md'] ?? '',
      },
      'tester',
    );
    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, cr.id));
    if (!wt) throw new Error('worktree missing');
    const dir = `_rogo/change-requests/CR-${String(cr.crNumber)}-${cr.slug}`;
    for (const [name, content] of Object.entries(files)) {
      wt.files.set(`${dir}/${name}`, content);
    }
    return cr.id;
  }

  it('populates files.requirements when activity declares requirements_doc', async () => {
    const id = await seedCrWithFiles({ 'requirements.md': '# reqs' });
    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.files.requirements).toBe('# reqs');
    expect(ctx.files.design).toBeNull();
    expect(ctx.files.plan).toBeNull();
    expect(ctx.files.phasePlan).toBeNull();
  });

  it.each([
    'valid',
    'missing',
    'corrupt',
  ])('uses only the recorded gate identity for a cycle brief (%s definition)', async (kind) => {
    const id = await seedCrWithFiles({ 'requirements.md': '# requirements' });
    const architect = harness.store.activities.get('solution_architect');
    if (architect === undefined) throw new Error('missing architect fixture');
    harness.store.activities.set('solution_architect', {
      ...architect,
      structuredContract: 'solution_design@1',
    });
    const definition = await gateDefinitionFixture();
    const opening = definition.cr.steps.find((step) => step.id === 'default-cr-2');
    const gate = definition.cr.steps.find((step) => step.id === 'default-cr-3');
    if (opening === undefined || gate?.kind !== 'gate_cycle') throw new Error('missing design');
    const openingId = kind === 'valid' ? 'recorded-design' : 'default-cr-2';
    const gateId = kind === 'valid' ? 'recorded-review' : 'default-cr-3';
    opening.id = openingId;
    gate.id = gateId;
    gate.config.maxCycles = 8;
    gate.config.l1MaxCycles = 4;
    if (kind !== 'missing') {
      await getChangeRequestService().recordDefinition(id, {
        ...definition,
        hash: kind === 'corrupt' ? 'wrong-hash' : hashDefinitions(definition),
      });
    }
    for (const record of Gate.roundOne().records) {
      harness.store.activityRecords.set(record.id, {
        ...record,
        changeRequestId: id,
        inputData: {
          ...record.inputData,
          stepKey: String(record.inputData?.['stepKey'])
            .replace('default-cr-2', openingId)
            .replace('default-cr-3', gateId),
        },
      });
    }
    const context = await new ContextGatherer().gather({
      correlationId: 'corr-recorded-gate',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'run-2',
      stepKey: `${gateId}--solution_architect/cycle-2`,
      parameters: { cycle: 2 },
      agentConfig: STUB_CONFIG,
    });
    if (kind === 'valid') {
      expect(context.definition).toEqual(definition);
      expect(context.structuredContract).toBe('solution_design@1');
      expect(context.cycleBrief?.text).toContain('## Cycle brief');
      expect(context.cycleBrief?.text).toContain('check.side-effects#2');
    } else {
      expect(context.definition).toBeNull();
      expect(context.cycleBrief).toBeUndefined();
    }
  });

  it('populates all four CR docs when the activity declares them', async () => {
    const id = await seedCrWithFiles({
      'requirements.md': 'R',
      'design/design.md': 'D',
      'plan.yaml': 'P',
      'phase-plan.md': 'PP',
    });
    // Override the seeded activity for this test to ask for all four docs.
    const activity = harness.store.activities.get('phase_planner');
    if (!activity) throw new Error('phase_planner missing');
    harness.store.activities.set('phase_planner', {
      ...activity,
      contextRequirements: [
        { kind: 'requirements_doc' },
        { kind: 'design_doc' },
        { kind: 'plan_doc' },
        { kind: 'phase_plan_doc' },
      ] as unknown as Record<string, unknown>,
    });

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'phase_planner',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.files.requirements).toBe('R');
    expect(ctx.files.design).toBe('D');
    expect(ctx.files.plan).toBe('P');
    expect(ctx.files.phasePlan).toBe('PP');
  });

  it('returns null for files that are absent (no throw)', async () => {
    const id = await seedCrWithFiles({ 'requirements.md': 'only-reqs' });
    // solution_architect needs requirements_doc only; design.md is irrelevant.
    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.files.requirements).toBe('only-reqs');
    expect(ctx.files.design).toBeNull();
  });

  it('source_files_in_phase is a no-op when phaseId is absent', async () => {
    const id = await seedCrWithFiles({});
    // developer's directives include source_files_in_phase + four docs. With
    // no phaseId, the source_files directive silently produces nothing.
    await expect(
      getContextGatherer().gather({
        correlationId: 'corr-1',
        activityType: 'developer',
        changeRequestId: id,
        activityRecordId: 'record-1',
        stepKey: 'step-1/cycle-1',
        agentConfig: STUB_CONFIG,
      }),
    ).resolves.toMatchObject({ activityType: 'developer' });
  });

  it('source_files_in_phase is a no-op when phaseId IS provided (Phase 5)', async () => {
    const id = await seedCrWithFiles({});
    // Phase 5: Null pipeline reaches `completed` so the gatherer no-ops
    // this directive. Real source-file enumeration ships with the developer
    // agent (Phase 7).
    await expect(
      getContextGatherer().gather({
        correlationId: 'corr-1',
        activityType: 'developer',
        changeRequestId: id,
        phaseId: '00000000-0000-4000-8000-00000000aaaa',
        activityRecordId: 'record-1',
        stepKey: 'step-1/cycle-1',
        agentConfig: STUB_CONFIG,
      }),
    ).resolves.toMatchObject({ activityType: 'developer' });
  });

  it('rejects invalid context-requirement shapes via zod', async () => {
    const id = await seedCrWithFiles({});
    const activity = harness.store.activities.get('solution_architect');
    if (!activity) throw new Error('seed missing solution_architect');
    harness.store.activities.set('solution_architect', {
      ...activity,
      contextRequirements: [{ kind: 'typo' }] as unknown as Record<string, unknown>,
    });

    await expect(
      getContextGatherer().gather({
        correlationId: 'corr-1',
        activityType: 'solution_architect',
        changeRequestId: id,
        activityRecordId: 'record-1',
        stepKey: 'step-1/cycle-1',
        agentConfig: STUB_CONFIG,
      }),
    ).rejects.toThrow();
  });

  // ── prior_output — the only cross-activity data channel (machinery §3) ────

  function declarePriorOutput(activityType: string, required?: boolean): void {
    const activity = harness.store.activities.get(activityType);
    if (!activity) throw new Error(`seed missing ${activityType}`);
    harness.store.activities.set(activityType, {
      ...activity,
      contextRequirements: [
        {
          kind: 'prior_output',
          activity_type: 'request_intake',
          ...(required !== undefined && { required }),
        },
      ] as unknown as Record<string, unknown>,
    });
  }

  it('throws when a REQUIRED prior output has no successful record', async () => {
    const id = await seedCrWithFiles({});
    declarePriorOutput('solution_architect');

    await expect(
      getContextGatherer().gather({
        correlationId: 'corr-1',
        activityType: 'solution_architect',
        changeRequestId: id,
        activityRecordId: 'record-1',
        stepKey: 'step-1/cycle-1',
        agentConfig: STUB_CONFIG,
      }),
    ).rejects.toThrow(/requires the prior output of "request_intake"/);
  });

  it('leaves the key absent when an OPTIONAL prior output is missing', async () => {
    const id = await seedCrWithFiles({});
    declarePriorOutput('solution_architect', false);

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.priorOutputs).toEqual({});
  });

  it('unwraps a structured output to its hoisted fields + payload', async () => {
    const id = await seedCrWithFiles({});
    declarePriorOutput('solution_architect');
    seedPriorOutput(id, {
      shape: 'structured',
      summary: 'Triage: full',
      contractId: 'design_triage@1',
      documents: ['a/b.md'],
      depth: 'full',
      route: 'design',
      payload: { depth: 'full', mustCover: ['R1'] },
    });

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.priorOutputs['request_intake']).toEqual({
      summary: 'Triage: full',
      depth: 'full',
      route: 'design',
      payload: { depth: 'full', mustCover: ['R1'] },
    });
  });

  it('surfaces a non-structured output verbatim', async () => {
    const id = await seedCrWithFiles({});
    declarePriorOutput('solution_architect');
    seedPriorOutput(id, { shape: 'document', summary: 'wrote design.md', documentPath: 'd.md' });

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.priorOutputs['request_intake']).toEqual({
      shape: 'document',
      summary: 'wrote design.md',
      documentPath: 'd.md',
    });
  });

  it('threads the step-seeded parameters through as stepParameters', async () => {
    const id = await seedCrWithFiles({});
    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
      parameters: { designWasSkipped: true },
    });
    expect(ctx.stepParameters).toEqual({ designWasSkipped: true });
  });

  // ── read_scope (code-map plan, Phase 6.2 and 6.4) ───────────────────────

  function declareReadScope(activityType: string, prefixes: string[]): void {
    const activity = harness.store.activities.get(activityType);
    if (!activity) throw new Error(`seed missing ${activityType}`);
    harness.store.activities.set(activityType, {
      ...activity,
      contextRequirements: [
        { kind: 'prior_output', activity_type: 'request_intake', required: false },
        ...prefixes.map((prefix) => ({ kind: 'read_scope', prefix })),
      ] as unknown as Record<string, unknown>,
    });
  }

  // A repo whose map puts `apps/api/` in `engine` and `apps/web/` in `web`,
  // plus a file neither claims.
  async function seedMappedRepo(): Promise<string> {
    const id = await seedCrWithFiles({});
    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    if (!wt) throw new Error('worktree missing');
    // The root policy names no area, so `docs/guide.md` stays unclaimed.
    wt.files.set('_rogo/policy.yaml', 'crossCutting: false\n');
    wt.files.set(
      'apps/api/_rogo/policy.yaml',
      'functionalArea: engine\nname: Engine\npurpose: The engine.\n',
    );
    wt.files.set(
      'apps/web/_rogo/policy.yaml',
      'functionalArea: web\nname: Web\npurpose: The web app.\n',
    );
    wt.files.set('apps/api/src/run.ts', 'code');
    wt.files.set('apps/api/test/run.spec.ts', 'test');
    wt.files.set('apps/web/src/page.tsx', 'tsx');
    wt.files.set('docs/guide.md', 'docs');
    return id;
  }

  it('read_scope resolves the CR areas into files.readScope', async () => {
    const id = await seedMappedRepo();
    classifyAs(id, [{ area: 'engine', role: 'primary' }]);
    declareReadScope('solution_architect', ['.']);

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.files.readScope).toEqual([
      'apps/api/_rogo/policy.yaml',
      'apps/api/src/run.ts',
      'apps/api/test/run.spec.ts',
    ]);
    expect(ctx.areas).toEqual({ primary: 'engine', touched: [] });
  });

  it('a declared prefix narrows the scope, it does not replace it', async () => {
    const id = await seedMappedRepo();
    classifyAs(id, [
      { area: 'engine', role: 'primary' },
      { area: 'web', role: 'touched' },
    ]);
    declareReadScope('solution_architect', ['apps/web/src']);

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    // `docs/guide.md` is outside both areas, so no prefix reaches it.
    expect(ctx.files.readScope).toEqual(['apps/web/src/page.tsx']);
  });

  it('a CR with no classification gets the whole repo, not an empty scope', async () => {
    const id = await seedMappedRepo();
    declareReadScope('solution_architect', ['.']);

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.areas).toBeNull();
    expect(ctx.files.readScope).toContain('docs/guide.md');
    expect(ctx.files.readScope).toContain('apps/web/src/page.tsx');
  });

  it('an activity that declares no read_scope gets no readScope at all', async () => {
    const id = await seedMappedRepo();
    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.files.readScope).toBeUndefined();
  });

  // ── area_map (architect-grooms-the-code-map Phase 1) ──────────────────────

  it('area_map delivers every declared area with the folder it governs', async () => {
    const id = await seedMappedRepo();
    const activity = harness.store.activities.get('solution_architect');
    if (!activity) throw new Error('activity missing');
    harness.store.activities.set('solution_architect', {
      ...activity,
      contextRequirements: [{ kind: 'area_map' }] as unknown as Record<string, unknown>,
    });

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.areaMap?.areas.map((area) => [area.area, area.dir])).toEqual([
      ['engine', 'apps/api'],
      ['web', 'apps/web'],
    ]);
    expect(ctx.areaMap?.warnings).toEqual([]);
  });

  it('area_map names the unclaimed folders near where the triage put the work — not the whole repo', async () => {
    const id = await seedMappedRepo();
    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    if (!wt) throw new Error('worktree missing');
    // Two unclaimed folders; only one is near the triage's locations.
    wt.files.set('packages/billing/src/invoice.ts', 'code');
    wt.files.set('tools/scripts/release.sh', 'script');
    (getPriorOutputReader() as FakePriorOutputReader).set(id, 'design_triage', {
      shape: 'structured',
      depth: 'full',
      payload: {
        mustCover: [
          { point: 'Where invoicing lives', location: 'packages/billing/src/invoice.ts:3' },
        ],
        risks: [],
      },
    });
    const activity = harness.store.activities.get('solution_architect');
    if (!activity) throw new Error('activity missing');
    harness.store.activities.set('solution_architect', {
      ...activity,
      contextRequirements: [
        { kind: 'prior_output', activity_type: 'design_triage' },
        { kind: 'area_map' },
      ] as unknown as Record<string, unknown>,
    });

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.areaMap?.unclaimedNearChange).toEqual(['packages/billing/src']);
  });

  it('an activity that declares no area_map gets no areaMap at all', async () => {
    const id = await seedMappedRepo();
    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'design_triage',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.areaMap).toBeUndefined();
  });

  // PARITY (6.4). Headless and interactive both go through
  // `resolveCrReadScope`; if the gatherer ever grows a transformation of its
  // own, the two hosts start seeing different repositories and nothing else
  // in the suite would notice.
  it('the gatherer adds nothing of its own to the shared resolution', async () => {
    const id = await seedMappedRepo();
    classifyAs(id, [
      { area: 'engine', role: 'primary' },
      { area: 'web', role: 'touched' },
    ]);
    declareReadScope('solution_architect', ['apps/api/src', 'apps/web/src']);

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });

    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    if (!wt) throw new Error('worktree missing');
    const direct = await resolveCrReadScope(
      {
        allPaths: [...wt.files.keys()],
        read: (relPath) => Promise.resolve(wt.files.get(relPath) ?? null),
      },
      { primary: 'engine', touched: ['web'] },
      ['apps/api/src', 'apps/web/src'],
    );
    expect(ctx.files.readScope).toEqual(direct.files);
  });

  // ── decision_memory gets the CR's classified areas (doc-catalog Phase 0) ──

  it('decision retrieval uses the classified areas, not just title keywords', async () => {
    const id = await seedCrWithFiles({});
    classifyAs(id, [{ area: 'engine', role: 'primary' }]);

    const activity = harness.store.activities.get('solution_architect');
    if (!activity) throw new Error('seed missing solution_architect');
    harness.store.activities.set('solution_architect', {
      ...activity,
      contextRequirements: [
        // `decision_memory` FIRST: areas come from `prior_output`, so this
        // ordering only works because retrieval is deferred past the loop.
        { kind: 'decision_memory' },
        { kind: 'prior_output', activity_type: 'request_intake', required: false },
      ] as unknown as Record<string, unknown>,
    });

    const record = {
      crNumber: 3,
      title: 'Unrelated title',
      status: 'accepted' as const,
      reversibility: 'two_way' as const,
      supersedes: [],
      supersededBy: null,
      tags: [],
      date: '2026-08-01',
      context: 'ctx',
      consequences: 'none',
    };
    (getDecisionMemory() as FakeDecisionMemory).set(
      `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${id}`,
      [
        // Area hit only — scores 0 without `areas` in the query, and a
        // signal-carrying query DROPS zero-score records: this decision is
        // invisible unless the gatherer passes the classification.
        {
          ...record,
          id: 'dm-3-area-hit',
          areas: ['engine'],
          decision: 'Nothing notable.',
          sourceFile: '_rogo/decisions/dm-3-area-hit.md',
        },
        // Keyword hit only (CR title is 'CR with docs' → keyword 'docs').
        {
          ...record,
          id: 'dm-3-keyword-hit',
          areas: ['billing'],
          decision: 'We keep docs in the repo.',
          sourceFile: '_rogo/decisions/dm-3-keyword-hit.md',
        },
      ],
    );

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(ctx.decisionMemory.map((d) => d.id)).toEqual(['dm-3-area-hit', 'dm-3-keyword-hit']);
  });

  // ── documents (doc-catalog Phase 3) ──────────────────────────────────────

  function declareDocuments(activityType: string, mode: 'resolve' | 'pinned'): void {
    const activity = harness.store.activities.get(activityType);
    if (!activity) throw new Error(`seed missing ${activityType}`);
    harness.store.activities.set(activityType, {
      ...activity,
      contextRequirements: [
        { kind: 'prior_output', activity_type: 'request_intake', required: false },
        { kind: 'documents', mode },
      ] as unknown as Record<string, unknown>,
    });
  }

  // PARITY: the gatherer must add NOTHING beyond the shared resolution the
  // interactive session calls — same digest, same delivered set, or the two
  // hosts show an agent different obligations.
  it('documents parity: the gatherer matches a direct shared resolution', async () => {
    const id = await seedCrWithFiles({});
    declareDocuments('solution_architect', 'resolve');
    const worktreePath = `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${id}`;
    (getDocumentCatalog() as FakeDocumentCatalog).set(worktreePath, [
      catalogDoc('rule.a'),
      catalogDoc('rule.b'),
    ]);

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });

    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    if (!wt) throw new Error('worktree missing');
    const direct = await resolveDocumentsForActivity({
      source: {
        allPaths: [...wt.files.keys()],
        read: (relPath) => Promise.resolve(wt.files.get(relPath) ?? null),
      },
      worktreePath,
      activityType: 'solution_architect',
      mode: 'resolve',
      areas: null,
    });

    expect(ctx.documents).not.toBeNull();
    expect(ctx.documents?.profileDigest).toBe(direct?.profileDigest);
    expect(ctx.documents?.entries.map((e) => e.id)).toEqual(direct?.entries.map((e) => e.id));
    expect(ctx.documents?.entries.map((e) => e.id)).toEqual(['rule.a', 'rule.b']);
  });

  // review-gate-robustness 4a/4b — a reviewer's delivery depends on the
  // claims under its prior outputs, so the gatherer must hand the shared
  // resolution exactly those claims, as the interactive session does.
  it('documents parity with producer claims: the same claims reach the shared resolution', async () => {
    const id = await seedCrWithFiles({});
    const activity = harness.store.activities.get('plan_review_l2');
    if (!activity) throw new Error('seed missing plan_review_l2');
    harness.store.activities.set('plan_review_l2', {
      ...activity,
      // The real row names its contract; the harness seeds none by default.
      structuredContract: PLAN_REVIEW_CONTRACT_ID,
      contextRequirements: [
        { kind: 'prior_output', activity_type: 'release_planner', required: false },
        { kind: 'documents', mode: 'resolve' },
      ] as unknown as Record<string, unknown>,
    });
    const planner = {
      shape: 'structured',
      documentConformance: [
        { documentId: 'rule.claimed', status: 'holds', severity: 'blocking' },
        { documentId: 'rule.gone', status: 'holds', severity: 'blocking' },
      ],
    };
    (getPriorOutputReader() as FakePriorOutputReader).set(id, 'release_planner', planner);
    const worktreePath = `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${id}`;
    (getDocumentCatalog() as FakeDocumentCatalog).set(worktreePath, [
      forReviewer('rule.claimed'),
      forReviewer('rule.other'),
    ]);

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'plan_review_l2',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });

    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    if (!wt) throw new Error('worktree missing');
    const direct = await resolveDocumentsForActivity({
      source: {
        allPaths: [...wt.files.keys()],
        read: (relPath) => Promise.resolve(wt.files.get(relPath) ?? null),
      },
      worktreePath,
      activityType: 'plan_review_l2',
      mode: 'resolve',
      areas: null,
      producerClaims: blockingClaimsOf({ release_planner: planner }),
      attestsUpstream: true,
    });

    expect(ctx.documents?.entries.map((e) => e.id)).toEqual(direct?.entries.map((e) => e.id));
    expect(ctx.documents?.claimsNotDelivered).toEqual(direct?.claimsNotDelivered);
    expect(ctx.documents?.claimsNotDelivered).toEqual([
      { activityType: 'release_planner', documentId: 'rule.gone' },
    ]);
    // plan_review attests (`attestsUpstream`), so it is told what it owes.
    expect(ctx.documents?.claimsOwed).toEqual(direct?.claimsOwed);
    expect(ctx.documents?.claimsOwed).toEqual([
      { activityType: 'release_planner', documentId: 'rule.claimed' },
    ]);
  });

  it('pinned mode reads the committed profile; a missing file resolves fresh, never empty', async () => {
    const id = await seedCrWithFiles({});
    declareDocuments('solution_architect', 'pinned');
    const worktreePath = `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${id}`;
    (getDocumentCatalog() as FakeDocumentCatalog).set(worktreePath, [catalogDoc('rule.fresh')]);

    // No documents-profile.json on the branch → resolve fresh (warn logged).
    const fallback = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(fallback.documents?.entries.map((e) => e.id)).toEqual(['rule.fresh']);

    // A committed profile wins over the live catalog — pinned means pinned.
    const cr = await getChangeRequestService().findById(id);
    if (!cr) throw new Error('cr missing');
    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    if (!wt) throw new Error('worktree missing');
    const pinnedEntry = { ...catalogDoc('rule.pinned'), matchedBy: ['solution_architect'] };
    wt.files.set(
      `_rogo/change-requests/CR-${String(cr.crNumber)}-${cr.slug}/documents-profile.json`,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          profileDigest: 'ffff0000ffff0000',
          warnings: [],
          truncated: [],
          entries: [pinnedEntry],
        },
        null,
        2,
      )}\n`,
    );
    const pinned = await getContextGatherer().gather({
      correlationId: 'corr-2',
      activityType: 'solution_architect',
      changeRequestId: id,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      agentConfig: STUB_CONFIG,
    });
    expect(pinned.documents?.entries.map((e) => e.id)).toEqual(['rule.pinned']);
    expect(pinned.documents?.profileDigest).toBe('ffff0000ffff0000');
  });
});
