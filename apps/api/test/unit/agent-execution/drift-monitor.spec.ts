// G4 prod-drift math: baselines per (activityType, agentId, promptHash, model)
// and N-σ deviation detection.

import { describe, expect, it } from 'vitest';

import {
  type AgentRunRecord,
  behaviorKey,
  computeBaselines,
  detectDrift,
} from '../../../src/agent-execution/infrastructure/agents/eval/drift-monitor.js';

function rec(promptHash: string, metrics: Record<string, number>): AgentRunRecord {
  return { activityType: 'developer', agentId: 'a1', promptHash, model: 'sonnet', metrics };
}

describe('drift monitor (G4)', () => {
  it('keys behaviour by activityType|agentId|promptHash|model', () => {
    expect(behaviorKey(rec('h1', {}))).toBe('developer|a1|h1|sonnet');
  });

  it('groups baselines per behaviour key', () => {
    const baselines = computeBaselines([
      rec('h1', { numTurns: 4 }),
      rec('h1', { numTurns: 6 }),
      rec('h2', { numTurns: 20 }),
    ]);
    expect(baselines.size).toBe(2);
    expect(baselines.get('developer|a1|h1|sonnet')?.metrics['numTurns']?.mean).toBe(5);
  });

  it('flags a metric that crosses the sigma threshold', () => {
    const baselines = computeBaselines([
      rec('h1', { numTurns: 4 }),
      rec('h1', { numTurns: 5 }),
      rec('h1', { numTurns: 6 }),
    ]);
    const baseline = baselines.get('developer|a1|h1|sonnet');
    if (!baseline) throw new Error('missing baseline');
    // mean 5, stddev ~0.816 → 20 is ~18σ away.
    const findings = detectDrift(baseline, { numTurns: 20 }, 3);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.metric).toBe('numTurns');
    // 5 is within range → no finding.
    expect(detectDrift(baseline, { numTurns: 5 }, 3)).toEqual([]);
  });

  it('treats any change from a constant baseline as drift', () => {
    const baselines = computeBaselines([rec('h1', { numTurns: 3 }), rec('h1', { numTurns: 3 })]);
    const baseline = baselines.get('developer|a1|h1|sonnet');
    if (!baseline) throw new Error('missing baseline');
    expect(detectDrift(baseline, { numTurns: 4 }, 3)).toHaveLength(1);
    expect(detectDrift(baseline, { numTurns: 3 }, 3)).toEqual([]);
  });
});
