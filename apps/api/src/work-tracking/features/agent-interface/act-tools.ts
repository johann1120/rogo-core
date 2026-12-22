// The work tracking agent interface's act tools (_plans/work-tracking-agent-interface.md, 3.3–3.5),
// on the mechanism every agent interface shares (`platform/features/agent-interface/act-tool.ts`),
// bound to this interface's tool names, its policy (`policy.ts`) and an acted answer that names
// the work item (`subject`). Each tool goes through the service its route calls, so the routes'
// `allowsSystems` stay as they are:
//
//   mark_done              `completeIfStillReady` alone (the guarded completion); approved,
//                          `setWorkItemStatus` Done
//   set_status             `setWorkItemStatus`         PATCH  /:id/status
//   edit_work_item         `updateWorkItem`            PUT    /:id (the full input, from a fresh read)
//   start_anyway           `startLinked` with anyway   POST   /change-requests/:crId/start
//   order_after            `put…Order`                 PUT    /change-requests/:crId/after/:afterId,
//                                                      PUT    /:id/after/:afterWorkItemId
//   remove_order           `remove…Order`              DELETE the same
//   link_change_request    `linkByHand`                POST   /:id/change-requests
//   unlink_change_request  `unlinkByHand`              POST   /:id/change-requests/unlink
//   convert_to_epic        `convertToEpic`             POST   /:id/convert-to-epic
//   work_item_delete       `deleteWorkItem`            DELETE /:id
//   work_item_duplicate    `createWorkItem` from it    POST   / (its text, lines, projects, files)
//
// Every request is about the work item (subject `work_item`; for an order between change requests,
// the later one's work item; for start_anyway, the draft's), its facts the fingerprint
// `fingerprintOf` makes for the tool (displayNumber, title, status, version, the link set with each
// change request's status, and what the tool rests on). At approve the executor reads the facts
// again and compares them (STALE when they moved, nothing done), then acts with the current
// `updatedAt` as `expectedUpdatedAt`. A service's refusal is a `failed` request carrying the code
// its route answers (`refusal`): ORDER_CYCLE, NO_SUCH_ORDER, NOT_A_DRAFT, NOT_LINKED,
// ALREADY_STARTED, OUTSIDE_CUSTOMER, OUTSIDE_ITS_REPOSITORIES, ALREADY_HAS_A_CHANGE_REQUEST,
// AFTER_CYCLE, VALIDATION_FAILED, STALE…; for a domain refusal the domain's own code (a missing
// order row is NO_SUCH_ORDER, which the route answers 404 NOT_FOUND). A refusal thrown while the
// executor gathers again is one too (`gatherRefusalOf`): the work item deleted or another
// customer's is NOT_FOUND, an order edge's change request since unlinked NOT_LINKED, its work item
// moved to another customer OUTSIDE_CUSTOMER — `failed`, nothing done.
//
// `start_anyway` is for a draft whose readiness is `ended`: called on a draft that is `ready` or
// `waits`, it is refused NOT_ENDED (`admit`) and nothing is filed. At approve, the fingerprint's
// readiness covers a draft whose predecessor came back (STALE).
//
// `mark_done` alone: the facts the policy decided on become the guarded completion's expectation
// (`completionExpectationOf`); when they moved (a link added, a line edited, a change request
// restarted) or are no work item ready to close, nothing is written and the mechanism gathers and
// decides again, once — closing alone on the new facts, or filing the request.

import {
  CR_TERMINAL_STATUSES,
  type CrStatus,
  convertToEpicInputSchema,
  EDITABLE_FIELDS,
  type EditableField,
  editWorkItemInputSchema,
  linkChangeRequestInputSchema,
  markDoneInputSchema,
  type OrderEdgeInput,
  orderAfterInputSchema,
  removeOrderInputSchema,
  schemaIssueList,
  setStatusInputSchema,
  startAnywayInputSchema,
  unlinkChangeRequestInputSchema,
  type WorkItemInput,
  type WorkItemStatus,
  workItemDeleteInputSchema,
  workItemDuplicateInputSchema,
  workItemInputSchema,
} from '@rogo/api-schemas';
import type { ZodObject } from 'zod';

import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { ApprovalRequest } from '../../../platform/core/agent-approvals/ApprovalRequests.port.js';
import {
  type ApprovalExecutor,
  approvalExecutors,
  assertFactsUnchanged,
  registerApprovalExecutor,
} from '../../../platform/core/agent-approvals/executors.js';
import {
  type ActContext,
  type ActInterface,
  type ActOutcome,
  type ActTool,
  type ActToolDefinition,
  actTool,
  type Gathered,
  type GatherRefusal,
} from '../../../platform/features/agent-interface/act-tool.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { type Actor, person, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  type ChangeRequestFacts,
  factsOf,
  fingerprintOf,
  type WorkActTargets,
  type WorkActToolName,
  type WorkItemFacts,
} from '../../core/agent-interface/facts.js';
import { getWorkItemChangeRequests } from '../../core/ports/WorkItemChangeRequests.port.js';
import { attachmentIdsOf } from '../../core/work-items/attachments.js';
import { completeIfStillReady } from '../../core/work-items/complete-guarded.js';
import { completionExpectationOf } from '../../core/work-items/completion.js';
import { convertToEpic } from '../../core/work-items/convert-to-epic.js';
import { ChainRefusedError, WorkItemNotFoundError } from '../../core/work-items/errors.js';
import { displayNumber, kindFields, kindRules } from '../../core/work-items/kinds.js';
import type { OrderEdge } from '../../core/work-items/order.js';
import {
  putChangeRequestOrder,
  putWorkItemOrder,
  removeChangeRequestOrder,
  removeWorkItemOrder,
} from '../../core/work-items/order-service.js';
import type { WorkItem } from '../../core/work-items/types.js';
import { validateWorkItem } from '../../core/work-items/validation.js';
import {
  linkByHand,
  unlinkByHand,
  workItemsOfChangeRequests,
} from '../../core/work-items/work-item-change-requests.js';
import {
  areasInProjects,
  createWorkItem,
  deleteWorkItem,
  getWorkItem,
  setWorkItemStatus,
  updateWorkItem,
} from '../../core/work-items/work-item-service.js';
import { httpErrorOf, problemsError } from '../work-items/http-errors.js';
import { workPolicyOf } from './policy.js';

const EFFECT = Viewer.rogo('whether an approved act already took effect');

// ── the binding ────────────────────────────────────────────────────────────

// What an acted answer names beside the act: the work item.
interface WorkSubjectFields {
  subject: import('@rogo/api-schemas').ApprovalSubject;
}

export type WorkActTool = ActTool<WorkActToolName, WorkItemFacts, WorkSubjectFields>;

const WORK_INTERFACE: ActInterface<WorkActToolName, WorkItemFacts, WorkSubjectFields> = {
  policyOf: workPolicyOf,
  resultOf: (subject) => ({ subject: { kind: subject.kind, id: subject.id } }),
  gatherRefusalOf,
};

function workActTool<S extends ZodObject>(
  definition: ActToolDefinition<WorkActToolName, WorkItemFacts, S>,
): WorkActTool {
  return actTool(WORK_INTERFACE, definition);
}

type WorkGathered = Gathered<WorkItemFacts>;
type WorkContext = ActContext<WorkItemFacts>;

// ── shared ─────────────────────────────────────────────────────────────────

// The request's subject, its fingerprint for the tool, and the facts the policy decides on.
function gatheredOf<T extends WorkActToolName>(
  tool: T,
  facts: WorkItemFacts,
  target: WorkActTargets[T],
): WorkGathered {
  return {
    subject: { kind: 'work_item', id: facts.id },
    facts: fingerprintOf(tool, facts, target),
    policyFacts: facts,
  };
}

// The version an approved act writes on: the one just read, which the fingerprint matched.
const versionOf = ({ gathered }: WorkContext): Date => new Date(gathered.policyFacts.updatedAt);

// The domain's own code where it names one, else the route's.
function refusalCodeOf(error: unknown, http: HttpError): string {
  if (error !== null && typeof error === 'object' && 'refusal' in error) {
    const { refusal } = error;
    if (typeof refusal === 'string' && refusal !== 'NO_WORK_ITEM') return refusal;
  }
  return http.code;
}

// A service's refusal as an act's outcome: what its route would answer (4xx), nothing done. A 5xx,
// or an error the routes do not map, is not a refusal: it is thrown, and the approval asks the
// tool's `effectOf` what happened.
function refusalOf(error: unknown): ActOutcome {
  const http = httpErrorOf(error);
  if (!(http instanceof HttpError) || http.statusCode >= 500) throw error;
  const refusal = refusalCodeOf(error, http);
  return {
    status: 'refused',
    says: http.message,
    refusal,
    output: {
      code: refusal,
      status: http.statusCode,
      ...(http.details !== undefined && { details: http.details }),
    },
  };
}

// A refusal thrown by a tool's `gather` at approve, as its route answers it (4xx); null for
// anything else, which the approval leaves unclassified.
function gatherRefusalOf(error: unknown): GatherRefusal | null {
  const http = httpErrorOf(error);
  if (!(http instanceof HttpError) || http.statusCode >= 500) return null;
  return { says: http.message, refusal: refusalCodeOf(error, http) };
}

async function refusing(act: () => Promise<ActOutcome>): Promise<ActOutcome> {
  try {
    return await act();
  } catch (error) {
    return refusalOf(error);
  }
}

// A work item as an answer names it.
function itemOut(item: WorkItem): Record<string, unknown> {
  return {
    id: item.id,
    displayNumber: displayNumber(item.kind, item.number),
    title: item.title,
    status: item.status,
    updatedAt: item.updatedAt.toISOString(),
  };
}

const STATUS_WORDS: Record<WorkItemStatus, string> = {
  todo: 'To Do',
  in_progress: 'In Progress',
  done: 'Done',
  canceled: 'Canceled',
};

// The work item the fingerprint names, for the approval page: "B-17 “Login loops”".
function named(facts: Record<string, unknown>, id?: string): string {
  const number = facts['displayNumber'];
  const title = facts['title'];
  if (typeof number !== 'string') return id === undefined ? 'the work item' : `work item ${id}`;
  return typeof title === 'string' ? `${number} “${title}”` : number;
}

// The clauses an approval page's sentence ends with, when there is something to say.
const noteClause = (note: string | null | undefined): string =>
  note == null ? '' : ` (note: ${note})`;
const coversClause = (covers: readonly string[]): string =>
  covers.length === 0 ? '' : `, covering ${covers.join(', ')}`;
const projectsClause = (ids: readonly string[]): string =>
  ids.length === 0 ? '' : `, adding ${String(ids.length)} project(s)`;

// Whether the fingerprint's link set holds a change request that may still deliver.
function hasLiveChangeRequest(facts: Record<string, unknown>): boolean {
  const links = facts['links'];
  if (!Array.isArray(links)) return false;
  return links.some((link: { status?: CrStatus | null }) => {
    const status = link.status ?? null;
    return status !== null && !CR_TERMINAL_STATUSES.has(status);
  });
}

// ── mark_done ──────────────────────────────────────────────────────────────

const markDone = workActTool({
  name: 'mark_done',
  description:
    'Mark a work item Done. Your editor asks first, then marks it Done as your approved action even when it is not ready to close. A conversation waits for its card’s approval. A System acts at once only when the item is ready to close, every change request of it completed (none failed or cancelled), every “Done when” line is covered and nothing moved since its facts were read; otherwise it files an approval request and says why.',
  input: markDoneInputSchema,
  async gather(_system, { customerId, workItemId }, viewer: Viewer) {
    return gatheredOf('mark_done', await factsOf(customerId, workItemId, viewer), null);
  },
  async act({ customerId, workItemId }, context, viewer: Viewer) {
    if (context.audit.decision === 'approval') {
      return refusing(async () => {
        const item = await setWorkItemStatus(
          customerId,
          workItemId,
          { status: 'done', cancelReason: null, duplicateOfId: null },
          versionOf(context),
          viewer,
          context.audit,
        );
        return {
          status: 'done',
          says: `${displayNumber(item.kind, item.number)} is Done.`,
          output: { workItem: itemOut(item) },
          audited: true,
        };
      });
    }
    const facts = context.gathered.policyFacts;
    const result = await completeIfStillReady(
      customerId,
      workItemId,
      completionExpectationOf(facts),
      viewer,
      context.audit,
    );
    if (result.completed) {
      return {
        status: 'done',
        says: `${facts.displayNumber} is Done: every change request of it completed and every “Done when” line is covered.`,
        output: { workItem: itemOut(result.item) },
        audited: true,
      };
    }
    const moved = result.reason === 'moved' ? result.moved : [];
    return {
      status: 'refused',
      says:
        result.reason === 'moved'
          ? `${facts.displayNumber} moved since its facts were read (${moved.join(', ')}); nothing was done.`
          : `${facts.displayNumber} is not ready to close; nothing was done.`,
      output: { reason: result.reason, moved },
      again: true,
    };
  },
  describe: ({ workItemId }, facts) => `Mark ${named(facts, workItemId)} Done.`,
});

// ── set_status ─────────────────────────────────────────────────────────────

// What a status change means for what comes after it: Done or Canceled on a work item with no
// live change request ends what its successors wait on.
function successorEffect(status: WorkItemStatus, facts: Record<string, unknown>): string {
  if (status !== 'done' && status !== 'canceled') return '';
  if (hasLiveChangeRequest(facts)) {
    return ' What comes after it still waits on its open change requests.';
  }
  return status === 'done'
    ? ' It has no live change request, so the drafts that come after it become ready, and the Dispatcher may then start them.'
    : ' It has no live change request, so the drafts that come after it become ended, and the Dispatcher may then skip them (a person starts one anyway or cancels it).';
}

const setStatus = workActTool({
  name: 'set_status',
  description:
    'Set a work item’s status: To Do, In Progress, Done, or Canceled with a reason its kind takes (`wont_do`, `duplicate` naming `duplicateOfId`, a Bug’s `cannot_reproduce`). Always asks a person first (your editor asks you before it runs); the summary says what it does to what comes after it.',
  input: setStatusInputSchema,
  async gather(_system, { customerId, workItemId, status }, viewer: Viewer) {
    return gatheredOf('set_status', await factsOf(customerId, workItemId, viewer), { status });
  },
  act: ({ customerId, workItemId, status, cancelReason, duplicateOfId }, context, viewer: Viewer) =>
    refusing(async () => {
      const item = await setWorkItemStatus(
        customerId,
        workItemId,
        { status, cancelReason: cancelReason ?? null, duplicateOfId: duplicateOfId ?? null },
        versionOf(context),
        viewer,
        context.audit,
      );
      return {
        status: 'done',
        says: `${displayNumber(item.kind, item.number)} is ${STATUS_WORDS[item.status]}.`,
        output: { workItem: itemOut(item) },
        audited: true,
      };
    }),
  describe: ({ workItemId, status, cancelReason }, facts) => {
    const why = status === 'canceled' && cancelReason != null ? ` (${cancelReason})` : '';
    const what = named(facts, workItemId);
    // eslint-disable-next-line security/detect-object-injection -- `status` is a WorkItemStatus, the table's own keys
    return `Set ${what} to ${STATUS_WORDS[status]}${why}.${successorEffect(status, facts)}`;
  },
});

// ── edit_work_item ─────────────────────────────────────────────────────────

// The fields of the kind an edit may write: the kind's fields (`kindFields`) but the settled ones,
// which an edit leaves alone.
function editableOf(item: WorkItem): Set<string> {
  const settled = new Set(kindRules(item.kind).settled.map((field) => field.field));
  const projects = kindRules(item.kind).projects === 'none' ? [] : ['projectIds'];
  return new Set([...kindFields(item.kind), ...projects].filter((field) => !settled.has(field)));
}

type EditArgs = ReturnType<typeof editWorkItemInputSchema.parse>;

// The fields an edit names, in the order a form shows them.
const namedFields = (args: EditArgs): EditableField[] =>
  // eslint-disable-next-line security/detect-object-injection -- `field` is one of EDITABLE_FIELDS
  EDITABLE_FIELDS.filter((field) => args[field] !== undefined);

// The full input an edit saves: the work item as it is now, with the named fields applied and its
// status pinned; its files left as they are (`attachmentIds` absent). Its kind and client stay.
function editedInput(item: WorkItem, args: EditArgs): WorkItemInput {
  const own = editableOf(item);
  const outside = namedFields(args).filter((field) => !own.has(field));
  if (outside.length > 0) {
    throw problemsError(
      outside.map((field) => ({
        field,
        message: `${kindRules(item.kind).noun} has no ${field}.`,
      })),
    );
  }
  // eslint-disable-next-line security/detect-object-injection -- `field` is one of EDITABLE_FIELDS
  const edits = Object.fromEntries(namedFields(args).map((field) => [field, args[field]]));
  // Its files stay as they are: an explicit `attachmentIds` is a full replace.
  const current: Record<string, unknown> = { ...item };
  delete current['attachmentIds'];
  const parsed = workItemInputSchema.safeParse({
    ...current,
    ...edits,
    status: item.status,
    cancelReason: item.cancelReason,
    duplicateOfId: item.duplicateOfId,
  });
  if (!parsed.success) {
    throw problemsError(
      schemaIssueList(parsed.error, { root: '' }).map(({ path, message }) => ({
        field: path,
        message,
      })),
    );
  }
  const problems = validateWorkItem(parsed.data, kindRules(item.kind), item.id);
  if (problems.length > 0) throw problemsError(problems);
  return parsed.data;
}

const editWorkItem = workActTool({
  name: 'edit_work_item',
  description:
    'Change a work item’s words: its title, description, “Done when” (`acceptanceCriteria`, one line each), its proposed approach (`guidance`, a Request’s, a Bug’s or Tech debt’s: the steps design follows unless the code says otherwise) and its kind’s own text (an Initiative’s `successMeasure`; an Epic’s `outOfScope`; a Request’s `why`; a Bug’s `expected`, `steps`, `environment`, `evidence`, `proposedFix`; Tech debt’s `cost`, `proposedFix`, `foundIn`). `projectIds` files it under other projects: the full list (one, or an Epic’s several); functional areas outside them are removed. Only the fields named change; its status, kind and files stay. Always asks a person first (your editor asks you before it runs).',
  input: editWorkItemInputSchema,
  async gather(_system, { customerId, workItemId }, viewer: Viewer) {
    return gatheredOf('edit_work_item', await factsOf(customerId, workItemId, viewer), null);
  },
  act: (args, context, viewer: Viewer) =>
    refusing(async () => {
      const { workItem: item } = await getWorkItem(args.customerId, args.workItemId, viewer);
      const input = editedInput(item, args);
      const functionalAreas =
        args.projectIds === undefined
          ? input.functionalAreas
          : await areasInProjects(input.functionalAreas, input.projectIds, viewer);
      const removed = input.functionalAreas.length - functionalAreas.length;
      const dropped =
        removed > 0
          ? ` ${String(removed)} functional area(s) outside its projects were removed.`
          : '';
      const updated = await updateWorkItem(
        item.id,
        { ...input, functionalAreas },
        versionOf(context),
        viewer,
        context.audit,
      );
      return {
        status: 'done',
        says: `${displayNumber(updated.kind, updated.number)} was edited: ${namedFields(args).join(', ')}.${dropped}`,
        output: { workItem: itemOut(updated), fields: namedFields(args) },
        audited: true,
      };
    }),
  describe: (args, facts) =>
    `Edit ${named(facts, args.workItemId)}: ${namedFields(args).join(', ')}.`,
});

// ── start_anyway ───────────────────────────────────────────────────────────

// The work item of a change request, the customer's — as the start route finds it: another
// customer's, or none, is not found.
async function ownerOf(
  customerId: string,
  changeRequestId: string,
  viewer: Viewer,
): Promise<string> {
  const owners = await workItemsOfChangeRequests([changeRequestId], viewer);
  const owner = owners.get(changeRequestId);
  if (owner?.customerId !== customerId) throw new WorkItemNotFoundError(changeRequestId);
  return owner.id;
}

// A draft start_anyway is not for: nothing it comes after failed or was cancelled.
function notEnded(cr: ChangeRequestFacts): HttpError {
  const now =
    cr.readiness.kind === 'ready'
      ? `${cr.displayNumber} is ready: its turn has come, so the Dispatcher starts it, or start it now with the change request interface’s \`start_ready_draft\`.`
      : `${cr.displayNumber} waits on what it comes after, which is still open: it starts when that completes.`;
  return new HttpError(
    409,
    'NOT_ENDED',
    `Nothing ${cr.displayNumber} comes after failed or was cancelled, and start_anyway is only for a draft held by one that did. ${now}`,
    { readiness: cr.readiness },
    { retriable: false },
  );
}

const startAnyway = workActTool({
  name: 'start_anyway',
  description:
    'Start a linked draft anyway, as the pane’s Start anyway: past a predecessor that failed or was cancelled (its readiness `ended`), and past an overlap warning. A draft that is ready or waits is refused NOT_ENDED: a ready one starts on its turn (the Dispatcher), or with the change request interface’s `start_ready_draft`. Always asks a person first (your editor asks you before it runs).',
  input: startAnywayInputSchema,
  async gather(_system, { customerId, changeRequestId }, viewer: Viewer) {
    const facts = await factsOf(
      customerId,
      await ownerOf(customerId, changeRequestId, viewer),
      viewer,
    );
    return gatheredOf('start_anyway', facts, { changeRequestId });
  },
  admit: ({ changeRequestId }, { policyFacts }) => {
    const cr = policyFacts.changeRequests.find((c) => c.id === changeRequestId);
    // A started one is the start's own refusal (ALREADY_STARTED).
    if (cr === undefined || cr.started || cr.readiness.kind === 'ended') return;
    throw notEnded(cr);
  },
  act: ({ changeRequestId }, context, viewer: Viewer) =>
    refusing(async () => {
      const started = await getWorkItemChangeRequests().startLinked(
        changeRequestId,
        {
          by: context.by,
          anyway: true,
          audit: context.audit,
        },
        viewer,
      );
      const cr = context.gathered.policyFacts.changeRequests.find((c) => c.id === changeRequestId);
      return {
        status: 'done',
        says: `${cr?.displayNumber ?? changeRequestId} started anyway.`,
        output: started,
        audited: true,
      };
    }),
  // An interrupted start: it took effect when the draft is claimed.
  async effectOf({ changeRequestId }) {
    const [summary] = await getChangeRequestGateway().summaries([changeRequestId], EFFECT);
    if (summary !== undefined && (summary.status !== 'draft' || summary.startedBy !== null)) {
      return { status: 'done', output: { changeRequestId, status: summary.status } };
    }
    return { status: 'not_done' };
  },
  describe: ({ changeRequestId }, facts) =>
    `Start change request ${changeRequestId} of ${named(facts)} anyway: past the predecessor that ended, and past an overlap warning if the start admission raises one.`,
});

// ── order_after / remove_order ─────────────────────────────────────────────

const edgeOf = (edge: OrderEdgeInput): OrderEdge => ({ ...edge });

// The work item an edge is about: the later work item, or the later change request's.
async function edgeSubjectOf(customerId: string, edge: OrderEdge, viewer: Viewer): Promise<string> {
  if (edge.kind === 'work_item') return edge.workItemId;
  const owners = await workItemsOfChangeRequests([edge.changeRequestId], viewer);
  const owner = owners.get(edge.changeRequestId);
  if (owner === undefined) {
    throw new ChainRefusedError(
      'NOT_LINKED',
      `Change request ${edge.changeRequestId} has no work item: link it to one first.`,
    );
  }
  if (owner.customerId !== customerId) {
    throw new ChainRefusedError(
      'OUTSIDE_CUSTOMER',
      `Change request ${edge.changeRequestId} belongs to another customer.`,
    );
  }
  return owner.id;
}

function edgeWords(edge: OrderEdge): string {
  return edge.kind === 'change_request'
    ? `change request ${edge.changeRequestId} comes after change request ${edge.afterId}`
    : `work item ${edge.workItemId} comes after work item ${edge.afterWorkItemId}`;
}

const orderAfter = workActTool({
  name: 'order_after',
  description:
    'Put a comes-after edge: a change request after a change request of the same customer (the later one a draft with a work item), or a work item after a work item, with an optional note to the later one. A cycle is refused. Always asks a person first (your editor asks you before it runs).',
  input: orderAfterInputSchema,
  async gather(_system, { customerId, edge }, viewer: Viewer) {
    const target = edgeOf(edge);
    const facts = await factsOf(
      customerId,
      await edgeSubjectOf(customerId, target, viewer),
      viewer,
    );
    return gatheredOf('order_after', facts, { edge: target });
  },
  act: ({ customerId, edge, note }, context, viewer: Viewer) =>
    refusing(async () => {
      const row =
        edge.kind === 'change_request'
          ? await putChangeRequestOrder(
              customerId,
              edge.changeRequestId,
              edge.afterId,
              note ?? null,
              context.by,
              viewer,
              context.audit,
            )
          : await putWorkItemOrder(
              customerId,
              edge.workItemId,
              edge.afterWorkItemId,
              note ?? null,
              context.by,
              viewer,
              context.audit,
            );
      return {
        status: 'done',
        says: `Done: ${edgeWords(edgeOf(edge))}.`,
        output: { edge, note: row.note },
        audited: true,
      };
    }),
  describe: ({ edge, note }, facts) =>
    `In ${named(facts)}'s chain: ${edgeWords(edgeOf(edge))}${noteClause(note)}.`,
});

const removeOrder = workActTool({
  name: 'remove_order',
  description:
    'Remove a comes-after edge between two change requests (the later one a draft) or two work items. Always asks a person first (your editor asks you before it runs).',
  input: removeOrderInputSchema,
  async gather(_system, { customerId, edge }, viewer: Viewer) {
    const target = edgeOf(edge);
    const facts = await factsOf(
      customerId,
      await edgeSubjectOf(customerId, target, viewer),
      viewer,
    );
    return gatheredOf('remove_order', facts, { edge: target });
  },
  act: ({ customerId, edge }, context, viewer: Viewer) =>
    refusing(async () => {
      await (edge.kind === 'change_request'
        ? removeChangeRequestOrder(
            customerId,
            edge.changeRequestId,
            edge.afterId,
            viewer,
            context.audit,
          )
        : removeWorkItemOrder(
            customerId,
            edge.workItemId,
            edge.afterWorkItemId,
            viewer,
            context.audit,
          ));
      return {
        status: 'done',
        says: `Removed: ${edgeWords(edgeOf(edge))}.`,
        output: { edge },
        audited: true,
      };
    }),
  describe: ({ edge }, facts) => `In ${named(facts)}'s chain, remove: ${edgeWords(edgeOf(edge))}.`,
});

// ── link_change_request / unlink_change_request ────────────────────────────

const linkChangeRequest = workActTool({
  name: 'link_change_request',
  description:
    'Link a change request to a work item by hand, naming the “Done when” lines it delivers (`covers`: `DW1`…) and, on an Epic, what it comes after (`after`; left out, the default). Refused when the change request is outside the repositories of the work item’s product, belongs to another work item, or a Request, Bug or Tech debt already has a live one. Always asks a person first (your editor asks you before it runs).',
  input: linkChangeRequestInputSchema,
  async gather(_system, { customerId, workItemId, changeRequestId }, viewer: Viewer) {
    const facts = await factsOf(customerId, workItemId, viewer);
    return gatheredOf('link_change_request', facts, { changeRequestId });
  },
  act: ({ customerId, workItemId, changeRequestId, covers, after }, context, viewer: Viewer) =>
    refusing(async () => {
      const view = await linkByHand(
        customerId,
        workItemId,
        { changeRequestId, covers, after, expectedUpdatedAt: versionOf(context) },
        viewer,
        context.audit,
      );
      return {
        status: 'done',
        says: `Change request ${changeRequestId} is linked to ${context.gathered.policyFacts.displayNumber}.`,
        output: {
          workItemId,
          changeRequestIds: view.changeRequests.map((entry) => entry.summary.id),
        },
        audited: true,
      };
    }),
  describe: ({ changeRequestId, covers }, facts) =>
    `Link change request ${changeRequestId} to ${named(facts)}${coversClause(covers)}.`,
});

const unlinkChangeRequest = workActTool({
  name: 'unlink_change_request',
  description:
    'Unlink a change request linked to a work item by hand. Refused when it is not linked, an intake linked it, or other change requests come after it. Always asks a person first (your editor asks you before it runs).',
  input: unlinkChangeRequestInputSchema,
  async gather(_system, { customerId, workItemId, changeRequestId }, viewer: Viewer) {
    const facts = await factsOf(customerId, workItemId, viewer);
    return gatheredOf('unlink_change_request', facts, { changeRequestId });
  },
  act: ({ customerId, workItemId, changeRequestId }, context, viewer: Viewer) =>
    refusing(async () => {
      const view = await unlinkByHand(
        customerId,
        workItemId,
        changeRequestId,
        viewer,
        context.audit,
      );
      return {
        status: 'done',
        says: `Change request ${changeRequestId} is unlinked from ${context.gathered.policyFacts.displayNumber}.`,
        output: {
          workItemId,
          changeRequestIds: view.changeRequests.map((entry) => entry.summary.id),
        },
        audited: true,
      };
    }),
  describe: ({ changeRequestId }, facts) =>
    `Unlink change request ${changeRequestId} from ${named(facts)}.`,
});

// ── convert_to_epic ────────────────────────────────────────────────────────

const convertToEpicTool = workActTool({
  name: 'convert_to_epic',
  description:
    'Make a Request, a Bug or Tech debt an Epic (its own text moves into the description), adding projects of the customer. Refused when it has a live change request or is closed. Always asks a person first (your editor asks you before it runs).',
  input: convertToEpicInputSchema,
  async gather(_system, { customerId, workItemId }, viewer: Viewer) {
    return gatheredOf('convert_to_epic', await factsOf(customerId, workItemId, viewer), null);
  },
  act: ({ customerId, workItemId, addProjectIds }, context, viewer: Viewer) =>
    refusing(async () => {
      const epic = await convertToEpic(
        customerId,
        workItemId,
        addProjectIds,
        versionOf(context),
        viewer,
        context.audit,
      );
      return {
        status: 'done',
        says: `${context.gathered.policyFacts.displayNumber} is now ${displayNumber(epic.kind, epic.number)}, an Epic.`,
        output: { workItem: itemOut(epic) },
        audited: true,
      };
    }),
  describe: ({ workItemId, addProjectIds }, facts) =>
    `Make ${named(facts, workItemId)} an Epic${projectsClause(addProjectIds)}.`,
});

// ── work_item_delete / work_item_duplicate ─────────────────────────────────
// (_plans/intake-reruns-and-ask-about-intake.md, 5.3)

const workItemDelete = workActTool({
  name: 'work_item_delete',
  description:
    'Delete a work item, as its page’s “Delete…”: it and its links go. Refused while it has a live change request (HAS_CHANGE_REQUESTS): cancel it instead with `set_status`. Always asks a person first (your editor asks you before it runs).',
  input: workItemDeleteInputSchema,
  async gather(_system, { customerId, workItemId }, viewer: Viewer) {
    return gatheredOf('work_item_delete', await factsOf(customerId, workItemId, viewer), null);
  },
  act: ({ customerId, workItemId }, context, viewer: Viewer) =>
    refusing(async () => {
      await deleteWorkItem(customerId, workItemId, viewer);
      return {
        status: 'done',
        says: `${context.gathered.policyFacts.displayNumber} is deleted.`,
        output: { workItemId },
      };
    }),
  // An interrupted delete: it took effect when the work item is gone.
  async effectOf({ customerId, workItemId }) {
    try {
      await getWorkItem(customerId, workItemId, EFFECT);
      return { status: 'not_done' };
    } catch (error) {
      if (error instanceof WorkItemNotFoundError) return { status: 'done', output: { workItemId } };
      throw error;
    }
  },
  describe: ({ workItemId }, facts) => `Delete ${named(facts, workItemId)}.`,
});

type DuplicateArgs = ReturnType<typeof workItemDuplicateInputSchema.parse>;

// The work item a duplicate creates: the source as it is now — its kind, client, text, "Done when"
// lines, reporter, projects, functional areas and files — To Do, with the named edits applied. Its
// status, cancel reason and duplicate link are not copied.
async function duplicateInput(item: WorkItem, args: DuplicateArgs): Promise<WorkItemInput> {
  const edits = args.edits ?? {};
  const outside = Object.entries(edits)
    .filter(([field, value]) => value !== undefined && !editableOf(item).has(field))
    .map(([field]) => field);
  if (outside.length > 0) {
    throw problemsError(
      outside.map((field) => ({
        field,
        message: `${kindRules(item.kind).noun} has no ${field}.`,
      })),
    );
  }
  // The row's own keys (id, number, who and when) are not input fields: the parse drops them.
  const parsed = workItemInputSchema.safeParse({
    ...item,
    ...Object.fromEntries(Object.entries(edits).filter(([, value]) => value !== undefined)),
    status: 'todo',
    cancelReason: null,
    duplicateOfId: null,
    attachmentIds: await attachmentIdsOf(item.id),
  });
  if (!parsed.success) {
    throw problemsError(
      schemaIssueList(parsed.error, { root: '' }).map(({ path, message }) => ({
        field: path,
        message,
      })),
    );
  }
  return parsed.data;
}

// Who a duplicate is created by: the System, or the person behind the model.
const creatorOf = (by: ToolCaller): Actor => (by.kind === 'system' ? by : person(by.sub));

const workItemDuplicate = workActTool({
  name: 'work_item_duplicate',
  description:
    'Make a new work item from an existing one — “re-create it” in one act: its kind, text, “Done when” lines, projects, functional areas and attached files, To Do, with the fields `edits` names changed (the same fields `edit_work_item` takes). The original is left as it is (cancel it with `set_status`, or delete it with `work_item_delete`). Always asks a person first (your editor asks you before it runs).',
  input: workItemDuplicateInputSchema,
  async gather(_system, { customerId, workItemId }, viewer: Viewer) {
    return gatheredOf('work_item_duplicate', await factsOf(customerId, workItemId, viewer), null);
  },
  act: (args, context, viewer: Viewer) =>
    refusing(async () => {
      const { workItem: item } = await getWorkItem(args.customerId, args.workItemId, viewer);
      const created = await createWorkItem(
        await duplicateInput(item, args),
        creatorOf(context.by),
        viewer,
      );
      return {
        status: 'done',
        says: `${displayNumber(created.kind, created.number)} is made from ${context.gathered.policyFacts.displayNumber}.`,
        output: { workItem: itemOut(created), from: args.workItemId },
      };
    }),
  describe: ({ workItemId, edits }, facts) => {
    const changed = Object.keys(edits ?? {});
    const changing = changed.length === 0 ? '' : `, changing ${changed.join(', ')}`;
    return `Make a new work item from ${named(facts, workItemId)}${changing}.`;
  },
});

// ── the table ──────────────────────────────────────────────────────────────

// Every act tool, by name.
export const WORK_ACT_TOOLS = {
  mark_done: markDone,
  set_status: setStatus,
  edit_work_item: editWorkItem,
  start_anyway: startAnyway,
  order_after: orderAfter,
  remove_order: removeOrder,
  link_change_request: linkChangeRequest,
  unlink_change_request: unlinkChangeRequest,
  convert_to_epic: convertToEpicTool,
  work_item_delete: workItemDelete,
  work_item_duplicate: workItemDuplicate,
} as const satisfies Record<WorkActToolName, WorkActTool>;

export interface WorkActExecutorEntry {
  readonly tool: WorkActToolName;
  readonly executor: ApprovalExecutor;
}

// One entry per act tool.
const WORK_ACT_EXECUTORS: readonly WorkActExecutorEntry[] = Object.values(WORK_ACT_TOOLS).map(
  (tool) => ({ tool: tool.name, executor: tool.executor }),
);

// The work item's facts now, after its fingerprint is compared with the one the request was made
// on (`assertFactsUnchanged`: every key recorded, by canonical JSON; `ApprovalStaleError` when any
// differs, and nothing is done). The customer is the one the request recorded. Each tool's executor
// makes the same compare through the shared mechanism (it gathers the facts again from the stored
// arguments and compares `fingerprintOf` of them); this is the compare on its own, for a caller
// holding a request.
export async function assertWorkFactsUnchanged<T extends WorkActToolName>(
  request: Pick<ApprovalRequest, 'subject' | 'facts'>,
  tool: T,
  target: WorkActTargets[T],
  viewer: Viewer,
): Promise<WorkItemFacts> {
  if (request.subject.kind !== 'work_item') {
    throw new TypeError(`A ${tool} request is about a work item, not a ${request.subject.kind}.`);
  }
  const customerId = request.facts['customerId'];
  if (typeof customerId !== 'string') {
    throw new TypeError(`The ${tool} request recorded no customer.`);
  }
  const now = await factsOf(customerId, request.subject.id, viewer);
  assertFactsUnchanged(request.facts, fingerprintOf(tool, now, target));
  return now;
}

// Registers each act tool's executor on the process's registry (by default every act tool's) —
// from the composition root and the integration harness, beside the change request interface's
// `registerActExecutors`, never at import (the harness clears the registry between specs). An
// entry whose own executor is already registered is skipped; another executor under its name
// throws, as the registry does (a name the change request interface already uses among them).
export function registerWorkActExecutors(
  entries: readonly WorkActExecutorEntry[] = WORK_ACT_EXECUTORS,
): void {
  const registry = approvalExecutors();
  for (const { tool, executor } of entries) {
    if (registry.get(tool) === executor) continue;
    registerApprovalExecutor(tool, executor);
  }
}
