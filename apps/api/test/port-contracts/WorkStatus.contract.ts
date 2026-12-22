import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkStatus } from '../../src/work-tracking/core/ports/WorkStatus.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface WorkStatusContractHarness {
  port: WorkStatus;
  customerId: string;
  now: Date;
  item(input: {
    title: string;
    status?: 'todo' | 'in_progress';
    doneWhen?: string[];
  }): Promise<string>;
  changeRequest(
    workItemId: string,
    input: {
      title: string;
      status?: 'draft' | 'design' | 'completed' | 'failed';
      movedAt?: Date;
      covers?: string[];
    },
  ): Promise<string>;
  crAfter(changeRequestId: string, afterId: string): Promise<void>;
  itemAfter(workItemId: string, afterId: string): Promise<void>;
  teardown?(): Promise<void>;
}

export function describeWorkStatusContract(
  name: string,
  setup: () => Promise<WorkStatusContractHarness>,
): void {
  describe(`WorkStatus contract — ${name}`, () => {
    let h: WorkStatusContractHarness;

    beforeEach(async () => {
      h = await setup();
      return async () => {
        await h.teardown?.();
      };
    });

    it('names the draft a failed change request ended, with that change request’s work item', async () => {
      const broken = await h.item({ title: 'Fix the loop', status: 'in_progress' });
      const failed = await h.changeRequest(broken, { title: 'Loop fix', status: 'failed' });
      const later = await h.item({ title: 'Audit sessions' });
      const draft = await h.changeRequest(later, { title: 'Session audit' });
      await h.crAfter(draft, failed);

      const { ended, waitsOnEmptyWorkItem } = await h.port.blocked(h.customerId, EVERYONE);

      expect(waitsOnEmptyWorkItem).toEqual([]);
      expect(ended).toHaveLength(1);
      expect(ended[0]?.workItem.id).toBe(later);
      expect(ended[0]?.changeRequest.id).toBe(draft);
      expect(ended[0]?.endedBy).toMatchObject([
        {
          predecessor: { kind: 'change_request', id: failed, status: 'failed' },
          title: 'Loop fix',
          workItem: { id: broken, title: 'Fix the loop' },
        },
      ]);
    });

    it('names the empty work item a draft waits on, and leaves a ready draft out', async () => {
      const empty = await h.item({ title: 'Pick a vendor' });
      const later = await h.item({ title: 'Roll out' });
      const draft = await h.changeRequest(later, { title: 'Roll it out' });
      await h.itemAfter(later, empty);
      const free = await h.item({ title: 'Free' });
      await h.changeRequest(free, { title: 'Ready to go' });

      const all = await h.port.blocked(h.customerId, EVERYONE);
      expect(all.ended).toEqual([]);
      expect(
        all.waitsOnEmptyWorkItem.map((entry) => [
          entry.workItem.id,
          entry.changeRequest.id,
          entry.waitsOn.map((w) => [w.id, w.title]),
        ]),
      ).toEqual([[later, draft, [[empty, 'Pick a vendor']]]]);
      const asked = await h.port.blocked(h.customerId, EVERYONE, [free]);
      expect(asked.waitsOnEmptyWorkItem).toEqual([]);
    });

    it('calls In Progress stale only when its last change moved before the cutoff', async () => {
      const days = 7;
      const cutoff = new Date(h.now.getTime() - days * DAY_MS);
      const stale = await h.item({ title: 'Stale', status: 'in_progress' });
      const last = await h.changeRequest(stale, {
        title: 'Old',
        status: 'design',
        movedAt: new Date(cutoff.getTime() - 1000),
      });
      const atCutoff = await h.item({ title: 'At the cutoff', status: 'in_progress' });
      await h.changeRequest(atCutoff, { title: 'Edge', status: 'design', movedAt: cutoff });
      const idle = await h.item({ title: 'No change request', status: 'in_progress' });
      await h.item({ title: 'To do' });

      const facts = await h.port.stale(h.customerId, days, EVERYONE);

      expect(facts.days).toBe(days);
      expect(facts.cutoff).toBe(cutoff.toISOString());
      expect(facts.stale.map((s) => [s.workItem.id, s.last.id, s.open?.id ?? null])).toEqual([
        [stale, last, last],
      ]);
      expect(facts.stale[0]?.lastMovedAt).toBe(new Date(cutoff.getTime() - 1000).toISOString());
      expect(facts.noChangeRequests.map((item) => item.id)).toEqual([idle]);
      expect(facts.moved).toEqual([{ workItemId: atCutoff, lastMovedAt: cutoff.toISOString() }]);
      const narrowed = await h.port.stale(h.customerId, days, EVERYONE, [atCutoff, idle]);
      expect(narrowed.stale).toEqual([]);
      expect(narrowed.noChangeRequests.map((item) => item.id)).toEqual([idle]);
    });

    it('is ready to close when every change request closed and one completed, with the lines none covers', async () => {
      const ready = await h.item({ title: 'Ready', doneWhen: ['It shows', 'It logs out'] });
      await h.changeRequest(ready, { title: 'Show it', status: 'completed', covers: ['It shows'] });
      const failedOnly = await h.item({ title: 'Failed only' });
      await h.changeRequest(failedOnly, { title: 'Broke', status: 'failed' });
      const open = await h.item({ title: 'Still open' });
      await h.changeRequest(open, { title: 'Done part', status: 'completed' });
      await h.changeRequest(open, { title: 'Open part', status: 'design' });
      await h.item({ title: 'No change request' });

      const facts = await h.port.readyToClose(h.customerId, EVERYONE);

      expect(facts.ready.map((r) => [r.workItem.id, r.uncovered.map((l) => l.text)])).toEqual([
        [ready, ['It logs out']],
      ]);
      expect((await h.port.readyToClose(h.customerId, EVERYONE, [open])).ready).toEqual([]);
    });
  });
}
