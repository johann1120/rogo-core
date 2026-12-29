// The work tracking agent interface's read tools (_plans/work-tracking-agent-interface.md, 2.4):
// one function per tool, each a thin call to what its route or the Dashboard reads — the work
// item facts (`core/agent-interface/facts.ts`, one batched read per customer), the list and the
// by-number read, the order view (`orderOf`), the proposal a work item was filed from, and the
// work item form's "Already in the list?" aid. Nothing here changes state, and nothing here
// decides readiness, ready to close or the uncovered lines: they are read from the facts
// (`rule.readiness-decided-once`). Every result is written for a model: a `says` sentence plus
// ids and display numbers, and every work item and change request in it names its next action —
// a tool here (`rogo-work`), a tool of the change request interface (`rogo-cr`, for a change
// request's run; never duplicated here), or nothing, it is moving.

import {
  type AttachedFile,
  aidDraftSchema,
  type BlockedDraft,
  type CrStatus,
  type EndedPredecessorExplained,
  type ExplainWorkItemResult,
  type explainWorkItemInputSchema,
  type ListWorkItemsResult,
  type listWorkItemsInputSchema,
  type ReadyToCloseResult,
  type readyToCloseInputSchema,
  type SimilarWorkResult,
  type StaleWorkResult,
  type similarWorkInputSchema,
  type staleWorkInputSchema,
  type WhatsBlockedResult,
  type WorkChainLink,
  type WorkChainResult,
  type WorkChangeRequestRef,
  type WorkItemCrCounts,
  type WorkItemCrEntry,
  type WorkItemRef,
  type WorkItemStatus,
  type whatsBlockedInputSchema,
  type workChainInputSchema,
  workItemOriginSchema,
} from '@rogo/api-schemas';
import { countOf, listOf } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { SystemActor, ToolCaller } from '../../../shared/core/domain/actor.js';
import {
  type ChangeRequestFacts,
  factsOf,
  type WorkItemFacts,
  workFactsOf,
} from '../../core/agent-interface/facts.js';
import {
  aidDraftOf,
  clientOfCustomer,
  idOf,
  initiativeIdOf,
  listRead,
  type Names,
  namesOf,
} from '../../core/agent-interface/reads.js';
import { endedByOf, namesWanted } from '../../core/agent-interface/work-status.js';
import {
  crNext,
  isDraft,
  itemNext,
  STATUS_WORDS,
  staleNext,
  work,
} from '../../core/next-actions/work-next-action.js';
import { type AttachmentOwner, getAttachments } from '../../core/ports/Attachments.port.js';
import { getWorkItemProposals } from '../../core/ports/WorkItemProposals.port.js';
import { getWorkItemReader } from '../../core/ports/WorkItemReader.port.js';
import { getWorkStatus } from '../../core/ports/WorkStatus.port.js';
import { similarWork } from '../../core/work-items/aids/similar-work.js';
import { WorkItemNotFoundError } from '../../core/work-items/errors.js';
import { displayNumber } from '../../core/work-items/kinds.js';
import { orderOf, type WorkItemOrderEntryView } from '../../core/work-items/order-service.js';
import { wireProposal } from '../work-items/proposals.routes.js';

// The one caller: Rogo's operations System, of no customer.
export type OperationsSystem = SystemActor & { customerId: null };

function quoted(lines: readonly { text: string }[]): string {
  return lines.map((line) => `“${line.text}”`).join('; ');
}

// ── shapes ──────────────────────────────────────────────────────────────────

// A work item as a result names it, from its facts or a link's work item.
function refOf(item: WorkItemRef): WorkItemRef {
  return {
    id: item.id,
    kind: item.kind,
    number: item.number,
    displayNumber: item.displayNumber,
    title: item.title,
    status: item.status,
  };
}

function sourceRef(item: {
  id: string;
  kind: WorkItemRef['kind'];
  number: number;
  title: string;
  status: WorkItemStatus;
}): WorkItemRef {
  return {
    id: item.id,
    kind: item.kind,
    number: item.number,
    displayNumber: displayNumber(item.kind, item.number),
    title: item.title,
    status: item.status,
  };
}

function countsOf(item: WorkItemFacts): WorkItemCrCounts {
  const byStatus: Partial<Record<CrStatus, number>> = {};
  for (const c of item.changeRequests) byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
  return { total: item.changeRequests.length, byStatus };
}

// "2 change requests: 1 completed, 1 design"; "no change request".
function countsWords(counts: WorkItemCrCounts): string {
  if (counts.total === 0) return 'no change request';
  const parts = Object.entries(counts.byStatus).map(([status, n]) => `${String(n)} ${status}`);
  return `${countOf(counts.total, 'change request')} (${parts.join(', ')})`;
}

async function namesFor(
  customerId: string,
  items: readonly WorkItemFacts[],
  viewer: Viewer,
  alsoItems: readonly string[] = [],
): Promise<Names> {
  const wanted = namesWanted(items);
  return namesOf(customerId, wanted.crs, [...wanted.items, ...alsoItems], viewer);
}

function afterRef(id: string, names: Names): WorkChangeRequestRef[] {
  const summary = names.changeRequests.get(id);
  if (summary === undefined) return [];
  const owner = names.workItemOfChangeRequest.get(id);
  return [
    {
      id,
      displayNumber: summary.displayNumber,
      status: summary.status,
      workItem: owner === undefined ? null : refOf(owner),
    },
  ];
}

function endedExplained(c: ChangeRequestFacts, names: Names): EndedPredecessorExplained[] {
  return endedByOf(c, names).map(({ predecessor: p, title, workItem }) => {
    if (p.kind === 'change_request') {
      const of = workItem === null ? '' : ` of ${workItem.displayNumber}`;
      return {
        predecessor: p,
        title,
        workItem,
        says: `${p.displayNumber}${of} (${title === '' ? 'no title' : title}) ${p.status} at ${p.endedAt}; ${c.displayNumber} comes after it.`,
      };
    }
    return {
      predecessor: p,
      title,
      workItem,
      says: `${p.displayNumber} (${title === '' ? 'no title' : title}) was canceled with no change request; ${c.displayNumber}'s work item comes after it.`,
    };
  });
}

function readinessWords(c: ChangeRequestFacts): string {
  if (!isDraft(c)) return '';
  const { readiness } = c;
  if (readiness.kind === 'ready') return ' Its turn has come.';
  if (readiness.kind === 'waits') {
    return ` It waits on ${listOf(readiness.on.map((p) => p.displayNumber))}.`;
  }
  const ended = readiness.by.map((p) => `${p.displayNumber} ${p.status}`);
  return ` It cannot start: ${listOf(ended)}.`;
}

function crEntry(c: ChangeRequestFacts, item: WorkItemFacts, names: Names): WorkItemCrEntry {
  const number =
    names.changeRequests.get(c.id)?.number ?? Number(c.displayNumber.replace(/^\D+/u, ''));
  const wave = c.wave === null ? '' : ` in wave ${String(c.wave)}`;
  const moves = c.planMoved.map((m) => `version ${String(m.version)} ${m.what}`);
  const moved =
    moves.length === 0 ? '' : ` Its Epic's plan changed it after it started: ${moves.join('; ')}.`;
  const state = c.state === null ? '' : `, ${c.state}`;
  return {
    id: c.id,
    number,
    displayNumber: c.displayNumber,
    title: c.title,
    repositoryId: c.repositoryId,
    repositoryName: c.repositoryName,
    status: c.status,
    state: c.state,
    position: c.position,
    wave: c.wave,
    covers: c.covers.map((line) => ({ ...line })),
    after: c.after.flatMap((id) => afterRef(id, names)),
    readiness: c.readiness,
    endedBy: endedExplained(c, names),
    planMoved: c.planMoved.map((m) => ({ ...m })),
    prUrl: c.prUrl,
    updatedAt: c.updatedAt,
    says: `${c.displayNumber} ${c.title} (${c.repositoryName})${wave} is ${c.status}${state}.${readinessWords(c)}${moved}`,
    nextAction: crNext(c, item),
  };
}

function itemWords(item: WorkItemFacts): string {
  const close = item.readyToClose ? ' It is ready to close.' : '';
  return `${item.displayNumber} ${item.title} is ${STATUS_WORDS[item.status]} with ${countsWords(countsOf(item))}.${close}`;
}

const planMovedStarted = (item: WorkItemFacts): boolean =>
  item.changeRequests.some((c) => c.started && c.planMoved.length > 0);

// ── list_work_items ─────────────────────────────────────────────────────────

export async function listWorkItems(
  _caller: ToolCaller,
  { customerId, kind, status, text, limit }: z.infer<typeof listWorkItemsInputSchema>,
  viewer: Viewer,
): Promise<ListWorkItemsResult> {
  await clientOfCustomer(customerId);
  const read = await listRead(
    customerId,
    {
      ...(kind !== undefined && { kinds: kind }),
      ...(status !== undefined && { statuses: status }),
      ...(text !== undefined && { text }),
      limit,
    },
    viewer,
  );
  const workItems = read.items.map((item) => ({
    ...refOf(item),
    changeRequests: countsOf(item),
    says: itemWords(item),
    nextAction: itemNext(item),
  }));
  const truncated = read.total > workItems.length;
  const shown = truncated ? ` (showing ${String(workItems.length)})` : '';
  return {
    says: `${countOf(read.total, 'work item')} ${read.total === 1 ? 'matches' : 'match'}${shown}.`,
    customerId,
    workItems,
    total: read.total,
    truncated,
  };
}

// ── explain_work_item ───────────────────────────────────────────────────────

function explainWords(
  item: WorkItemFacts,
  entries: readonly WorkItemCrEntry[],
  origin: ExplainWorkItemResult['proposal'],
): string {
  const parts = [itemWords(item)];
  if (entries.length > 0) parts.push(entries.map((e) => e.says).join(' '));
  if (item.uncovered.length > 0) {
    parts.push(
      `No change request that may still deliver covers ${countOf(item.uncovered.length, '“Done when” line')}: ${quoted(item.uncovered)}.`,
    );
  }
  if (planMovedStarted(item)) parts.push('Its plan changed a change request that already started.');
  if (origin !== null) {
    const by = origin.decidedBy === null ? '' : `, accepted by ${origin.decidedBy}`;
    const proposer = origin.proposer.kind === 'person' ? origin.proposer.sub : origin.proposer.name;
    parts.push(`It was filed from ${proposer}'s proposal ${origin.key}${by}.`);
  }
  return parts.join(' ');
}

export async function attachedFilesOf(owner: AttachmentOwner): Promise<AttachedFile[]> {
  const files = await getAttachments().ofOwner(owner);
  return files.map(({ id, filename, contentType, bytes }) => ({
    id,
    filename,
    contentType,
    bytes,
  }));
}

export async function explainWorkItem(
  _caller: ToolCaller,
  { customerId, id, number }: z.infer<typeof explainWorkItemInputSchema>,
  viewer: Viewer,
): Promise<ExplainWorkItemResult> {
  await clientOfCustomer(customerId);
  const workItemId = await idOf(customerId, { id, number }, viewer);
  const item = await factsOf(customerId, workItemId, viewer);
  const words = await getWorkItemReader().get(customerId, workItemId, viewer);
  if (words === null) throw new WorkItemNotFoundError(workItemId);
  const initiativeId = await initiativeIdOf(customerId, workItemId, viewer);
  const names = await namesFor(
    customerId,
    [item],
    viewer,
    initiativeId === null ? [] : [initiativeId],
  );
  const listedProposal = await getWorkItemProposals().ofWorkItem(customerId, workItemId, viewer);
  const proposal =
    listedProposal === null ? null : workItemOriginSchema.parse(wireProposal(listedProposal));
  const initiative = initiativeId === null ? undefined : names.workItems.get(initiativeId);
  const changeRequests = item.changeRequests.map((c) => crEntry(c, item, names));
  return {
    says: explainWords(item, changeRequests, proposal),
    customerId,
    workItem: refOf(item),
    initiative: initiative === undefined ? null : sourceRef(initiative),
    sections: words.sections,
    settled: words.settled,
    guidance: words.guidance,
    files: await attachedFilesOf({ kind: 'work_item', id: workItemId }),
    changeRequests,
    doneWhen: item.doneWhen.map((line) => ({ ...line })),
    uncovered: item.uncovered.map((line) => ({ ...line })),
    readyToClose: item.readyToClose,
    planMovedStarted: planMovedStarted(item),
    proposal,
    nextAction: itemNext(item),
  };
}

// ── work_chain ──────────────────────────────────────────────────────────────

function chainLink(
  entry: WorkItemOrderEntryView,
  facts: ReadonlyMap<string, WorkItemFacts>,
  says: (ref: WorkItemRef) => string,
): WorkChainLink {
  const ref = sourceRef(entry.workItem);
  const other = facts.get(ref.id);
  const counts = other === undefined ? { total: 0, byStatus: {} } : countsOf(other);
  const note = entry.row.note === null ? '' : ` Note: ${entry.row.note}`;
  return {
    workItem: ref,
    note: entry.row.note,
    changeRequests: counts,
    says: `${says(ref)} ${ref.displayNumber} ${ref.title} is ${STATUS_WORDS[ref.status]} with ${countsWords(counts)}.${note}`,
  };
}

export async function workChain(
  _caller: ToolCaller,
  { customerId, id, number }: z.infer<typeof workChainInputSchema>,
  viewer: Viewer,
): Promise<WorkChainResult> {
  await clientOfCustomer(customerId);
  const workItemId = await idOf(customerId, { id, number }, viewer);
  const order = await orderOf(customerId, workItemId, viewer);
  const neighbours = [...order.comesAfter, ...order.comesBefore].map((e) => e.workItem.id);
  const read = await workFactsOf(customerId, viewer, [workItemId, ...neighbours]);
  const facts = new Map(read.map((f) => [f.id, f]));
  const item = facts.get(workItemId) ?? (await factsOf(customerId, workItemId, viewer));
  const names = await namesFor(customerId, [item], viewer);
  const comesAfter = order.comesAfter.map((e) =>
    chainLink(e, facts, () => `${item.displayNumber} comes after`),
  );
  const comesBefore = order.comesBefore.map((e) =>
    chainLink(e, facts, () => `After ${item.displayNumber} comes`),
  );
  const changeRequests = item.changeRequests.map((c) => crEntry(c, item, names));
  const after =
    comesAfter.length === 0
      ? 'comes after no work item'
      : `comes after ${listOf(comesAfter.map((l) => l.workItem.displayNumber))}`;
  const comes = comesBefore.length === 1 ? 'comes' : 'come';
  const before =
    comesBefore.length === 0
      ? 'nothing comes after it'
      : `${listOf(comesBefore.map((l) => l.workItem.displayNumber))} ${comes} after it`;
  return {
    says: `${item.displayNumber} ${after}, and ${before}. ${changeRequests.map((e) => e.says).join(' ')}`.trim(),
    customerId,
    workItem: refOf(item),
    comesAfter,
    comesBefore,
    changeRequests,
    planMovedStarted: planMovedStarted(item),
    nextAction: itemNext(item),
  };
}

// ── whats_blocked ───────────────────────────────────────────────────────────

function blockedDraft(c: ChangeRequestFacts, item: WorkItemFacts): BlockedDraft {
  return {
    id: c.id,
    displayNumber: c.displayNumber,
    title: c.title,
    repositoryId: c.repositoryId,
    repositoryName: c.repositoryName,
    workItem: refOf(item),
  };
}

type EndedDraft = WhatsBlockedResult['ended'][number];
type EmptyWaitDraft = WhatsBlockedResult['waitsOnEmptyWorkItem'][number];

function endedDraft(c: ChangeRequestFacts, item: WorkItemFacts, names: Names): EndedDraft {
  const endedBy = endedExplained(c, names);
  return {
    changeRequest: blockedDraft(c, item),
    endedBy,
    says: `${c.displayNumber} of ${item.displayNumber} cannot start: ${endedBy.map((e) => e.says).join(' ')} A person starts it anyway or cancels it.`,
    nextAction: crNext(c, item),
  };
}

function emptyWaitDraft(
  c: ChangeRequestFacts,
  item: WorkItemFacts,
  waitsOn: WorkItemRef[],
): EmptyWaitDraft {
  return {
    changeRequest: blockedDraft(c, item),
    waitsOn,
    says: `${c.displayNumber} of ${item.displayNumber} waits on ${listOf(waitsOn.map((w) => w.displayNumber))}, which has no change request: nothing starts it until one is linked there or the order is removed.`,
    nextAction: crNext(c, item),
  };
}

export async function whatsBlocked(
  _caller: ToolCaller,
  { customerId }: z.infer<typeof whatsBlockedInputSchema>,
  viewer: Viewer,
): Promise<WhatsBlockedResult> {
  await clientOfCustomer(customerId);
  const facts = await getWorkStatus().blocked(customerId, viewer);
  const ended = facts.ended.map((entry) =>
    endedDraft(entry.changeRequest, entry.workItem, facts.names),
  );
  const waitsOnEmptyWorkItem = facts.waitsOnEmptyWorkItem.map((entry) =>
    emptyWaitDraft(entry.changeRequest, entry.workItem, entry.waitsOn),
  );
  const wait = waitsOnEmptyWorkItem.length === 1 ? 'waits' : 'wait';
  return {
    says:
      ended.length + waitsOnEmptyWorkItem.length === 0
        ? 'No draft is blocked: every draft either waits for work still open or can start.'
        : `${countOf(ended.length, 'draft')} cannot start because what it comes after ended; ${countOf(waitsOnEmptyWorkItem.length, 'draft')} ${wait} on a work item with no change request.`,
    customerId,
    ended,
    waitsOnEmptyWorkItem,
  };
}

// ── ready_to_close ──────────────────────────────────────────────────────────

export async function readyToClose(
  _caller: ToolCaller,
  { customerId }: z.infer<typeof readyToCloseInputSchema>,
  viewer: Viewer,
): Promise<ReadyToCloseResult> {
  await clientOfCustomer(customerId);
  const { ready } = await getWorkStatus().readyToClose(customerId, viewer);
  const workItems = ready.map(({ workItem: item }) => {
    const uncovered =
      item.uncovered.length === 0
        ? ' Every “Done when” line is covered.'
        : ` ${countOf(item.uncovered.length, '“Done when” line')} no change request covers: ${quoted(item.uncovered)}.`;
    return {
      ...refOf(item),
      changeRequests: countsOf(item),
      uncovered: item.uncovered.map((line) => ({ ...line })),
      says: `${item.displayNumber} ${item.title}: its ${countsWords(countsOf(item))} are closed, at least one completed.${uncovered}`,
      nextAction: itemNext(item),
    };
  });
  const are = workItems.length === 1 ? 'is' : 'are';
  return {
    says:
      workItems.length === 0
        ? 'No open work item is ready to close.'
        : `${countOf(workItems.length, 'open work item')} ${are} ready to close: ${listOf(workItems.map((w) => w.displayNumber))}.`,
    customerId,
    workItems,
  };
}

// ── stale_work ──────────────────────────────────────────────────────────────

export async function staleWork(
  _caller: ToolCaller,
  { customerId, days }: z.infer<typeof staleWorkInputSchema>,
  viewer: Viewer,
): Promise<StaleWorkResult> {
  await clientOfCustomer(customerId);
  const facts = await getWorkStatus().stale(customerId, days, viewer);
  const noChangeRequests: StaleWorkResult['noChangeRequests'] = facts.noChangeRequests.map(
    (item) => ({
      ...refOf(item),
      updatedAt: item.updatedAt,
      says: `${item.displayNumber} ${item.title} is In Progress with no change request.`,
      nextAction: itemNext(item),
    }),
  );
  const stale: StaleWorkResult['stale'] = facts.stale.map(
    ({ workItem: item, last, open, lastMovedAt }) => ({
      ...refOf(item),
      changeRequests: countsOf(item),
      lastMovedAt,
      lastMoved: { id: last.id, displayNumber: last.displayNumber },
      says: `${item.displayNumber} ${item.title} is In Progress, and none of its ${countsWords(countsOf(item))} moved in ${countOf(days, 'day')}: the last was ${last.displayNumber} at ${lastMovedAt}.`,
      nextAction: staleNext(item, open ?? undefined, days),
    }),
  );
  return {
    says: `${countOf(stale.length, 'In Progress work item')} with nothing moved in ${countOf(days, 'day')}; ${countOf(noChangeRequests.length, 'In Progress work item')} with no change request.`,
    customerId,
    days,
    stale,
    noChangeRequests,
  };
}

// ── similar_work ────────────────────────────────────────────────────────────

type SimilarWorkArgs = z.infer<typeof similarWorkInputSchema>;

async function comparedWork(args: SimilarWorkArgs, viewer: Viewer) {
  const { customerId, id, kind, ...text } = args;
  if (kind !== undefined) {
    const draft = aidDraftSchema.parse({
      ...text,
      customerId,
      clientId: await clientOfCustomer(customerId),
      kind,
      ...(id !== undefined && { id }),
    });
    return { draft, workItem: null, named: 'this draft' };
  }
  const workItemId = id ?? '';
  const draft = await aidDraftOf(customerId, workItemId, viewer);
  const item = await factsOf(customerId, workItemId, viewer);
  return { draft, workItem: refOf(item), named: item.displayNumber };
}

export async function similarWorkTool(
  _caller: ToolCaller,
  args: SimilarWorkArgs,
  viewer: Viewer,
): Promise<SimilarWorkResult> {
  const { draft, workItem, named } = await comparedWork(args, viewer);
  const suggestions = await similarWork(draft, viewer);
  return {
    says:
      suggestions.length === 0
        ? `The model found no open work item like ${named}.`
        : `The model finds ${listOf(suggestions.map((s) => s.workItem.displayNumber))} like ${named}; a suggestion, never a decision.`,
    customerId: args.customerId,
    workItem,
    suggestions: suggestions.map((s) => ({
      ...s,
      nextAction: work(
        'explain_work_item',
        `explain_work_item on ${s.workItem.displayNumber} shows whether it is the same work: ${s.reason}`,
      ),
    })),
  };
}
