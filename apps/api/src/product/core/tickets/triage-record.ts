import type { SubitemDraft } from '../ports/TicketBoards.port.js';

export type TriageOutcome = 'triaged' | 'unsorted' | 'duplicate';
export type TriageState = 'planned' | TriageOutcome;

export type ItemRef = { readonly existingId: string } | { readonly createdBy: string };

interface OperationBase {
  readonly id: string;
  readonly status: 'planned' | 'done';
}

export type CommentPurpose = 'question' | 'reason' | 'enrichment' | 'reminder' | 'reply';

export interface CommentOperation extends OperationBase {
  readonly kind: 'comment';
  readonly purpose: CommentPurpose;
  readonly on: 'ticket' | ItemRef;
  readonly body: string;
  readonly mentionUserIds: readonly string[];
  readonly postedAt: Date | null;
}

export interface LinkOperation extends OperationBase {
  readonly kind: 'link';
  readonly devItems: readonly ItemRef[];
  readonly remove: readonly string[];
}

export interface ProposeOperation extends OperationBase {
  readonly kind: 'propose';
  readonly devItem: ItemRef;
  readonly projectId: string;
  readonly workKind: 'bug' | 'request';
  readonly title: string;
  readonly description: string;
  readonly expected: string | null;
  readonly steps: string | null;
  readonly rationale: string;
  readonly proposalId: string | null;
  readonly comesAfter?: readonly string[];
  readonly ticketName?: string;
  readonly moduleName?: string;
  readonly summary?: string;
}

export interface CreateSubitemOperation extends OperationBase {
  readonly kind: 'create_subitem';
  readonly parentItemId: string;
  readonly module: string;
  readonly draft: SubitemDraft;
  readonly devItemId: string | null;
}
export interface CreateItemOperation extends Omit<CreateSubitemOperation, 'kind' | 'parentItemId'> {
  readonly kind: 'create_item';
  readonly parentItemId: null;
  readonly groupId: string;
}
export interface SetTextOperation extends OperationBase {
  readonly kind: 'set_ticket_text';
  readonly original: string;
  readonly name: string;
}
export interface SetFieldsOperation extends OperationBase {
  readonly kind: 'set_ticket_fields';
  readonly productItemIds?: readonly string[];
  readonly severity?: string | null;
  readonly moduleItemIds: readonly string[];
  readonly type: string | null;
}
export interface SetStatusOperation extends OperationBase {
  readonly kind: 'set_status';
  readonly applied?: boolean;
  readonly label: string;
}
export type TriageOperation =
  | CreateItemOperation
  | SetTextOperation
  | CreateSubitemOperation
  | SetFieldsOperation
  | SetStatusOperation
  | CommentOperation
  | LinkOperation
  | ProposeOperation;

export interface QuestionRound {
  readonly askedAt: Date;
  readonly remindedAt: Date | null;
}

export interface TriageDevItem {
  readonly id: string;
  readonly projectLabel: string | null;
  readonly created: boolean;
}
export interface DoneCandidate {
  readonly label: string;
  readonly operationId: string;
}
export interface TriageDocument {
  readonly pendingDone?: DoneCandidate | null;
  readonly state: TriageState;
  readonly outcome: TriageOutcome;
  readonly round: number;
  readonly plannedAt: Date;
  readonly operations: readonly TriageOperation[];
  readonly questionRounds: readonly QuestionRound[];
  readonly lastReplyAt: Date | null;
  readonly devItems: readonly TriageDevItem[];
}

export interface TicketTriageRecord extends TriageDocument {
  readonly connectionId: string;
  readonly ticketId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface TriagePlan {
  readonly outcome: TriageOutcome;
  readonly round: number;
  readonly operations: readonly TriageOperation[];
}

export type OperationResult =
  | { readonly kind: 'create_item'; readonly devItemId: string }
  | { readonly kind: 'set_ticket_text' }
  | { readonly kind: 'create_subitem'; readonly devItemId: string }
  | { readonly kind: 'set_ticket_fields' }
  | { readonly kind: 'set_status'; readonly applied: boolean }
  | { readonly kind: 'comment'; readonly postedAt: Date }
  | { readonly kind: 'link' }
  | {
      readonly kind: 'propose';
      readonly proposalId: string;
      readonly decision: 'pending' | 'accepted' | 'declined';
      readonly workItemId: string | null;
    };

const EMPTY = {
  questionRounds: [],
  lastReplyAt: null,
  devItems: [],
} satisfies Partial<TriageDocument>;

export function documentOf(record: TriageDocument): TriageDocument {
  return {
    ...(record.pendingDone !== undefined && { pendingDone: record.pendingDone }),
    state: record.state,
    outcome: record.outcome,
    round: record.round,
    plannedAt: record.plannedAt,
    operations: record.operations,
    questionRounds: record.questionRounds,
    lastReplyAt: record.lastReplyAt,
    devItems: record.devItems,
  };
}

export function withPlan(
  current: TriageDocument | null,
  plan: TriagePlan,
  at: Date,
): TriageDocument {
  const kept = current ?? EMPTY;
  return {
    ...(current?.pendingDone !== undefined && { pendingDone: current.pendingDone }),
    state: plan.operations.length === 0 ? plan.outcome : 'planned',
    outcome: plan.outcome,
    round: plan.round,
    plannedAt: at,
    operations: plan.operations,
    questionRounds: kept.questionRounds,
    lastReplyAt: kept.lastReplyAt,
    devItems: kept.devItems,
  };
}

export function unfinishedOperations(record: TriageDocument): TriageOperation[] {
  return record.state === 'planned'
    ? record.operations.filter((operation) => operation.status === 'planned')
    : [];
}

function isCreate(
  operation: TriageOperation,
): operation is CreateItemOperation | CreateSubitemOperation {
  return operation.kind === 'create_item' || operation.kind === 'create_subitem';
}

export function devItemIdOf(record: TriageDocument, ref: ItemRef): string | null {
  if ('existingId' in ref) return ref.existingId;
  const created = record.operations.find(
    (operation) => isCreate(operation) && operation.id === ref.createdBy,
  );
  return created && isCreate(created) ? created.devItemId : null;
}

function linked(
  devItems: readonly TriageDevItem[],
  id: string,
  projectLabel: string | null,
  created: boolean,
): TriageDevItem[] {
  if (devItems.some((item) => item.id === id)) return [...devItems];
  return [
    ...devItems,
    {
      id,
      projectLabel,
      created,
    },
  ];
}

function questionRoundsAfter(
  rounds: readonly QuestionRound[],
  purpose: CommentPurpose,
  postedAt: Date,
): QuestionRound[] {
  if (purpose === 'question') return [...rounds, { askedAt: postedAt, remindedAt: null }];
  if (purpose !== 'reminder') return [...rounds];
  return rounds.map((round, index) =>
    index === rounds.length - 1 ? { ...round, remindedAt: postedAt } : round,
  );
}

type Done<K extends TriageOperation['kind']> = (
  record: TriageDocument,
  operation: Extract<TriageOperation, { kind: K }>,
  result: Extract<OperationResult, { kind: K }>,
) => Pick<TriageDocument, 'devItems' | 'questionRounds'> & { readonly done: TriageOperation };

function markDone(
  record: TriageDocument,
  operation: SetStatusOperation | SetFieldsOperation | SetTextOperation,
) {
  return {
    done: { ...operation, status: 'done' as const },
    devItems: record.devItems,
    questionRounds: record.questionRounds,
  };
}
export function pendingCompletion(record: TriageDocument) {
  return record.state === 'planned' ? null : (record.pendingDone ?? null);
}
export function doneCandidatesOf(records: readonly TicketTriageRecord[]) {
  return records.flatMap((record) => {
    const candidate = pendingCompletion(record);
    return candidate ? [{ ticketId: record.ticketId, ...candidate }] : [];
  });
}
export function hasOpenRound(record: TriageDocument) {
  const round = record.questionRounds.at(-1);
  return (
    record.state !== 'planned' &&
    round !== undefined &&
    (record.lastReplyAt === null || round.askedAt > record.lastReplyAt)
  );
}
function createdItem(
  record: TriageDocument,
  operation: CreateItemOperation | CreateSubitemOperation,
  result: { devItemId: string },
) {
  return {
    done: { ...operation, status: 'done' as const, devItemId: result.devItemId },
    devItems: linked(record.devItems, result.devItemId, operation.module, true),
    questionRounds: record.questionRounds,
  };
}
const DONE: { readonly [K in TriageOperation['kind']]: Done<K> } = {
  create_item: createdItem,
  create_subitem: createdItem,
  set_ticket_text: markDone,
  set_ticket_fields: markDone,
  set_status: (record, operation, result) => ({
    ...markDone(record, operation),
    done: { ...operation, status: 'done', applied: result.applied },
  }),
  comment: (record, operation, result) => ({
    done: { ...operation, status: 'done', postedAt: result.postedAt },
    devItems: record.devItems,
    questionRounds: questionRoundsAfter(record.questionRounds, operation.purpose, result.postedAt),
  }),
  link: (record, operation) => ({
    done: { ...operation, status: 'done' },
    devItems: operation.devItems.reduce<readonly TriageDevItem[]>(
      (devItems, ref) => {
        const id = devItemIdOf(record, ref);
        return id === null ? devItems : linked(devItems, id, null, false);
      },
      record.devItems.filter((item) => !operation.remove.includes(item.id)),
    ),
    questionRounds: record.questionRounds,
  }),
  propose: (record, operation, result) => ({
    done: { ...operation, status: 'done', proposalId: result.proposalId },
    devItems: record.devItems,
    questionRounds: record.questionRounds,
  }),
};
function doneOf<K extends TriageOperation['kind']>(
  record: TriageDocument,
  operation: Extract<TriageOperation, { kind: K }>,
  result: Extract<OperationResult, { kind: K }>,
) {
  const reduce: Done<K> = DONE[operation.kind];
  return reduce(record, operation, result);
}

export function withOperationDone(
  record: TriageDocument,
  operationId: string,
  result: OperationResult,
): TriageDocument {
  const operation = record.operations.find((candidate) => candidate.id === operationId);
  if (operation === undefined || operation.status === 'done' || operation.kind !== result.kind)
    return documentOf(record);
  const { done, devItems, questionRounds } = doneOf(record, operation, result);
  const operations = record.operations.map((candidate) =>
    candidate.id === operationId ? done : candidate,
  );
  return {
    ...documentOf(record),
    ...(done.kind === 'set_status' &&
      done.applied && { pendingDone: { label: done.label, operationId: done.id } }),
    state: operations.every((candidate) => candidate.status === 'done')
      ? record.outcome
      : 'planned',
    operations,
    questionRounds,
    devItems,
  };
}

export function withReply(record: TriageDocument, at: Date): TriageDocument {
  return { ...documentOf(record), lastReplyAt: at };
}
