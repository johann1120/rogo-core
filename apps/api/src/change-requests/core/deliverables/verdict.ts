// The verdict file format — one line the machine reads, then prose for the
// humans. Shared by every producer that writes a verdict (`result.md` of a
// review / confirmation step) and by the one validator that reads it.
//
//   VERDICT: <approved|rejected|completed|abandoned>
//
//   <summary — a producer says what was done; a reviewer gives the
//   rationale; a rejected verdict MUST list specific, actionable changes>

import type { TicketOutcome } from '../../../agent-execution/core/domain/interactive-ticket.js';

export const VERDICT_OUTCOMES: readonly TicketOutcome[] = [
  'approved',
  'rejected',
  'completed',
  'abandoned',
];

const VERDICT_LINE = /^VERDICT:\s*(approved|rejected|completed|abandoned)\s*$/im;

export interface Verdict {
  outcome: TicketOutcome;
  comments?: string;
}

// null when no valid `VERDICT:` line is present — the producer may not have
// finished, so the step stays open.
export function parseVerdict(content: string): Verdict | null {
  const match = VERDICT_LINE.exec(content);
  if (!match?.[1]) return null;
  const outcome = match[1].toLowerCase() as TicketOutcome;
  const comments = content.replace(VERDICT_LINE, '').trim();
  return comments.length > 0 ? { outcome, comments } : { outcome };
}

export function renderVerdict(verdict: Verdict): string {
  const body = verdict.comments?.trim();
  return body === undefined || body === ''
    ? `VERDICT: ${verdict.outcome}\n`
    : `VERDICT: ${verdict.outcome}\n\n${body}\n`;
}

// The shape a producer is told to write — quoted verbatim in instructions
// files and slash commands so the wording never drifts from the parser.
export const VERDICT_FORMAT_DOC = `\`\`\`
VERDICT: <approved|rejected|completed|abandoned>

<summary — a producer says what was done; a reviewer gives the rationale; a
rejected verdict MUST list specific, actionable changes>
\`\`\``;
