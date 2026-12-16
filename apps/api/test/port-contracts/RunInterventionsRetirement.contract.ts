import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  IRunInterventions,
  RunNote,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';

interface Harness {
  port: IRunInterventions;
  notesOf(crId: string, slot: string): Promise<RunNote[]>;
  dispose(): Promise<void>;
}
const SLOT = 'design--solution_architect/cycle-1';
const NOTE = { text: 'Keep this note for its owner', by: 'person', at: '2026-10-23T12:00:00Z' };
const request = (stepInId: string) => ({ stepInId, by: 'person', at: NOTE.at });

export function describeRunInterventionsRetirement(
  name: string,
  setup: () => Promise<Harness>,
): void {
  describe(`${name} exact step-in retirement`, () => {
    let h: Harness;
    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.dispose();
    });

    it('deletes the matched request and notes, preserving another slot and another CR', async () => {
      const crId = randomUUID();
      const foreignCr = randomUUID();
      for (const [id, slot] of [
        [crId, SLOT],
        [crId, 'review--reviewer/cycle-1'],
        [foreignCr, SLOT],
      ]) {
        if (id === undefined || slot === undefined) throw new Error('invalid fixture');
        await h.port.request(id, slot, request('old'));
        await h.port.pushNote(id, slot, NOTE);
      }
      expect(await h.port.retireStepIn(crId, SLOT, 'old')).toBe(true);
      expect(await h.port.pending(crId, SLOT)).toBeNull();
      expect(await h.notesOf(crId, SLOT)).toEqual([]);
      for (const [id, slot] of [
        [crId, 'review--reviewer/cycle-1'],
        [foreignCr, SLOT],
      ]) {
        if (id === undefined || slot === undefined) throw new Error('invalid fixture');
        expect(await h.port.pending(id, slot)).toEqual(request('old'));
        expect(await h.notesOf(id, slot)).toEqual([NOTE]);
      }
      expect(await h.port.retireStepIn(crId, SLOT, 'old')).toBe(false);
    });

    it('leaves notes untouched when the worker already withdrew the request', async () => {
      const crId = randomUUID();
      await h.port.request(crId, SLOT, request('old'));
      await h.port.pushNote(crId, SLOT, NOTE);
      await h.port.withdraw(crId, SLOT);
      expect(await h.port.retireStepIn(crId, SLOT, 'old')).toBe(false);
      expect(await h.notesOf(crId, SLOT)).toEqual([NOTE]);
    });

    it('preserves a newer request and all its notes against delayed old retirement', async () => {
      const crId = randomUUID();
      await h.port.request(crId, SLOT, request('old'));
      await h.port.request(crId, SLOT, request('new'));
      await h.port.pushNote(crId, SLOT, NOTE);
      expect(await h.port.retireStepIn(crId, SLOT, 'old')).toBe(false);
      expect(await h.port.pending(crId, SLOT)).toEqual(request('new'));
      expect(await h.notesOf(crId, SLOT)).toEqual([NOTE]);
    });

    it('allows exactly one concurrent retirement of the matched request', async () => {
      const crId = randomUUID();
      await h.port.request(crId, SLOT, request('old'));
      await h.port.pushNote(crId, SLOT, NOTE);
      expect(
        (
          await Promise.all([
            h.port.retireStepIn(crId, SLOT, 'old'),
            h.port.retireStepIn(crId, SLOT, 'old'),
          ])
        ).filter(Boolean),
      ).toHaveLength(1);
      expect(await h.port.pending(crId, SLOT)).toBeNull();
      expect(await h.notesOf(crId, SLOT)).toEqual([]);
    });
    it('guarded correction cleanup preserves a scope whose checkpoint moved', async () => {
      const crId = randomUUID();
      await h.port.request(crId, SLOT, request('old'));
      await h.port.pushNote(crId, SLOT, NOTE);
      await expect(
        h.port.clearSteps(crId, ['design'], () => Promise.reject(new Error('checkpoint moved'))),
      ).rejects.toThrow('checkpoint moved');
      expect(await h.port.pending(crId, SLOT)).toEqual(request('old'));
      expect(await h.notesOf(crId, SLOT)).toEqual([NOTE]);
    });

    it('guarded correction cleanup clears only the captured unchanged resources', async () => {
      const crId = randomUUID();
      await h.port.request(crId, SLOT, request('old'));
      await h.port.pushNote(crId, SLOT, NOTE);
      await h.port.request(crId, 'prefix--reviewer/cycle-1', request('unrelated'));
      await h.port.clearSteps(crId, ['design'], () => Promise.resolve());
      expect(await h.port.pending(crId, SLOT)).toBeNull();
      expect(await h.notesOf(crId, SLOT)).toEqual([]);
      expect(await h.port.pending(crId, 'prefix--reviewer/cycle-1')).toEqual(request('unrelated'));
    });

    it('guarded correction cleanup preserves a new request and newly added notes during the authority check', async () => {
      const crId = randomUUID();
      await h.port.request(crId, SLOT, request('old'));
      await h.port.pushNote(crId, SLOT, NOTE);
      let moved = false;
      await h.port.clearSteps(crId, ['design'], async () => {
        if (moved) return;
        moved = true;
        await h.port.request(crId, SLOT, request('replacement'));
        await h.port.pushNote(crId, SLOT, { ...NOTE, text: 'New owner note' });
      });
      expect(await h.port.pending(crId, SLOT)).toEqual(request('replacement'));
      expect(await h.notesOf(crId, SLOT)).toEqual([NOTE, { ...NOTE, text: 'New owner note' }]);
    });
  });
}
