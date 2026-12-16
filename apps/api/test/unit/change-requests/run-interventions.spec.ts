// 04-join-any-session, "The watch", through the CR store (one-cr-store 7.1): a step-in request and
// notes per step SLOT in the change request's document (`doc.interventions`) — they expire after
// 24 h, a withdraw removes the request, notes are taken oldest first and once, a CR's slots are
// cleared on redo or cancel — and the worker's watch, which reads the store, sees a request at its
// first poll and survives a poll that fails.

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CrRead, ICrStore } from '../../../src/change-requests/core/ports/CrStore.port.js';
import {
  ChangeRequestNotInStoreError,
  CrStoreRunInterventions,
  STEP_IN_TTL_MS,
} from '../../../src/change-requests/core/step-in/cr-store-run-interventions.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const CR = 'cr-1';
const SLOT = 'design--solution_architect/cycle-1';
const AT = '2026-10-19T00:00:00.000Z';
const REQUEST = { stepInId: 'si-1', by: 'ann', byName: 'Ann', at: AT };

function harness(options: { pollMs?: number; now?: () => Date; failReads?: number } = {}) {
  const memory = createInMemoryStore();
  for (const crId of [CR, 'cr-2']) {
    memory.changeRequests.set(crId, { id: crId, repositoryId: 'repo' } as ChangeRequest);
    createFakeCrDocument(memory, crId, { generation: 0, status: 'implementing' });
  }
  const fake = new FakeCrStore(memory);
  const failures = { reads: options.failReads ?? 0 };
  const store: ICrStore = Object.assign(Object.create(fake) as ICrStore, {
    read: (crId: string): Promise<CrRead | null> => {
      if (failures.reads > 0) {
        failures.reads -= 1;
        return Promise.reject(new Error('database down'));
      }
      return fake.read(crId);
    },
  });
  const warn = vi.fn();
  const wake = vi.fn(() => Promise.resolve());
  const interventions = new CrStoreRunInterventions({
    store: () => store,
    logger: { warn },
    ...(options.pollMs !== undefined && { pollMs: options.pollMs }),
    now: options.now ?? (() => new Date(Date.parse(AT) + 60_000)),
    wake,
  });
  const slotOf = (crId: string, stepKey: string) =>
    memory.crDocuments.get(crId)?.view.interventions?.find((slot) => slot.stepKey === stepKey);
  return { interventions, memory, warn, wake, slotOf };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('CrStoreRunInterventions', () => {
  it('keeps the request in the change request’s document, read back from the store; a withdraw removes it', async () => {
    const h = harness();
    await h.interventions.request(CR, SLOT, REQUEST);
    expect(h.slotOf(CR, SLOT)).toEqual({ stepKey: SLOT, request: REQUEST, notes: [] });
    expect(await h.interventions.pending(CR, SLOT)).toEqual(REQUEST);
    expect(h.wake).toHaveBeenCalledWith(CR, SLOT);
    await h.interventions.withdraw(CR, SLOT);
    expect(await h.interventions.pending(CR, SLOT)).toBeNull();
    expect(h.slotOf(CR, SLOT)).toBeUndefined();
  });

  it('a request or a note left more than 24 h ago is none: a later run of the slot never sees it', async () => {
    let now = Date.parse(AT) + 60_000;
    const h = harness({ now: () => new Date(now), pollMs: 10 });
    await h.interventions.request(CR, SLOT, REQUEST);
    await h.interventions.pushNote(CR, SLOT, { text: 'late', by: 'ann', at: AT });
    now = Date.parse(AT) + STEP_IN_TTL_MS + 1;
    expect(await h.interventions.pending(CR, SLOT)).toBeNull();
    const watch = h.interventions.watch(CR, SLOT);
    await vi.waitFor(() => {
      expect(h.slotOf(CR, SLOT)?.notes ?? []).toEqual([]);
    });
    expect(watch.takeNote()).toBeNull();
    expect(watch.shouldStop()).toBe(false);
    expect(h.warn).toHaveBeenCalledWith(
      expect.objectContaining({ at: AT }),
      'step_in.note_expired',
    );
    watch.stop();
  });

  it('a change request with no CR store row cannot take a request', async () => {
    const h = harness();
    await expect(h.interventions.request('cr-none', SLOT, REQUEST)).rejects.toBeInstanceOf(
      ChangeRequestNotInStoreError,
    );
  });

  it('notes are taken oldest first and once, each taken from the document', async () => {
    const h = harness({ pollMs: 10 });
    await h.interventions.pushNote(CR, SLOT, { text: 'first', by: 'ann', byName: 'Ann', at: AT });
    await h.interventions.pushNote(CR, SLOT, { text: 'second', by: 'bo', at: AT });
    expect(h.slotOf(CR, SLOT)?.notes.map((note) => note.text)).toEqual(['first', 'second']);

    const watch = h.interventions.watch(CR, SLOT);
    await vi.waitFor(() => {
      expect(h.slotOf(CR, SLOT)).toBeUndefined();
    });
    expect(watch.takeNote()).toBe('A note from Ann, who has been looking at your run: first');
    expect(watch.takeNote()).toBe('A note from bo, who has been looking at your run: second');
    expect(watch.takeNote()).toBeNull();
    // A second watch of the slot finds nothing left to take.
    const again = h.interventions.watch(CR, SLOT);
    await new Promise((r) => setTimeout(r, 30));
    expect(again.takeNote()).toBeNull();
    watch.stop();
    again.stop();
  });

  it('the watch sees a request already on the slot at its first poll, and tells a listener once', async () => {
    const h = harness({ pollMs: 10 });
    await h.interventions.request(CR, SLOT, REQUEST);
    const watch = h.interventions.watch(CR, SLOT);
    const told = vi.fn();
    watch.onStepIn(told);
    await vi.waitFor(() => {
      expect(watch.shouldStop()).toBe(true);
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(told).toHaveBeenCalledTimes(1);
    expect(watch.stepIn()).toEqual(REQUEST);
    const late = vi.fn();
    watch.onStepIn(late);
    expect(late).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('a watch in the writing process sees a new request at once, without waiting a poll', async () => {
    const h = harness({ pollMs: 60_000 });
    const watch = h.interventions.watch(CR, SLOT);
    await new Promise((r) => setTimeout(r, 10));
    expect(watch.shouldStop()).toBe(false);
    await h.interventions.request(CR, SLOT, REQUEST);
    expect(watch.shouldStop()).toBe(true);
    watch.stop();
  });

  it('a poll that fails is logged and the next one tries again; the run goes on', async () => {
    const h = harness({ pollMs: 10, failReads: 2 });
    const watch = h.interventions.watch(CR, SLOT);
    await vi.waitFor(() => {
      expect(h.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          stepKey: SLOT,
          err: expect.objectContaining({ message: 'database down' }),
        }),
        'step_in.poll_failed',
      );
    });
    expect(watch.shouldStop()).toBe(false);
    await h.interventions.request(CR, SLOT, REQUEST);
    await vi.waitFor(() => {
      expect(watch.shouldStop()).toBe(true);
    });
    watch.stop();
  });

  it('clears every request and notes of the change request, and only of it', async () => {
    const h = harness();
    await h.interventions.request(CR, SLOT, REQUEST);
    await h.interventions.pushNote(CR, 'other/cycle-2', { text: 'x', by: 'a', at: AT });
    await h.interventions.request('cr-2', SLOT, REQUEST);
    await h.interventions.clearChangeRequest(CR);
    expect(await h.interventions.pending(CR, SLOT)).toBeNull();
    expect(h.memory.crDocuments.get(CR)?.view.interventions).toEqual([]);
    expect(await h.interventions.pending('cr-2', SLOT)).toEqual(REQUEST);
  });

  it('scoped clearing removes every round and panel seat of the selected step, preserving the others', async () => {
    const h = harness();
    const selected = ['review--code_review_l2~m1/cycle-2', 'review--developer/cycle-3'];
    for (const slot of [...selected, 'design--solution_architect/cycle-1']) {
      await h.interventions.request(CR, slot, REQUEST);
      await h.interventions.pushNote(CR, slot, { text: slot, by: 'ann', at: AT });
    }
    await h.interventions.clearSteps(CR, ['review']);
    for (const slot of selected) expect(h.slotOf(CR, slot)).toBeUndefined();
    expect(h.slotOf(CR, 'design--solution_architect/cycle-1')?.notes).toHaveLength(1);
    expect(await h.interventions.pending(CR, 'design--solution_architect/cycle-1')).toEqual(
      REQUEST,
    );
  });
});
