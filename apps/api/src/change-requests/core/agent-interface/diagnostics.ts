// The bounded CR-diagnostics read behind `cr_logs` (_plans/change-request-agent-interface.md,
// 1.5): the warn and error lines about the CR from the log store — every line naming its id, its
// workflow id or one of its correlation ids (_plans/failure-logging-and-diagnosis.md, 6.1), so the
// Temporal SDK's and server's lines are found and a CR with no correlation ids still has its
// lines — bounded in time, in line count and in line length. What could not be read is said,
// never left out: a missing log store or a failed read is `available: false` with its reason, a
// cut is `truncated` / `shortenedLines` / `windowCappedBy` / `correlationIdsOmitted`.
//
// The correlation ids come as the run record's logs part finds them (run-record/assemble/logs.ts):
// the distinct correlation ids of the CR's activity records, plus here those of its events inside
// the window (the api's requests: create, signals, approvals). The window by default reaches back
// to the earliest attempt's start, or an hour, whichever is longer; then it is capped at 24 hours
// and at the store's retention. Only ports are read: no Loki, no Prisma.
//
// A parked change request is read around the attempt its park is about
// (_plans/cr-diagnosis-finds-the-cause.md, 3.1-3.3): the window runs from that attempt's start to
// the park, a minute either side (`sinceMinutes` still overrides), and the attempt's own lines are
// read at any level beside the warn and error lines (`attemptLines`), so how its run ended is
// there even when the window holds hundreds of repeats. Every line read is grouped (`groupLogs`,
// shared with the editor bridge), newest group first; `lines` keeps its meaning and order, bounded
// by `limit`, the attempt's own lines kept first when it cuts.
//
// `level` and `narrative` (_plans/run-logging/run-logging-and-error-handling.md, 1.3) ask for the
// run's story instead: the lines at `level` and worse (`debug` every line), its audit lines merged
// in with `narrative`, through the source's `narrativeLines` over the same window. The defaults —
// warn, no audit lines — are the read above, unchanged.
//
// `after` and `activityRecordId` (_plans/cr-assist-tool-limits.md, 2.3) page instead: the lines at
// `level` in time order (timestamp, then text) through the source's `pageLines`, from the cursor,
// with no priority sort — concatenating the pages loses no line and repeats none. With
// `activityRecordId` the store reads that attempt's own lines (its record id, its correlation id)
// over its own time window, before its limit. Every read stops at DIAGNOSTICS_MAX_RESULT_CHARS of
// lines, under a harness's inline cap; a paged read hands back the cursor to go on from (`next`),
// and the default read, cut there, the cursor of its window's start.

import {
  CR_LOG_GROUP_MAX_ERR_CHARS,
  CR_LOG_GROUP_MAX_SAMPLE_CHARS,
  type CrLogGroup,
  groupLogs,
} from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import { ChangeRequestNotFoundError } from '../../../shared/core/domain/errors.js';
import { getEventLogRepository } from '../../../shared/core/ports/EventLogRepository.port.js';
import { runScopeOf } from '../domain/run-history-scope.js';
import { workflowIdFor } from '../domain/workflow-id.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrSnapshotService } from '../ports/CrSnapshotService.port.js';
import {
  type CrLogCursor,
  type CrLogEntry,
  type CrLogLevel,
  type CrLogQuery,
  cursorAfter,
  getCrLogSource,
} from './CrLogSource.port.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

// Lines returned when the caller names no limit, and the most it may name.
export const DIAGNOSTICS_DEFAULT_LINES = 200;
export const DIAGNOSTICS_MAX_LINES = 500;
// The longest window read, whatever the caller asks.
export const DIAGNOSTICS_MAX_WINDOW_MS = 24 * HOUR_MS;
// A line longer than this is cut, and the cut said on it.
export const DIAGNOSTICS_MAX_LINE_CHARS = 2000;
// The most correlation ids in one query (the store's query is a regex of them); the newest kept.
export const DIAGNOSTICS_MAX_CORRELATION_IDS = 100;
// The most events scanned for their correlation ids.
const EVENT_SCAN_LIMIT = 500;
// The default window reaches back at least this far.
const DEFAULT_LOOKBACK_MS = HOUR_MS;
// A parked change request's window: its attempt's start to the park, this much either side.
export const DIAGNOSTICS_ATTEMPT_MARGIN_MS = MINUTE_MS;
// Lines an attempt read asks the store for, per query, whatever `limit`: the groups count them all.
export const DIAGNOSTICS_GROUP_READ_LINES = 2000;
// The most groups returned, the newest kept.
export const DIAGNOSTICS_MAX_GROUPS = 50;
// The most characters of lines one read returns (2.3): under a harness's inline cap
// (`TOOL_RESULT_INLINE_CHARS`), with room for the rest of the result. At least one line is
// returned, whatever its length (a line is at most DIAGNOSTICS_MAX_LINE_CHARS).
export const DIAGNOSTICS_MAX_RESULT_CHARS = 40_000;

export interface CrDiagnosticsOptions {
  // Read the last this many minutes instead of the default window (still capped).
  sinceMinutes?: number;
  // At most this many lines (1 .. DIAGNOSTICS_MAX_LINES).
  limit?: number;
  // The lowest level read; warn by default.
  level?: CrLogLevel;
  // Merge the audit lines in; false by default.
  narrative?: boolean;
  // Page on from this cursor, in time order (2.3).
  after?: CrLogCursor;
  // Page through this attempt's own lines, over its time window (2.3).
  activityRecordId?: string;
  now?: () => Date;
}

// No activity record of that id on the change request (2.3).
export class CrLogAttemptNotFoundError extends Error {
  constructor(readonly activityRecordId: string) {
    super(`No activity record ${activityRecordId} on this change request.`);
    this.name = 'CrLogAttemptNotFoundError';
  }
}

interface Breadth {
  level: CrLogLevel;
  narrative: boolean;
}

export type CrDiagnostics =
  | {
      available: true;
      correlationIds: string[];
      from: Date;
      to: Date;
      lines: string[];
      // More lines matched than `limit`; the first `limit` are returned.
      truncated: boolean;
      // Lines cut to DIAGNOSTICS_MAX_LINE_CHARS.
      shortenedLines: number;
      // The window asked for reached further back than allowed, and was cut by this.
      windowCappedBy: 'max_window' | 'retention' | null;
      // Correlation ids left out of the query, the oldest first.
      correlationIdsOmitted: number;
      // Every line read, grouped, newest group first; at most DIAGNOSTICS_MAX_GROUPS.
      groups: CrLogGroup[];
      // SDK "Activity failed" lines left out of `groups`: our own line says the same attempt.
      groupsFolded: number;
      // The oldest groups past DIAGNOSTICS_MAX_GROUPS.
      groupsOmitted: number;
      // The record the window is anchored on (a parked change request's attempt); null otherwise.
      attemptRecordId: string | null;
      // The snapshot could not be read, so whether it is parked, and on which attempt, is not
      // known: the default window was read (run-logging 8.6).
      attemptUnread?: true;
      // A paged read (`after` or `activityRecordId`): lines in time order, no priority sort.
      paged: boolean;
      // Where to go on from with `after`; null when nothing is left. The default read sets it only
      // when it was cut at DIAGNOSTICS_MAX_RESULT_CHARS: then its window's start.
      next: CrLogCursor | null;
      // Lines left out because the result reached DIAGNOSTICS_MAX_RESULT_CHARS.
      overBudget: number;
    }
  | { available: false; reason: string };

function boundedLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DIAGNOSTICS_DEFAULT_LINES;
  return Math.min(DIAGNOSTICS_MAX_LINES, Math.max(1, Math.floor(limit)));
}

// The groups of every line read, newest first (by where its last line stands), the newest
// DIAGNOSTICS_MAX_GROUPS kept.
function groupsOf(lines: readonly string[]): {
  groups: CrLogGroup[];
  folded: number;
  omitted: number;
} {
  const { groups, folded } = groupLogs(lines);
  const newest = groups.toSorted((a, b) => b.lastIndex - a.lastIndex);
  const kept = newest.slice(0, DIAGNOSTICS_MAX_GROUPS).map((g) => ({
    service: g.service,
    level: g.level,
    message: g.msg,
    errType: g.errType,
    errMessage:
      g.errMessage === null
        ? null
        : truncate(g.errMessage, CR_LOG_GROUP_MAX_ERR_CHARS, { noting: true }),
    detail: g.detail,
    count: g.count,
    first: g.first,
    last: g.last,
    sample: truncate(g.sample, CR_LOG_GROUP_MAX_SAMPLE_CHARS, { noting: true }),
  }));
  return { groups: kept, folded, omitted: Math.max(0, newest.length - kept.length) };
}

// At most `limit` lines in their order. When there are more, what names the cause is kept first:
// every error, then the attempt's own warnings (the run's whole correlation is often "the
// attempt's own", so its oldest info lines would otherwise crowd out the failure — run-logging
// 18.4), then the rest of the attempt's own, then other warnings, then the oldest of the rest.
function keptLines(entries: readonly CrLogEntry[], limit: number): string[] {
  if (entries.length <= limit) return entries.map((e) => e.line);
  const chosen = new Set<CrLogEntry>();
  const take = (pick: (e: CrLogEntry) => boolean): void => {
    for (const entry of entries) {
      if (chosen.size >= limit) return;
      if (pick(entry)) chosen.add(entry);
    }
  };
  take((e) => levelRank(e.line) >= ERROR);
  take((e) => e.attempt && levelRank(e.line) >= WARN);
  take((e) => e.attempt);
  take((e) => levelRank(e.line) >= WARN);
  take(() => true);
  return entries.filter((e) => chosen.has(e)).map((e) => e.line);
}

const WARN = 40;
const ERROR = 50;
const LEVEL_RANKS = new Map([
  ['warn', WARN],
  ['warning', WARN],
  ['error', ERROR],
  ['fatal', 60],
  ['dpanic', ERROR],
  ['panic', 60],
]);

// A line's level as pino's number, read off its JSON (pino's name or number, the Temporal
// server's name); 0 for a line that is not JSON or names none below warn.
function levelRank(line: string): number {
  if (!line.startsWith('{')) return 0;
  let level: unknown;
  try {
    level = (JSON.parse(line) as { level?: unknown }).level;
  } catch {
    // silent-catch-ok: a line that is not JSON has no level — the later passes keep it.
    return 0;
  }
  if (typeof level === 'number') return level;
  return typeof level === 'string' ? (LEVEL_RANKS.get(level.toLowerCase()) ?? 0) : 0;
}

interface ParkedAttempt {
  activityRecordId: string;
  correlationId: string | null;
  startedMs: number;
  parkedMs: number;
}

// The attempt a parked change request's park is about, as `explain_cr` reads the park (the
// snapshot's problem): null when it is not parked, the park names no record, the record never
// started or is not of the current run (activity-data-model 5.1: a stale park never narrows the
// window to an earlier run's attempt); `unread` when the snapshot cannot be read (a change request that cannot be read still
// has logs, and the failure is logged).
async function parkedAttemptOf(
  crId: string,
  records: readonly {
    id: string;
    correlationId: string | null;
    startedAt: Date | null;
    runId?: string | null;
  }[],
): Promise<ParkedAttempt | null | 'unread'> {
  const snapshot = await getCrSnapshotService()
    .getSnapshot(crId, null)
    .catch((error: unknown) => {
      withRunContext({ changeRequestId: crId }, () => {
        getLogger().warn({ err: error }, 'cr_logs.snapshot_unread');
      });
      return 'unread' as const;
    });
  if (snapshot === 'unread') return 'unread';
  const problem = snapshot?.problem ?? null;
  if (problem?.kind !== 'blocked' || problem.activityRecordId === null) return null;
  const scope = runScopeOf(snapshot?.currentRunId ?? null, (snapshot?.runs.length ?? 0) > 0);
  const record = records.find((r) => r.id === problem.activityRecordId && scope.includes(r));
  const parkedMs = Date.parse(problem.at);
  if (record?.startedAt == null || Number.isNaN(parkedMs)) return null;
  return {
    activityRecordId: record.id,
    correlationId: record.correlationId,
    startedMs: record.startedAt.getTime(),
    parkedMs,
  };
}

interface Window {
  from: Date;
  to: Date;
  windowCappedBy: 'max_window' | 'retention' | null;
}

// The window asked for — `sinceMinutes`, else a parked change request's attempt, else the default
// — then its floors: 24 hours before its end, and the retention before now.
function windowOf(
  nowMs: number,
  sinceMinutes: number | null,
  parked: ParkedAttempt | null,
  records: readonly { startedAt: Date | null }[],
  retention: number,
): Window {
  let askedFromMs: number;
  let toMs = nowMs;
  if (sinceMinutes !== null) {
    askedFromMs = nowMs - sinceMinutes * MINUTE_MS;
  } else if (parked === null) {
    const starts = records.flatMap((r) => (r.startedAt === null ? [] : [r.startedAt.getTime()]));
    askedFromMs = Math.min(nowMs - DEFAULT_LOOKBACK_MS, ...starts);
  } else {
    askedFromMs = parked.startedMs - DIAGNOSTICS_ATTEMPT_MARGIN_MS;
    toMs = Math.min(nowMs, parked.parkedMs + DIAGNOSTICS_ATTEMPT_MARGIN_MS);
  }
  const retentionFloorMs = nowMs - retention;
  const windowFloorMs = toMs - DIAGNOSTICS_MAX_WINDOW_MS;
  const byRetention = retentionFloorMs >= windowFloorMs;
  const floorMs = Math.max(retentionFloorMs, windowFloorMs);
  const capped = askedFromMs < floorMs;
  let windowCappedBy: Window['windowCappedBy'] = null;
  if (capped) windowCappedBy = byRetention ? 'retention' : 'max_window';
  return {
    from: new Date(Math.min(toMs, capped ? floorMs : askedFromMs)),
    to: new Date(toMs),
    windowCappedBy,
  };
}

type Entries =
  | { available: true; entries: CrLogEntry[]; truncated: boolean }
  | { available: false; reason: string };

// A narrative read when one is asked for and the source has it (every line it read, for the
// groups); else a parked attempt's read when the source has one; else the warn and error lines at
// `limit`.
async function entriesOf(
  query: CrLogQuery,
  parked: ParkedAttempt | null,
  breadth: Breadth,
): Promise<Entries> {
  const source = getCrLogSource();
  const asked = breadth.level !== 'warn' || breadth.narrative;
  if (asked && source.narrativeLines !== undefined) {
    const read = await source.narrativeLines({
      ...query,
      ...breadth,
      limit: Math.max(query.limit, DIAGNOSTICS_GROUP_READ_LINES),
    });
    if (!read.available) return read;
    return {
      available: true,
      entries: read.lines.map((line) => ({ line, attempt: false })),
      truncated: read.truncated,
    };
  }
  if (parked !== null && source.attemptLines !== undefined) {
    return source.attemptLines({
      ...query,
      limit: Math.max(query.limit, DIAGNOSTICS_GROUP_READ_LINES),
      attempt: { activityRecordId: parked.activityRecordId, correlationId: parked.correlationId },
    });
  }
  const read = await source.lines(query);
  if (!read.available) return read;
  return {
    available: true,
    entries: read.lines.map((line) => ({ line, attempt: false })),
    truncated: read.truncated,
  };
}

// The lines of `lines` that fit DIAGNOSTICS_MAX_RESULT_CHARS, in order, at least one.
function withinBudget(lines: readonly string[]): number {
  let used = 0;
  let kept = 0;
  for (const line of lines) {
    if (kept > 0 && used + line.length > DIAGNOSTICS_MAX_RESULT_CHARS) break;
    used += line.length;
    kept += 1;
  }
  return kept;
}

// An attempt's own window: its start (else its creation) to its end (else now), a minute either
// side, never past now.
function attemptWindowOf(
  record: { startedAt: Date | null; completedAt: Date | null; createdAt: Date },
  nowMs: number,
): { fromMs: number; toMs: number } {
  const startMs = (record.startedAt ?? record.createdAt).getTime();
  const endMs = record.completedAt?.getTime() ?? nowMs;
  return {
    fromMs: startMs - DIAGNOSTICS_ATTEMPT_MARGIN_MS,
    toMs: Math.min(nowMs, endMs + DIAGNOSTICS_ATTEMPT_MARGIN_MS),
  };
}

export async function crDiagnostics(
  crId: string,
  options: CrDiagnosticsOptions = {},
): Promise<CrDiagnostics> {
  if (options.after !== undefined || options.activityRecordId !== undefined) {
    return pagedDiagnostics(crId, options);
  }
  return defaultDiagnostics(crId, options);
}

// `sinceMinutes` when it is a real window; null otherwise.
function sinceOf(options: CrDiagnosticsOptions): number | null {
  const { sinceMinutes } = options;
  return sinceMinutes !== undefined && Number.isFinite(sinceMinutes) && sinceMinutes > 0
    ? sinceMinutes
    : null;
}

// The distinct correlation ids of its records and of its events inside the window, the newest
// DIAGNOSTICS_MAX_CORRELATION_IDS kept.
async function correlationIdsOf(
  crId: string,
  records: readonly { correlationId: string | null }[],
  from: Date,
): Promise<{ correlationIds: string[]; omitted: number }> {
  const events = await getEventLogRepository().findByCrSince(crId, from, EVENT_SCAN_LIMIT);
  const all = [
    ...new Set(
      [...records.map((r) => r.correlationId), ...events.map((e) => e.correlationId)].filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      ),
    ),
  ];
  const omitted = Math.max(0, all.length - DIAGNOSTICS_MAX_CORRELATION_IDS);
  return { correlationIds: all.slice(omitted), omitted };
}

// A paged read's window (2.3): the attempt's own unless `sinceMinutes` is asked, then the
// retention's floor; else the default window or `sinceMinutes`.
function pagedWindowOf(
  attempt: { startedAt: Date | null; completedAt: Date | null; createdAt: Date } | null,
  since: number | null,
  nowMs: number,
  records: readonly { startedAt: Date | null }[],
  retention: number,
): Window {
  if (attempt === null || since !== null) return windowOf(nowMs, since, null, records, retention);
  const own = attemptWindowOf(attempt, nowMs);
  const floorMs = nowMs - retention;
  return {
    from: new Date(Math.min(own.toMs, Math.max(own.fromMs, floorMs))),
    to: new Date(own.toMs),
    windowCappedBy: own.fromMs < floorMs ? 'retention' : null,
  };
}

// A paged read (2.3): time order from the cursor, the attempt's own lines with
// `activityRecordId`, through `crDiagnostics`' window, ids and bounds.
async function pagedDiagnostics(
  crId: string,
  options: CrDiagnosticsOptions,
): Promise<CrDiagnostics> {
  const cr = await getChangeRequestService().findById(crId);
  if (cr === null) throw new ChangeRequestNotFoundError(crId);
  const records = await getActivityRecordRepository().listForChangeRequest(crId);
  const source = getCrLogSource();
  if (source.pageLines === undefined) {
    return { available: false, reason: 'the log store cannot page its lines' };
  }
  const nowMs = (options.now ?? (() => new Date()))().getTime();
  const attempt =
    options.activityRecordId === undefined
      ? null
      : (records.find((r) => r.id === options.activityRecordId) ?? null);
  if (options.activityRecordId !== undefined && attempt === null) {
    throw new CrLogAttemptNotFoundError(options.activityRecordId);
  }
  const retention = await source.retentionMs();
  const { from, to, windowCappedBy } = pagedWindowOf(
    attempt,
    sinceOf(options),
    nowMs,
    records,
    retention,
  );
  const { correlationIds, omitted } = await correlationIdsOf(crId, records, from);
  const limit = boundedLimit(options.limit);
  const read = await source.pageLines({
    changeRequestId: crId,
    workflowId: workflowIdFor(crId),
    correlationIds,
    from,
    to,
    limit,
    level: options.level ?? 'warn',
    narrative: options.narrative ?? false,
    after: options.after ?? null,
    attempt:
      attempt === null
        ? null
        : { activityRecordId: attempt.id, correlationId: attempt.correlationId },
  });
  if (!read.available) return { available: false, reason: read.reason };

  const shown = read.lines.map((l) =>
    truncate(l.line, DIAGNOSTICS_MAX_LINE_CHARS, { noting: true }),
  );
  const fits = withinBudget(shown);
  const kept = read.lines.slice(0, fits);
  const last = kept.at(-1);
  const cut = fits < read.lines.length;
  const next = last !== undefined && (cut || read.more) ? cursorAfter(last) : null;
  const grouped = groupsOf(kept.map((l) => l.line));
  return {
    available: true,
    correlationIds,
    from,
    to,
    lines: shown.slice(0, fits),
    truncated: next !== null,
    shortenedLines: kept.filter((l) => l.line.length > DIAGNOSTICS_MAX_LINE_CHARS).length,
    windowCappedBy,
    correlationIdsOmitted: omitted,
    groups: grouped.groups,
    groupsFolded: grouped.folded,
    groupsOmitted: grouped.omitted,
    attemptRecordId: attempt?.id ?? null,
    paged: true,
    next,
    overBudget: read.lines.length - fits,
  };
}

async function defaultDiagnostics(
  crId: string,
  options: CrDiagnosticsOptions,
): Promise<CrDiagnostics> {
  const cr = await getChangeRequestService().findById(crId);
  if (cr === null) throw new ChangeRequestNotFoundError(crId);

  const records = await getActivityRecordRepository().listForChangeRequest(crId);
  const nowMs = (options.now ?? (() => new Date()))().getTime();
  const { sinceMinutes } = options;
  const since =
    sinceMinutes !== undefined && Number.isFinite(sinceMinutes) && sinceMinutes > 0
      ? sinceMinutes
      : null;
  const found = since === null ? await parkedAttemptOf(crId, records) : null;
  const parked = found === 'unread' ? null : found;
  const retention = await getCrLogSource().retentionMs();
  const { from, to, windowCappedBy } = windowOf(nowMs, since, parked, records, retention);

  const { correlationIds, omitted } = await correlationIdsOf(crId, records, from);

  const limit = boundedLimit(options.limit);
  const read = await entriesOf(
    { changeRequestId: crId, workflowId: workflowIdFor(crId), correlationIds, from, to, limit },
    parked,
    { level: options.level ?? 'warn', narrative: options.narrative ?? false },
  );
  if (!read.available) return { available: false, reason: read.reason };

  // A source asked for `limit` lines may still hand back more; the bound is held here too. Then
  // the size budget (2.3): the lines that fit, in order; past it, the window's start is where a
  // paged read of every line begins.
  const chosen = keptLines(read.entries, limit);
  const shown = chosen.map((line) => truncate(line, DIAGNOSTICS_MAX_LINE_CHARS, { noting: true }));
  const fits = withinBudget(shown);
  const kept = chosen.slice(0, fits);
  const overBudget = chosen.length - fits;
  const grouped = groupsOf(read.entries.map((e) => e.line));
  return {
    available: true,
    correlationIds,
    from,
    to,
    lines: shown.slice(0, fits),
    truncated: read.truncated || read.entries.length > limit || overBudget > 0,
    shortenedLines: kept.filter((line) => line.length > DIAGNOSTICS_MAX_LINE_CHARS).length,
    windowCappedBy,
    correlationIdsOmitted: omitted,
    groups: grouped.groups,
    groupsFolded: grouped.folded,
    groupsOmitted: grouped.omitted,
    attemptRecordId: parked?.activityRecordId ?? null,
    ...(found === 'unread' && { attemptUnread: true as const }),
    paged: false,
    next: overBudget > 0 ? { at: `${String(from.getTime())}000000`, skip: 0 } : null,
    overBudget,
  };
}

// An intake's log lines (`intake_logs`, _plans/intake-reruns-and-ask-about-intake.md, 5.1), read as
// `cr_logs` pages them: every line naming the intake's id — each line of its runs carries it
// (`withRunContext` in the headless run), its workflow id (`cr-intake-<id>`) and its correlation id
// (`cr-intake:<id>`) do too — at `level` and worse, in time order from `after`, grouped, bounded by
// `limit` and the size budget. The window reaches back to the intake's start (at least an hour, at
// most 24 hours, never past the retention), or `sinceMinutes`. The caller has checked the intake is
// the customer's.
export interface IntakeDiagnosticsOptions {
  sinceMinutes?: number;
  limit?: number;
  level?: CrLogLevel;
  narrative?: boolean;
  after?: CrLogCursor;
  now?: () => Date;
}

export type IntakeDiagnostics =
  | {
      available: true;
      from: Date;
      to: Date;
      lines: string[];
      shortenedLines: number;
      windowCappedBy: 'max_window' | 'retention' | null;
      groups: CrLogGroup[];
      groupsFolded: number;
      groupsOmitted: number;
      next: CrLogCursor | null;
    }
  | { available: false; reason: string };

export async function intakeDiagnostics(
  intake: { id: string; createdAt: Date },
  options: IntakeDiagnosticsOptions = {},
): Promise<IntakeDiagnostics> {
  const source = getCrLogSource();
  if (source.pageLines === undefined) {
    return { available: false, reason: 'the log store cannot page its lines' };
  }
  const nowMs = (options.now ?? (() => new Date()))().getTime();
  const retention = await source.retentionMs();
  const { from, to, windowCappedBy } = windowOf(
    nowMs,
    sinceOf(options),
    null,
    [{ startedAt: intake.createdAt }],
    retention,
  );
  const read = await source.pageLines({
    changeRequestId: intake.id,
    workflowId: `cr-intake-${intake.id}`,
    correlationIds: [`cr-intake:${intake.id}`],
    from,
    to,
    limit: boundedLimit(options.limit),
    level: options.level ?? 'warn',
    narrative: options.narrative ?? false,
    after: options.after ?? null,
    attempt: null,
  });
  if (!read.available) return { available: false, reason: read.reason };
  const shown = read.lines.map((l) =>
    truncate(l.line, DIAGNOSTICS_MAX_LINE_CHARS, { noting: true }),
  );
  const fits = withinBudget(shown);
  const kept = read.lines.slice(0, fits);
  const last = kept.at(-1);
  const next =
    last !== undefined && (fits < read.lines.length || read.more) ? cursorAfter(last) : null;
  const grouped = groupsOf(kept.map((l) => l.line));
  return {
    available: true,
    from,
    to,
    lines: shown.slice(0, fits),
    shortenedLines: kept.filter((l) => l.line.length > DIAGNOSTICS_MAX_LINE_CHARS).length,
    windowCappedBy,
    groups: grouped.groups,
    groupsFolded: grouped.folded,
    groupsOmitted: grouped.omitted,
    next,
  };
}
