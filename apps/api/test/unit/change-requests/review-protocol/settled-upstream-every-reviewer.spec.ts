// "Did an upstream item move since it was judged" for every reviewer with an upstream level
// (plan-review-on-the-shared-doer-reviewer-base 3.5): the settled-upstream read
// (`review-protocol/settled-upstream.ts`, its I/O `structured-contract/settled-upstream-run.ts`)
// serves, told its upstream by id, every reviewer whose level builds on another — by the frozen
// gate row's level and parent, never by a name — and, told none (a legacy input), only a contract
// that declares `readsUpstreamVerdicts` (the plan review), as before.
//
// The hermetic architect gate of `_revise-fixture.ts`: the canned design, its list three `must`
// obligations answered `holds` at a file each (`src/a.ts`, `src/b.ts`, `src/c.ts`, on disk in the
// fixture's worktree), approved by its L2 reviewer, whose confirm rows are stamped as the engine
// stamps them. A later reviewer shown the architect's list — the detailed design's reviewer (its
// level's parent is the architect's), and code review at the phase gate (the architect's is one of
// its three upstream levels) — is told the architect's accepted record by id. An unmoved item is
// settled: not owed a row. One whose cited file moved is judged again.

/* eslint-disable security/detect-non-literal-fs-filename -- the fixture's temp worktree */

import { mkdirSync, writeFileSync } from 'node:fs';

import type { CompiledDocument, DocumentConformance, UpstreamConformance } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SOLUTION_DESIGN_CONTRACT_ID } from '../../../../src/change-requests/core/activities/solution-design/tools.js';
import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import type { DefinitionSnapshot } from '../../../../src/change-requests/core/domain/definition-snapshot.js';
import type { UpstreamReads } from '../../../../src/change-requests/core/domain/prior-output.js';
import { unwrapPriorOutput } from '../../../../src/change-requests/core/domain/prior-output.js';
import type {
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type { DoerProtocolAdapter } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import {
  fileDigestOf,
  recheckReadsOf,
  withRecheckStamps,
} from '../../../../src/change-requests/core/review-protocol/recheck.js';
import { readsSettledUpstream } from '../../../../src/change-requests/core/review-protocol/settled-upstream.js';
import { getStructuredContract } from '../../../../src/change-requests/core/structured-contract/index.js';
import {
  runReadsSettledUpstream,
  settledUpstreamOfRun,
  settledUpstreamSection,
} from '../../../../src/change-requests/core/structured-contract/settled-upstream-run.js';
import type { AttestationGateContext } from '../../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  owedNow,
  producersOf,
} from '../../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { obligationLedgerFor } from '../../../../src/governance/core/obligation-ledger/ledger.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeCoChangeIndex } from '../../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import type { ReviseWorld } from '../_revise-fixture.js';
import { BASE, BASE_STEP, CR, REVIEW_STEP, reviseWorld } from '../_revise-fixture.js';

// ── the architect's list and its approving review ──────────────────────────

function doc(id: string): CompiledDocument {
  return {
    id,
    title: id,
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['process'],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: '## Statement\n\nThe statement.',
    bodySections: [],
    statement: '',
    digest: `${id}-digest`,
  };
}

const DOCS = [doc('rule.a'), doc('rule.b'), doc('rule.c')];
const A = 'rule.a#1';
const B = 'rule.b#1';
const C = 'rule.c#1';
const ARCHITECT = 'solution_architect';
const APPROVAL = 'record-architect-review-approved';
const LEDGER = obligationLedgerFor(DOCS);
const FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts'] as const;

// Each obligation answered `holds` at its own file.
const ANSWERS: DocumentConformance[] = DOCS.map((entry) => ({
  documentId: entry.id,
  status: 'holds' as const,
  items: [{ n: 1, status: 'holds' as const, locator: `src/${entry.id.slice('rule.'.length)}.ts` }],
}));

let at = Date.parse('2026-11-09T09:00:00.000Z');

function record(
  id: string,
  activityType: string,
  inputData: Record<string, unknown>,
  outputData: Record<string, unknown>,
): ActivityRecordRow {
  at += 60_000;
  return {
    id,
    changeRequestId: CR,
    phaseId: null,
    activityType,
    agentId: 'agent-1',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: new Date(at),
    completedAt: new Date(at),
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
}

// The architect's record as a later step's prior outputs hold it: its list stamped, its answers.
function architectPrior(world: ReviseWorld): Record<string, unknown> {
  return {
    ...unwrapPriorOutput(world.store.activityRecords.get(BASE)?.outputData ?? {}),
    obligationLedger: LEDGER,
    documentConformance: ANSWERS,
  };
}

// The attestation context of a reviewer shown the architect's list.
function attestationOf(world: ReviseWorld): AttestationGateContext {
  return { producers: producersOf({ [ARCHITECT]: architectPrior(world) }), pathExists: null };
}

function writeFiles(world: ReviseWorld, moved: readonly string[] = []): void {
  mkdirSync(`${world.worktree}/src`, { recursive: true });
  for (const file of FILES) {
    writeFileSync(
      `${world.worktree}/${file}`,
      `// ${file}${moved.includes(file) ? ', moved' : ''}\n`,
    );
  }
}

// The architect's gate as the history holds it: the design (its opening) and its L2's approval,
// every confirm row stamped as the engine stamps it, on the files as they are when it approves.
function architectGate(world: ReviseWorld): ActivityRecordRow[] {
  const design = world.store.activityRecords.get(BASE);
  if (design === undefined) throw new Error('the fixture has no design');
  const atReview = attestationOf(world);
  const adapter = getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID).reviewProtocol as
    | DoerProtocolAdapter<unknown, unknown>
    | undefined;
  if (adapter === undefined) throw new Error('the design contract has no protocol');
  const sources = {
    reviewed: { recordId: BASE, activityType: ARCHITECT, payload: world.base, adapter },
  };
  const rows: UpstreamConformance[] = DOCS.map((entry) => ({
    activityType: ARCHITECT,
    documentId: entry.id,
    obligationId: `${entry.id}#1`,
    assessment: 'confirmed',
    locator: `src/${entry.id.slice('rule.'.length)}.ts`,
    reason: 'It holds at the file it cites.',
  }));
  const digests = new Map(
    recheckReadsOf(rows, atReview, sources).map((file) => [file, fileDigestOf(`// ${file}\n`)]),
  );
  const approval = withRecheckStamps(
    {
      contractId: 'design_review@1',
      decision: 'approved',
      payload: { verdict: 'approve', revisionId: 1, comments: [] },
      upstreamConformance: rows,
      attestedLedgers: { [ARCHITECT]: LEDGER.digest },
    } as never,
    atReview,
    digests,
    sources,
    { tickLapse: 'obligation' },
  );
  return [
    record(BASE, ARCHITECT, { stepKey: BASE_STEP }, design.outputData ?? {}),
    record(
      APPROVAL,
      'design_review_l2',
      { stepKey: REVIEW_STEP, parameters: { assuranceLevel: 2 } },
      approval,
    ),
  ];
}

// The run's upstream, as the workflow hands it and the engine reads it by id: the architect's
// accepted record.
function toldArchitect(world: ReviseWorld, recordId = BASE): UpstreamReads {
  return {
    levelDoers: new Set([ARCHITECT, 'detailed_design', 'release_planner', 'developer']),
    deliveries: new Map([
      [ARCHITECT, { recordId, output: world.store.activityRecords.get(BASE)?.outputData ?? {} }],
    ]),
  };
}

// ── the later reviewers ─────────────────────────────────────────────────────

interface Later {
  activityType: string;
  stepKey: string;
  // The contract's own declaration (`readsUpstreamVerdicts`).
  declared: boolean;
}

const DETAILED_DESIGN_REVIEW: Later = {
  activityType: 'detailed_design_review_l2',
  stepKey: 'default-cr-5--detailed_design_review_l2/cycle-1',
  declared: false,
};
const CODE_REVIEW: Later = {
  activityType: 'code_review_l2',
  stepKey: 'phase-1--default-phase-2--code_review_l2/cycle-1',
  declared: false,
};
const PLAN_REVIEW: Later = {
  activityType: 'plan_review_l2',
  stepKey: 'default-cr-8--plan_review_l2/cycle-1',
  declared: true,
};
const DESIGN_REVIEW: Later = {
  activityType: 'design_review_l2',
  stepKey: 'default-cr-3--design_review_l2/cycle-2',
  declared: false,
};
const FINAL_REVIEW: Later = {
  activityType: 'cr_reviewer',
  stepKey: 'default-cr-10--cr_reviewer/cycle-1',
  declared: false,
};

async function settledFor(
  world: ReviseWorld,
  later: Later,
  over: { upstream?: UpstreamReads | null; definition?: DefinitionSnapshot } = {},
) {
  const upstream = over.upstream === undefined ? toldArchitect(world) : over.upstream;
  const attestation = attestationOf(world);
  const input = {
    readsUpstreamVerdicts: later.declared,
    run: {
      activityType: later.activityType,
      stepKey: later.stepKey,
      worktreePath: world.worktree,
      assuranceLevel: 2 as const,
      ...(upstream !== null && { upstream }),
    },
    records: architectGate(world),
    definition: over.definition,
    attestation,
  };
  const settled = await settledUpstreamOfRun(input);
  return {
    attestation,
    settled,
    ids: settled.map((item) => item.obligationId),
    section: await settledUpstreamSection(input),
  };
}

// A gate row as a change request frozen before the rows carried their level holds it.
function withoutLevel(step: WorkflowStepRow): WorkflowStepRow {
  if (step.kind !== 'gate_cycle') return step;
  const config = { ...step.config };
  delete config.levelId;
  delete config.levelParent;
  delete config.levelParentWhenSkipped;
  return { ...step, config };
}

function stripLevels(row: WorkflowDefinitionRow): WorkflowDefinitionRow {
  return { ...row, steps: row.steps.map((step) => withoutLevel(step)) };
}

// The default tables as a change request frozen before the rows carried their level holds them.
function frozenWithoutLevels(): DefinitionSnapshot {
  return {
    cr: stripLevels(buildDefaultDefinition('cr')),
    phase: stripLevels(buildDefaultDefinition('phase')),
  };
}

function told(later: Later, definition?: DefinitionSnapshot): boolean {
  return readsSettledUpstream({
    stepKey: later.stepKey,
    activityType: later.activityType,
    ...(definition !== undefined && { definition }),
    toldUpstream: true,
    declared: later.declared,
  });
}

function notTold(later: Later): boolean {
  return readsSettledUpstream({
    stepKey: later.stepKey,
    activityType: later.activityType,
    toldUpstream: false,
    declared: later.declared,
  });
}

let world: ReviseWorld;

beforeEach(async () => {
  registerDecisionMemory(new FakeDecisionMemory());
  registerCoChangeIndex(new FakeCoChangeIndex());
  world = await reviseWorld();
  writeFiles(world);
});

afterEach(() => {
  world.cleanup();
  resetDecisionMemory();
  resetCoChangeIndex();
});

describe('who reads the upstream gates’ verdict record (3.5): by the level, never the name', () => {
  it('told its upstream: every reviewer whose level builds on another — not the architect’s, not the final review', () => {
    expect(told(DETAILED_DESIGN_REVIEW)).toBe(true);
    expect(told(CODE_REVIEW)).toBe(true);
    expect(told(PLAN_REVIEW)).toBe(true);
    // The top level: nothing upstream of the architect.
    expect(told(DESIGN_REVIEW)).toBe(false);
    // The merge gate is no level's own gate (no `levelId` on its row).
    expect(told(FINAL_REVIEW)).toBe(false);
  });

  it('told none (a legacy input): only the contract that declares it, as before', () => {
    expect(notTold(DETAILED_DESIGN_REVIEW)).toBe(false);
    expect(notTold(CODE_REVIEW)).toBe(false);
    expect(notTold(PLAN_REVIEW)).toBe(true);
    expect(notTold(DESIGN_REVIEW)).toBe(false);
  });

  it('a definition frozen before the rows carried their level reads the declaration alone', () => {
    const frozen = frozenWithoutLevels();
    expect(told(DETAILED_DESIGN_REVIEW, frozen)).toBe(false);
    expect(told(CODE_REVIEW, frozen)).toBe(false);
    expect(told(PLAN_REVIEW, frozen)).toBe(true);
  });

  it('a person’s run never reads it', () => {
    expect(
      runReadsSettledUpstream(
        false,
        {
          activityType: CODE_REVIEW.activityType,
          stepKey: CODE_REVIEW.stepKey,
          submittedBy: 'person',
          upstream: toldArchitect(world),
        },
        null,
      ),
    ).toBe(false);
  });
});

describe.each([
  ['the detailed design’s reviewer', DETAILED_DESIGN_REVIEW],
  ['code review, at the phase gate', CODE_REVIEW],
])('%s reads the architect’s gate by its accepted id (3.5)', (_name, later) => {
  it('an unmoved item is settled — owed no row, named in its brief', async () => {
    const { attestation, settled, ids, section } = await settledFor(world, later);
    expect(ids).toEqual([A, B, C]);
    expect(settled[0]).toMatchObject({
      producer: ARCHITECT,
      gateStepId: 'default-cr-3',
      round: 1,
      fromRecordId: APPROVAL,
    });
    const owed = owedNow(attestation).map((item) => item.id);
    expect(owed).toEqual(expect.arrayContaining([A, B, C]));
    expect(
      owedNow({
        ...attestation,
        carried: settled.map((item) => ({ ...item, round: item.round })),
      }).map((item) => item.id),
    ).toEqual(owed.filter((id) => ![A, B, C].includes(id)));
    expect(section).toContain('## Settled at an earlier gate');
    expect(section).toContain(`\`${B}\` (${ARCHITECT}) — settled at \`default-cr-3\`, round 1`);
  });

  it('an item whose cited file moved since it was judged is judged again', async () => {
    writeFiles(world, ['src/a.ts']);
    expect((await settledFor(world, later)).ids).toEqual([B, C]);
  });

  it('told an accepted record the architect’s gate never judged, nothing settles', async () => {
    const { settled, section } = await settledFor(world, later, {
      upstream: toldArchitect(world, 'record-not-in-the-gate'),
    });
    expect(settled).toEqual([]);
    expect(section).toBeNull();
  });

  it('told no upstream (a legacy input), it judges every item — as before', async () => {
    const { settled, section } = await settledFor(world, later, { upstream: null });
    expect(settled).toEqual([]);
    expect(section).toBeNull();
  });

  it('on a definition frozen before the rows carried their level, it judges every item', async () => {
    expect((await settledFor(world, later, { definition: frozenWithoutLevels() })).settled).toEqual(
      [],
    );
  });
});

describe('unchanged around them', () => {
  it('the plan review still reads it told no upstream (its contract declares it), at the gate’s latest round', async () => {
    expect((await settledFor(world, PLAN_REVIEW, { upstream: null })).ids).toEqual([A, B, C]);
  });

  it('the architect’s own reviewer reads nothing upstream', async () => {
    expect((await settledFor(world, DESIGN_REVIEW)).settled).toEqual([]);
  });
});
