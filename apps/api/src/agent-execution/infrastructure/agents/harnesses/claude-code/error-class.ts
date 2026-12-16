// What a failed Claude Code run says went wrong, as a class
// (_plans/subscription-fallback/design.md, D6, D7). A subscription failure ends
// a turn with an assistant message flagged `error` and a result with
// `subtype: 'success', is_error: true`; the process failing is a raw `Error`
// from the SDK (spike 2026-10-03, SDK 0.3.281).

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { RunFailure } from '../../../../core/ports/HeadlessAgentRunner.port.js';
import { isWindowModel } from './plan-usage.js';
import type { SdkRateLimitInfo } from './sdk.js';

// What the run saw before it failed.
export interface ClaudeFailureEvidence {
  // The last assistant `error`, and the text that came with it.
  readonly assistantError?: string;
  readonly assistantText?: string;
  // The last `rate_limit_event` whose status was `rejected`.
  readonly rejected?: SdkRateLimitInfo;
}

const NEEDS_LOGIN: ReadonlySet<string> = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'verification_required',
  'cloud_credential_error',
]);
const UNAVAILABLE: ReadonlySet<string> = new Set(['overloaded', 'server_error']);
const BAD_REQUEST: ReadonlySet<string> = new Set([
  'invalid_request',
  'model_not_found',
  'max_output_tokens',
]);

// The plan's own words for a used-up window ("You've hit your limit · resets 3pm").
const PLAN_LIMIT = /hit your limit|usage limit|limit reached/i;
// The SDK's process failures (sdk.mjs).
const PROCESS_FAILED =
  /Failed to spawn Claude Code process|Claude Code process exited|terminated by signal/;
const NO_TOKEN = 'requires CLAUDE_CODE_OAUTH_TOKEN';

function exhausted(evidence: ClaudeFailureEvidence, model: string): RunFailure {
  const rejected = evidence.rejected;
  return {
    errorClass: 'exhausted',
    ...(rejected?.resetsAt !== undefined && { resetsAt: new Date(rejected.resetsAt * 1000) }),
    ...(isWindowModel(rejected?.rateLimitType) && { model }),
  };
}

export function claudeFailure(
  error: unknown,
  evidence: ClaudeFailureEvidence,
  model: string,
): RunFailure {
  const flagged = evidence.assistantError;
  if (flagged === 'billing_error') return exhausted(evidence, model);
  if (flagged === 'rate_limit') {
    const planLimit =
      evidence.rejected !== undefined || PLAN_LIMIT.test(evidence.assistantText ?? '');
    return planLimit ? exhausted(evidence, model) : { errorClass: 'rate_limited' };
  }
  if (flagged !== undefined && NEEDS_LOGIN.has(flagged)) return { errorClass: 'auth' };
  if (flagged !== undefined && UNAVAILABLE.has(flagged)) return { errorClass: 'server_error' };
  if (flagged !== undefined && BAD_REQUEST.has(flagged)) return { errorClass: 'bad_request' };
  const message = errorMessage(error);
  if (PROCESS_FAILED.test(message)) return { errorClass: 'unreachable' };
  if (message.includes(NO_TOKEN)) return { errorClass: 'auth' };
  return { errorClass: 'unknown' };
}
