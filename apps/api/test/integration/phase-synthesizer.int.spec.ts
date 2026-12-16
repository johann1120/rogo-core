// The production PhaseSynthesizer (`new PhaseSynthesizer()`, wired in wiring.ts) over the fake
// PhaseService: phases from the producer's output, one default phase without one, the rows a
// crash left reused per phase number, and a redo's reset archiving the set before a fresh one.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PhaseSynthesizer } from '../../src/change-requests/core/pipeline/PhaseSynthesizer.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getRecordPlacement } from '../../src/change-requests/core/ports/RecordPlacement.port.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

// Each phase's run, as the CR store documents hold it (one-cr-store 6.2).
function phaseRunIds(store: InMemoryStore): Map<string, string | null> {
  return new Map(
    [...store.crDocuments.values()].flatMap((row) =>
      (row.view.phases ?? []).map((phase) => [phase.id, phase.runId] as const),
    ),
  );
}

describe('PhaseSynthesizer', () => {
  let store: InMemoryStore;
  const crId = '00000000-0000-4000-8000-000000000111';
  const synthesizer = new PhaseSynthesizer();

  beforeEach(() => {
    ({ store } = buildTestApp());
    store.changeRequests.set(crId, {
      id: crId,
      repositoryId: TEST_IDS.repositoryId,
      crNumber: 1,
      slug: 'cr-1',
      title: 'CR 1',
      description: null,
      status: 'planning',
      targetBranch: 'develop',
      autoMerge: true,
      featureBranchName: 'feature/cr-1-synth',
      worktreePath: '/fake/wt',
      kind: null,
      prUrl: null,
      createdBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      revision: 0,
    });
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('no producer output → one default phase', async () => {
    const phases = await synthesizer.synthesize(crId, null);
    expect(phases.map((p) => [p.phaseNumber, p.phaseName, p.description])).toEqual([
      [1, 'default', 'auto-synthesized for Null-pipeline demo'],
    ]);
  });

  it('a phases field that is not a list of named specs → one default phase', async () => {
    const phases = await synthesizer.synthesize(crId, { phases: ['first', 'second'] });
    expect(phases.map((p) => p.phaseName)).toEqual(['default']);
  });

  it('producerOutput.phases → one phase per spec, numbered in order, descriptions kept', async () => {
    const phases = await synthesizer.synthesize(crId, {
      phases: [{ name: 'first' }, { name: 'second', description: 'second phase' }],
    });
    expect(phases.map((p) => [p.phaseNumber, p.phaseName, p.description])).toEqual([
      [1, 'first', null],
      [2, 'second', 'second phase'],
    ]);
    expect(await getPhaseService().findByCrId(crId)).toHaveLength(2);
  });

  it('a row that already exists is reused, a missing one created — a repeat after a crash', async () => {
    await getPhaseService().create({
      changeRequestId: crId,
      phaseNumber: 1,
      phaseName: 'pre-existing',
    });
    const phases = await synthesizer.synthesize(crId, {
      phases: [{ name: 'ignored' }, { name: 'second' }],
    });
    expect(phases.map((p) => [p.phaseNumber, p.phaseName])).toEqual([
      [1, 'pre-existing'],
      [2, 'second'],
    ]);
    const again = await synthesizer.synthesize(crId, {
      phases: [{ name: 'ignored' }, { name: 'second' }],
    });
    expect(again.map((p) => p.id)).toEqual(phases.map((p) => p.id));
  });

  it('reset archives the phases already run and creates a fresh set', async () => {
    const first = await synthesizer.synthesize(crId, { phases: [{ name: 'old' }] });
    const fresh = await synthesizer.synthesize(
      crId,
      { phases: [{ name: 'new one' }, { name: 'new two' }] },
      { reset: true },
    );
    expect(fresh.map((p) => [p.phaseNumber, p.phaseName])).toEqual([
      [1, 'new one'],
      [2, 'new two'],
    ]);
    expect(fresh.map((p) => p.id)).not.toContain(first[0]?.id);
    expect(store.supersededPhases.has(first[0]?.id ?? '')).toBe(true);
    expect((await getPhaseService().findByCrId(crId)).map((p) => p.phaseName)).toEqual([
      'new one',
      'new two',
    ]);
  });

  // activity-data-model 3.3: `implementation_phases.run_id` is the run the phase was made in.
  it('a phase carries its run: the CR’s current run when it is made', async () => {
    const run = await getRecordPlacement().openRun({
      changeRequestId: crId,
      cause: { kind: 'start' },
      startedBy: null,
    });
    const phases = await synthesizer.synthesize(crId, {
      phases: [{ name: 'first' }, { name: 'second' }],
    });
    const runIds = phaseRunIds(store);
    expect(phases.map((p) => runIds.get(p.id))).toEqual([run.id, run.id]);
  });

  it('a re-plan after a start-over puts the fresh phases in the new run', async () => {
    const placement = getRecordPlacement();
    const first = await placement.openRun({
      changeRequestId: crId,
      cause: { kind: 'start' },
      startedBy: null,
    });
    const old = await synthesizer.synthesize(crId, { phases: [{ name: 'old' }] });
    const second = await placement.openRun({
      changeRequestId: crId,
      cause: { kind: 'restart', redoRequestId: '00000000-0000-4000-8000-0000000000aa' },
      startedBy: null,
    });
    const fresh = await synthesizer.synthesize(
      crId,
      { phases: [{ name: 'new' }] },
      { reset: true },
    );
    const runIds = phaseRunIds(store);
    expect(runIds.get(old[0]?.id ?? '')).toBe(first.id);
    expect(runIds.get(fresh[0]?.id ?? '')).toBe(second.id);
  });

  it('a CR with no run (started before run history) makes its phases with no run', async () => {
    const phases = await synthesizer.synthesize(crId, null);
    expect(phaseRunIds(store).get(phases[0]?.id ?? '')).toBeNull();
  });
});
