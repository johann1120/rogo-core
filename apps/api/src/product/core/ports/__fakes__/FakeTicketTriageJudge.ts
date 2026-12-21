import { type TicketTriageVerdict, ticketTriageVerdictSchema } from '@rogo/api-schemas';

import type {
  TicketTriageJudge,
  TicketTriageQuestion,
  TicketTriageReply,
} from '../TicketTriageJudge.port.js';

export type FakeTriageTurn =
  | { readonly reply: unknown }
  | Extract<TicketTriageReply, { ok: false }>;

export class FakeTicketTriageJudge implements TicketTriageJudge {
  readonly questions: TicketTriageQuestion[] = [];
  readonly refusals: string[] = [];
  private readonly turns: FakeTriageTurn[] = [];
  private readonly byTicket = new Map<string, FakeTriageTurn[]>();

  answer(...replies: unknown[]): this {
    this.turns.push(...replies.map((reply) => ({ reply })));
    return this;
  }

  answerFor(ticketId: string, ...replies: unknown[]): this {
    const turns = this.byTicket.get(ticketId) ?? [];
    turns.push(...replies.map((reply) => ({ reply })));
    this.byTicket.set(ticketId, turns);
    return this;
  }

  fail(cause: 'invalid' | 'timeout' | 'failed' | 'no_model'): this {
    this.turns.push({ ok: false, cause });
    return this;
  }

  cannotReadCode(...repositoryIds: string[]): this {
    this.turns.push({ ok: false, cause: 'code_unreadable', repositoryIds });
    return this;
  }

  judge(
    question: TicketTriageQuestion,
    accept: (verdict: TicketTriageVerdict) => string | null,
  ): Promise<TicketTriageReply> {
    this.questions.push(question);
    const turn = this.byTicket.get(question.ticket.id)?.shift() ?? this.turns.shift();
    if (turn === undefined) return Promise.resolve({ ok: false, cause: 'no_model' });
    if ('ok' in turn) return Promise.resolve(turn);
    const parsed = ticketTriageVerdictSchema.safeParse(turn.reply);
    if (!parsed.success) return Promise.resolve({ ok: false, cause: 'invalid' });
    const refused = accept(parsed.data);
    if (refused !== null) {
      this.refusals.push(refused);
      return Promise.resolve({ ok: false, cause: 'invalid' });
    }
    return Promise.resolve({ ok: true, verdict: parsed.data });
  }
}
