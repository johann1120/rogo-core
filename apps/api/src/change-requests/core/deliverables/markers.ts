// End-marker files — written into a step folder when the step will never
// deliver its result: `failed.md`, `abandoned.md`, `timed-out.md`. One
// format for all three so a reader (human or reconciler) needs one parser.
//
//   STATUS: <failed|abandoned|timed-out>
//   AT: <ISO timestamp>
//   BY: <who or what decided — a user id, "workflow", "system">
//
//   <reason — free text, may be empty>

import { MARKER_ABANDONED, MARKER_FAILED, MARKER_TIMED_OUT, type MarkerFile } from './layout.js';

export type MarkerStatus = 'failed' | 'abandoned' | 'timed-out';

export const MARKER_FILE_FOR: Record<MarkerStatus, MarkerFile> = {
  failed: MARKER_FAILED,
  abandoned: MARKER_ABANDONED,
  'timed-out': MARKER_TIMED_OUT,
};

export interface Marker {
  status: MarkerStatus;
  at: string; // ISO
  by: string;
  reason: string;
}

const STATUS_LINE = /^STATUS:\s*(failed|abandoned|timed-out)\s*$/im;
const AT_LINE = /^AT:\s*(\S+)\s*$/im;
const BY_LINE = /^BY:(.*)$/im;

export function renderMarker(marker: Marker): string {
  const head = [`STATUS: ${marker.status}`, `AT: ${marker.at}`, `BY: ${marker.by}`].join('\n');
  const reason = marker.reason.trim();
  return reason === '' ? `${head}\n` : `${head}\n\n${reason}\n`;
}

// null when the file does not carry a valid STATUS line.
export function parseMarker(content: string): Marker | null {
  const status = STATUS_LINE.exec(content)?.[1]?.toLowerCase() as MarkerStatus | undefined;
  if (status === undefined) return null;
  const at = AT_LINE.exec(content)?.[1] ?? '';
  const by = (BY_LINE.exec(content)?.[1] ?? '').trim();
  const reason = content.replace(STATUS_LINE, '').replace(AT_LINE, '').replace(BY_LINE, '').trim();
  return { status, at, by, reason };
}

export function markerFileName(status: MarkerStatus): MarkerFile {
  // eslint-disable-next-line security/detect-object-injection -- MarkerStatus union key into a literal map
  return MARKER_FILE_FOR[status];
}
