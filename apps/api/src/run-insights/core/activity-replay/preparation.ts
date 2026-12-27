import {
  crViewRunSchema,
  readDelivery,
  readDeliveryRunPart,
  readReviewerVerdict,
  stepSourceRefSchema,
  upstreamRefSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';
import type { RunParams } from '../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  attemptLinkOf,
  seatColumnOf,
} from '../../../change-requests/core/domain/cr-store/attempt.js';
import { workflowIdFor } from '../../../change-requests/core/domain/workflow-id.js';
import {
  BudgetContinuationStateError,
  budgetContinuationOwnerSchema,
  parsedBudgetContinuation,
  sameBudgetOwner,
} from '../../../change-requests/core/structured-contract/budget-continuation-state.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../change-requests/core/structured-contract/read-only-tools.js';
import { DEVELOPER_TOOLS } from '../../../change-requests/core/structured-contract/write-tools.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { Attempt } from '../domain/replay-attempt.js';
import { deliveredTree, describeAttempt, inventory, type Source, unique } from './manifest.js';

export function requestFingerprint(p: RunParams) {
  const hash = (data: unknown) => sha256(canonicalJson(data).replaceAll(p.cwd, '<worktree>'));
  return {
    system: hash(p.systemPromptAppend),
    user: hash(p.prompt),
    session: hash({
      resume: p.resume,
      fork: p.forkSession,
      fresh: p.freshPrompt,
      link: p.resumeLink,
      brief: p.continuationBrief,
    }),
    settings: hash({
      model: p.model,
      effort: p.effort,
      fast: p.fast,
      auth: p.authMode,
      turns: p.maxTurns,
      budget: p.maxBudgetUsd,
      tokens: p.taskBudgetTokens,
      mode: p.permissionMode,
      window: p.contextWindow,
      fallbacks: p.fallbackEntryIds,
      links: p.subscription?.links,
      dirs: p.additionalDirectories,
      sources: p.settingSources,
    }),
    tools: hash({
      tools: p.tools,
      allowed: p.allowedTools,
      disallowed: p.disallowedTools,
      submit: p.submitTool,
      server: p.sessionTools?.serverName,
      definitions: p.sessionTools?.tools.map((t) => ({
        name: t.name,
        description: t.description,
        loose: t.looseInput,
        schema: z.toJSONSchema(z.object(t.inputSchema), { unrepresentable: 'any', io: 'input' }),
      })),
    }),
  };
}
export function continuation(a: Attempt, session: 'fresh' | 'resumed' | 'unknown') {
  if (session === 'resumed' || a.trigger?.['trigger'] === 'resume' || a.input?.['answerTo'])
    return 'checkpoint required';
  if (
    session === 'fresh' &&
    a.trigger?.['trigger'] === 'first' &&
    a.trigger['priorCommentCount'] === 0
  )
    return a.input?.['budgetContinuationOwner'] ? 'owner only' : 'fresh';
  return 'unknown';
}

function matchingPrior(source: Source, a: Attempt, id: string) {
  const candidates = source.attempts.filter((p) => p.id === id);
  const p = candidates[0];
  if (
    candidates.length !== 1 ||
    !p ||
    p.id === a.id ||
    !a.run ||
    p.run !== a.run ||
    p.runNumber !== a.runNumber ||
    p.status !== 'success' ||
    !p.output
  )
    return;
  if (p.ended && a.started) {
    const elapsed = Date.parse(a.started) - Date.parse(p.ended);
    if (!Number.isFinite(elapsed) || elapsed < 0) return;
  }
  const generation = p.input?.['completionGeneration'];
  if (
    generation != null &&
    a.input?.['completionGeneration'] != null &&
    generation !== a.input['completionGeneration']
  )
    return;
  return p;
}

const references = z.object({
  upstream: z.array(upstreamRefSchema).optional(),
  stepSources: z.array(stepSourceRefSchema).optional(),
  reviewed: upstreamRefSchema.optional(),
  phaseDeliveries: z.object({ references: z.array(upstreamRefSchema) }).optional(),
});

function priorRecords(source: Source, a: Attempt, gaps: Set<string>) {
  const parsed = references.safeParse(a.input);
  if (!parsed.success) {
    gaps.add('recorded prior references');
    return [];
  }
  const input = parsed.data;
  const refs = [
    ...(input.upstream ?? []).map((ref) => ({ part: 'upstream', ...ref })),
    ...(input.stepSources ?? [])
      .filter((ref) => !ref.skipped || ref.recordId !== null)
      .map((ref) => ({ part: 'stepSources', ...ref })),
    ...(input.reviewed ? [{ part: 'reviewed', ...input.reviewed }] : []),
    ...(input.phaseDeliveries?.references ?? []).map((ref) => ({
      part: 'phaseDeliveries',
      ...ref,
    })),
  ];
  return refs.flatMap((ref) => {
    const row = ref.recordId && matchingPrior(source, a, ref.recordId);
    if (row) {
      const delivery = readDelivery(row.output);
      const identity = delivery.identity;
      const match =
        'activityType' in ref
          ? ref.activityType === row.step && !ref.skipped
          : delivery.side === 'doer' &&
            identity.recordId === row.id &&
            identity.levelId === ref.level &&
            (ref.part !== 'reviewed' || row.phase === a.phase);
      if (match)
        return [
          {
            part: ref.part,
            record: row.id,
            attempt: row.attempt,
            step: row.step,
            output: inventory(row.output, 'referenced activity output'),
          },
        ];
    }
    gaps.add(`missing or conflicting ${ref.part} record`);
    return [];
  });
}

function budget(source: Source, a: Attempt) {
  const raw = a.input?.['budgetContinuationOwner'];
  const run = readDeliveryRunPart(a.output);
  if (raw === undefined && !run.budgetContinuation) return 'unrecorded';
  const parsed = budgetContinuationOwnerSchema.safeParse(raw);
  if (!parsed.success) return 'conflicting';
  const owner = parsed.data;
  if (
    owner.changeRequestId !== source.cr ||
    owner.workflowId !== workflowIdFor(source.cr) ||
    owner.activityRecordId !== a.id ||
    owner.activityType !== a.step ||
    owner.generation !== a.input?.['completionGeneration'] ||
    owner.cycle !== a.trigger?.['cycle'] ||
    seatColumnOf({ seatKind: owner.seat.kind, seatKey: owner.seat.key }) !== a.seat
  )
    return 'conflicting';
  if (!run.budgetContinuation) return 'owner recorded';
  try {
    const state = parsedBudgetContinuation(run.budgetContinuation);
    if (!sameBudgetOwner(owner, state.owner)) return 'conflicting';
    if (state.segment > 1 || state.completedSegments.length > 0) return 'continued';
    if (
      state.phase === 'final' &&
      !state.source &&
      !state.receipt &&
      a.attempt === 1 &&
      !run.budgetContinuationBaseline
    )
      return 'single segment';
    return 'owner recorded';
  } catch (error) {
    if (!(error instanceof BudgetContinuationStateError)) throw error;
    return 'conflicting';
  }
}

function revisionBase(source: Source, a: Attempt) {
  const failures = z
    .array(z.object({ deliveryRecordId: z.uuid() }))
    .min(1)
    .parse(a.input?.['failedList']);
  const id = unique([...new Set(failures.map((f) => f.deliveryRecordId))], 'revision base');
  const p = matchingPrior(source, a, id);
  if (
    p?.phase !== a.phase ||
    p.step !== a.step ||
    p.cycle === null ||
    a.cycle === null ||
    p.cycle >= a.cycle
  )
    throw new Error('No unique preceding producer');
  return p;
}

function revisionEvidence(source: Source, a: Attempt) {
  if (a.trigger?.['trigger'] !== 'send_back') return null;
  const p = revisionBase(source, a);
  const tree = deliveredTree(p);
  const failed = a.input?.['failedList'];
  if (!tree || !Array.isArray(failed) || a.trigger['priorCommentCount'] !== 1) return null;
  const matching = source.attempts.flatMap((candidate) => {
    if (
      candidate.stepKey !== a.stepKey ||
      candidate.phase !== a.phase ||
      candidate.cycle !== p.cycle ||
      matchingPrior(source, a, candidate.id) !== candidate
    )
      return [];
    const reviewed = upstreamRefSchema.safeParse(candidate.input?.['reviewed']).data;
    if (reviewed?.recordId !== p.id) return [];
    const verdict = readReviewerVerdict(candidate.output);
    if (
      verdict.identity.recordId !== candidate.id ||
      verdict.decision !== 'rejected' ||
      verdict.reviewed?.recordId !== p.id ||
      verdict.reviewed.delivered !== tree ||
      !verdict.comments?.trim() ||
      canonicalJson(verdict.failedList) !== canonicalJson(failed)
    )
      return [];
    const comments = z
      .array(z.object({ activityRecordId: z.string().nullable(), commentText: z.string() }))
      .safeParse(source.document['comments']).data;
    if (
      comments?.filter(
        (c) => c.activityRecordId === candidate.id && c.commentText === verdict.comments,
      ).length !== 1
    )
      return [];
    return [
      {
        producer: p.id,
        reviewer: candidate.id,
        tree,
        failedCount: failed.length,
        failures: inventory(failed, 'revision input and reviewer verdict'),
        comment: inventory(verdict.comments, 'reviewer verdict and CR comment'),
      },
    ];
  });
  return matching.length === 1 ? matching[0] : null;
}

export function historicalContext(source: Source, a: Attempt) {
  const gaps = new Set<string>();
  const records = priorRecords(source, a, gaps);
  const revision = revisionEvidence(source, a);
  const ownership = budget(source, a);
  if (ownership === 'conflicting') gaps.add('conflicting budget continuation owner');
  const execution = z
    .object({ agentId: z.string(), model: z.string(), harness: z.string() })
    .safeParse(a.input?.['execution']).data;
  const sessions = a.sessions?.map((session) => ({
    assignmentMatches:
      !!execution &&
      execution.agentId === a.agent &&
      execution.model === session['model'] &&
      execution.harness === session['harness'],
    configuration:
      z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .safeParse(session['config']).data ?? null,
    actual: z.string().safeParse(session['actual']).data ?? null,
  }));
  if (sessions?.some((session) => !session.assignmentMatches))
    gaps.add('session assignment differs');
  const levels = placement(source, a);
  if (a.run && !levels) gaps.add('unverified run placement');
  return { records, revision, ownership, sessions, placement: levels, gaps: [...gaps] };
}

export function workspaceSelection(source: Source, a: Attempt) {
  if (!a.head) throw new Error('No recorded starting head');
  const selected = describeAttempt(source, a, []);
  let tree = selected.tree;
  if (selected.reviewed) {
    const producer = matchingPrior(source, a, selected.reviewed);
    if (!tree || producer?.phase !== a.phase || deliveredTree(producer) !== tree)
      throw new Error('No unique reviewed delivery');
  }
  if (a.trigger?.['trigger'] === 'send_back') {
    const row = revisionBase(source, a);
    tree = deliveredTree(row);
    if (!tree) throw new Error('Prior delivered tree missing');
  }
  const branch = z
    .string()
    .nullable()
    .parse(source.request['branch'] ?? null);
  return { head: a.head, branch, ...(tree ? { tree } : {}) };
}
function placement(source: Source, a: Attempt) {
  const runs = z
    .array(crViewRunSchema)
    .safeParse(source.document['runs'])
    .data?.filter((r) => r.id === a.run);
  const run = runs?.[0];
  if (!run || runs.length !== 1 || run.number !== a.runNumber || run.source !== 'workflow')
    return null;
  const rounds = run.steps.flatMap((step) =>
    step.rounds.map((r) => ({ ...r, runId: run.id, runStepId: step.id })),
  );
  const history = { runs, steps: run.steps, rounds };
  const matches = rounds.filter(
    (r) =>
      r.phaseId === a.phase &&
      r.number === a.cycle &&
      a.stepKey !== null &&
      attemptLinkOf(history, r.id)?.stepKey === a.stepKey,
  );
  if (matches.length !== 1) return null;
  const levels = [];
  let round = matches[0];
  while (round) {
    const step = run.steps.find((s) => s.id === round?.runStepId);
    if (!step || round.source !== 'workflow' || levels.length >= 3) return null;
    levels.unshift({
      stepKey: step.stepKey,
      kind: step.kind,
      phaseNumber: step.phaseNumber,
      stepIndex: step.stepIndex,
      phaseId: round.phaseId,
      round: round.number,
      gateCycle: round.gateCycle,
      openedBy: round.openedBy,
      redoRequestId: round.redoRequestId,
    });
    if (!step.parentRoundId) break;
    round = rounds.find((r) => r.id === step.parentRoundId);
    if (!round) return null;
  }
  return levels;
}

function scheduledPlacement(source: Source, a: Attempt, scheduled: Record<string, unknown>) {
  const levels = placement(source, a);
  if (!levels) return false;
  const path = z.array(z.record(z.string(), z.unknown())).safeParse(scheduled['placement']).data;
  if (path?.length !== levels.length) return false;
  const stepId = scheduled['stepId'];
  if (stepId !== undefined && (typeof stepId !== 'string' || stepId !== levels.at(-1)?.stepKey))
    return false;
  return levels.every((level, i) => {
    const item = path.at(i);
    if (!item) return false;
    const { openedBy, redoRequestId, ...required } = level;
    if (Object.entries(required).some(([key, value]) => Reflect.get(item, key) !== value))
      return false;
    const innermost = i === levels.length - 1;
    const opening = item['openedBy'] ?? (innermost ? scheduled['openedBy'] : undefined);
    const redo = item['redoRequestId'] ?? (innermost ? scheduled['redoRequestId'] : undefined);
    return (opening === undefined || opening === openedBy) && (redo ?? null) === redoRequestId;
  });
}

export function reconcile(source: Source, a: Attempt) {
  const entries = source.sealed?.filter((s) => s.id === a.id && s.attempt === a.attempt);
  if (entries && entries.length > 1) return ['conflicting scheduled input'];
  const entry = entries?.[0];
  const scheduled = entry?.scheduled;
  if (!scheduled) return ['scheduled workflow input'];
  const gaps = new Set<string>();
  checkDispatch(source, a, entry.generation, scheduled, gaps);
  checkParameters(a, scheduled, gaps);
  const recorded = new Map(Object.entries(a.input ?? {}));
  for (const key of [
    'upstream',
    'reviewed',
    'stepSources',
    'aggregateLevel',
    'phaseDeliveries',
    'completionInput',
    'completionPolicy',
    'completionGeneration',
    'designCorrection',
    'reviewedDeliveries',
    'failedList',
    'budgetContinuationOwner',
    'answerTo',
    'panel',
  ]) {
    if (canonicalJson(recorded.get(key)) !== canonicalJson(Reflect.get(scheduled, key)))
      gaps.add(key);
  }
  if (scheduled['independence'] !== undefined || recorded.has('independence')) {
    const id = upstreamRefSchema.safeParse(scheduled['reviewed']).data?.recordId;
    const row = id ? matchingPrior(source, a, id) : undefined;
    const demand = z
      .object({ producerActivityType: z.string() })
      .safeParse(scheduled['independence']).data;
    if (!demand || row?.step !== demand.producerActivityType) gaps.add('independence');
  }
  return [...gaps];
}

function checkDispatch(
  source: Source,
  a: Attempt,
  generation: number | null,
  scheduled: Record<string, unknown>,
  gaps: Set<string>,
) {
  const expected = {
    changeRequestId: source.cr,
    activityType: a.step,
    recordId: a.id,
    phaseId: a.phase,
    run: a.runNumber,
  };
  for (const [key, value] of Object.entries(expected)) {
    if ((Reflect.get(scheduled, key) ?? null) !== (value ?? null)) gaps.add(key);
  }
  if (
    (scheduled['attempt'] ?? 1) !== a.attempt ||
    (a.trigger?.['temporalAttempt'] != null && a.trigger['temporalAttempt'] !== a.attempt)
  )
    gaps.add('attempt');
  if (scheduled['workflowId'] !== undefined && scheduled['workflowId'] !== workflowIdFor(source.cr))
    gaps.add('workflowId');
  if (
    generation != null &&
    a.input?.['completionGeneration'] != null &&
    generation !== a.input['completionGeneration']
  )
    gaps.add('completionGeneration');
  if ((a.run || scheduled['placement']) && !scheduledPlacement(source, a, scheduled))
    gaps.add('placement');
}

function checkParameters(a: Attempt, scheduled: Record<string, unknown>, gaps: Set<string>) {
  const cycle = scheduled['cycle'];
  if (a.trigger?.['cycle'] != null && a.trigger['cycle'] !== (cycle ?? 1)) gaps.add('cycle');
  const params = z.record(z.string(), z.unknown()).default({}).safeParse(scheduled['parameters']);
  if (
    !params.success ||
    canonicalJson({ ...params.data, ...(cycle !== undefined && { cycle }) }) !==
      canonicalJson(a.input?.['parameters'] ?? {})
  )
    gaps.add('parameters');
  const count = a.trigger?.['priorCommentCount'];
  const comments = z.array(z.string()).default([]).safeParse(scheduled['priorComments']);
  if (
    !comments.success ||
    (typeof count === 'number' ? count !== comments.data.length : comments.data.length > 0)
  )
    gaps.add('priorComments');
}

export function requireLiveRequest(
  params: RunParams,
  worktree: string,
  assignment: Record<string, unknown>,
  expected: Record<string, string>,
) {
  if (
    !developerSurface(params) &&
    READ_ONLY_DISALLOWED_TOOLS.some(
      (tool) =>
        (!params.tools || params.tools.includes(tool)) && !params.disallowedTools?.includes(tool),
    )
  )
    throw new Error('Live replay requires a read-only or standard developer tool contract');
  if (
    params.cwd !== worktree ||
    sessionKind(params) !== 'fresh' ||
    params.authMode !== 'subscription' ||
    (assignment['harness'] !== 'claude_code' && assignment['harness'] !== 'codex') ||
    params.model !== assignment['model'] ||
    params.effort !== (assignment['effort'] ?? undefined)
  )
    throw new Error('Unexpected live assignment or session');
  if (canonicalJson(requestFingerprint(params)) !== canonicalJson(expected))
    throw new Error('Live request differs from dry preparations');
  return developerSurface(params);
}

export function sessionKind(params: RunParams) {
  return params.resume || params.resumeLink || params.forkSession || params.continuationBrief
    ? 'continuation'
    : 'fresh';
}

export function developerSurface(params: RunParams) {
  return canonicalJson(params.tools ?? []) === canonicalJson(DEVELOPER_TOOLS);
}
