import type { CrProgressState } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StaleRedoPhaseEffectsError } from '../../src/change-requests/core/pipeline/redo/phase-effects.js';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import type {
  IPhaseService,
  RedoPhaseEffects,
} from '../../src/change-requests/core/ports/PhaseService.port.js';
import type { IRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { createCrState } from '../../src/change-requests/core/state/create.js';
import { DomainError } from '../../src/shared/core/domain/errors.js';

export interface RedoPhaseEffectsHarness {
  phases: IPhaseService;
  requests: IRedoRequests;
  seedCr(): Promise<string>;
  checkpoint(state: CrProgressState): Promise<void>;
  teardown(): Promise<void>;
}

export function describeRedoPhaseEffectsContract(
  name: string,
  factory: () => Promise<RedoPhaseEffectsHarness>,
) {
  describe(`${name}: exact canonical redo phase effects`, () => {
    let h: RedoPhaseEffectsHarness;
    beforeEach(async () => {
      registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
      h = await factory();
    });
    afterEach(async () => {
      await h.teardown();
      resetCrChangeNotifier();
    });

    async function fixture(supersede = false) {
      const crId = await h.seedCr();
      const phase = await h.phases.create({
        changeRequestId: crId,
        phaseNumber: 1,
        phaseName: 'Original',
      });
      await h.phases.updateStatus(phase.id, 'completed');
      await h.phases.recordCommit(phase.id, 'old-commit', 'Old completion');
      const request = await h.requests.create({
        changeRequestId: crId,
        stepIndex: 1,
        phaseId: supersede ? null : phase.id,
        stepKey: supersede ? 'implementation--' : 'phase-1--developer--',
        label: 'Redo',
        instructions: null,
        updateBase: true,
        replaces: {},
        requestedBy: 'operator',
      });
      const state = createCrState({ crId });
      state.seq = 3;
      state.steps = {
        'cr/implementation': {
          stepIndex: 1,
          kind: 'child_workflow',
          statusOnEntry: 'implementation',
          activityType: null,
          status: 'pending',
          cycle: 0,
        },
      };
      const target = supersede ? 'cr/implementation' : `phase:${phase.id}/developer`;
      if (!supersede) {
        state.phases = [
          { id: phase.id, number: 1, name: phase.phaseName, description: null, status: 'pending' },
        ];
        Object.assign(state.steps, {
          [target]: {
            stepIndex: 1,
            kind: 'activity',
            statusOnEntry: 'implementation',
            activityType: 'developer',
            status: 'pending',
            cycle: 0,
          },
        });
      }
      state.position = {
        crStepKey: 'cr/implementation',
        crStepIndex: 1,
        phaseId: supersede ? null : phase.id,
        phaseIndex: supersede ? -1 : 0,
        phaseStepKey: supersede ? null : target,
        phaseStepIndex: supersede ? -1 : 1,
        activityType: supersede ? null : 'developer',
        cycle: 0,
        gateAt: null,
      };
      const effects: RedoPhaseEffects = {
        supersededPhaseIds: supersede ? [phase.id] : [],
        resetPhaseIds: [phase.id],
        owner: {
          requestId: request.id,
          generation: 0,
          executionEpoch: 0,
          seq: state.seq,
          targetStepKey: target,
        },
      };
      await h.checkpoint(state);
      return { crId, phase, request, state, effects };
    }

    it('archives only captured old IDs and commits the retry stamp with them', async () => {
      const f = await fixture(true);
      const first = await h.phases.applyRedoEffects(f.crId, f.effects);
      expect(first.phasesSupersededAt).toBeInstanceOf(Date);
      expect((await h.requests.findById(f.request.id))?.phasesSupersededAt).toEqual(
        first.phasesSupersededAt,
      );
      const fresh = await h.phases.create({
        changeRequestId: f.crId,
        phaseNumber: 1,
        phaseName: 'Fresh generation',
      });
      await h.phases.updateStatus(fresh.id, 'in_progress');
      f.state.generation += 1;
      await h.checkpoint(f.state);
      const retry = await h.phases.applyRedoEffects(f.crId, f.effects);
      expect(retry.phasesSupersededAt).toEqual(first.phasesSupersededAt);
      expect((await h.phases.findByCrId(f.crId)).map((phase) => [phase.id, phase.status])).toEqual([
        [fresh.id, 'in_progress'],
      ]);
      expect(await h.phases.findById(f.phase.id)).toMatchObject({
        status: 'completed',
        commitSha: 'old-commit',
      });
    });

    it('resets retained exact identities once and never resets their subsequent progress', async () => {
      const f = await fixture();
      await h.phases.applyRedoEffects(f.crId, f.effects);
      expect(await h.phases.findById(f.phase.id)).toMatchObject({
        status: 'pending',
        commitSha: null,
      });
      await h.phases.updateStatus(f.phase.id, 'in_progress');
      f.state.seq += 1;
      f.state.position.cycle = 1;
      await h.checkpoint(f.state);
      await h.phases.applyRedoEffects(f.crId, f.effects);
      expect(await h.phases.findById(f.phase.id)).toMatchObject({ status: 'in_progress' });
    });

    it.each([
      'generation',
      'execution epoch',
      'progress',
      'new redo',
    ] as const)('refuses an unstamped stale %s before writing a phase or stamp', async (stale) => {
      const f = await fixture();
      if (stale === 'generation') f.state.generation += 1;
      if (stale === 'execution epoch') f.state.executionEpoch += 1;
      if (stale === 'progress') f.state.position.cycle = 1;
      if (stale === 'new redo')
        await h.requests.create({
          changeRequestId: f.crId,
          stepIndex: 1,
          phaseId: f.phase.id,
          stepKey: 'phase-1--developer--',
          label: 'Newer redo',
          instructions: null,
          updateBase: false,
          replaces: {},
          requestedBy: 'operator',
        });
      await h.checkpoint(f.state);
      await expect(h.phases.applyRedoEffects(f.crId, f.effects)).rejects.toBeInstanceOf(
        StaleRedoPhaseEffectsError,
      );
      expect(await h.phases.findById(f.phase.id)).toMatchObject({
        status: 'completed',
        commitSha: 'old-commit',
      });
      expect((await h.requests.findById(f.request.id))?.phasesSupersededAt).toBeNull();
    });

    it('validates every phase ownership before any reset or request stamp', async () => {
      const f = await fixture();
      const other = await h.seedCr();
      const foreign = await h.phases.create({
        changeRequestId: other,
        phaseNumber: 1,
        phaseName: 'Other CR',
      });
      f.state.phases.push({
        id: foreign.id,
        number: 2,
        name: 'Invalid declaration',
        description: null,
        status: 'pending',
      });
      await h.checkpoint(f.state);
      await expect(
        h.phases.applyRedoEffects(f.crId, {
          ...f.effects,
          resetPhaseIds: [f.phase.id, foreign.id],
        }),
      ).rejects.toBeInstanceOf(DomainError);
      expect(await h.phases.findById(f.phase.id)).toMatchObject({
        status: 'completed',
        commitSha: 'old-commit',
      });
      expect(await h.phases.findById(foreign.id)).toMatchObject({ status: 'pending' });
      expect((await h.requests.findById(f.request.id))?.phasesSupersededAt).toBeNull();
    });
    it('automatic correction supersedes only captured old IDs, including after new rows exist', async () => {
      const crId = await h.seedCr();
      const old = await h.phases.create({
        changeRequestId: crId,
        phaseNumber: 1,
        phaseName: 'Old plan',
      });
      await h.phases.updateStatus(old.id, 'completed');
      await h.phases.supersedeExact(crId, [old.id, old.id]);
      const replacement = await h.phases.create({
        changeRequestId: crId,
        phaseNumber: 1,
        phaseName: 'Corrected plan',
      });
      await h.phases.updateStatus(replacement.id, 'in_progress');
      await h.phases.supersedeExact(crId, [old.id]);
      await h.phases.supersedeExact(crId, []);
      expect(await h.phases.findByCrId(crId)).toEqual([
        expect.objectContaining({ id: replacement.id, status: 'in_progress' }),
      ]);
      expect(await h.phases.findById(old.id)).toMatchObject({ status: 'completed' });
    });

    it('automatic correction validates every phase owner before archiving any row', async () => {
      const crId = await h.seedCr();
      const otherCr = await h.seedCr();
      const own = await h.phases.create({
        changeRequestId: crId,
        phaseNumber: 1,
        phaseName: 'Own',
      });
      const foreign = await h.phases.create({
        changeRequestId: otherCr,
        phaseNumber: 1,
        phaseName: 'Foreign',
      });
      await expect(h.phases.supersedeExact(crId, [own.id, foreign.id])).rejects.toThrow();
      expect(await h.phases.findByCrId(crId)).toEqual([expect.objectContaining({ id: own.id })]);
      expect(await h.phases.findByCrId(otherCr)).toEqual([
        expect.objectContaining({ id: foreign.id }),
      ]);
    });

    it('automatic correction refuses a missing captured phase without partial supersession', async () => {
      const crId = await h.seedCr();
      const own = await h.phases.create({
        changeRequestId: crId,
        phaseNumber: 1,
        phaseName: 'Own',
      });
      await expect(
        h.phases.supersedeExact(crId, [own.id, '00000000-0000-4000-8000-000000000000']),
      ).rejects.toThrow();
      expect(await h.phases.findByCrId(crId)).toEqual([expect.objectContaining({ id: own.id })]);
    });
  });
}
