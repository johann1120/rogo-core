// The design stage end to end, hermetically: triage → branch → design →
// review context, with the documents asserted on disk (design-stage §6.3).
//
// The per-activity specs prove each contract in isolation. What THIS one
// proves is the seam between them — that the triage's hoisted verdict is what
// the branch routes on, that the design's gate context is assembled from the
// triage's persisted payload rather than from a fixture, and that the
// reviewer is handed the document set the design actually rendered. Those are
// the joints that break when one side is edited alone.

import { flatLegacyView } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../src/agent-execution/core/domain/agent.js';
import { NullAgent } from '../../src/agent-execution/infrastructure/agents/null-agent.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import type { SubmitDesignInput } from '../../src/change-requests/core/activities/solution-design/schema.js';
import type {
  PanelMemberDelivery,
  PanelRunContext,
} from '../../src/change-requests/core/domain/activity-panel.js';
import { unwrapPriorOutput } from '../../src/change-requests/core/domain/prior-output.js';
import { CR_STEPS } from '../../src/change-requests/core/pipeline/step-tables.js';
import { getArtifactPersister } from '../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { resetStructuredContracts } from '../../src/change-requests/core/structured-contract/index.js';
import type { FakeArtifactPersister } from '../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const NULL_CONFIG: AgentConfig = {
  id: 'agent-null',
  name: 'null',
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
  parameters: { nullScenario: 'full' },
};

// What the intake would have persisted. The canned design payload answers
// exactly these ids, which is what makes the chain hermetic.
const INTAKE_OUTPUT = {
  shape: 'assessment',
  submitted: {
    requirements: [{ id: 'R1' }, { id: 'R2' }],
    areas: [],
  },
};

// A record the executor creates before the run: the design contract rehydrates its draft from it.
function seedRunning(
  harness: TestHarness,
  changeRequestId: string,
  activityType: string,
  id: string,
): void {
  harness.store.activityRecords.set(id, {
    id,
    changeRequestId,
    phaseId: null,
    activityType,
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

describe('design stage — triage → branch → design → review, hermetic', () => {
  let harness: TestHarness;
  let crId: string;
  let crNumber: number;

  beforeEach(async () => {
    harness = buildTestApp();
    resetStructuredContracts();
    registerActivityContracts();
    for (const [activityType, contractId] of [
      ['design_triage', 'design_triage@1'],
      ['solution_architect', 'solution_design@1'],
      ['detailed_design', 'detailed_design@1'],
      ['detailed_design_review_l1', 'detailed_design_review@1'],
    ] as const) {
      const activity = harness.store.activities.get(activityType);
      if (!activity) throw new Error(`seed missing ${activityType}`);
      harness.store.activities.set(activityType, {
        ...activity,
        structuredContract: contractId,
        outputShape: 'structured',
        contextRequirements: [
          { kind: 'prior_output', activity_type: 'request_intake' },
          ...(activityType === 'design_triage'
            ? []
            : [{ kind: 'prior_output', activity_type: 'design_triage' }]),
          // The detailed design reads the high-level design; its reviewer, the detail.
          ...(activityType === 'detailed_design'
            ? [{ kind: 'prior_output', activity_type: 'solution_architect' }]
            : []),
          ...(activityType === 'detailed_design_review_l1'
            ? [{ kind: 'prior_output', activity_type: 'detailed_design' }]
            : []),
        ] as unknown as Record<string, unknown>,
      });
    }

    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add subtract', requirements: '# reqs' },
      'tester',
    );
    crId = cr.id;
    crNumber = cr.crNumber;
    (getPriorOutputReader() as FakePriorOutputReader).set(crId, 'request_intake', INTAKE_OUTPUT);

    // The executor creates these before the agent runs; the design contract
    // rehydrates its crash-proof draft from one, so it has to exist.
    for (const activityType of [
      'design_triage',
      'solution_architect',
      'detailed_design',
      'detailed_design_review_l1',
    ]) {
      harness.store.activityRecords.set(`record-${activityType}`, {
        id: `record-${activityType}`,
        changeRequestId: crId,
        phaseId: null,
        activityType,
        agentId: null,
        status: 'running',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: null,
        outputData: null,
        errorMessage: null,
        correlationId: 'corr',
        startedAt: new Date(),
        completedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
  });

  afterEach(() => {
    resetStructuredContracts();
    resetAllPorts();
  });

  async function run(activityType: string): Promise<AgentResult> {
    const context: AgentContext = await getContextGatherer().gather({
      correlationId: `corr-${activityType}`,
      activityType,
      changeRequestId: crId,
      activityRecordId: `record-${activityType}`,
      stepKey: 'step-1/cycle-1',
      agentConfig: NULL_CONFIG,
    });
    const result = await new NullAgent(NULL_CONFIG).execute(context);
    // The real path persists the output before anything downstream reads it;
    // publishing it here is what makes the NEXT activity's prior_output real
    // rather than a fixture.
    (getPriorOutputReader() as FakePriorOutputReader).set(
      crId,
      activityType,
      result.outputData as unknown as Record<string, unknown>,
    );
    return result;
  }

  // One seat's run of a panel: the context gathered as for the step, its place on the panel set
  // on it as the executor sets it.
  async function runOnPanel(
    activityType: string,
    activityRecordId: string,
    stepKey: string,
    panel: PanelRunContext,
  ): Promise<AgentResult> {
    const context: AgentContext = await getContextGatherer().gather({
      correlationId: `corr-${activityType}`,
      activityType,
      changeRequestId: crId,
      activityRecordId,
      stepKey,
      agentConfig: NULL_CONFIG,
    });
    return new NullAgent(NULL_CONFIG).execute({ ...context, panel });
  }

  it('runs the designer straight after the triage — nothing routes around it', async () => {
    const triage = await run('design_triage');
    expect((triage.outputData as unknown as Record<string, unknown>)['depth']).toBe('full');
    // The step table is flat: triage at 1, the architect at 2, no branch
    // between them and no case that could ever skip one.
    // By literal index: the table starts at 1 since intake left it (4c).
    const at = (stepIndex: number) => CR_STEPS.find((row) => row.stepIndex === stepIndex);
    expect(at(1)?.activityType).toBe('design_triage');
    expect(at(2)?.activityType).toBe('solution_architect');
    expect(new Set(CR_STEPS.map((s) => s.kind))).not.toContain('branch');
  });

  it('assembles the design gate context from the triage output', async () => {
    await run('design_triage');
    const design = await run('solution_architect');
    expect(design.status).toBe('success');
    // As the legacy readers see it: the flat view of the record (doer-reviewer 2.6).
    const out = flatLegacyView(design.outputData as unknown as Record<string, unknown>);
    expect(out['shape']).toBe('structured');
    expect(out['contractId']).toBe('solution_design@1');
    // The designer echoes the depth the triage demanded — it cannot quietly
    // downgrade its own ceremony, and the gate would have said so.
    expect(out['depth']).toBe('full');
    expect(typeof out['oneWayDoor']).toBe('boolean');
    // The map facts hoisted for the commit step and the design card
    // (architect-grooms-the-code-map): the hermetic design proposes nothing
    // and places both its components in `unmapped`, which is the placement
    // every repository accepts.
    expect(out['proposedAreas']).toEqual([]);
    expect(out['unmappedComponents']).toBe(2);
    // The high-level design (high-level-design 6.4): keyed components, and a
    // `feature` with one change map the gate accepted.
    const payload = out['payload'] as SubmitDesignInput;
    expect(payload.components.map((c) => [c.key, c.kind])).toEqual([
      ['P1', 'api'],
      ['P2', 'service'],
    ]);
    expect(payload.highLevel?.profile.shape).toBe('feature');
    expect(payload.highLevel?.views.map((view) => view.kind)).toEqual(['change_map']);
  });

  // 15-functional-domain-gates (15.5): on a change request its functional area list gates, the
  // accepted design is the list's next revision, `solution_architect`'s, and `assessment/areas.md`
  // is re-rendered with it. The hermetic repository has no map: the canned design keeps the
  // incoming `unmapped` entry.
  it('writes the design’s functional area list as the next revision, and its document', async () => {
    await harness.functionalAreaLists.revise({
      changeRequestId: crId,
      revisedBy: 'cr_intake',
      entries: [
        { status: 'existing', functionalAreaId: 'unmapped', role: 'primary', reason: 'no map' },
      ],
    });
    await run('design_triage');
    const design = await run('solution_architect');
    expect(design.status).toBe('success');
    const payload = (design.outputData as unknown as Record<string, unknown>)[
      'payload'
    ] as SubmitDesignInput;
    expect(payload.functionalAreas?.map((e) => e.functionalAreaId)).toEqual(['unmapped']);
    const history = await harness.functionalAreaLists.history(crId);
    expect(history.map((r) => [r.revision, r.revisedBy, r.activityRecordId])).toEqual([
      [1, 'cr_intake', null],
      [2, 'solution_architect', 'record-solution_architect'],
    ]);
    const areasDoc = design.artifacts.find((a) => a.relativePath.endsWith('/assessment/areas.md'));
    expect(areasDoc?.content).toContain('- 2. the high-level design: no change');
  });

  it('writes the whole design document set under design/', async () => {
    await run('design_triage');
    const design = await run('solution_architect');
    const paths = design.artifacts.map((a) => a.relativePath);
    const dir = `_rogo/change-requests/CR-${String(crNumber)}-add-subtract/design`;
    expect(paths).toContain(`${dir}/design.md`);
    expect(paths).toContain(`${dir}/alternatives.md`);
    expect(paths).toContain(`${dir}/decisions.md`);
    expect(paths).toContain(`${dir}/risks.md`);
    expect(paths).toContain(`${dir}/traceability.md`);
    for (const artifact of design.artifacts) {
      // Two artifact kinds, two homes: this CR's design documents, and the
      // decisions it proposed into the shared cross-CR store.
      const expected = artifact.relativePath.startsWith('_rogo/decisions/')
        ? 'design_decision'
        : 'design_doc';
      expect(artifact.artifactType, artifact.relativePath).toBe(expected);
      expect(artifact.content.length).toBeGreaterThan(0);
    }
    expect(paths.some((p) => p.startsWith('_rogo/decisions/'))).toBe(true);
  });

  it('hands the reviewer the rendered document set plus both prior payloads', async () => {
    const triage = await run('design_triage');
    const design = await run('solution_architect');

    // Persist the rendered set the way the executor does, so the reviewer's
    // `design_docs` directive has something real to list.
    const persister = getArtifactPersister();
    for (const artifact of design.artifacts) {
      await persister.writeArtifact(
        'record-solution_architect',
        'step-7',
        null,
        {
          changeRequestId: crId,
          worktreePath: '/fake',
          crDocsDir: `/fake/_rogo/change-requests/CR-${String(crNumber)}-add-subtract`,
        },
        artifact,
      );
    }

    const reviewActivity = harness.store.activities.get('design_review_l1');
    if (!reviewActivity) throw new Error('seed missing design_review_l1');
    harness.store.activities.set('design_review_l1', {
      ...reviewActivity,
      contextRequirements: [
        { kind: 'prior_output', activity_type: 'design_triage' },
        { kind: 'prior_output', activity_type: 'solution_architect' },
      ] as unknown as Record<string, unknown>,
    });

    const context = await getContextGatherer().gather({
      correlationId: 'corr-review',
      activityType: 'design_review_l1',
      changeRequestId: crId,
      activityRecordId: 'record-review',
      stepKey: 'step-1/cycle-1',
      agentConfig: NULL_CONFIG,
    });

    // Structured outputs reach the reviewer unwrapped: the hoisted routing
    // fields plus the validated payload, without the persistence trivia.
    expect(context.priorOutputs['design_triage']).toEqual(
      unwrapPriorOutput(triage.outputData as unknown as Record<string, unknown>),
    );
    expect(context.priorOutputs['solution_architect']?.['depth']).toBe('full');
    expect(context.priorOutputs['solution_architect']).not.toHaveProperty('contractId');
  });

  // mvp-rework 09 (formerly design-panel.e2e, its first case): a panel on both designs — two
  // members and one consolidator per step, every seat a canned Null run. The order the workflow
  // runs them in is sim/design-panel.sim.spec.ts's; what this holds is where each run's documents
  // go: a member's only under its own step folder, and the step's CR-wide document the
  // consolidator's, which is what the design review reads.
  it('a panel on both designs: members write only their step folders, the consolidator the step’s document', async () => {
    await run('design_triage');
    const persister = getArtifactPersister() as FakeArtifactPersister;
    const docs = `_rogo/change-requests/CR-${String(crNumber)}-add-subtract`;
    const cases = [
      { type: 'solution_architect', step: 'default-cr-2', doc: `${docs}/design/design.md` },
      { type: 'detailed_design', step: 'default-cr-4', doc: `${docs}/design/detailed-design.md` },
    ];
    for (const { type, step, doc } of cases) {
      const members: PanelMemberDelivery[] = [];
      for (const key of ['m1', 'm2']) {
        const recordId = `record-${type}-${key}`;
        const memberStepKey = `${step}--${type}~${key}/cycle-1`;
        seedRunning(harness, crId, type, recordId);
        const result = await runOnPanel(type, recordId, memberStepKey, { role: 'member', key });
        expect(result.status).toBe('success');
        const outputData = result.outputData as unknown as Record<string, unknown>;
        // What the executor would store on the member's record.
        const record = harness.store.activityRecords.get(recordId);
        if (record) harness.store.activityRecords.set(recordId, { ...record, outputData });
        members.push({
          key,
          agentId: `agent-${key}`,
          agentName: key,
          family: 'anthropic',
          ranOnFamily: 'anthropic',
          recordId,
          stepKey: memberStepKey,
          outputData,
        });

        // A member's documents sit under its own step folder, and none of them is the step's.
        const written = persister.writtenArtifacts
          .filter((w) => w.activityRecordId === recordId)
          .map((w) => w.artifact.relativePath);
        expect(written.length, `${type} ${key}`).toBeGreaterThan(0);
        for (const path of written) expect(path).toContain(`${docs}/steps/${memberStepKey}/`);
        expect(written).not.toContain(doc);
        expect(flatLegacyView(outputData)['documents']).toEqual(written);
      }

      const consolidatorId = `record-${type}`;
      const result = await runOnPanel(type, consolidatorId, `${step}--${type}/cycle-1`, {
        role: 'consolidator',
        members,
      });
      expect(result.status).toBe('success');
      (getPriorOutputReader() as FakePriorOutputReader).set(
        crId,
        type,
        result.outputData as unknown as Record<string, unknown>,
      );
      // The step's CR-wide document is the consolidator's: the last writer of its path.
      expect(harness.store.producedDocuments.get(`${crId}:${doc}`)?.recordId).toBe(consolidatorId);
      expect(
        persister.writtenArtifacts
          .filter((w) => w.artifact.relativePath === doc)
          .map((w) => w.activityRecordId),
      ).toEqual([consolidatorId]);
    }
  });

  // mvp-rework 07 (design split): the high-level design's gate, then the detailed design built on
  // it and its own gate — all on the canned payloads.
  it('details the high-level design, file by file, and reviews the detail', async () => {
    await run('design_triage');
    const design = await run('solution_architect');
    const highLevel = (design.outputData as unknown as Record<string, unknown>)[
      'payload'
    ] as Record<string, unknown>;
    expect(highLevel['altitude']).toBe('high');

    const detail = await run('detailed_design');
    expect(detail.status).toBe('success');
    const out = detail.outputData as unknown as Record<string, unknown>;
    expect(out['contractId']).toBe('detailed_design@1');
    expect(out['files']).toEqual([
      { path: 'src/P1.ts', status: 'new', areas: ['unmapped'] },
      { path: 'src/P1.spec.ts', status: 'new', areas: ['unmapped'] },
      { path: 'src/P2.ts', status: 'new', areas: ['unmapped'] },
      { path: 'src/P2.spec.ts', status: 'new', areas: ['unmapped'] },
    ]);
    const dir = `_rogo/change-requests/CR-${String(crNumber)}-add-subtract/design`;
    expect(detail.artifacts.map((a) => a.relativePath)).toEqual([`${dir}/detailed-design.md`]);

    const review = await run('detailed_design_review_l1');
    expect(review.status).toBe('success');
    const verdict = review.outputData as unknown as Record<string, unknown>;
    expect(verdict['contractId']).toBe('detailed_design_review@1');
    expect(verdict['decision']).toBe('approved');
    expect(review.artifacts.map((a) => a.relativePath)).toEqual([`${dir}/detailed-review.md`]);
  });
});
