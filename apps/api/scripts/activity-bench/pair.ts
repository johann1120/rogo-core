import { randomUUID } from 'node:crypto';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readDoerDelivery, readReviewerVerdict } from '@rogo/api-schemas';
import { z } from 'zod';
import {
  failedListOfRound,
  renderFailedList,
} from '../../src/change-requests/core/review-protocol/failed-list.js';
import {
  attemptStartSchema,
  type AttemptStartEvidence as Start,
} from '../../src/run-insights/core/activity-replay/attempt-start.js';
import {
  evaluateTrial,
  resolvedAssignment,
} from '../../src/run-insights/core/activity-replay/result.js';
import type { WorkspaceArchive } from '../../src/shared/infrastructure/git/workspace.js';
import type { Bank } from './bank.js';
import { dryPair, liveTrial } from './runner.js';
import { buildCoreSnapshot, captureCoreSnapshot } from './snapshot.js';

const facts = z.looseObject({
  activities: z.array(z.looseObject({ activityType: z.string() })),
  agents: z.array(z.looseObject({ id: z.uuid() })),
  activityRecords: z.array(z.looseObject({ id: z.uuid() })),
});
async function load(bank: Bank, ref: string, step: string) {
  const item = await bank.open(ref);
  const s = item.source.start;
  if (
    item.manifest.instance !== 'development' ||
    !s ||
    s.gaps.length > 0 ||
    s.input.activityType !== step ||
    s.execution['mode'] !== 'headless' ||
    !s.workspace ||
    !['codex', 'claude_code'].includes(s.execution.harness) ||
    (s.boundary && (s.boundary.length !== 1 || s.boundary[0]?.session !== 'fresh'))
  )
    throw new Error('Pair requires a fresh development start for ' + step);
  return s;
}
function configure(base: Start, review: Start) {
  const p = facts.parse(base.parents);
  const template = facts.parse(review.parents);
  const definition = template.activities.find((a) => a.activityType === review.input.activityType);
  const agent = template.agents.find((a) => a.id === review.execution.agentId);
  if (!definition || !agent) throw new Error('Missing reviewer definition');
  p.activities = [
    ...p.activities.filter((a) => a.activityType !== definition.activityType),
    definition,
  ];
  if (!p.agents.some((a) => a.id === agent.id)) p.agents.push(agent);
  return { ...base, parents: p };
}

function append(s: Start, output: Record<string, unknown>, workspace: WorkspaceArchive) {
  const p = facts.parse(s.parents);
  const now = new Date().toISOString();
  const row = {
    id: s.record,
    activityType: s.input.activityType,
    agentId: s.execution.agentId,
    attemptNumber: s.attempt,
    changeRequestId: s.cr,
    phaseId: s.input['phaseId'] ?? null,
    correlationId: s.input['correlationId'],
    inputData: s.input,
    outputData: output,
    headAtStart: s.head,
    status: 'success',
    maxAttempts: 3,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: now,
    caps: null,
    captureReadyAt: null,
    deliveredSha: null,
    deliveryError: null,
    deploySha: null,
    documentsDelivered: null,
    errorDetail: null,
    errorMessage: null,
    failureClass: null,
    lastProgressAt: null,
    lastRejection: null,
    reviewThreads: null,
    roundId: null,
    roundNumber: null,
    runId: null,
    runNumber: null,
    seat: null,
    seatKey: null,
    seatKind: null,
    stepKey: null,
    submitAttempts: null,
    submitRejections: null,
    taskQueue: null,
    timing: null,
    trigger: null,
  };
  p.activityRecords.push(row);
  p.activityRecords.sort((a, b) => a.id.localeCompare(b.id));
  return {
    ...s,
    cutoff: now,
    workspace,
    parents: p,
    attempts: [...s.attempts, { ...row, placement: null }],
    boundary: undefined,
    attempt: 1,
  };
}

export function feedback(output: Record<string, unknown>, recordId: string) {
  const verdict = readReviewerVerdict(output);
  if (verdict.identity.recordId !== recordId) throw new Error('Unexpected reviewer record');
  if (verdict.decision === 'approved') return null;
  if (verdict.decision !== 'rejected') throw new Error('No reviewer decision');
  const failedList = failedListOfRound([
    { validator: 'code_review_l3', recordId, outputData: output },
  ]);
  let comments = verdict.comments?.trim();
  if (!comments && failedList.length > 0) comments = renderFailedList(failedList);
  if (!comments) throw new Error('Missing rejection feedback');
  return { priorComments: [comments], failedList };
}

interface Turn {
  record?: string;
  reviewed?: unknown;
  ref: string;
  role: string;
  elapsedMs: number;
  tokens: number | null;
  cost: number | null;
}
const total = (values: (number | null)[]) =>
  values.includes(null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
export function pairSummary(rows: Turn[], decision: string) {
  const reviews = rows.filter((t) => t.role === 'code_review_l3').length;
  return {
    decision,
    firstPass: decision === 'approved' && reviews === 1,
    reviews,
    revisions: rows.filter((t) => t.role === 'developer').length - 1,
    cost: total(rows.map((t) => t.cost)),
    tokens: total(rows.map((t) => t.tokens)),
  };
}

export async function runPair(bank: Bank, developer: string, reviewer: string, rounds: number) {
  const base = await load(bank, developer, 'developer');
  const review = await load(bank, reviewer, 'code_review_l3');
  const initial = configure(base, review);
  const id = 'pair-' + randomUUID();
  const root = await disk.mkdtemp(path.join(tmpdir(), 'bench-'));
  const cancel = new AbortController();
  const stop = () => {
    cancel.abort();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const snapshot = await captureCoreSnapshot(path.join(root, 'core'));
    await buildCoreSnapshot(
      snapshot,
      cancel.signal,
      [base, review].some((s) => s.execution.harness === 'codex') ? ['codex'] : [],
    );
    const rows: Turn[] = [];
    const started = performance.now();
    async function turn(start: Start) {
      const begin = performance.now();
      const prepared = await dryPair(root, snapshot.root, start, cancel.signal);
      const captures: WorkspaceArchive[] = [];
      const result = await liveTrial(
        root,
        snapshot.root,
        start,
        cancel.signal,
        prepared.requests,
        disk,
        (w) => {
          captures.push(w);
        },
      );
      const workspace = captures.at(0);
      const metrics = evaluateTrial(result, resolvedAssignment(start));
      const row = await bank.save('run', id + '-turn-' + String(rows.length + 1), {
        developer,
        reviewer,
        core: snapshot.digest,
        input: start.input,
        tree: prepared.tree,
        after: workspace?.tree,
        metrics,
        result,
      });
      rows.push({
        ref: row.ref,
        record: start.record,
        reviewed: start.input['reviewed'],
        role: start.input.activityType,
        elapsedMs: performance.now() - begin,
        cost: metrics.cost,
        tokens: metrics.tokens,
      });
      if (!workspace) throw new Error(`No workspace for ${row.ref}`);
      if (metrics.status !== 'completed' || workspace.head !== start.head)
        throw new Error('Unverified pair turn ' + row.ref);
      return { workspace, output: z.record(z.string(), z.unknown()).parse(result.output) };
    }
    const decision = await linkedRounds(initial, review, rounds, turn);
    const body = {
      kind: 'pair',
      developer,
      reviewer,
      core: snapshot.digest,
      rounds,
      elapsedMs: performance.now() - started,
      ...pairSummary(rows, decision),
      rows,
    };
    const saved = await bank.save('run', id, body);
    if (decision !== 'approved') process.exitCode = 1;
    return { id: saved.ref, ...body };
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await disk.rm(root, { recursive: true, force: true });
  }
}

export async function linkedRounds(
  base: Start,
  review: Start,
  rounds: number,
  turn: (start: Start) => Promise<{ workspace: WorkspaceArchive; output: Record<string, unknown> }>,
) {
  let current = base;
  for (let round = 1; round <= rounds; round++) {
    const cycle = z
      .int()
      .positive()
      .parse(current.input['cycle'] ?? 1);
    const delivery = await turn(current);
    if (readDoerDelivery(delivery.output).identity.recordId !== current.record)
      throw new Error('Unexpected developer record');
    const reviewId = randomUUID();
    const next = attemptStartSchema.parse({
      ...append(current, delivery.output, delivery.workspace),
      record: reviewId,
      execution: review.execution,
      input: {
        activityType: review.input.activityType,
        stepId: review.input.activityType,
        changeRequestId: base.cr,
        correlationId: randomUUID(),
        phaseId: base.input['phaseId'],
        upstream: base.input['upstream'],
        parameters: { assuranceLevel: 3 },
        cycle,
        attempt: 1,
        recordId: reviewId,
        reviewed: { level: 'developer', recordId: current.record },
      },
    });
    const judged = await turn(next);
    if (judged.workspace.tree !== delivery.workspace.tree)
      throw new Error('Reviewer changed the delivery');
    const revise = feedback(judged.output, reviewId);
    if (!revise) {
      return 'approved';
    }
    if (round === rounds) break;
    const record = randomUUID();
    current = attemptStartSchema.parse({
      ...append(next, judged.output, judged.workspace),
      record,
      execution: base.execution,
      input: {
        ...base.input,
        ...revise,
        attempt: 1,
        cycle: cycle + 1,
        recordId: record,
        correlationId: randomUUID(),
      },
    });
  }

  return 'rejected';
}
