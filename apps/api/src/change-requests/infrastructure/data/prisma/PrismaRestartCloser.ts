// A restart's close (`IRestartCloser`, _plans/activity-data-model.md Phase 6), in one transaction
// under the change request's row lock: the dispositions table, one statement per row. Nothing is
// deleted but the documents index rows of paths the new tree does not carry (the index is the
// "latest by path" view of the current tree; every revision stays). The intake's own facts are not
// touched: its record, tickets and documents are outside runs. What a row's table already says for
// "over" is the word used — a record its run left open `failed` (failure source `cancelled`), a
// ticket `cancelled`, an ask `withdrawn`, a step-in `superseded`, a control input
// `superseded_by_restart`, a base conflict `superseded`, a conversation `closed`, a hosted session
// `ended` (`cancelled`, never resumed), a phase `superseded_at`. The next run's sessions are keyed
// by its run (`stepSessionKey`), so they never land on what this keeps. The legacy review threads
// are not named: no longer written.
//
// `closeEarlierRunsIn` is the same close inside a caller's transaction: the stranded reset
// (`PrismaChangeRequestService.resetStrandedToDraft`) closes in its own.

import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  ClosedRuns,
  CloseEarlierRuns,
  IRestartCloser,
} from '../../../core/ports/RestartCloser.port.js';
import { supersedeOpenInputsIn, withdrawOpenAsksIn } from './PrismaCrStore.js';
import {
  closeOpenAttemptsIn,
  earlierRunAttemptIdsIn,
  intakeAttemptIdsIn,
} from './PrismaCrStoreAttempts.js';
import { closeRunRecordsIn } from './PrismaCrStoreRecords.js';
import { supersedeEarlierRunPhasesIn } from './PrismaCrStoreRuns.js';
import { rebuildDocumentIndexIn } from './PrismaProducedDocumentRepository.js';

// The conversations a run leaves: its thread, and the person's copies of it.
const RUN_PURPOSES = ['headless_run', 'run_copy'];
// A record its run had not finished (`snapshot.ts` OPEN_RECORD_STATUSES).
const OPEN_RECORDS = ['pending', 'in_progress', 'waiting'];
const RESTART_CLOSED_MESSAGE = 'Closed by a restart: its run ended before this attempt finished.';
// `FailureClass` as the operator's cancel writes it (`core/domain/failure-class.ts`).
const RESTART_FAILURE_CLASS = JSON.stringify({
  kind: 'unknown',
  source: 'cancelled',
  detail: 'restart',
});
// How a hosted session's last drive ended that lets the next drive resume it
// (`session-anchor.ts` RESUMABLE); a NULL end resumes too.
const RESUMABLE_ENDS = [
  'idle',
  'interrupted',
  'interrupted_submitted',
  'stepped_in',
  'asked',
  'budget_continuation',
];

export class PrismaRestartCloser implements IRestartCloser {
  constructor(private readonly prisma: PrismaClient) {}

  async openRunConversations(changeRequestId: string, before: Date): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM agent_execution.conversations
      WHERE purpose = ANY(${RUN_PURPOSES}) AND state = 'open'
        AND ref->>'changeRequestId' = ${changeRequestId} AND created_at < ${before}`;
    return rows.map((row) => row.id);
  }

  closeEarlierRuns(input: CloseEarlierRuns): Promise<ClosedRuns> {
    return this.prisma.$transaction(async (tx) => closeEarlierRunsIn(tx, input), {
      timeout: 60_000,
    });
  }
}

function idsOf(rows: readonly { id: string }[]): string[] {
  return rows.map((row) => row.id);
}

// Each statement is written out whole (no table name built at run time), so the schema-reference
// scanner reads every one (`scripts/schema-refs.ts`).
export async function closeEarlierRunsIn(
  tx: Prisma.TransactionClient,
  input: CloseEarlierRuns,
): Promise<ClosedRuns> {
  const { changeRequestId: cr, before } = input;
  const now = new Date();
  await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${cr}::uuid FOR UPDATE`;

  // The attempts, through the CR store's adapter (one-cr-store 10.1): the intake's, and what the
  // earlier runs left.
  const intake = await intakeAttemptIdsIn(tx, cr);
  const records = await earlierRunAttemptIdsIn(tx, cr, before);
  const tickets = idsOf(
    await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM agent_execution.interactive_tickets
      WHERE change_request_id = ${cr}::uuid AND created_at < ${before}
        AND NOT (activity_record_id = ANY(${intake}::uuid[]))`,
  );
  const conversations = await tx.$queryRaw<{ id: string; session_key: string | null }[]>`
    SELECT id, session_key FROM agent_execution.conversations
    WHERE purpose = ANY(${RUN_PURPOSES}) AND ref->>'changeRequestId' = ${cr}
      AND created_at < ${before}`;
  const conversationIds = idsOf(conversations);
  const sessionKeys = [
    ...conversations.flatMap((row) => (row.session_key === null ? [] : [row.session_key])),
    // A CR ticket's hosted session is keyed by the ticket's id.
    ...tickets,
  ];

  const closed = new Map<string, number>();
  const count = (table: string, rows: number): void => {
    closed.set(table, (closed.get(table) ?? 0) + rows);
  };

  // Records and their cascades (sessions, turns, model requests): kept, the old run's. One the
  // run left open (`pending`, `in_progress`, `waiting`) is closed as the operator's cancel closes
  // an attempt — `failed`, failure class unknown/cancelled — since its run will never finish it.
  count(
    'change_requests.activity_records',
    await closeOpenAttemptsIn(tx, records, {
      now,
      openStatuses: OPEN_RECORDS,
      message: RESTART_CLOSED_MESSAGE,
      failureClassJson: RESTART_FAILURE_CLASS,
    }),
  );
  // Tickets: the pending ones cancelled, as `cancelPending` cancels them.
  count(
    'agent_execution.interactive_tickets',
    await tx.$executeRaw`UPDATE agent_execution.interactive_tickets
      SET status = 'cancelled', resolved_at = ${now},
        comments = COALESCE(comments, 'superseded by a restart')
      WHERE id = ANY(${tickets}::uuid[]) AND status = 'pending'`,
  );
  // Asks: the open ones withdrawn — drafted, or asked and never answered (an asked one's ticket is
  // cancelled above, and a withdrawn ask holds no `ask` chat hold open).
  // Through the CR store, in this transaction (one-cr-store Phase 4).
  count('change_requests.cr.asks', await withdrawOpenAsksIn(tx, cr, before));
  // Step-ins: the live ones ended; merge conflicts: the open ones superseded; the functional-area
  // list: back to what intake left, as its next revision (revisions kept). Through the CR store,
  // in this transaction (one-cr-store 6.3, 6.4).
  const closedRecords = await closeRunRecordsIn(tx, cr, before, now);
  count('change_requests.cr.stepIns', closedRecords.stepIns);
  count('change_requests.cr.baseConflicts', closedRecords.baseConflicts);
  // Step comments: kept.
  // Control inputs: the pending ones superseded, through the CR store in this transaction
  // (one-cr-store 6.5).
  count('change_requests.cr.inputs', await supersedeOpenInputsIn(tx, cr, before));
  // The runs' conversations: closed (the caller closed the open ones through `Conversations`
  // first; this closes any that one missed), kept with their transcripts.
  count(
    'agent_execution.conversations',
    await tx.$executeRaw`UPDATE agent_execution.conversations
      SET state = 'closed', session_open = false, closed_at = COALESCE(closed_at, ${now})
      WHERE id = ANY(${conversationIds}::uuid[]) AND state <> 'closed'`,
  );
  // Their hosted sessions: ended and never resumed, as a redo clears an anchor; an end that was
  // not resumable keeps its own reason. Session events: kept.
  count(
    'agent_execution.hosted_sessions',
    await tx.$executeRaw`UPDATE agent_execution.hosted_sessions
      SET status = 'ended', end_reason = 'cancelled', updated_at = ${now}
      WHERE (activity_record_id = ANY(${records}::uuid[]) OR key = ANY(${sessionKeys}::text[]))
        AND (status <> 'ended' OR end_reason IS NULL OR end_reason = ANY(${RESUMABLE_ENDS}))`,
  );
  // Phases: the live ones superseded; readers scope by run.
  // Through the CR store, in this transaction (one-cr-store 6.2).
  count('change_requests.cr.phases', await supersedeEarlierRunPhasesIn(tx, cr, before));
  // Documents: every revision kept; the index rebuilt from the carried paths.
  const index = await rebuildDocumentIndexIn(tx, cr, { before, keepPaths: input.keepPaths });
  count('change_requests.produced_documents', index.removed + index.repointed);
  if (closedRecords.areaListReset) count('change_requests.cr.areaListRevisions', 1);
  // Kept as they are: the evidence (`cr.doc.evidence`), the redos, event_log, notifications, the
  // outbox, model_asks, model_decisions and the decision actions, agent_session_events, the step
  // comments, content refs.
  return { closed: Object.fromEntries(closed), conversationIds };
}
