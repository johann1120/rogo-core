// The whole of what `pnpm cr:timing <cr>` prints, as one value and one text:
// the CR's timing report, and the intake section when change request intake
// made the CR. The `cr_timing` tool returns the same.

import { type IntakeTiming, renderIntakeTiming } from './intake-timing.js';
import { renderTiming, type TimingReport } from './timing-report.js';

export interface CrTimingView {
  report: TimingReport;
  // The intake that made the CR; null for a CR made any other way.
  intake: IntakeTiming | null;
}

/** The CR's title line, its report, and the intake section after a blank line. */
export function renderCrTiming(view: CrTimingView): string {
  const { report, intake } = view;
  return [
    `CR-${String(report.crNumber)} ${report.title}`,
    renderTiming(report),
    ...(intake === null ? [] : ['', renderIntakeTiming(intake)]),
  ].join('\n');
}
