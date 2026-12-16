// Deterministic ids and shas for fakes — no `Math.random`, so a failing spec
// fails the same way twice.

let _idCounter = 0;
// Embed the v4 version (4xxx) and variant (8xxx) bits so the value passes
// strict UUID validation (e.g. zod 4 `.uuid()`).
export function fakeUuid(): string {
  _idCounter += 1;
  return `00000000-0000-4000-8000-${String(_idCounter).padStart(12, '0')}`;
}

export function resetIdCounter(): void {
  _idCounter = 0;
}

// Deterministic 40-char hex sha for fakes (no Math.random — keeps tests
// reproducible). Counter shared with fakeUuid via _idCounter.
export function fakeSha(): string {
  _idCounter += 1;
  return _idCounter.toString(16).padStart(40, '0');
}
