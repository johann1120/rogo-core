import type { IntakeStatusName } from './wire.js';

export const PROGRESS_STEPS = ['Reading the code', 'Questions', 'Review', 'Approved'] as const;

export function progressStep(
  intake: { status: IntakeStatusName },
  questions: readonly unknown[],
): number {
  switch (intake.status) {
    case 'reading': {
      return 0;
    }
    case 'asking': {
      return 1;
    }
    case 'drafting': {
      return questions.length > 0 ? 1 : 0;
    }
    case 'submitted':
    case 'approving': {
      return 2;
    }
    case 'approved': {
      return 4;
    }
    default: {
      return 2;
    }
  }
}

export function partOf(path: string): string {
  const requirement = /^(C\d+)\.R\d+/.exec(path);
  if (requirement !== null) return `${requirement[1] ?? ''}.requirements`;
  return path;
}

export type PartChangedBy =
  | { type: 'answer'; questionId: string }
  | { type: 'comment' }
  | { type: 'analyst' };

export type PartState = { kind: 'needs' } | { kind: 'changed'; by: PartChangedBy } | null;

export interface PartQuestion {
  id: string;
  answer: unknown;
  affects: readonly string[];
}

export interface PartStateContext {
  waiting: readonly Pick<PartQuestion, 'answer' | 'affects'>[];
  changed: readonly string[];
  questions: readonly PartQuestion[];
  comments: readonly { anchor: string }[];
}

export function partState(part: string, ctx: PartStateContext): PartState {
  if (ctx.waiting.some((q) => q.answer === null && q.affects.some((a) => partOf(a) === part))) {
    return { kind: 'needs' };
  }
  if (!ctx.changed.some((path) => partOf(path) === part)) return null;
  const answered = ctx.questions.findLast(
    (q) => q.answer !== null && q.affects.some((a) => partOf(a) === part),
  );
  if (answered !== undefined) {
    return { kind: 'changed', by: { type: 'answer', questionId: answered.id } };
  }
  if (ctx.comments.some((c) => c.anchor === part)) {
    return { kind: 'changed', by: { type: 'comment' } };
  }
  return { kind: 'changed', by: { type: 'analyst' } };
}
