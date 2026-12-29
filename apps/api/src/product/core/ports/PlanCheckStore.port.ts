// Plan checks kept by their digest (_plans/plans-in-rogo-work-units.md, 4.3): what `plan_file`
// trusts and files, so a check cannot be faked by a skill and one grid is judged once. A check is
// kept under its key — customer, repository, plan path, the plan's digest and the context's — and
// only when the fit judge answered (`fit: checked`); a `not_checked` is asked again next time.

import type { PlanFitResult, PlanGrid, PlanProblem } from '@rogo/api-schemas';

import type { PlanEdge } from '../work/plan-grid-rules.js';

export interface PlanCheckKey {
  readonly customerId: string;
  readonly repositoryId: string;
  readonly planPath: string;
  readonly digest: string;
  readonly contextDigest: string;
}

export interface CurrentPlanCheckRecord extends PlanCheckKey {
  readonly formatVersion: 2;
  readonly scope: {
    readonly clientId: string;
    readonly productId: string;
    readonly projectId: string;
  };
  readonly id: string;
  // The parsed payload the check judged: what a filing files.
  readonly grid: PlanGrid;
  readonly edges: readonly PlanEdge[];
  readonly errors: readonly PlanProblem[];
  readonly warnings: readonly PlanProblem[];
  readonly fit: Extract<PlanFitResult, { status: 'checked' }>;
  readonly createdAt: string;
}

export interface LegacyPlanCheckRecord extends PlanCheckKey {
  readonly formatVersion: 1;
  readonly id: string;
  readonly createdAt: string;
  // Preserved history, never parsed with the current command schemas.
  readonly raw: { readonly grid: unknown; readonly edges: unknown; readonly result: unknown };
}
export type PlanCheckRecord = CurrentPlanCheckRecord | LegacyPlanCheckRecord;
export type PlanCheckKeep = Omit<CurrentPlanCheckRecord, 'id' | 'createdAt' | 'formatVersion'>;

export interface PlanCheckOwner {
  readonly customerId: string;
  readonly projectId: string | null;
}

export interface IPlanCheckStore {
  find(key: PlanCheckKey): Promise<PlanCheckRecord | null>;
  // Another customer's check is not found.
  get(customerId: string, checkId: string): Promise<PlanCheckRecord | null>;
  ownerOf(checkId: string): Promise<PlanCheckOwner | null>;
  // Kept once per key: keeping a key already kept returns the record kept first, unchanged.
  keep(check: PlanCheckKeep): Promise<CurrentPlanCheckRecord>;
}

let implementation: IPlanCheckStore | undefined;
export function registerPlanCheckStore(port: IPlanCheckStore): void {
  implementation = port;
}
export function getPlanCheckStore(): IPlanCheckStore {
  if (!implementation) throw new Error('PlanCheckStore not wired');
  return implementation;
}
export function resetPlanCheckStore(): void {
  implementation = undefined;
}
