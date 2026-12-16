import { DiagnosticSample, type DiagnosticSnapshot } from './snapshots.js';
export interface RuntimePoolState {
  readonly applicationName: string;
  readonly max: number;
  readonly total: number;
  readonly idle: number;
  readonly waiting: number;
}
export interface RuntimeTransactionDetail {
  readonly pid: number;
  readonly state: string;
  readonly ageMs: number;
  // PostgreSQL's numeric fingerprint, null when compute_query_id is disabled; never query text.
  readonly queryId: string | null;
}
export interface RuntimeTransactions {
  readonly details?: readonly RuntimeTransactionDetail[];
  readonly count: number;
  readonly idleCount: number;
  readonly oldestMs: number;
  readonly oldestIdleMs: number;
}
export interface DatabaseSample {
  readonly applicationPool: RuntimePoolState;
  readonly diagnosticsPool: RuntimePoolState;
  readonly transactions: RuntimeTransactions;
}
export interface DatabaseDiagnosticsSource {
  sample(): Promise<DatabaseSample>;
}
export interface DatabaseDiagnosticsOptions {
  readonly source: DatabaseDiagnosticsSource;
  readonly clock?: () => number;
  readonly staleAfterMs?: number;
  readonly onSample?: (snapshot: DiagnosticSnapshot<DatabaseSample>) => void;
}
export class DatabaseDiagnostics {
  private readonly latest: DiagnosticSample<DatabaseSample>;
  private inflight: Promise<void> | undefined;
  private stopped = false;
  constructor(private readonly options: DatabaseDiagnosticsOptions) {
    this.latest = new DiagnosticSample(options.clock ?? Date.now, options.staleAfterMs ?? 30_000);
  }
  sample(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.inflight ??= this.collect().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }
  read(): DiagnosticSnapshot<DatabaseSample> {
    return this.latest.read();
  }
  stop(): void {
    this.stopped = true;
    this.latest.disable();
  }
  private async collect(): Promise<void> {
    try {
      const value = await this.options.source.sample();
      if (this.stopped) return;
      this.latest.update(
        Object.freeze({
          applicationPool: Object.freeze({ ...value.applicationPool }),
          diagnosticsPool: Object.freeze({ ...value.diagnosticsPool }),
          transactions: Object.freeze({
            ...value.transactions,
            ...(value.transactions.details
              ? {
                  details: Object.freeze(
                    value.transactions.details.map((detail) => Object.freeze({ ...detail })),
                  ),
                }
              : {}),
          }),
        }),
      );
    } catch {
      // silent-catch-ok: diagnostics reports unavailable without leaking query/error text.
      if (!this.stopped) this.latest.fail();
    }
    try {
      this.options.onSample?.(this.read());
    } catch {
      /* silent-catch-ok: telemetry never changes business outcomes. */
    }
  }
}
