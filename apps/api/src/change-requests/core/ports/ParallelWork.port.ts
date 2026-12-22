import type { Viewer } from '../../../shared/core/domain/access-scope.js';
// Published by change requests: design reads contextual work, never the dispatch implementation.
export interface ParallelWork {
  changeRequestId: string;
  displayNumber: string;
  title: string;
  degree: number | null;
  status?: 'pending' | 'ready' | 'unavailable';
  reason: string;
  changes: string;
  files: readonly string[];
  prUrl: string | null;
}
export interface IParallelWork {
  forDesign(changeRequestId: string, viewer: Viewer): Promise<readonly ParallelWork[]>;
}
let implementation: IParallelWork | undefined;
export function registerParallelWork(value: IParallelWork): void {
  implementation = value;
}
export function parallelWorkConfigured(): boolean {
  return implementation !== undefined;
}
export function resetParallelWork(): void {
  implementation = undefined;
}
export async function parallelWorkForDesign(
  changeRequestId: string,
  viewer: Viewer,
): Promise<readonly ParallelWork[]> {
  return implementation === undefined ? [] : implementation.forDesign(changeRequestId, viewer);
}
