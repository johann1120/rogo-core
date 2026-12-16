// Native area cohesion/deliverability question. The adapter owns model access; core owns
// coverage, verdict meaning and retry. Multiple area links never imply multiple deliveries.

import type { PlanFitAnswer } from '@rogo/api-schemas';

// Captured native hierarchy and each work item's complete area set.
export interface PlanFitQuestion {
  readonly scope: {
    readonly clientId: string;
    readonly customerId: string;
    readonly repositoryId: string;
  };
  readonly formatVersion: 2;
  readonly planTitle: string;
  readonly phases: readonly {
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    readonly workItemRef: string;
  }[];
  readonly areas: readonly {
    readonly ref: string;
    readonly title: string;
    // The existing area it names; null for a new one.
    readonly areaId: string | null;
    readonly parentRef: string | null;
    readonly description: string | null;
  }[];
  readonly workItems: readonly {
    readonly ref: string;
    readonly productAreaRefs: readonly string[];
    readonly kind: string;
    readonly title: string;
    readonly description: string;
    readonly guidance: string;
    readonly phaseIds: readonly string[];
  }[];
  readonly existing: readonly {
    readonly id: string;
    readonly title: string;
    readonly parentId: string | null;
    readonly path: readonly string[];
    readonly description: string | null;
    readonly openWorkItems: readonly { readonly displayNumber: string; readonly title: string }[];
  }[];
  // Why the last answer was refused, for the next try.
  readonly refused?: string;
}

export type PlanFitReply =
  | { readonly ok: true; readonly answer: PlanFitAnswer }
  | {
      readonly ok: false;
      // `invalid`: the answer was refused (by its shape or by `accept`).
      readonly cause: 'invalid' | 'timeout' | 'failed' | 'no_model';
    };

export interface PlanFitJudge {
  // `accept` is the caller's check of an answer that fits the schema: null takes it, a string is
  // why it is refused (the answer is then `invalid`).
  judge(
    question: PlanFitQuestion,
    accept: (answer: PlanFitAnswer) => string | null,
    signal?: AbortSignal,
  ): Promise<PlanFitReply>;
}

let implementation: PlanFitJudge | undefined;
export function registerPlanFitJudge(port: PlanFitJudge): void {
  implementation = port;
}
export function getPlanFitJudge(): PlanFitJudge {
  if (!implementation) throw new Error('PlanFitJudge not wired');
  return implementation;
}
export function resetPlanFitJudge(): void {
  implementation = undefined;
}
