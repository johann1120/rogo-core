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

const REQUIREMENTS_PART = /^C\d+\.requirements$/;

export function ownerApproves<R>(
  proposal: { readonly needs?: readonly R[] | undefined },
  cr: { readonly requirements?: readonly R[] | undefined },
): readonly R[] {
  return proposal.needs ?? cr.requirements ?? [];
}

export function needsAreDue(
  intake: { readonly kind: string; readonly purpose: string },
  proposal: {
    readonly verdict?: { readonly outcome?: string | undefined } | undefined;
    readonly epicPlan?: unknown;
    readonly changeRequests?: readonly unknown[] | undefined;
  },
): boolean {
  return (
    intake.kind !== 'epic' &&
    intake.purpose === 'shape' &&
    proposal.verdict?.outcome === 'proceed' &&
    proposal.epicPlan === undefined &&
    proposal.changeRequests?.length === 1
  );
}

export function mustBeSubmittedAgain(
  intake: { readonly kind: string; readonly purpose: string },
  proposal: Parameters<typeof needsAreDue>[1] & { readonly needs?: unknown },
): boolean {
  return needsAreDue(intake, proposal) && proposal.needs === undefined;
}

export function changedForReview(
  changed: readonly string[],
  proposal: {
    readonly needs?: readonly unknown[] | undefined;
    readonly changeRequests?: readonly { readonly key: string }[] | undefined;
  },
): string[] {
  const keys = (proposal.changeRequests ?? []).map((cr) => cr.key);
  const marked = changed.flatMap((path) => {
    if (path === 'needs') return keys.map((key) => `${key}.requirements`);
    if (proposal.needs !== undefined && REQUIREMENTS_PART.test(partOf(path))) return [];
    return [path];
  });
  return [...new Set(marked)];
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
