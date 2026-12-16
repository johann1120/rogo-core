// The owner of "the accepted plan, amended" (_plans/plan-amend-step.md): `recordAmendment` stores
// one person-approved change to one step and writes it into `plan.yaml`; its refusals in order; a
// retry of the same id records nothing more; amendments apply in order and only while the step
// keeps the digest they were made on (a re-plan that changes it drops them). And the reader every
// later step goes through — `acceptedPlanOf` — reads the amended step over the planner delivery,
// which is never rewritten (the CR-11 shape: S6's `doneMeans` corrected, the build kept).

import type { CrViewPlanAmendment, PlanFile, PlanFileStep } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { acceptedPlanOf } from '../../../src/change-requests/core/activities/accepted-plan.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/layout.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { stepDigest } from '../../../src/change-requests/core/pipeline/owed-steps/owed-steps.js';
import {
  AmendRefusedError,
  amendedPhases,
  planAmendmentsOf,
  recordAmendment,
} from '../../../src/change-requests/core/pipeline/plan-amendments/plan-amendments.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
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
    cr: 'CR-11',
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

const S6 = step('S6', { doneMeans: ['The stub parity sweep matches all 274 served cards'] });
const AMENDED = [
  'The sweep matches the 51 cards the stub definition can match; the rest is it.fails with the reason',
];

describe('plan amendments — the owner', () => {
  let h: TestHarness;
  let cr: ChangeRequest;
  let docsDir: string;

  beforeEach(async () => {
    h = buildTestApp();
    const seeded = await seedChangeRequest(h, { status: 'implementation' });
    const found = await getChangeRequestService().findById(seeded.id);
    if (found === null) throw new Error('no CR');
    cr = found;
    docsDir =
      cr.worktreePath === null
        ? crDocsDirRel(cr.crNumber, cr.slug)
        : `${cr.worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`;
    await getPlanFileStore().write(cr.worktreePath ?? '', docsDir, plan([step('S1'), S6]), cr.id);
  });
  afterEach(() => {
    resetAllPorts();
  });

  const amend = (over: Partial<Parameters<typeof recordAmendment>[0]> = {}) =>
    recordAmendment({
      changeRequest: cr,
      planPhaseId: 'P1',
      stepId: 'S6',
      after: { doneMeans: AMENDED },
      reason: 'Only 51 can match: the stub definition is mapper defaults, outside this CR.',
      by: 'user:jo',
      id: 'exec-1',
      ...over,
    });
  const readPlan = () => getPlanFileStore().read(cr.worktreePath ?? '', docsDir, cr.id);

  it('records the amendment with its before, after and reason, and writes the step into plan.yaml', async () => {
    const amendment = await amend();
    expect(amendment).toMatchObject({
      planPhaseId: 'P1',
      stepId: 'S6',
      beforeDigest: stepDigest(S6),
      before: { doneMeans: S6.doneMeans },
      after: { doneMeans: AMENDED },
      reason: expect.stringContaining('51'),
    });
    expect(await planAmendmentsOf(cr.id)).toEqual([amendment]);
    const steps = (await readPlan())?.phases[0]?.steps;
    expect(steps?.find((s) => s.id === 'S6')?.doneMeans).toEqual(AMENDED);
    expect(steps?.find((s) => s.id === 'S1')).toEqual(step('S1'));
  });

  it('a retry of the same id records nothing more and answers the first', async () => {
    const first = await amend();
    const again = await amend({ after: { doneMeans: ['something else'] } });
    expect(again).toEqual(first);
    expect(await planAmendmentsOf(cr.id)).toHaveLength(1);
  });

  it('refuses a step the plan does not have, a closed phase, a change that changes nothing, an ended CR', async () => {
    await expect(amend({ stepId: 'S9' })).rejects.toMatchObject({ code: 'NO_SUCH_STEP' });
    await expect(amend({ after: { doneMeans: S6.doneMeans } })).rejects.toMatchObject({
      code: 'NO_CHANGE',
    });
    await expect(amend({ changeRequest: { ...cr, status: 'completed' } })).rejects.toBeInstanceOf(
      AmendRefusedError,
    );
    await getPlanFileStore().write(cr.worktreePath ?? '', docsDir, plan([S6], 'completed'), cr.id);
    await expect(amend()).rejects.toMatchObject({ code: 'PHASE_DONE' });
    expect(await planAmendmentsOf(cr.id)).toEqual([]);
  });

  it('two amendments of one step apply in order; the second is made on the amended step', async () => {
    await amend();
    await amend({ id: 'exec-2', after: { title: 'Parity sweep over what the stub can match' } });
    const amendments = await planAmendmentsOf(cr.id);
    const [phase] = amendedPhases(plan([step('S1'), S6]).phases, amendments);
    expect(phase?.steps[1]).toMatchObject({
      title: 'Parity sweep over what the stub can match',
      doneMeans: AMENDED,
    });
  });
});

describe('plan amendments — applied', () => {
  const amendment: CrViewPlanAmendment = {
    id: 'a1',
    planPhaseId: 'P1',
    stepId: 'S6',
    beforeDigest: stepDigest(S6),
    before: { doneMeans: S6.doneMeans },
    after: { doneMeans: AMENDED },
    reason: 'outside scope',
    by: 'user:jo',
    at: '2026-11-23T00:00:00.000Z',
  };

  it('a re-plan that changes the step drops the amendment; none leaves the phases as they are', () => {
    const replanned = plan([step('S6', { doneMeans: ['A new criterion'] })]).phases;
    expect(amendedPhases(replanned, [amendment])).toEqual(replanned);
    const phases = plan([S6]).phases;
    expect(amendedPhases(phases, [])).toEqual(phases);
    expect(amendedPhases(phases)).toEqual(phases);
  });

  it('acceptedPlanOf reads the amended step over the planner delivery, which is not rewritten', () => {
    const payload = nullReleasePlanPayload('minimal');
    const [phase] = payload.phases;
    const [first] = phase?.steps ?? [];
    if (phase === undefined || first === undefined) throw new Error('no step');
    const delivered = { ...first, id: 'S6', doneMeans: S6.doneMeans };
    const output = writeDoerDelivery(
      deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
      {
        summary: 'Accepted plan',
        payload: { ...payload, phases: [{ ...phase, steps: [delivered] }] },
      },
      { identity: { recordId: 'plan-1', levelId: 'planner' } },
    );
    const before = JSON.stringify(output);
    const reads = (planAmendments?: CrViewPlanAmendment[]) => ({
      levelDoers: new Set(['release_planner']),
      deliveries: new Map([['release_planner', { recordId: 'plan-1', output }]]),
      ...(planAmendments !== undefined && { planAmendments }),
    });
    const unamended = acceptedPlanOf(reads()).plan.phases[0]?.steps[0];
    expect(unamended?.doneMeans).toEqual(S6.doneMeans);
    const bound = { ...amendment, beforeDigest: stepDigest(unamended as PlanFileStep) };
    const amended = acceptedPlanOf(reads([bound])).plan.phases[0]?.steps[0];
    expect(amended?.doneMeans).toEqual(AMENDED);
    expect(amended?.title).toBe(unamended?.title);
    expect(JSON.stringify(output)).toBe(before);
  });
});
