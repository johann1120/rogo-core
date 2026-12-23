// cr:test seeds — the pure core: boundaries off the real CR step table, the
// manifest schema, record selection, staleness classes and the quality gate.

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { CodeWorkflowDefinitionService } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  activityTypesOfStep,
  boundaryFor,
  rehydrateSlice,
  seedableBoundaries,
  sliceAfter,
} from '../../../src/change-requests/core/seeds/boundaries.js';
import { classifySeed } from '../../../src/change-requests/core/seeds/classify.js';
import {
  parseSeedRef,
  SEED_MANIFEST_VERSION,
  type SeedManifest,
  seedDbSchema,
  seedManifestSchema,
} from '../../../src/change-requests/core/seeds/manifest.js';
import {
  judgeSeed,
  mechanicalChecks,
  parseJudgement,
  requiredDocuments,
} from '../../../src/change-requests/core/seeds/quality.js';
import { selectSeedRecords } from '../../../src/change-requests/core/seeds/select.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import {
  registerTextCompletion,
  TextCompletionFailedError,
} from '../../../src/models/core/ports/TextCompletion.port.js';
import { FakeTextCompletion } from '../../../src/shared/core/ports/__fakes__/FakeTextCompletion.js';

let steps: WorkflowStepRow[];

it('reads legacy seed revision intents as null and preserves explicit write identities', () => {
  expect(
    seedDbSchema.shape.documentRevisions.parse([
      { path: 'requirements.md', content: 'legacy', activityRecordId: null },
      {
        path: 'requirements.md',
        content: 'returned',
        activityRecordId: null,
        writeIntentId: 'edit-3',
      },
    ]),
  ).toEqual([
    { path: 'requirements.md', content: 'legacy', activityRecordId: null, writeIntentId: null },
    {
      path: 'requirements.md',
      content: 'returned',
      activityRecordId: null,
      writeIntentId: 'edit-3',
    },
  ]);
});

beforeAll(async () => {
  resetStructuredContracts();
  registerActivityContracts();
  // The table as it is: it starts at design triage (1). The CR's creation,
  // with its intake result, is the boundary before it (stage 2, chunk 4h).
  steps = (await new CodeWorkflowDefinitionService().resolveDefault('cr')).steps;
});

let seq = 0;
beforeEach(() => {
  seq = 0;
});
function row(
  activityType: string,
  overrides: Partial<ActivityRecordRow> & { minute?: number } = {},
): ActivityRecordRow {
  seq++;
  const { minute = seq, ...rest } = overrides;
  const at = new Date(Date.UTC(2026, 8, 10, 12, minute));
  return {
    id: `rec-${String(seq)}`,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType,
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { execution: { agentId: 'a1', harness: 'dsh', model: 'qwen' } },
    outputData: { payload: {} },
    errorMessage: null,
    correlationId: null,
    deliveredSha: `sha-${String(seq)}`,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...rest,
  };
}

function throughDesignReview(): ActivityRecordRow[] {
  return [
    row('request_intake', { minute: 1, outputData: { submitted: { kind: 'change' } } }),
    row('design_triage', {
      minute: 2,
      outputData: { payload: { depth: 'full' }, assuranceLevel: 2, depth: 'full' },
    }),
    row('solution_architect', { minute: 3, status: 'failed', deliveredSha: null }),
    row('solution_architect', { minute: 4, attemptNumber: 2 }),
    row('design_review_l2', {
      minute: 5,
      inputData: { parameters: { assuranceLevel: 2 }, execution: { harness: 'dsh', model: 'q' } },
    }),
    row('design_review_security', { minute: 6, inputData: { parameters: { assuranceLevel: 2 } } }),
  ];
}

// design-levels-adoption 9.1: at `minimal` the detailed design, its review and the test decision
// ran nothing.
function minimalThroughPlanning(): ActivityRecordRow[] {
  return [
    ...throughDesignReview().map((r) =>
      r.activityType === 'design_triage'
        ? {
            ...r,
            outputData: { payload: { depth: 'minimal' }, assuranceLevel: 2, depth: 'minimal' },
          }
        : r,
    ),
    row('release_planner', { minute: 20 }),
  ];
}

describe('seed boundaries', () => {
  it('names every CR-level step before the phases child, in order', () => {
    expect(seedableBoundaries(steps).map((b) => `${String(b.stepIndex)}:${b.name}`)).toEqual([
      '0:request_intake',
      '1:design_triage',
      '2:solution_architect',
      '3:design_review',
      // mvp-rework 07 (design split): gate 5 runs under `design_review` too, so it is named by its
      // producer.
      '4:detailed_design',
      '5:detailed_design_review',
      // test-determination 3.3: the test decision at 6; the planner at 7, its gate at 8.
      '6:test_determination',
      '7:release_planner',
      '8:plan_review',
    ]);
  });

  // The creation is no row of the table: a seed through it is a CR made with
  // its intake result, started from the first step.
  it('names the CR creation `request_intake`, at index 0, before the first row', () => {
    expect(steps[0]?.stepIndex).toBe(1);
    expect(boundaryFor(steps, 'request_intake')).toEqual({ name: 'request_intake', stepIndex: 0 });
    expect(sliceAfter(steps, 0)).toEqual(steps);
  });

  // mvp-rework 07 (design split): two gates under one status would share a seed name.
  it('refuses a table whose boundaries share a name', () => {
    const gate3 = steps.find((s) => s.stepIndex === 3);
    if (gate3 === undefined) throw new Error('no gate 3');
    const twin = { ...gate3, stepIndex: 4, id: 'twin' };
    // Gate 5 is named by its producer; a second gate of the architect's under the same status
    // is too, and so collides with nothing — but a second activity of one type does.
    const design = steps.find((s) => s.stepIndex === 2);
    if (design === undefined) throw new Error('no step 2');
    expect(() =>
      seedableBoundaries([...steps.slice(0, 3), { ...design, stepIndex: 4, id: 'again' }]),
    ).toThrow('seed boundary "solution_architect" names two steps (2 and 4)');
    expect(seedableBoundaries([...steps.slice(0, 3), twin]).at(-1)?.name).toBe(
      'solution_architect_review',
    );
  });

  it('refuses a boundary at or after implementation', () => {
    expect(boundaryFor(steps, 'implementation')).toBeNull();
    expect(boundaryFor(steps, 'cr_closer')).toBeNull();
    expect(boundaryFor(steps, 'plan_review')?.stepIndex).toBe(8);
    expect(boundaryFor(steps, 'test_determination')?.stepIndex).toBe(6);
    // 08: the planning triage is no boundary of today's table.
    expect(boundaryFor(steps, 'planning_triage')).toBeNull();
  });

  it('slices the definition to the steps after the boundary', () => {
    const rest = sliceAfter(steps, 8);
    expect(rest[0]?.stepIndex).toBe(9);
    expect(rest[0]?.kind).toBe('child_workflow');
  });

  it('rehydrates a slice back to the whole pipeline for the view', () => {
    const { steps: whole, seededThroughStepIndex } = rehydrateSlice(sliceAfter(steps, 8), steps);
    expect(whole.map((s) => s.stepIndex)).toEqual(steps.map((s) => s.stepIndex));
    expect(seededThroughStepIndex).toBe(8);
  });

  it('leaves a normally started definition alone', () => {
    const { steps: whole, seededThroughStepIndex } = rehydrateSlice(steps, steps);
    expect(whole).toHaveLength(steps.length);
    expect(seededThroughStepIndex).toBeNull();
  });

  it('a gate owns its producer and every validator of every level', () => {
    const gate = steps.find((s) => s.stepIndex === 3);
    if (!gate) throw new Error('no step 3');
    expect(gate.kind).toBe('gate_cycle');
    const types = activityTypesOfStep(gate);
    expect(types).toContain('solution_architect');
    expect(types).toContain('design_review_l1');
    expect(types).toContain('design_review_l3');
    expect(types).toContain('design_review_cost');
  });
});

describe('seed manifest', () => {
  it('parses scenario@step and nothing else', () => {
    expect(parseSeedRef('ledgerly-payments@plan_review')).toEqual({
      scenario: 'ledgerly-payments',
      step: 'plan_review',
    });
    expect(() => parseSeedRef('plan_review')).toThrow(/expected <scenario>@<step>/);
  });

  it('refuses an older manifest version', () => {
    expect(seedManifestSchema.safeParse({ version: 0 }).success).toBe(false);
  });

  it('refuses a seed captured before the CR store held the CR’s own records (one-cr-store 6.3, 6.4)', () => {
    expect(seedManifestSchema.safeParse(manifest()).success).toBe(true);
    expect(seedManifestSchema.safeParse({ ...manifest(), version: 3 }).success).toBe(false);
  });
});

describe('selectSeedRecords', () => {
  it('carries every CR-level record of the covered steps and one prior result per step', () => {
    const sel = selectSeedRecords(steps, 3, throughDesignReview());
    expect(sel.missing).toEqual([]);
    expect(sel.records.map((r) => r.activityType)).toEqual([
      'request_intake',
      'design_triage',
      'solution_architect',
      'solution_architect',
      'design_review_l2',
      'design_review_security',
    ]);
    expect(sel.priorResults.map((p) => [p.stepIndex, p.activityType])).toEqual([
      [0, 'request_intake'],
      [1, 'design_triage'],
      [2, 'solution_architect'],
      [3, null],
    ]);
    // The architect's prior result is the SUCCESSFUL attempt.
    expect(sel.priorResults[2]?.activityRecordIds).toEqual(['rec-4']);
    // The gate's result carries its validators' ids.
    expect(sel.priorResults[3]?.activityRecordIds).toEqual(['rec-5', 'rec-6']);
  });

  it('a seed through the creation carries the intake record and nothing else', () => {
    const sel = selectSeedRecords(steps, 0, throughDesignReview());
    expect(sel.missing).toEqual([]);
    expect(sel.records.map((r) => [r.stepIndex, r.activityType])).toEqual([[0, 'request_intake']]);
    expect(sel.priorResults.map((p) => [p.stepIndex, p.activityType])).toEqual([
      [0, 'request_intake'],
    ]);
    expect(requiredDocuments(steps, 0)).toEqual(['requirements.md', 'assessment/requirements.md']);
  });

  it('a minimal seed past the detailed design owes it nothing: no success, no document', () => {
    const sel = selectSeedRecords(steps, 7, minimalThroughPlanning());
    expect(sel.missing).toEqual([]);
    expect(sel.records.map((r) => r.activityType)).not.toContain('detailed_design');
    expect(sel.records.map((r) => r.activityType)).not.toContain('test_determination');
    expect(sel.assurance.depth).toBe('minimal');
    expect(requiredDocuments(steps, 7, 'minimal')).not.toContain('design/detailed-design.md');
    expect(requiredDocuments(steps, 7, 'full')).toContain('design/detailed-design.md');
  });

  it('a full seed past the detailed design still owes its success', () => {
    const rows = minimalThroughPlanning().map((r) =>
      r.activityType === 'design_triage'
        ? { ...r, outputData: { payload: { depth: 'full' }, assuranceLevel: 2, depth: 'full' } }
        : r,
    );
    expect(selectSeedRecords(steps, 7, rows).missing).toEqual([
      'detailed_design',
      'Detailed design review',
      'test_determination',
    ]);
  });

  it('names a missing intake record like any missing step', () => {
    const rows = throughDesignReview().filter((r) => r.activityType !== 'request_intake');
    expect(selectSeedRecords(steps, 1, rows).missing).toEqual(['request_intake']);
  });

  it('pins the tip to the latest delivered commit', () => {
    const sel = selectSeedRecords(steps, 3, throughDesignReview());
    expect(sel.tip).toEqual({ sha: 'sha-6', source: 'deliveredSha' });
  });

  it('reads the assurance level the gate ran at and the triage depth', () => {
    const sel = selectSeedRecords(steps, 3, throughDesignReview());
    expect(sel.assurance).toEqual({ level: 2, depth: 'full' });
  });

  it('records which agent produced each activity', () => {
    const sel = selectSeedRecords(steps, 1, throughDesignReview());
    expect(sel.execution['design_triage']).toEqual({
      agentId: 'a1',
      harness: 'dsh',
      model: 'qwen',
    });
  });

  it('names the steps that have no success record', () => {
    // mvp-rework 07 (design split): indexes from 4 on shifted by two — the detail and its gate;
    // 08 (planner): back by one, no planning triage; test-determination 3.3: the test decision at 6.
    const sel = selectSeedRecords(steps, 8, throughDesignReview());
    expect(sel.missing).toEqual([
      'detailed_design',
      'Detailed design review',
      'test_determination',
      'release_planner',
      'Plan review',
    ]);
  });

  it('ignores phase-scoped records', () => {
    const rows = [...throughDesignReview(), row('developer', { phaseId: 'phase-1' })];
    const sel = selectSeedRecords(steps, 3, rows);
    expect(sel.records.some((r) => r.activityType === 'developer')).toBe(false);
  });
});

function manifest(overrides: Partial<SeedManifest> = {}): SeedManifest {
  return {
    version: SEED_MANIFEST_VERSION,
    repo: 'rogo-mvp-test',
    scenario: 'readme-status',
    step: 'design_review',
    boundaryStepIndex: 3,
    stamp: '2026-09-10T12:00:00.000Z',
    capturedAt: '2026-09-10T12:30:00.000Z',
    capturedFrom: { crId: 'cr-1', crNumber: 1, slug: 'readme', title: 'Readme [cr:test x]' },
    repository: {
      name: 'rogo-mvp-test',
      repoUrl: 'https://example/r.git',
      targetBranch: 'develop',
      baseSha: 'base',
    },
    tip: { sha: 'sha-6', source: 'deliveredSha' },
    assurance: { level: 2, depth: 'full' },
    fingerprints: {
      definition: 'def',
      scenario: 'scn',
      shared: 'shared',
      perActivity: { design_triage: { prompt: 'p1', contract: 'c1' } },
      target: { codeMap: 'map' },
    },
    execution: { design_triage: { agentId: 'a1', harness: 'dsh', model: 'qwen' } },
    quality: { checks: [], judge: { model: 'm', verdict: 'accept', reasons: [] } },
    rogo: { headSha: null, dirty: null, migration: null },
    ...overrides,
  };
}

const same = (): Parameters<typeof classifySeed>[1] => ({
  fingerprints: manifest().fingerprints,
  execution: manifest().execution,
  targetBranchSha: 'base',
  repositoryResolved: true,
});

describe('classifySeed', () => {
  it('is fresh when nothing moved', () => {
    expect(classifySeed(manifest(), same())).toEqual({ class: 'fresh', hard: [], soft: [] });
  });

  it('is hard when the repository it names is gone — a dev-DB reset remints ids', () => {
    const cur = same();
    cur.repositoryResolved = false;
    const c = classifySeed(manifest(), cur);
    expect(c.class).toBe('hard');
    expect(c.hard[0]).toContain('not registered any more');
  });

  it('is hard when the definition, scenario, shared source or a contract changed', () => {
    const cur = same();
    cur.fingerprints = {
      ...cur.fingerprints,
      perActivity: { design_triage: { prompt: 'p1', contract: 'c2' } },
    };
    const c = classifySeed(manifest(), cur);
    expect(c.class).toBe('hard');
    expect(c.hard).toEqual(['contract for "design_triage" changed']);
  });

  it('is soft when a prompt, a model or the target moved', () => {
    const cur = same();
    cur.fingerprints = {
      ...cur.fingerprints,
      perActivity: { design_triage: { prompt: 'p2', contract: 'c1' } },
    };
    cur.execution = { design_triage: { agentId: 'a9', harness: 'claude_code', model: 'opus' } };
    cur.targetBranchSha = 'moved';
    const c = classifySeed(manifest(), cur);
    expect(c.class).toBe('soft');
    expect(c.hard).toEqual([]);
    expect(c.soft).toHaveLength(3);
  });
});

describe('quality gate', () => {
  it('requires the documents the boundary implies', () => {
    expect(requiredDocuments(steps, 3)).toEqual([
      'requirements.md',
      'assessment/requirements.md',
      'design/triage.md',
      'design/design.md',
    ]);
    // The plan file is named by the release planner, not by the seed.
    expect(requiredDocuments(steps, 7).at(-1)).toEqual(['plan.yaml', 'plan.md']);
    // mvp-rework 07 (design split): the detailed design's document, at its boundary.
    expect(requiredDocuments(steps, 4).at(-1)).toBe('design/detailed-design.md');
  });

  it('fails documents_present on a placeholder and passes with real content', () => {
    const selection = selectSeedRecords(steps, 1, throughDesignReview());
    const thin = mechanicalChecks({
      steps,
      boundaryStepIndex: 1,
      selection,
      gateExhausted: false,
      documents: [{ path: 'requirements.md', content: 'x'.repeat(100) }],
    });
    expect(thin.find((c) => c.name === 'documents_present')?.pass).toBe(false);
    const full = mechanicalChecks({
      steps,
      boundaryStepIndex: 1,
      selection,
      gateExhausted: false,
      documents: [
        { path: 'requirements.md', content: 'x'.repeat(100) },
        { path: 'assessment/requirements.md', content: 'y'.repeat(100) },
        { path: 'design/triage.md', content: 'z'.repeat(100) },
      ],
    });
    expect(full.find((c) => c.name === 'documents_present')?.pass).toBe(true);
    expect(full.find((c) => c.name === 'every_step_succeeded')?.pass).toBe(true);
    expect(full.find((c) => c.name === 'tip_delivered')?.pass).toBe(true);
    expect(full.find((c) => c.name === 'no_gate_exhausted')?.pass).toBe(true);
  });

  it('refuses a gate that passed on exhaustion', () => {
    const selection = selectSeedRecords(steps, 1, throughDesignReview());
    const checks = mechanicalChecks({
      steps,
      boundaryStepIndex: 1,
      selection,
      gateExhausted: true,
      documents: [],
    });
    expect(checks.find((c) => c.name === 'no_gate_exhausted')?.pass).toBe(false);
  });

  it('parses the judge and treats anything but a clean accept as a rejection', () => {
    expect(parseJudgement('{"verdict":"accept","reasons":[]}', 'm')).toEqual({
      model: 'm',
      verdict: 'accept',
      reasons: [],
    });
    expect(
      parseJudgement('Sure! {"verdict":"reject","reasons":["thin design"]}', 'm').reasons,
    ).toEqual(['thin design']);
    expect(parseJudgement('{"verdict":"reject"}', 'm').reasons).toEqual([
      'judge rejected without reasons',
    ]);
  });

  // run-logging 2.7 × 2.1: a judge whose run failed (`TextCompletionFailedError`) rejects the seed
  // with what it said, as before (422 SEED_REJECTED), never a thrown capture (500).
  it('a judge that could not run rejects the seed with its evidence', async () => {
    registerTextCompletion(
      new FakeTextCompletion(() => {
        throw new TextCompletionFailedError('the run failed', {
          model: 'opus',
          subtype: 'error_during_execution',
          text: 'Credit balance is too low',
        });
      }),
    );
    const judgement = await judgeSeed(
      { scenario: 's', step: 'plan_review', requirements: 'r', documents: [] },
      { model: 'opus' },
    );
    expect(judgement.verdict).toBe('reject');
    expect(judgement.reasons[0]).toBe('the judge could not run: the run failed');
    expect(judgement.reasons[1]).toContain('Credit balance is too low');
  });

  // run-logging 2.1: a reply that cannot be read rejects with why and what the judge said (old: a
  // fixed "no JSON object" / "malformed JSON" reason, the reply dropped; a verdict it did not ask
  // for read as a reject without reasons).
  it('rejects an unreadable reply with the parse or schema issue and the reply itself', () => {
    expect(parseJudgement('no json here', 'm')).toEqual({
      model: 'm',
      verdict: 'reject',
      reasons: [
        "the judge's reply could not be read (no_json): the reply holds no JSON object",
        'the reply: no json here',
      ],
    });
    const maybe = parseJudgement('{"verdict":"maybe"}', 'm');
    expect(maybe.verdict).toBe('reject');
    expect(maybe.reasons[0]).toMatch(/^the judge's reply could not be read \(schema\): verdict:/);
    expect(maybe.reasons[1]).toBe('the reply: {"verdict":"maybe"}');
  });
});
