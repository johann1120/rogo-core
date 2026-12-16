// The decision store's write half (design-stage req §24): the ADR renderer,
// its round trip through the compiler, and the proposed → accepted →
// superseded lifecycle.
//
// The round trip is the point. Two activities write decisions and one
// compiler reads them; if the writer and the reader ever disagree about the
// format, the store silently answers "no precedent" and every design gets to
// re-litigate what the last one settled. So the test writes real files and
// compiles them back rather than asserting on strings.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp dir this test made */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { DecisionRecord, ProposedDecision } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentArtifact } from '../../../src/agent-execution/core/domain/agent.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { compileDecisionIndex } from '../../../src/governance/core/design-decision-driven-governance/compile.js';
import type { PromotionTrigger } from '../../../src/governance/core/design-decision-driven-governance/on-approval.js';
import { promoteOnApproval } from '../../../src/governance/core/design-decision-driven-governance/on-approval.js';
import { promoteDecisions } from '../../../src/governance/core/design-decision-driven-governance/promote.js';
import {
  decisionId,
  renderDecision,
} from '../../../src/governance/core/design-decision-driven-governance/render.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';

const DATE = '2026-08-24';

function proposed(over: Partial<ProposedDecision> = {}): ProposedDecision {
  return {
    slug: 'queue-over-cron',
    title: 'Queue consumer over cron sweep',
    context: 'Cron missed windows in CR-9 and nobody noticed for a day.',
    decision: 'Consume from the queue instead of sweeping on a timer.',
    consequences: 'Recovery is immediate; we now depend on the queue being up.',
    reversibility: 'one_way',
    areas: ['ingest'],
    tags: ['scheduling', 'redis'],
    ...over,
  };
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rogo-decisions-'));
  await mkdir(path.join(dir, '_rogo', 'decisions'), { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function store(
  records: { crNumber: number; decision: ProposedDecision }[],
): Promise<DecisionRecord[]> {
  await put(records.map((r) => renderDecision({ ...r, status: 'accepted', date: DATE })));
  return (await compileDecisionIndex(dir)).decisions;
}

async function put(artifacts: AgentArtifact[]): Promise<void> {
  for (const artifact of artifacts) {
    const target = path.join(dir, artifact.relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, artifact.content, 'utf8');
  }
}

describe('renderDecision', () => {
  it('writes where the compiler looks, under the CR-scoped id', () => {
    const artifact = renderDecision({
      crNumber: 12,
      decision: proposed(),
      status: 'proposed',
      date: DATE,
    });
    expect(artifact.relativePath).toBe('_rogo/decisions/dm-12-queue-over-cron.md');
    expect(artifact.artifactType).toBe('design_decision');
  });

  it('round-trips through the compiler with every field intact', async () => {
    await put([
      renderDecision({ crNumber: 12, decision: proposed(), status: 'proposed', date: DATE }),
    ]);
    const index = await compileDecisionIndex(dir);
    expect(index.warnings).toEqual([]);
    expect(index.decisions).toHaveLength(1);
    expect(index.decisions[0]).toMatchObject({
      id: 'dm-12-queue-over-cron',
      crNumber: 12,
      title: 'Queue consumer over cron sweep',
      status: 'proposed',
      reversibility: 'one_way',
      areas: ['ingest'],
      tags: ['scheduling', 'redis'],
      date: DATE,
      context: 'Cron missed windows in CR-9 and nobody noticed for a day.',
      decision: 'Consume from the queue instead of sweeping on a timer.',
      consequences: 'Recovery is immediate; we now depend on the queue being up.',
    });
  });

  it("drops the 'unmapped' placeholder from areas — it is not a code-map id", async () => {
    await put([
      renderDecision({
        crNumber: 3,
        decision: proposed({ areas: ['unmapped', 'ingest'] }),
        status: 'proposed',
        date: DATE,
      }),
    ]);
    const index = await compileDecisionIndex(dir);
    expect(index.decisions[0]?.areas).toEqual(['ingest']);
  });

  it('survives a title that would otherwise re-parse as YAML', async () => {
    await put([
      renderDecision({
        crNumber: 3,
        decision: proposed({ slug: 'colon', title: 'Queues: why we chose them' }),
        status: 'proposed',
        date: DATE,
      }),
    ]);
    const index = await compileDecisionIndex(dir);
    expect(index.warnings).toEqual([]);
    expect(index.decisions[0]?.title).toBe('Queues: why we chose them');
  });

  it('records a supersede link the compiler reads back as a list', async () => {
    await put([
      renderDecision({
        crNumber: 9,
        decision: proposed({ slug: 'cron-sweep', title: 'Cron sweep' }),
        status: 'accepted',
        date: DATE,
      }),
      renderDecision({
        crNumber: 12,
        decision: proposed({ supersedes: 'dm-9-cron-sweep' }),
        status: 'accepted',
        date: DATE,
      }),
    ]);
    const index = await compileDecisionIndex(dir);
    expect(index.warnings).toEqual([]);
    const newer = index.decisions.find((d) => d.id === 'dm-12-queue-over-cron');
    expect(newer?.supersedes).toEqual(['dm-9-cron-sweep']);
  });
});

describe('promoteDecisions', () => {
  it('accepts what the design proposed', () => {
    const result = promoteDecisions({
      crNumber: 12,
      store: [],
      proposed: [proposed()],
      date: DATE,
    });
    expect(result.acceptedIds).toEqual(['dm-12-queue-over-cron']);
    expect(result.artifacts[0]?.content).toContain('status: accepted');
    expect(result.supersededIds).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('retires the decision a newly accepted one supersedes', async () => {
    const existing = await store([
      { crNumber: 9, decision: proposed({ slug: 'cron-sweep', title: 'Cron sweep' }) },
    ]);
    const result = promoteDecisions({
      crNumber: 12,
      store: existing,
      proposed: [proposed({ supersedes: 'dm-9-cron-sweep' })],
      date: DATE,
    });
    expect(result.supersededIds).toEqual(['dm-9-cron-sweep']);
    const retired = result.artifacts.find((a) => a.relativePath.endsWith('dm-9-cron-sweep.md'));
    expect(retired?.content).toContain('status: superseded');
    expect(retired?.content).toContain('supersededBy: dm-12-queue-over-cron');
  });

  it('keeps the retired file rather than deleting it — the trail is the point', async () => {
    const existing = await store([
      { crNumber: 9, decision: proposed({ slug: 'cron-sweep', title: 'Cron sweep' }) },
    ]);
    const result = promoteDecisions({
      crNumber: 12,
      store: existing,
      proposed: [proposed({ supersedes: 'dm-9-cron-sweep' })],
      date: DATE,
    });
    await put(result.artifacts);
    const index = await compileDecisionIndex(dir);
    expect(index.decisions.map((d) => d.id).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'dm-12-queue-over-cron',
      'dm-9-cron-sweep',
    ]);
    expect(index.decisions.find((d) => d.id === 'dm-9-cron-sweep')?.status).toBe('superseded');
  });

  it('warns rather than throws when the supersede target vanished', () => {
    const result = promoteDecisions({
      crNumber: 12,
      store: [],
      proposed: [proposed({ supersedes: 'dm-404-gone' })],
      date: DATE,
    });
    // An approval a human already gave must not fail on a stale reference.
    expect(result.acceptedIds).toEqual(['dm-12-queue-over-cron']);
    expect(result.warnings[0]).toContain('dm-404-gone');
  });

  it('is idempotent — re-promoting does not re-retire an already superseded decision', async () => {
    const existing = await store([
      { crNumber: 9, decision: proposed({ slug: 'cron-sweep', title: 'Cron sweep' }) },
    ]);
    const superseded = existing.map((d) => ({ ...d, status: 'superseded' as const }));
    const result = promoteDecisions({
      crNumber: 12,
      store: superseded,
      proposed: [proposed({ supersedes: 'dm-9-cron-sweep' })],
      date: DATE,
    });
    expect(result.supersededIds).toEqual([]);
  });
});

describe('decisionId', () => {
  it('is CR-scoped so two change requests can settle the same question', () => {
    expect(decisionId(9, 'queue-over-cron')).toBe('dm-9-queue-over-cron');
    expect(decisionId(12, 'queue-over-cron')).toBe('dm-12-queue-over-cron');
  });
});

// ── the trigger ────────────────────────────────────────────────────────────

function trigger(over: Partial<PromotionTrigger> = {}): PromotionTrigger {
  return {
    changeRequestId: 'cr-1',
    crNumber: 12,
    worktreePath: dir,
    activityType: 'design_review_l1',
    activityRole: 'reviewer',
    outputData: {
      shape: 'review_decision',
      summary: 'ok',
      decision: 'approved',
      comments: '',
      issues: [],
    },
    date: DATE,
    ...over,
  };
}

describe('promoteOnApproval', () => {
  const reader = new FakePriorOutputReader();

  function designProposed(decisions: ProposedDecision[]): void {
    reader.set('cr-1', 'solution_architect', {
      shape: 'structured',
      payload: { decisions },
    });
  }

  beforeEach(() => {
    reader.clear();
    registerPriorOutputReader(reader);
    // The decisions the change request's branch sees (one-cr-store 9.6: the store's, as
    // `WorktreeDecisionMemory` reads it), here the files the spec put in its folder.
    registerDecisionMemory({
      index: (scope) => compileDecisionIndex(scope.worktreePath),
      relevant: () => Promise.reject(new Error('unused')),
      byId: () => Promise.reject(new Error('unused')),
      allIds: () => Promise.reject(new Error('unused')),
    });
  });

  afterEach(() => {
    resetPriorOutputReader();
    resetDecisionMemory();
  });

  it('accepts the design decisions the moment a review approves', async () => {
    designProposed([proposed()]);
    const outcome = await promoteOnApproval(trigger());
    expect(outcome.ran).toBe(true);
    expect(outcome.acceptedIds).toEqual(['dm-12-queue-over-cron']);
    expect(outcome.artifacts[0]?.content).toContain('status: accepted');
  });

  // The engine finalizes every reviewer as a STRUCTURED output with the
  // verdict hoisted beside the payload — the shape the promotion actually
  // sees in production. It used to be invisible to `reviewDecisionOf`, so an
  // approval through the engine promoted nothing.
  it('recognises an approval finalized by the engine (structured, verdict hoisted)', async () => {
    designProposed([proposed()]);
    const outcome = await promoteOnApproval(
      trigger({
        outputData: {
          shape: 'structured',
          summary: 'Approved (revision 1).',
          contractId: 'design_review@1',
          payload: { verdict: 'approve', revisionId: 1 },
          documents: [],
          decision: 'approved',
          comments: 'Approved (revision 1).',
        },
      }),
    );
    expect(outcome.ran).toBe(true);
    expect(outcome.acceptedIds).toEqual(['dm-12-queue-over-cron']);
  });

  it('does nothing when the review rejected — a rejected design settles nothing', async () => {
    designProposed([proposed()]);
    const outcome = await promoteOnApproval(
      trigger({
        outputData: {
          shape: 'review_decision',
          summary: 'no',
          decision: 'rejected',
          comments: 'fix it',
          issues: [],
        },
      }),
    );
    expect(outcome.ran).toBe(false);
    expect(outcome.artifacts).toEqual([]);
  });

  it('ignores approvals from activities that are not design reviews', async () => {
    designProposed([proposed()]);
    for (const over of [
      { activityType: 'plan_review_l1' },
      { activityRole: 'designer' },
    ] satisfies Partial<PromotionTrigger>[]) {
      expect((await promoteOnApproval(trigger(over))).ran).toBe(false);
    }
  });

  it('does nothing when the design recorded no decisions', async () => {
    designProposed([]);
    expect((await promoteOnApproval(trigger())).ran).toBe(false);
  });

  it('skips a malformed decision rather than failing the approval', async () => {
    reader.set('cr-1', 'solution_architect', {
      shape: 'structured',
      payload: { decisions: [{ slug: 'no-other-fields' }, proposed()] },
    });
    const outcome = await promoteOnApproval(trigger());
    expect(outcome.acceptedIds).toEqual(['dm-12-queue-over-cron']);
  });

  it('records an answered must-answer question as a decision (req §21)', async () => {
    designProposed([]);
    const outcome = await promoteOnApproval(
      trigger({
        outputData: {
          shape: 'review_decision',
          summary: 'ok',
          decision: 'approved',
          comments: '',
          issues: [],
          structuredVerdict: {
            verdict: 'approve',
            revisionId: 1,
            conditions: [],
            comments: [],
            mustAnswer: [{ questionId: 'dq-1', answer: 'Bursts are capped at 200/min.' }],
          },
        },
      }),
    );
    expect(outcome.acceptedIds).toEqual(['dm-12-q-dq-1']);
    // The ANSWER is the decision; the question text is not quoted, because it
    // lives in a design that is about to be revised.
    expect(outcome.artifacts[0]?.content).toContain('Bursts are capped at 200/min.');
    expect(outcome.artifacts[0]?.content).toContain('status: accepted');
  });

  it('retires the decision the approved design supersedes', async () => {
    await store([{ crNumber: 9, decision: proposed({ slug: 'cron-sweep', title: 'Cron sweep' }) }]);
    designProposed([proposed({ supersedes: 'dm-9-cron-sweep' })]);
    const outcome = await promoteOnApproval(trigger());
    expect(outcome.supersededIds).toEqual(['dm-9-cron-sweep']);
  });
});
