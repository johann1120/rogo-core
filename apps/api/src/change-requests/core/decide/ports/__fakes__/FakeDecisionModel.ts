// A decision model in memory: each call takes the next scripted reply for its model (or the
// default answer), and every request is kept so a spec can read what was sent and in what order.

import type { ModelEntryRecord } from '../../../../../models/core/domain/providers/provider.js';
import type { Answer, DecisionQuestion } from '../../types.js';
import type {
  DecisionModelReply,
  DecisionModelRequest,
  IDecisionModel,
} from '../DecisionModel.port.js';

export type ScriptedDecision =
  | DecisionModelReply
  | Error
  // Called with the request; may wait on its signal, or never settle.
  | ((request: DecisionModelRequest) => Promise<DecisionModelReply>);

// `<provider>/<served name>`, as a row names a model.
export function modelKey(entry: ModelEntryRecord): string {
  return `${entry.providerId}/${entry.servedName}`;
}

// A deterministic answer per question: a Choice picks the first option it was sent with 0.7 and
// spreads the rest; a Score puts 0.6 on its first level; a Noul says 0.8.
export function defaultAnswer(question: DecisionQuestion): Answer {
  switch (question.kind) {
    case 'choice': {
      const [first, ...rest] = question.options;
      const probabilities = new Map<string, number>();
      if (first !== undefined) probabilities.set(first.key, rest.length === 0 ? 1 : 0.7);
      for (const option of rest) probabilities.set(option.key, 0.3 / rest.length);
      return {
        kind: 'choice',
        choice: first?.key ?? '',
        probabilities: Object.fromEntries(probabilities),
        confidence: 0.5,
      };
    }
    case 'score': {
      const rest = question.levels.length - 1;
      const probabilities = question.levels.map((_, i) => (i === 0 ? 0.6 : 0.4 / rest));
      return {
        kind: 'score',
        score: probabilities.reduce((sum, p, i) => sum + p * i, 0),
        probabilities,
        legend: [...question.levels],
        confidence: 0.4,
      };
    }
    case 'noul': {
      return { kind: 'noul', pYes: 0.8 };
    }
  }
}

export class FakeDecisionModel implements IDecisionModel {
  readonly requests: {
    model: string;
    questions: DecisionQuestion[];
    state: Record<string, string>;
  }[] = [];
  // Entries (`<provider>/<served name>`) with no route on this box.
  readonly unrouted = new Set<string>();
  private readonly scripts = new Map<string, ScriptedDecision[]>();

  // Replies for one model, taken in order; once they run out, the default answer.
  script(model: string, ...replies: ScriptedDecision[]): this {
    this.scripts.set(model, [...(this.scripts.get(model) ?? []), ...replies]);
    return this;
  }

  hasRoute(model: ModelEntryRecord): Promise<boolean> {
    return Promise.resolve(!this.unrouted.has(modelKey(model)));
  }

  async decide(request: DecisionModelRequest): Promise<DecisionModelReply> {
    const key = modelKey(request.model);
    this.requests.push(
      structuredClone({
        model: key,
        questions: [...request.questions],
        state: { ...request.state },
      }),
    );
    request.signal.throwIfAborted();
    const next = this.scripts.get(key)?.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return await next(request);
    if (next !== undefined) return next;
    return {
      ok: true,
      modelVersion: request.model.servedName,
      answers: Object.fromEntries(request.questions.map((q) => [q.id, defaultAnswer(q)])),
      inputTokens: 300,
      outputTokens: 0,
      // 300 input tokens at $0.042 a million.
      costUsd: 0.000_012_6,
    };
  }
}
