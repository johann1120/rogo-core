// One mapping from registry declarations to execution caps. CR callers supply a frozen reader;
// feature callers supply values resolved at launch. Numeric defaults live in declarations only.

import type { HeadlessRunCaps } from '../../../../agent-execution/core/domain/agent.js';
import {
  ACP_MAX_UPSTREAM_RETRIES,
  HEADLESS_CLAIM_VERIFIER_ATTEMPTS,
  HEADLESS_CLAIM_VERIFIER_MS_PER_CLAIM,
  HEADLESS_CLAIM_VERIFIER_TURNS_PER_CLAIM,
  HEADLESS_COMPLETION_IO_TIMEOUT_MS,
  HEADLESS_DOCUMENT_SCRIPTS_TIMEOUT_MS,
  HEADLESS_MAX_CONTINUATIONS,
  HEADLESS_MAX_FOLLOW_UPS,
  HEADLESS_MAX_REJECTED_SUBMITS,
  HEADLESS_MAX_TOOL_CALLS,
  HEADLESS_MAX_TURNS,
  HEADLESS_REPO_CHECKS_TIMEOUT_MS,
  HEADLESS_SOFT_DEADLINE_MARGIN_MS,
  HEADLESS_SOFT_TURN_CAP_SHARE,
} from './harnesses.js';
import {
  VERIFICATION_ATTEMPT_RESERVE_MS,
  VERIFICATION_COMMAND_TIMEOUT_MS,
  VERIFICATION_LINT_TIMEOUT_MS,
  VERIFICATION_REQUIRED_SCRIPT_TIMEOUT_MS,
} from './review-limits.js';
import type { Setting } from './setting.js';

export type ResolvedHeadlessRunCaps = Required<HeadlessRunCaps>;
export type HeadlessLimitReader = (setting: Setting<'integer'> | Setting<'number'>) => number;

export function headlessRunCapsOf(read: HeadlessLimitReader): ResolvedHeadlessRunCaps {
  return {
    softDeadlineMarginMs: read(HEADLESS_SOFT_DEADLINE_MARGIN_MS),
    maxRejectedSubmits: read(HEADLESS_MAX_REJECTED_SUBMITS),
    maxFollowUps: read(HEADLESS_MAX_FOLLOW_UPS),
    maxUpstreamRetries: read(ACP_MAX_UPSTREAM_RETRIES),
    softTurnCapShare: read(HEADLESS_SOFT_TURN_CAP_SHARE),
    maxContinuations: read(HEADLESS_MAX_CONTINUATIONS),
    completionIoTimeoutMs: read(HEADLESS_COMPLETION_IO_TIMEOUT_MS),
    documentScriptsTimeoutMs: read(HEADLESS_DOCUMENT_SCRIPTS_TIMEOUT_MS),
    repoChecksTimeoutMs: read(HEADLESS_REPO_CHECKS_TIMEOUT_MS),
    claimVerifierTurnsPerClaim: read(HEADLESS_CLAIM_VERIFIER_TURNS_PER_CLAIM),
    claimVerifierMsPerClaim: read(HEADLESS_CLAIM_VERIFIER_MS_PER_CLAIM),
    claimVerifierAttempts: read(HEADLESS_CLAIM_VERIFIER_ATTEMPTS),
    maxTurns: read(HEADLESS_MAX_TURNS),
    maxToolCalls: read(HEADLESS_MAX_TOOL_CALLS),
    verificationLintTimeoutMs: read(VERIFICATION_LINT_TIMEOUT_MS),
    verificationCommandTimeoutMs: read(VERIFICATION_COMMAND_TIMEOUT_MS),
    requiredVerificationTimeoutMs: read(VERIFICATION_REQUIRED_SCRIPT_TIMEOUT_MS),
    verificationReserveMs: read(VERIFICATION_ATTEMPT_RESERVE_MS),
  };
}

export function defaultHeadlessRunCaps(): ResolvedHeadlessRunCaps {
  return headlessRunCapsOf((setting) => setting.default);
}
