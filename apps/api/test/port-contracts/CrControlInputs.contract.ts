import { randomUUID } from 'node:crypto';
import type { CrStateInput } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  CrControlInputRow,
  ICrControlInputs,
} from '../../src/change-requests/core/ports/CrControlInputs.port.js';

interface ContractHarness {
  inputs: ICrControlInputs;
  seed(): Promise<string>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}
function request(
  changeRequestId: string,
): Pick<CrControlInputRow, 'changeRequestId' | 'input' | 'data'> {
  const input: CrStateInput = {
    id: `input-${randomUUID()}`,
    kind: 'pause',
    generation: 3,
    source: { kind: 'control', id: `source-${randomUUID()}` },
    parkId: null,
    position: { stepKey: 'cr/design', cycle: 2, seq: 7 },
  };
  return {
    changeRequestId,
    input,
    data: {
      by: 'person',
      note: 'the exact original bytes',
      routing: { chosen: ['first', 'second'] },
    },
  };
}
export function crControlInputsContract(
  name: string,
  factory: () => Promise<ContractHarness>,
): void {
  describe(`CR control input durability — ${name}`, () => {
    let h: ContractHarness;
    beforeAll(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.reset();
    });
    afterAll(async () => {
      await h.teardown?.();
    });
    it('retains the immutable envelope and payload, including stable source and creation time', async () => {
      const row = request(await h.seed());
      const saved = await h.inputs.create(row);
      expect(saved).toMatchObject({
        ...row,
        disposition: 'pending',
        receipt: null,
        createdAt: expect.any(String),
      });
      expect(Number.isFinite(Date.parse(saved.createdAt))).toBe(true);
      expect(await h.inputs.create(structuredClone(row))).toEqual(saved);
      expect(await h.inputs.read(row.changeRequestId, row.input.id)).toEqual(saved);
      expect(await h.inputs.findBySource(row.changeRequestId, row.input.source)).toEqual(saved);
      row.data['note'] = 'mutated caller';
      expect((await h.inputs.read(row.changeRequestId, row.input.id))?.data['note']).toBe(
        'the exact original bytes',
      );
    });
    it('refuses changed delivery bytes or a second identity for an existing source', async () => {
      const row = request(await h.seed());
      const saved = await h.inputs.create(row);
      await expect(h.inputs.create({ ...row, data: { note: 'replacement' } })).rejects.toThrow(
        /identity/,
      );
      await expect(
        h.inputs.create({
          ...row,
          input: { ...row.input, position: { ...row.input.position, seq: 99 } },
        }),
      ).rejects.toThrow(/identity/);
      await expect(
        h.inputs.create({ ...row, input: { ...row.input, id: `input-${randomUUID()}` } }),
      ).rejects.toThrow(/identity/);
      expect(await h.inputs.findBySource(row.changeRequestId, row.input.source)).toEqual(saved);
    });
    it('serializes concurrent claims of one source and keeps the winning identity', async () => {
      const first = request(await h.seed());
      const second = { ...first, input: { ...first.input, id: `input-${randomUUID()}` } };
      const results = await Promise.allSettled([h.inputs.create(first), h.inputs.create(second)]);
      const winners = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
      );
      expect(winners).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
      expect(await h.inputs.findBySource(first.changeRequestId, first.input.source)).toEqual(
        winners[0],
      );
      expect(
        (await h.inputs.pending(1000)).filter(
          (row) => row.changeRequestId === first.changeRequestId,
        ),
      ).toHaveLength(1);
    });
    it('scopes reads and source identities to their owning change request', async () => {
      const first = request(await h.seed());
      const otherCrId = await h.seed();
      await h.inputs.create(first);
      expect(await h.inputs.read(otherCrId, first.input.id)).toBeNull();
      expect(await h.inputs.findBySource(otherCrId, first.input.source)).toBeNull();
      const second = {
        ...first,
        changeRequestId: otherCrId,
        input: { ...first.input, id: `input-${randomUUID()}` },
      };
      const saved = await h.inputs.create(second);
      expect(await h.inputs.findBySource(otherCrId, first.input.source)).toEqual(saved);
      await expect(
        h.inputs.record(otherCrId, first.input.id, {
          accepted: true,
          inputId: first.input.id,
          generation: 3,
          seq: 8,
        }),
      ).rejects.toThrow(/Unknown/);
    });
    it('keeps an applied receipt when a delayed acknowledgement or refusal arrives', async () => {
      const row = request(await h.seed());
      await h.inputs.create(row);
      const applied = {
        accepted: true,
        applied: true,
        inputId: row.input.id,
        generation: 3,
        seq: 10,
      };
      await h.inputs.record(row.changeRequestId, row.input.id, applied);
      await h.inputs.record(row.changeRequestId, row.input.id, {
        ...applied,
        applied: false,
        seq: 8,
      });
      await h.inputs.record(row.changeRequestId, row.input.id, {
        ...applied,
        accepted: false,
        reason: 'late',
        seq: 9,
      });
      expect(await h.inputs.read(row.changeRequestId, row.input.id)).toMatchObject({
        disposition: 'applied',
        receipt: applied,
      });
    });
    it('keeps a refused receipt terminal and rejects a mismatched receipt identity', async () => {
      const row = request(await h.seed());
      await h.inputs.create(row);
      const refused = {
        accepted: false,
        inputId: row.input.id,
        generation: 3,
        seq: 8,
        reason: 'park_mismatch',
      };
      await h.inputs.record(row.changeRequestId, row.input.id, refused);
      await h.inputs.record(row.changeRequestId, row.input.id, {
        ...refused,
        accepted: true,
        applied: true,
        seq: 20,
      });
      await expect(
        h.inputs.record(row.changeRequestId, row.input.id, {
          ...refused,
          inputId: 'another-input',
        }),
      ).rejects.toThrow(/identity/);
      expect(await h.inputs.read(row.changeRequestId, row.input.id)).toMatchObject({
        disposition: 'refused',
        receipt: refused,
      });
    });
    it('reconciles pending and accepted inputs while excluding terminal dispositions', async () => {
      const crId = await h.seed();
      const rows = [request(crId), request(crId), request(crId), request(crId)];
      for (const row of rows) await h.inputs.create(row);
      const [pending, accepted, applied, refused] = rows;
      if (
        pending === undefined ||
        accepted === undefined ||
        applied === undefined ||
        refused === undefined
      )
        throw new Error('missing contract row');
      await h.inputs.record(crId, accepted.input.id, {
        accepted: true,
        inputId: accepted.input.id,
        generation: 3,
        seq: 8,
      });
      await h.inputs.record(crId, applied.input.id, {
        accepted: true,
        applied: true,
        inputId: applied.input.id,
        generation: 3,
        seq: 8,
      });
      await h.inputs.record(crId, refused.input.id, {
        accepted: false,
        inputId: refused.input.id,
        generation: 3,
        seq: 8,
        reason: 'terminal',
      });
      expect(
        (await h.inputs.pending(1000))
          .filter((row) => row.changeRequestId === crId)
          .map((row) => row.input.id)
          .toSorted((left, right) => left.localeCompare(right)),
      ).toEqual(
        [pending.input.id, accepted.input.id].toSorted((left, right) => left.localeCompare(right)),
      );
      expect(await h.inputs.pending(0)).toEqual([]);
    });
  });
}
