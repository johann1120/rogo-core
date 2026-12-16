// G4 (deterministic lane, runs in the credential-free gate) — replay every
// golden fixture through the production fold + output parser and assert its
// expected shape/metrics. A prompt edit or parser change that degrades the
// agent's structured output turns this red. The LLM-judge lane (eval:golden)
// is separate and credential-gated.

import { describe, expect, it } from 'vitest';

import { runGoldenFixture } from '../../../src/agent-execution/infrastructure/agents/eval/golden-eval.js';
import { GOLDEN_FIXTURES } from '../../fixtures/golden-traces/fixtures.js';

describe('golden-trace eval (G4 deterministic)', () => {
  for (const fx of GOLDEN_FIXTURES) {
    it(`replays "${fx.name}" to its expected shape`, () => {
      const result = runGoldenFixture(fx);
      // Surface the exact mismatch in the failure message.
      expect(result.failures, result.failures.join('; ')).toEqual([]);
      expect(result.passed).toBe(true);
    });
  }

  it('captures behavioural signals for the drift baseline', () => {
    const devFixture = GOLDEN_FIXTURES.find((f) => f.name === 'developer-code-change');
    if (!devFixture) throw new Error('developer fixture missing');
    const dev = runGoldenFixture(devFixture);
    expect(dev.toolNames).toContain('Edit');
    expect(dev.shape).toBe('code_change');
  });
});
