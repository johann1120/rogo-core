// RunLogSource on Loki (_plans/cr-retro/run-analysis-service.md, 4.3): the warn and error lines
// about a CR. Never throws: an unset LOKI_URL or a failed query is `available: false` with the
// reason, a gap in the record.
//
// A line is the CR's when it names one of its correlation ids, its id or its workflow id
// (_plans/failure-logging-and-diagnosis.md, 6.1): a line filter on the raw line, so it matches
// every shape the stack ships without an Alloy change — pino JSON (`correlationId`,
// `changeRequestId` in the body), the Temporal SDK's lines through the runtime logger
// (`workflowId: "cr-<id>"`, `changeRequestId`) and the Temporal server's own JSON lines
// (`"wf-id":"cr-<id>"`), the only record of a completion over the blob limit.
//
// The level is filtered in LogQL (6.2), so Loki's `limit` counts warn-and-worse lines only and a
// chatty CR's later errors are not hidden behind its info lines. `level` is a label Alloy lifts
// from every JSON line (`docker/alloy/base.alloy`) — pino writes the name, the Temporal server
// (zap) writes the name too; the numeric pino levels stay matched for parity with the filter this
// replaced. A line with no `level` field (plain text) has no label and is not read, as before.
// One more line than asked is read, so `truncated` says exactly when the answer was cut.
//
// `attemptLines` (_plans/cr-diagnosis-finds-the-cause.md, 3.2) is `cr_logs`'s read of a parked
// change request: an attempt's own lines at any level — an info line such as `harness.run.end`
// says how its run ended — matched by its record id or correlation id. The level filter sits in
// the stream selector, so that is a second query, merged with the warn-and-worse one oldest first
// and de-duplicated by timestamp and line. `warnAndErrorLines`, the run record's read, is
// unchanged.
//
// `narrativeLines` (_plans/run-logging/run-logging-and-error-handling.md, 1.3) is `cr_logs`'s read
// of the run's story: the same id match at a chosen level (`info` the narrative, `debug` every
// line, those with no level label too) and, with `narrative`, the audit lines (`kind="audit"`,
// written at info) merged in — a label filter after the line filter then, since the stream
// selector cannot say "this level, or audit". The match is the ids as text. Alloy now writes the
// CR's id as structured metadata (`changeRequestId`, docker/alloy/base.alloy), but always a value
// it copied from that same line's text (the frame's field, an audit subject, a `cr-<id>` workflow
// id), so every line a `| changeRequestId="<id>"` filter would find, this one finds — and it also
// finds the lines shipped before the metadata existed, and those that name the CR only by a
// correlation id. A second, metadata read could add no line.
//
// Stack isolation: with `project` (the stack's compose project, `ROGO_STACK`) every read keeps
// this stack's own lines and the shared Temporal server's — develop's Temporal is local's
// (_docs/environments.md, "The develop environment"), so its lines carry local's project and are
// matched by the CR's id or workflow id alone, which a uuid of this stack's database makes ours.
// Without it (a process not told its stack) no project filter, as before.

import { errorMessage, escapeRegex } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../../logger.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import type {
  RunLogQuery,
  RunLogSource,
  RunLogs,
} from '../../../core/run-record/ports/RunLogSource.port.js';

// A RunLogQuery and the attempt whose own lines are read at any level.
export interface RunAttemptLogQuery extends RunLogQuery {
  attempt: { activityRecordId: string; correlationId: string | null };
}

export type RunAttemptLogs =
  | { available: true; entries: { line: string; attempt: boolean }[]; truncated: boolean }
  | { available: false; reason: string };

// One read: its entries `[ns timestamp, line]`, oldest first, at most `limit`.
type Read =
  | { available: true; values: [string, string][]; truncated: boolean }
  | { available: false; reason: string };

// A RunLogQuery read at `level` and worse, the audit lines too with `narrative`.
export type RunLogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface RunNarrativeLogQuery extends RunLogQuery {
  level: RunLogLevel;
  narrative: boolean;
}

// Where a paged read goes on from: past every line before `at` (ns, decimal text) and the first
// `skip` lines at `at`, lines sharing a timestamp ordered by their text (cr-assist-tool-limits 2.3).
// The change-requests port's `CrLogCursor`, written out here: run-insights may not import it.
export interface RunLogCursor {
  at: string;
  skip: number;
}

// A narrative read in time order from a cursor; with `attempt`, the lines naming that attempt's
// ids instead of the CR's.
export interface RunLogPageQuery extends RunNarrativeLogQuery {
  after: RunLogCursor | null;
  attempt: { activityRecordId: string; correlationId: string | null } | null;
}

export type RunLogPage =
  | { available: true; lines: { line: string; at: string; tie: number }[]; more: boolean }
  | { available: false; reason: string };

export interface LokiRunLogSourceOptions {
  url: string | undefined;
  // This stack's compose project (the `project` label Alloy sets); undefined reads every project.
  project?: string | undefined;
  fetch?: typeof fetch;
}

interface LokiBody {
  data?: { result?: { values?: [string, string][] }[] };
}

// Loki's default `max_entries_limit_per_query`.
const LOKI_MAX_ENTRIES = 5000;

// warn and worse: pino's names and numbers (40, 50, 60), zap's names (the Temporal server).
const WARN_OR_WORSE_LEVELS = 'warn|error|fatal|dpanic|panic|40|50|60';

// Each level and everything worse; null for debug: no level matcher, so lines without a level
// label (plain text) are read too.
const LEVELS_FROM: Record<RunLogLevel, string | null> = {
  debug: null,
  info: `info|30|${WARN_OR_WORSE_LEVELS}`,
  warn: WARN_OR_WORSE_LEVELS,
  error: 'error|fatal|dpanic|panic|50|60',
};

// One read entry's identity: its timestamp and its line.
function entryKey([at, line]: [string, string]): string {
  return `${at}\u0000${line}`;
}

// A paged read's order: timestamp, then the line's text.
function byTimeThenText(a: { at: string; line: string }, b: { at: string; line: string }): number {
  const byAt = BigInt(a.at) - BigInt(b.at);
  if (byAt !== 0n) return byAt < 0n ? -1 : 1;
  if (a.line === b.line) return 0;
  return a.line < b.line ? -1 : 1;
}

// The shared Temporal server's compose service: read whatever its project.
const SHARED_SERVICE = 'temporal';

// The stack filter after the line filter: this project's lines, or the shared Temporal server's.
function projectFilterOf(project: string | undefined): string {
  if (project === undefined) return '';
  return ` | project="${project}" or service="${SHARED_SERVICE}"`;
}

// An id as a literal inside a RE2 regex in a LogQL backtick string: regex metacharacters escaped,
// and a backtick (which would end the string) written as its hex escape.
function escapeLogQL(id: string): string {
  return escapeRegex(id).replaceAll('`', String.raw`\x60`);
}

// The ids as one line-filter alternative, or null when there is none.
function alternativesOf(ids: readonly (string | null | undefined)[]): string | null {
  const distinct = [
    ...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0)),
  ];
  if (distinct.length === 0) return null;
  return distinct.map((id) => escapeLogQL(id)).join('|');
}

// The CR's ids — its id, its workflow id, its correlation ids — as one alternative.
function crAlternativesOf(query: RunLogQuery): string | null {
  return alternativesOf([query.changeRequestId, query.workflowId, ...query.correlationIds]);
}

/** The LogQL for a query's lines, or null when it names nothing to match. */
function logQLOf(query: RunLogQuery, project: string | undefined): string | null {
  const alternatives = crAlternativesOf(query);
  if (alternatives === null) return null;
  return `{stack="rogo", level=~"${WARN_OR_WORSE_LEVELS}"} |~ \`${alternatives}\`${projectFilterOf(project)}`;
}

/** The LogQL for an attempt's own lines at any level, or null when it names no id. */
function attemptLogQLOf(
  attempt: RunAttemptLogQuery['attempt'],
  project: string | undefined,
): string | null {
  const alternatives = alternativesOf([attempt.activityRecordId, attempt.correlationId]);
  if (alternatives === null) return null;
  return `{stack="rogo"} |~ \`${alternatives}\`${projectFilterOf(project)}`;
}

/** The LogQL for a narrative read, or null when it names nothing to match. */
function narrativeLogQLOf(query: RunNarrativeLogQuery, project: string | undefined): string | null {
  return narrativeLogQLFor(crAlternativesOf(query), query, project);
}

/** A narrative read's LogQL over the given ids, or null when there is none. */
function narrativeLogQLFor(
  alternatives: string | null,
  query: Pick<RunNarrativeLogQuery, 'level' | 'narrative'>,
  project: string | undefined,
): string | null {
  if (alternatives === null) return null;
  const levels = LEVELS_FROM[query.level];
  const match = `|~ \`${alternatives}\`${projectFilterOf(project)}`;
  if (!query.narrative) {
    const level = levels === null ? '' : `, level=~"${levels}"`;
    return `{stack="rogo", kind!="audit"${level}} ${match}`;
  }
  // The audit lines are info: "this level, or an audit line" is a label filter, not a selector.
  const level = levels === null ? '' : ` | level=~"${levels}" or kind="audit"`;
  return `{stack="rogo"} ${match}${level}`;
}

// One page of a read (cr-assist-tool-limits 2.3): de-duplicated, ordered by timestamp then text,
// each line ranked among those sharing its timestamp, the cursor's skipped lines left out. A read
// cut at its limit may have cut the lines of its last timestamp anywhere (Loki orders them by
// timestamp alone): that group is left for the next page, so every group ranked here is whole and
// the cursor's skip names the same lines on every read. A read of one timestamp alone keeps it.
function pageOfRead(
  read: Extract<Read, { available: true }>,
  after: RunLogCursor | null,
  limit: number,
): { lines: { line: string; at: string; tie: number }[]; more: boolean } {
  const seen = new Set<string>();
  const unique = read.values
    .filter((v) => {
      const key = entryKey(v);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(([at, line]) => ({ at, line }));
  // `read.values` is oldest first: its last entry carries the last timestamp.
  const lastAt = unique.at(-1)?.at;
  const whole =
    read.truncated && unique.some((l) => l.at !== lastAt)
      ? unique.filter((l) => l.at !== lastAt)
      : unique;
  const sorted = whole.toSorted(byTimeThenText);
  let tie = 0;
  const lines = sorted.map((entry, index) => {
    tie = index > 0 && sorted[index - 1]?.at === entry.at ? tie + 1 : 0;
    return { line: entry.line, at: entry.at, tie };
  });
  const rest =
    after === null
      ? lines
      : lines.filter((l) => {
          const byAt = BigInt(l.at) - BigInt(after.at);
          return byAt > 0n || (byAt === 0n && l.tie >= after.skip);
        });
  return { lines: rest.slice(0, limit), more: rest.length > limit || read.truncated };
}

export class LokiRunLogSource implements RunLogSource {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: LokiRunLogSourceOptions) {
    this.fetchFn = options.fetch ?? fetch;
  }

  // When the warn-and-worse read is cut (the run record's 2000 lines: a CR's repeated warns can
  // fill it), a second read takes the error-and-worse lines and keeps them first — every error up
  // to `limit`, the oldest warns in the room left — so a late error is never cut behind early
  // warns (run-logging 1.3). Oldest first either way, `truncated` still true.
  async warnAndErrorLines(query: RunLogQuery): Promise<RunLogs> {
    if (this.options.url === undefined) return { available: false, reason: 'LOKI_URL is not set' };
    const url = this.options.url;
    const logQL = logQLOf(query, this.options.project);
    if (logQL === null) return { available: true, lines: [], truncated: false };
    const read = await this.read(url, logQL, query);
    if (!read.available) return read;
    if (!read.truncated) {
      return { available: true, lines: read.values.map(([, line]) => line), truncated: false };
    }
    const errorQL = narrativeLogQLOf(
      { ...query, level: 'error', narrative: false },
      this.options.project,
    );
    const errors = errorQL === null ? null : await this.read(url, errorQL, query);
    if (errors?.available !== true) {
      return { available: true, lines: read.values.map(([, line]) => line), truncated: true };
    }
    const kept = new Set(errors.values.map((v) => entryKey(v)));
    const room = Math.max(0, query.limit - errors.values.length);
    const warns = read.values.filter((v) => !kept.has(entryKey(v))).slice(0, room);
    const lines = [...errors.values, ...warns]
      .toSorted((a, b) => (BigInt(a[0]) < BigInt(b[0]) ? -1 : 1))
      .map(([, line]) => line);
    return { available: true, lines, truncated: true };
  }

  async narrativeLines(query: RunNarrativeLogQuery): Promise<RunLogs> {
    if (this.options.url === undefined) return { available: false, reason: 'LOKI_URL is not set' };
    return this.linesOf(this.options.url, narrativeLogQLOf(query, this.options.project), query);
  }

  private async linesOf(base: string, logQL: string | null, query: RunLogQuery): Promise<RunLogs> {
    if (logQL === null) return { available: true, lines: [], truncated: false };
    const read = await this.read(base, logQL, query);
    if (!read.available) return read;
    return {
      available: true,
      lines: read.values.map(([, line]) => line),
      truncated: read.truncated,
    };
  }

  async attemptLines(query: RunAttemptLogQuery): Promise<RunAttemptLogs> {
    if (this.options.url === undefined) return { available: false, reason: 'LOKI_URL is not set' };
    const url = this.options.url;
    const nothing: Read = { available: true, values: [], truncated: false };
    const warnQL = logQLOf(query, this.options.project);
    const ownQL = attemptLogQLOf(query.attempt, this.options.project);
    const [warn, own] = await Promise.all([
      warnQL === null ? nothing : this.read(url, warnQL, query),
      ownQL === null ? nothing : this.read(url, ownQL, query),
    ]);
    if (!warn.available) return warn;
    if (!own.available) return own;
    const merged = new Map<string, { at: bigint; line: string; attempt: boolean }>();
    for (const [at, line] of warn.values) {
      merged.set(`${at}\u0000${line}`, { at: BigInt(at), line, attempt: false });
    }
    for (const [at, line] of own.values) {
      merged.set(`${at}\u0000${line}`, { at: BigInt(at), line, attempt: true });
    }
    const entries = [...merged.values()]
      .toSorted((a, b) => Number(a.at - b.at))
      .map(({ line, attempt }) => ({ line, attempt }));
    return { available: true, entries, truncated: warn.truncated || own.truncated };
  }

  // A paged read (cr-assist-tool-limits 2.3): the narrative read's LogQL over the CR's ids, or the
  // attempt's alone, from the cursor's own nanosecond (Loki's `start` is inclusive) to the window's
  // end. Each line keeps the timestamp Loki holds; lines sharing one are ordered by text and
  // ranked, so `skip` leaves out exactly those already returned. The read asks for the lines it
  // will skip on top of `limit`, and one more, to know whether more follow.
  async pageLines(query: RunLogPageQuery): Promise<RunLogPage> {
    if (this.options.url === undefined) return { available: false, reason: 'LOKI_URL is not set' };
    const alternatives =
      query.attempt === null
        ? crAlternativesOf(query)
        : alternativesOf([query.attempt.activityRecordId, query.attempt.correlationId]);
    const logQL = narrativeLogQLFor(alternatives, query, this.options.project);
    if (logQL === null) return { available: true, lines: [], more: false };
    const startNs = query.after?.at ?? `${String(query.from.getTime())}000000`;
    // The lines it skips are asked for on top of `limit`. A page that came back empty only because
    // its one cut group was left over is asked again, larger, up to Loki's cap.
    let ask = query.limit + (query.after?.skip ?? 0);
    for (;;) {
      const read = await this.read(this.options.url, logQL, { ...query, limit: ask, startNs });
      if (!read.available) return read;
      const page = pageOfRead(read, query.after, query.limit);
      if (page.lines.length > 0 || !page.more || ask + 1 >= LOKI_MAX_ENTRIES) {
        return { available: true, ...page };
      }
      ask = Math.min(ask * 2, LOKI_MAX_ENTRIES - 1);
    }
  }

  // One query_range read of `logQL` over the query's window (from `startNs` when given, the
  // nanosecond a paged read goes on from): at most `limit` entries, oldest first. Never throws.
  private async read(
    base: string,
    logQL: string,
    query: RunLogQuery & { startNs?: string },
  ): Promise<Read> {
    const url = new URL(`${base}/loki/api/v1/query_range`);
    url.searchParams.set('query', logQL);
    url.searchParams.set('start', query.startNs ?? `${String(query.from.getTime())}000000`);
    url.searchParams.set('end', `${String(query.to.getTime())}000000`);
    // One past the limit, to know whether there were more. Loki refuses a limit over its
    // `max_entries_limit_per_query` (5000 by default).
    url.searchParams.set('limit', String(Math.min(query.limit + 1, LOKI_MAX_ENTRIES)));
    url.searchParams.set('direction', 'FORWARD');
    try {
      const res = await this.fetchFn(url);
      if (!res.ok) {
        // What Loki said ("max entries", "query too long") is logged; the answer stays the status.
        const text = await res.text().catch((error: unknown) => {
          getLogger().debug({ err: error }, 'loki.read.body_unread');
          return '';
        });
        const evidence = failureEvidence(text);
        getLogger().warn(
          {
            status: res.status,
            queryLength: logQL.length,
            ...(evidence !== undefined && { evidence }),
          },
          'loki.read.failed',
        );
        return {
          available: false,
          reason: `Loki answered ${String(res.status)} ${res.statusText}`,
        };
      }
      const body = (await res.json()) as LokiBody;
      const values = (body.data?.result ?? [])
        .flatMap((stream) => stream.values ?? [])
        .toSorted((a, b) => (BigInt(a[0]) < BigInt(b[0]) ? -1 : 1));
      return {
        available: true,
        values: values.slice(0, query.limit),
        truncated: values.length > query.limit,
      };
    } catch (error) {
      getLogger().warn({ queryLength: logQL.length, err: error }, 'loki.read.failed');
      return {
        available: false,
        reason: `Loki unreachable: ${errorMessage(error)}`,
      };
    }
  }
}
