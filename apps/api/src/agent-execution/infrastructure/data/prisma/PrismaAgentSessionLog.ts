// The durable agent-session transcript (`_plans/agent-session`, Phase A).
//
// `seq` is assigned in ONE statement — the next value is computed inside the
// INSERT and written into the stored JSON with `jsonb_set` — so the row is
// never observable in a half-built state and a read-then-write race cannot
// leave a gap. Two appends that compute the same next seq collide on the
// composite primary key; that is what the PK is for, and the retry below
// re-reads MAX(seq) rather than silently dropping or reordering an event. One
// process's appends to a key are taken one at a time (`append`), so a collision
// is another process's writer.
//
// Keyed by the session's key (chunk 4b of
// _plans/initiatives-and-epics/detailed-design-stage2.md): a CR ticket's id,
// or `<feature>:<id>`. A ticket's rows also name the ticket, so its log goes
// with it when it is deleted; a feature's rows carry only the key. The key is
// what the stored event's `ticketId` holds.

import type { PrismaClient } from '@prisma/client';
import type { SessionEvent, SessionEventDraft } from '@rogo/api-schemas';
import { sessionEventSchema } from '@rogo/api-schemas';

import { ticketIdOfSessionKey } from '../../../core/domain/session-key.js';
import type { IAgentSessionLog } from '../../../core/ports/AgentSessionLog.port.js';

// How many times an append retries a primary-key collision before giving up.
// Each attempt re-reads MAX(seq), so a genuine concurrent writer resolves on
// the first retry; more than this means something else is wrong, and failing
// loud beats writing the event under a seq that reorders the transcript.
const APPEND_MAX_ATTEMPTS = 5;

interface AppendedRow {
  seq: number;
}

interface EventRow {
  event: unknown;
}

export class PrismaAgentSessionLog implements IAgentSessionLog {
  // The append in flight per key in THIS process, so this process's writers to one key take turns
  // instead of racing for the same seq (see `append`).
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly prisma: PrismaClient) {}

  // One append at a time per key in this process, in arrival order; a failed one does not stop the
  // next. Two writers to one key in one process are common — a hosted session streaming its turn
  // while a route echoes the person's message or a purpose says its event — and left to race, a
  // writer whose every retry lands while the stream's next insert is in flight loses all of its
  // attempts (seen: a run conversation's `turn.owner` and a follow-up's echo, each lost five times
  // in ~8 ms to a scripted turn's back-to-back events). The retry stays for another process's
  // writer (the worker's run threads).
  append(ticketId: string, draft: SessionEventDraft): Promise<SessionEvent> {
    const before = this.tails.get(ticketId) ?? Promise.resolve();
    const next = before.then(
      () => this.appendWithRetry(ticketId, draft),
      // silent-catch-ok: `before` is a settled tail; the previous append's caller saw its failure
      () => this.appendWithRetry(ticketId, draft),
    );
    const settled = next.then(
      () => null,
      // silent-catch-ok: the tail only orders the next append; the caller sees the failure through `next`
      () => null,
    );
    this.tails.set(ticketId, settled);
    void settled.then(() => {
      if (this.tails.get(ticketId) === settled) this.tails.delete(ticketId);
    });
    return next;
  }

  private async appendWithRetry(ticketId: string, draft: SessionEventDraft): Promise<SessionEvent> {
    for (let attempt = 1; attempt <= APPEND_MAX_ATTEMPTS; attempt += 1) {
      try {
        return await this.insert(ticketId, draft);
      } catch (error) {
        if (attempt === APPEND_MAX_ATTEMPTS || !isUniqueViolation(error)) throw error;
      }
    }
    // Unreachable: the loop either returns or rethrows on the last attempt.
    throw new Error('agent session log append exhausted its retries');
  }

  async readSince(ticketId: string, since: number, limit?: number): Promise<SessionEvent[]> {
    const rows = await this.prisma.agentSessionEvent.findMany({
      where: { sessionKey: ticketId, seq: { gt: since } },
      orderBy: { seq: 'asc' },
      ...(limit !== undefined && { take: limit }),
      select: { event: true },
    });
    return parseRows(rows);
  }

  async readLatest(ticketId: string, limit: number): Promise<SessionEvent[]> {
    // Newest-first with a take, then reversed — the caller renders oldest
    // first and pages backwards with readSince.
    const rows = await this.prisma.agentSessionEvent.findMany({
      where: { sessionKey: ticketId },
      orderBy: { seq: 'desc' },
      take: limit,
      select: { event: true },
    });
    return parseRows(rows.toReversed());
  }

  private async insert(ticketId: string, draft: SessionEventDraft): Promise<SessionEvent> {
    // The payload goes in already carrying its ticketId; only `seq` is unknown
    // until the statement runs, so Postgres patches that one key.
    const payload = JSON.stringify({ ...draft, ticketId });
    const ticket = ticketIdOfSessionKey(ticketId);
    const rows = await this.prisma.$queryRaw<AppendedRow[]>`
      WITH next AS (
        SELECT COALESCE(MAX(seq), 0) + 1 AS seq
        FROM agent_execution.agent_session_events
        WHERE session_key = ${ticketId}
      )
      INSERT INTO agent_execution.agent_session_events (session_key, ticket_id, seq, event, created_at)
      SELECT ${ticketId},
             ${ticket}::uuid,
             next.seq,
             jsonb_set(${payload}::jsonb, '{seq}', to_jsonb(next.seq)),
             now()
      FROM next
      RETURNING seq
    `;
    const seq = rows[0]?.seq;
    if (seq === undefined) {
      throw new Error(`agent session log append returned no row for ticket ${ticketId}`);
    }
    // Parsed, not cast: the returned event is the same shape a reader will
    // get back, so an emitter that built a bad draft fails here, at the write,
    // not later at some viewer's projection.
    return sessionEventSchema.parse({ ...draft, ticketId, seq });
  }
}

// Rows are parsed, never cast: a row written under an older shape is dropped
// rather than handed to a client as a malformed event.
function parseRows(rows: EventRow[]): SessionEvent[] {
  const events: SessionEvent[] = [];
  for (const row of rows) {
    const parsed = sessionEventSchema.safeParse(row.event);
    if (parsed.success) events.push(parsed.data);
  }
  return events;
}

// A PK collision reaches us as Prisma's P2002 through the model API, or — for
// the raw INSERT above — as a raw-query failure carrying Postgres SQLSTATE
// 23505. Both mean the same thing: another writer took this seq.
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, meta, message } = error as {
    code?: unknown;
    meta?: { code?: unknown };
    message?: unknown;
  };
  if (code === 'P2002') return true;
  if (meta?.code === '23505') return true;
  return typeof message === 'string' && message.includes('23505');
}
