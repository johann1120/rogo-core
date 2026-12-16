// The log lines behind `cr_logs` (_plans/change-request-agent-interface.md, 1.5): the warn and
// error lines about a CR, found by its correlation ids, its id or its workflow id
// (_plans/failure-logging-and-diagnosis.md, 6.1). Change requests may not import
// run-record (`run-record-not-imported`), so this narrow port is what the composition root
// adapts run-insights' `RunLogSource` (Loki) to. An adapter never throws: no log store, or a
// failed read, is `available: false` with the reason.

export interface CrLogQuery {
  changeRequestId: string;
  workflowId: string;
  correlationIds: string[];
  from: Date;
  to: Date;
  // At most this many lines.
  limit: number;
}

export type CrLogs =
  | { available: true; lines: string[]; truncated: boolean }
  | { available: false; reason: string };

// The attempt a parked change request's park is about (_plans/cr-diagnosis-finds-the-cause.md,
// 3.2): its lines are read at any level — an info line such as `harness.run.end` says how its run
// ended — matched by its record id or its correlation id.
export interface CrAttemptLogQuery extends CrLogQuery {
  attempt: { activityRecordId: string; correlationId: string | null };
}

// One line of an attempt read; `attempt` when the attempt's own query found it.
export interface CrLogEntry {
  line: string;
  attempt: boolean;
}

export type CrAttemptLogs =
  | { available: true; entries: CrLogEntry[]; truncated: boolean }
  | { available: false; reason: string };

// The lowest level a narrative read returns (`debug`: every line, those with no level too).
export type CrLogLevel = 'debug' | 'info' | 'warn' | 'error';

// A read of the run's story (_plans/run-logging/run-logging-and-error-handling.md, 1.3): the
// lines of `lines` at `level` and worse, and with `narrative` its audit lines merged in by time.
export interface CrNarrativeLogQuery extends CrLogQuery {
  level: CrLogLevel;
  narrative: boolean;
}

// Where a paged read goes on from (_plans/cr-assist-tool-limits.md, 2.3): past every line before
// `at` (the source's timestamp, nanoseconds since the epoch, as decimal text) and past the first
// `skip` lines at `at` itself. Lines sharing a timestamp are ordered by their text, so the
// tie-breaker is stable between reads. On the wire it is `"<at>:<skip>"` (`crLogCursorText`).
export interface CrLogCursor {
  at: string;
  skip: number;
}

// One line of a paged read, with its source timestamp and its rank among the lines sharing it.
export interface CrTimedLine {
  line: string;
  // Nanoseconds since the epoch, as decimal text: what the store keeps, never rounded to ms.
  at: string;
  // Its place among the lines at `at` (0 the first, by text): `{ at, skip: tie + 1 }` reads on.
  tie: number;
}

// A paged read: the lines at `level` and worse (the audit lines too with `narrative`), in time
// order (timestamp, then text), from `after` (null: the window's start), at most `limit`. With
// `attempt`, only the lines naming that attempt's record id or correlation id — the filter is the
// store's, before its limit — instead of the change request's ids.
export interface CrLogPageQuery extends CrNarrativeLogQuery {
  after: CrLogCursor | null;
  attempt: { activityRecordId: string; correlationId: string | null } | null;
}

export type CrLogPage =
  | { available: true; lines: CrTimedLine[]; more: boolean }
  | { available: false; reason: string };

// The cursor that reads on past `line`.
export function cursorAfter(line: Pick<CrTimedLine, 'at' | 'tie'>): CrLogCursor {
  return { at: line.at, skip: line.tie + 1 };
}

export function crLogCursorText(cursor: CrLogCursor): string {
  return `${cursor.at}:${String(cursor.skip)}`;
}

// `"<at>:<skip>"` back to a cursor; null when it is not one.
export function parseCrLogCursor(text: string): CrLogCursor | null {
  const match = /^(\d{1,25}):(\d{1,9})$/.exec(text);
  if (match === null) return null;
  const [, at = '', skip = ''] = match;
  return { at: at.replace(/^0+(?=\d)/, ''), skip: Number(skip) };
}

// Lines in a paged read's order: timestamp, then text.
export function compareTimedLines(
  a: Pick<CrTimedLine, 'at' | 'line'>,
  b: Pick<CrTimedLine, 'at' | 'line'>,
): number {
  const byAt = BigInt(a.at) - BigInt(b.at);
  if (byAt !== 0n) return byAt < 0n ? -1 : 1;
  if (a.line === b.line) return 0;
  return a.line < b.line ? -1 : 1;
}

// A page cut from `sorted` (every line the store holds from the cursor's timestamp on, in
// `compareTimedLines` order, de-duplicated): each line ranked among those sharing its timestamp,
// the first `skip` at the cursor's own timestamp left out, at most `limit` kept. The fake pages by
// it; the Loki adapter (run-insights, which may not import this port) writes the same rule out,
// and leaves a read's last timestamp group for the next page when the store's limit cut it.
export function pageFrom(
  sorted: readonly Pick<CrTimedLine, 'at' | 'line'>[],
  after: CrLogCursor | null,
  limit: number,
): { lines: CrTimedLine[]; more: boolean } {
  const ranked: CrTimedLine[] = [];
  let tie = 0;
  sorted.forEach((entry, at) => {
    tie = at > 0 && sorted[at - 1]?.at === entry.at ? tie + 1 : 0;
    ranked.push({ line: entry.line, at: entry.at, tie });
  });
  const after_ =
    after === null
      ? ranked
      : ranked.filter((l) => {
          const byAt = BigInt(l.at) - BigInt(after.at);
          return byAt > 0n || (byAt === 0n && l.tie >= after.skip);
        });
  return { lines: after_.slice(0, limit), more: after_.length > limit };
}

export interface CrLogSource {
  // Warn and error lines, oldest first.
  lines(query: CrLogQuery): Promise<CrLogs>;
  // The warn and error lines of `lines` and the attempt's own lines at any level: two reads (the
  // level sits in the store's stream selector), merged oldest first and de-duplicated by
  // timestamp and line; each read at most `limit` lines, `truncated` when either was cut. An
  // adapter without it reads the warn and error lines alone.
  attemptLines?(query: CrAttemptLogQuery): Promise<CrAttemptLogs>;
  // The lines at `level` and worse, the audit lines too with `narrative`, oldest first, at most
  // `limit`. An adapter without it reads the warn and error lines alone.
  narrativeLines?(query: CrNarrativeLogQuery): Promise<CrLogs>;
  // A paged read (2.3): time order, from a cursor, each line with its timestamp and tie-breaker.
  // An adapter without it cannot page: `cr_logs` says so.
  pageLines?(query: CrLogPageQuery): Promise<CrLogPage>;
  // How far back the log store keeps lines, in ms: a window reaching past it reads nothing more.
  retentionMs(): Promise<number>;
}

let _impl: CrLogSource | undefined;

export function registerCrLogSource(impl: CrLogSource): void {
  _impl = impl;
}

export function getCrLogSource(): CrLogSource {
  if (!_impl) {
    throw new Error('CrLogSource not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetCrLogSource(): void {
  _impl = undefined;
}
