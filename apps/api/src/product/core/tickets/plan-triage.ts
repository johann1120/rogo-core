import type { TicketTriageDevItem, TicketTriageVerdict } from '@rogo/api-schemas';
import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';
import { TicketBoardRefusedError } from '../ports/TicketBoardAdmin.port.js';
import type { TicketBoardConnection } from '../ports/TicketBoardConnections.port.js';
import {
  type DevItem,
  isLeafTicket,
  type Ticket,
  type TicketUpdate,
} from '../ports/TicketBoards.port.js';
import { placementFor } from './module-map.js';
import { summaryChange } from './summary-rule.js';
import { proposalTextOf } from './ticket-proposal.js';
import {
  enrichmentComment,
  questionsComment,
  reminderComment,
  replyComment,
  unsortedComment,
} from './triage-comments.js';
import type {
  CommentOperation,
  ItemRef,
  TriageDocument,
  TriageOperation,
  TriagePlan,
} from './triage-record.js';

export type TriageConnectionView = Pick<
  TicketBoardConnection,
  | 'id'
  | 'modules'
  | 'ticketsBoardId'
  | 'triageLabels'
  | 'devTypeLabels'
  | 'newWorkGroupId'
  | 'severityLabels'
  | 'statusLabels'
  | 'catchAllItemId'
  | 'catchAllOwnerId'
> & { readonly summaryMaxLength: number; readonly openDevItems: readonly DevItem[] };
export type TriagePlanResult =
  | { readonly ok: true; readonly plan: TriagePlan | null }
  | { readonly ok: false; readonly refused: string };

function operationsFor(connectionId: string, ticket: Ticket, round: number) {
  const base = (part: string) => ({
    id: nameBasedUuid(
      'rogo.product.ticket-triage.operation',
      `${connectionId}:${ticket.id}:${String(round)}:${part}`,
    ),
    status: 'planned' as const,
  });
  function comment(
    purpose: CommentOperation['purpose'],
    body: string,
    on: CommentOperation['on'] = 'ticket',
    owners: readonly string[] = [],
  ): CommentOperation {
    const asks = purpose === 'question' || purpose === 'reminder';
    const reporter = asks && ticket.reporterId ? [ticket.reporterId] : [];
    const mentions = [...new Set([...reporter, ...(asks || purpose === 'reason' ? owners : [])])];
    let key = 'ticket';
    if (on !== 'ticket') key = 'existingId' in on ? on.existingId : on.createdBy;
    return {
      ...base(`${purpose}:${key}`),
      kind: 'comment',
      purpose,
      on,
      body,
      postedAt: null,
      mentionUserIds: mentions,
    };
  }
  return { base, comment };
}

interface NewWork {
  item: TicketTriageDevItem;
  place: NonNullable<ReturnType<typeof placementFor>>;
  index: number;
}
interface Targets {
  existing: DevItem[];
  work: NewWork[];
  reason?: string;
}
function linkable(view: TriageConnectionView, id: string): DevItem | { refused: string } {
  const found = view.openDevItems.find((candidate) => candidate.id === id);
  if (!found) return { refused: `${id} is not an open Development item` };
  if (found.parentChecked)
    return { refused: `${id} is a parent row; link the item that holds the work` };
  return found;
}
function targetsOf(
  verdict: TicketTriageVerdict,
  view: TriageConnectionView,
): Targets | { refused: string } {
  if (verdict.unsorted) return { existing: [], work: [], reason: verdict.unsorted };
  if (verdict.placements.length === 0)
    return { refused: 'Name a placement or give an unsorted reason.' };
  const existing = new Map<string, DevItem>();
  const work: NewWork[] = [];
  let missing = false;
  for (const [index, item] of verdict.placements.entries()) {
    if ('existingId' in item) {
      const found = linkable(view, item.existingId);
      if ('refused' in found) return found;
      existing.set(found.id, found);
      continue;
    }
    if (item.type !== undefined && !view.devTypeLabels.includes(item.type))
      return { refused: `Unknown Development type ${item.type}` };
    const place = placementFor(view, item.module, item.parentId);
    if (place) work.push({ item, place, index });
    else missing = true;
  }
  if (missing)
    return { existing: [], work: [], reason: 'A requested module has no available placement.' };
  return { existing: [...existing.values()], work };
}

function proposes({ item, place }: Pick<NewWork, 'item' | 'place'>): boolean {
  return (
    place.module.builtByRogo &&
    place.module.projectId !== null &&
    item.codeChange &&
    item.kind !== 'other'
  );
}

function comesAfterProblem(verdict: TicketTriageVerdict): string | null {
  const placements = verdict.placements;
  const earlier = (index: number): readonly number[] => {
    const item = placements.at(index);
    return item === undefined || 'existingId' in item ? [] : (item.comesAfter ?? []);
  };
  for (const [index] of placements.entries()) {
    for (const before of earlier(index)) {
      const target = placements.at(before);
      if (before === index) return `Placement ${String(index)} cannot come after itself`;
      if (target === undefined)
        return `Placement ${String(index)} comes after ${String(before)}, which is not a placement`;
      if ('existingId' in target)
        return `Placement ${String(index)} comes after ${String(before)}, which links an existing item; only new placements can be ordered`;
    }
  }
  const visiting = new Set<number>();
  const done = new Set<number>();
  const cycles = (index: number): boolean => {
    if (done.has(index)) return false;
    if (visiting.has(index)) return true;
    visiting.add(index);
    const found = earlier(index).some((before) => cycles(before));
    visiting.delete(index);
    done.add(index);
    return found;
  };
  return [...placements.keys()].some((index) => cycles(index))
    ? 'The placements’ comesAfter form a cycle'
    : null;
}

function plannedWrites(
  ticket: Ticket,
  view: TriageConnectionView,
  targets: Targets,
  verdict: TicketTriageVerdict,
  round: number,
) {
  const { base, comment } = operationsFor(view.id, ticket, round);
  const operations: TriageOperation[] = [];
  const proposals: TriageOperation[] = [];
  const refs: ItemRef[] = targets.existing.map((item) => ({ existingId: item.id }));
  const modules = new Set(targets.existing.flatMap((item) => item.moduleItemIds));
  const proposeIdOf = new Map(
    targets.work.flatMap((work, index) =>
      proposes(work) ? [[work.index, base(`propose:${String(index)}`).id] as const] : [],
    ),
  );
  for (const [index, { place, item }] of targets.work.entries()) {
    const { module, destination, ownerId, productItemId } = place;
    const create = base(`create:${String(index)}`);
    const devItem = { createdBy: create.id };
    refs.push(devItem);
    modules.add(module.itemId);
    const enrichment = verdict.enrichment ?? {
      summary: item.whatNeedsDoing,
      likelyCode: [],
      duplicates: [],
    };
    operations.push(
      {
        ...create,
        ...(destination.parentItemId === null
          ? { kind: 'create_item' as const, ...destination }
          : { kind: 'create_subitem' as const, ...destination }),
        module: module.name,
        devItemId: null,
        draft: {
          name: item.title,
          productItemId,
          description: item.whatNeedsDoing,
          ...(view.statusLabels.Queued && { status: view.statusLabels.Queued }),
          type: item.type ?? null,
          ownerId,
          moduleItemId: module.itemId,
        },
      },
      comment(
        'enrichment',
        enrichmentComment(
          ticket,
          item,
          enrichment,
          verdict.investigation?.find(
            (entry) => entry.module.trim().toLowerCase() === module.name.trim().toLowerCase(),
          )?.finding,
        ),
        devItem,
      ),
    );
    if (module.projectId && proposes({ item, place })) {
      proposals.push({
        ...base(`propose:${String(index)}`),
        kind: 'propose',
        devItem,
        projectId: module.projectId,
        proposalId: null,
        ticketName: ticket.name,
        moduleName: module.name,
        summary: enrichment.summary,
        ...proposalTextOf(ticket, item, enrichment),
        comesAfter: (item.comesAfter ?? []).flatMap((before) => proposeIdOf.get(before) ?? []),
      });
    }
  }
  return { operations, refs, modules, proposals };
}

function ticketFields(
  ticket: Ticket,
  modules: Set<string>,
  view: TriageConnectionView,
  verdict: TicketTriageVerdict,
) {
  const known = [...modules].filter((id) =>
    view.modules.some((module) => module.used && module.itemId === id),
  );
  const moduleItemIds = ticket.moduleItemIds.length > 0 ? [] : known;
  const products = new Set(
    (ticket.moduleItemIds.length > 0 ? ticket.moduleItemIds : [...modules]).map(
      (id) => view.modules.find((module) => module.used && module.itemId === id)?.productItemId,
    ),
  );
  const [product] = products;
  const productItemIds =
    ticket.productItemIds.length === 0 && products.size === 1 && product ? [product] : [];
  const severity =
    !ticket.severity && verdict.severity && view.severityLabels.includes(verdict.severity)
      ? verdict.severity
      : null;
  return { moduleItemIds, productItemIds, severity, type: null };
}

function placementPlan(
  ticket: Ticket,
  verdict: TicketTriageVerdict,
  record: TriageDocument | null,
  view: TriageConnectionView,
  round: number,
): TriagePlanResult {
  const text = summaryChange(ticket.name, verdict.ticketSummary, view.summaryMaxLength);
  if (text && 'refused' in text) return { ok: false, refused: text.refused };
  const targets = targetsOf(verdict, view);
  if ('refused' in targets) return { ok: false, ...targets };
  const { base, comment } = operationsFor(view.id, ticket, round);
  const { operations, refs, modules, proposals } = plannedWrites(
    ticket,
    view,
    targets,
    verdict,
    round,
  );
  if (text)
    operations.unshift({
      ...base('summary'),
      kind: 'set_ticket_text',
      original: text.original,
      name: text.name,
    });
  const catchAll = view.catchAllItemId;
  const remove: string[] = [];
  if (targets.reason) {
    if (!catchAll) return { ok: false, refused: 'Configure a catch-all item.' };
    refs.push({ existingId: catchAll });
  } else if (
    record?.outcome === 'unsorted' &&
    catchAll &&
    !targets.existing.some((item) => item.id === catchAll)
  )
    remove.push(catchAll);
  operations.push({ ...base('link'), kind: 'link', devItems: refs, remove });
  if (targets.reason)
    operations.push(
      comment('reason', unsortedComment(targets.reason), 'ticket', catchAllOwners(view)),
    );
  if (verdict.questions.length > 0)
    operations.push(
      comment(
        'question',
        questionsComment(verdict.questions),
        'ticket',
        ownersOf(view.modules, modules),
      ),
    );
  const duplicate =
    targets.work.length === 0 &&
    targets.existing.some(
      (item) => item.id !== catchAll && item.ticketIds.some((id) => id !== ticket.id),
    );
  operations.push(
    {
      ...base('fields'),
      kind: 'set_ticket_fields',
      ...ticketFields(ticket, modules, view, verdict),
    },
    {
      ...base('status'),
      kind: 'set_status',
      label: duplicate ? view.triageLabels.duplicate : view.triageLabels.triaged,
    },
    ...proposals,
  );
  const placed = duplicate ? 'duplicate' : 'triaged';
  return { ok: true, plan: { round, operations, outcome: targets.reason ? 'unsorted' : placed } };
}

function catchAllOwners(view: TriageConnectionView): string[] {
  return view.catchAllOwnerId ? [view.catchAllOwnerId] : [];
}

export function planTriage(
  ticket: Ticket,
  verdict: TicketTriageVerdict | null,
  record: TriageDocument | null,
  view: TriageConnectionView,
  reply?: TicketUpdate,
  roundOverride?: number,
): TriagePlanResult {
  if (!isLeafTicket(ticket)) return { ok: true, plan: null };
  const round = roundOverride ?? (record?.round ?? 0) + 1;
  if (record && record.outcome !== 'unsorted') {
    if (!reply) return { ok: true, plan: null };
    const { comment } = operationsFor(view.id, ticket, round);
    const body = replyComment(view.ticketsBoardId, ticket.id, reply.text);
    const operations = record.devItems
      .filter((item) => item.created)
      .map((item) => comment('reply', body, { existingId: item.id }));
    return { ok: true, plan: { round, operations, outcome: record.outcome } };
  }
  if (!verdict) return { ok: false, refused: 'A verdict is required.' };
  const orderProblem = comesAfterProblem(verdict);
  if (orderProblem !== null) return { ok: false, refused: orderProblem };
  try {
    return placementPlan(ticket, verdict, record, view, round);
  } catch (error) {
    if (error instanceof TicketBoardRefusedError) return { ok: false, refused: error.message };
    throw error;
  }
}

function ownersOf(
  modules: TriageConnectionView['modules'],
  moduleItemIds: ReadonlySet<string>,
): string[] {
  return modules
    .filter((module) => moduleItemIds.has(module.itemId))
    .map((module) => module.ownerId)
    .filter((owner) => owner !== null);
}

export function planReminder(
  ticket: Ticket,
  state: TriageDocument,
  connectionId: string,
): TriagePlan {
  const { comment } = operationsFor(connectionId, ticket, state.round);
  const asked = state.operations.findLast(
    (op) => op.kind === 'comment' && op.purpose === 'question',
  );
  const owners = asked?.kind === 'comment' ? asked.mentionUserIds : [];
  return {
    outcome: state.outcome,
    round: state.round,
    operations: [comment('reminder', reminderComment(), 'ticket', owners)],
  };
}
