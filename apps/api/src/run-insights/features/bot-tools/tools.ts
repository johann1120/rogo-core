import { randomUUID } from 'node:crypto';
// The bots' tools (_plans/cr-retro/improvement-bot.md, 4.2, 4.3; arch.bot-integration): each a thin
// call to the service its route calls, behind the same customer check (`outsideCustomerOf`, the rule
// `allowsSystems` applies), answering in the route's wire shape. A System retains its own customer,
// author and approval requirements. Editor calls run as the person after the client's act prompt;
// the shared guard checks their grants and pins the customer or checks the subject. A conversation
// files each act as an approval card (`PERSON_CARDS`), run as the person once approved.
// A refusal is the route's: an `HttpError` with its status and code, which the server turns
// into a tool error. Never a store (`bot-tools-call-services-only`).

import {
  type ApprovalSubject,
  BOT_TOOL_INPUTS,
  type BotToolName,
  type findingDecideInputSchema,
  type findingProposeInputSchema,
  type retroFeedInputSchema,
  type retroFollowUpInputSchema,
  type retroReadInputSchema,
  type retroRunInputSchema,
  type runAnswerInputSchema,
  type runAskInputSchema,
  type runAuditInputSchema,
  type runsRecentInputSchema,
  schemaIssueList,
  type WorkItemInput,
  type WorkItemKind,
  type workItemCreateInputSchema,
  workItemInputSchema,
  type workItemProposeInputSchema,
  type workItemReadInputSchema,
  type workItemsListInputSchema,
} from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';
import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type {
  CatalogTool,
  ToolMeta,
  Toolset,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { getSubjectCustomers } from '../../../platform/core/ports/SubjectCustomers.port.js';
import {
  type PersonAct,
  personAct,
  registerActToolExecutors,
} from '../../../platform/features/agent-interface/act-tool.js';
import { catalogTool, rowOf } from '../../../platform/features/mcp/catalog-tool.js';
import {
  outsideCustomerOf,
  type SystemTarget,
} from '../../../platform/features/middleware/systems.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { SystemActor, ToolCaller } from '../../../shared/core/domain/actor.js';
import {
  customerOfCaller,
  customerOfSubject,
  recordedAs,
} from '../../../shared/core/domain/tool-caller.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  OtherFieldsTooLongError,
  withOtherFields,
  withPersonFields,
} from '../../../work-tracking/core/domain/other-fields.js';
import {
  getWorkItemCreator,
  SystemCreateRefusedError,
} from '../../../work-tracking/core/ports/WorkItemCreator.port.js';
import { getWorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import type { FinalRecordsCursor, RecordRef } from '../../core/run-analysis/domain/scope.js';
import { getRunAnalysisService } from '../../core/run-analysis/RunAnalysisService.js';
import { getRunAuditService } from '../../core/run-audit/RunAuditService.js';
import { getFindingDecisions } from '../../core/run-retrospectives/FindingDecisions.js';
import { getRunRetrospectiveService } from '../../core/run-retrospectives/RunRetrospectiveService.js';
import {
  customerOfCr,
  orHttp as orAnalysisHttp,
  wireAnalysis,
} from '../run-analysis/run-analysis.routes.js';
import { auditCustomerOf, wireRunAudit } from '../run-audit/run-audit.routes.js';
import {
  feedFor,
  orHttp,
  wireDecided,
  wireFollowUpRef,
  wireRetrospective,
} from '../run-retrospectives/run-retrospectives.routes.js';
import {
  PROPOSALS_DESCRIPTION,
  PROPOSE_DESCRIPTION,
  workItemProposals,
  workItemPropose,
} from './proposals.js';

// The customer-bound System type used by the original HTTP interface. Personal runners use ToolCaller.
export type BotSystem = SystemActor & { customerId: string };

// One tool as the catalog and the HTTP MCP hold it (`run` parses its arguments).
export interface BotTool extends CatalogTool {
  readonly name: BotToolName;
}

// A read that lists one customer's rows needs one.
function requireCustomer(caller: ToolCaller): string {
  const customerId = customerOfCaller(caller);
  if (customerId === null) {
    throw new HttpError(
      403,
      'NO_CUSTOMER',
      'This read lists one customer’s rows, and the call names no customer',
      undefined,
      { retriable: false },
    );
  }
  return customerId;
}

// The check `allowsSystems` makes on a route, made on one call. A System of a customer is held to
// it; a person through a conversation with a customer is held to that customer. A person with no
// customer pinned is not checked here: 12's tool guard resolves the subject's customer and checks
// their permission there before the call runs.
async function reach(caller: ToolCaller, target: Omit<SystemTarget, 'named'>): Promise<void> {
  const customerId = customerOfCaller(caller);
  if (caller.kind !== 'system' && customerId === null) return;
  if (await outsideCustomerOf({ customerId }, { named: [customerId ?? ''], ...target })) {
    const who = caller.kind === 'system' ? caller.name : 'This conversation';
    throw new HttpError(
      403,
      'OUTSIDE_CUSTOMER',
      `${who} files only for its own customer`,
      undefined,
      {
        retriable: false,
      },
    );
  }
}

const notFound = (what: string): HttpError =>
  new HttpError(404, 'NOT_FOUND', `no ${what}`, undefined, { retriable: false });

// ── runs ──

const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const RECENT_PAGES = 10;

function cursorOf(after: string | undefined): FinalRecordsCursor {
  if (after === undefined) return { since: new Date(Date.now() - RECENT_WINDOW_MS) };
  const when = Date.parse(after);
  return Number.isNaN(when) ? { after } : { since: new Date(when) };
}

// Where a walk that stopped on this record picks up: the record's own id when it is the caller's,
// else its seal time — never another customer's record id (12-authorize-by-permissions, "Foreign
// ids"; for Systems too). A seal time reads again from that moment (`cursorOf`), so a record of
// another customer sealed in the same millisecond is read again and filtered again.
function resumeAt(record: RecordRef, customerId: string): string {
  return record.customerId === customerId ? record.recordId : record.createdAt.toISOString();
}

// Final records sealed after the cursor, the caller's customer's only, oldest first; `next` is where
// the walk stopped — the last record of theirs it returned, or the seal time of the last record it
// read when that one was another customer's.
async function runsRecent(
  caller: ToolCaller,
  { after, limit }: z.infer<typeof runsRecentInputSchema>,
): Promise<unknown> {
  const customerId = requireCustomer(caller);
  const analysis = getRunAnalysisService();
  const found: RecordRef[] = [];
  let cursor: FinalRecordsCursor | null = cursorOf(after);
  let next: string | null = null;
  for (let page = 0; page < RECENT_PAGES && cursor !== null && found.length < limit; page += 1) {
    const read = await analysis.finalRecordsSince(cursor, 100);
    for (const record of read.records) {
      next = resumeAt(record, customerId);
      if (record.customerId === customerId) found.push(record);
      if (found.length === limit) break;
    }
    cursor = read.next;
  }
  return {
    records: found.map((r) => ({
      recordId: r.recordId,
      changeRequestId: r.changeRequestId,
      crStatus: r.crStatus,
      sealedAt: r.createdAt.toISOString(),
    })),
    next,
  };
}

async function runAudit(
  caller: ToolCaller,
  { changeRequestId, across, limit }: z.infer<typeof runAuditInputSchema>,
): Promise<unknown> {
  if (across === 'customer') {
    const customerId = requireCustomer(caller);
    await reach(caller, { customerOf: () => Promise.resolve(customerId) });
    return getRunAuditService().trends(customerId, limit);
  }
  if (changeRequestId === undefined)
    throw new HttpError(400, 'BAD_INPUT', 'Name a change request.');
  await reach(caller, { customerOf: () => auditCustomerOf(changeRequestId) });
  return wireRunAudit(await getRunAuditService().auditOfChangeRequest(changeRequestId));
}

async function runAsk(
  caller: ToolCaller,
  { changeRequestId, question, as }: z.infer<typeof runAskInputSchema>,
): Promise<unknown> {
  await reach(caller, { changeRequest: changeRequestId });
  const customerId = await customerOfSubject(caller, () => customerOfCr(changeRequestId));
  if (customerId === null) throw notFound(`change request ${changeRequestId}`);
  const asker =
    caller.kind === 'system'
      ? { kind: 'system' as const, systemId: caller.systemId, customerId }
      : { kind: 'person' as const, sub: caller.sub, customerId };
  const analysis = await orAnalysisHttp(() =>
    getRunAnalysisService().ask({ crIds: [changeRequestId], as }, question, asker),
  );
  return wireAnalysis(analysis);
}

async function runAnswer(
  caller: ToolCaller,
  { analysisId }: z.infer<typeof runAnswerInputSchema>,
): Promise<unknown> {
  const service = getRunAnalysisService();
  await reach(caller, {
    customerOf: async () => {
      const asked = await service.answerOf(analysisId);
      return asked?.customerId ?? null;
    },
  });
  const analysis = await service.answerOf(analysisId);
  if (analysis === null) throw notFound('such analysis');
  return wireAnalysis(analysis);
}

// ── retrospectives ──

async function retroFeed(
  caller: ToolCaller,
  { after, limit }: z.infer<typeof retroFeedInputSchema>,
): Promise<unknown> {
  return feedFor(requireCustomer(caller), after, limit);
}

async function retrospectiveCustomer(retrospectiveId: string): Promise<string | null> {
  const retrospective = await getRunRetrospectiveService().get(retrospectiveId);
  return retrospective?.customerId ?? null;
}

async function retroRead(
  caller: ToolCaller,
  { retrospectiveId }: z.infer<typeof retroReadInputSchema>,
): Promise<unknown> {
  await reach(caller, { customerOf: () => retrospectiveCustomer(retrospectiveId) });
  const service = getRunRetrospectiveService();
  const retrospective = await service.get(retrospectiveId);
  if (retrospective === null) throw notFound('such retrospective');
  return {
    ...wireRetrospective(await service.view(retrospective), retrospective.changeRequestId),
    // The Rogo builds the run ran on, oldest first: `git log <sha>..HEAD` says what changed since.
    rogoShas: await service.rogoShasOf(retrospective),
  };
}

async function retroRun(
  caller: ToolCaller,
  { changeRequestId, typeId, note }: z.infer<typeof retroRunInputSchema>,
): Promise<unknown> {
  await reach(caller, { changeRequest: changeRequestId });
  const customerId = await customerOfSubject(caller, () => customerOfCr(changeRequestId));
  if (customerId === null) throw notFound(`change request ${changeRequestId}`);
  const requester =
    caller.kind === 'system'
      ? { kind: 'system' as const, id: caller.systemId }
      : { kind: 'person' as const, id: caller.sub };
  const service = getRunRetrospectiveService();
  const { retrospective, created } = await orHttp(() =>
    service.runFor(changeRequestId, typeId, requester, customerId, note),
  );
  return {
    created,
    retrospective: wireRetrospective(await service.view(retrospective), changeRequestId),
  };
}

async function retroFollowUp(
  caller: ToolCaller,
  { retrospectiveId, question }: z.infer<typeof retroFollowUpInputSchema>,
): Promise<unknown> {
  await reach(caller, { customerOf: () => retrospectiveCustomer(retrospectiveId) });
  const service = getRunRetrospectiveService();
  const ref = await orHttp(() =>
    caller.kind === 'system'
      ? service.ask(retrospectiveId, question, {
          systemId: caller.systemId,
          customerId: caller.customerId ?? '',
        })
      : service.followUp(retrospectiveId, question, { sub: caller.sub }),
  );
  return wireFollowUpRef(ref);
}

// ── findings ──

const findingCustomer = (findingId: string): Promise<string | null> =>
  getFindingDecisions().customerOf(findingId);

async function findingPropose(
  caller: ToolCaller,
  { findingId, rationale, draft }: z.infer<typeof findingProposeInputSchema>,
): Promise<unknown> {
  await reach(caller, { customerOf: () => findingCustomer(findingId) });
  const kept = Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== undefined));
  const proposal = await orHttp(() =>
    getFindingDecisions().propose(findingId, caller, rationale, kept),
  );
  return {
    id: proposal.id,
    findingId: proposal.findingId,
    retrospectiveId: proposal.retrospectiveId,
    proposer: proposal.proposer,
    rationale: proposal.rationale,
    draft: proposal.draft,
    createdAt: proposal.createdAt.toISOString(),
  };
}

async function findingDecide(
  caller: ToolCaller,
  {
    findingId,
    decision,
    fixedIn,
    approvedBy,
    workItemId,
    note,
  }: z.infer<typeof findingDecideInputSchema>,
): Promise<unknown> {
  await reach(caller, { customerOf: () => findingCustomer(findingId) });
  if (caller.kind !== 'system') {
    if (approvedBy !== undefined || workItemId !== undefined) {
      throw new HttpError(
        422,
        'VALIDATION_FAILED',
        'A person decides as themselves; approvedBy and workItemId are only for a System.',
        undefined,
        { retriable: false },
      );
    }
    return wireDecided(
      await orHttp(() =>
        getFindingDecisions().decide(findingId, { sub: caller.sub }, decision, note, fixedIn),
      ),
    );
  }
  if (approvedBy === undefined) {
    throw new HttpError(
      422,
      'VALIDATION_FAILED',
      'A System must name the person who approved the decision.',
      undefined,
      { retriable: false },
    );
  }
  if (decision === 'accepted' && workItemId === undefined) {
    throw new HttpError(
      422,
      'WORK_ITEM_NOT_FOUND',
      'An accept names the work item filed for it.',
      undefined,
      {
        retriable: false,
      },
    );
  }
  const decided = await orHttp(() =>
    getFindingDecisions().decideFor(
      { systemId: caller.systemId, name: caller.name, customerId: caller.customerId ?? '' },
      findingId,
      {
        decision,
        approvedBy,
        ...(workItemId !== undefined && { workItemId }),
        ...(note !== undefined && { note }),
      },
    ),
  );
  return wireDecided(decided);
}

// ── work items ──

async function workItemsList(
  caller: ToolCaller,
  { kind, status, q, limit }: z.infer<typeof workItemsListInputSchema>,
  viewer: Viewer,
): Promise<unknown> {
  const statuses = status === 'open' ? (['todo', 'in_progress'] as const) : status;
  const items = await getWorkItemReader().list(
    requireCustomer(caller),
    {
      ...(kind !== undefined && { kinds: kind }),
      ...(statuses !== undefined && { statuses }),
      ...(q !== undefined && { q }),
      limit,
    },
    viewer,
  );
  return { workItems: items.map(({ createdAt: _createdAt, ...summary }) => summary) };
}

async function workItemRead(
  caller: ToolCaller,
  { workItemId }: z.infer<typeof workItemReadInputSchema>,
  viewer: Viewer,
): Promise<unknown> {
  const customerId =
    customerOfCaller(caller) ?? (await getSubjectCustomers().of('workItemId', workItemId));
  if (customerId === null) throw notFound(`work item ${workItemId}`);
  const item = await getWorkItemReader().get(customerId, workItemId, viewer);
  if (item === null) throw notFound(`work item ${workItemId} of this customer`);
  return item;
}

// The project of the repository a change request of the call's customer was in.
async function projectsOf(
  caller: ToolCaller,
  customerId: string,
  changeRequestId: string,
  viewer: Viewer,
): Promise<string[]> {
  await reach(caller, { changeRequest: changeRequestId });
  const [summary] = await getChangeRequestGateway().summaries([changeRequestId], viewer);
  if (summary === undefined) return [];
  const repositories = await getOrgDirectory().repositoriesOfCustomer(customerId);
  const projectId = repositories.find((r) => r.id === summary.repositoryId)?.projectId;
  return projectId === undefined ? [] : [projectId];
}

// The call with every field its kind does not take kept in the description under "Other fields"
// (`withOtherFields`); over the description's limit, refused as the route refuses a work item.
function keptOtherFields<T extends Record<string, unknown>>(
  kind: WorkItemKind,
  args: T,
  keep: (kind: WorkItemKind, args: T) => T = withOtherFields,
): T {
  try {
    return keep(kind, args);
  } catch (error) {
    if (!(error instanceof OtherFieldsTooLongError)) throw error;
    throw new HttpError(
      422,
      'VALIDATION_FAILED',
      error.problems[0]?.message ?? 'The work item is not valid.',
      {
        problems: error.problems,
      },
    );
  }
}

type CreateArgs = z.infer<typeof workItemCreateInputSchema>;
type ProposeArgs = z.infer<typeof workItemProposeInputSchema>;

const createKept = (args: CreateArgs): CreateArgs =>
  keptOtherFields(args.kind, args, withPersonFields);

// A proposal's draft with its other fields kept, as the proposals service keeps them: the
// proposal's own args (why, its key, which bot) are not the work item's.
function proposeKept(args: ProposeArgs): ProposeArgs {
  const { kind, rationale, key, proposedBy, changeRequestId, ...draft } = args;
  return {
    ...keptOtherFields(kind, draft),
    kind,
    rationale,
    key,
    ...(proposedBy !== undefined && { proposedBy }),
    ...(changeRequestId !== undefined && { changeRequestId }),
  };
}

async function workItemCreate(
  caller: ToolCaller,
  args: CreateArgs,
  viewer: Viewer,
): Promise<unknown> {
  const { changeRequestId, projectIds, ...fields } =
    caller.kind === 'system' ? keptOtherFields(args.kind, args) : createKept(args);
  // The guard already checked the CR's customer before an editor's call reaches this runner.
  // A System keeps its own customer; only an unpinned person derives one from that subject.
  const customerId =
    customerOfCaller(caller) ??
    (caller.kind !== 'system' && changeRequestId !== undefined
      ? await getSubjectCustomers().of('changeRequestId', changeRequestId)
      : null);
  if (customerId === null) {
    throw new HttpError(
      403,
      'NO_CUSTOMER',
      'Name a customer or a change request to create a work item.',
      undefined,
      { retriable: false },
    );
  }
  const fromCr =
    changeRequestId === undefined
      ? []
      : await projectsOf(caller, customerId, changeRequestId, viewer);
  const customer = await getOrgDirectory().customer(customerId);
  if (customer === null) throw notFound(`customer ${customerId}`);
  const projects = projectIds ?? (args.kind === 'initiative' ? [] : fromCr);
  const parsed = workItemInputSchema.safeParse({
    ...fields,
    customerId,
    clientId: customer.clientId,
    projectIds: projects,
    status: 'todo',
  });
  if (!parsed.success) {
    throw new HttpError(422, 'VALIDATION_FAILED', 'The work item is not valid.', {
      problems: schemaIssueList(parsed.error, { root: '' }).map(({ path, message }) => ({
        field: path,
        message,
      })),
    });
  }
  const input: WorkItemInput = parsed.data;
  try {
    const created = await getWorkItemCreator().create(
      input,
      recordedAs(caller),
      randomUUID(),
      viewer,
    );
    return {
      id: created.id,
      displayNumber: created.displayNumber,
      kind: input.kind,
      title: input.title,
    };
  } catch (error) {
    if (error instanceof SystemCreateRefusedError) {
      throw new HttpError(403, error.refusal, error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    const problems = (error as { problems?: unknown; name?: unknown } | null) ?? {};
    if (problems.name === 'WorkItemProblemsError' && Array.isArray(problems.problems)) {
      throw new HttpError(422, 'VALIDATION_FAILED', 'The work item is not valid.', {
        problems: problems.problems,
      });
    }
    throw error;
  }
}

// ── the toolset ──

type Runner = (caller: ToolCaller, args: never, viewer: Viewer) => Promise<unknown>;

const TOOLS: Record<BotToolName, { description: string; run: Runner }> = {
  runs_recent: {
    description:
      "Final run records of your customer's change requests sealed after a cursor, oldest first. Pass the last call's `next` as `after`.",
    run: runsRecent,
  },
  run_audit: {
    description:
      "A change request's run audit: checks, findings and cost. With across: customer, reads refusal counts by check/code, parks by kind and cost per step across your customer's sealed, audited runs.",
    run: runAudit,
  },
  run_ask: {
    description:
      "Ask a question about a change request's run, as you or your System. Answered in the background: read it with run_answer; Systems may also wait for the run_analysis.answered hook.",
    run: runAsk,
  },
  run_answer: { description: 'The answer to a question asked with run_ask.', run: runAnswer },
  retro_feed: {
    description:
      "What changed in your customer's retrospectives after a cursor: finished, answered, proposed, decided.",
    run: retroFeed,
  },
  retro_read: {
    description:
      'A retrospective: its synopsis, its findings with their decisions (accepted, not_now, fixed and where), history in other runs and the work item each was filed as, its proposals and follow-ups, and the Rogo builds its run ran on (rogoShas, oldest first: `git log <sha>..HEAD` says what changed since).',
    run: retroRead,
  },
  retro_run: {
    description:
      'Run a retrospective type on a change request, requested by you or your System. On a completed CR whose type runs by itself you get its automatic retrospective, never a second, unless you add a `note` to its question; `created` says which.',
    run: retroRun,
  },
  retro_follow_up: {
    description:
      'Ask a follow-up question in a finished retrospective. A person asks in its shared conversation; a System asks in the background. Read either answer with run_answer.',
    run: retroFollowUp,
  },
  work_items_list: {
    description:
      "Your customer's work items, any author: by kind, status (`open` is todo and in_progress) and words or a number.",
    run: workItemsList,
  },
  work_item_read: { description: "One of your customer's work items.", run: workItemRead },
  finding_propose: {
    description:
      'Propose a work item for a retrospective finding: a rationale and the draft that would be filed. Refused on a finding a person decided "not now".',
    run: findingPropose,
  },
  work_item_create: {
    description:
      'File a Request, a Bug, Tech debt, an Epic or an Initiative in the customer\'s projects, or the project of its change request (a Request, a Bug or Tech debt takes one project, an Epic one or more, an Initiative none). Every kind takes `title`, `description`, `reporter` and, but an Initiative, `acceptanceCriteria` and `functionalAreas` (the primary first). A Request, a Bug and Tech debt take `guidance`, the proposed approach. A Request: `requestType`, `why`. A Bug: `expected` (required), `severity`, `steps`, `environment`, `evidence`, `proposedFix`. Tech debt: `cost` (required), `proposedFix`, `foundIn`, `category`. An Epic: `initiativeId`, `outOfScope`. An Initiative: `successMeasure`. A field its kind does not take is kept in the description under "Other fields". `attachmentIds` attaches files already uploaded with file_upload. From your editor it runs as you; a System files a Request, a Bug or Tech debt only, on a person\'s approval.',
    run: workItemCreate,
  },
  finding_decide: {
    description:
      "Decide a finding as yourself: accepted files its work item, not_now records your decision, and fixed records that it was fixed — name where in fixedIn (a commit SHA or a change request, CR-23); fixed files nothing, is allowed once, and is the one decision after an accept. Record fixed only when the person says it was fixed. A System records a person's accept or not_now only on its own proposal and must name approvedBy, and workItemId for an accept; it never records fixed. A person supplies neither approvedBy nor workItemId.",
    run: findingDecide,
  },
  work_item_propose: { description: PROPOSE_DESCRIPTION, run: workItemPropose },
  work_item_proposals: { description: PROPOSALS_DESCRIPTION, run: workItemProposals },
};

// Each tool's row in the toolset catalog (_plans/mvp-rework/11-rogo-toolsets.md, R3): the reads
// any caller may make; editor acts use the person's identity and Systems retain their own path.
// Every act here is a card in a conversation (`PERSON_CARDS`); a tool reaches one by its
// own row and the person's grants. Exhaustive per tool name.
const READ: ToolMeta = { effect: 'read', card: false, callers: 'any' };
const CARD_ACT: ToolMeta = { effect: 'act', card: true, callers: 'any' };

export const BOT_TOOL_META: Record<BotToolName, ToolMeta> = {
  runs_recent: READ,
  run_audit: READ,
  run_answer: READ,
  retro_feed: READ,
  retro_read: READ,
  work_items_list: READ,
  work_item_read: READ,
  run_ask: CARD_ACT,
  retro_run: CARD_ACT,
  retro_follow_up: CARD_ACT,
  finding_propose: CARD_ACT,
  finding_decide: CARD_ACT,
  work_item_create: CARD_ACT,
  work_item_propose: CARD_ACT,
  work_item_proposals: READ,
};

// ── the acts' cards ──

const cr = (id: string): ApprovalSubject => ({ kind: 'change_request', id });

const crOfRetrospective = async (retrospectiveId: string): Promise<ApprovalSubject> => {
  const retrospective = await getRunRetrospectiveService().get(retrospectiveId);
  if (retrospective === null) throw notFound('such retrospective');
  return cr(retrospective.changeRequestId);
};

const crOfFinding = async (findingId: string): Promise<ApprovalSubject> =>
  cr(await orHttp(() => getFindingDecisions().changeRequestOf(findingId)));

// A card is about a change request or a work item; a work item filed from a conversation names the
// change request it comes from.
const namedCr = (changeRequestId: string | undefined, tool: string): Promise<ApprovalSubject> => {
  if (changeRequestId === undefined) {
    return Promise.reject(
      new HttpError(
        422,
        'VALIDATION_FAILED',
        `From a conversation, ${tool} names the change request it comes from (changeRequestId).`,
        undefined,
        { retriable: false },
      ),
    );
  }
  return Promise.resolve(cr(changeRequestId));
};

// How much of a question or title the card shows.
const CARD_WORDS = 120;

// Each act as a conversation's card (`personAct`): the runner above, run as the person once
// they approve.
const PERSON_CARDS: Partial<Record<BotToolName, PersonAct>> = {
  run_ask: personAct({
    name: 'run_ask',
    input: BOT_TOOL_INPUTS.run_ask,
    run: runAsk,
    subjectOf: (_by, { changeRequestId }) => Promise.resolve(cr(changeRequestId)),
    describe: ({ question }) => `Ask about the run: ${truncate(question, CARD_WORDS)}`,
  }),
  retro_run: personAct({
    name: 'retro_run',
    input: BOT_TOOL_INPUTS.retro_run,
    run: retroRun,
    subjectOf: (_by, { changeRequestId }) => Promise.resolve(cr(changeRequestId)),
    describe: ({ typeId }) => `Run the ${typeId} retrospective`,
  }),
  retro_follow_up: personAct({
    name: 'retro_follow_up',
    input: BOT_TOOL_INPUTS.retro_follow_up,
    run: retroFollowUp,
    subjectOf: (_by, { retrospectiveId }) => crOfRetrospective(retrospectiveId),
    describe: ({ question }) => `Ask the retrospective: ${truncate(question, CARD_WORDS)}`,
  }),
  finding_propose: personAct({
    name: 'finding_propose',
    input: BOT_TOOL_INPUTS.finding_propose,
    run: findingPropose,
    subjectOf: (_by, { findingId }) => crOfFinding(findingId),
    describe: ({ draft }) =>
      `Propose a work item for a finding: ${truncate(draft.title ?? '', CARD_WORDS)}`,
  }),
  finding_decide: personAct({
    name: 'finding_decide',
    input: BOT_TOOL_INPUTS.finding_decide,
    run: findingDecide,
    subjectOf: (_by, { findingId }) => crOfFinding(findingId),
    describe: ({ decision }) => `Decide a finding: ${decision}`,
  }),
  work_item_create: personAct({
    name: 'work_item_create',
    input: BOT_TOOL_INPUTS.work_item_create,
    run: workItemCreate,
    subjectOf: (_by, { changeRequestId }) => namedCr(changeRequestId, 'work_item_create'),
    describe: ({ kind, title }) => `File ${kind}: ${truncate(title, CARD_WORDS)}`,
    prepare: createKept,
  }),
  work_item_propose: personAct({
    name: 'work_item_propose',
    input: BOT_TOOL_INPUTS.work_item_propose,
    run: workItemPropose,
    subjectOf: (_by, { changeRequestId }) => namedCr(changeRequestId, 'work_item_propose'),
    describe: ({ kind, title }) => `Propose ${kind}: ${truncate(title, CARD_WORDS)}`,
    prepare: proposeKept,
  }),
};

// Registers each card's approval executor — from the composition root and the integration
// harness, beside the other interfaces', never at import.
export function registerBotCardExecutors(): void {
  registerActToolExecutors(Object.values(PERSON_CARDS));
}

// Every tool, its arguments parsed by its schema before it runs.
export function botTools(): BotTool[] {
  return Object.entries(TOOLS).map(([key, tool]) => {
    const name = key as BotToolName;
    const meta = rowOf(BOT_TOOL_META, name, 'meta row');
    const card = new Map(Object.entries(PERSON_CARDS)).get(name);
    const entry = card === undefined ? tool : { ...tool, catalog: card.catalog };
    return {
      ...catalogTool(name, meta, entry, rowOf(BOT_TOOL_INPUTS, name, 'input schema')),
      name,
    };
  });
}

// The `rogo` toolset for the catalog, with the error mapping its MCP route serves with.
export function botToolset(errorOf: Toolset['errorOf']): Toolset {
  return { id: 'rogo', tools: botTools(), errorOf };
}
