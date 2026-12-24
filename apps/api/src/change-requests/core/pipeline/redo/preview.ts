// What a redo replaces (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "What a redo
// replaces: the preview"), read from the frozen definition, the records, the phases, the tickets
// and git: the steps that run again, the documents they rewrite, the verdicts and tickets they
// clear, the phases they supersede, the branch (its head, the commit it returns to, the commits
// dropped, and how far the target branch is ahead and whether it merges cleanly — read by
// `base-conflict/base.ts`) and what the replaced steps cost. A redo from the first step starts over
// (`startsOver`): the commit it returns to is the target branch's head, and there is no update
// from main to offer.
//
// `previewToken` is a hash of the head, the records, the phases, the tickets and `origin/<base>`:
// the redo is refused PREVIEW_CHANGED when it no longer matches, since something moved after the
// person looked.

import { combineUsage, type RedoPreview, type UsageSummary } from '@rogo/api-schemas';
import type { InteractiveTicketRow } from '../../../../agent-execution/core/domain/interactive-ticket.js';
import { sha256 } from '../../../../shared/core/domain/content-digest.js';
import { ChangeRequestNotFoundError } from '../../../../shared/core/domain/errors.js';
import { type CommitRange, getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { activityTypeDefinition } from '../../activities/activity-types.js';
import { phaseStepId } from '../../deliverables/layout.js';
import { isPanelMember } from '../../domain/activity-panel.js';
import type { ActivityRecordRow } from '../../domain/activity-record.js';
import type { RecordedDefinition } from '../../domain/definition-snapshot.js';
import { currentRunScope, filterCurrentRun } from '../../domain/run-history-scope.js';
import type { PhaseRow } from '../../domain/workflow.js';
import { getActivityRecordRepository } from '../../ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { getCrSnapshotService } from '../../ports/CrSnapshotService.port.js';
import { getCrStore } from '../../ports/CrStore.port.js';
import {
  getProducedDocumentRepository,
  type ProducedDocument,
} from '../../ports/ProducedDocumentRepository.port.js';
import type { RedoRequest } from '../../ports/RedoRequests.port.js';
import { getRedoRequests } from '../../ports/RedoRequests.port.js';
import { getRunHistory } from '../../ports/RunHistory.port.js';
import { readBase } from '../base-conflict/base.js';
import {
  findResetPoint,
  headRecordOf,
  intakeHeadOf,
  latestRun,
  resetCandidates,
  runBoundaries,
  stepKeyOf,
} from './reset-point.js';
import {
  phaseNumbersOf,
  type RedoTarget,
  type ReplayedStep,
  replayedSteps,
  startsOver,
  stepLabel,
  supersedesPhases,
} from './target.js';

// The dropped commits the preview names; the count is always whole.
const DROPPED_LISTED = 50;

// A record's finished session: its cost (null: not priced) and the tokens and split behind it
// (tokens-and-cost-everywhere 5.2), absent while it runs.
export interface FinishedSessionCost {
  apiCostUsd: number | null;
  usage: UsageSummary;
}
export type SessionCosts = ReadonlyMap<string, FinishedSessionCost>;

export interface PreviewBranch {
  head: string | null;
  resetTo: string | null;
  dropped: CommitRange;
  base: RedoPreview['branch']['base'];
}

// Everything the preview is composed from, read once.
export interface PreviewFacts {
  definition: RecordedDefinition;
  target: RedoTarget;
  records: readonly ActivityRecordRow[];
  requests: readonly RedoRequest[];
  documents: readonly Pick<ProducedDocument, 'path' | 'activityRecordId' | 'createdAt'>[];
  tickets: readonly Pick<InteractiveTicketRow, 'id' | 'activityType' | 'kind' | 'stepKey'>[];
  phases: readonly { row: PhaseRow; files: readonly string[] }[];
  sessionCosts: SessionCosts;
  branch: PreviewBranch;
  // The step key of an attempt its placement names, for one filed without an input step key.
  placedKeys?: ReadonlyMap<string, string>;
}

function keyOf(
  record: Pick<ActivityRecordRow, 'id' | 'inputData'>,
  facts: Pick<PreviewFacts, 'placedKeys'>,
): string | null {
  return stepKeyOf(record) ?? facts.placedKeys?.get(record.id) ?? null;
}

// The steps the redo runs again, with the phase numbers the records and live phases name.
export function stepsOf(
  facts: Pick<PreviewFacts, 'definition' | 'target' | 'records' | 'phases'>,
): ReplayedStep[] {
  const numbers = new Set([
    ...phaseNumbersOf(facts.records.map((r) => stepKeyOf(r))),
    ...facts.phases.map((p) => p.row.phaseNumber),
  ]);
  return replayedSteps(
    facts.definition,
    facts.target,
    [...numbers].toSorted((a, b) => a - b),
  );
}

function labelOf(steps: readonly ReplayedStep[], stepKey: string | null, activityType: string) {
  const step = stepKey === null ? undefined : steps.find((s) => stepKey.startsWith(s.prefix));
  return step?.label ?? activityTypeDefinition(activityType)?.displayName ?? activityType;
}

function verdictOf(record: ActivityRecordRow): string | null {
  const out = record.outputData;
  if (out === null) return null;
  const decision = out['decision'];
  if (typeof decision === 'string') return decision;
  const shape = out['shape'];
  return typeof shape === 'string' ? shape : null;
}

function runsAgain(facts: PreviewFacts): RedoPreview['runsAgain'] {
  const { definition, target } = facts;
  if (target.scope === 'phase') return stepsOf(facts).map(({ label }) => ({ label, phases: [] }));
  const from = definition.cr.steps.findIndex((s) => s.stepIndex === target.stepIndex);
  return definition.cr.steps.slice(Math.max(0, from)).map((row) => ({
    label: stepLabel(row),
    phases:
      row.kind === 'child_workflow'
        ? facts.phases.map((p) => `Phase ${String(p.row.phaseNumber)}: ${p.row.phaseName}`)
        : [],
  }));
}

// The replaced steps' latest runs, by step. A panel member's record is under its step's prefix
// (`…--design_review_l2~m1/…`) and stays in: the redo runs the member again, so what it spent and
// the documents in its own folder are the step's too. Only `verdicts` leaves it out.
function latestRuns(
  steps: readonly ReplayedStep[],
  facts: PreviewFacts,
): { step: ReplayedStep; records: ActivityRecordRow[] }[] {
  const boundaries = runBoundaries(facts.requests);
  const keyed = facts.records.map((r) => ({
    ...r,
    stepKey: keyOf(r, facts),
    headAtStart: r.headAtStart ?? null,
  }));
  return steps.map((step) => ({ step, records: latestRun(keyed, step.prefix, boundaries) }));
}

// The gate verdicts the redo clears. A panel member's verdict is not one: its consolidator's
// record carries the validator's verdict (_plans/review-panels.md 5.1).
function verdicts(runs: ReturnType<typeof latestRuns>): RedoPreview['verdicts'] {
  const out: RedoPreview['verdicts'] = [];
  for (const { step, records } of runs) {
    if (step.row.kind !== 'gate_cycle') continue;
    const validators = new Set(step.row.config.validatorActivityTypes);
    for (const record of records) {
      const verdict = verdictOf(record);
      if (!validators.has(record.activityType) || verdict === null) continue;
      if (isPanelMember(record.inputData)) continue;
      out.push({ step: step.label, activityType: record.activityType, verdict });
    }
  }
  return out;
}

// The null rule of `core/domain/request-cost.ts`: a sum holding an unpriced run is unpriced.
function spent(runs: ReturnType<typeof latestRuns>, costs: SessionCosts): number | null {
  let total = 0;
  for (const { records } of runs) {
    for (const record of records) {
      const cost = costs.get(record.id);
      if (cost === undefined) continue;
      if (cost.apiCostUsd === null) return null;
      total += cost.apiCostUsd;
    }
  }
  return Math.round(total * 1e10) / 1e10;
}

// The tokens and split behind `spent`, over exactly its entries — the replaced steps' latest-run
// records that have a finished session, record for record (`dm-18-cr18-usage-summary-one-shape`).
// A filed redo request stores the preview, `usage` with it, as its `replaces`, in the one row
// `fileRedoRequest` inserts: written with the row or not at all. A request stored before it parses
// without it and reads "tokens not recorded" (`formatUsageOrLegacy`).
function spentUsage(runs: ReturnType<typeof latestRuns>, costs: SessionCosts): UsageSummary {
  const parts: UsageSummary[] = [];
  for (const { records } of runs) {
    for (const record of records) {
      const cost = costs.get(record.id);
      if (cost !== undefined) parts.push(cost.usage);
    }
  }
  return combineUsage(parts);
}

export function previewTokenOf(
  facts: Pick<PreviewFacts, 'records' | 'phases' | 'tickets' | 'branch'>,
): string {
  const moved = {
    head: facts.branch.head,
    base: facts.branch.base.sha,
    records: facts.records
      .map((r) => [r.id, r.status, r.deliveredSha ?? null])
      .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    phases: facts.phases
      .map((p) => [p.row.id, p.row.status, p.row.commitSha])
      .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    tickets: facts.tickets.map((t) => t.id).toSorted((a, b) => a.localeCompare(b)),
  };
  return sha256(JSON.stringify(moved));
}

// Why the branch is not reset, when it is not: no worktree to read, or no replayed step
// recorded the head it started from (its records predate `head_at_start`; starting over, neither
// the intake's commit nor where the first step started is recorded) — or, starting over, origin
// has no target branch to start on.
function notResetOf(branch: PreviewBranch, fresh: boolean): RedoPreview['branch']['notReset'] {
  if (branch.head === null) return 'no_worktree';
  if (branch.resetTo !== null) return null;
  return fresh && branch.base.sha === null ? 'no_base' : 'no_head_at_start';
}

export function composeRedoPreview(facts: PreviewFacts): RedoPreview {
  const steps = stepsOf(facts);
  const runs = latestRuns(steps, facts);
  const replaced = new Map<string, string>();
  for (const record of facts.records) {
    const key = keyOf(record, facts);
    const step = key === null ? undefined : steps.find((s) => key.startsWith(s.prefix));
    if (step !== undefined) replaced.set(record.id, step.label);
  }
  const { branch } = facts;
  const fresh = startsOver(facts.definition, facts.target);
  return {
    target: {
      scope: facts.target.scope,
      stepIndex: facts.target.stepIndex,
      phaseId: facts.target.phaseId,
      label: facts.target.label,
    },
    runsAgain: runsAgain(facts),
    documents: facts.documents
      .flatMap((document) => {
        // A CR-wide document (requirements or the current plan) has no producing activity.
        // Only documents attributed to runs in the cleared suffix belong in this list.
        const step =
          document.activityRecordId === null ? undefined : replaced.get(document.activityRecordId);
        return step === undefined
          ? []
          : [{ path: document.path, step, writtenAt: document.createdAt.toISOString() }];
      })
      .toSorted((a, b) => a.path.localeCompare(b.path)),
    verdicts: verdicts(runs),
    // A redo cancels every open ticket (`applyRedo`), whichever step it waits on.
    tickets: facts.tickets.map((t) => ({
      id: t.id,
      step: labelOf(steps, t.stepKey, t.activityType),
      activityType: t.activityType,
      kind: t.kind,
    })),
    phases: supersedesPhases(facts.definition, facts.target)
      ? facts.phases.map((p) => ({
          phaseNumber: p.row.phaseNumber,
          name: p.row.phaseName,
          status: p.row.status,
          commitSha: p.row.commitSha,
          files: [...p.files],
        }))
      : [],
    branch: {
      head: branch.head,
      startsOver: fresh,
      resetTo: branch.resetTo,
      notReset: notResetOf(branch, fresh),
      dropped: { count: branch.dropped.count, commits: [...branch.dropped.commits] },
      base: branch.base,
    },
    spentUsd: spent(runs, facts.sessionCosts),
    usage: spentUsage(runs, facts.sessionCosts),
    previewToken: previewTokenOf(facts),
  };
}

// The branch half: the head, the reset point, what it drops, and the target branch against the
// point the redo returns to (`base-conflict/base.ts`). Starting over (`fresh`), it returns to the
// target branch's head instead: it drops what the run made since it started (since that head,
// when no step recorded where it started), and the target is compared with where the run started
// — what landed since is what the new run starts on.
async function readBranch(
  cr: { id: string; repositoryId: string; targetBranch: string },
  steps: readonly ReplayedStep[],
  records: readonly ActivityRecordRow[],
  requests: readonly RedoRequest[],
  fetch: boolean,
  fresh: boolean,
): Promise<PreviewBranch> {
  const git = getGitService();
  const head = await git.worktreeHead(cr.repositoryId, cr.id);
  const candidates = resetCandidates(
    steps,
    records.map((r) => headRecordOf(r)),
    runBoundaries(requests),
  );
  const point = head === null ? null : await findResetPoint(git, cr.repositoryId, candidates, head);
  if (fresh) {
    const { base } = await readBase(cr, { from: point?.head ?? head, fetch });
    // Nothing to carry its intake from: not reset (`prepare-redo.ts`, `startOver`).
    const carried = intakeHeadOf(records, candidates, steps[0]) !== null;
    const resetTo = head === null || !carried ? null : base.sha;
    const from = point?.head ?? resetTo;
    const dropped =
      head !== null && from !== null
        ? await git.logRange(cr.repositoryId, from, head, DROPPED_LISTED)
        : { count: 0, commits: [] };
    return { head, resetTo, dropped, base };
  }
  const resetTo = point?.head ?? null;
  const dropped =
    head !== null && resetTo !== null
      ? await git.logRange(cr.repositoryId, resetTo, head, DROPPED_LISTED)
      : { count: 0, commits: [] };
  const { base } = await readBase(cr, { from: resetTo ?? head, fetch });
  // The redo meets the conflicts of the point it resets to; the branch as it is may have settled
  // them in a commit the redo drops (CR-21: a person's merge). Say both, never one as the other.
  if (base.clean !== false || head === null || resetTo === null || dropped.count === 0)
    return { head, resetTo, dropped, base };
  const now = await readBase(cr, { from: head, fetch: false });
  return { head, resetTo, dropped, base: { ...base, headClean: now.base.clean } };
}

export interface ReadPreviewOptions {
  // Fetch origin first, for at most `BASE_FETCH_MS` (the dialog's read). The redo itself
  // compares against the clone as it stands, so a fetch between the two reads as a move.
  fetch?: boolean;
}

export async function readRedoPreview(
  changeRequestId: string,
  definition: RecordedDefinition,
  target: RedoTarget,
  options: ReadPreviewOptions = {},
): Promise<RedoPreview> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) throw new ChangeRequestNotFoundError(changeRequestId);
  const [listed, scope, requests, documents, snapshot] = await Promise.all([
    getActivityRecordRepository().listForChangeRequest(changeRequestId),
    currentRunScope(getRunHistory(), changeRequestId),
    getRedoRequests().list(changeRequestId),
    // The current tree's documents: `produced_documents` is the latest-by-path index.
    getProducedDocumentRepository().underPath(changeRequestId, ''),
    getCrSnapshotService().getSnapshot(changeRequestId, null),
  ]);
  if (!snapshot) throw new ChangeRequestNotFoundError(changeRequestId);
  // What the redo runs again, resets and costs is the current run's (activity-data-model 5.1);
  // the intake sits outside runs and stays. Session costs are looked up by these records' ids.
  const records = filterCurrentRun(listed, scope);

  // The finished records' session costs, of the same current run: the snapshot's flat lists carry
  // every run's records, each with its `runId`.
  const sessionCosts = new Map<string, FinishedSessionCost>();
  const snapshotRecords = filterCurrentRun(
    [...snapshot.crActivityRecords, ...snapshot.phases.flatMap((p) => p.activityRecords)],
    scope,
  );
  for (const record of snapshotRecords) {
    const finished = record.status !== 'in_progress' && record.status !== 'waiting';
    if (finished && record.session !== null) {
      const { apiCostUsd, usage } = record.session;
      sessionCosts.set(record.id, { apiCostUsd, usage });
    }
  }
  const phases = await Promise.all(
    snapshot.phases.map(async ({ phase }) => {
      const changes = await getChangeRequestService().phaseChanges(phase.id);
      return { row: phase, files: (changes?.files ?? []).map((f) => f.path) };
    }),
  );
  const partial = { definition, target, records, phases };
  const placedKeys = await placedKeysOf(changeRequestId);
  const branch = await readBranch(
    cr,
    stepsOf(partial),
    records,
    requests,
    options.fetch === true,
    startsOver(definition, target),
  );
  return composeRedoPreview({
    ...partial,
    requests,
    documents,
    tickets: snapshot.openTickets,
    sessionCosts,
    branch,
    placedKeys,
  });
}

async function placedKeysOf(changeRequestId: string): Promise<Map<string, string>> {
  const store = getCrStore();
  const [read, placed] = await Promise.all([
    store.read(changeRequestId),
    store.attempts.placed(changeRequestId),
  ]);
  const run = read?.view.runs?.find((one) => one.id === read.view.currentRunId);
  const byRound = new Map<string, string>();
  for (const step of run?.steps ?? []) {
    const id =
      step.phaseNumber === null ? step.stepKey : phaseStepId(step.phaseNumber, step.stepKey);
    for (const round of step.rounds) byRound.set(round.id, `${id}--`);
  }
  const keys = new Map<string, string>();
  for (const record of placed) {
    const key = record.roundId === null ? undefined : byRound.get(record.roundId);
    if (key !== undefined) keys.set(record.id, key);
  }
  return keys;
}
