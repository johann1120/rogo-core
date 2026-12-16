import type { CrProgressState, CrStateInput } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  registerCrControlInputs,
  resetCrControlInputs,
} from '../../../src/change-requests/core/ports/CrControlInputs.port.js';
import {
  registerCrStateReader,
  resetCrStateReader,
} from '../../../src/change-requests/core/ports/CrStateReader.port.js';
import {
  deliverCrInput,
  reconcileCrInputs,
} from '../../../src/change-requests/core/state/control-inputs.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import { acceptInput, clearFor } from '../../../src/change-requests/core/state/index.js';
import { getLogger } from '../../../src/logger.js';
import { currentRunIds } from '../../../src/run-context.js';
import { snapshotOf } from '../../_helpers/snapshot-of.js';
import { TestCrControlInputs } from '../../_helpers/store-facts.js';

const engine = vi.hoisted(() => ({
  update: vi.fn(),
  describeRun: vi.fn(() => Promise.resolve({ runId: 'run-1', status: 'running' })),
  health: vi.fn(() => Promise.resolve({ stuck: false })),
}));
vi.mock('../../../src/shared/core/ports/WorkflowEngine.port.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../src/shared/core/ports/WorkflowEngine.port.js')
  >()),
  getWorkflowEngine: () => engine,
}));
let state: CrProgressState;
let inputs: TestCrControlInputs;
const source = { kind: 'ask', id: 'ask-1' } as const;
function envelope(): CrStateInput {
  return {
    id: 'input-1',
    kind: 'ask_answer',
    askId: source.id,
    source,
    generation: 0,
    parkId: 'park-1',
    position: { stepKey: 'cr/design', cycle: 2, seq: 4 },
  };
}
beforeEach(() => {
  inputs = new TestCrControlInputs();
  registerCrControlInputs(inputs);
  state = createCrState({ crId: 'cr-1' });
  state.seq = 4;
  state.position = { ...state.position, crStepKey: 'cr/design', crStepIndex: 0, cycle: 2 };
  state.steps['cr/design'] = {
    stepIndex: 0,
    kind: 'activity',
    statusOnEntry: 'design',
    activityType: 'solution_architect',
    status: 'waiting',
    cycle: 2,
  };
  state.park = {
    id: 'park-1',
    kind: 'ask_wait',
    cause: { kind: 'person', code: 'ask' },
    reasonRef: null,
    stepKey: 'cr/design',
    cycle: 2,
    since: '2026-10-23T12:00:00.000Z',
    allowedInputs: ['ask_answer'],
    sourceRef: source,
  };
  registerCrStateReader({
    read: () =>
      Promise.resolve({
        state: snapshotOf(structuredClone(state)),
        generation: state.generation,
        seq: state.seq,
        updatedAt: '2026-10-23T12:00:00.000Z',
      }),
    readMany: () => Promise.resolve([]),
  });
  engine.update.mockReset();
  engine.update.mockImplementation(({ args }: { args: [CrStateInput] }) =>
    Promise.resolve({
      accepted: true,
      inputId: args[0].id,
      generation: args[0].generation,
      seq: args[0].position.seq + 1,
    }),
  );
});
afterEach(() => {
  resetCrControlInputs();
  resetCrStateReader();
});

describe('durable CR control input delivery', () => {
  it('stores the exact park/round before asking the workflow and records its acknowledgement', async () => {
    const receipt = await deliverCrInput({
      changeRequestId: state.crId,
      action: { kind: 'ask_answer', askId: source.id },
      source,
    });
    expect(receipt.accepted).toBe(true);
    const row = await inputs.findBySource(state.crId, source);
    expect(row?.input.position).toEqual({ stepKey: 'cr/design', cycle: 2, seq: 4 });
    expect(row?.input.parkId).toBe('park-1');
    expect(row?.disposition).toBe('accepted');
    expect(engine.update).toHaveBeenCalledWith(
      expect.objectContaining({ update: 'crInput', updateId: receipt.inputId, deadlineMs: 3000 }),
    );
  });
  it('refuses changed payload data for an already durable source', async () => {
    const request = {
      changeRequestId: state.crId,
      action: { kind: 'ask_answer', askId: source.id } as const,
      source,
      data: { answer: 'original answer' },
    };
    await deliverCrInput(request);
    await expect(
      deliverCrInput({ ...request, data: { answer: 'amended answer' } }),
    ).rejects.toThrow('source-conflict');
    expect(engine.update).toHaveBeenCalledTimes(1);
    expect((await inputs.findBySource(state.crId, source))?.data).toEqual(request.data);
  });

  it('retries an unconfirmed delivery with its original envelope after the current park changes', async () => {
    engine.update.mockRejectedValueOnce(new Error('transport deadline'));
    const request = {
      changeRequestId: state.crId,
      action: { kind: 'ask_answer', askId: source.id } as const,
      source,
    };
    await expect(deliverCrInput(request)).rejects.toThrow('transport deadline');
    const first = engine.update.mock.calls[0]?.[0] as { args: [CrStateInput]; updateId: string };
    state.park = null;
    state.seq = 20;
    await deliverCrInput(request);
    expect(engine.update.mock.calls[1]?.[0]).toMatchObject({
      args: first.args,
      updateId: first.updateId,
    });
  });
  it('accepts a new pause after unpause at the same park without reusing immutable input bytes', async () => {
    engine.update.mockImplementation(({ args }: { args: [CrStateInput] }) => {
      const input = args[0];
      const accepted = acceptInput(state, input);
      expect(accepted.receipt.accepted).toBe(true);
      if (input.kind !== 'pause' && input.kind !== 'unpause') throw new Error('unexpected control');
      state = clearFor(
        accepted.state,
        input.kind === 'pause'
          ? { kind: 'pause', inputId: input.id, at: '2026-10-23T12:01:00.000Z' }
          : { kind: 'unpause', inputId: input.id },
      ).state;
      return Promise.resolve({ ...accepted.receipt, applied: true, seq: state.seq });
    });
    const first = await deliverCrInput({ changeRequestId: state.crId, action: { kind: 'pause' } });
    await deliverCrInput({ changeRequestId: state.crId, action: { kind: 'unpause' } });
    const second = await deliverCrInput({ changeRequestId: state.crId, action: { kind: 'pause' } });
    expect(second.inputId).not.toBe(first.inputId);
    expect(state.control.paused).toBe(true);
    expect(state.park?.id).toBe('park-1');
  });
  it('reconciles pending inputs without generating another identity', async () => {
    engine.update.mockRejectedValueOnce(new Error('worker unavailable'));
    await expect(
      deliverCrInput({
        changeRequestId: state.crId,
        action: { kind: 'ask_answer', askId: source.id },
        source,
      }),
    ).rejects.toThrow();
    const saved = await inputs.findBySource(state.crId, source);
    expect(saved?.disposition).toBe('pending');
    expect(await reconcileCrInputs()).toEqual({ applied: 1, pending: 0 });
    expect(engine.update.mock.calls[1]?.[0]).toEqual(engine.update.mock.calls[0]?.[0]);
  });
  // run-logging 8.2: a delivery that fails again is said on every retry, with its input and the
  // error, in its change request's frame; the input stays pending as before.
  it('logs every failed retry of a pending input with its id and error', async () => {
    engine.update.mockRejectedValue(new Error('worker unavailable'));
    await expect(
      deliverCrInput({
        changeRequestId: state.crId,
        action: { kind: 'ask_answer', askId: source.id },
        source,
      }),
    ).rejects.toThrow();
    const saved = await inputs.findBySource(state.crId, source);
    const said: { fields: Record<string, unknown>; changeRequestId: unknown }[] = [];
    const warn = vi.spyOn(getLogger(), 'warn').mockImplementation(((
      fields: Record<string, unknown>,
      msg: string,
    ) => {
      if (msg === 'cr.input.redeliver_failed')
        said.push({ fields, changeRequestId: currentRunIds().changeRequestId });
    }) as never);
    try {
      expect(await reconcileCrInputs()).toEqual({ applied: 0, pending: 1 });
      expect(await reconcileCrInputs()).toEqual({ applied: 0, pending: 1 });
    } finally {
      warn.mockRestore();
    }
    expect(said).toHaveLength(2);
    for (const line of said) {
      expect(line.changeRequestId).toBe(state.crId);
      expect(line.fields).toMatchObject({ inputId: saved?.input.id, kind: 'ask_answer' });
      expect((line.fields['err'] as Error).message).toBe('worker unavailable');
    }
  });
  it('logs a delivered input with its receipt', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    try {
      const receipt = await deliverCrInput({
        changeRequestId: state.crId,
        action: { kind: 'ask_answer', askId: source.id },
        source,
      });
      const line = info.mock.calls.find((call) => call[1] === 'cr.input.delivered')?.[0];
      expect(line).toMatchObject({
        inputId: receipt.inputId,
        kind: 'ask_answer',
        accepted: receipt.accepted,
      });
    } finally {
      info.mockRestore();
    }
  });
  it('does not regress an applied receipt when a delayed accepted acknowledgement arrives', async () => {
    const input = envelope();
    await inputs.create({ changeRequestId: state.crId, input, data: {} });
    const receipt = { accepted: true, applied: true, inputId: input.id, generation: 0, seq: 8 };
    await inputs.record(state.crId, input.id, receipt);
    await inputs.record(state.crId, input.id, { ...receipt, applied: false, seq: 5 });
    expect((await inputs.read(state.crId, input.id))?.receipt).toEqual(receipt);
    const result = await deliverCrInput({
      changeRequestId: state.crId,
      action: { kind: 'ask_answer', askId: source.id },
      source,
    });
    expect(result).toEqual(receipt);
    expect(engine.update).not.toHaveBeenCalled();
  });
  it('refuses a source identity reused for another control and keeps immutable delivery bytes', async () => {
    await inputs.create({
      changeRequestId: state.crId,
      input: envelope(),
      data: { answer: 'yes' },
    });
    await expect(
      deliverCrInput({ changeRequestId: state.crId, action: { kind: 'resume' }, source }),
    ).rejects.toThrow('source-conflict');
    await expect(
      inputs.create({
        changeRequestId: state.crId,
        input: envelope(),
        data: { answer: 'changed' },
      }),
    ).rejects.toThrow('identity');
    expect((await inputs.read(state.crId, 'input-1'))?.data).toEqual({ answer: 'yes' });
  });
  it('retains a refused disposition for duplicates and never sends it into a later park', async () => {
    await inputs.create({ changeRequestId: state.crId, input: envelope(), data: {} });
    const receipt = {
      accepted: false,
      inputId: 'input-1',
      generation: 0,
      seq: 5,
      reason: 'park_mismatch',
    };
    await inputs.record(state.crId, 'input-1', receipt);
    state.park = null;
    expect(
      await deliverCrInput({
        changeRequestId: state.crId,
        action: { kind: 'ask_answer', askId: source.id },
        source,
      }),
    ).toEqual(receipt);
    expect(engine.update).not.toHaveBeenCalled();
  });
});
