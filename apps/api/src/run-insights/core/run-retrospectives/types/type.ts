// A retrospective type (_plans/cr-retro/run-retrospective-service.md, "Retrospective types"): what
// one standard look back at a run looks at — its categories, the rule checks it runs first as
// evidence, the analysis kind it asks, and when it runs. A new type is one module and one
// registration line (std.solid-in-run-services); its kind joins the one kinds factory.

import type { AnalysisKind } from '../../run-analysis/kinds/kind.js';
import type { RetrospectivePayload } from '../payload.js';

// How a CR ended, for a retrospective's trigger.
export const CR_ENDS = ['completed', 'failed', 'cancelled'] as const;
export type CrEnd = (typeof CR_ENDS)[number];

// `auto`: runs by itself; `offered`: the person may pick it; `manual`: only by hand.
export type RetrospectiveTrigger = 'auto' | 'offered' | 'manual';

export interface RunRetrospectiveType<TCategory extends string = string> {
  // Versioned, and the id of its analysis kind: `workflow_improvement@1`.
  readonly id: string;
  readonly title: string;
  // One line, shown on the page.
  readonly purpose: string;
  // The question its analysis asks.
  readonly question: string;
  readonly categories: readonly TCategory[];
  // Run first, as evidence: a check set's name or check ids.
  readonly checks: string | readonly string[];
  readonly kind: AnalysisKind<RetrospectivePayload<TCategory>>;
  readonly runs: Readonly<Record<CrEnd, RetrospectiveTrigger>>;
}

export class RetrospectiveTypeRegistry {
  private readonly types = new Map<string, RunRetrospectiveType>();

  register<TCategory extends string>(type: RunRetrospectiveType<TCategory>): this {
    if (this.types.has(type.id)) {
      throw new Error(`retrospective type "${type.id}" is already registered`);
    }
    if (type.kind.id !== type.id) {
      throw new Error(
        `retrospective type "${type.id}" asks kind "${type.kind.id}"; they share an id`,
      );
    }
    this.types.set(type.id, type);
    return this;
  }

  get(id: string): RunRetrospectiveType | null {
    return this.types.get(id) ?? null;
  }

  // In registration order.
  all(): readonly RunRetrospectiveType[] {
    return [...this.types.values()];
  }
}
