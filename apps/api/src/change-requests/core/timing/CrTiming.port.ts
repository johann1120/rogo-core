// Where a change request's wall clock and its tokens went, for whoever asks:
// `pnpm cr:timing` and the change request agent interface's `cr_timing` tool
// (_plans/change-request-agent-interface.md, step 1.4). The store reads the
// rows; `buildTimingReport` / `buildIntakeTiming` make every number; the pure
// `renderCrTiming` (view.ts) turns a view into the text the script prints.

import type { IntakeTiming } from './intake-timing.js';
import type { TimingReport } from './timing-report.js';
import type { CrTimingView } from './view.js';

/** The change requests a bare CR number names — numbers are per repository. */
export type CrNumberMatch =
  | { kind: 'one'; changeRequestId: string }
  | { kind: 'none' }
  | { kind: 'many'; count: number };

/** One change request a number names: what `find_cr` lists before it adds names from the org. */
export interface CrNumberRow {
  changeRequestId: string;
  repositoryId: string;
  crNumber: number;
  title: string;
  status: string;
  createdAt: Date;
}

export interface CrTiming {
  /** The CR's timing report; null when there is no change request with that id. */
  report(changeRequestId: string): Promise<TimingReport | null>;
  /** The report and the intake section after it; null when there is no such CR. */
  view(changeRequestId: string): Promise<CrTimingView | null>;
  /** One change request intake's run alone (`--intake`); null when there is no such intake. */
  intake(intakeId: string): Promise<IntakeTiming | null>;
  /** The change requests with this number, across repositories. */
  findByNumber(crNumber: number): Promise<CrNumberMatch>;
  /** Every change request with this number, across repositories, finished ones too, newest first. */
  listByNumber(crNumber: number, repositoryIds?: readonly string[]): Promise<CrNumberRow[]>;
  /** Each repository's newest change request number, over the repositories given. */
  newestPerRepository(repositoryIds: readonly string[]): Promise<Map<string, number>>;
}

let _impl: CrTiming | undefined;

export function registerCrTiming(impl: CrTiming): void {
  _impl = impl;
}

export function getCrTiming(): CrTiming {
  if (!_impl) throw new Error('CrTiming not wired. Call wireApiPorts() first.');
  return _impl;
}

export function resetCrTiming(): void {
  _impl = undefined;
}

/** What a bare number names, from the rows `listByNumber` answers. */
export function matchOfRows(rows: readonly CrNumberRow[]): CrNumberMatch {
  const [first] = rows;
  if (first === undefined) return { kind: 'none' };
  return rows.length > 1
    ? { kind: 'many', count: rows.length }
    : { kind: 'one', changeRequestId: first.changeRequestId };
}
