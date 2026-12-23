// The change request agent interface's read tools (_plans/change-request-agent-interface.md, 1.4):
// one function per tool, each a thin call to the service its route calls — the in-flight read,
// the snapshot, the changes and documents reads, the events and the agent trace, the bounded
// diagnostics, the run audit, the timing report, the Dispatcher, the redo preview and the merge
// conflict. Nothing here changes state. Every result is written for a model: a `says` sentence
// plus ids, and every change request in it names its next action (`facts.ts`).

import type {
  ConflictStatusResult,
  CrAuditResult,
  CrChangesResult,
  CrDocumentsResult,
  CrEventsResult,
  CrFacts,
  CrLogLevel,
  CrLogsResult,
  CrSummary,
  CrTimingResult,
  CrTurn,
  CrWhyResult,
  conflictStatusInputSchema,
  crAuditInputSchema,
  crChangesInputSchema,
  crDocumentsInputSchema,
  crEventsInputSchema,
  crLogsInputSchema,
  crTimingInputSchema,
  DispatchCheckResult,
  DispatchReportResult,
  dispatchCheckInputSchema,
  dispatchReportInputSchema,
  ExplainCrResult,
  explainCrInputSchema,
  FindCrMatch,
  FindCrResult,
  findCrInputSchema,
  InFlightChangeRequestItem,
  InFlightDone,
  ListCrsResult,
  ListPermissionsResult,
  listCrsInputSchema,
  listPermissionsInputSchema,
  RedoPreviewResult,
  redoPreviewInputSchema,
  WhatsWaitingResult,
  whatsWaitingInputSchema,
} from '@rogo/api-schemas';
import {
  CR_EVENT_DATA_MAX_BYTES,
  crStatusSchema,
  EVIDENCE_TEXT_MAX,
  evidenceExcerpt,
} from '@rogo/api-schemas';
import {
  countOf,
  formatDuration,
  pageText,
  type TextPage,
  truncate,
} from '@rogo/api-schemas/primitives';
import type { z } from 'zod';
import {
  DEFAULT_TOOL_RESULT_CHARS,
  DIFF_SPLIT,
  pageItems,
  responseLimitOf,
} from '../../../agent-execution/core/ports/session-tool-pager.js';
import { turnsOf } from '../../../agent-execution/features/agent-trace/turns.js';
import {
  DispatchNotFoundError,
  getDispatchService,
} from '../../../dispatch/core/DispatchService.js';
import { getInFlightService } from '../../../dispatch/core/in-flight/InFlightService.js';
import { permissionWire } from '../../../dispatch/features/permissions.js';
import { crLogger, getLogger } from '../../../logger.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { getRunAuditService } from '../../../run-insights/core/run-audit/RunAuditService.js';
import { wireRunAudit } from '../../../run-insights/features/run-audit/run-audit.routes.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId, type SystemActor, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { ChangeRequestNotFoundError } from '../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import type { PendingActivity } from '../../../shared/core/ports/WorkflowEngine.port.js';
import { HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  attemptOf,
  attemptSentence,
  causeChainOf,
  innermostCauseOf,
  innermostEvidenceOf,
  saysCause,
  withoutEvidence,
} from '../../core/agent-interface/attempt.js';
import { getCrAttemptReader } from '../../core/agent-interface/CrAttemptReader.port.js';
import {
  type CrLogCursor,
  crLogCursorText,
  parseCrLogCursor,
} from '../../core/agent-interface/CrLogSource.port.js';
import {
  CrLogAttemptNotFoundError,
  crDiagnostics,
} from '../../core/agent-interface/diagnostics.js';
import { type FactsExtra, factsOf } from '../../core/agent-interface/facts.js';
import {
  type FactsExtraSources,
  factsExtraOf,
  offersOfSubject,
  portFactsExtraSources,
} from '../../core/agent-interface/facts-extra.js';
import { parkSuggestionOf } from '../../core/decide/park-triage/suggestion.js';
import { fileOf, stepDocumentsOf } from '../../core/deliverables/cr-documents.js';
import { currentRunScope, filterCurrentRun } from '../../core/domain/run-history-scope.js';
import { nextActionWithPreview } from '../../core/next-actions/next-action-view.js';
import { readBaseConflictView } from '../../core/pipeline/base-conflict/decide.js';
import { getActivityRecordRepository } from '../../core/ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { getCrSnapshotService } from '../../core/ports/CrSnapshotService.port.js';
import { getRunHistory } from '../../core/ports/RunHistory.port.js';
import { getScopeContextResolver } from '../../core/ports/ScopeContextResolver.port.js';
import { changeFileOf, changesOf } from '../../core/scope/phase-changes-read.js';
import { getCrTiming } from '../../core/timing/CrTiming.port.js';
import type { TimingReport } from '../../core/timing/timing-report.js';
import { renderCrTiming } from '../../core/timing/view.js';
import { crChecksOfStore } from '../../core/verification/cr-checks.js';
import {
  freshnessOf,
  freshnessSentences,
  redoPreview,
  redoRequestsOf,
  workflowStatus,
} from '../control.js';
import { toHttpError } from '../errors.js';
import { type CrEventOnWire, eventOf, eventsOf } from '../snapshot.js';
import { branchSentence, crBranchOf } from './remote-tool.js';

// The one caller: Rogo's operations System, of no customer.
export type OperationsSystem = SystemActor & { customerId: null };

// The serialized size one diff page is held to, under the whole answer's budget
// (`DEFAULT_TOOL_RESULT_CHARS`): the rest of a `cr_changes` answer is its file list.
const DIFF_PAGE_CHARS = DEFAULT_TOOL_RESULT_CHARS - 10_000;
// A turn's text is cut to this.
const MAX_TURN_TEXT_CHARS = 500;
// The most turns `cr_events` returns, the newest kept.
const MAX_TURNS = 200;
// What `explain_cr` reads finished work over: a completed change request is in the in-flight read
// for this long.
const EXPLAIN_DONE: InFlightDone = '30d';

// The verb agreeing with a count: "waits" / "wait".
function agree(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function seconds(ms: number): string {
  return formatDuration(ms, { style: 'seconds' });
}

// The changes and documents reads refuse a bad path or key with a plain error carrying its status
// and code, which the route's error middleware reads; here it becomes the HttpError the MCP route
// maps.
async function withStatus<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof HttpError || !(error instanceof Error)) throw error;
    const { statusCode, code } = error as Error & { statusCode?: unknown; code?: unknown };
    if (typeof statusCode === 'number' && typeof code === 'string') {
      throw new HttpError(statusCode, code, error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    throw error;
  }
}

// A read that may fail on its own without failing the answer: it is then null. A refusal the CR
// routes answer below 500 (a redo that would be refused) is an expected null, logged at debug;
// anything else is a failure the null hides, logged at warn with the CR and what was read.
async function orNull<T>(
  changeRequestId: string,
  what: string,
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    const log = crLogger(changeRequestId, { read: what });
    if (toHttpError(error).statusCode < 500)
      log.debug({ err: error }, 'agent_interface.read_refused');
    else log.warn({ err: error }, 'agent_interface.read_failed');
    return null;
  }
}

async function crOr404(changeRequestId: string): Promise<ChangeRequest> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw notFound('ChangeRequest', changeRequestId);
  return cr;
}

// ── the in-flight read ──────────────────────────────────────────────────────

// Every customer's id, as the Dispatcher's sweep lists them; or the one asked.
async function customersOf(customerId?: string): Promise<string[]> {
  if (customerId !== undefined) return [customerId];
  const org = getOrgDirectory();
  const out: string[] = [];
  for (const client of await org.clients()) {
    for (const customer of await org.customers(client.id)) out.push(customer.id);
  }
  return out;
}

interface InFlightCr {
  customerId: string;
  item: InFlightChangeRequestItem;
}

// A list's sources of what a cause key needs: a run or a phase that cannot be read is null, so one
// unreachable workflow does not fail the list (its key then lacks the run until it can be read).
const listExtraSources: FactsExtraSources = {
  offersOf: async (subject) =>
    (await orNull(subject.id, 'offers', () => offersOfSubject(subject))) ?? [],
  workflowRunId: async (id) =>
    (await orNull(id, 'workflow_run_id', () => portFactsExtraSources.workflowRunId(id))) ?? null,
  phaseIdOf: async (id, n) =>
    (await orNull(id, 'phase_id', () => portFactsExtraSources.phaseIdOf(id, n))) ?? null,
  dispatcherPause: async (id) =>
    (await orNull(
      id,
      'dispatcher_pause',
      () => portFactsExtraSources.dispatcherPause?.(id) ?? Promise.resolve(null),
    )) ?? null,
};

// The facts of an item in flight, with the run and the gate's phase its cause key needs, so the
// key is the one the signal watch wrote.
async function factsOfInFlight(item: InFlightChangeRequestItem): Promise<CrFacts> {
  return factsOf(item, await factsExtraOf(item, listExtraSources));
}

// One change request's facts now, keyed as every read tool keys them (`cr_wait`, 1.2); null when
// it is not in its customer's in-flight read. 404 when there is no such change request.
export async function crFactsNow(changeRequestId: string, viewer: Viewer): Promise<CrFacts | null> {
  const found = await inFlightItemOf(await crOr404(changeRequestId), viewer);
  return found === undefined ? null : factsOfInFlight(found.item);
}

async function changeRequestsInFlight(
  customerId: string | undefined,
  done: InFlightDone | null,
  viewer: Viewer,
): Promise<InFlightCr[]> {
  const out: InFlightCr[] = [];
  for (const id of await customersOf(customerId)) {
    const view = await getInFlightService().view(id, done, null, viewer);
    for (const item of view.items) {
      if (item.type === 'change_request') out.push({ customerId: id, item });
    }
  }
  return out;
}

function summaryOf({ customerId, item }: InFlightCr, facts: CrFacts): CrSummary {
  return {
    id: item.id,
    number: item.number,
    displayNumber: item.displayNumber,
    title: item.title,
    repositoryId: item.repositoryId,
    customerId,
    status: item.status,
    state: facts.state,
    cause: facts.cause,
    says: facts.says,
    nextAction: facts.nextAction,
    since: facts.since,
  };
}

export async function whatsWaiting(
  _caller: ToolCaller,
  { customerId }: z.infer<typeof whatsWaitingInputSchema>,
  viewer: Viewer,
): Promise<WhatsWaitingResult> {
  const inFlight = await changeRequestsInFlight(customerId, null, viewer);
  const waiting = inFlight.filter(({ item }) => item.state === 'yours');
  const changeRequests = await Promise.all(
    waiting.map(async (cr) => summaryOf(cr, await factsOfInFlight(cr.item))),
  );
  const n = changeRequests.length;
  const names = changeRequests.map((cr) => cr.displayNumber).join(', ');
  return {
    says:
      n === 0
        ? 'Nothing waits for a person.'
        : `${countOf(n, 'change request')} ${agree(n, 'waits', 'wait')} for a person: ${names}. Each names what it waits on and the tool to call next.`,
    changeRequests,
  };
}

export async function listCrs(
  _caller: ToolCaller,
  { customerId, state, cause, done, limit }: z.infer<typeof listCrsInputSchema>,
  viewer: Viewer,
): Promise<ListCrsResult> {
  const inFlight = await changeRequestsInFlight(customerId, done ?? null, viewer);
  const all = await Promise.all(
    inFlight.map(async (cr) => summaryOf(cr, await factsOfInFlight(cr.item))),
  );
  const matched = all.filter(
    (cr) =>
      (state === undefined || state.includes(cr.state)) &&
      (cause === undefined || (cr.cause !== null && cause.includes(cr.cause.kind))),
  );
  const changeRequests = matched.slice(0, limit);
  const truncated = matched.length > changeRequests.length;
  const byState = new Map<string, number>();
  for (const cr of matched) byState.set(cr.state, (byState.get(cr.state) ?? 0) + 1);
  const counts = [...byState].map(([s, n]) => `${String(n)} ${s}`).join(', ');
  const listed = truncated ? `; the first ${String(limit)} are listed` : '';
  const n = matched.length;
  return {
    says:
      n === 0
        ? 'No change request matches.'
        : `${countOf(n, 'change request')} ${agree(n, 'matches', 'match')} (${counts})${listed}.`,
    changeRequests,
    total: n,
    truncated,
  };
}

// ── find_cr ─────────────────────────────────────────────────────────────────

// The most matches `find_cr` lists.
const MAX_FOUND = 20;

interface RepositoryName {
  name: string;
  customerId: string;
}

async function repositoriesReadBy(
  caller: ToolCaller,
  viewer: Viewer,
): Promise<Map<string, RepositoryName>> {
  const repositories = await getOrgDirectory().repositoriesIn(
    viewer.placesWith('cr.view'),
    caller.customerId ?? undefined,
  );
  return new Map(repositories.map(({ id, name, customerId }) => [id, { name, customerId }]));
}

function sameRepository(asked: string, id: string, name: string): boolean {
  return asked === id || asked.toLowerCase() === name.toLowerCase();
}

function foundSentence(n: number, matches: readonly FindCrMatch[], number: number): string {
  if (matches.length === 1) {
    const [only] = matches;
    if (only !== undefined) {
      return `${only.displayNumber} in ${only.repositoryName} (${only.status}): ${only.title}.`;
    }
  }
  const where = matches.map((m) => m.repositoryName).join(', ');
  const listed = n > matches.length ? `; the newest ${String(matches.length)} are listed` : '';
  return `${String(n)} change requests are numbered ${String(number)} (${where})${listed}. Name the repository.`;
}

const newestWords = (n: { repositoryName: string; crNumber: number }): string =>
  `${n.repositoryName} CR-${String(n.crNumber)}`;

export async function findCr(
  caller: ToolCaller,
  { number, repository }: z.infer<typeof findCrInputSchema>,
  viewer: Viewer,
): Promise<FindCrResult> {
  const repositories = await repositoriesReadBy(caller, viewer);
  const named = (id: string): RepositoryName | undefined => repositories.get(id);
  const scope = [...repositories].filter(
    ([id, repo]) => repository === undefined || sameRepository(repository, id, repo.name),
  );
  const ids = scope.map(([id]) => id);
  const rows = await getCrTiming().listByNumber(number, ids);
  const matches: FindCrMatch[] = rows.slice(0, MAX_FOUND).map((row) => {
    const repo = named(row.repositoryId);
    return {
      changeRequestId: row.changeRequestId,
      displayNumber: `CR-${String(row.crNumber)}`,
      title: row.title,
      repositoryId: row.repositoryId,
      repositoryName: repo?.name ?? row.repositoryId,
      customerId: repo?.customerId ?? '',
      status: crStatusSchema.parse(row.status),
    };
  });
  if (matches.length > 0) {
    return { says: foundSentence(rows.length, matches, number), matches, newest: [] };
  }
  const newestById = await getCrTiming().newestPerRepository(ids);
  const newest = scope
    .flatMap(([id, repo]) => {
      const crNumber = newestById.get(id);
      return crNumber === undefined ? [] : [{ repositoryName: repo.name, crNumber }];
    })
    .toSorted(
      (a, b) => a.repositoryName.localeCompare(b.repositoryName) || a.crNumber - b.crNumber,
    );
  const where = repository === undefined ? '' : ` in ${repository}`;
  const listed =
    newest.length === 0
      ? ' There are no change requests to read.'
      : ` The newest per repository: ${newest.map((n) => newestWords(n)).join(', ')}.`;
  return {
    says: `No change request is numbered ${String(number)}${where}.${listed}`,
    matches: [],
    newest,
  };
}

// ── explain_cr ──────────────────────────────────────────────────────────────

type Workflow = NonNullable<ExplainCrResult['workflow']>;

// The activity the workflow waits on, as the engine described it in the snapshot's health, and
// why its last attempt failed (_plans/failure-logging-and-diagnosis.md, 6.4). An engine that did
// not name the activity's type leaves the step's.
function pendingActivityOf(
  pending: PendingActivity | null | undefined,
  currentActivityType: string | null,
): Workflow['pendingActivity'] {
  if (pending === null || pending === undefined) return null;
  const last = pending.lastFailure;
  return {
    activityType: pending.activityType ?? currentActivityType ?? 'unknown',
    attempt: pending.attempt,
    lastFailure:
      last === undefined
        ? null
        : { message: last.message, type: last.type, failureKind: last.failureKind },
  };
}

function workflowOf(
  status: Awaited<ReturnType<typeof workflowStatus>> | null,
  pending: PendingActivity | null | undefined,
): ExplainCrResult['workflow'] {
  if (status?.workflowId == null) return null;
  return {
    workflowId: status.workflowId,
    source: status.source,
    generation: status.generation,
    seq: status.seq,
    updatedAt: status.updatedAt,
    status: status.status.status,
    currentActivityType: status.status.currentActivityType,
    paused: status.status.isPaused,
    problem: status.status.errorMessage,
    pendingActivity: pendingActivityOf(pending, status.status.currentActivityType),
  };
}

// The change request's item in its customer's in-flight read, finished work of the last 30 days
// included; undefined when it is not there (failed, cancelled, or finished long ago).
async function inFlightItemOf(
  cr: ChangeRequest,
  viewer: Viewer,
): Promise<{ customerId: string; item: InFlightChangeRequestItem } | undefined> {
  const customerId = await getOrgDirectory().customerOfRepository(cr.repositoryId);
  if (customerId === null) return undefined;
  const view = await getInFlightService().view(customerId, EXPLAIN_DONE, null, viewer);
  const item = view.items.find(
    (i): i is InFlightChangeRequestItem => i.type === 'change_request' && i.id === cr.id,
  );
  return item === undefined ? undefined : { customerId, item };
}

type Problem = ExplainCrResult['problem'];
type Attempt = ExplainCrResult['attempt'];

// The problem's record as stored (_plans/cr-diagnosis-finds-the-cause.md 2.2-2.3): its cause
// chain and, for a failed record that ran a harness, its attempt. Null for a problem naming no
// record; a read that fails is null too, logged — the answer never fails on it.
async function failedAttemptOf(
  changeRequestId: string,
  activityRecordId: string | null,
): Promise<{
  causeChain: NonNullable<Problem>['causeChain'];
  evidence: string | null;
  attempt: Attempt;
}> {
  const none = { causeChain: null, evidence: null, attempt: null };
  if (activityRecordId === null) return none;
  const read = await orNull(changeRequestId, 'failed_attempt', () =>
    getCrAttemptReader().read(activityRecordId),
  );
  if (read === null) return none;
  const chain = causeChainOf(read.errorDetail);
  // The evidence rides once, on the problem, whole (2.11); the chain's links leave it out.
  return {
    causeChain: withoutEvidence(chain),
    evidence: innermostEvidenceOf(chain),
    attempt: attemptOf(read),
  };
}

// What `facts.ts` cannot know from the item: the failed record and its attempt, the gate's phase,
// and the workflow run a stranded change request waits in (its health's, from the snapshot) — the
// run `recover_cr` names and refuses STALE on when another took its place (plan 4.4).
// The run and the gate's phase as every cause key reads them (`factsExtraOf`), the run from the
// snapshot's health (the same `describe()`); and the failed record for an attention that does not
// name it.
// The failed record's innermost cause rides the same way, for the `step_failed` sentence
// (_plans/cr-diagnosis-finds-the-cause.md 2.3).
async function extraOf(
  item: InFlightChangeRequestItem,
  problem: Problem,
  workflowRunId: string | null,
): Promise<FactsExtra> {
  const extra = await factsExtraOf(item, {
    workflowRunId: () => Promise.resolve(workflowRunId),
    phaseIdOf: listExtraSources.phaseIdOf,
    ...(listExtraSources.offersOf === undefined ? {} : { offersOf: listExtraSources.offersOf }),
  });
  const recordId = problem?.activityRecordId ?? null;
  if (item.attention?.kind !== 'step_failed' || recordId === null) return extra;
  const innermost = innermostCauseOf(problem?.causeChain);
  if (innermost !== null) extra.innermostCause = innermost;
  const records = await getActivityRecordRepository().listForChangeRequest(item.id);
  const failed = records.find((r) => r.id === recordId);
  if (failed !== undefined) {
    extra.failedRecord = { id: failed.id, attemptNumber: failed.attemptNumber };
  }
  return extra;
}

// A sentence ending in `text`: its own full stop, question or exclamation mark kept, a "." added
// only when it has none.
function stop(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function problemSentence(problem: NonNullable<Problem>, head: string): string {
  const verb = problem.kind === 'failed' ? 'failed' : 'parked';
  const where = problem.activityType === null ? '' : ` at ${problem.activityType}`;
  const why = problem.reason === null ? '' : `: ${problem.reason}`;
  const sentence = `It ${verb}${where}${why}`;
  return (
    stop(sentence) + failureClause(problem) + causeClause(problem, head) + evidenceClause(problem)
  );
}

// What the innermost cause was decided on (run-logging-and-error-handling 2.11), right after it:
// ` Its evidence: «<the first 1 KB>».`, with a note when it was cut — `problem.evidence` has it
// whole. Nothing when none was kept.
function evidenceClause(problem: NonNullable<Problem>): string {
  const evidence = problem.evidence ?? null;
  if (evidence === null || evidence.trim() === '') return '';
  const { text, cut } = evidenceExcerpt(evidence);
  const note = cut
    ? ` (cut at ${String(EVIDENCE_TEXT_MAX)} of ${String(evidence.length)} characters; problem.evidence has it whole)`
    : '';
  return ` Its evidence: «${text}»${note}.`;
}

// The innermost cause of the failed record's chain (_plans/cr-diagnosis-finds-the-cause.md 2.3):
// " Its cause: <message>." Nothing when none was recorded, or when the reason or the facts'
// sentence before it (a `step_failed` names it, facts.ts) already says it.
function causeClause(problem: NonNullable<Problem>, head: string): string {
  const inner = innermostCauseOf(problem.causeChain);
  if (inner === null || saysCause(problem.reason, inner) || saysCause(head, inner)) return '';
  return ` Its cause: ${stop(inner)}`;
}

// The failure's kind and type, when the workflow recorded them: " Its failure: timeout
// (TimeoutFailure START_TO_CLOSE)." Nothing for a change request that failed before they were recorded.
function failureClause(problem: NonNullable<Problem>): string {
  if (problem.failureKind === null) return '';
  const type = [problem.failureType, problem.timeoutType].filter((t) => t !== null).join(' ');
  const typed = type === '' ? '' : ` (${type})`;
  return ` Its failure: ${problem.failureKind}${typed}.`;
}

function pendingSentence(workflow: ExplainCrResult['workflow']): string | null {
  const pending = workflow?.pendingActivity ?? null;
  if (pending?.lastFailure == null) return null;
  const { lastFailure } = pending;
  return stop(
    `Its pending ${pending.activityType} is on attempt ${String(pending.attempt)}; the last failed (${lastFailure.failureKind}, ${lastFailure.type}): ${lastFailure.message}`,
  );
}

function suggestionSentence(suggestion: ExplainCrResult['parkSuggestion']): string | null {
  if (suggestion?.status !== 'ready') return null;
  const top = suggestion.options.at(0);
  if (top === undefined) return null;
  const percent = String(Math.round(top.probability * 100));
  return `The park triage suggests ${top.key} (${percent}%, ${suggestion.band}).`;
}

function explanation(
  head: string,
  parts: {
    problem: Problem;
    attempt: Attempt;
    workflow: ExplainCrResult['workflow'];
    parkSuggestion: ExplainCrResult['parkSuggestion'];
    prUrl: string | null;
  },
): string {
  const sentences = [head];
  if (parts.problem !== null) sentences.push(problemSentence(parts.problem, head));
  if (parts.attempt != null) sentences.push(attemptSentence(parts.attempt));
  if (parts.workflow?.source === 'projection' && parts.workflow.problem !== null) {
    sentences.push(stop(`The workflow: ${parts.workflow.problem}`));
  }
  const pending = pendingSentence(parts.workflow);
  if (pending !== null) sentences.push(pending);
  const suggestion = suggestionSentence(parts.parkSuggestion);
  if (suggestion !== null) sentences.push(suggestion);
  if (parts.prUrl !== null) sentences.push(`Its pull request: ${parts.prUrl}.`);
  return sentences.join(' ');
}

export async function explainCr(
  _caller: ToolCaller,
  { changeRequestId }: z.infer<typeof explainCrInputSchema>,
  viewer: Viewer,
): Promise<ExplainCrResult> {
  const cr = await crOr404(changeRequestId);
  const snapshot = await getCrSnapshotService().getSnapshot(changeRequestId, null);
  if (snapshot === null) throw notFound('ChangeRequest', changeRequestId);
  const found = await inFlightItemOf(cr, viewer);
  // The failure facts ride beside the reason (6.4); a change request failed before they were
  // recorded has none, and keeps today's text with nulls.
  const failure = snapshot.problem?.failure ?? null;
  const { causeChain, evidence, attempt } = await failedAttemptOf(
    changeRequestId,
    snapshot.problem?.activityRecordId ?? null,
  );
  const problem: Problem =
    snapshot.problem === null
      ? null
      : {
          kind: snapshot.problem.kind,
          reason: snapshot.problem.reason,
          activityType: snapshot.problem.activityType ?? failure?.activityType ?? null,
          phaseId: snapshot.problem.phaseId,
          activityRecordId: snapshot.problem.activityRecordId,
          overridable: snapshot.problem.overridable,
          at: snapshot.problem.at,
          failureKind: failure?.failureKind ?? null,
          failureType: failure?.type ?? null,
          timeoutType: failure?.timeoutType ?? null,
          causeChain,
          evidence,
        };
  const factsRead =
    found === undefined
      ? null
      : factsOf(found.item, await extraOf(found.item, problem, snapshot.health?.runId ?? null));

  const [status, parkSuggestion, redoRequests] = await Promise.all([
    cr.status === 'draft'
      ? Promise.resolve(null)
      : orNull(changeRequestId, 'workflow_status', () => workflowStatus(changeRequestId)),
    orNull(cr.id, 'park_suggestion', () => parkSuggestionOf(cr)),
    redoRequestsOf(changeRequestId),
  ]);
  // The step the snapshot parked on, never a terminal failure's activity: a failed change
  // request has no redo.
  const redoStep = snapshot.problem?.activityType ?? null;
  const redo =
    redoStep === null
      ? null
      : await orNull(changeRequestId, 'redo_preview', () =>
          redoPreview(changeRequestId, redoStep, problem?.phaseId ?? undefined),
        );
  // A retry that would drop finished work is not suggested on its own word (push-failure-and-
  // redo-recovery 4.2).
  const facts =
    factsRead === null
      ? null
      : { ...factsRead, nextAction: nextActionWithPreview(factsRead.nextAction, redo) };
  const workflow = workflowOf(status, snapshot.health?.pending);
  // How fresh the projection is beside the live workflow (cr-assist-tool-limits Phase 4); the
  // projection stays the source of every other field.
  const fresh = await freshnessOf(changeRequestId, status);
  // The wire's fields; why a live read failed goes into `says` alone.
  const freshness = {
    projected: fresh.projected,
    live: fresh.live,
    behind: fresh.behind,
    projectedAt: fresh.projectedAt,
    read: fresh.read,
  };
  const prUrl = cr.prUrl ?? found?.item.done?.prUrl ?? null;
  const displayNumber = `CR-${String(cr.crNumber)}`;
  const head =
    facts?.says ??
    `${displayNumber} is ${cr.status}: it is not in flight, and there is nothing to call next.`;

  const findingHistory = snapshot.gateCheckpoints.flatMap((gate) => gate.findingHistory ?? []);
  const reconciliation = snapshot.gateCheckpoints.flatMap((gate) => gate.reconciliation ?? []);
  return {
    ...(findingHistory.length > 0 && { findingHistory }),
    ...(reconciliation.length > 0 && { reconciliation }),
    says: [
      ...(reconciliation.length > 0
        ? [
            'Reconcile missing remedies against these original reviews: ' +
              reconciliation.join(', ') +
              '.',
          ]
        : []),
      explanation(head, { problem, attempt, workflow, parkSuggestion, prUrl }),
      ...freshnessSentences(fresh),
    ].join(' '),
    changeRequestId,
    displayNumber,
    title: cr.title,
    status: cr.status,
    changeRequest: found === undefined || facts === null ? null : summaryOf(found, facts),
    facts,
    problem,
    attempt,
    workflow,
    parkSuggestion,
    redo,
    redoRequests,
    ...(snapshot.mergeOrders === undefined ? {} : { mergeOrders: snapshot.mergeOrders }),
    prUrl,
    freshness,
  };
}

// ── what it changed and wrote ───────────────────────────────────────────────

// One page of a file's diff, cut at its hunks, under the one result budget (model-step-tools 1.2).
function diffPage(
  file: { diff: string; truncated: boolean },
  page: string | undefined,
): { diff: string; truncated: boolean; next: string | null } {
  const shown = pageItems([file.diff], {
    cursor: page ?? null,
    limit: responseLimitOf(DIFF_PAGE_CHARS),
    split: DIFF_SPLIT,
    render: (piece) => ({ diff: piece.items.join(''), next: piece.next }),
  });
  return { diff: shown.diff, truncated: file.truncated || shown.next !== null, next: shown.next };
}

export async function crChanges(
  _caller: ToolCaller,
  { changeRequestId, phaseId, path, page }: z.infer<typeof crChangesInputSchema>,
): Promise<CrChangesResult> {
  if (path !== undefined && phaseId === undefined) {
    throw new HttpError(
      400,
      'PHASE_REQUIRED',
      'A file’s diff is one phase’s: name `phaseId`.',
      undefined,
      {
        retriable: false,
        remediation:
          'call cr_changes without `path` to see each phase, then again with its phaseId',
      },
    );
  }
  const changes = await withStatus(() => changesOf(changeRequestId, phaseId));
  let diff: CrChangesResult['diff'] = null;
  if (path !== undefined && phaseId !== undefined) {
    const file = await withStatus(() => changeFileOf(changeRequestId, { phaseId, path }));
    diff = { path, ...diffPage(file, page) };
  }
  const added = String(changes.files.reduce((n, f) => n + f.additions, 0));
  const removed = String(changes.files.reduce((n, f) => n + f.deletions, 0));
  const scope = phaseId === undefined ? 'every phase' : `phase ${phaseId}`;
  const running = changes.to === null ? ', the phase still running' : '';
  return {
    says:
      changes.files.length === 0
        ? `Nothing changed in ${scope} yet.`
        : `${countOf(changes.files.length, 'file')} changed in ${scope}, +${added} −${removed}${running}.`,
    changeRequestId,
    phaseId: phaseId ?? null,
    from: changes.from,
    to: changes.to,
    files: [...changes.files],
    diff,
  };
}

// One page of a document, from `offset` (_plans/cr-assist-tool-limits.md, 2.1): nothing is cut,
// the rest is read on from `nextOffset`.
async function documentOf(
  changeRequestId: string,
  path: string,
  activityRecordId: string | undefined,
  offset: number,
): Promise<NonNullable<CrDocumentsResult['file']>> {
  const { content } = await withStatus(() =>
    fileOf(changeRequestId, {
      path,
      ...(activityRecordId === undefined ? {} : { activityRecordId }),
    }),
  );
  if (content === null) return { path, content: null, truncated: false };
  const page = pageText(content, offset);
  return {
    path,
    content: page.text,
    truncated: page.nextOffset !== null,
    offset: page.offset,
    nextOffset: page.nextOffset,
    total: page.total,
  };
}

// What a document read says: read whole, or which characters and the call for the rest.
function documentSentence(file: NonNullable<CrDocumentsResult['file']>): string {
  if (file.content === null) return `${file.path} is not there.`;
  const { offset = 0, nextOffset = null, total = file.content.length } = file;
  if (offset === 0 && nextOffset === null) return `${file.path} is read.`;
  const shown = `${file.path}: characters ${String(offset)}–${String(offset + file.content.length)} of ${String(total)}`;
  return nextOffset === null
    ? `${shown}, its end.`
    : `${shown}. Read on with \`path\` and \`offset: ${String(nextOffset)}\`.`;
}

export async function crWhy(
  caller: ToolCaller,
  input: z.infer<typeof explainCrInputSchema>,
  viewer: Viewer,
): Promise<CrWhyResult> {
  const explanation = await explainCr(caller, input, viewer);
  const { changeRequestId, displayNumber, title, status, problem, attempt, freshness } =
    explanation;
  const [index, checks] = await Promise.all([
    crDocuments(caller, input),
    crChecksOfStore(changeRequestId, problem?.phaseId ? { phaseId: problem.phaseId } : {}),
  ]);
  return {
    changeRequestId,
    displayNumber,
    title,
    status,
    problem,
    attempt,
    freshness,
    says: explanation.says,
    cause: explanation.facts?.cause ?? null,
    since: explanation.facts?.since ?? null,
    checks: checks.says,
    documents: index.documents,
  };
}

export async function crDocuments(
  _caller: ToolCaller,
  {
    changeRequestId,
    stepKey,
    path,
    activityRecordId,
    offset,
  }: z.infer<typeof crDocumentsInputSchema>,
): Promise<CrDocumentsResult> {
  await crOr404(changeRequestId);
  // One file by its path: that file alone, a page at a time, without the index (2.1).
  if (path !== undefined) {
    const file = await documentOf(changeRequestId, path, activityRecordId, offset ?? 0);
    return {
      says: `${documentSentence(file)} The index is not listed with \`path\`: call without it for the documents.`,
      changeRequestId,
      documents: [],
      file,
    };
  }
  const { documents, steps } = await withStatus(() =>
    stepDocumentsOf(changeRequestId, {
      ...(stepKey !== undefined && { stepKey }),
      ...(activityRecordId !== undefined && { activityRecordId }),
    }),
  );
  const under = stepKey === undefined ? '' : ` under ${stepKey}`;
  const sentences = [
    documents.length === 0
      ? `No step document is retained${under}; read one by \`path\`.`
      : `${countOf(documents.length, 'document')} retained by ${countOf(steps, 'step')}.`,
  ];
  return { says: sentences.join(' '), changeRequestId, documents, file: null };
}

// ── what happened ───────────────────────────────────────────────────────────

// The agent trace, its read audited as the trace's own route audits it (`authorizeTraceAccess`,
// G7: an `agent_trace.access` line), its caller as recorded: the operations System
// (`system:<id>`), or a person through a model (`via:…`, 11-rogo-toolsets).
async function traceOf(changeRequestId: string, caller: ToolCaller): Promise<CrTurn[]> {
  const scope = await getScopeContextResolver().resolve(changeRequestId);
  getLogger().info(
    {
      changeRequestId,
      action: 'list_cr_turns',
      clientId: scope.clientId,
      customerId: scope.customerId,
      repositoryId: scope.repositoryId,
      caller: actorId(caller),
      allowed: true,
    },
    'agent_trace.access',
  );
  const rows = await turnsOf(changeRequestId);
  const records = await getActivityRecordRepository().listForChangeRequest(changeRequestId);
  const typeOf = new Map(records.map((r) => [r.id, r.activityType]));
  return rows.slice(-MAX_TURNS).map((row) => ({
    activityRecordId: row.activityRecordId,
    activityType: typeOf.get(row.activityRecordId) ?? null,
    turnIndex: row.turnIndex,
    startedAt: row.startedAt,
    toolCalls: row.toolCalls.map((call) => ({ name: call.name, isError: call.isError === true })),
    text: row.text === null ? null : truncate(row.text, MAX_TURN_TEXT_CHARS),
  }));
}

// `agent_turns` is written when a run ends: a running attempt's turns are not in the trace yet,
// and the sentence says where they are (_plans/cr-live-session-transcript-tool.md, 3.4).
async function runningSentence(changeRequestId: string): Promise<string | null> {
  // The current run's (activity-data-model 5.1): an earlier run's record left `in_progress` is not
  // running.
  const records = filterCurrentRun(
    await getActivityRecordRepository().listForChangeRequest(changeRequestId),
    await currentRunScope(getRunHistory(), changeRequestId),
  );
  const running = records.filter((r) => r.status === 'in_progress' && r.agentId !== null);
  if (running.length === 0) return null;
  const which = running.map((r) => r.activityType).join(', ');
  return `The running ${which} has no turns here until it ends: read its session with cr_transcript.`;
}

// The first characters of a capped event's data kept beside its size.
const EVENT_DATA_PREVIEW_CHARS = 1000;

// An event's `data` over `CR_EVENT_DATA_MAX_BYTES` serialized is replaced by its size and a
// preview (6.5): one large event no longer crowds out the rest of the page. Only here — the
// replay route and the live fanout send it whole.
function capped(event: CrEventOnWire): { event: CrEventOnWire; capped: boolean } {
  const serialized = JSON.stringify(event.data);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes <= CR_EVENT_DATA_MAX_BYTES) return { event, capped: false };
  return {
    event: {
      ...event,
      data: { truncated: bytes, preview: serialized.slice(0, EVENT_DATA_PREVIEW_CHARS) },
    },
    capped: true,
  };
}

// One event's data with `full` (_plans/cr-assist-tool-limits.md, 2.2): whole when it fits one
// page from the start; otherwise the page at `offset` of its serialized data, beside the event
// with its data as its size and preview.
function fullRead(
  event: CrEventOnWire,
  offset: number,
): { event: CrEventOnWire; dataPage: TextPage | null } {
  const serialized = JSON.stringify(event.data);
  const page = pageText(serialized, offset);
  if (page.offset === 0 && page.nextOffset === null) return { event, dataPage: null };
  return {
    event: {
      ...event,
      data: {
        truncated: Buffer.byteLength(serialized, 'utf8'),
        preview: serialized.slice(0, EVENT_DATA_PREVIEW_CHARS),
      },
    },
    dataPage: page,
  };
}

function dataPageSentence(eventId: string, page: TextPage): string {
  const shown = `Its data, characters ${String(page.offset)}–${String(page.offset + page.text.length)} of ${String(page.total)}, is in \`dataPage\``;
  return page.nextOffset === null
    ? `${shown}: its end.`
    : `${shown}: read on with \`eventId: "${eventId}"\`, \`full: true\` and \`offset: ${String(page.nextOffset)}\`.`;
}

async function oneEvent(
  caller: ToolCaller,
  changeRequestId: string,
  eventId: string,
  full: boolean,
  turns: boolean,
  offset: number,
): Promise<CrEventsResult> {
  const found = await eventOf(changeRequestId, eventId);
  if (found === null) throw notFound('Event', eventId);
  const paged = full ? fullRead(found, offset) : null;
  const read = paged === null ? capped(found) : { event: paged.event, capped: false };
  const dataPage = paged?.dataPage ?? null;
  const trace = turns ? await traceOf(changeRequestId, caller) : null;
  const sentences = [
    `Event ${eventId}: ${found.type} at ${found.occurredAt}.${
      read.capped ? ' Its data is cut: ask again with `full: true` to read it in pages.' : ''
    }`,
  ];
  if (dataPage !== null) sentences.push(dataPageSentence(eventId, dataPage));
  if (trace !== null) sentences.push(`${countOf(trace.length, 'agent turn')}.`);
  const running = turns ? await runningSentence(changeRequestId) : null;
  if (running !== null) sentences.push(running);
  return {
    says: sentences.join(' '),
    changeRequestId,
    events: [read.event],
    turns: trace,
    truncated: false,
    ...(dataPage !== null && { dataPage }),
  };
}

export async function crEvents(
  caller: ToolCaller,
  {
    changeRequestId,
    since,
    limit,
    turns,
    types,
    eventId,
    full,
    offset,
  }: z.infer<typeof crEventsInputSchema>,
): Promise<CrEventsResult> {
  if (offset !== undefined && (eventId === undefined || full !== true)) {
    throw new HttpError(
      400,
      'EVENT_ID_REQUIRED',
      '`offset` pages one event’s data: name `eventId` with `full: true`.',
      undefined,
      {
        retriable: false,
        remediation: 'call cr_events with one event’s id, `full: true` and the `offset`',
      },
    );
  }
  if (eventId !== undefined) {
    return oneEvent(caller, changeRequestId, eventId, full === true, turns, offset ?? 0);
  }
  if (full === true) {
    throw new HttpError(
      400,
      'EVENT_ID_REQUIRED',
      '`full` reads one event: name `eventId`.',
      undefined,
      {
        retriable: false,
        remediation:
          'call cr_events without `full`, then again with one event’s id and `full: true`',
      },
    );
  }
  const page = await eventsOf(changeRequestId, {
    ...(since !== undefined && { since }),
    limit,
    ...(types !== undefined && { types }),
  });
  const read = page.map((event) => capped(event));
  const events = read.map((r) => r.event);
  const cut = read.filter((r) => r.capped).length;
  const trace = turns ? await traceOf(changeRequestId, caller) : null;
  const truncated = events.length >= limit;
  const last = events.at(-1);
  const more = truncated ? ' More may follow: ask again with `since` the last one.' : '';
  const of = types === undefined ? '' : ` of ${types.join(', ')}`;
  const sentences = [
    last === undefined
      ? `No events${of} in the replay window.`
      : `${countOf(events.length, 'event')}${of}, oldest first; the last is ${last.type} at ${last.occurredAt}.${more}`,
  ];
  if (cut > 0)
    sentences.push(
      `The data of ${countOf(cut, 'event')} is cut to its size and a preview: read one whole with its \`eventId\` and \`full: true\`.`,
    );
  if (trace !== null) sentences.push(`${countOf(trace.length, 'agent turn')}.`);
  const running = turns ? await runningSentence(changeRequestId) : null;
  if (running !== null) sentences.push(running);
  return { says: sentences.join(' '), changeRequestId, events, turns: trace, truncated };
}

async function diagnosticsOf(
  changeRequestId: string,
  options: {
    sinceMinutes?: number;
    limit: number;
    level?: CrLogLevel;
    narrative?: boolean;
    after?: CrLogCursor;
    activityRecordId?: string;
  },
): Promise<Awaited<ReturnType<typeof crDiagnostics>>> {
  try {
    return await crDiagnostics(changeRequestId, options);
  } catch (error) {
    if (error instanceof ChangeRequestNotFoundError) {
      throw notFound('ChangeRequest', changeRequestId, error);
    }
    if (error instanceof CrLogAttemptNotFoundError) {
      throw notFound('ActivityRecord', error.activityRecordId, error);
    }
    throw error;
  }
}

// `after` as a cursor; a 400 naming what it must be.
function cursorOf(after: string | undefined): CrLogCursor | undefined {
  if (after === undefined) return undefined;
  const cursor = parseCrLogCursor(after);
  if (cursor !== null) return cursor;
  throw new HttpError(
    400,
    'INVALID_CURSOR',
    '`after` is the `next` a cr_logs read returned.',
    undefined,
    {
      retriable: false,
      remediation: 'call cr_logs without `after`, then again with the `next` it returns',
    },
  );
}

type ReadDiagnostics = Extract<Awaited<ReturnType<typeof crDiagnostics>>, { available: true }>;

interface LogsAsked {
  level: CrLogLevel;
  narrative: boolean;
  limit: number;
  after: string | undefined;
}

// What a log read matched, its level and its window, in one sentence.
function logsOpening(read: ReadDiagnostics, asked: LogsAsked): string {
  const from = read.from.toISOString();
  const to = read.to.toISOString();
  const ids = countOf(read.correlationIds.length, 'correlation id');
  // The lines match the change request's id, its workflow's id or one of its correlation ids
  // (_plans/failure-logging-and-diagnosis.md, 6.1); a parked one's attempt adds its own lines at
  // any level (_plans/cr-diagnosis-finds-the-cause.md, 3.1-3.2). A `level` or `narrative` read
  // is the run's story at that level (_plans/run-logging/run-logging-and-error-handling.md, 1.3).
  const atLevel = asked.level === 'debug' ? 'at any level' : `at ${asked.level} or worse`;
  const audit = asked.narrative ? ', its audit lines merged in' : '';
  const lines = countOf(read.lines.length, 'line');
  if (read.paged) {
    // A paged read (cr-assist-tool-limits 2.3): time order, from its cursor.
    const whose =
      read.attemptRecordId === null
        ? `the change request, its workflow or ${ids}`
        : `attempt ${read.attemptRecordId}'s own record or correlation id, over its own window`;
    const fromCursor = asked.after === undefined ? '' : ` from ${asked.after}`;
    return `${lines} matching ${whose} ${atLevel}${audit}, in time order${fromCursor}, ${from} to ${to}.`;
  }
  if (asked.level !== 'warn' || asked.narrative) {
    return `${lines} matching the change request, its workflow or ${ids} ${atLevel}${audit}, ${from} to ${to}.`;
  }
  if (read.attemptRecordId !== null) {
    return `${lines} matching the change request, its workflow or ${ids} at warn or worse, and its parked attempt ${read.attemptRecordId} at any level, ${from} to ${to} (the attempt's start to its park, a minute either side).`;
  }
  return `${countOf(read.lines.length, 'warn or error line')} matching the change request, its workflow or ${ids}, ${from} to ${to}.`;
}

// Whether more follows, and how to read it (2.3: `after`).
function logsContinuation(read: ReadDiagnostics, asked: LogsAsked, next: string | null): string[] {
  if (read.paged) {
    return [
      next === null
        ? 'Nothing more follows in the window.'
        : `More follows: read on with \`after: "${next}"\` and the same arguments.`,
    ];
  }
  if (!read.truncated) return [];
  const story = asked.level !== 'warn' || asked.narrative;
  const sentences = [
    story || read.attemptRecordId === null
      ? `More matched; the first ${String(asked.limit)} are returned.`
      : `More matched; ${String(asked.limit)} are returned, the attempt's own first.`,
  ];
  if (read.overBudget > 0 && next !== null) {
    sentences.push(
      `${countOf(read.overBudget, 'chosen line')} did not fit the result's size; read every line in time order from the window's start with \`after: "${next}"\` (and \`level\`), page by page.`,
    );
  }
  return sentences;
}

// What cut or narrowed the window.
function logsWindowNotes(read: ReadDiagnostics): string[] {
  const notes: string[] = [];
  if (read.attemptUnread === true) {
    notes.push(
      'Its snapshot could not be read, so the attempt it may be parked on could not be found; the default window was read.',
    );
  }
  if (read.windowCappedBy === 'retention') {
    notes.push('The window was cut by the log store’s retention.');
  } else if (read.windowCappedBy === 'max_window') {
    notes.push('The window was cut by the 24-hour cap.');
  }
  return notes;
}

// `level` and `narrative` default as the schema defaults them, for a caller that skips the parse.
type CrLogsInput = Omit<z.infer<typeof crLogsInputSchema>, 'level' | 'narrative'> &
  Partial<Pick<z.infer<typeof crLogsInputSchema>, 'level' | 'narrative'>>;

export async function crLogs(
  _caller: ToolCaller,
  {
    changeRequestId,
    sinceMinutes,
    limit,
    level = 'warn',
    narrative = false,
    after,
    activityRecordId,
  }: CrLogsInput,
): Promise<CrLogsResult> {
  const cursor = cursorOf(after);
  const read = await diagnosticsOf(changeRequestId, {
    ...(sinceMinutes !== undefined && { sinceMinutes }),
    limit,
    level,
    narrative,
    ...(cursor !== undefined && { after: cursor }),
    ...(activityRecordId !== undefined && { activityRecordId }),
  });
  if (!read.available) {
    return {
      says: `Its logs could not be read: ${read.reason}.`,
      changeRequestId,
      status: 'unavailable',
      reason: read.reason,
      correlationIds: [],
      correlationIdsOmitted: 0,
      from: null,
      to: null,
      windowCappedBy: null,
      lines: [],
      shortenedLines: 0,
      groups: [],
      groupsFolded: 0,
      groupsOmitted: 0,
      attemptRecordId: null,
    };
  }
  const from = read.from.toISOString();
  const to = read.to.toISOString();
  const next = read.next === null ? null : crLogCursorText(read.next);
  const asked: LogsAsked = { level, narrative, limit, after };
  const sentences = [
    logsOpening(read, asked),
    ...logsContinuation(read, asked, next),
    ...logsWindowNotes(read),
  ];
  return {
    says: sentences.join(' '),
    changeRequestId,
    status: read.truncated ? 'truncated' : 'ok',
    reason: null,
    correlationIds: read.correlationIds,
    correlationIdsOmitted: read.correlationIdsOmitted,
    from,
    to,
    windowCappedBy: read.windowCappedBy,
    lines: read.lines,
    shortenedLines: read.shortenedLines,
    groups: read.groups,
    groupsFolded: read.groupsFolded,
    groupsOmitted: read.groupsOmitted,
    attemptRecordId: read.attemptRecordId,
    next,
  };
}

function auditSentence(audit: CrAuditResult['audit']): string {
  switch (audit.state) {
    case 'audited': {
      const { auditedAt, blockingFailed, advisoryFailed, findings, complete } = audit.audit;
      const incomplete = complete ? '' : ' (incomplete)';
      const failed = `${countOf(blockingFailed, 'blocking check')} and ${countOf(advisoryFailed, 'advisory check')} failed`;
      return `Audited ${auditedAt}${incomplete}: ${failed}, ${countOf(findings.length, 'finding')}.`;
    }
    case 'pending': {
      return `Its final record ${audit.recordId} was sealed ${audit.sealedAt}; the audit is not written yet.`;
    }
    case 'not_recorded': {
      return 'It has no final record: it is still running, or ended before the recording cutoff.';
    }
  }
}

export async function crAudit(
  _caller: ToolCaller,
  { changeRequestId }: z.infer<typeof crAuditInputSchema>,
): Promise<CrAuditResult> {
  const audit = wireRunAudit(await getRunAuditService().auditOfChangeRequest(changeRequestId));
  return { says: auditSentence(audit), changeRequestId, audit };
}

function timingSentence(report: TimingReport): string {
  const sentences = [
    `${countOf(report.rows.length, 'activity record')}, ${seconds(report.totalWallMs)} of wall clock, ${seconds(report.agentLoopMs)} in agent loops.`,
  ];
  const slowest = report.slowest;
  if (slowest !== null) {
    const took = slowest.wallMs === null ? '' : ` (${seconds(slowest.wallMs)})`;
    sentences.push(`The slowest is ${slowest.activityType}${took}.`);
  }
  if (report.resubmitted.length > 0) {
    const which = report.resubmitted.map((r) => r.activityType).join(', ');
    sentences.push(
      `${countOf(report.resubmitted.length, 'activity', 'activities')} had submits rejected: ${which}.`,
    );
  }
  return sentences.join(' ');
}

export async function crTiming(
  _caller: ToolCaller,
  { changeRequestId }: z.infer<typeof crTimingInputSchema>,
): Promise<CrTimingResult> {
  const view = await getCrTiming().view(changeRequestId);
  if (view === null) throw notFound('ChangeRequest', changeRequestId);
  const { report, intake } = view;
  return {
    says: timingSentence(report),
    changeRequestId,
    totals: {
      wallMs: report.totalWallMs,
      criticalPathMs: report.criticalPathMs,
      agentLoopMs: report.agentLoopMs,
      tokensIn: report.totalTokensInput,
      tokensOut: report.totalTokensOutput,
      costUsd: report.cost?.usd ?? null,
      costEstimatedUsd: report.cost?.estimatedUsd ?? null,
    },
    activities: report.rows.map((row) => ({
      activityType: row.activityType,
      phase: row.phase,
      cycle: row.cycle,
      attempt: row.attemptNumber,
      status: row.status,
      wallMs: row.wallMs,
      agentLoopMs: row.agentMs,
      turns: row.turns,
      submits: row.submits,
      rejectedSubmits: row.rejected,
      tokensIn: row.tokensInput,
      tokensOut: row.tokensOutput,
      costUsd: row.cost?.usd ?? null,
      costEstimated: row.cost?.estimated ?? null,
      costEstimatedUsd: row.cost?.estimatedUsd ?? null,
      seeded: row.seeded,
    })),
    intake:
      intake === null
        ? null
        : {
            intakeId: intake.intakeId,
            number: intake.number,
            status: intake.status,
            sessions: intake.sessions,
            wallMs: intake.wallMs,
            turns: intake.turns,
            tokensIn: intake.tokensInput,
            tokensOut: intake.tokensOutput,
            costUsd: intake.costUsd,
          },
    text: renderCrTiming(view),
  };
}

// ── the Dispatcher ──────────────────────────────────────────────────────────

export async function dispatchReport(
  _caller: ToolCaller,
  { customerId }: z.infer<typeof dispatchReportInputSchema>,
  viewer: Viewer,
): Promise<DispatchReportResult> {
  const report = await getDispatchService().report(customerId, viewer);
  const suggested = String(report.outOfDate.filter((finding) => finding.proposes !== null).length);
  const next = countOf(report.next.length, 'change request');
  const overlaps = countOf(report.overlaps.length, 'overlap');
  const acts = report.acts ? 'starts work on its own' : 'does not start work on its own';
  return {
    says: `${next} next, ${String(report.outOfDate.length)} out of date (${suggested} with a proposal), ${overlaps}; it ${acts}.`,
    report,
  };
}

export async function dispatchCheck(
  _caller: ToolCaller,
  { changeRequestId, fresh }: z.infer<typeof dispatchCheckInputSchema>,
  viewer: Viewer,
): Promise<DispatchCheckResult> {
  try {
    const check = await getDispatchService().check(changeRequestId, fresh, viewer);
    // Its own branch beside the base (cr-assist-tool-limits 5.2): here, on the remote, a push
    // pending.
    const branch = await crBranchOf(changeRequestId);
    const base =
      check.finding === null
        ? 'Nothing it was written against has moved: it is not out of date.'
        : `It is out of date (${check.finding.kind}).`;
    return { says: `${base} ${branchSentence(branch)}`, check, branch };
  } catch (error) {
    if (error instanceof DispatchNotFoundError) {
      throw new HttpError(404, 'NOT_FOUND', error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    throw error;
  }
}

export async function listPermissions(
  _caller: ToolCaller,
  { customerId }: z.infer<typeof listPermissionsInputSchema>,
  viewer: Viewer,
): Promise<ListPermissionsResult> {
  const inForce = await getDispatchService().permissionsInForce(customerId, viewer);
  const permissions = inForce.map((p) => permissionWire(p));
  const n = permissions.length;
  return {
    says:
      n === 0
        ? 'No permission to run together is in force.'
        : `${countOf(n, 'permission')} to run together ${agree(n, 'is', 'are')} in force.`,
    customerId,
    permissions,
  };
}

// ── redo and the merge conflict ─────────────────────────────────────────────

export async function redoPreviewTool(
  _caller: ToolCaller,
  { changeRequestId, activityType, phaseId }: z.infer<typeof redoPreviewInputSchema>,
): Promise<RedoPreviewResult> {
  const preview = await redoPreview(changeRequestId, activityType, phaseId);
  const requests = await redoRequestsOf(changeRequestId);
  return {
    says: `A redo from ${activityType} is previewed; ${countOf(requests.length, 'earlier redo request')}.`,
    changeRequestId,
    preview,
    requests,
  };
}

export async function conflictStatus(
  _caller: ToolCaller,
  { changeRequestId }: z.infer<typeof conflictStatusInputSchema>,
): Promise<ConflictStatusResult> {
  const conflict = await readBaseConflictView(changeRequestId);
  if (conflict === undefined) throw notFound('ChangeRequest', changeRequestId);
  const parked = conflict?.parked ? ', and it is parked on it' : '';
  return {
    says:
      conflict === null
        ? 'It has no open merge conflict with its target branch.'
        : `It has an open merge conflict with its target branch: ${countOf(conflict.items.length, 'conflict')}${parked}.`,
    changeRequestId,
    conflict,
  };
}
