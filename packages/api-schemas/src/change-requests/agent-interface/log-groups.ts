// The grouping of a change request's log lines (_plans/failure-logging-and-diagnosis.md, 6.3), one
// definition for both readers (_plans/cr-diagnosis-finds-the-cause.md, 3.3): `cr_logs` groups its
// read on the server and sends `groups` beside `lines`; the editor bridge's `answer_cr_now` and
// `answer_cr_errors` read those, and group `lines` with this same code when an older api sends
// none. Pure: lines in, groups out.

import { firstLine } from '../../primitives/text.js';

// One log line as the answers read it (_plans/failure-logging-and-diagnosis.md, 6.3). A line is
// pino JSON (the api and the worker, the Temporal SDK through the runtime logger), the Temporal
// server's JSON (`ts`, `wf-id`, no `service`), or text; logfmt (`level=warn msg="…"`) is read as
// a fallback. The error is `err` (pino's serializer: type, message, stack, cause), or on an older
// line `error`, either an object or a string.
interface LogLine {
  service: string;
  level: string;
  msg: string;
  time: string | null;
  errType: string | null;
  errMessage: string | null;
  // The line's own fields, `key=value`, for a line that carries no error: what an
  // `activity.payload.size` or a Temporal server warn says is in them.
  detail: string | null;
  // Set on a failed-attempt line: ours (`activity.attempt.failed`) or the SDK's (`Activity failed`).
  attempt: FailedAttempt | null;
}

interface FailedAttempt {
  by: 'ours' | 'sdk';
  activityType: string;
  attempt: number;
  // The change request: `changeRequestId`, else the one a `cr-<id>` workflow id names.
  changeRequestId: string | null;
}

const PINO_LEVELS: Readonly<Record<string, string>> = {
  '10': 'trace',
  '20': 'debug',
  '30': 'info',
  '40': 'warn',
  '50': 'error',
  '60': 'fatal',
};

type LineError = Pick<LogLine, 'errType' | 'errMessage'>;

const nonEmpty = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

// One `err` / `error` value: a string is the message; an object gives its type (or name) and message.
function errorFrom(value: unknown): LineError | null {
  const asText = nonEmpty(value);
  if (asText !== null) return { errType: null, errMessage: asText };
  if (typeof value !== 'object' || value === null) return null;
  const errType = nonEmpty(Reflect.get(value, 'type')) ?? nonEmpty(Reflect.get(value, 'name'));
  const errMessage = nonEmpty(Reflect.get(value, 'message'));
  return errType === null && errMessage === null ? null : { errType, errMessage };
}

function errorOf(fields: ReadonlyMap<string, unknown>): LineError {
  return (
    errorFrom(fields.get('err')) ??
    errorFrom(fields.get('error')) ?? { errType: null, errMessage: null }
  );
}

const CR_WORKFLOW = /^cr-(.+)$/;

// Fields every line has, or that the answer already shows: left out of a line's detail.
const NOT_DETAIL = new Set([
  'level',
  'time',
  'ts',
  'msg',
  'service',
  'env',
  'kind',
  'correlationId',
  'requestId',
  'userId',
  'changeRequestId',
  'workflowId',
  'wf-id',
  'err',
  'error',
  'logging-call-at',
  'stacktrace',
  'pid',
  'hostname',
  // Trace and runtime plumbing: the correlation already ties the line to its run.
  'trace_id',
  'span_id',
  'trace_flags',
  'sdkComponent',
  'taskQueue',
  'namespace',
  'runId',
  'wf-namespace',
  'wf-run-id',
  'workflowType',
  'activityRecordId',
  // A failure description's chain: long, and its innermost message is `message`.
  'chain',
]);

const DETAIL_VALUE_MAX = 80;
// The first line of an error's message a group is keyed by, at most this long.
const ERR_FIRST_MAX = 200;
const DETAIL_MAX = 300;

// `activityType=executeActivityFn direction=result bytes=3003344 …`, bounded.
function detailOf(fields: ReadonlyMap<string, unknown>): string | null {
  const parts: string[] = [];
  // `message` is the line's msg only when it has no `msg`; beside one, it is a failure's message.
  const messageIsMsg = !fields.has('msg');
  for (const [key, value] of fields) {
    if (NOT_DETAIL.has(key) || value === null || value === undefined) continue;
    if (key === 'message' && messageIsMsg) continue;
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === '') continue;
    parts.push(`${key}=${firstLine(text, DETAIL_VALUE_MAX)}`);
  }
  return parts.length === 0 ? null : firstLine(parts.join(' '), DETAIL_MAX);
}

// The two lines a failed activity attempt is logged with, by their msg.
const ATTEMPT_LINES: ReadonlyMap<string, FailedAttempt['by']> = new Map([
  ['activity.attempt.failed', 'ours'],
  ['Activity failed', 'sdk'],
]);

function attemptOf(msg: string, fields: ReadonlyMap<string, unknown>): FailedAttempt | null {
  const by = ATTEMPT_LINES.get(msg);
  if (by === undefined) return null;
  const activityType = fields.get('activityType');
  const attempt = fields.get('attempt');
  if (typeof activityType !== 'string' || typeof attempt !== 'number') return null;
  const crId = fields.get('changeRequestId');
  const workflowId = fields.get('workflowId');
  const fromWorkflow = typeof workflowId === 'string' ? CR_WORKFLOW.exec(workflowId)?.[1] : null;
  return {
    by,
    activityType,
    attempt,
    changeRequestId: typeof crId === 'string' ? crId : (fromWorkflow ?? null),
  };
}

// pino writes a numeric level unless told otherwise; the answers name it.
function levelOf(level: unknown): string {
  if (typeof level === 'string') return level;
  if (typeof level === 'number') return PINO_LEVELS[String(level)] ?? String(level);
  return '?';
}

// The Temporal server names its role (`frontend`, `history`) as `service`.
function temporalService(own: string | null): string {
  return own === null || own === 'temporal' ? 'temporal' : `temporal/${own}`;
}

function lineOfFields(fields: ReadonlyMap<string, unknown>, raw: string): LogLine {
  const text = (key: string): string | null => {
    const value = fields.get(key);
    return typeof value === 'string' ? value : null;
  };
  const level = levelOf(fields.get('level'));
  // The Temporal server's lines are the only ones with these keys; their own `service` is the
  // server's role (`frontend`, `history`), so it is named under `temporal`.
  const temporal = fields.has('wf-id') || fields.has('logging-call-at');
  const own = text('service');
  const service = temporal ? temporalService(own) : (own ?? 'unknown');
  const msg = text('msg') ?? text('message') ?? raw.slice(0, 120);
  const error = errorOf(fields);
  return {
    service,
    level,
    msg,
    time: text('time') ?? text('ts'),
    ...error,
    detail: error.errMessage === null ? detailOf(fields) : null,
    attempt: attemptOf(msg, fields),
  };
}

// The value starting at `from`: a quoted one up to its closing quote (`\"` kept as `"`), else up
// to the next space. Returns the value and where the scan resumes.
function logfmtValue(raw: string, from: number): { value: string; next: number } {
  if (raw.charAt(from) !== '"') {
    const space = raw.indexOf(' ', from);
    const end = space === -1 ? raw.length : space;
    return { value: raw.slice(from, end), next: end };
  }
  let value = '';
  let at = from + 1;
  while (at < raw.length && raw.charAt(at) !== '"') {
    const escaped = raw.charAt(at) === '\\' && at + 1 < raw.length;
    value += escaped ? raw.charAt(at + 1) : raw.charAt(at);
    at += escaped ? 2 : 1;
  }
  return { value, next: at + 1 };
}

// `key=value` and `key="quoted value"` pairs; null when the line has no `msg=` or `level=`.
function logfmtOf(raw: string): Map<string, unknown> | null {
  const fields = new Map<string, unknown>();
  let at = 0;
  while (at < raw.length) {
    const space = raw.indexOf(' ', at);
    const equals = raw.indexOf('=', at);
    if (equals === -1) break;
    if (space !== -1 && space < equals) {
      // A word with no `=`: skip it.
      at = space + 1;
      continue;
    }
    const { value, next } = logfmtValue(raw, equals + 1);
    fields.set(raw.slice(at, equals), value);
    at = next + 1;
  }
  return fields.has('msg') || fields.has('level') ? fields : null;
}

function logLineOf(raw: string): LogLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    return lineOfFields(new Map(Object.entries(parsed)), raw);
  }
  const logfmt = logfmtOf(raw);
  if (logfmt !== null) return lineOfFields(logfmt, raw);
  return {
    service: 'unknown',
    level: '?',
    msg: raw.slice(0, 120),
    time: null,
    errType: null,
    errMessage: null,
    detail: null,
    attempt: null,
  };
}

const attemptKey = (a: FailedAttempt): string => `${a.activityType}\u0000${String(a.attempt)}`;

// The SDK's "Activity failed" lines that say the same attempt as one of our
// `activity.attempt.failed` lines: same activity, same attempt, and the same change request where
// both name one. Both stay in the logs; the answer shows each failed attempt once.
function sameAttemptSdkLines(lines: readonly LogLine[]): Set<LogLine> {
  const ours = new Map<string, FailedAttempt[]>();
  for (const one of lines) {
    if (one.attempt?.by !== 'ours') continue;
    const key = attemptKey(one.attempt);
    ours.set(key, [...(ours.get(key) ?? []), one.attempt]);
  }
  const skipped = new Set<LogLine>();
  for (const one of lines) {
    if (one.attempt?.by !== 'sdk') continue;
    const sdk = one.attempt;
    const matched = (ours.get(attemptKey(sdk)) ?? []).some(
      (o) =>
        o.changeRequestId === null ||
        sdk.changeRequestId === null ||
        o.changeRequestId === sdk.changeRequestId,
    );
    if (matched) skipped.add(one);
  }
  return skipped;
}

export interface LogGroup {
  key: string;
  service: string;
  level: string;
  msg: string;
  errType: string | null;
  // One example's error message, whole.
  errMessage: string | null;
  // One example's fields, when its lines carry no error.
  detail: string | null;
  count: number;
  first: string | null;
  last: string | null;
  // The first example, as the store holds it.
  sample: string;
  // Where in the lines read its last line stands: newest first sorts by it.
  lastIndex: number;
}

export interface GroupedLogs {
  groups: LogGroup[];
  // SDK "Activity failed" lines left out: our own line says the same attempt.
  folded: number;
}

// The log lines by service, level, message and error (its type and the first line of its
// message), in order of first appearance; a failed attempt logged twice counted once.
export function groupLogs(lines: readonly string[]): GroupedLogs {
  const read = lines.map((raw) => logLineOf(raw));
  const skipped = sameAttemptSdkLines(read);
  const groups = new Map<string, LogGroup>();
  for (const [index, one] of read.entries()) {
    if (skipped.has(one)) continue;
    const errFirst = one.errMessage === null ? '' : firstLine(one.errMessage, ERR_FIRST_MAX);
    const key = [one.service, one.level, one.msg, one.errType ?? '', errFirst].join('\u0000');
    const held = groups.get(key);
    if (held === undefined) {
      groups.set(key, {
        key,
        service: one.service,
        level: one.level,
        msg: one.msg,
        errType: one.errType,
        errMessage: one.errMessage,
        detail: one.detail,
        count: 1,
        first: one.time,
        last: one.time,
        sample: lines.at(index) ?? '',
        lastIndex: index,
      });
    } else {
      held.count += 1;
      held.last = one.time ?? held.last;
      held.lastIndex = index;
    }
  }
  return { groups: [...groups.values()], folded: skipped.size };
}
