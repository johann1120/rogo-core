// Immutable bulky evidence, referenced by compact CrState. This is not current progress.
export interface CrEvidenceInput {
  readonly changeRequestId: string;
  readonly generation: number;
  readonly key: string;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
}
export interface ICrEvidence {
  findByKey(
    changeRequestId: string,
    generation: number,
    key: string,
  ): Promise<{
    id: string;
    kind: string;
    payload: Record<string, unknown>;
  } | null>;
  save(input: CrEvidenceInput): Promise<{ id: string; createdAt: string }>;
  load(changeRequestId: string, id: string): Promise<Record<string, unknown>>;
}
let impl: ICrEvidence | undefined;
export function registerCrEvidence(value: ICrEvidence): void {
  impl = value;
}
export function getCrEvidence(): ICrEvidence {
  if (impl === undefined) throw new Error('ICrEvidence not wired.');
  return impl;
}
export function resetCrEvidence(): void {
  impl = undefined;
}
