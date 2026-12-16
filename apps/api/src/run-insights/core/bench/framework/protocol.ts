// What a bench process and its `cr-test` children say to whoever runs them (post-deploy-bench 2.2,
// 3.4): one structured line per fact, `ROGO-BENCH <json>`, at a line's first column — never a
// sentence a parent has to match. A parent (the bench over its `cr-test` children, the api's runner
// over the bench) reads every such line of the child's output as it comes, and ignores the rest.
//
//   ROGO-BENCH {"event":"run","runId":…,"suite":…,"stack":…,"label":…}            the run began
//   ROGO-BENCH {"event":"cr","runId":…,"scenario":…,"crId":…,"crNumber":…}         a CR was made
//   ROGO-BENCH {"event":"intake","runId":…,"scenario":…,"intakeId":…}               an intake was made
//   ROGO-BENCH {"event":"report","runId":…,"json":<path>,"markdown":<path>}         the report is written
//   ROGO-BENCH {"event":"verdict","runId":…,"verdict":…,"decidedBy":…,"reason":…}  the run's verdict
//
// A `cr-test` child prints `cr` and `intake` lines only when it is given `--bench-run <id>`; its
// verdict stays the JSON block it prints last (`lastVerdict`), which carries a typed `cause` on a
// failure.

import { isRecord } from '@rogo/api-schemas/primitives';
import {
  BENCH_FAILURE_CAUSES,
  BENCH_VERDICTS,
  type BenchFailureCause,
  type BenchVerdict,
} from './domain.js';

export const BENCH_LINE_PREFIX = 'ROGO-BENCH ';

export type BenchEvent =
  | { event: 'run'; runId: string; suite: string; stack: string; label: string }
  | { event: 'cr'; runId: string; scenario: string; crId: string; crNumber: number }
  | { event: 'intake'; runId: string; scenario: string; intakeId: string }
  | { event: 'report'; runId: string; json: string; markdown: string }
  | {
      event: 'verdict';
      runId: string;
      verdict: BenchVerdict;
      decidedBy: string;
      reason: string;
    };

/** One event as the line a process prints. */
export function benchLine(event: BenchEvent): string {
  return `${BENCH_LINE_PREFIX}${JSON.stringify(event)}`;
}

function isBenchEvent(value: unknown): value is BenchEvent {
  if (!isRecord(value) || typeof value['runId'] !== 'string') return false;
  const fields = new Map(Object.entries(value));
  const text = (key: string): boolean => typeof fields.get(key) === 'string';
  switch (value['event']) {
    case 'run': {
      return text('suite') && text('stack') && text('label');
    }
    case 'cr': {
      return text('scenario') && text('crId') && typeof value['crNumber'] === 'number';
    }
    case 'intake': {
      return text('scenario') && text('intakeId');
    }
    case 'report': {
      return text('json') && text('markdown');
    }
    case 'verdict': {
      return (
        (BENCH_VERDICTS as readonly unknown[]).includes(value['verdict']) &&
        text('decidedBy') &&
        text('reason')
      );
    }
    default: {
      return false;
    }
  }
}

/** Every well-formed event line of `output`, in order; any other line is not the protocol's. */
export function benchEventsOf(output: string): BenchEvent[] {
  return output.split('\n').flatMap((line) => {
    if (!line.startsWith(BENCH_LINE_PREFIX)) return [];
    try {
      const parsed: unknown = JSON.parse(line.slice(BENCH_LINE_PREFIX.length));
      return isBenchEvent(parsed) ? [parsed] : [];
    } catch {
      // silent-catch-ok: a line that is not JSON is not the protocol's; the parent ignores it.
      return [];
    }
  });
}

// ── a cr-test child's verdict ───────────────────────────────────────────────

export interface ChildVerdict {
  verdict?: string;
  reason?: string;
  crId?: string;
  crNumber?: number;
  // The typed cause of a FAIL (post-deploy-bench 2.2); absent on a child from before.
  cause?: string;
  step?: string;
}

/** The verdict a cr-test run printed last: the JSON block that starts at a line's first column. */
export function lastVerdict(output: string): ChildVerdict | null {
  const lines = output.split('\n');
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    if (lines.at(at)?.startsWith('{') !== true) continue;
    try {
      return JSON.parse(lines.slice(at).join('\n')) as ChildVerdict;
    } catch {
      // silent-catch-ok: a `{` line that does not start a JSON block (the timing table above the
      // verdict) — the search goes on upwards.
    }
  }
  return null;
}

/** A child verdict's `cause`, when it is one the bench knows. */
export function causeOf(verdict: ChildVerdict | null): BenchFailureCause | undefined {
  const cause = verdict?.cause;
  return BENCH_FAILURE_CAUSES.find((known) => known === cause);
}
