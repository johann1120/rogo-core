// The finite support policy for evidence-backed runs. Transport and coverage stay with their owners.
import { HEADLESS_SOFT_TURN_CAP_SHARE } from '../../../platform/core/domain/settings/harnesses.js';
import type { HarnessId, TurnCapUnit } from './execution-profile.js';
import { harnessCapabilities } from './execution-profile.js';
import {
  effectiveMaxTurns,
  maxTurnsSettingOf,
  type TurnCapCaps,
  type TurnCapConfig,
} from './run-caps.js';

export const EVIDENCE_SUPPORT_POLICY = Object.freeze({
  id: 'evidence-support-v1',
  maxArgumentBytes: 4096,
  maxParts: 10_000,
  maxCharacters: 16_777_216,
  maxNameCharacters: 1_048_576,
  maxTurns: 256,
  defaultTurns: 96,
  maxRuntimeMs: 360_000,
  unknownContextTokens: 128_000,
  repairTurns: 8,
  optionalCalls: 8,
  replyBytesPerToken: 16,
  instructionBytes: 4096,
  maxReductionCalls: 128,
});
export interface ExecutionLimit {
  readonly index: number;
  readonly harness: HarnessId | null;
  readonly unit: TurnCapUnit;
  readonly maxTurns: number;
  readonly contextWindow: number | null;
  readonly source: string;
  readonly softTurnCapShare?: number;
  readonly maxBudgetUsd?: number;
  readonly taskBudgetTokens?: number;
}
export function executionLimitOf(
  config: TurnCapConfig & { maxBudgetUsd?: number | null; taskBudgetTokens?: number | null },
  caps: (TurnCapCaps & { softTurnCapShare?: number }) | undefined,
  contextWindow: number | null,
  index = 0,
): ExecutionLimit | null {
  const unit = harnessCapabilities(config.harness).turnCapUnit;
  const maxTurns = effectiveMaxTurns(config, caps);
  return unit === null || maxTurns === null
    ? null
    : Object.freeze({
        index,
        harness: config.harness,
        unit,
        maxTurns,
        contextWindow,
        source: maxTurnsSettingOf(config) ?? 'profile.maxTurns',
        softTurnCapShare: caps?.softTurnCapShare ?? HEADLESS_SOFT_TURN_CAP_SHARE.default,
        ...(config.maxBudgetUsd == null ? {} : { maxBudgetUsd: config.maxBudgetUsd }),
        ...(config.taskBudgetTokens == null ? {} : { taskBudgetTokens: config.taskBudgetTokens }),
      });
}
export interface EvidenceBudgetRequirements {
  readonly requiredReadTurns: number;
  readonly requiredWireBytes: number;
  readonly toolDefinitionBytes: number;
  readonly initialPromptBytes: number;
  readonly maxOutputTokens: number;
  readonly purposeMaxTurns?: number;
  readonly purposeTimeoutMs?: number;
  readonly callerTimeoutMs?: number;
  readonly purposeOptionalCalls?: number;
  readonly purposeBytesPerToken?: number;
  readonly purposeArgumentBytes?: number;
}
export interface ExecutionLinkBudget {
  readonly index: number;
  readonly unit: TurnCapUnit;
  readonly hardLimit: number;
  readonly substantiveLimit: number;
  readonly repairLimit: number;
  readonly softLimit: number;
  readonly maxBudgetUsd?: number;
  readonly taskBudgetTokens?: number;
}
export interface ExecutionBudget {
  readonly policy: string;
  readonly unit: TurnCapUnit;
  readonly hardLimit: number;
  readonly substantiveLimit: number;
  readonly repairLimit: number;
  readonly softLimit: number;
  readonly timeoutMs: number;
  readonly toolCallLimit: number;
  readonly responseByteLimit: number;
  readonly inputByteLimit: number;
  readonly requiredInputBytes: number;
  readonly maxReplyBytes: number;
  readonly contextTokens: number;
  readonly optionalCalls: number;
  readonly links: readonly ExecutionLinkBudget[];
  readonly provenance: readonly string[];
}
export type ExecutionBudgetResult =
  | { readonly ok: true; readonly budget: ExecutionBudget }
  | {
      readonly ok: false;
      readonly reason: 'turn_limit' | 'context_limit' | 'invalid_limits' | 'unsupported_harness';
      readonly detail: string;
    };
export interface ExecutionBudgetEnforcement {
  readonly stage: 'substantive' | 'repair';
  readonly links: readonly ExecutionLinkBudget[];
}

export function evidenceDeadlineMs(purposeMs?: number, callerMs?: number): number | null {
  const timeoutMs = Math.min(
    callerMs ?? EVIDENCE_SUPPORT_POLICY.maxRuntimeMs,
    purposeMs ?? EVIDENCE_SUPPORT_POLICY.maxRuntimeMs,
    EVIDENCE_SUPPORT_POLICY.maxRuntimeMs,
  );
  return Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : null;
}

function turnCeiling(
  purposeMaxTurns?: number,
  actual: number = EVIDENCE_SUPPORT_POLICY.maxTurns,
): number {
  return Math.min(
    purposeMaxTurns ?? EVIDENCE_SUPPORT_POLICY.defaultTurns,
    EVIDENCE_SUPPORT_POLICY.maxTurns,
    actual,
  );
}
function contextCapacity(
  limits: readonly Pick<ExecutionLimit, 'contextWindow'>[],
  fallback: number | null,
): number {
  const windows = limits.length > 0 ? limits.map((limit) => limit.contextWindow) : [fallback];
  return Math.min(
    ...windows.map((window) => window ?? EVIDENCE_SUPPORT_POLICY.unknownContextTokens),
  );
}

function limitProvenance(limit: ExecutionLimit): string {
  const context =
    limit.contextWindow === null
      ? `unknown (${String(EVIDENCE_SUPPORT_POLICY.unknownContextTokens)} conservative tokens)`
      : String(limit.contextWindow);
  return `${String(limit.index)}:${limit.source}:${String(limit.maxTurns)} ${limit.unit}; context ${context}`;
}

function validLimits(limits: readonly ExecutionLimit[]): boolean {
  const indexes = new Set<number>();
  return limits.every((limit) => {
    if (!Number.isSafeInteger(limit.index) || limit.index < 0 || indexes.has(limit.index))
      return false;
    indexes.add(limit.index);
    const share = limit.softTurnCapShare ?? HEADLESS_SOFT_TURN_CAP_SHARE.default;
    return Number.isFinite(share) && share > 0 && share <= 1;
  });
}

export function resolveEvidenceBudget(
  requirements: EvidenceBudgetRequirements,
  limits: readonly ExecutionLimit[],
  fallback: { unit: TurnCapUnit | null; contextWindow: number | null },
): ExecutionBudgetResult {
  if (fallback.unit === null)
    return {
      ok: false,
      reason: 'unsupported_harness',
      detail: 'The execution declares no counted budget unit.',
    };
  const named = EVIDENCE_SUPPORT_POLICY;
  const ceiling = turnCeiling(requirements.purposeMaxTurns);
  const actual =
    limits.length > 0
      ? limits
      : [
          {
            index: 0,
            harness: null,
            unit: fallback.unit,
            maxTurns: ceiling,
            contextWindow: fallback.contextWindow,
            source: 'purpose ceiling; no external cap declared',
            softTurnCapShare: HEADLESS_SOFT_TURN_CAP_SHARE.default,
          },
        ];
  const numbers = [
    ceiling,
    requirements.requiredReadTurns,
    requirements.requiredWireBytes,
    requirements.toolDefinitionBytes,
    requirements.initialPromptBytes,
    requirements.maxOutputTokens,
    ...actual.map((limit) => limit.maxTurns),
  ];
  if (
    numbers.some((value) => !Number.isSafeInteger(value) || value < 0) ||
    ceiling < 1 ||
    requirements.maxOutputTokens < 1 ||
    !validLimits(actual)
  )
    return {
      ok: false,
      reason: 'invalid_limits',
      detail: 'Execution limits and evidence requirements must be finite nonnegative integers.',
    };
  const contextTokens = contextCapacity(actual, fallback.contextWindow);
  if (!Number.isSafeInteger(contextTokens) || contextTokens < 1)
    return { ok: false, reason: 'invalid_limits', detail: 'The model context limit is invalid.' };
  // One UTF-8 byte per token is a conservative tokenizer-independent support estimate. Keep
  // a fifth of capacity for host/provider envelopes and reasoning that Rogo does not construct.
  const inputByteLimit = Math.floor(contextTokens * 0.8 * (requirements.purposeBytesPerToken ?? 1));
  const maxReplyBytes = requirements.maxOutputTokens * named.replyBytesPerToken;
  const fixedInputBytes =
    2 * requirements.initialPromptBytes +
    2 * requirements.toolDefinitionBytes +
    2 * named.instructionBytes +
    3 * maxReplyBytes +
    4096;
  const argumentBytes = requirements.purposeArgumentBytes ?? named.maxArgumentBytes;
  const requiredInputBytes =
    fixedInputBytes +
    requirements.requiredWireBytes +
    requirements.requiredReadTurns * argumentBytes;
  if (!Number.isSafeInteger(requiredInputBytes))
    return {
      ok: false,
      reason: 'invalid_limits',
      detail: 'The constructed input estimate is outside finite integer support.',
    };
  if (requiredInputBytes > inputByteLimit)
    return {
      ok: false,
      reason: 'context_limit',
      detail: `Required input needs ${String(requiredInputBytes)} conservative bytes; supported capacity is ${String(inputByteLimit)}.`,
    };
  const rawLinks = actual.map((limit) => {
    const hardLimit = turnCeiling(requirements.purposeMaxTurns, limit.maxTurns);
    const repairLimit = hardLimit > 16 ? named.repairTurns : 1;
    return {
      index: limit.index,
      unit: limit.unit,
      hardLimit,
      repairLimit,
      substantiveLimit: hardLimit - repairLimit,
      softTurnCapShare: limit.softTurnCapShare ?? HEADLESS_SOFT_TURN_CAP_SHARE.default,
      ...(limit.maxBudgetUsd === undefined ? {} : { maxBudgetUsd: limit.maxBudgetUsd }),
      ...(limit.taskBudgetTokens === undefined ? {} : { taskBudgetTokens: limit.taskBudgetTokens }),
    };
  });
  const availableCalls = Math.min(...rawLinks.map((link) => link.substantiveLimit - 2));
  if (availableCalls < requirements.requiredReadTurns)
    return {
      ok: false,
      reason: 'turn_limit',
      detail: `Required evidence needs ${String(requirements.requiredReadTurns)} reads before judgement and repair; the effective cap permits ${String(Math.max(0, availableCalls))}.`,
    };
  const optionalCalls = Math.min(
    requirements.purposeOptionalCalls ?? named.optionalCalls,
    availableCalls - requirements.requiredReadTurns,
    Math.floor((inputByteLimit - requiredInputBytes) / argumentBytes),
  );
  const toolCallLimit = requirements.requiredReadTurns + optionalCalls;
  const responseByteLimit = inputByteLimit - fixedInputBytes - toolCallLimit * argumentBytes;
  const links = rawLinks.map((link) =>
    Object.freeze({
      ...link,
      softLimit: Math.max(
        1,
        Math.min(
          link.substantiveLimit - 1,
          Math.floor(link.substantiveLimit * link.softTurnCapShare),
          toolCallLimit - 2,
        ),
      ),
    }),
  );
  const primary = links.find((link) => link.index === 0);
  if (primary === undefined)
    return {
      ok: false,
      reason: 'invalid_limits',
      detail: 'No primary execution limit was resolved.',
    };
  const timeoutMs = evidenceDeadlineMs(requirements.purposeTimeoutMs, requirements.callerTimeoutMs);
  if (timeoutMs === null)
    return {
      ok: false,
      reason: 'invalid_limits',
      detail: 'The question deadline must be a positive finite duration.',
    };
  return {
    ok: true,
    budget: Object.freeze({
      policy: named.id,
      ...primary,
      timeoutMs,
      toolCallLimit,
      responseByteLimit,
      inputByteLimit,
      requiredInputBytes,
      maxReplyBytes,
      contextTokens,
      optionalCalls,
      links: Object.freeze(links),
      provenance: Object.freeze(actual.map((limit) => limitProvenance(limit))),
    }),
  };
}

export interface EvidenceSupportSummary {
  readonly id: string;
  readonly maxTurns: number;
  readonly unit: TurnCapUnit | null;
  readonly timeoutMs: number;
  readonly contextTokens: number;
  readonly knownCapacity: boolean;
}
// Configuration/readiness describe ceilings, never claim to preflight an unseen question.
export function evidenceSupportSummary(
  purpose: { maxTurns?: number; timeoutMs?: number },
  limits: readonly ExecutionLimit[],
  fallback: { unit: TurnCapUnit | null; contextWindow: number | null },
): EvidenceSupportSummary {
  const primary = limits.find((limit) => limit.index === 0);
  const contexts =
    limits.length > 0 ? limits.map((limit) => limit.contextWindow) : [fallback.contextWindow];
  return {
    id: EVIDENCE_SUPPORT_POLICY.id,
    maxTurns: turnCeiling(purpose.maxTurns, primary?.maxTurns),
    unit: primary?.unit ?? fallback.unit,
    timeoutMs: evidenceDeadlineMs(purpose.timeoutMs) ?? EVIDENCE_SUPPORT_POLICY.maxRuntimeMs,
    contextTokens: contextCapacity(limits, fallback.contextWindow),
    knownCapacity: contexts.every((context) => context !== null),
  };
}
