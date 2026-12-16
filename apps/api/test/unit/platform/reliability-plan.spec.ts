// K4 — the pure reliability-agent decision core. Proves the blast-radius guard
// (assertE2eTarget refuses anything but the disposable e2e stack), the three-way
// outcome (healed / failed / inconclusive — a probe that drove NOTHING is never a
// pass), and the run rollup — all with no docker.

import { describe, expect, it } from 'vitest';

import type { InvariantViolation } from '../../../src/platform/core/domain/invariants.js';
import {
  assertE2eTarget,
  evaluateProbe,
  type ReliabilityProbeResult,
  summarizeRun,
  UnsafeTargetError,
} from '../../../src/platform/features/reliability/reliabilityPlan.js';

describe('assertE2eTarget (the blast-radius guard)', () => {
  it('accepts the disposable e2e api (port 4600)', () => {
    expect(assertE2eTarget('http://localhost:4600').port).toBe('4600');
    expect(assertE2eTarget('http://127.0.0.1:4600').href).toContain('4600');
  });

  it('refuses the dev stack (4500), prod (no/other port), and junk — fail-loud', () => {
    expect(() => assertE2eTarget('http://localhost:4500')).toThrow(UnsafeTargetError);
    expect(() => assertE2eTarget('https://api.rogo.example.com')).toThrow(UnsafeTargetError);
    expect(() => assertE2eTarget('http://localhost:3000')).toThrow(UnsafeTargetError);
    expect(() => assertE2eTarget('not-a-url')).toThrow(UnsafeTargetError);
    expect(() => assertE2eTarget()).toThrow(UnsafeTargetError);
    expect(() => assertE2eTarget('ftp://localhost:4600')).toThrow(UnsafeTargetError);
  });
});

// A healed baseline: a CR was driven and landed on the expected terminal cleanly.
function probeResult(over: Partial<ReliabilityProbeResult> = {}): ReliabilityProbeResult {
  return {
    scenario: 'redis-publish-drop',
    faultPolicy: '[]',
    runbook: 'must still complete',
    drivenCrId: 'cr-1',
    expectedStatus: 'completed',
    observedStatus: 'completed',
    invariantsByCr: [{ crId: 'cr-1', violations: [] }],
    ...over,
  };
}

// A probe where NOTHING was driven (drivenCrId/observedStatus absent) — the
// vacuous case.
function noDriveProbe(over: Partial<ReliabilityProbeResult> = {}): ReliabilityProbeResult {
  return {
    scenario: 'redis-publish-drop',
    faultPolicy: '[]',
    runbook: 'must still complete',
    expectedStatus: 'completed',
    invariantsByCr: [],
    ...over,
  };
}

function violation(invariant: string, crId: string | null = 'cr-1'): InvariantViolation {
  return { invariant, changeRequestId: crId, message: `${invariant} broke` };
}

describe('evaluateProbe', () => {
  it('HEALED when the driven CR reached the expected terminal cleanly', () => {
    const v = evaluateProbe(probeResult());
    expect(v.outcome).toBe('healed');
    expect(v.healed).toBe(true);
    expect(v.note).toMatch(/no invariant violation/);
  });

  it('INCONCLUSIVE (never a pass) when nothing was driven', () => {
    const v = evaluateProbe(noDriveProbe());
    expect(v.outcome).toBe('inconclusive');
    expect(v.healed).toBe(false);
    expect(v.note).toMatch(/nothing was tested/);
  });

  it('FAILED when the driven CR landed on the wrong terminal under the fault', () => {
    const v = evaluateProbe(probeResult({ observedStatus: 'failed' }));
    expect(v.outcome).toBe('failed');
    expect(v.note).toContain('required "completed"');
  });

  it('FAILED on an invariant violation on the driven CR', () => {
    const v = evaluateProbe(
      probeResult({ invariantsByCr: [{ crId: 'cr-1', violations: [violation('status-parity')] }] }),
    );
    expect(v.outcome).toBe('failed');
    expect(v.violationCount).toBe(1);
  });

  it('FAILED (fail-safe) when the probe itself errored', () => {
    const v = evaluateProbe(noDriveProbe({ error: 'api unreachable' }));
    expect(v.outcome).toBe('failed');
    expect(v.note).toContain('could not complete');
  });
});

describe('summarizeRun', () => {
  it('is green ONLY when every scenario healed', () => {
    const s = summarizeRun([
      evaluateProbe(probeResult({ scenario: 'a' })),
      evaluateProbe(
        probeResult({
          scenario: 'b',
          invariantsByCr: [{ crId: 'cr-1', violations: [violation('status-parity')] }],
        }),
      ),
    ]);
    expect(s).toMatchObject({ total: 2, healed: 1, failed: 1, inconclusive: 0, allHealed: false });
    expect(s.notHealed[0]?.scenario).toBe('b');
  });

  it('an inconclusive scenario is NOT green (closes the checked-nothing hole)', () => {
    const s = summarizeRun([
      evaluateProbe(probeResult({ scenario: 'a' })),
      evaluateProbe(noDriveProbe({ scenario: 'b' })),
    ]);
    expect(s).toMatchObject({ healed: 1, inconclusive: 1, allHealed: false });
    expect(s.notHealed.map((v) => v.outcome)).toContain('inconclusive');
  });

  it('reports allHealed for a fully-healed run', () => {
    expect(summarizeRun([evaluateProbe(probeResult())]).allHealed).toBe(true);
  });

  it('an empty run is not green', () => {
    expect(summarizeRun([]).allHealed).toBe(false);
  });
});
