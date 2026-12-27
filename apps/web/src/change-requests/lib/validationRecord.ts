// Reading what a doer's run went through before it delivered (in-session-doer-validation 11.0)
// off one activity record: its refused submits (`submitRejections`, `lastRejection`), the
// validation record and its delivered view (the `run` part's `validationRecord` / `validation`), and
// the doer's answers to the ready-for-review turn (the payload's `readyCheck`).
//
// Defensive throughout: a record stored before any of these carries none, an entry that does not
// read is left out, and nothing here throws. Absent is never "none happened" for the refusals —
// `null` there means not recorded (`submitRefusalsOf` returns `[]` for both; the column's own
// comment says why that is the same on screen).

import {
  type CompletionUnavailable,
  type ReadyCheckItem,
  type RepoCheckEntry,
  readValidationRecord,
  readyCheckItemSchema,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { contractPayloadOf, levelRecordOf } from './delivery';
import type {
  ActivityRecordRow,
  DeliveredJudgementWire,
  DeliveredValidationWire,
  DroppedFollowUpWire,
  IssuedQuestionWire,
  JudgeCall,
  JudgedEntryWire,
  JudgeReplyWire,
  JudgeResult,
  JudgeRoundWire,
  ReadyCheckTurnWire,
  ValidationRecordWire,
} from './snapshotTypes';

type Raw = Record<string, unknown>;

function obj(value: unknown): Raw | null {
  return isRecord(value) ? value : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function int(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function strings(value: unknown): string[] {
  return list(value).filter((v): v is string => typeof v === 'string' && v !== '');
}

// Each entry read by `read`, the ones it cannot read left out.
function each<T>(value: unknown, read: (raw: Raw) => T | null): T[] {
  return list(value).flatMap((entry) => {
    const raw = obj(entry);
    const value = raw === null ? null : read(raw);
    return value === null ? [] : [value];
  });
}

const LEVELS = new Set(['must', 'judgement', 'explain', 'non-blocking', 'guideline']);
const RESULTS = new Set<string>([
  'supports',
  'contradicts',
  'unsupported',
  'not_checked',
  'dropped',
]);
const CALLS = new Set<string>(['supports', 'contradicts', 'unsupported']);

function level(value: unknown): JudgedEntryWire['level'] | undefined {
  return typeof value === 'string' && LEVELS.has(value)
    ? (value as JudgedEntryWire['level'])
    : undefined;
}

function result(value: unknown): JudgeResult | undefined {
  return typeof value === 'string' && RESULTS.has(value) ? (value as JudgeResult) : undefined;
}

function call(value: unknown): JudgeCall | undefined {
  return typeof value === 'string' && CALLS.has(value) ? (value as JudgeCall) : undefined;
}

// The optional text fields an entry may carry, only those it does.
function optionalTexts<K extends string>(raw: Raw, keys: readonly K[]): Partial<Record<K, string>> {
  const fields = new Map(Object.entries(raw));
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = text(fields.get(key));
    // eslint-disable-next-line security/detect-object-injection -- key is from a closed literal list
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const ENTRY_TEXTS = [
  'excerptDigest',
  'sentence',
  'quote',
  'model',
  'family',
  'reason',
  'detail',
  'evidence',
  'carriedFrom',
] as const;

function judgedEntryOf(raw: Raw): JudgedEntryWire | null {
  const round = int(raw['round']);
  const obligationId = text(raw['obligationId']);
  const lvl = level(raw['level']);
  const res = result(raw['result']);
  if (round === undefined || obligationId === undefined || lvl === undefined || res === undefined) {
    return null;
  }
  const c = call(raw['call']);
  return {
    round,
    obligationId,
    documentId: text(raw['documentId']) ?? obligationId.split('#')[0] ?? obligationId,
    level: lvl,
    locator: text(raw['locator']) ?? '',
    workDigest: text(raw['workDigest']) ?? '',
    result: res,
    ...(c !== undefined && { call: c }),
    ...optionalTexts(raw, ENTRY_TEXTS),
    at: text(raw['at']) ?? '',
  };
}

function askedOf(raw: Raw): JudgeRoundWire['asked'][number] | null {
  const obligationId = text(raw['obligationId']);
  const lvl = level(raw['level']);
  if (obligationId === undefined || lvl === undefined) return null;
  return {
    obligationId,
    documentId: text(raw['documentId']) ?? obligationId.split('#')[0] ?? obligationId,
    level: lvl,
    locator: text(raw['locator']) ?? '',
    workDigest: text(raw['workDigest']) ?? '',
  };
}

function roundOf(raw: Raw): JudgeRoundWire | null {
  const round = int(raw['round']);
  if (round === undefined) return null;
  const finishedAt = text(raw['finishedAt']);
  const exchange = raw['exchange'];
  return {
    round,
    startedAt: text(raw['startedAt']) ?? '',
    ...(finishedAt !== undefined && { finishedAt }),
    calls: int(raw['calls']) ?? 0,
    asked: each(raw['asked'], askedOf),
    ...((exchange === 'sent' || exchange === 'dropped') && { exchange }),
  };
}

function replyOf(raw: Raw): JudgeReplyWire | null {
  const obligationId = text(raw['obligationId']);
  const round = int(raw['round']);
  const reply = text(raw['reply']);
  if (obligationId === undefined || round === undefined || reply === undefined) return null;
  return {
    obligationId,
    round,
    workDigest: text(raw['workDigest']) ?? '',
    reply,
    at: text(raw['at']) ?? '',
    ...optionalTexts(raw, ['carriedFrom'] as const),
  };
}

function questionOf(raw: Raw): IssuedQuestionWire | null {
  const ref = text(raw['ref']);
  if (ref === undefined || ref === '') return null;
  const obligationId = text(raw['obligationId']);
  const lvl = level(raw['level']);
  const subject = text(raw['subject']);
  return {
    ref,
    ...(obligationId !== undefined && { obligationId }),
    ...(lvl !== undefined && { level: lvl }),
    ...(subject !== undefined && subject !== '' && { subject }),
  };
}

function readyTurnOf(raw: Raw): ReadyCheckTurnWire | null {
  return { issuedAt: text(raw['issuedAt']) ?? '', questions: each(raw['questions'], questionOf) };
}

function droppedOf(raw: Raw): DroppedFollowUpWire | null {
  const checkId = text(raw['checkId']);
  const bound = raw['bound'];
  if (checkId === undefined || (bound !== 'host' && bound !== 'runner')) return null;
  return { checkId, bound, trigger: text(raw['trigger']) ?? '', at: text(raw['at']) ?? '' };
}

/**
 * The run's validation record (its `run` part's `validationRecord`), or null when it has none.
 * Read through the one stored schema (`readValidationRecord`, which the api writes it by and the
 * run audit reads it by): an entry that does not parse is left out; the rest are shown as below.
 */
export function validationRecordOf(
  record: Pick<ActivityRecordRow, 'outputData'> | null,
): ValidationRecordWire | null {
  const read = readValidationRecord(levelRecordOf(record)?.run.validationRecord);
  if (read === null) return null;
  return {
    version: 1,
    activityRecordId: read.activityRecordId,
    judge: {
      rounds: each(read.judge.rounds, roundOf),
      results: each(read.judge.results, judgedEntryOf),
      replies: each(read.judge.replies, replyOf),
    },
    readyCheck: each(read.readyCheck, readyTurnOf),
    droppedFollowUps: each(read.droppedFollowUps, droppedOf),
    ...(read.selfReview?.askedAt !== undefined && {
      selfReview: { askedAt: read.selfReview.askedAt },
    }),
  };
}

export interface RecordedChecks {
  readonly runs: readonly RepoCheckEntry[];
  readonly unavailable: readonly CompletionUnavailable[];
}

export function recordedChecksOf(
  record: Pick<ActivityRecordRow, 'outputData'> | null,
): RecordedChecks {
  const read =
    readValidationRecord(levelRecordOf(record)?.run.validationRecord) ??
    readValidationRecord(record?.outputData?.['validationRecord']);
  return { runs: read?.repoChecks ?? [], unavailable: read?.completionUnavailable ?? [] };
}

const DELIVERED_TEXTS = [
  'sentence',
  'quote',
  'model',
  'family',
  'reason',
  'reply',
  'carriedFrom',
] as const;

function deliveredJudgementOf(raw: Raw): DeliveredJudgementWire | null {
  const obligationId = text(raw['obligationId']);
  const lvl = level(raw['level']);
  const res = result(raw['result']);
  if (obligationId === undefined || lvl === undefined || res === undefined) return null;
  const c = call(raw['call']);
  const round = int(raw['round']);
  return {
    obligationId,
    documentId: text(raw['documentId']) ?? obligationId.split('#')[0] ?? obligationId,
    level: lvl,
    locator: text(raw['locator']) ?? '',
    workDigest: text(raw['workDigest']) ?? '',
    result: res,
    ...(c !== undefined && { call: c }),
    ...(round !== undefined && { round }),
    ...optionalTexts(raw, DELIVERED_TEXTS),
  };
}

/** The delivery's merged view (its `run` part's `validation`), or null when it has none. */
export function deliveredValidationOf(
  record: Pick<ActivityRecordRow, 'outputData'> | null,
): DeliveredValidationWire | null {
  const raw = obj(levelRecordOf(record)?.run.validation);
  if (raw?.['version'] !== 1) return null;
  const judge = obj(raw['judge']);
  return {
    version: 1,
    ...(judge !== null && {
      judge: {
        rounds: int(judge['rounds']) ?? 0,
        calls: int(judge['calls']) ?? 0,
        answers: each(judge['answers'], deliveredJudgementOf),
      },
    }),
    readyCheck: each(raw['readyCheck'], readyTurnOf),
    droppedFollowUps: each(raw['droppedFollowUps'], droppedOf),
  };
}

// The payload a record delivered, or the draft's accepted one.
function payloadOf(record: Pick<ActivityRecordRow, 'outputData'>): Raw | null {
  return contractPayloadOf(record);
}

/** The doer's answers to the ready-for-review turn (the payload's `readyCheck`), in order. */
export function readyCheckAnswersOf(
  record: Pick<ActivityRecordRow, 'outputData'> | null,
): ReadyCheckItem[] {
  if (record === null) return [];
  return list(payloadOf(record)?.['readyCheck']).flatMap((entry) => {
    const parsed = readyCheckItemSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

// One refused submit, numbered in the order the gate refused them.
export interface SubmitRefusal {
  // 1-based.
  readonly n: number;
  readonly kind: 'schema' | 'gate';
  // The rule codes it named; a schema refusal recorded without codes: its zod issue codes.
  readonly codes: readonly string[];
  readonly issues: readonly { readonly path: string; readonly code: string }[];
  readonly obligationIds: readonly string[];
}

/** The run's refused submits, in order; `[]` when none were recorded. */
export function submitRefusalsOf(
  record: Pick<ActivityRecordRow, 'submitRejections'> | null,
): SubmitRefusal[] {
  return list(record?.submitRejections).flatMap((entry, i) => {
    const raw = obj(entry);
    const kind = raw?.['kind'];
    if (raw === null || (kind !== 'schema' && kind !== 'gate')) return [];
    const issues = each(raw['issues'], (issue) => {
      const path = text(issue['path']);
      const code = text(issue['code']);
      return path === undefined || code === undefined ? null : { path, code };
    });
    const named = strings(raw['codes']);
    return [
      {
        n: i + 1,
        kind,
        codes: named.length > 0 ? [...new Set(named)] : [...new Set(issues.map((x) => x.code))],
        issues,
        obligationIds: [...new Set(strings(raw['obligationIds']))],
      },
    ];
  });
}

/** The last refusal's text as the model was shown it, or null. */
export function lastRejectionOf(
  record: Pick<ActivityRecordRow, 'lastRejection'> | null,
): string | null {
  const value = record?.lastRejection;
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}
