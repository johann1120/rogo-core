// A plan's filing (_plans/plans-in-rogo-work-units.md, 5.6): the plan's identity — customer,
// repository, plan path and digest — reserved first under the customer's lock, and what it filed
// written last. Between the two, every write the filing makes carries its own receipt
// (`<digest>:<ref>`), so a retry resumes where a failure stopped and a repeat of a filed plan
// returns what was filed and files nothing new.

export interface PlanFilingKey {
  readonly customerId: string;
  readonly repositoryId: string;
  readonly planPath: string;
  readonly digest: string;
}

export interface PlanFiled {
  readonly formatVersion: 2;
  readonly areas: readonly { ref: string; areaId: string; created: boolean }[];
  readonly workItems: readonly { ref: string; workItemId: string; created: boolean }[];
  readonly dependencies: readonly { later: string; earlier: string; note: string | null }[];
}
interface FilingIdentity extends PlanFilingKey {
  readonly id: string;
  readonly checkId: string;
  readonly by: string;
  readonly status: 'filing' | 'filed';
  readonly createdAt: string;
  readonly filedAt: string | null;
}
export interface CurrentPlanFilingRecord extends FilingIdentity {
  readonly formatVersion: 2;
  readonly filed: PlanFiled | null;
}
export interface LegacyPlanFilingRecord extends FilingIdentity {
  readonly formatVersion: 1;
  // The original result is retained unchanged, including feature ids and receipts.
  readonly filed: unknown;
}
export type PlanFilingRecord = CurrentPlanFilingRecord | LegacyPlanFilingRecord;

export interface IPlanFilingStore {
  // The filing reserved for this plan identity, or a new one reserved now (`reserved: true`).
  reserve(
    input: PlanFilingKey & { readonly checkId: string; readonly by: string },
  ): Promise<{ filing: CurrentPlanFilingRecord; reserved: boolean }>;
  // Written last, once: a second completion returns the first, unchanged (`completed: false`).
  complete(
    customerId: string,
    filingId: string,
    filed: PlanFiled,
  ): Promise<{ filing: CurrentPlanFilingRecord; completed: boolean }>;
  // Operational preflight: all incomplete reservations, version tagged, never resumed here.
  unfinished(customerId?: string): Promise<PlanFilingRecord[]>;
  // Every filing of one plan file, whatever its digest, oldest first.
  ofPlan(customerId: string, repositoryId: string, planPath: string): Promise<PlanFilingRecord[]>;
}

let implementation: IPlanFilingStore | undefined;
export function registerPlanFilingStore(port: IPlanFilingStore): void {
  implementation = port;
}
export function getPlanFilingStore(): IPlanFilingStore {
  if (!implementation) throw new Error('PlanFilingStore not wired');
  return implementation;
}
export function resetPlanFilingStore(): void {
  implementation = undefined;
}
