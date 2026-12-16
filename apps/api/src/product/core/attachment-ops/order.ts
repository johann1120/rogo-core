// All producers run under the product customer lock. Millisecond timestamps therefore encode
// commit order even when the clock stands still or moves backwards; UUID order never decides it.
export function nextAttachmentOpAt(latest: string | null, now: string): string {
  return new Date(
    Math.max(Date.parse(now), latest === null ? Number.NEGATIVE_INFINITY : Date.parse(latest) + 1),
  ).toISOString();
}
