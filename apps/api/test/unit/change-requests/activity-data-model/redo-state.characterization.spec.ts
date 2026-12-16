/* eslint-disable security/detect-object-injection -- Fixtures address canonical step-key JSON maps using local constants. */
// Suite: unit (vitest project `default`, no Docker).
// CHARACTERIZATION for _plans/activity-data-model.md, step 0.2 — pins TODAY's behaviour, which the
// run · step · round model must keep (or, where the plan says so, replace). Change an expectation
// only on purpose, naming the phase that changes it.
//
// What a redo leaves in the workflow's own state (`clearFor`, core/state/clear.ts), and what the
// documents and phases look like after a redo or a send-back:
//
//   - a redo resets its target step: `cycle: 0`, `status: 'pending'` (its records are read by
//     placement, one-cr-store 8.4: a step at cycle 0 names none)
//     (`resetStep`), the position's cycle 0, the gate's cursor gone — so the step's next entry is
//     cycle 1 again and the workflow no longer knows which records were the step's earlier rounds
//     (plan D3, D5); the steps before the target are untouched;
//   - phases: a redo to a CR step before implementation supersedes every phase (they leave the
//     state; `supersededPhaseIds`), a redo inside a phase only resets the affected phases to
//     pending (`resetPhaseIds`), keeping them;
//   - documents: a step's documents live under `steps/<stepId>--<type>/cycle-<n>/` (layout.ts
//     `stepKey`), and the produced-documents index is keyed (CR, path) — so a send-back's cycle 2
//     writes new paths, while a redo's re-entry at cycle 1 writes the SAME paths as the step's
//     first run: the index's latest is overwritten, its revisions keep both (plan D6).
//
// Held elsewhere and part of this characterization: cr-state.spec.ts ("CR clearing follows the
// complete pipeline suffix"), the redo-*.spec.ts unit specs, document-revisions.int.spec.ts.

import type {
  CrEvidenceRef,
  CrProgressGate,
  CrProgressState,
  CrProgressStep,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  activityStepId,
  stepDirRel,
  stepKey,
} from '../../../../src/change-requests/core/deliverables/layout.js';
import {
  assertCrState,
  clearFor,
  createCrState,
} from '../../../../src/change-requests/core/state/index.js';
import { FakeProducedDocumentRepository } from '../../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { createInMemoryStore } from '../../../../src/shared/core/ports/__fakes__/store.js';

const DESIGN = 'cr/design';
const REVIEW = 'cr/review';
const PHASES = 'cr/phases';
const FINAL = 'cr/final';
const P1 = 'phase:p1/develop';
const G1 = 'phase:p1/review';
const P2 = 'phase:p2/develop';
const G2 = 'phase:p2/review';

const ref = (id: string, kind: CrEvidenceRef['kind'] = 'activity_record'): CrEvidenceRef => ({
  kind,
  id,
});

function step(
  index: number,
  kind: CrProgressStep['kind'] = 'activity',
  statusOnEntry: CrProgressStep['statusOnEntry'] = 'design',
): CrProgressStep {
  return {
    stepIndex: index,
    kind,
    statusOnEntry,
    activityType: kind === 'activity' ? 'developer' : null,
    status: 'success',
    cycle: 2,
  };
}

function gate(): CrProgressGate {
  return {
    cycle: 2,
    at: 'validators',
    reviewRounds: 2,
    checkFailures: 0,
    roundAllowance: 5,
    checkAllowance: 5,
    decisions: { reviewer: { recordId: 'reviewed', verdict: 'approved', status: 'success' } },
    failedListRef: ref('failed-list-1', 'failed_list'),
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'open',
    overrideRef: null,
  };
}

// A CR past its second phase, every step at cycle 2 with a record per cycle.
function fixture(): CrProgressState {
  const state = createCrState({
    crId: 'cr-adm',
    correlationId: 'corr-adm',
    definitionHash: 'frozen-definition',
  });
  state.steps = {
    [DESIGN]: step(10),
    [REVIEW]: step(20, 'gate_cycle', 'design_review'),
    [PHASES]: step(30, 'child_workflow', 'implementation'),
    [FINAL]: step(40, 'activity', 'final_review'),
    [P1]: step(3, 'activity', 'implementation'),
    [G1]: step(9, 'gate_cycle', 'implementation'),
    [P2]: step(3, 'activity', 'implementation'),
    [G2]: step(9, 'gate_cycle', 'implementation'),
  };
  state.gates = { [REVIEW]: gate(), [G1]: gate(), [G2]: gate() };
  state.position = {
    crStepKey: FINAL,
    crStepIndex: 40,
    phaseId: null,
    phaseIndex: -1,
    phaseStepKey: null,
    phaseStepIndex: -1,
    activityType: 'developer',
    cycle: 2,
    gateAt: null,
  };
  state.phases = [
    { id: 'p1', number: 1, name: 'First', description: null, status: 'completed' },
    { id: 'p2', number: 2, name: 'Second', description: null, status: 'completed' },
  ];
  assertCrState(state);
  return state;
}

describe('characterization (activity-data-model 0.2): what a redo leaves in the state', () => {
  it('resets the target step to cycle 0 with no records, the position at cycle 0, its gate gone', () => {
    const state = fixture();
    const { state: next } = clearFor(state, { kind: 'redo', targetStepKey: REVIEW });

    expect(next.steps[REVIEW]).toMatchObject({ status: 'pending', cycle: 0 });
    expect(next.position).toMatchObject({ crStepKey: REVIEW, cycle: 0, gateAt: null });
    // The gate's cursor goes with it, so the gate starts again at cycle 1 (shared-steps.ts
    // `runGateCycle`: no stored cursor → `cycle: 1`).
    expect(next.gates[REVIEW]).toBeUndefined();
    // Every later step is reset the same way: the workflow forgets their records too (plan D5).
    for (const key of [FINAL]) {
      expect(next.steps[key]).toMatchObject({ status: 'pending', cycle: 0 });
    }
    // The steps before the target are untouched, their cycle and records kept.
    expect(next.steps[DESIGN]).toEqual(state.steps[DESIGN]);
  });

  it('a redo to a CR step before implementation supersedes every phase: they leave the state', () => {
    const { state: next, effects } = clearFor(fixture(), { kind: 'redo', targetStepKey: REVIEW });
    expect(effects.supersededPhaseIds).toEqual(['p1', 'p2']);
    expect(effects.resetPhaseIds).toEqual(['p1', 'p2']);
    expect(next.phases).toEqual([]);
    expect(Object.keys(next.steps).filter((key) => key.startsWith('phase:'))).toEqual([]);
  });

  it('a redo inside a phase keeps the phases, resetting the affected ones to pending', () => {
    const state = fixture();
    const { state: next, effects } = clearFor(state, { kind: 'redo', targetStepKey: G1 });
    expect(effects.supersededPhaseIds).toEqual([]);
    expect(effects.resetPhaseIds).toEqual(['p1', 'p2']);
    expect(next.phases.map((p) => [p.id, p.status])).toEqual([
      ['p1', 'pending'],
      ['p2', 'pending'],
    ]);
    expect(next.steps[G1]).toMatchObject({ status: 'pending', cycle: 0 });
    expect(next.steps[P1]).toEqual(state.steps[P1]);
    expect(next.position).toMatchObject({ phaseId: 'p1', phaseStepKey: G1, cycle: 0 });
  });
});

// The step folder of `default-cr-3`'s architect at `cycle`, as the executor keys it.
function folder(cycle: number): string {
  return stepDirRel(
    12,
    'add-health',
    stepKey(activityStepId('default-cr-3', 'solution_architect'), cycle),
  );
}

describe('characterization (activity-data-model 0.2): documents after a send-back and a redo', () => {
  const CR = 'cr-adm';

  it("a send-back's cycle 2 writes new paths; a redo's cycle 1 overwrites the first run's index entry", async () => {
    const store = createInMemoryStore();
    const documents = new FakeProducedDocumentRepository(store);
    const firstRun = `${folder(1)}/result.json`;
    const sentBack = `${folder(2)}/result.json`;

    await documents.save(CR, 'record-cycle-1', firstRun, '{"v":1}');
    await documents.save(CR, 'record-cycle-2', sentBack, '{"v":2}');
    // The redo: the step is told cycle 1 again, so its folder is the first run's.
    const redone = `${folder(1)}/result.json`;
    expect(redone).toBe(firstRun);
    await documents.save(CR, 'record-after-redo', redone, '{"v":3}');

    expect(firstRun).toBe(
      '_rogo/change-requests/CR-12-add-health/steps/default-cr-3--solution_architect/cycle-1/result.json',
    );
    expect(sentBack).not.toBe(firstRun);
    // The index: one entry per path, the latest write — the redo's replaced the first run's.
    expect((await documents.latest(CR, firstRun))?.content).toBe('{"v":3}');
    expect((await documents.latest(CR, firstRun))?.activityRecordId).toBe('record-after-redo');
    expect((await documents.latest(CR, sentBack))?.content).toBe('{"v":2}');
    // The revisions keep both writes of the shared path.
    expect((await documents.history(CR, firstRun)).map((r) => r.activityRecordId)).toEqual([
      'record-cycle-1',
      'record-after-redo',
    ]);
  });
});
