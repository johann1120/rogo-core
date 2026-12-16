export interface DiagnosticSnapshot<T> {
  readonly status: 'missing' | 'fresh' | 'stale' | 'disabled' | 'unavailable';
  readonly sampledAt: number | null;
  readonly ageMs: number | null;
  readonly value: T | null;
}
// A failed collection retains the last usable value, never presents it as fresh.
export class DiagnosticSample<T> {
  private value: T | null = null;
  private sampledAt: number | null = null;
  private unavailable = false;
  private disabled = false;
  constructor(
    private readonly now: () => number,
    private readonly staleAfterMs: number,
  ) {
    if (staleAfterMs <= 0 || !Number.isFinite(staleAfterMs))
      throw new RangeError('Diagnostic freshness must be positive');
  }
  update(value: T): void {
    this.value = value;
    this.sampledAt = this.now();
    this.unavailable = false;
    this.disabled = false;
  }
  fail(): void {
    this.unavailable = true;
  }
  disable(): void {
    this.disabled = true;
  }
  read(): DiagnosticSnapshot<T> {
    const ageMs = this.sampledAt === null ? null : Math.max(0, this.now() - this.sampledAt);
    let status: DiagnosticSnapshot<T>['status'] = 'fresh';
    if (this.disabled) status = 'disabled';
    else if (this.unavailable) status = 'unavailable';
    else if (this.sampledAt === null) status = 'missing';
    else if (ageMs !== null && ageMs > this.staleAfterMs) status = 'stale';
    return { status, sampledAt: this.sampledAt, ageMs, value: this.value };
  }
}
