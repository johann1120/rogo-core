import { beforeAll, describe, expect, it } from 'vitest';

import { nullSpecSource } from '../../../src/change-requests/core/activities/developer/contract.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { decisionSpecList } from '../../../src/change-requests/core/activities/release-plan/design-files.js';
import {
  type ReleasePlanGateContext,
  releasePlanGateReason,
} from '../../../src/change-requests/core/activities/release-plan/gate.js';
import type { SubmitReleasePlanInput } from '../../../src/change-requests/core/activities/release-plan/schema.js';
import { requirementProofBlock } from '../../../src/change-requests/core/activities/requirement-proof.js';
import { requirementSpecFactsFor } from '../../../src/change-requests/core/activities/requirement-specs-facts.js';
import { testDecisionCheck } from '../../../src/change-requests/core/activities/test-determination/checks/decision.js';
import type { SubmitTestDeterminationInput } from '../../../src/change-requests/core/activities/test-determination/schema.js';
import type { UpstreamReads } from '../../../src/change-requests/core/domain/prior-output.js';
import { checkOf } from '../../../src/change-requests/core/levels/checks.js';
import {
  REQUIREMENT_SPECS_CHECK_ID,
  type RequirementSpecsDelivery,
} from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import { testDeclarationsOf } from '../../../src/shared/core/domain/citation/test-titles.js';
import { detailedDesignPrior } from '../../_helpers/detailed-design-record.js';

beforeAll(() => {
  registerActivityContracts();
});

const CODE = 'src/reminders/schedule.ts';
const ADDED = 'test/unit/reminders/schedule.spec.ts';
const JOURNEY = 'test/unit/reminders/journey.spec.ts';
const COPY = 'test/unit/reminders/copy.spec.ts';
const SHARED = 'schedules the reminder and records who asked';
const RETURNS = 'returns to the list after scheduling';
const RENDERS = 'renders the approved copy';

const DECISION: SubmitTestDeterminationInput = {
  summary: ['One new test shows two requirements; one journey gains an assertion.'],
  cases: [
    {
      id: 'T1',
      requirementIds: ['R1', 'R2'],
      action: 'add',
      spec: ADDED,
      title: SHARED,
      expected: 'The reminder is queued with the requester on it.',
      failure: 'A reminder queued without its requester would pass.',
    },
    {
      id: 'T2',
      requirementIds: ['R3'],
      action: 'strengthen',
      spec: JOURNEY,
      title: RETURNS,
      expected: 'The list shows the new reminder after the return.',
      assertion: 'The returned list holds the reminder just scheduled.',
    },
    {
      id: 'T3',
      requirementIds: ['R4'],
      action: 'reuse',
      spec: COPY,
      title: RENDERS,
      expected: 'The copy reads as approved.',
    },
  ],
};
const REQUIREMENTS = ['R1', 'R2', 'R3', 'R4'];

function stored(payload: unknown, contractId: string, levelId?: string): Record<string, unknown> {
  return {
    shape: 'structured',
    contractId,
    summary: contractId,
    ...(levelId !== undefined && { identity: { side: 'doer', levelId } }),
    payload,
    delivered: { documents: [] },
  };
}

function reads(outputs: Record<string, Record<string, unknown>>, named?: string[]): UpstreamReads {
  return {
    levelDoers: new Set(Object.keys(outputs)),
    deliveries: new Map(
      Object.entries(outputs).map(([type, output]) => [
        type,
        { recordId: `${type}-accepted`, output },
      ]),
    ),
    ...(named !== undefined && { stepSources: new Set(named) }),
  };
}

async function owed(upstream: UpstreamReads): Promise<RequirementSpecsDelivery | null> {
  const facts = await requirementSpecFactsFor({
    levelId: 'developer',
    changeRequestId: 'cr-end-to-end',
    worktreePath: '/nowhere',
    crDocsDir: '/nowhere',
    planPhaseId: 'P1',
    upstream,
  });
  return facts.delivery;
}

type Tree = Readonly<Record<string, readonly string[]>>;

function titlesIn(tree: Tree, path: string): readonly string[] {
  return new Map(Object.entries(tree)).get(path) ?? [];
}

function judged(
  delivery: RequirementSpecsDelivery | null,
  tree: Tree,
  changed: readonly string[],
  manifest: readonly string[] = [ADDED, JOURNEY, COPY],
) {
  return checkOf(REQUIREMENT_SPECS_CHECK_ID).run(delivery, {
    lastPhase: true,
    pathExists: (path) => path in tree,
    manifest: new Set(manifest),
    testDeclarations: (path) =>
      path in tree ? testDeclarationsOf(nullSpecSource(titlesIn(tree, path))) : null,
    changedPaths: new Set(changed),
  });
}

const BASE: Tree = { [JOURNEY]: [RETURNS], [COPY]: [RENDERS] };
const DONE: Tree = { ...BASE, [ADDED]: [SHARED] };
const DECIDED = reads({ test_determination: stored(DECISION, 'test_determination@1') }, [
  'test_determination',
]);

describe('one decision, from its own check to the developer’s last submit', () => {
  it('is accepted: every requirement accounted for, the evidence it reuses is in the tree', () => {
    const result = testDecisionCheck.run(DECISION, {
      requirementIds: REQUIREMENTS,
      pathExists: (path) => path in BASE,
      declarationsOf: (path) =>
        path in BASE
          ? { state: 'read', declared: testDeclarationsOf(nullSpecSource(titlesIn(BASE, path))) }
          : { state: 'unread' },
    });
    expect(result.findings).toEqual([]);
  });

  it('the planner places the added and the strengthened file, never the reused one', () => {
    const prior = {
      detailed_design: detailedDesignPrior({ files: [{ path: CODE, status: 'existing' }] }),
      test_determination: stored(DECISION, 'test_determination@1'),
    };
    const specs = decisionSpecList(prior) ?? [];
    expect(specs.map((spec) => [spec.path, spec.status])).toEqual([
      [ADDED, 'new'],
      [JOURNEY, 'existing'],
    ]);
    const context: ReleasePlanGateContext = {
      requirementIds: REQUIREMENTS,
      detailedDesignTold: true,
      designFiles: [{ path: CODE, status: 'existing', designStatus: 'existing', areas: [] }],
      beyondCodeList: [],
      beyondCodeSource: 'detailed_design',
      riskIds: [],
      planningConditions: [],
      listing: null,
      documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
      decisionSpecs: specs,
    };
    const files = [
      { path: CODE, status: 'existing' as const },
      { path: ADDED, status: 'new' as const },
      { path: JOURNEY, status: 'existing' as const },
    ];
    const plan = (placed: typeof files): SubmitReleasePlanInput => ({
      summary: ['Schedule a reminder.'],
      phases: [
        {
          id: 'P1',
          title: 'Schedule a reminder',
          delivers: ['A reminder is scheduled.'],
          files: placed,
          after: [],
          beyondCode: [],
          createsFunctionalAreas: [],
          satisfies: ['R1'],
          steps: [
            {
              id: 'S1',
              title: 'Schedule it',
              does: ['Queue the reminder with its requester.'],
              files: placed.map((file) => file.path),
              doneMeans: ['The reminder is queued with its requester.'],
              after: [],
            },
          ],
        },
      ],
      documentConformance: [],
    });
    expect(releasePlanGateReason(plan(files), context)).toBeNull();
    expect(releasePlanGateReason(plan(files.slice(0, 2)), context)).toContain(JOURNEY);
  });

  it('the developer owes each decided test once: the shared case is one test for both requirements', async () => {
    const delivery = await owed(DECIDED);
    expect(delivery?.source).toBe('test_determination');
    const tests = new Set(
      (delivery?.links ?? []).flatMap((link) =>
        (link.cases ?? []).map((title) => `${link.specs.join('|')}#${title}`),
      ),
    );
    expect([...tests]).toEqual([
      `${ADDED}#${SHARED}`,
      `${JOURNEY}#${RETURNS}`,
      `${COPY}#${RENDERS}`,
    ]);
    expect([...new Set((delivery?.links ?? []).flatMap((link) => link.edits ?? []))]).toEqual([
      ADDED,
      JOURNEY,
    ]);
    expect(nullSpecSource([SHARED]).match(/^it\(/gm)).toHaveLength(1);
  });

  it('work that wrote the new test and changed the strengthened one is clear', async () => {
    const result = judged(await owed(DECIDED), DONE, [CODE, ADDED, JOURNEY]);
    expect(result.findings).toEqual([]);
    expect(result.items.map((item) => [item.id, item.outcome])).toEqual([
      ['R1', 'clear'],
      ['R2', 'clear'],
      ['R3', 'clear'],
      ['R4', 'clear'],
    ]);
    expect(requirementProofBlock(result)).toBeNull();
  });

  it('a decided test that was not written refuses the submit and the approval', async () => {
    const result = judged(await owed(DECIDED), { ...DONE, [ADDED]: ['schedules something'] }, [
      CODE,
      ADDED,
      JOURNEY,
    ]);
    expect(requirementProofBlock(result)).toMatchObject({
      kind: 'missing',
      source: 'test_determination',
      missingCases: [
        { requirementId: 'R1', case: SHARED, specs: [ADDED] },
        { requirementId: 'R2', case: SHARED, specs: [ADDED] },
      ],
    });
  });

  it('a strengthened test the change never touched is flagged: its title alone proves nothing', async () => {
    const result = judged(await owed(DECIDED), DONE, [CODE, ADDED]);
    expect(result.items.find((item) => item.id === 'R3')).toEqual({
      kind: 'part',
      id: 'R3',
      outcome: 'flagged',
      codes: ['requirement_spec_unchanged'],
    });
    expect(result.items.find((item) => item.id === 'R4')?.outcome).toBe('clear');
  });

  it('a change whose diff could not be read is not counted as having strengthened it', async () => {
    const result = checkOf(REQUIREMENT_SPECS_CHECK_ID).run(await owed(DECIDED), {
      lastPhase: true,
      pathExists: (path) => path in DONE,
      manifest: new Set([ADDED, JOURNEY, COPY]),
      testDeclarations: (path) => testDeclarationsOf(nullSpecSource(titlesIn(DONE, path))),
      changedPaths: null,
    });
    expect(result.items.find((item) => item.id === 'R3')).toMatchObject({
      outcome: 'not_checked',
      codes: ['changes_unread'],
    });
  });

  it('a repair is held to the same list: a second read of the same decision owes nothing new', async () => {
    expect(await owed(DECIDED)).toEqual(await owed(DECIDED));
    const repaired = judged(await owed(DECIDED), DONE, [CODE, ADDED, JOURNEY]);
    expect(repaired.findings).toEqual([]);
  });
});

describe('the flows that add nothing still run the check', () => {
  it('zero additions: only reused evidence, no file to place, and the reused test must still be there', async () => {
    const none: SubmitTestDeterminationInput = {
      summary: ['The existing test already shows it.'],
      cases: [
        {
          id: 'T1',
          requirementIds: ['R1'],
          action: 'reuse',
          spec: COPY,
          title: RENDERS,
          expected: 'The copy reads as approved.',
        },
      ],
    };
    const upstream = reads({ test_determination: stored(none, 'test_determination@1') }, [
      'test_determination',
    ]);
    expect(decisionSpecList({ test_determination: stored(none, 'test_determination@1') })).toEqual(
      [],
    );
    const delivery = await owed(upstream);
    expect(delivery?.links).toEqual([{ requirementId: 'R1', specs: [COPY], cases: [RENDERS] }]);
    expect(judged(delivery, BASE, [CODE]).applicability).toBe('applicable');
    expect(judged(delivery, BASE, [CODE]).findings).toEqual([]);
    expect(requirementProofBlock(judged(delivery, {}, [CODE]))).toMatchObject({
      kind: 'missing',
      missing: [{ requirementId: 'R1', path: COPY }],
    });
  });

  it('minimal: the step was skipped with the detailed design, and the plan steps hold the links', async () => {
    const plan = {
      summary: ['planner'],
      phases: [
        {
          id: 'P1',
          satisfies: ['R1', 'R2'],
          files: [{ path: ADDED, status: 'new' }],
          steps: [{ id: 'S1', files: [ADDED], verifies: ['R1'] }],
        },
      ],
    };
    const delivery = await owed(
      reads({ release_planner: stored(plan, 'release_plan@1', 'planner') }, ['test_determination']),
    );
    expect(delivery).toMatchObject({ source: 'planner', flagsUnnamed: true });
    const result = judged(delivery, {}, [CODE]);
    expect(result.applicability).toBe('applicable');
    expect(requirementProofBlock(result)).toMatchObject({
      kind: 'missing',
      missing: [{ requirementId: 'R1', path: ADDED }],
    });
    expect(result.items.find((item) => item.id === 'R2')?.codes).toEqual([
      'requirement_spec_unnamed',
    ]);
  });

  it('a definition frozen before the step: the detailed design’s list, checked as it was', async () => {
    const design = {
      summary: ['detailed_design'],
      verification: [{ requirementId: 'R1', method: 'test', specs: [ADDED], cases: [SHARED] }],
    };
    const delivery = await owed(
      reads({ detailed_design: stored(design, 'detailed_design@1', 'detailed_design') }),
    );
    expect(delivery).toEqual({
      source: 'detailed_design',
      links: [{ requirementId: 'R1', specs: [ADDED], cases: [SHARED] }],
    });
    expect(judged(delivery, DONE, []).findings).toEqual([]);
    expect(requirementProofBlock(judged(delivery, BASE, []))).toMatchObject({ kind: 'missing' });
  });
});
