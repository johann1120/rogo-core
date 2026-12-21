import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_SUPPORT_POLICY,
  type EvidenceBudgetRequirements,
  type ExecutionLimit,
  executionLimitOf,
  resolveEvidenceBudget,
} from '../../../src/agent-execution/core/domain/execution-budget.js';

const requirements: EvidenceBudgetRequirements = {
  requiredReadTurns: 4,
  requiredWireBytes: 1000,
  toolDefinitionBytes: 500,
  initialPromptBytes: 2000,
  maxOutputTokens: 600,
};
function limit(over: Partial<ExecutionLimit> = {}): ExecutionLimit {
  return {
    index: 0,
    harness: 'codex',
    unit: 'tool_calls',
    maxTurns: 1000,
    contextWindow: 1_000_000,
    source: 'operator',
    ...over,
  };
}
const fallback = { unit: 'tool_calls' as const, contextWindow: null };

describe('finite evidence execution budget', () => {
  it('reuses existing operator caps in each harness unit and never raises a purpose ceiling', () => {
    const caps = { maxTurns: 19, maxToolCalls: 23, softTurnCapShare: 0.25 };
    const claude = executionLimitOf(
      { mode: 'headless', harness: 'claude_code', maxTurns: null },
      caps,
      1_000_000,
    );
    const codex = executionLimitOf(
      { mode: 'headless', harness: 'codex', maxTurns: null },
      caps,
      1_000_000,
      1,
    );
    if (claude === null || codex === null) throw new Error('Missing model limits');
    expect(claude).toMatchObject({ unit: 'model_turns', maxTurns: 19 });
    expect(codex).toMatchObject({ unit: 'tool_calls', maxTurns: 23 });
    const result = resolveEvidenceBudget(
      { ...requirements, purposeMaxTurns: 20 },
      [claude, codex],
      fallback,
    );
    if (!result.ok) throw new Error(result.detail);
    expect(
      result.budget.links.map((link) => [link.hardLimit, link.substantiveLimit, link.repairLimit]),
    ).toEqual([
      [19, 11, 8],
      [20, 12, 8],
    ]);
    expect(result.budget.links.map((link) => link.softLimit)).toEqual([2, 3]);
    expect(
      result.budget.links.every(
        (link) => link.substantiveLimit + link.repairLimit <= link.hardLimit,
      ),
    ).toBe(true);
    expect(result.budget.provenance.join(' ')).toContain('harnesses.headless.maxTurns');
    expect(result.budget.provenance.join(' ')).toContain('harnesses.headless.maxToolCalls');
  });

  it('requires enough budget on every configured fallback and refuses before a model call', () => {
    expect(
      resolveEvidenceBudget(requirements, [limit(), limit({ index: 1, maxTurns: 3 })], fallback),
    ).toMatchObject({ ok: false, reason: 'turn_limit' });
  });

  it('accepts required input exactly at its conservative context boundary and rejects one byte more', () => {
    const original = resolveEvidenceBudget(requirements, [limit()], fallback);
    if (!original.ok) throw new Error(original.detail);
    const requiredWireBytes =
      requirements.requiredWireBytes +
      original.budget.inputByteLimit -
      original.budget.requiredInputBytes;
    expect(
      resolveEvidenceBudget({ ...requirements, requiredWireBytes }, [limit()], fallback),
    ).toMatchObject({ ok: true });
    expect(
      resolveEvidenceBudget(
        { ...requirements, requiredWireBytes: requiredWireBytes + 1 },
        [limit()],
        fallback,
      ),
    ).toMatchObject({ ok: false, reason: 'context_limit' });
  });

  it('bounds unknown capacity, total tool output and optional reads without claiming a model context size', () => {
    const result = resolveEvidenceBudget(requirements, [limit({ contextWindow: null })], fallback);
    if (!result.ok) throw new Error(result.detail);
    expect(result.budget.contextTokens).toBe(EVIDENCE_SUPPORT_POLICY.unknownContextTokens);
    expect(
      result.budget.responseByteLimit +
        result.budget.requiredInputBytes -
        requirements.requiredWireBytes +
        result.budget.optionalCalls * EVIDENCE_SUPPORT_POLICY.maxArgumentBytes,
    ).toBe(result.budget.inputByteLimit);
    expect(result.budget.optionalCalls).toBeLessThanOrEqual(EVIDENCE_SUPPORT_POLICY.optionalCalls);
    expect(result.budget.provenance[0]).toContain('unknown');
    expect(
      resolveEvidenceBudget(
        { ...requirements, requiredWireBytes: 1_000_000 },
        [limit({ contextWindow: null })],
        fallback,
      ),
    ).toMatchObject({ ok: false, reason: 'context_limit' });
  });

  it('reserves a purpose’s own argument cap per call instead of the default', () => {
    const many = {
      ...requirements,
      purposeMaxTurns: 200,
      purposeOptionalCalls: 150,
      purposeBytesPerToken: 3,
    };
    const wide = resolveEvidenceBudget(many, [limit({ contextWindow: 475_000 })], fallback);
    const narrow = resolveEvidenceBudget(
      { ...many, purposeArgumentBytes: 512 },
      [limit({ contextWindow: 475_000 })],
      fallback,
    );
    if (!wide.ok || !narrow.ok) throw new Error('budget refused');
    expect(narrow.budget.optionalCalls).toBe(150);
    expect(narrow.budget.responseByteLimit - wide.budget.responseByteLimit).toBe(
      (EVIDENCE_SUPPORT_POLICY.maxArgumentBytes - 512) * (requirements.requiredReadTurns + 150),
    );
  });

  it('uses one finite deadline and honors a shorter explicit deadline', () => {
    expect(
      resolveEvidenceBudget({ ...requirements, purposeTimeoutMs: 900_000 }, [limit()], fallback),
    ).toMatchObject({ ok: true, budget: { timeoutMs: 360_000 } });
    expect(
      resolveEvidenceBudget({ ...requirements, callerTimeoutMs: 1234 }, [limit()], fallback),
    ).toMatchObject({ ok: true, budget: { timeoutMs: 1234 } });
  });

  it('refuses invalid or uncounted limits and preserves fixed-purpose caps', () => {
    expect(
      resolveEvidenceBudget(
        { ...requirements, requiredReadTurns: Number.POSITIVE_INFINITY },
        [limit()],
        fallback,
      ),
    ).toMatchObject({ ok: false, reason: 'invalid_limits' });
    expect(resolveEvidenceBudget(requirements, [], { ...fallback, unit: null })).toMatchObject({
      ok: false,
      reason: 'unsupported_harness',
    });
    expect(
      resolveEvidenceBudget(requirements, [limit({ softTurnCapShare: Number.NaN })], fallback),
    ).toMatchObject({ ok: false, reason: 'invalid_limits' });
    expect(resolveEvidenceBudget(requirements, [limit(), limit()], fallback)).toMatchObject({
      ok: false,
      reason: 'invalid_limits',
    });
    expect(
      executionLimitOf(
        { mode: 'headless', harness: 'claude_code', maxTurns: 1 },
        { maxTurns: 999, maxToolCalls: 999 },
        null,
      )?.maxTurns,
    ).toBe(1);
    expect(
      executionLimitOf(
        { mode: 'user_session', harness: 'claude_code', maxTurns: null },
        undefined,
        null,
      ),
    ).toBeNull();
  });
});
