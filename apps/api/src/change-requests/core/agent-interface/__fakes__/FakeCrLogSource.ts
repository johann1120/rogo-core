// CrLogSource in memory: canned lines per id — a correlation id, a CR id or a workflow id — found
// by any id the query names (its CR id, its workflow id, its correlation ids, in that order) and
// cut to its limit, the way the Loki adapter answers. `unavailable(reason)` makes every read a gap.
// Every query is kept, so a spec can read the window and ids it was asked for.
//
// `add` holds warn-and-worse lines; `addBelowWarn` holds lines under warn (info, debug), which only
// `attemptLines` reads, as Loki's level selector would. Every line gets the next timestamp in the
// order added, so `attemptLines` merges by time the way the adapter does.
//
// `narrativeLines` (run-logging 1.3) reads the warn-and-worse lines, the below-warn ones too at
// `info` or `debug`, and the audit lines (`addAudit`) too with `narrative`, merged by time. Its
// `error` reads as `warn` here: the fake holds no level finer than "warn or worse".
//
// `pageLines` (cr-assist-tool-limits 2.3) reads as `narrativeLines` does — or, with `attempt`, the
// lines naming that attempt's ids instead of the CR's — in time order (`compareTimedLines`), from
// its cursor, through the port's own `pageFrom`. `addAt` holds a line at a chosen timestamp, so
// lines can share one; every other line's timestamp is its place in the order added.

import {
  type CrAttemptLogQuery,
  type CrAttemptLogs,
  type CrLogEntry,
  type CrLogPage,
  type CrLogPageQuery,
  type CrLogQuery,
  type CrLogSource,
  type CrLogs,
  type CrNarrativeLogQuery,
  compareTimedLines,
  pageFrom,
} from '../CrLogSource.port.js';

interface Held {
  at: number;
  // The timestamp in nanoseconds, as text; the place in the order added unless set by `addAt`.
  ns?: string;
  line: string;
  warnOrWorse: boolean;
  audit?: boolean;
}

export class FakeCrLogSource implements CrLogSource {
  readonly queries: CrLogQuery[] = [];
  readonly attemptQueries: CrAttemptLogQuery[] = [];
  readonly narrativeQueries: CrNarrativeLogQuery[] = [];
  readonly pageQueries: CrLogPageQuery[] = [];
  private readonly byId = new Map<string, Held[]>();
  private reason: string | null = null;
  private clock = 0;

  constructor(private retention = 72 * 3_600_000) {}

  // Lines the store holds that name one id (a correlation id, a CR id or a workflow id), in order.
  add(id: string, ...lines: string[]): this {
    return this.hold(id, lines, true);
  }

  // Lines under warn that name one id: read by `attemptLines` alone.
  addBelowWarn(id: string, ...lines: string[]): this {
    return this.hold(id, lines, false);
  }

  // Audit lines (kind "audit") that name one id: read by `narrativeLines` with `narrative` alone.
  addAudit(id: string, ...lines: string[]): this {
    return this.hold(id, lines, false, true);
  }

  // One line at a chosen timestamp (ns): lines may share one. `kind` as `add`, `addBelowWarn`,
  // `addAudit`.
  addAt(
    id: string,
    ns: bigint,
    line: string,
    kind: 'warn' | 'below_warn' | 'audit' = 'warn',
  ): this {
    this.clock += 1;
    const held: Held = {
      at: this.clock,
      ns: ns.toString(),
      line,
      warnOrWorse: kind === 'warn',
      audit: kind === 'audit',
    };
    this.byId.set(id, [...(this.byId.get(id) ?? []), held]);
    return this;
  }

  pageLines(query: CrLogPageQuery): Promise<CrLogPage> {
    this.pageQueries.push(query);
    if (this.reason !== null) return Promise.resolve({ available: false, reason: this.reason });
    const belowWarn = query.level === 'info' || query.level === 'debug';
    const ids =
      query.attempt === null
        ? new Set([query.changeRequestId, query.workflowId, ...query.correlationIds])
        : new Set(
            [query.attempt.activityRecordId, query.attempt.correlationId].filter(
              (id): id is string => id !== null,
            ),
          );
    const from = query.after === null ? null : BigInt(query.after.at);
    const seen = new Set<string>();
    const sorted = [...ids]
      .flatMap((id) => this.byId.get(id) ?? [])
      .filter((h) => (h.audit === true ? query.narrative : h.warnOrWorse || belowWarn))
      .map((h) => ({ at: h.ns ?? String(h.at), line: h.line }))
      .filter((l) => from === null || BigInt(l.at) >= from)
      .filter((l) => {
        const key = `${l.at}\u0000${l.line}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .toSorted(compareTimedLines);
    return Promise.resolve({ available: true, ...pageFrom(sorted, query.after, query.limit) });
  }

  private hold(id: string, lines: string[], warnOrWorse: boolean, audit = false): this {
    const held = lines.map((line) => {
      this.clock += 1;
      return { at: this.clock, line, warnOrWorse, audit };
    });
    this.byId.set(id, [...(this.byId.get(id) ?? []), ...held]);
    return this;
  }

  unavailable(reason: string): this {
    this.reason = reason;
    return this;
  }

  setRetentionMs(ms: number): this {
    this.retention = ms;
    return this;
  }

  narrativeLines(query: CrNarrativeLogQuery): Promise<CrLogs> {
    this.narrativeQueries.push(query);
    if (this.reason !== null) return Promise.resolve({ available: false, reason: this.reason });
    const belowWarn = query.level === 'info' || query.level === 'debug';
    const ids = new Set([query.changeRequestId, query.workflowId, ...query.correlationIds]);
    const lines = [...ids]
      .flatMap((id) => this.byId.get(id) ?? [])
      .filter((h) => (h.audit === true ? query.narrative : h.warnOrWorse || belowWarn))
      .toSorted((a, b) => a.at - b.at)
      .map((h) => h.line);
    return Promise.resolve({
      available: true,
      lines: lines.slice(0, query.limit),
      truncated: lines.length > query.limit,
    });
  }

  lines(query: CrLogQuery): Promise<CrLogs> {
    this.queries.push(query);
    if (this.reason !== null) return Promise.resolve({ available: false, reason: this.reason });
    const ids = new Set([query.changeRequestId, query.workflowId, ...query.correlationIds]);
    const lines = [...ids].flatMap((id) =>
      (this.byId.get(id) ?? []).filter((h) => h.warnOrWorse).map((h) => h.line),
    );
    return Promise.resolve({
      available: true,
      lines: lines.slice(0, query.limit),
      truncated: lines.length > query.limit,
    });
  }

  attemptLines(query: CrAttemptLogQuery): Promise<CrAttemptLogs> {
    this.attemptQueries.push(query);
    if (this.reason !== null) return Promise.resolve({ available: false, reason: this.reason });
    const crIds = new Set([query.changeRequestId, query.workflowId, ...query.correlationIds]);
    const warn = [...crIds]
      .flatMap((id) => this.byId.get(id) ?? [])
      .filter((h) => h.warnOrWorse)
      .toSorted((a, b) => a.at - b.at);
    const attemptIds = new Set(
      [query.attempt.activityRecordId, query.attempt.correlationId].filter(
        (id): id is string => id !== null,
      ),
    );
    const own = [...attemptIds]
      .flatMap((id) => this.byId.get(id) ?? [])
      .filter((h) => h.audit !== true)
      .toSorted((a, b) => a.at - b.at);
    const warnRead = warn.slice(0, query.limit);
    const ownRead = own.slice(0, query.limit);
    const merged = new Map<number, CrLogEntry & { at: number }>();
    for (const h of warnRead) merged.set(h.at, { at: h.at, line: h.line, attempt: false });
    for (const h of ownRead) merged.set(h.at, { at: h.at, line: h.line, attempt: true });
    const entries = [...merged.values()]
      .toSorted((a, b) => a.at - b.at)
      .map(({ line, attempt }) => ({ line, attempt }));
    return Promise.resolve({
      available: true,
      entries,
      truncated: warn.length > query.limit || own.length > query.limit,
    });
  }

  retentionMs(): Promise<number> {
    return Promise.resolve(this.retention);
  }

  reset(): void {
    this.queries.length = 0;
    this.attemptQueries.length = 0;
    this.narrativeQueries.length = 0;
    this.pageQueries.length = 0;
    this.byId.clear();
    this.reason = null;
  }
}
