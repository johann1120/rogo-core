// K1 — the deterministic triage heuristic. Pure over a synthetic evidence bundle
// (no ports, no SDK): proves the severity ladder — invariant violations (high)
// → stale CR → error logs → healthy — and that
// a clean bundle reads as info.

import type { CrStatus } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { InvariantViolation } from '../../../src/platform/core/domain/invariants.js';
import type { TriageEvidence } from '../../../src/platform/features/triage/triageEvidence.js';
import {
  deriveHeuristicVerdict,
  parseVerdict,
} from '../../../src/platform/features/triage/triageVerdict.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

function workflow(status: CrStatus = 'design'): TriageEvidence['workflow'] {
  const { projection, view } = materializeCrFixture({
    crId: 'cr-1',
    status,
    phases: [
      { id: 'p1', number: 1, status: 'completed' },
      { id: 'p2', number: 2, status: 'pending' },
    ],
    updatedAt: new Date('2026-07-01T00:00:01.000Z'),
  });
  return {
    source: 'projection',
    workflowId: 'cr-cr-1',
    dbStatus: status,
    status: view,
    progress: { status, totalPhases: 2, completedPhaseCount: 1, cyclesUsedByStep: {} },
    generation: projection.generation,
    seq: projection.seq,
    updatedAt: projection.updatedAt,
  };
}

// A healthy baseline; each test perturbs one axis.
function evidence(over: Partial<TriageEvidence> = {}): TriageEvidence {
  return {
    crId: 'cr-1',
    gatheredAt: '2026-07-01T00:00:00.000Z',
    snapshot: {
      present: true,
      status: 'design',
      crNumber: 1,
      phaseCount: 2,
      openTicketCount: 0,
      workflowId: 'cr-cr-1',
    },
    workflow: workflow(),
    eventLog: {
      count: 2,
      firstEventAt: '2026-07-01T00:00:00.000Z',
      lastEventAt: '2026-07-01T00:00:01.000Z',
      lastEventType: 'cr.state.changed',
      transitions: [{ from: 'draft', to: 'design' }],
      terminalEvents: [],
      correlationIds: ['corr-1'],
    },
    invariants: { ok: true, violations: [] },
    staleness: { stale: false, stalenessMs: 1000 },
    logs: {
      available: true,
      correlationIds: ['corr-1'],
      lineCount: 10,
      errorLineCount: 0,
      sampleErrors: [],
    },
    ...over,
  };
}

function violation(invariant: string): InvariantViolation {
  return { invariant, changeRequestId: 'cr-1', message: `${invariant} broke` };
}

describe('deriveHeuristicVerdict', () => {
  it('rates a clean CR as info with no action', () => {
    const v = deriveHeuristicVerdict(evidence());
    expect(v.severity).toBe('info');
    expect(v.suspectedComponent).toBe('none');
    expect(v.suggestedRemediation).toMatch(/no action/i);
    expect(v.source).toBe('heuristic');
  });

  it('rates an invariant violation as high, mapped to its component', () => {
    const v = deriveHeuristicVerdict(
      evidence({ invariants: { ok: false, violations: [violation('status-parity')] } }),
    );
    expect(v.severity).toBe('high');
    expect(v.suspectedComponent).toBe('snapshot read model');
  });

  it('rates a stuck (stale) CR as high and points at the workflow', () => {
    const v = deriveHeuristicVerdict(
      evidence({
        staleness: { stale: true, stalenessMs: 720_000 },
        workflow: { ...workflow('implementation'), generation: 2, seq: 14 },
      }),
    );
    expect(v.severity).toBe('high');
    expect(v.suspectedComponent).toContain('temporal-workflow');
    expect(v.suggestedRemediation).toMatch(/K2|deferred|re-drive/i);
    expect(v.evidence).toContain('checkpoint: generation=2 seq=14 at=2026-07-01T00:00:01.000Z');
  });

  it('rates error logs (with consistent read models) as medium', () => {
    const v = deriveHeuristicVerdict(
      evidence({
        logs: {
          available: true,
          correlationIds: ['corr-1'],
          lineCount: 50,
          errorLineCount: 3,
          sampleErrors: ['boom'],
        },
      }),
    );
    expect(v.severity).toBe('medium');
    expect(v.evidence.join(' ')).toContain('boom');
  });

  it('rates invalid current state as a proven invariant failure', () => {
    const v = deriveHeuristicVerdict(
      evidence({ invariants: { ok: false, violations: [violation('cr-state')] } }),
    );
    expect(v).toMatchObject({
      severity: 'high',
      suspectedComponent: 'workflow',
      confidence: 'high',
    });
    expect(v.evidence).toEqual(['invariant[cr-state]: cr-state broke']);
  });

  it('does not invent divergence from a checkpoint identity when invariants are clean', () => {
    const v = deriveHeuristicVerdict(
      evidence({ workflow: { ...workflow(), generation: 5, seq: 19 } }),
    );
    expect(v).toMatchObject({ severity: 'info', suspectedComponent: 'none' });
  });

  it('rates a consistent terminal checkpoint as healthy', () => {
    const v = deriveHeuristicVerdict(
      evidence({
        snapshot: {
          present: true,
          status: 'completed',
          crNumber: 1,
          phaseCount: 2,
          openTicketCount: 0,
          workflowId: 'cr-cr-1',
        },
        workflow: workflow('completed'),
      }),
    );
    expect(v.severity).toBe('info');
  });
});

describe('parseVerdict (the untrusted-LLM parse guard)', () => {
  it('parses a valid verdict JSON object and marks it source:llm', () => {
    const v = parseVerdict(
      JSON.stringify({
        severity: 'high',
        suspectedComponent: 'workflow',
        summary: 'stuck',
        suggestedRemediation: 'look at it',
        confidence: 'medium',
        evidence: ['a', 'b'],
      }),
    );
    expect(v).toMatchObject({
      severity: 'high',
      suspectedComponent: 'workflow',
      confidence: 'medium',
      evidence: ['a', 'b'],
      source: 'llm',
    });
  });

  it('extracts the JSON object even with prose around it (models add preamble)', () => {
    const v = parseVerdict('Here is my verdict:\n{"severity":"critical"}\nThanks!');
    expect(v?.severity).toBe('critical');
  });

  it('rejects (→ null) a missing or invalid severity — so the heuristic stands', () => {
    expect(parseVerdict('{"summary":"no severity"}')).toBeNull();
    expect(parseVerdict('{"severity":"catastrophic"}')).toBeNull();
    expect(parseVerdict('{"severity":123}')).toBeNull();
  });

  it('rejects (→ null) non-JSON / malformed text', () => {
    expect(parseVerdict('no json here at all')).toBeNull();
    expect(parseVerdict('')).toBeNull();
    expect(parseVerdict('{ not valid json')).toBeNull();
  });

  it('defaults confidence to low and evidence to [] when absent or wrong-typed', () => {
    const v = parseVerdict('{"severity":"low","confidence":"bogus","evidence":"nope"}');
    expect(v).toMatchObject({ severity: 'low', confidence: 'low', evidence: [] });
  });

  it('drops non-string evidence entries', () => {
    const v = parseVerdict('{"severity":"info","evidence":["ok",1,null,"also"]}');
    expect(v?.evidence).toEqual(['ok', 'also']);
  });
});
