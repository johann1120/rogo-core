import type { CrState } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ICrEvidence } from '../../src/change-requests/core/ports/CrEvidence.port.js';
import type { ICrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import type { ICrStateReader } from '../../src/change-requests/core/ports/CrStateReader.port.js';
import { clearFor, createDraftState } from '../../src/change-requests/core/state/index.js';

export interface ProjectionContractHarness {
  writer: ICrStateProjection;
  reader: ICrStateReader;
  evidence: ICrEvidence;
  seed(): Promise<CrState>;
  claim(crId: string): Promise<void>;
  status(crId: string): Promise<string | null>;
  events(crId: string): Promise<{ id: string; data: Record<string, unknown> }[]>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}
function next(state: CrState, seq = state.seq + 1): CrState {
  return { ...structuredClone(state), seq };
}
export function projectionContract(
  name: string,
  factory: () => Promise<ProjectionContractHarness>,
): void {
  describe(`CrState projection — ${name}`, () => {
    let h: ProjectionContractHarness;
    beforeAll(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.reset();
    });
    afterAll(async () => {
      await h.teardown?.();
    });
    it('reads initial generation and batches without inventing missing CRs', async () => {
      const state = await h.seed();
      expect(await h.reader.read(state.crId)).toMatchObject({ state, generation: 0, seq: 0 });
      expect(
        await h.reader.readMany([state.crId, '00000000-0000-0000-0000-000000000000', state.crId]),
      ).toHaveLength(1);
    });
    it('writes state, status and one outbox event, and returns that event on retry', async () => {
      const seed = await h.seed();
      const state: CrState = {
        ...next(seed),
        lifecycle: {
          kind: 'terminal',
          outcome: 'cancelled',
          at: '2026-10-23T12:00:00.000Z',
          evidenceRefs: [],
          retiredParkRef: null,
        },
      };
      const write = await h.writer.project(state, 'corr');
      expect(write.outcome).toBe('applied');
      expect(await h.reader.read(state.crId)).toMatchObject({ state, seq: 1 });
      expect(await h.status(state.crId)).toBe('cancelled');
      const retry = await h.writer.project(structuredClone(state), 'retry-corr');
      expect(retry).toEqual({ ...write, outcome: 'idempotent' });
      expect(await h.events(state.crId)).toHaveLength(1);
    });
    it('cancels only the exact still-unclaimed draft and retries its one event idempotently', async () => {
      const seed = await h.seed();
      const cancelled = clearFor(seed, {
        kind: 'terminal',
        outcome: 'cancelled',
        at: '2026-10-23T12:00:00.000Z',
      }).state;
      const applied = await h.writer.cancelDraft(cancelled, 'cancel', 'not needed');
      expect(applied.outcome).toBe('applied');
      expect(await h.writer.cancelDraft(structuredClone(cancelled), 'retry')).toEqual({
        ...applied,
        outcome: 'idempotent',
      });
      expect(await h.events(seed.crId)).toHaveLength(1);
    });
    it('refuses cancellation after a start claim even if its draft checkpoint has not moved', async () => {
      const seed = await h.seed();
      const cancelled = clearFor(seed, {
        kind: 'terminal',
        outcome: 'cancelled',
        at: '2026-10-23T12:00:00.000Z',
      }).state;
      await h.claim(seed.crId);
      await expect(h.writer.cancelDraft(cancelled, 'late-cancel')).rejects.toMatchObject({
        name: 'AlreadyStartedError',
      });
      expect((await h.reader.read(seed.crId))?.state).toEqual(seed);
      expect(await h.events(seed.crId)).toEqual([]);
    });
    it('refuses a cancellation based on an older draft revision', async () => {
      const seed = await h.seed();
      const cancelled = clearFor(seed, {
        kind: 'terminal',
        outcome: 'cancelled',
        at: '2026-10-23T12:00:00.000Z',
      }).state;
      await h.writer.project(next(seed), 'newer-draft');
      await expect(h.writer.cancelDraft(cancelled, 'late-cancel')).rejects.toThrow();
      expect((await h.reader.read(seed.crId))?.state.lifecycle.kind).toBe('draft');
    });
    it('records exact cleared park and applied input identities in its one projection event', async () => {
      const seed = await h.seed();
      const parked = next(seed);
      parked.lifecycle = { kind: 'active' };
      parked.steps['cr/work'] = {
        stepIndex: 0,
        kind: 'activity',
        activityType: 'solution_architect',
        statusOnEntry: 'design',
        status: 'blocked',
        cycle: 1,
        recordIds: [],
      };
      parked.position = {
        ...parked.position,
        crStepKey: 'cr/work',
        crStepIndex: 0,
        activityType: 'solution_architect',
        cycle: 1,
      };
      parked.park = {
        id: 'park-1',
        kind: 'error',
        cause: { kind: 'work', code: 'error' },
        reasonRef: null,
        stepKey: 'cr/work',
        cycle: 1,
        recordIds: [],
        since: '2026-10-23T12:00:00.000Z',
        allowedInputs: ['resume', 'cancel'],
        sourceRef: null,
      };
      parked.inputs = [
        {
          id: 'resume-1',
          kind: 'resume',
          source: { kind: 'control', id: 'resume-1' },
          generation: 0,
          parkId: 'park-1',
          position: { stepKey: 'cr/work', cycle: 1, seq: parked.seq },
        },
      ];
      await h.writer.project(parked, 'corr');
      const resumed = next(parked);
      resumed.park = null;
      resumed.inputs = [];
      const step = resumed.steps['cr/work'];
      if (step === undefined) throw new Error('fixture step missing');
      step.status = 'running';
      const write = await h.writer.project(resumed, 'corr');
      expect(write.event?.data).toMatchObject({
        status: 'design',
        previousParkId: 'park-1',
        appliedInputs: parked.inputs,
        position: resumed.position,
        definitionHash: null,
        reason: 'resume from block',
      });
      expect((await h.writer.project(resumed, 'retry')).event).toEqual(write.event);
      expect(await h.events(seed.crId)).toHaveLength(2);
    });
    it('older sequences change neither state, compatibility status nor event outbox', async () => {
      const seed = await h.seed();
      await h.writer.project(next(seed, 3), 'corr');
      expect((await h.writer.project(next(seed), 'late')).outcome).toBe('stale');
      expect(await h.reader.read(seed.crId)).toMatchObject({ seq: 3 });
      expect(await h.status(seed.crId)).toBe('draft');
      expect(await h.events(seed.crId)).toHaveLength(1);
    });
    it('the same identity with different contents refuses atomically', async () => {
      const seed = await h.seed();
      await h.writer.project(next(seed), 'corr');
      await expect(
        h.writer.project({ ...next(seed), correlationId: 'different' }, 'corr'),
      ).rejects.toThrow(/different content/);
      expect(await h.reader.read(seed.crId)).toMatchObject({ state: next(seed) });
      expect(await h.events(seed.crId)).toHaveLength(1);
    });
    it('an ordinary project cannot acquire a generation; explicit restart fences old activities', async () => {
      const seed = await h.seed();
      const restart = createDraftState({ crId: seed.crId, generation: 1 });
      await expect(h.writer.project(restart, 'corr')).rejects.toThrow(/generation/);
      const reserved = await h.writer.reserveRestart(0, restart, 'corr');
      expect(reserved.outcome).toBe('applied');
      expect(await h.reader.read(seed.crId)).toMatchObject({
        state: restart,
        generation: 1,
        seq: 0,
      });
      const retry = await h.writer.reserveRestart(0, restart, 'corr');
      expect(retry.outcome).toBe('idempotent');
      expect((await h.writer.project(next(seed, 100), 'old')).outcome).toBe('stale');
      expect(await h.events(seed.crId)).toHaveLength(1);
    });
    it('only one expected-generation reservation can win', async () => {
      const seed = await h.seed();
      await h.writer.reserveRestart(
        0,
        createDraftState({ crId: seed.crId, generation: 1 }),
        'corr',
      );
      await expect(
        h.writer.reserveRestart(
          0,
          { ...createDraftState({ crId: seed.crId, generation: 1 }), correlationId: 'competing' },
          'corr',
        ),
      ).rejects.toThrow();
      expect(await h.reader.read(seed.crId)).toMatchObject({ generation: 1, seq: 0 });
    });
    it('retains exact bulky ordered evidence, idempotently, and enforces ownership', async () => {
      const state = await h.seed();
      const payload = {
        failedList: [
          { id: 'one', reason: 'x'.repeat(100_000) },
          { id: 'two', reason: 'second' },
        ],
      };
      const input = {
        changeRequestId: state.crId,
        generation: 0,
        key: 'gate:one:seq:1',
        kind: 'failed_list',
        payload,
      };
      const first = await h.evidence.save(input);
      expect(await h.evidence.save(input)).toEqual(first);
      expect(await h.evidence.load(state.crId, first.id)).toEqual(payload);
      await expect(h.evidence.save({ ...input, payload: { failedList: [] } })).rejects.toThrow(
        /different content/,
      );
      await expect(
        h.evidence.load('00000000-0000-0000-0000-000000000000', first.id),
      ).rejects.toThrow(/not found/);
      await h.writer.reserveRestart(
        0,
        createDraftState({ crId: state.crId, generation: 1 }),
        'corr',
      );
      await expect(h.evidence.save({ ...input, key: 'late' })).rejects.toThrow(/generation/);
      expect(await h.evidence.load(state.crId, first.id)).toEqual(payload);
    });
  });
}
