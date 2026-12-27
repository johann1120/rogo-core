// What a failed Codex prompt says went wrong (_plans/subscription-fallback/design.md,
// D7; spike 2026-10-03, codex-acp 2.1.1 / Codex 0.159.3). Only four things fail
// a prompt over ACP: the plan's usage limit, a refused login, the process
// exiting and adapter errors. A plain 429 or a run of 5xx ends the turn as
// `end_turn` with the error as the agent's text — the completion checks follow
// that up, and it is not a failover.
//
//   usage limit → `-32603`, `data.codexErrorInfo: "usageLimitExceeded"`,
//                 "You’ve hit your usage limit … try again at 9:33 AM."
//   login       → `-32000 "Authentication required"`; refresh failures say
//                 "…could not be refreshed…", `refresh_token_reused`
//   exit        → code `1001`, "Codex process has exited with code N"

import { rpcErrorText } from '@rogo/api-schemas/primitives';

import type { ErrorClass } from '../../../../../models/core/domain/providers/errors.js';
import { PromptInputTooLargeError } from '../acp/prompt-input.js';

interface RpcErrorLike {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly data?: unknown;
}

function rpcOf(error: unknown): RpcErrorLike {
  return typeof error === 'object' && error !== null ? error : {};
}

const USAGE_LIMIT = /usageLimitExceeded|hit your usage limit/i;
const LOGIN =
  /Authentication required|could not be refreshed|refresh_token_reused|refresh token|workspace routing discovery unauthorized \(401\)/i;
const EXITED = /Codex process has exited/i;

export function codexErrorClass(error: unknown): ErrorClass {
  if (error instanceof PromptInputTooLargeError) return error.errorClass;
  const text = rpcErrorText(error);
  if (USAGE_LIMIT.test(text)) return 'exhausted';
  if (rpcOf(error).code === -32_000 || LOGIN.test(text)) return 'auth';
  if (rpcOf(error).code === 1001 || EXITED.test(text)) return 'unreachable';
  return 'unknown';
}

// "try again at 9:33 AM" — the reset, in the container's local time, as the
// only place Codex says it. The next such moment after `now`; null when the
// text names none.
const TRY_AGAIN = /try again at (\d{1,2}):(\d{2})\s*([AP]M)?/i;

export function codexResetsAt(error: unknown, now: Date = new Date()): Date | null {
  const text = rpcErrorText(error);
  if (!USAGE_LIMIT.test(text)) return null;
  const match = TRY_AGAIN.exec(text);
  if (match === null) return null;
  let hours = Number(match[1]) % 12;
  const minutes = Number(match[2]);
  const meridiem = match[3]?.toUpperCase();
  if (meridiem === 'PM') hours += 12;
  if (meridiem === undefined) hours = Number(match[1]);
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}
