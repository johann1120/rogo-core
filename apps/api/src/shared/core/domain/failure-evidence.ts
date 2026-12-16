// What a failure was decided on — a model's reply, a subprocess's output, an HTTP body — kept
// beside the failure (_plans/run-logging/run-logging-and-error-handling.md, the contract's
// "Failures"): bounded, secret-scrubbed, the middle cut and marked so both the start and the end
// survive. Logged and stored whatever `CAPTURE_AGENT_CONTENT` says: that setting governs content
// kept from runs that succeed. Portable: no Node import.

import { scrubSecrets } from './secret-scrub.js';

export const FAILURE_EVIDENCE_MAX_CHARS = 4096;

function cutMarker(cut: number): string {
  return `\n… [${String(cut)} characters cut] …\n`;
}

// `text` scrubbed and, past `max` characters, cut in the middle: the head and the tail kept,
// `… [N characters cut] …` between them. Undefined for an absent or blank text, so a caller can
// spread it as an optional field.
export function failureEvidence(
  text: string | null | undefined,
  max: number = FAILURE_EVIDENCE_MAX_CHARS,
): string | undefined {
  if (text === null || text === undefined || text.trim() === '') return undefined;
  const scrubbed = scrubSecrets(text);
  if (scrubbed.length <= max) return scrubbed;
  // The marker's own length comes out of the budget, so the result never exceeds `max`.
  const room = Math.max(0, max - cutMarker(scrubbed.length).length);
  const head = Math.ceil(room / 2);
  const tail = room - head;
  const cut = scrubbed.length - head - tail;
  return `${scrubbed.slice(0, head)}${cutMarker(cut)}${tail > 0 ? scrubbed.slice(-tail) : ''}`;
}
