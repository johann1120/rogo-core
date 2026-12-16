import type { CrProgressState } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  IStepIns,
  StepInRetirement,
  StepInRow,
} from '../../src/change-requests/core/ports/StepIns.port.js';

interface RetirementFixture {
  row: StepInRow;
  state: CrProgressState;
  otherCrId: string;
  otherRecordId: string;
  project(state: CrProgressState | null): Promise<void>;
  corruptProjection(): Promise<void>;
}

export interface StepInsRetirementHarness {
  port: IStepIns;
  seed(): Promise<RetirementFixture>;
  teardown(): Promise<void>;
}

const ENDED_AT = new Date('2026-10-23T14:00:00.000Z');
function retirement(fixture: RetirementFixture): StepInRetirement {
  return {
    id: fixture.row.id,
    changeRequestId: fixture.row.changeRequestId,
    activityRecordId: fixture.row.activityRecordId,
    outcome: 'stopped',
    generation: fixture.state.generation,
    seq: fixture.state.seq,
    endedAt: ENDED_AT,
  };
}

export function stepInsRetirementContract(
  name: string,
  build: () => Promise<StepInsRetirementHarness>,
): void {
  describe(`${name} step-in retirement fence`, () => {
    let h: StepInsRetirementHarness;
    beforeAll(async () => {
      h = await build();
    });
    afterAll(async () => {
      await h.teardown();
    });

    it('retires the exact stopped resource once, with the supplied end time', async () => {
      const fixture = await h.seed();
      const input = retirement(fixture);
      expect(await h.port.supersedeIfCurrent(input)).toEqual({
        ...fixture.row,
        outcome: 'superseded',
        endedAt: ENDED_AT,
      });
      expect(await h.port.supersedeIfCurrent(input)).toBeNull();
    });

    it('retires an unclaimed carried-on resource at the same canonical checkpoint', async () => {
      const fixture = await h.seed();
      await h.port.transition(fixture.row.id, ['stopped'], 'carried_on');
      expect(
        await h.port.supersedeIfCurrent({ ...retirement(fixture), outcome: 'carried_on' }),
      ).toMatchObject({ id: fixture.row.id, outcome: 'superseded', endedAt: ENDED_AT });
    });

    it.each([
      'generation',
      'seq',
    ] as const)('rejects a decision made before the canonical %s advanced', async (field) => {
      const fixture = await h.seed();
      await fixture.project(
        field === 'generation'
          ? { ...fixture.state, generation: fixture.state.generation + 1 }
          : { ...fixture.state, seq: fixture.state.seq + 1 },
      );
      expect(await h.port.supersedeIfCurrent(retirement(fixture))).toBeNull();
      expect(await h.port.get(fixture.row.id)).toEqual(fixture.row);
    });

    it('rejects a resource taken over by another activity record', async () => {
      const fixture = await h.seed();
      await h.port.transition(fixture.row.id, ['stopped'], 'stopped', {
        activityRecordId: fixture.otherRecordId,
      });
      expect(await h.port.supersedeIfCurrent(retirement(fixture))).toBeNull();
      expect(await h.port.get(fixture.row.id)).toMatchObject({
        activityRecordId: fixture.otherRecordId,
        outcome: 'stopped',
        endedAt: null,
      });
    });

    it('rejects a resource whose outcome changed', async () => {
      const fixture = await h.seed();
      await h.port.transition(fixture.row.id, ['stopped'], 'withdrawn');
      expect(await h.port.supersedeIfCurrent(retirement(fixture))).toBeNull();
      expect(await h.port.get(fixture.row.id)).toMatchObject({
        outcome: 'withdrawn',
        endedAt: null,
      });
    });

    it('preserves a carried-on resource already claimed by a worker', async () => {
      const fixture = await h.seed();
      await h.port.transition(fixture.row.id, ['stopped'], 'carried_on');
      await h.port.claimCarriedOn(
        fixture.row.changeRequestId,
        'design--solution_architect',
        fixture.otherRecordId,
      );
      expect(
        await h.port.supersedeIfCurrent({ ...retirement(fixture), outcome: 'carried_on' }),
      ).toBeNull();
      expect(await h.port.get(fixture.row.id)).toMatchObject({
        outcome: 'carried_on',
        carryOnRecordId: fixture.otherRecordId,
        endedAt: null,
      });
    });

    it('cannot retire a resource belonging to a different CR with the same checkpoint identity', async () => {
      const fixture = await h.seed();
      expect(
        await h.port.supersedeIfCurrent({
          ...retirement(fixture),
          changeRequestId: fixture.otherCrId,
        }),
      ).toBeNull();
      expect(await h.port.get(fixture.row.id)).toEqual(fixture.row);
    });

    it('does not retire without a canonical projection', async () => {
      const fixture = await h.seed();
      await fixture.project(null);
      expect(await h.port.supersedeIfCurrent(retirement(fixture))).toBeNull();
      expect(await h.port.get(fixture.row.id)).toEqual(fixture.row);
    });

    it('throws on malformed stored projection identity before touching the resource', async () => {
      const fixture = await h.seed();
      await fixture.corruptProjection();
      await expect(async () => h.port.supersedeIfCurrent(retirement(fixture))).rejects.toThrow(
        'stored projection identity',
      );
      expect(await h.port.get(fixture.row.id)).toEqual(fixture.row);
    });
  });
}
