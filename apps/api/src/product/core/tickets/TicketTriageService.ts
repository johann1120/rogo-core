import { randomUUID } from 'node:crypto';
import type { TicketTriageVerdict } from '@rogo/api-schemas';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';
import { historyEvent, withHistory } from '../../../shared/core/domain/question-history.js';
import { TicketBoardRefusedError } from '../ports/TicketBoardAdmin.port.js';
import type {
  TicketBoardConnection,
  TicketBoardConnections,
} from '../ports/TicketBoardConnections.port.js';
import {
  type DevItem,
  isInitialStatus,
  isLeafTicket,
  stopsBoard,
  type Ticket,
  TicketBoardError,
  type TicketBoards,
  type TicketUpdate,
  ticketFrom,
  type UpdatesAsk,
} from '../ports/TicketBoards.port.js';
import type { StoredTicketPreview } from '../ports/TicketPreviews.port.js';
import type {
  TicketTriageFailure,
  TicketTriageFailures,
} from '../ports/TicketTriageFailures.port.js';
import type {
  TicketConversationEntry,
  TicketTriageJudge,
  TicketTriageQuestion,
} from '../ports/TicketTriageJudge.port.js';
import type { TicketTriageStore } from '../ports/TicketTriageStore.port.js';
import { type TicketWork, TicketWorkError } from '../ports/TicketWork.port.js';
import { batched } from './batched-reads.js';
import { postOnce } from './board-writes.js';
import { settledTickets } from './candidate-history.js';
import { connectionScopeProblems, type ScopeSources } from './connection-scope.js';
import { planReminder, planTriage, type TriageConnectionView } from './plan-triage.js';
import { reserveSubitem, type SubitemDeps } from './reserve-subitem.js';
import { summaryDetail } from './summary-rule.js';
import type { TicketStatusMirror } from './TicketStatusMirror.js';
import { linkedWork, ticketDone } from './ticket-done.js';
import { proposalKeyOf } from './ticket-proposal.js';
import { codeUnreadableFailure, failedLabelOperationId, nextFailure } from './triage-failures.js';
import {
  devItemIdOf,
  documentOf,
  hasOpenRound,
  type OperationResult,
  type TicketTriageRecord,
  type TriageOperation,
  unfinishedOperations,
  withOperationDone,
  withPlan,
  withReply,
} from './triage-record.js';

const DAY_MS = 86_400_000;
const SIBLING_LIMIT = 25;

const DEFAULT_MAX_JUDGED = 10;

export type TriageTicketOutcome =
  | 'triaged'
  | 'unsorted'
  | 'duplicate'
  | 'reminded'
  | 'failed'
  | 'done';

export interface TicketTriageLogEntry {
  readonly connectionId: string;
  readonly ticketId?: string;
  readonly outcome: TriageTicketOutcome | 'refused' | 'gave_up' | 'restarted';
  readonly failure?: string;
  readonly problems?: readonly string[];
}

export interface TriagePassSummary {
  readonly status: 'done' | 'disabled' | 'refused' | 'stopped';
  readonly tickets: readonly {
    readonly ticketId: string;
    readonly outcome: TriageTicketOutcome;
    readonly failure?: string;
  }[];
}

export interface TicketTriageDeps extends SubitemDeps {
  readonly connections: Pick<TicketBoardConnections, 'get'>;
  readonly boards: TicketBoards;
  readonly store: TicketTriageStore;
  readonly failures: TicketTriageFailures;
  readonly judge: TicketTriageJudge;
  readonly currentEvidence?: (
    repositoryId: string,
    revision: string,
    paths: readonly string[],
  ) => Promise<boolean>;

  readonly work: Pick<TicketWork, 'propose'>;
  readonly mirror: Pick<TicketStatusMirror, 'reconcile'>;
  readonly scope: ScopeSources;
  readonly summaryMaxLength: (customerId: string) => Promise<number>;
  readonly reminderDays: (customerId: string) => Promise<number>;
  readonly maxAttempts: (customerId: string) => Promise<number>;
  readonly waitAfterEditMinutes: (customerId: string) => Promise<number>;
  readonly log: (entry: TicketTriageLogEntry) => void;
  readonly now?: () => Date;
  readonly maxJudged?: number;
}

export class TriageFailure extends Error {
  constructor(readonly category: string) {
    super(category);
    this.name = 'TriageFailure';
  }
}

function categoryOf(error: unknown): string {
  if (error instanceof TicketBoardError) return `board_${error.category}`;
  if (error instanceof TicketBoardRefusedError) return error.code;
  if (error instanceof TicketWorkError) return `work_${error.code}`;
  if (error instanceof TriageFailure) return error.category;
  return 'unexpected';
}

type Dispatch<K extends TriageOperation['kind']> = (
  pass: TriagePass,
  record: TicketTriageRecord,
  operation: Extract<TriageOperation, { kind: K }>,
  resumed: boolean,
) => Promise<Extract<OperationResult, { kind: K }>>;

async function createDevelopment(
  pass: TriagePass,
  record: TicketTriageRecord,
  operation: Extract<TriageOperation, { kind: 'create_subitem' | 'create_item' }>,
) {
  const open = record.operations.some(
    (op) =>
      op.kind === 'propose' && 'createdBy' in op.devItem && op.devItem.createdBy === operation.id,
  );
  const result = await reserveSubitem(pass.deps, pass.connection, operation, {
    ticketId: record.ticketId,
    workItemId: null,
    open,
  });
  if (result.kind !== 'created') throw new TriageFailure(result.kind);
  pass.forgetOpenItems();
  return result.id;
}
const DISPATCH: { readonly [K in TriageOperation['kind']]: Dispatch<K> } = {
  create_subitem: async (pass, record, operation) => ({
    kind: 'create_subitem',
    devItemId: await createDevelopment(pass, record, operation),
  }),
  create_item: async (pass, record, operation) => ({
    kind: 'create_item',
    devItemId: await createDevelopment(pass, record, operation),
  }),
  set_ticket_text: async (pass, record, operation) => {
    const ticket = await pass.readTicket(record.ticketId);
    if (ticket.name !== operation.name) {
      if (ticket.name !== operation.original) throw new TriageFailure('summary_changed');
      const detail = summaryDetail(operation.original, ticket.description);
      await pass.boards.setTicketText(
        pass.connection,
        ticket.id,
        { name: operation.name, detail },
        operation.id,
      );
    }
    return { kind: 'set_ticket_text' };
  },
  set_ticket_fields: async (pass, record, operation) => {
    const ticket = await pass.readTicket(record.ticketId);
    const modules = ticket.moduleItemIds.length === 0 && operation.moduleItemIds.length > 0;
    const products = ticket.productItemIds.length === 0 && operation.productItemIds?.length;
    const severity = !ticket.severity && operation.severity;
    if (modules || products || severity)
      await pass.boards.setColumns(
        pass.connection,
        ticket.id,
        {
          on: 'ticket',
          ...(modules && { moduleItemIds: operation.moduleItemIds }),
          ...(products && { productItemIds: operation.productItemIds }),
          ...(severity && { severity }),
        },
        operation.id,
      );
    return { kind: 'set_ticket_fields' };
  },
  set_status: async (pass, record, operation) => {
    const ticket = await pass.readTicket(record.ticketId);
    const applied = isInitialStatus(ticket.status);
    if (applied)
      await pass.boards.setColumns(
        pass.connection,
        ticket.id,
        { on: 'ticket', status: operation.label },
        operation.id,
      );
    return { kind: 'set_status', applied };
  },
  comment: async (pass, record, operation, resumed) => {
    const itemId = operation.on === 'ticket' ? record.ticketId : devItemIdOf(record, operation.on);
    if (itemId === null) throw new TriageFailure('unresolved_item');
    const posted = await postOnce(
      pass.boards,
      pass.connection,
      itemId,
      operation,
      resumed ? record.plannedAt : null,
    );
    return { kind: 'comment', postedAt: posted.createdAt };
  },
  link: async (pass, record, operation) => {
    const ids = operation.devItems.map((ref) => devItemIdOf(record, ref));
    if (ids.includes(null)) throw new TriageFailure('unresolved_item');
    await pass.boards.setTicketLinks(
      pass.connection,
      record.ticketId,
      { add: ids.filter((id) => id !== null), remove: operation.remove },
      operation.id,
    );
    pass.forgetOpenItems();
    return { kind: 'link' };
  },
  propose: async (pass, record, operation) => {
    const devItemId = devItemIdOf(record, operation.devItem);
    if (devItemId === null) throw new TriageFailure('unresolved_item');
    if (!('createdBy' in operation.devItem)) throw new TriageFailure('unresolved_item');
    const key = operation.devItem.createdBy;
    const proposal = await pass.work.propose({
      systemId: pass.connection.systemId,
      key: proposalKeyOf(pass.connection.id, devItemId),
      projectId: operation.projectId,
      kind: operation.workKind,
      title: operation.title,
      description: operation.description,
      expected: operation.expected,
      steps: operation.steps,
      rationale: operation.rationale,
    });
    await pass.deps.links.change(pass.connection.id, key, (current) =>
      current?.proposalId === null
        ? {
            ...current,
            proposalId: proposal.id,
            decision: proposal.decision,
            workItemId: proposal.workItemId,
            open: proposal.decision !== 'declined',
          }
        : null,
    );
    return {
      kind: 'propose',
      proposalId: proposal.id,
      decision: proposal.decision,
      workItemId: proposal.workItemId,
    };
  },
};

function dispatch<K extends TriageOperation['kind']>(
  pass: TriagePass,
  record: TicketTriageRecord,
  operation: Extract<TriageOperation, { kind: K }>,
  resumed: boolean,
): Promise<Extract<OperationResult, { kind: K }>> {
  const run: Dispatch<K> = DISPATCH[operation.kind];
  return run(pass, record, operation, resumed);
}

export class TriagePass {
  readonly boards: TicketBoards;
  readonly work: Pick<TicketWork, 'propose'>;
  private readonly tickets: TriagePassSummary['tickets'][number][] = [];
  private me = '';
  private openItems: Promise<DevItem[]> | null = null;
  private judged = 0;
  private readonly deadline: number;
  private fatal = false;
  private effects: readonly TriageOperation[] = [];

  private effectSummary() {
    return {
      completed: this.effects.filter((op) => op.status === 'done').map((op) => op.id),
      pending: this.effects.filter((op) => op.status === 'planned').map((op) => op.id),
    };
  }

  manual<T>(ticketId: string, operation: 'preview' | 'apply', work: () => Promise<T>): Promise<T> {
    const { id: connectionId, customerId, ticketsBoardId: boardId } = this.connection;
    return withHistory(
      { connectionId, customerId, boardId, ticketId, attemptId: randomUUID(), trigger: 'operator' },
      async () => {
        historyEvent({ stage: 'attempt', operation, result: 'started' });
        try {
          const result = await work();
          historyEvent({
            stage: 'attempt',
            operation,
            result: 'ok',
            ...this.effectSummary(),
            action: operation === 'preview' ? 'review' : 'none',
          });
          return result;
        } catch (error) {
          historyEvent({
            stage: 'attempt',
            operation,
            result: 'failed',
            cause: categoryOf(error),
            ...this.effectSummary(),
            action: 'operator',
          });
          throw error;
        }
      },
    );
  }
  private failures = new Map<string, TicketTriageFailure>();

  constructor(
    readonly deps: TicketTriageDeps,
    readonly connection: TicketBoardConnection,
    private readonly signal: AbortSignal,
  ) {
    this.deadline = this.now().getTime() + 59 * 60_000;
    this.boards = deps.boards;
    this.work = deps.work;
  }

  now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private get stopped(): boolean {
    return this.fatal || this.signal.aborted || this.now().getTime() >= this.deadline;
  }

  private get spent(): boolean {
    return (
      this.deadline - this.now().getTime() < 30 * 60_000 ||
      this.judged >= (this.deps.maxJudged ?? DEFAULT_MAX_JUDGED)
    );
  }

  forgetOpenItems(): void {
    this.openItems = null;
  }

  async readTicket(id: string) {
    const ticket = await this.boards.ticket(this.connection, id);
    if (!ticket) throw new TriageFailure('not_found');
    if (!isLeafTicket(ticket)) throw new TriageFailure('parent_ticket');
    return ticket;
  }
  async run(): Promise<TriagePassSummary> {
    try {
      const me = await this.boards.me(this.connection);
      this.me = me.id;
      const failures = await this.deps.failures.list(this.connection.id);
      this.failures = new Map(failures.map((failure) => [failure.ticketId, failure]));
      for (const record of await this.deps.store.unfinished(this.connection.id))
        await this.attempt(record.ticketId, () => this.resume(record));
      await this.followUps();
      const candidates = this.stopped ? [] : await this.settledCandidates();
      for (const candidate of candidates.toSorted(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
      )) {
        if (this.stopped) break;
        await this.restartIfReset(candidate.id, candidate.status);
        await this.attempt(candidate.id, () => this.first(candidate.id));
      }
      if (!this.stopped) await this.deps.mirror.reconcile(this.connection.id);
      await this.completions();
    } catch (error) {
      this.failed(null, error);
    }
    return { status: this.stopped ? 'stopped' : 'done', tickets: this.tickets };
  }

  private readTickets(ids: readonly string[]) {
    return batched<string, Ticket | null>(
      async () => {
        const read = await this.boards.ticketsRead(this.connection, ids);
        return (id) => ticketFrom(read, id);
      },
      (id) => this.boards.ticket(this.connection, id),
    );
  }

  private readUpdates(asks: readonly UpdatesAsk[]) {
    return batched<UpdatesAsk, readonly TicketUpdate[]>(
      async () => {
        const read = await this.boards.updatesSinceEach(this.connection, asks);
        return (ask) => read.get(ask.itemId) ?? [];
      },
      (ask) => this.boards.updatesSince(this.connection, ask.itemId, ask.at),
    );
  }

  private readStatuses(ids: readonly string[]) {
    return batched<readonly string[], ReadonlyMap<string, string | null>>(
      async () => {
        const read = await this.boards.itemStatuses(this.connection, ids);
        return () => read;
      },
      (some) => this.boards.itemStatuses(this.connection, some),
    );
  }

  private async followUps(): Promise<void> {
    if (this.stopped) return;
    const waiting = await this.deps.store.awaitingReply(this.connection.id);
    const records = waiting.filter((record) => !this.failures.get(record.ticketId)?.givenUpAt);
    if (records.length === 0) return;
    const ticketOf = await this.readTickets(records.map((record) => record.ticketId));
    const asks = records.flatMap((record) => {
      const round = record.questionRounds.at(-1);
      return round ? [{ itemId: record.ticketId, at: round.askedAt }] : [];
    });
    const updatesOf = await this.readUpdates(asks);
    for (const record of records)
      await this.attempt(record.ticketId, () => this.followUp(record, ticketOf, updatesOf));
  }

  private async completions(): Promise<void> {
    if (this.stopped) return;
    const candidates = await this.deps.store.doneCandidates(this.connection.id);
    if (candidates.length === 0) return;
    const ticketOf = await this.readTickets(candidates.map((candidate) => candidate.ticketId));
    const reads = await Promise.allSettled(candidates.map(({ ticketId }) => ticketOf(ticketId)));
    const work = reads.flatMap((read) =>
      read.status === 'fulfilled' && read.value ? linkedWork(this.connection, read.value) : [],
    );
    const statusesOf = await this.readStatuses([...new Set(work)]);
    for (const candidate of candidates)
      await this.step(candidate.ticketId, () => this.finish(candidate, ticketOf, statusesOf));
  }

  private async finish(
    {
      ticketId: id,
      label,
      operationId,
    }: {
      ticketId: string;
      label: string;
      operationId: string;
    },
    ticketOf: (id: string) => Promise<Ticket | null>,
    statusesOf: (ids: readonly string[]) => Promise<ReadonlyMap<string, string | null>>,
  ): Promise<TriageTicketOutcome | null> {
    const ticket = await ticketOf(id);
    if (ticket?.status !== label) {
      await this.retireCompletion(id, operationId);
      return null;
    }
    const work = linkedWork(this.connection, ticket);
    if (work.length === 0) return null;
    const statuses = await statusesOf(work);
    if (!ticketDone(this.connection, ticket, statuses)) return null;
    const current = await this.boards.ticket(this.connection, id);
    if (current?.status !== ticket.status || !ticketDone(this.connection, current, statuses))
      return null;
    await this.boards.setColumns(
      this.connection,
      id,
      { on: 'ticket', status: this.connection.triageLabels.done },
      nameBasedUuid('rogo.product.ticket-done', operationId),
    );
    await this.retireCompletion(id, operationId);
    return 'done';
  }

  private async retireCompletion(id: string, operationId: string) {
    await this.deps.store.change(this.connection.id, id, (current) =>
      current?.pendingDone?.operationId === operationId
        ? { ...documentOf(current), pendingDone: null }
        : null,
    );
  }

  private failed(ticketId: string | null, error: unknown): void {
    const failure = categoryOf(error);
    if (stopsBoard(error)) this.fatal = true;
    if (ticketId !== null) this.tickets.push({ ticketId, outcome: 'failed', failure });
    this.deps.log({
      connectionId: this.connection.id,
      ...(ticketId !== null && { ticketId }),
      outcome: 'failed',
      failure,
    });
  }

  private async step(
    ticketId: string,
    work: () => Promise<TriageTicketOutcome | null>,
    counted = false,
  ): Promise<void> {
    if (this.stopped) return;
    const operation = counted ? 'triage' : 'completion';
    this.effects = [];
    const attemptId = randomUUID();
    const attempt = (this.failures.get(ticketId)?.attempts ?? 0) + 1;
    const { id: connectionId, customerId, ticketsBoardId: boardId } = this.connection;
    await withHistory(
      { connectionId, customerId, ticketId, boardId, attemptId, attempt },
      async () => {
        historyEvent({ stage: 'attempt', operation, result: 'started' });
        try {
          const outcome = await work();
          if (outcome === null) {
            historyEvent({
              stage: 'attempt',
              operation,
              result: 'skipped',
              cause: this.spent ? 'pass_limit' : 'no_change',
              action: 'next_sweep',
            });
            return;
          }
          this.tickets.push({ ticketId, outcome });
          this.deps.log({ connectionId, ticketId, outcome });
          if (counted) await this.forgetFailures(ticketId);
          historyEvent({
            stage: 'attempt',
            operation,
            result: 'ok',
            outcome,
            ...this.effectSummary(),
            action: 'none',
          });
        } catch (error) {
          this.failed(ticketId, error);
          if (counted) await this.noteFailure(ticketId, error);
          const cause = categoryOf(error);
          const failure = this.failures.get(ticketId);
          historyEvent({
            stage: 'attempt',
            operation,
            result: cause === 'stopped' ? 'cancelled' : 'failed',
            cause,
            ...this.effectSummary(),
            retryCount: failure?.attempts ?? 0,
            action: failure?.givenUpAt ? 'operator' : 'next_sweep',
          });
        }
      },
    );
  }

  private async settledCandidates() {
    try {
      const found = await this.boards.candidates(this.connection, this.connection.triageFrom);
      const minutes = await this.deps.waitAfterEditMinutes(this.connection.customerId);
      return settledTickets(
        this.boards,
        this.connection,
        found,
        this.failures,
        minutes,
        this.now().getTime(),
      );
    } catch (error) {
      historyEvent({
        stage: 'poll',
        operation: 'candidates',
        result: 'failed',
        cause: categoryOf(error),
        connectionId: this.connection.id,
        customerId: this.connection.customerId,
        boardId: this.connection.ticketsBoardId,
        action: 'next_sweep',
      });
      throw error;
    }
  }

  private async attempt(
    ticketId: string,
    work: () => Promise<TriageTicketOutcome | null>,
  ): Promise<void> {
    if (this.failures.get(ticketId)?.givenUpAt) return;
    await this.step(ticketId, work, true);
  }

  private async restartIfReset(ticketId: string, status: string | null): Promise<void> {
    const failure = this.failures.get(ticketId);
    if (!failure?.givenUpAt || !failure.labelWritten || !isInitialStatus(status)) return;
    try {
      await this.forgetFailures(ticketId);
    } catch (error) {
      this.failed(ticketId, error);
      historyEvent({
        stage: 'attempt',
        operation: 'reset',
        ticketId,
        connectionId: this.connection.id,
        customerId: this.connection.customerId,
        boardId: this.connection.ticketsBoardId,
        result: 'failed',
        cause: categoryOf(error),
        action: 'next_sweep',
      });
      return;
    }
    this.deps.log({ connectionId: this.connection.id, ticketId, outcome: 'restarted' });
  }

  private async forgetFailures(ticketId: string): Promise<void> {
    if (!this.failures.has(ticketId)) return;
    await this.deps.failures.clear(this.connection.id, ticketId);
    this.failures.delete(ticketId);
  }

  private async noteFailure(ticketId: string, error: unknown): Promise<void> {
    try {
      const previous = this.failures.get(ticketId) ?? null;
      const maxAttempts = await this.deps.maxAttempts(this.connection.customerId);
      const failure = nextFailure(
        previous,
        { connectionId: this.connection.id, ticketId },
        categoryOf(error),
        this.now(),
        maxAttempts,
      );
      if (failure === null) return;
      await this.deps.failures.save(failure);
      this.failures.set(ticketId, failure);
      if (failure.givenUpAt === null || previous?.givenUpAt) return;
      if (await this.writeFailedLabel(failure)) {
        const labelled = { ...failure, labelWritten: true };
        await this.deps.failures.save(labelled);
        this.failures.set(ticketId, labelled);
      }
      this.deps.log({
        connectionId: this.connection.id,
        ticketId,
        outcome: 'gave_up',
        failure: failure.lastFailure,
      });
    } catch (error_) {
      if (stopsBoard(error_)) this.fatal = true;
      this.deps.log({
        connectionId: this.connection.id,
        ticketId,
        outcome: 'failed',
        failure: `failure_not_recorded:${categoryOf(error_)}`,
      });
    }
  }

  private async writeFailedLabel(failure: TicketTriageFailure): Promise<boolean> {
    const label = this.connection.triageLabels.failed;
    if (!label) return false;
    const ticket = await this.boards.ticket(this.connection, failure.ticketId);
    if (!ticket || !isInitialStatus(ticket.status)) return false;
    await this.boards.setColumns(
      this.connection,
      failure.ticketId,
      { on: 'ticket', status: label },
      failedLabelOperationId(failure),
    );
    return true;
  }

  private async resume(record: TicketTriageRecord): Promise<TriageTicketOutcome | null> {
    return this.outcomeOf(await this.apply(record, true), record);
  }

  private outcomeOf(
    applied: TicketTriageRecord,
    before: TicketTriageRecord | null,
  ): TriageTicketOutcome | null {
    if (applied.state === 'planned') return null;
    const reminded =
      before !== null &&
      applied.operations.some((op) => op.kind === 'comment' && op.purpose === 'reminder');
    return reminded ? 'reminded' : applied.state;
  }

  private async first(ticketId: string): Promise<TriageTicketOutcome | null> {
    if (this.spent) return null;
    const known = await this.deps.store.get(this.connection.id, ticketId);
    return known === null ? this.triage(ticketId, null) : null;
  }

  private async followUp(
    record: TicketTriageRecord,
    ticketOf: (id: string) => Promise<Ticket | null>,
    updatesOf: (ask: UpdatesAsk) => Promise<readonly TicketUpdate[]>,
  ): Promise<TriageTicketOutcome | null> {
    const ticket = await ticketOf(record.ticketId);
    if (!ticket || !isLeafTicket(ticket)) return null;
    const round = record.questionRounds.at(-1);
    if (round === undefined) return this.spent ? null : this.triage(record.ticketId, record);
    const ask = { itemId: record.ticketId, at: round.askedAt };
    const replyIn = (updates: readonly TicketUpdate[]) =>
      updates.findLast((update) => update.authorId !== this.me);
    const reply = replyIn(await updatesOf(ask));
    if (reply !== undefined) {
      if (this.spent && record.outcome === 'unsorted') return null;
      return this.triage(record.ticketId, record, reply);
    }
    if (round.remindedAt !== null) return null;
    if (!(await this.reminderDue(round.askedAt))) return null;
    const latest = await this.boards.updatesSince(this.connection, ask.itemId, ask.at);
    return replyIn(latest) ? null : this.remind(record);
  }
  private async reminderDue(at: Date) {
    const days = await this.deps.reminderDays(this.connection.customerId);
    return days > 0 && this.now().getTime() - at.getTime() >= days * DAY_MS;
  }

  private async remind(record: TicketTriageRecord): Promise<TriageTicketOutcome | null> {
    const ticket = await this.boards.ticket(this.connection, record.ticketId);
    if (ticket === null || !isLeafTicket(ticket)) return null;
    const plan = planReminder(ticket, record, this.connection.id);
    const planned = await this.deps.store.change(this.connection.id, record.ticketId, (current) =>
      current?.state === record.state && current.round === record.round
        ? withPlan(current, plan, this.now())
        : null,
    );
    if (planned?.state !== 'planned') return null;
    return this.outcomeOf(await this.apply(planned, false), record);
  }

  private async openDevItems(): Promise<DevItem[]> {
    this.openItems ??= this.boards.openDevItems(this.connection);
    return this.openItems;
  }

  private async evidence(ticketId: string) {
    const ticket = await this.boards.ticket(this.connection, ticketId);
    if (ticket === null || !isLeafTicket(ticket)) return null;
    if (!this.me) {
      const me = await this.boards.me(this.connection);
      this.me = me.id;
    }
    const [updates, openDevItems, under] = await Promise.all([
      this.boards.updatesSince(this.connection, ticketId, new Date(ticket.createdAt.getTime() - 1)),
      this.openDevItems(),
      ticket.parent === null
        ? Promise.resolve([])
        : this.boards.ticketsUnder(this.connection, ticket.parent.id, SIBLING_LIMIT + 1),
    ]);
    const conversation: TicketConversationEntry[] = updates.map((update) => ({
      fromRogo: update.authorId === this.me,
      at: update.createdAt,
      text: update.text,
    }));
    const question: TicketTriageQuestion = {
      customerId: this.connection.customerId,
      ticket,
      conversation,
      modules: this.connection.modules.filter((m) => m.used),
      summaryMaxLength: await this.deps.summaryMaxLength(this.connection.customerId),
      severityLabels: this.connection.severityLabels,
      devTypeLabels: this.connection.devTypeLabels,
      openDevItems,
      siblings: under.filter((other) => other.id !== ticket.id).slice(0, SIBLING_LIMIT),
      readAttachment: (attachmentId) =>
        this.boards.attachment(this.connection, ticket.id, attachmentId),
    };
    return { question, updates };
  }

  private async verdictOf(
    question: TicketTriageQuestion,
    accept: (verdict: TicketTriageVerdict) => string | null,
  ): Promise<TicketTriageVerdict> {
    const refusals: string[] = [];
    const noted = (verdict: TicketTriageVerdict): string | null => {
      const refused = accept(verdict);
      if (refused !== null) refusals.push(refused);
      return refused;
    };
    const first = await this.deps.judge.judge(question, noted, this.signal);
    const refused = (first.ok ? undefined : first.refused) ?? refusals.at(-1);
    const reply =
      !first.ok && first.cause === 'invalid' && refused !== undefined
        ? await this.deps.judge.judge({ ...question, refused }, noted, this.signal)
        : first;
    historyEvent({
      stage: 'decision',
      operation: 'validate',
      result: reply.ok ? 'ok' : 'failed',
      cause: reply.ok ? undefined : reply.cause,
      submitted: reply.ok,
      retry: reply === first ? 0 : 1,
    });
    if (this.stopped || (!reply.ok && reply.cause === 'stopped'))
      throw new TriageFailure('stopped');
    if (reply.ok) return reply.verdict;
    if (reply.cause === 'code_unreadable')
      throw new TriageFailure(codeUnreadableFailure(reply.repositoryIds));
    throw new TriageFailure(`judge_${reply.cause}`);
  }

  private async triage(
    ticketId: string,
    record: TicketTriageRecord | null,
    reply?: TicketUpdate,
  ): Promise<TriageTicketOutcome | null> {
    const evidence = await this.evidence(ticketId);
    if (!evidence || (!record && !isInitialStatus(evidence.question.ticket.status))) return null;
    const prepared = await this.prepare(evidence.question, record, reply);
    if (!prepared) return null;
    const { plan } = prepared;
    const planned = await this.deps.store.change(this.connection.id, ticketId, (current) => {
      if (
        (current?.state ?? null) !== (record?.state ?? null) ||
        (current?.round ?? 0) !== (record?.round ?? 0)
      )
        return null;
      const prior = current && reply ? withReply(current, reply.createdAt) : current;
      return withPlan(prior, plan, this.now());
    });
    if (planned === null) return null;
    return this.outcomeOf(await this.apply(planned, false), record);
  }

  private async prepare(
    question: TicketTriageQuestion,
    record: TicketTriageRecord | null,
    reply?: TicketUpdate,
    roundOverride?: number,
  ) {
    const judging = !record || record.outcome === 'unsorted';
    if (judging && this.spent) return null;
    if (judging) this.judged += 1;
    const view: TriageConnectionView = {
      ...this.connection,
      summaryMaxLength: question.summaryMaxLength,
      openDevItems: question.openDevItems,
    };
    const planOf = (verdict: TicketTriageVerdict | null) =>
      planTriage(question.ticket, verdict, record, view, reply, roundOverride);
    const evaluation: NonNullable<TicketTriageQuestion['evaluation']> = { id: randomUUID() };
    const verdict = judging
      ? await this.verdictOf({ ...question, evaluation }, (candidate) => {
          const result = planOf(candidate);
          return result.ok ? null : result.refused;
        })
      : null;
    const result = planOf(verdict);
    if (!result.ok) throw new TriageFailure('judge_invalid');
    const { plan } = result;
    if (plan === null) return null;
    return {
      plan,
      verdict,
      sources:
        evaluation.findings?.map((f) => ({
          repositoryId: f.repositoryId,
          revision: f.revision,
          paths: [...new Set(f.evidence.map((c) => c.path))],
        })) ?? [],
    };
  }

  async source(ticketId: string) {
    const evidence = await this.evidence(ticketId);
    if (!evidence) throw new TicketBoardRefusedError('NOTHING_TO_DO', 'Choose a leaf ticket.');
    const record = await this.deps.store.get(this.connection.id, ticketId);
    const digest = sha256(canonicalJson({ evidence, record, connection: this.connection }));
    return { ...evidence, record, digest };
  }

  async preview(ticketId: string) {
    const { record, digest, question, updates } = await this.source(ticketId);
    if (record?.state === 'planned') return this.pendingPreview(record, question, digest);
    if (record && !hasOpenRound(record)) return null;
    const asked = record?.questionRounds.at(-1);
    const reply = asked
      ? updates.findLast((u) => u.createdAt > asked.askedAt && u.authorId !== this.me)
      : undefined;
    if (record && !reply) {
      if (!asked || asked.remindedAt || !(await this.reminderDue(asked.askedAt))) return null;
      const plan = planReminder(question.ticket, record, this.connection.id);
      return {
        digest,
        document: withPlan(record, plan, this.now()),
        resumed: false,
        verdict: null,
      };
    }
    const prepared = await this.prepare(question, record, reply);
    if (!prepared) return null;
    const prior = record && reply ? withReply(record, reply.createdAt) : record;
    return {
      digest,
      document: withPlan(prior, prepared.plan, this.now()),
      resumed: false,
      verdict: prepared.verdict,
      sources: prepared.sources,
    };
  }

  private async pendingPreview(
    record: TicketTriageRecord,
    question: TicketTriageQuestion,
    digest: string,
  ) {
    const [first] = unfinishedOperations(record);
    if (
      first?.kind !== 'set_ticket_text' ||
      question.ticket.name === first.name ||
      question.ticket.name === first.original
    )
      return { digest, document: documentOf(record), resumed: true, verdict: null };
    const prepared = await this.replacementPlan(record, question);
    return {
      digest,
      document: withPlan(record, prepared.plan, this.now()),
      resumed: false,
      verdict: prepared.verdict,
      sources: prepared.sources,
    };
  }

  private async recheck(preview: StoredTicketPreview) {
    if (preview.verdict && !preview.sources)
      throw new TicketBoardRefusedError(
        'PREVIEW_STALE',
        'Preview again to verify repository evidence.',
      );
    for (const source of preview.sources ?? []) {
      if (
        !this.connection.modules.some((m) => m.used && m.repositoryId === source.repositoryId) ||
        !(await this.deps.currentEvidence?.(source.repositoryId, source.revision, source.paths))
      )
        throw new TicketBoardRefusedError(
          'PREVIEW_STALE',
          'The cited code changed. Preview this ticket again.',
        );
    }
  }

  async applyPreview(preview: StoredTicketPreview) {
    const { record, digest } = await this.source(preview.ticketId);
    await this.recheck(preview);
    if (digest !== preview.digest)
      throw new TicketBoardRefusedError('PREVIEW_STALE', 'The ticket or its evidence changed.');
    const planned = await this.deps.store.change(
      this.connection.id,
      preview.ticketId,
      (current) => {
        if (canonicalJson(record) !== canonicalJson(current))
          throw new TicketBoardRefusedError('PREVIEW_STALE', 'The triage record changed.');
        return preview.document;
      },
    );
    if (!planned) throw new TriageFailure('not_found');
    const outcome = this.outcomeOf(await this.apply(planned, preview.resumed, true), record);
    await this.deps.failures.clear(this.connection.id, preview.ticketId);
    return outcome;
  }

  private async apply(
    record: TicketTriageRecord,
    resumed: boolean,
    manual = false,
  ): Promise<TicketTriageRecord> {
    try {
      return await this.applyOperations(record, resumed);
    } catch (error) {
      if (!(error instanceof TriageFailure) || error.category !== 'summary_changed') throw error;
      if (manual) throw new TicketBoardRefusedError('PREVIEW_STALE', 'The Summary changed.');
      const replacement = await this.replan(record);
      return this.applyOperations(replacement, false);
    }
  }

  private async replacementPlan(record: TicketTriageRecord, question: TicketTriageQuestion) {
    const prior = record.devItems.length > 0 ? { ...record, outcome: 'unsorted' as const } : null;
    const prepared = await this.prepare(question, prior, undefined, record.round + 1);
    if (!prepared) throw new TriageFailure('summary_changed');
    return prepared;
  }

  private async replan(record: TicketTriageRecord) {
    const evidence = await this.evidence(record.ticketId);
    if (!evidence || this.spent) throw new TriageFailure('summary_changed');
    const prepared = await this.replacementPlan(record, evidence.question);
    const replacement = await this.deps.store.change(
      this.connection.id,
      record.ticketId,
      (current) =>
        current?.state === 'planned' &&
        current.round === record.round &&
        current.operations.every((op) => op.status === 'planned')
          ? withPlan(current, prepared.plan, this.now())
          : null,
    );
    if (!replacement) throw new TriageFailure('summary_changed');
    return replacement;
  }

  private async applyOperations(
    record: TicketTriageRecord,
    resumed: boolean,
  ): Promise<TicketTriageRecord> {
    this.effects = record.operations;
    await this.readTicket(record.ticketId);
    let current = record;
    for (const operation of unfinishedOperations(record)) {
      if (this.stopped) throw new TriageFailure('stopped');
      const fields = {
        operationId: operation.id,
        operation: operation.kind,
        stage: 'effect',
        ticketId: record.ticketId,
        connectionId: this.connection.id,
        customerId: this.connection.customerId,
      };
      historyEvent({ ...fields, result: 'started' });
      const result = await withHistory({ operationId: operation.id }, () =>
        dispatch(this, current, operation, resumed),
      ).catch((error: unknown) => {
        historyEvent({ ...fields, result: 'failed', cause: categoryOf(error) });
        throw error;
      });
      historyEvent({
        ...fields,
        result: 'ok',
        ...('devItemId' in result && { developmentItemId: result.devItemId }),
        ...(result.kind === 'propose' && {
          proposalId: result.proposalId,
          workItemId: result.workItemId,
        }),
        ...(operation.kind === 'set_ticket_fields' && { moduleIds: operation.moduleItemIds }),
      });
      const changed = await this.deps.store.change(this.connection.id, record.ticketId, (stored) =>
        stored === null ? null : withOperationDone(stored, operation.id, result),
      );
      current = changed ?? current;
      this.effects = current.operations;
    }
    return current;
  }
}

export class TicketTriageService {
  constructor(readonly deps: TicketTriageDeps) {}

  async pass(connectionId: string, signal: AbortSignal): Promise<TriagePassSummary> {
    const connection = await this.deps.connections.get(connectionId);
    if (!connection?.enabled || !connection.catchAllItemId)
      return { status: 'disabled', tickets: [] };
    const problems = await connectionScopeProblems(connection, this.deps.scope);
    if (problems.length > 0) {
      this.deps.log({
        connectionId,
        outcome: 'refused',
        problems: [...new Set(problems.map((problem) => problem.code))],
      });
      return { status: 'refused', tickets: [] };
    }
    return new TriagePass(this.deps, connection, signal).run();
  }
}
