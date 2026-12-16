import type { CrEvidenceRef, CrStateInput } from '@rogo/api-schemas';

export interface CrInputReceipt {
  accepted: boolean;
  inputId: string;
  generation: number;
  seq: number;
  reason?: string;
  applied?: boolean;
}
// `superseded_by_restart`: still pending when a restart closed its run
// (_plans/activity-data-model.md Phase 6); final, never delivered to the next run.
export type CrInputDisposition =
  | 'pending'
  | 'accepted'
  | 'applied'
  | 'refused'
  | 'superseded_by_restart';
export interface CrControlInputRow {
  createdAt: string;
  changeRequestId: string;
  input: CrStateInput;
  data: Record<string, unknown>;
  disposition: CrInputDisposition;
  receipt: CrInputReceipt | null;
}
export interface ICrControlInputs {
  create(
    row: Pick<CrControlInputRow, 'changeRequestId' | 'input' | 'data'>,
  ): Promise<CrControlInputRow>;
  findBySource(changeRequestId: string, source: CrEvidenceRef): Promise<CrControlInputRow | null>;
  read(changeRequestId: string, inputId: string): Promise<CrControlInputRow | null>;
  record(changeRequestId: string, inputId: string, receipt: CrInputReceipt): Promise<void>;
  pending(limit: number): Promise<CrControlInputRow[]>;
}

let implementation: ICrControlInputs | undefined;
export function registerCrControlInputs(value: ICrControlInputs): void {
  implementation = value;
}
export function getCrControlInputs(): ICrControlInputs {
  if (implementation === undefined) throw new Error('ICrControlInputs not wired');
  return implementation;
}
export function resetCrControlInputs(): void {
  implementation = undefined;
}
