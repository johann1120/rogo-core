import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  type TicketChangeRequest,
  type TicketProposalDraft,
  type TicketWork,
  TicketWorkError,
} from '../../src/product/core/ports/TicketWork.port.js';

export interface TicketWorkContractHarness {
  readonly work: TicketWork;
  readonly systemId: string;
  readonly customerId: string;
  readonly projectId: string;
  accept(proposalId: string): Promise<{ workItemId: string }>;
  decline(proposalId: string): Promise<void>;
  changeRequestOn(workItemId: string, changeRequest: TicketChangeRequest): Promise<void>;
}

export function describeTicketWorkContract(
  name: string,
  build: () => Promise<TicketWorkContractHarness>,
): void {
  describe(`TicketWork contract — ${name}`, () => {
    let h: TicketWorkContractHarness;

    function draft(over: Partial<TicketProposalDraft> = {}): TicketProposalDraft {
      return {
        systemId: h.systemId,
        key: `monday:${randomUUID()}:700`,
        projectId: h.projectId,
        kind: 'bug',
        title: 'Export fails past twelve months',
        description: 'Exporting more than a year ends in an error page.',
        expected: 'Page the export.',
        steps: 'Pick thirteen months, press Export.',
        rationale: 'Triaged from Monday ticket 501: clear.',
        ...over,
      };
    }

    beforeEach(async () => {
      h = await build();
    });

    it('names the System’s proposals customer, and no unknown System', async () => {
      await expect(h.work.proposer(h.systemId)).resolves.toEqual({
        id: h.systemId,
        active: true,
        proposalsCustomerId: h.customerId,
      });
      await expect(h.work.proposer(randomUUID())).resolves.toBeNull();
    });

    it('proposes once per key: the same key answers the same pending proposal', async () => {
      const first = draft();
      const proposed = await h.work.propose(first);
      expect(proposed).toEqual({ id: expect.any(String), decision: 'pending', workItemId: null });
      await expect(h.work.propose(first)).resolves.toEqual(proposed);
      await expect(h.work.proposal(proposed.id)).resolves.toEqual(proposed);
      expect((await h.work.propose(draft())).id).not.toBe(proposed.id);
    });

    it('proposes a request without what a bug carries', async () => {
      const proposed = await h.work.propose(
        draft({
          kind: 'request',
          description: 'Add an export filter.',
          expected: null,
          steps: null,
        }),
      );
      expect(proposed.decision).toBe('pending');
      const { workItemId } = await h.accept(proposed.id);
      await expect(h.work.proposal(proposed.id)).resolves.toMatchObject({ workItemId });
    });

    it('answers an accepted proposal with its work item, to a read and to the key proposed again', async () => {
      const first = draft();
      const proposed = await h.work.propose(first);
      const { workItemId } = await h.accept(proposed.id);
      const accepted = { id: proposed.id, decision: 'accepted', workItemId };
      await expect(h.work.proposal(proposed.id)).resolves.toEqual(accepted);
      await expect(h.work.propose(first)).resolves.toEqual(accepted);
    });

    it('reads the proposal and its creation receipt only in the filing customer', async () => {
      const first = draft();
      const proposal = await h.work.propose(first);
      const { workItemId } = await h.accept(proposal.id);
      expect(await h.work.workItem(h.customerId, workItemId)).toEqual({
        id: workItemId,
        title: first.title,
        description: first.description,
        displayNumber: expect.any(String),
        projectIds: [first.projectId],
        createdAt: expect.any(Date),
        proposalId: proposal.id,
        proposalKey: first.key,
        opId: `proposal:${proposal.id}`,
      });
      expect(await h.work.workItem(randomUUID(), workItemId)).toBeNull();
    });

    it('pages through matching projects since the cutoff without repeats', async () => {
      const ids = [];
      for (let i = 0; i < 26; i++) {
        const proposal = await h.work.propose(draft());
        ids.push((await h.accept(proposal.id)).workItemId);
      }
      const since = new Date(0);
      const first = await h.work.workItemsSince(h.customerId, [h.projectId], since, null);
      expect(first.ids).toHaveLength(25);
      expect(first.next).toBe(first.ids.at(-1));
      const last = await h.work.workItemsSince(h.customerId, [h.projectId], since, first.next);
      expect(last.next).toBeNull();
      expect(last.ids).toHaveLength(1);
      expect(new Set([...first.ids, ...last.ids])).toEqual(new Set(ids));
      expect((await h.work.workItemsSince(h.customerId, [], since, null)).ids).toEqual([]);
      expect((await h.work.workItemsSince(h.customerId, [randomUUID()], since, null)).ids).toEqual(
        [],
      );
      expect(
        (await h.work.workItemsSince(h.customerId, [h.projectId], new Date('2100-01-01'), null))
          .ids,
      ).toEqual([]);
      expect((await h.work.workItemsSince(randomUUID(), [h.projectId], since, null)).ids).toEqual(
        [],
      );
    });

    it('keeps a decline: the key proposed again answers the declined proposal', async () => {
      const first = draft();
      const proposed = await h.work.propose(first);
      await h.decline(proposed.id);
      const declined = { id: proposed.id, decision: 'declined', workItemId: null };
      await expect(h.work.proposal(proposed.id)).resolves.toEqual(declined);
      await expect(h.work.propose(first)).resolves.toEqual(declined);
    });

    it('refuses a proposal by an unknown System and reads no unknown proposal', async () => {
      await expect(h.work.propose(draft({ systemId: randomUUID() }))).rejects.toBeInstanceOf(
        TicketWorkError,
      );
      await expect(h.work.proposal(randomUUID())).resolves.toBeNull();
    });

    it('reads a work item’s status, its link and every change request of it', async () => {
      const proposed = await h.work.propose(draft());
      const { workItemId } = await h.accept(proposed.id);
      const before = await h.work.workStatus(h.customerId, workItemId);
      expect(before).toEqual({
        workItem: {
          id: workItemId,
          displayNumber: expect.any(String),
          status: 'todo',
          link: expect.stringContaining(before?.workItem.displayNumber ?? 'missing'),
        },
        changeRequests: [],
      });
      const changeRequest: TicketChangeRequest = {
        status: 'implementation',
        stage: 'code',
        waitingForYou: false,
        prUrl: null,
      };
      await h.changeRequestOn(workItemId, changeRequest);
      const after = await h.work.workStatus(h.customerId, workItemId);
      expect(after?.changeRequests).toEqual([changeRequest]);
      await expect(h.work.workStatus(h.customerId, randomUUID())).resolves.toBeNull();
      await expect(h.work.workStatus(randomUUID(), workItemId)).resolves.toBeNull();
    });
  });
}
