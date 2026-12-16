// One answer against one label (_plans/jev/jev-pilots-implementation.md 3.3, 3.4): the point a
// label makes for calibration, and whether the answer's own pick agreed with it. The report reads
// stored rows through it, the evaluation a corpus's cases, so both measure alike.
//
//   Noul   — the point is (P(yes), the label said yes); it agrees when P(yes) ≥ 0.5 is the label.
//   Choice — the point is (top probability, its top option was the label); agrees the same way.
//   Score  — the point is (top level's probability, its top level was the label).
//
// A value that is no answer the question could give (not a boolean for a Noul, not one of its
// options or levels) measures nothing: null.

import type { TimedPoint } from './calibration.js';
import { type Answer, type DecisionQuestion, statisticValue } from './types.js';

export interface Measured {
  readonly point: TimedPoint;
  readonly agrees: boolean;
}

// Whether a value is an answer the question could give: what a label or a corpus case may hold.
export function isAnswerValue(question: DecisionQuestion, value: unknown): boolean {
  switch (question.kind) {
    case 'noul': {
      return typeof value === 'boolean';
    }
    case 'choice': {
      return typeof value === 'string' && question.options.some((o) => o.key === value);
    }
    case 'score': {
      return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value < question.levels.length
      );
    }
  }
}

function topLevel(probabilities: readonly number[]): number {
  return probabilities.indexOf(Math.max(...probabilities));
}

export function measure(
  question: DecisionQuestion,
  answer: Answer,
  value: unknown,
  at: Date,
): Measured | null {
  const p = statisticValue(answer);
  if (p === undefined || !isAnswerValue(question, value)) return null;
  if (answer.kind === 'noul' && typeof value === 'boolean') {
    return { point: { p, yes: value, at }, agrees: answer.pYes >= 0.5 === value };
  }
  if (answer.kind === 'choice') {
    const right = answer.choice === value;
    return { point: { p, yes: right, at }, agrees: right };
  }
  if (answer.kind === 'score') {
    const right = topLevel(answer.probabilities) === value;
    return { point: { p, yes: right, at }, agrees: right };
  }
  return null;
}

// The answer's own pick, for comparing two answers to one question: the top option, the top
// level, or P(yes) ≥ 0.5.
export function pickOf(answer: Answer): string {
  switch (answer.kind) {
    case 'noul': {
      return answer.pYes >= 0.5 ? 'yes' : 'no';
    }
    case 'choice': {
      return answer.choice;
    }
    case 'score': {
      return String(topLevel(answer.probabilities));
    }
  }
}
