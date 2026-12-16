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
import {
  crNext,
  isDraft,
  itemNext,
  STATUS_WORDS,
  staleNext,
  work,
} from '../../core/next-actions/work-next-action.js';
import { getWorkItemProposals } from '../../core/ports/WorkItemProposals.port.js';
import { similarWork } from '../../core/work-items/aids/similar-work.js';
import { displayNumber } from '../../core/work-items/kinds.js';
import { orderOf, type WorkItemOrderEntryView } from '../../core/work-items/order-service.js';
import { wireProposal } from '../work-items/proposals.routes.js';

// The one caller: Rogo's operations System, of no customer.
export type OperationsSystem = SystemActor & { customerId: null };

const DAY_MS = 24 * 60 * 60 * 1000;

const CLOSED_CR: ReadonlySet<CrStatus> = new Set<CrStatus>(['completed', 'failed', 'cancelled']);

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

// Whom a readiness names: what ended it, or what it waits on.
function refsOfReadiness(c: ChangeRequestFacts): readonly { kind: string; id: string }[] {
  if (c.readiness.kind === 'ended') return c.readiness.by;
  if (c.readiness.kind === 'waits') return c.readiness.on;
  return [];
}

// Every change request and work item the facts name by id, to be named.
function wantedOf(items: readonly WorkItemFacts[]): { crs: string[]; items: string[] } {
  const crs: string[] = [];
  const workItems: string[] = [];
  for (const item of items) {
    for (const c of item.changeRequests) {
      crs.push(c.id, ...c.after);
      for (const ref of refsOfReadiness(c))
        (ref.kind === 'work_item' ? workItems : crs).push(ref.id);
    }
  }
  return { crs, items: workItems };
}

async function namesFor(
  customerId: string,
  items: readonly WorkItemFacts[],
  alsoItems: readonly string[] = [],
): Promise<Names> {
  const wanted = wantedOf(items);
  return namesOf(customerId, wanted.crs, [...wanted.items, ...alsoItems]);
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
  if (c.readiness.kind !== 'ended') return [];
  return c.readiness.by.map((p) => {
    if (p.kind === 'change_request') {
      const summary = names.changeRequests.get(p.id);
      const owner = names.workItemOfChangeRequest.get(p.id);
      const title = summary?.title ?? '';
      const of = owner === undefined ? '' : ` of ${owner.displayNumber}`;
      return {
        predecessor: p,
        title,
        workItem: owner === undefined ? null : refOf(owner),
        says: `${p.displayNumber}${of} (${title === '' ? 'no title' : title}) ${p.status} at ${p.endedAt}; ${c.displayNumber} comes after it.`,
      };
    }
    const source = names.workItems.get(p.id);
    return {
      predecessor: p,
      title: source?.title ?? '',
      workItem: source === undefined ? null : sourceRef(source),
      says: `${p.displayNumber} (${source?.title ?? 'no title'}) was canceled with no change request; ${c.displayNumber}'s work item comes after it.`,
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
): Promise<ListWorkItemsResult> {
  await clientOfCustomer(customerId);
  const read = await listRead(customerId, {
    ...(kind !== undefined && { kinds: kind }),
    ...(status !== undefined && { statuses: status }),
    ...(text !== undefined && { text }),
    limit,
  });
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

export async function explainWorkItem(
  _caller: ToolCaller,
  { customerId, id, number }: z.infer<typeof explainWorkItemInputSchema>,
): Promise<ExplainWorkItemResult> {
  await clientOfCustomer(customerId);
  const workItemId = await idOf(customerId, { id, number });
  const item = await factsOf(customerId, workItemId);
  const initiativeId = await initiativeIdOf(customerId, workItemId);
  const names = await namesFor(customerId, [item], initiativeId === null ? [] : [initiativeId]);
  const listedProposal = await getWorkItemProposals().ofWorkItem(customerId, workItemId);
  const proposal =
    listedProposal === null ? null : workItemOriginSchema.parse(wireProposal(listedProposal));
  const initiative = initiativeId === null ? undefined : names.workItems.get(initiativeId);
  const changeRequests = item.changeRequests.map((c) => crEntry(c, item, names));
  return {
    says: explainWords(item, changeRequests, proposal),
    customerId,
    workItem: refOf(item),
    initiative: initiative === undefined ? null : sourceRef(initiative),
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
): Promise<WorkChainResult> {
  await clientOfCustomer(customerId);
  const workItemId = await idOf(customerId, { id, number });
  const order = await orderOf(customerId, workItemId);
  const neighbours = [...order.comesAfter, ...order.comesBefore].map((e) => e.workItem.id);
  const read = await workFactsOf(customerId, [workItemId, ...neighbours]);
  const facts = new Map(read.map((f) => [f.id, f]));
  const item = facts.get(workItemId) ?? (await factsOf(customerId, workItemId));
  const names = await namesFor(customerId, [item]);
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

// A draft whose predecessor ended; null for any other.
function endedDraft(c: ChangeRequestFacts, item: WorkItemFacts, names: Names): EndedDraft | null {
  if (!isDraft(c) || c.readiness.kind !== 'ended') return null;
  const endedBy = endedExplained(c, names);
  return {
    changeRequest: blockedDraft(c, item),
    endedBy,
    says: `${c.displayNumber} of ${item.displayNumber} cannot start: ${endedBy.map((e) => e.says).join(' ')} A person starts it anyway or cancels it.`,
    nextAction: crNext(c, item),
  };
}

// A draft that waits on a work item with no change request; null for any other.
function emptyWaitDraft(
  c: ChangeRequestFacts,
  item: WorkItemFacts,
  names: Names,
): EmptyWaitDraft | null {
  if (!isDraft(c) || c.readiness.kind !== 'waits') return null;
  const waitsOn = c.readiness.on.flatMap((p) => {
    const source = p.kind === 'work_item' ? names.workItems.get(p.id) : undefined;
    return source === undefined ? [] : [sourceRef(source)];
  });
  if (waitsOn.length === 0) return null;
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
): Promise<WhatsBlockedResult> {
  await clientOfCustomer(customerId);
  const items = await workFactsOf(customerId);
  const names = await namesFor(customerId, items);
  const drafts = items.flatMap((item) => item.changeRequests.map((c) => ({ c, item })));
  const ended = drafts.flatMap(({ c, item }) => endedDraft(c, item, names) ?? []);
  const waitsOnEmptyWorkItem = drafts.flatMap(
    ({ c, item }) => emptyWaitDraft(c, item, names) ?? [],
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
): Promise<ReadyToCloseResult> {
  await clientOfCustomer(customerId);
  const all = await workFactsOf(customerId);
  const items = all.filter((item) => item.readyToClose);
  const workItems = items.map((item) => {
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
): Promise<StaleWorkResult> {
  await clientOfCustomer(customerId);
  const cutoff = Date.now() - days * DAY_MS;
  const all = await workFactsOf(customerId);
  const inProgress = all.filter((item) => item.status === 'in_progress');
  const stale: StaleWorkResult['stale'] = [];
  const noChangeRequests: StaleWorkResult['noChangeRequests'] = [];
  for (const item of inProgress) {
    if (item.changeRequests.length === 0) {
      noChangeRequests.push({
        ...refOf(item),
        updatedAt: item.updatedAt,
        says: `${item.displayNumber} ${item.title} is In Progress with no change request.`,
        nextAction: itemNext(item),
      });
      continue;
    }
    if (item.lastMovement === null || Date.parse(item.lastMovement) >= cutoff) continue;
    const [last] = item.changeRequests.toSorted(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
    if (last === undefined) continue;
    const open = item.changeRequests.find((c) => !CLOSED_CR.has(c.status) && !isDraft(c));
    stale.push({
      ...refOf(item),
      changeRequests: countsOf(item),
      lastMovedAt: item.lastMovement,
      lastMoved: { id: last.id, displayNumber: last.displayNumber },
      says: `${item.displayNumber} ${item.title} is In Progress, and none of its ${countsWords(countsOf(item))} moved in ${countOf(days, 'day')}: the last was ${last.displayNumber} at ${item.lastMovement}.`,
      nextAction: staleNext(item, open, days),
    });
  }
  return {
    says: `${countOf(stale.length, 'In Progress work item')} with nothing moved in ${countOf(days, 'day')}; ${countOf(noChangeRequests.length, 'In Progress work item')} with no change request.`,
    customerId,
    days,
    stale,
    noChangeRequests,
  };
}

// ── similar_work ────────────────────────────────────────────────────────────

export async function similarWorkTool(
  _caller: ToolCaller,
  { customerId, id }: z.infer<typeof similarWorkInputSchema>,
): Promise<SimilarWorkResult> {
  const draft = await aidDraftOf(customerId, id);
  const item = await factsOf(customerId, id);
  const suggestions = await similarWork(draft);
  return {
    says:
      suggestions.length === 0
        ? `The model found no open work item like ${item.displayNumber}.`
        : `The model finds ${listOf(suggestions.map((s) => s.workItem.displayNumber))} like ${item.displayNumber}; a suggestion, never a decision.`,
    customerId,
    workItem: refOf(item),
    suggestions: suggestions.map((s) => ({
      ...s,
      nextAction: work(
        'explain_work_item',
        `explain_work_item on ${s.workItem.displayNumber} shows whether it is the same work: ${s.reason}`,
      ),
    })),
  };
}
