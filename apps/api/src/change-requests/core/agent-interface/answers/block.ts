// The fixed block every `answer_*` tool prints (_plans/mvp-rework/14-skills-for-my-sessions.md, "Shape
// of every question skill"): a header naming the skill, the environment and the subject, one
// `key  value` line per fact, the `read at` line, and `── end ──`. Absolute UTC times to the minute,
// never an age, so two reads of a still change request differ only in `read at` — the one line
// `skills:verify` ignores. Every line is built here from fields; no upstream sentence is copied.

import type { FindCrResult } from '@rogo/api-schemas';
import { formatDuration } from '@rogo/api-schemas/primitives';

export interface AnswerContext {
  // The environment the bridge reads (`--env`).
  readonly env: string;
  // When the reads were made (ISO).
  readonly readAt: string;
  // The api's deployed commit, short; `unknown` when it does not say.
  readonly apiSha: string;
  // Where a change request's page is.
  readonly webUrl: string;
}

export const NONE = '—';
const KEY_WIDTH = 12;

// `2026-10-18T17:02Z`: an ISO time to the minute; a value that is no time stays as it is.
export function minute(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso === '') return NONE;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return `${new Date(at).toISOString().slice(0, 16)}Z`;
}

// `41m 0s`, `2h 5m`, `12s`: a length of time the run took (not an age).
export function took(ms: number | null): string {
  return formatDuration(ms, { style: 'compact', none: NONE });
}

export function usd(value: number | null): string {
  return value === null ? NONE : `$${value.toFixed(2)}`;
}

export function line(key: string, value: string): string {
  return `${key.padEnd(KEY_WIDTH)}${value}`.trimEnd();
}

// An indented row under a `key:` line.
export function row(...cells: string[]): string {
  return `  ${cells.filter((cell) => cell !== '').join('  ')}`.trimEnd();
}

export function block(skill: string, ctx: AnswerContext, subject: string | null, body: string[]) {
  const title = [`rogo ${skill}`, ctx.env, ...(subject === null ? [] : [subject])].join(' · ');
  return [
    `── ${title} ──`,
    ...body,
    line('read at', `${minute(ctx.readAt)} · api ${ctx.apiSha}`),
    '── end ──',
  ].join('\n');
}

export function crPage(ctx: AnswerContext, changeRequestId: string): string {
  return `${ctx.webUrl.replace(/\/$/, '')}/change-requests/${changeRequestId}`;
}

// The block for a number that names no change request, or several: which, and what to ask.
export function foundBlock(
  skill: string,
  ctx: AnswerContext,
  number: number,
  repository: string | null,
  found: FindCrResult,
): string {
  const subject = `CR-${String(number)}`;
  if (found.matches.length === 0) {
    const where = repository === null ? ctx.env : `${repository} in ${ctx.env}`;
    return block(skill, ctx, subject, [
      line('found', `none in ${where}`),
      ...(found.newest.length === 0
        ? [line('newest', NONE)]
        : [
            'newest:',
            ...found.newest.map((n) => row(n.repositoryName, `CR-${String(n.crNumber)}`)),
          ]),
    ]);
  }
  return block(skill, ctx, subject, [
    line('found', `${String(found.matches.length)} change requests numbered ${String(number)}`),
    ...found.matches.map((m) => row(m.displayNumber, m.repositoryName, m.status, m.title)),
    line('ask', 'which repository'),
  ]);
}
