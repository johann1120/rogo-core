// The size rules every fact follows (rogo-mvp `_plans/cr-retro/detailed-design.md` §4,
// "Line budget" and "Free text is scrubbed and capped").
//
// Docker splits a stdout line over 16 KiB into partial messages, and Alloy reads container
// logs through `loki.source.docker`, so a longer line reaches the admin as fragments and is
// quarantined. Every fact therefore serialises to at most `AUDIT_LINE_MAX_BYTES`: each array
// has a cap and a total beside it, free text has a cap, and an emitter that would still go
// over drops its optional arrays and says `truncated: true`. Each type's spec builds a payload
// at its caps and asserts the size.

export const AUDIT_LINE_MAX_BYTES = 12 * 1024;

// Text a PERSON typed — redo instructions, ticket comments, override reasons. Long enough
// to answer "what did a person have to do by hand".
export const PERSON_TEXT_MAX = 2000;
// Text a MODEL or the system wrote — error messages, rejection reasons.
export const MODEL_TEXT_MAX = 500;

/**
 * `text` cut to `max` characters, with an ellipsis when it was longer. Emitters run every
 * free-text field through this (after scrubbing secrets) so a long value is shortened,
 * never quarantined.
 */
export function capText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** The first `max` items and how many there were. */
export function capList<T>(items: readonly T[], max: number): { items: T[]; total: number } {
  return { items: items.slice(0, max), total: items.length };
}

// What a payload may take of the line: the envelope (ids, subject, source, pino's own keys)
// stays under 2 KiB, so a payload within this keeps the line within AUDIT_LINE_MAX_BYTES.
export const AUDIT_PAYLOAD_MAX_BYTES = 10 * 1024;

/**
 * `payload` made to fit `AUDIT_PAYLOAD_MAX_BYTES`: while its JSON is too long, each of the
 * named arrays is halved (from the end), and the result says `truncated: true`. The totals
 * beside the arrays are the emitter's and stay as they were, so a reader still knows how
 * many there were. Arrays emptied and still too long — only free text is left, which has
 * its own caps — the payload goes out as it is.
 */
function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

export function fitPayload<T extends object>(payload: T, arrayKeys: readonly (keyof T)[]): T {
  if (bytes(payload) <= AUDIT_PAYLOAD_MAX_BYTES) return payload;
  const out: Record<string, unknown> = { ...payload, truncated: true };
  for (;;) {
    let shrunk = false;
    for (const key of arrayKeys) {
      const items = out[key as string];
      if (Array.isArray(items) && items.length > 0) {
        out[key as string] = items.slice(0, Math.floor(items.length / 2));
        shrunk = true;
      }
    }
    if (!shrunk || bytes(out) <= AUDIT_PAYLOAD_MAX_BYTES) return out as T;
  }
}
