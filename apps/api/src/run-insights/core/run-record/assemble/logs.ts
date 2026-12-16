// Part `logs`: the warn and error lines about the CR — naming its id (and so its workflow id) or
// one of its requests' correlation ids (_plans/failure-logging-and-diagnosis.md, 6.1) — at most
// 2000, from Loki inside its retention. When more matched, the source keeps every error before
// the warns (run-logging 1.3), so a CR's repeated warns never cut its late errors. Lines older than the retention are an expected gap. The
// retention is the stack's (`run-record.logRetentionHours`, matching its Loki), read per record
// and handed in: this folder
// reads no settings.

import { formatDuration } from '@rogo/api-schemas/primitives';

import { blobPart } from '../domain/part.js';
import type { RunLogSource } from '../ports/RunLogSource.port.js';
import {
  type Assembled,
  type CrAssembler,
  type CrInput,
  expectedGap,
  gap,
  NOTHING,
} from './assembler.js';

export const LOGS_KIND = 'logs';
const MAX_LINES = 2000;
const HOUR_MS = 3_600_000;

export function logsAssembler(
  source: RunLogSource,
  now: () => Date,
  retentionMs: () => Promise<number>,
): CrAssembler {
  return {
    kind: LOGS_KIND,
    async assemble({ changeRequestId, attempts }: CrInput): Promise<Assembled> {
      // No attempt, nothing ran: no window to read.
      if (attempts.length === 0) return NOTHING;
      const correlationIds = [
        ...new Set(attempts.flatMap((a) => (a.correlationId === null ? [] : [a.correlationId]))),
      ];
      const retention = await retentionMs();
      const starts = attempts.flatMap((a) => (a.startedAt === null ? [] : [a.startedAt.getTime()]));
      const to = now();
      const from = new Date(Math.min(to.getTime() - HOUR_MS, ...starts));
      const logs = await source.warnAndErrorLines({
        changeRequestId,
        correlationIds,
        from: new Date(Math.max(from.getTime(), to.getTime() - retention)),
        to,
        limit: MAX_LINES,
      });
      if (!logs.available)
        return { parts: [], gaps: [gap(LOGS_KIND, LOGS_KIND, 'unavailable', logs.reason)] };
      const gaps = [];
      if (to.getTime() - from.getTime() > retention) {
        gaps.push(
          expectedGap(
            LOGS_KIND,
            LOGS_KIND,
            'retention',
            // The window as a person says it: whole days as days, anything else as hours.
            `lines older than ${formatDuration(retention, { style: 'daysOrHours' })} are gone`,
          ),
        );
      }
      if (logs.truncated)
        gaps.push(
          expectedGap(LOGS_KIND, LOGS_KIND, 'truncated', `first ${String(MAX_LINES)} lines`),
        );
      const body = Buffer.from(logs.lines.join('\n'), 'utf8');
      return { parts: [{ role: LOGS_KIND, part: blobPart(LOGS_KIND, body) }], gaps };
    },
  };
}
