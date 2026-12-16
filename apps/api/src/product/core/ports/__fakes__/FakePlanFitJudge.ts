// The fit judge's fake: answers from a queue (an answer, or a reply that is not one), applying the
// caller's `accept` as the real adapter's `ask()` does — a refused answer is `invalid`. Records
// every question it was asked.

import type { PlanFitAnswer } from '@rogo/api-schemas';

import type { PlanFitJudge, PlanFitQuestion, PlanFitReply } from '../PlanFitJudge.port.js';

export type FakeFitTurn = PlanFitAnswer | Extract<PlanFitReply, { ok: false }>;

export class FakePlanFitJudge implements PlanFitJudge {
  readonly questions: PlanFitQuestion[] = [];
  readonly refusals: string[] = [];
  private readonly turns: FakeFitTurn[];

  constructor(turns: readonly FakeFitTurn[] = []) {
    this.turns = [...turns];
  }

  answer(...turns: FakeFitTurn[]): this {
    this.turns.push(...turns);
    return this;
  }

  judge(
    question: PlanFitQuestion,
    accept: (answer: PlanFitAnswer) => string | null,
  ): Promise<PlanFitReply> {
    this.questions.push(question);
    const turn = this.turns.shift();
    if (turn === undefined) return Promise.resolve({ ok: false, cause: 'no_model' });
    if ('ok' in turn) return Promise.resolve(turn);
    const refused = accept(turn);
    if (refused !== null) {
      this.refusals.push(refused);
      return Promise.resolve({ ok: false, cause: 'invalid' });
    }
    return Promise.resolve({ ok: true, answer: turn });
  }
}
