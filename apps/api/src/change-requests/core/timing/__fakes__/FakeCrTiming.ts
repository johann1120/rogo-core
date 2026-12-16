// In-memory CrTiming: a test puts the reports and intakes it wants answered;
// any other id answers null, as the Prisma store does for a row that is not there.
// A report put is also a change request a number names (`listByNumber`), in
// `FAKE_TIMING_REPOSITORY_ID` unless the test names one; `putCr` adds a change
// request with no report.

/** The repository a report's change request is in when the test names none. */
export const FAKE_TIMING_REPOSITORY_ID = '00000000-0000-4000-8000-00000000f1e0';

import {
  type CrNumberMatch,
  type CrNumberRow,
  type CrTiming,
  matchOfRows,
} from '../CrTiming.port.js';
import type { IntakeTiming } from '../intake-timing.js';
import type { TimingReport } from '../timing-report.js';
import type { CrTimingView } from '../view.js';

export class FakeCrTiming implements CrTiming {
  private readonly reports = new Map<string, TimingReport>();
  private readonly intakes = new Map<string, IntakeTiming>();
  // CR id → the intake that made it.
  private readonly intakeOfCr = new Map<string, string>();
  private readonly crs = new Map<string, CrNumberRow>();
  // Insertion order as creation time, so "newest first" is "last put first".
  private created = 0;

  /** Answer `report(report.crId)` with this report from now on. */
  put(
    report: TimingReport,
    cr: Partial<Pick<CrNumberRow, 'repositoryId' | 'createdAt'>> = {},
  ): void {
    this.reports.set(report.crId, report);
    this.putCr({
      changeRequestId: report.crId,
      repositoryId: cr.repositoryId ?? FAKE_TIMING_REPOSITORY_ID,
      crNumber: report.crNumber,
      title: report.title,
      status: report.crStatus,
      ...(cr.createdAt !== undefined && { createdAt: cr.createdAt }),
    });
  }

  /** A change request a number names, with or without a report. */
  putCr(row: Omit<CrNumberRow, 'createdAt'> & { createdAt?: Date }): void {
    this.created += 1;
    this.crs.set(row.changeRequestId, {
      ...row,
      createdAt: row.createdAt ?? new Date(Date.UTC(2026, 0, 1) + this.created * 1000),
    });
  }

  /** Answer `intake(timing.intakeId)`, and name it as the intake of each CR it created. */
  putIntake(timing: IntakeTiming): void {
    this.intakes.set(timing.intakeId, timing);
    for (const c of timing.changeRequests) {
      if (c.changeRequestId !== null) this.intakeOfCr.set(c.changeRequestId, timing.intakeId);
    }
  }

  clear(): void {
    this.reports.clear();
    this.intakes.clear();
    this.intakeOfCr.clear();
    this.crs.clear();
  }

  report(changeRequestId: string): Promise<TimingReport | null> {
    return Promise.resolve(this.reports.get(changeRequestId) ?? null);
  }

  view(changeRequestId: string): Promise<CrTimingView | null> {
    const report = this.reports.get(changeRequestId);
    if (report === undefined) return Promise.resolve(null);
    const intakeId = this.intakeOfCr.get(changeRequestId);
    const intake = intakeId === undefined ? null : (this.intakes.get(intakeId) ?? null);
    return Promise.resolve({ report, intake });
  }

  intake(intakeId: string): Promise<IntakeTiming | null> {
    return Promise.resolve(this.intakes.get(intakeId) ?? null);
  }

  async findByNumber(crNumber: number): Promise<CrNumberMatch> {
    return matchOfRows(await this.listByNumber(crNumber));
  }

  listByNumber(crNumber: number, repositoryIds?: readonly string[]): Promise<CrNumberRow[]> {
    return Promise.resolve(
      [...this.crs.values()]
        .filter(
          (row) =>
            row.crNumber === crNumber &&
            (repositoryIds === undefined || repositoryIds.includes(row.repositoryId)),
        )
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    );
  }

  newestPerRepository(repositoryIds: readonly string[]): Promise<Map<string, number>> {
    const asked = new Set(repositoryIds);
    const out = new Map<string, number>();
    for (const row of this.crs.values()) {
      if (!asked.has(row.repositoryId)) continue;
      out.set(row.repositoryId, Math.max(out.get(row.repositoryId) ?? 0, row.crNumber));
    }
    return Promise.resolve(out);
  }
}
