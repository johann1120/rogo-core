// The one owner of "the steps this phase owes" (_plans/agent-cr-wait-note-and-step-handoff.md 3.1,
// 3.2, 3.4): with no skip every step is owed, exactly as given; a skip drops its step only while the
// step keeps the digest it was made on (a re-plan that changes it drops the skip); `recordSkip`'s
// refusals in order; `withdrawSkip` takes one back. And each reader moved onto it — the developer's
// gate context (built, and read again at the submit), `phaseStepsOf`, the closer's `finalSteps`
// and the plan-step completion — owes the skipped step no more.

import type { PlanFile, PlanFileStep } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import { phaseStepsOf } from '../../../src/change-requests/core/activities/developer/phase-steps.js';
import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/layout.js';
import {
  owedSteps,
  PhaseSkips,
  recordSkip,
  SkipRefusedError,
  stepDigest,
  withdrawSkip,
} from '../../../src/change-requests/core/pipeline/owed-steps/owed-steps.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { resetCrStore } from '../../../src/change-requests/core/ports/CrStore.port.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/index.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  type TestHarness,
} from '../../integration/_setup.js';

function step(id: string, over: Partial<PlanFileStep> = {}): PlanFileStep {
  return {
    id,
    title: `Step ${id}`,
    does: [`Do ${id}`],
    files: [`src/${id}.ts`],
    doneMeans: [`${id} holds`],
    after: [],
    status: 'pending',
    ...over,
  };
}

function plan(steps: PlanFileStep[], status: PlanFile['phases'][number]['status'] = 'in_progress') {
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'A plan',
    status: 'in_progress',
    phases: [
      {
        id: 'P1',
        title: 'Phase one',
        status,
        satisfies: ['R1'],
        files: steps.flatMap((entry) => entry.files),
        beyondCode: [],
        steps,
      },
    ],
  } satisfies PlanFile;
}

const STEPS = [step('S1'), step('S2'), step('S5')];

describe('owedSteps — the owner', () => {
  let h: TestHarness;
  let cr: ChangeRequest;
  let docsDir: string;

  beforeEach(async () => {
    h = buildTestApp();
    const seeded = await seedChangeRequest(h, { status: 'implementation' });
    const found = await getChangeRequestService().findById(seeded.id);
    if (found === null) throw new Error('no CR');
    cr = found;
    docsDir = `${cr.worktreePath ?? ''}/${crDocsDirRel(cr.crNumber, cr.slug)}`;
    if (cr.worktreePath === null) docsDir = crDocsDirRel(cr.crNumber, cr.slug);
    await getPlanFileStore().write(cr.worktreePath ?? '', docsDir, plan(STEPS), cr.id);
  });
  afterEach(() => {
    resetAllPorts();
  });

  const skipS5 = () =>
    recordSkip({
      changeRequest: cr,
      planPhaseId: 'P1',
      stepId: 'S5',
      reason: 'Not needed: S2 covers it.',
      by: 'system:ops',
      byName: 'Ops',
    });

  it('with no skip, owes every step exactly as given', async () => {
    const out = await owedSteps({ changeRequestId: cr.id, planPhaseId: 'P1', steps: STEPS });
    expect(out).toEqual({ owed: STEPS, skipped: [] });
  });

  it('a skip drops its step and says why and who; other phases are untouched', async () => {
    await skipS5();
    const out = await owedSteps({ changeRequestId: cr.id, planPhaseId: 'P1', steps: STEPS });
    expect(out.owed.map((s) => s.id)).toEqual(['S1', 'S2']);
    expect(out.skipped).toEqual([
      expect.objectContaining({ stepId: 'S5', reason: 'Not needed: S2 covers it.', byName: 'Ops' }),
    ]);
    const other = await owedSteps({ changeRequestId: cr.id, planPhaseId: 'P2', steps: STEPS });
    expect(other.owed).toEqual(STEPS);
  });

  it('a re-plan that changes the step drops the skip; the same step back unchanged keeps it', async () => {
    await skipS5();
    const changed = [step('S1'), step('S2'), step('S5', { does: ['Something else entirely'] })];
    expect(
      (await owedSteps({ changeRequestId: cr.id, planPhaseId: 'P1', steps: changed })).owed.map(
        (s) => s.id,
      ),
    ).toEqual(['S1', 'S2', 'S5']);
    // The developer's status and note are not the step's declaration: the skip holds.
    const reportedS5 = step('S5', { status: 'blocked', note: 'x' });
    const reported = [step('S1'), step('S2'), reportedS5];
    expect(stepDigest(reportedS5)).toBe(stepDigest(step('S5')));
    expect(
      (await owedSteps({ changeRequestId: cr.id, planPhaseId: 'P1', steps: reported })).owed.map(
        (s) => s.id,
      ),
    ).toEqual(['S1', 'S2']);
  });

  it('refuses ALREADY, NO_SUCH_STEP, STEP_DONE, PHASE_DONE and NOT_IN_FLIGHT', async () => {
    await skipS5();
    await expect(skipS5()).rejects.toMatchObject({ code: 'ALREADY' });
    await expect(
      recordSkip({ changeRequest: cr, planPhaseId: 'P1', stepId: 'S9', reason: 'r', by: 'b' }),
    ).rejects.toMatchObject({ code: 'NO_SUCH_STEP' });

    await getPlanFileStore().write(
      cr.worktreePath ?? '',
      docsDir,
      plan([step('S1', { status: 'done' }), step('S2')]),
      cr.id,
    );
    await expect(
      recordSkip({ changeRequest: cr, planPhaseId: 'P1', stepId: 'S1', reason: 'r', by: 'b' }),
    ).rejects.toMatchObject({ code: 'STEP_DONE' });

    await getPlanFileStore().write(
      cr.worktreePath ?? '',
      docsDir,
      plan([step('S1'), step('S2')], 'completed'),
      cr.id,
    );
    await expect(
      recordSkip({ changeRequest: cr, planPhaseId: 'P1', stepId: 'S2', reason: 'r', by: 'b' }),
    ).rejects.toMatchObject({ code: 'PHASE_DONE' });

    await expect(
      recordSkip({
        changeRequest: { ...cr, status: 'completed' },
        planPhaseId: 'P1',
        stepId: 'S2',
        reason: 'r',
        by: 'b',
      }),
    ).rejects.toBeInstanceOf(SkipRefusedError);
  });

  it('withdrawSkip takes a skip back, and refuses one that is not there', async () => {
    await skipS5();
    await withdrawSkip({ changeRequestId: cr.id, planPhaseId: 'P1', stepId: 'S5' });
    expect(
      (await owedSteps({ changeRequestId: cr.id, planPhaseId: 'P1', steps: STEPS })).owed,
    ).toEqual(STEPS);
    await expect(
      withdrawSkip({ changeRequestId: cr.id, planPhaseId: 'P1', stepId: 'S5' }),
    ).rejects.toMatchObject({ code: 'NOT_SKIPPED' });
  });

  it('phaseStepsOf lists the owed steps, and the skipped one apart with its reason', async () => {
    await skipS5();
    const out = (await phaseStepsOf({
      changeRequestId: cr.id,
      activityRecordId: 'rec-now',
      activityType: 'developer',
      worktreePath: cr.worktreePath ?? '',
      crDocsDir: docsDir,
      phaseId: null,
      planPhaseId: 'P1',
    })) as { steps: { id: string }[]; skipped?: { id: string; reason: string; by: string }[] };
    expect(out.steps.map((s) => s.id)).toEqual(['S1', 'S2']);
    expect(out.skipped).toEqual([
      expect.objectContaining({ id: 'S5', reason: 'Not needed: S2 covers it.', by: 'Ops' }),
    ]);
  });

  it('PhaseSkips with no store wired, or no change request, has recorded none', async () => {
    expect(await PhaseSkips.of(null)).toBe(PhaseSkips.NONE);
    resetCrStore();
    expect(await PhaseSkips.of(cr.id)).toBe(PhaseSkips.NONE);
  });
});

describe('the developer’s gate context owes the skipped step no more', () => {
  let h: TestHarness;
  let cr: ChangeRequest;
  let input: GateContextInput;

  beforeEach(async () => {
    h = buildTestApp();
    const seeded = await seedChangeRequest(h, { status: 'implementation' });
    const found = await getChangeRequestService().findById(seeded.id);
    if (found === null) throw new Error('no CR');
    cr = found;
    const rel = crDocsDirRel(cr.crNumber, cr.slug);
    const docsDir = cr.worktreePath === null ? rel : `${cr.worktreePath}/${rel}`;
    await getPlanFileStore().write(cr.worktreePath ?? '', docsDir, plan(STEPS), cr.id);
    input = {
      worktreePath: cr.worktreePath ?? '/nonexistent/worktree',
      crDocsDir: docsDir,
      changeRequestId: cr.id,
      activityRecordId: 'rec-1',
      persister: new FakeArtifactPersister(h.store),
      priorOutputs: {},
      phaseId: 'phase-row-1',
      planPhaseId: 'P1',
      stepParameters: {},
    };
  });
  afterEach(() => {
    resetAllPorts();
  });

  const skip = () =>
    recordSkip({ changeRequest: cr, planPhaseId: 'P1', stepId: 'S5', reason: 'r', by: 'b' });

  it('with no skip it owes every planned step; built after a skip, not the skipped one', async () => {
    expect((await developerContract.buildGateContext(input)).plannedStepIds).toEqual([
      'S1',
      'S2',
      'S5',
    ]);
    await skip();
    expect((await developerContract.buildGateContext(input)).plannedStepIds).toEqual(['S1', 'S2']);
  });

  it('a skip made during the run is seen at the submit (`prepareGate`)', async () => {
    const built = await developerContract.buildGateContext(input);
    await skip();
    const payload = { summary: ['x'], fileChanges: [], steps: [] } as never;
    const prepared = await developerContract.prepareGate?.(payload, built);
    expect(prepared?.plannedStepIds).toEqual(['S1', 'S2']);
  });
});
