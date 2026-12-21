// The proposed work items' store CONTRACT (_plans/cr-retro/bots-work-items-messaging-routines.md,
// 1.1): one proposal per System and key, the page's lists, and every decision a write that happens
// only from the status it started from. Run over the fake in `pnpm check`
// (WorkItemProposalStore.fake.spec.ts) and over Prisma on the e2e database
// (test/e2e/work-tracking/work-item-proposal-store.contract.e2e.spec.ts). Every row is under a fresh System and
// customer, so a shared database's other rows are never read.
//
// An accept, a decline and a link write the signal they are handed to the outbox, and only when
// the decision itself was written (_plans/work-tracking-agent-interface.md, 4.4); the harness's
// outbox reads the rows back by the proposal.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type {
  NewSignal,
  SignalOutbox,
} from '../../src/platform/core/agent-signals/SignalOutbox.port.js';
import type { WorkItemProposal } from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import type {
  NewProposal,
  WorkItemProposalStore,
} from '../../src/work-tracking/core/work-items/ports/WorkItemProposalStore.port.js';

const ids = (rows: WorkItemProposal[]): string[] => rows.map((r) => r.id);
const sortedIds = (list: string[]): string[] => list.toSorted((a, b) => a.localeCompare(b));

export interface WorkItemProposalStoreContractHarness {
  store: WorkItemProposalStore;
  // The outbox the store writes its signals to, read back by the proposal.
  outbox: SignalOutbox;
  // Removes these proposals, and their signals.
  reset(ids: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

export function describeWorkItemProposalStoreContract(
  name: string,
  factory: () => Promise<WorkItemProposalStoreContractHarness>,
): void {
  describe(`WorkItemProposalStore contract — ${name}`, () => {
    let h: WorkItemProposalStoreContractHarness;
    let added: string[] = [];
    let systemId: string;
    let customerId: string;

    function aProposal(over: Partial<NewProposal> = {}): NewProposal {
      return {
        id: randomUUID(),
        customerId,
        proposer: { kind: 'system', id: systemId },
        proposedBy: 'models',
        key: `models/${randomUUID().slice(0, 8)}`,
        kind: 'tech_debt',
        draft: { title: 'Raise the cap', description: 'It costs.', cost: 'A run a week' },
        rationale: 'Seen three times.',
        changeRequestId: null,
        ...over,
      };
    }

    async function add(over: Partial<NewProposal> = {}): Promise<WorkItemProposal> {
      const proposal = await h.store.add(aProposal(over));
      if (proposal === null) throw new Error('added');
      added.push(proposal.id);
      return proposal;
    }

    const decision = { decidedBy: 'ada@example.com', decidedAt: new Date() };

    // A proposal's decision signal under `cause` (`accepted`, `declined`, `accepted:<workItemId>`).
    function signal(proposalId: string, cause: string): NewSignal {
      const id = randomUUID();
      const causeKey = `proposal_decided:${proposalId}:${cause}`;
      return {
        id,
        type: 'work.signal.proposal_decided',
        subject: { kind: 'work_item_proposal', id: proposalId },
        changeRequestId: null,
        customerId,
        causeKey,
        data: { signalId: id, causeKey, proposalId },
        at: new Date(),
      };
    }

    async function causesOf(proposalId: string): Promise<string[]> {
      const rows = await h.outbox.recent({
        subject: { kind: 'work_item_proposal', id: proposalId },
        limit: 10,
      });
      return rows.map((r) => r.causeKey).toSorted((a, b) => a.localeCompare(b));
    }

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset(added);
      added = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('adds a pending proposal and reads it by id and by key', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposal = await add({ key: 'models/fast-fallback' });
      expect(proposal).toMatchObject({
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        workItemId: null,
        draft: { title: 'Raise the cap', cost: 'A run a week' },
      });
      await expect(h.store.get(proposal.id)).resolves.toEqual(proposal);
      await expect(
        h.store.byKey({ kind: 'system', id: systemId }, customerId, 'models/fast-fallback'),
      ).resolves.toEqual(proposal);
      await expect(
        h.store.byKey({ kind: 'system', id: randomUUID() }, customerId, 'models/fast-fallback'),
      ).resolves.toBeNull();
      await expect(h.store.get(randomUUID())).resolves.toBeNull();
    });

    it('keeps the project a proposal is filed in, and null where it names none', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const fileInProjectId = randomUUID();
      const named = await add({ fileInProjectId });
      const plain = await add();
      expect(named.fileInProjectId).toBe(fileInProjectId);
      expect(plain.fileInProjectId).toBeNull();
      await expect(h.store.get(named.id)).resolves.toMatchObject({ fileInProjectId });
      const accepted = await h.store.accept(
        named.id,
        { decidedBy: 'ada@example.com', decidedAt: new Date(), projectId: randomUUID() },
        null,
      );
      expect(accepted?.fileInProjectId).toBe(fileInProjectId);
    });

    it('keeps one proposal per System and key', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      await add({ key: 'models/once' });
      await expect(h.store.add(aProposal({ key: 'models/once' }))).resolves.toBeNull();
      // Another System may use the key.
      const other = await h.store.add(
        aProposal({ key: 'models/once', proposer: { kind: 'system', id: randomUUID() } }),
      );
      expect(other).not.toBeNull();
      if (other !== null) added.push(other.id);
    });

    it('keeps a person’s key and listing within their customer, distinct from another person', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposer = { kind: 'person', sub: `auth0|ada:${randomUUID()}` } as const;
      const otherCustomer = randomUUID();
      const key = 'editor/same-key';
      const own = await add({ proposer, key });
      expect(await h.store.add(aProposal({ proposer, key }))).toBeNull();
      const elsewhere = await add({ proposer, key, customerId: otherCustomer });
      const anotherPerson = await add({
        proposer: { kind: 'person', sub: `auth0|bob:${randomUUID()}` },
        key,
      });
      expect(await h.store.byKey(proposer, customerId, key)).toEqual(own);
      expect(await h.store.byKey(proposer, otherCustomer, key)).toEqual(elsewhere);
      expect(await h.store.byKey(proposer, randomUUID(), key)).toBeNull();
      expect(ids(await h.store.ofProposer(proposer, customerId, { limit: 10 }))).toEqual([own.id]);
      expect(ids(await h.store.ofProposer(proposer, otherCustomer, { limit: 10 }))).toEqual([
        elsewhere.id,
      ]);
      expect((await h.store.ofCustomer(customerId, 'pending')).map((row) => row.id)).toContain(
        anotherPerson.id,
      );
    });

    it('keeps a System’s key and listing independent of its proposals customer', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposer = { kind: 'system', id: systemId } as const;
      const proposal = await add({ key: 'system/stable-key' });
      const anotherCustomer = randomUUID();
      expect(
        await h.store.add(aProposal({ key: proposal.key, customerId: anotherCustomer })),
      ).toBeNull();
      expect(await h.store.byKey(proposer, anotherCustomer, proposal.key)).toEqual(proposal);
      expect(ids(await h.store.ofProposer(proposer, anotherCustomer, { limit: 10 }))).toEqual([
        proposal.id,
      ]);
    });

    it('accepts, files and declines a person’s proposals without writing hook signals', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposer = { kind: 'person', sub: `auth0|ada:${randomUUID()}` } as const;
      const accepted = await add({ proposer });
      const declined = await add({ proposer });
      expect(
        await h.store.accept(accepted.id, { ...decision, projectId: null }, null),
      ).toMatchObject({ status: 'accepted', proposer });
      expect(
        await h.store.linkWorkItem(accepted.id, { id: randomUUID(), ref: 'TD-55' }, null),
      ).toMatchObject({ workItemRef: 'TD-55' });
      expect(await h.store.decline(declined.id, { ...decision, note: null }, null)).toMatchObject({
        status: 'declined',
        proposer,
      });
      expect(await causesOf(accepted.id)).toEqual([]);
      expect(await causesOf(declined.id)).toEqual([]);
    });

    it('accepts, declines and reconsiders only from the status each starts from', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const accepting = await add();
      const projectId = randomUUID();
      const accepted = await h.store.accept(
        accepting.id,
        { ...decision, projectId },
        signal(accepting.id, 'accepted'),
      );
      expect(accepted).toMatchObject({
        status: 'accepted',
        decidedBy: 'ada@example.com',
        projectId,
      });
      await expect(
        h.store.accept(accepting.id, { ...decision, projectId }, signal(accepting.id, 'accepted')),
      ).resolves.toBeNull();
      await expect(
        h.store.decline(
          accepting.id,
          { ...decision, note: null },
          signal(accepting.id, 'declined'),
        ),
      ).resolves.toBeNull();
      await expect(h.store.reconsider(accepting.id)).resolves.toBeNull();

      const declining = await add();
      const declined = await h.store.decline(
        declining.id,
        { ...decision, note: 'Not now.' },
        signal(declining.id, 'declined'),
      );
      expect(declined).toMatchObject({ status: 'declined', note: 'Not now.' });
      await expect(
        h.store.accept(
          declining.id,
          { ...decision, projectId: null },
          signal(declining.id, 'accepted'),
        ),
      ).resolves.toBeNull();
      const pending = await h.store.reconsider(declining.id);
      expect(pending).toMatchObject({
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        note: null,
      });
    });

    it('links one work item to an accept, and none to a pending proposal', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposal = await add();
      const workItem = { id: randomUUID(), ref: 'TD-7' };
      await expect(
        h.store.linkWorkItem(proposal.id, workItem, signal(proposal.id, `accepted:${workItem.id}`)),
      ).resolves.toBeNull();
      await h.store.accept(
        proposal.id,
        { ...decision, projectId: null },
        signal(proposal.id, 'accepted'),
      );
      const linked = await h.store.linkWorkItem(
        proposal.id,
        workItem,
        signal(proposal.id, `accepted:${workItem.id}`),
      );
      expect(linked).toMatchObject({ workItemId: workItem.id, workItemRef: 'TD-7' });
      await expect(
        h.store.linkWorkItem(
          proposal.id,
          { id: randomUUID(), ref: 'TD-8' },
          signal(proposal.id, `accepted:${randomUUID()}`),
        ),
      ).resolves.toBeNull();
    });

    // _plans/work-tracking-agent-interface.md, 2.4 — what `explain_work_item` names as its origin.
    it('reads the proposal a work item was filed from, and none for a work item no accept filed', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposal = await add();
      const workItem = { id: randomUUID(), ref: 'TD-11' };
      await expect(h.store.byWorkItem(workItem.id)).resolves.toBeNull();
      await h.store.accept(
        proposal.id,
        { ...decision, projectId: null },
        signal(proposal.id, 'accepted'),
      );
      await h.store.linkWorkItem(
        proposal.id,
        workItem,
        signal(proposal.id, `accepted:${workItem.id}`),
      );
      await expect(h.store.byWorkItem(workItem.id)).resolves.toMatchObject({
        id: proposal.id,
        workItemId: workItem.id,
        workItemRef: 'TD-11',
      });
      await expect(h.store.byWorkItem(randomUUID())).resolves.toBeNull();
    });

    // failures-always-visible 1.4 — a failed filing is kept on the accept until File it lands.
    it('keeps an accept’s filing error until its work item is linked', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposal = await add();
      expect(proposal.filingError).toBeNull();
      await h.store.setFilingError(proposal.id, 'not while pending');
      await expect(h.store.get(proposal.id)).resolves.toMatchObject({ filingError: null });

      await h.store.accept(
        proposal.id,
        { ...decision, projectId: null },
        signal(proposal.id, 'accepted'),
      );
      await h.store.setFilingError(proposal.id, 'project has no repository');
      await expect(h.store.get(proposal.id)).resolves.toMatchObject({
        filingError: 'project has no repository',
      });

      const linked = await h.store.linkWorkItem(
        proposal.id,
        { id: randomUUID(), ref: 'TD-9' },
        signal(proposal.id, `accepted:${randomUUID()}`),
      );
      expect(linked).toMatchObject({ workItemRef: 'TD-9', filingError: null });
    });

    it('lists a System’s own and a customer’s, newest first; open is pending and accepted with no item', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const pending = await add();
      const unfiled = await add();
      const filed = await add();
      const declined = await add();
      await h.store.accept(
        unfiled.id,
        { ...decision, projectId: null },
        signal(unfiled.id, 'accepted'),
      );
      await h.store.accept(
        filed.id,
        { ...decision, projectId: null },
        signal(filed.id, 'accepted'),
      );
      await h.store.linkWorkItem(
        filed.id,
        { id: randomUUID(), ref: 'TD-1' },
        signal(filed.id, `accepted:${randomUUID()}`),
      );
      await h.store.decline(
        declined.id,
        { ...decision, note: null },
        signal(declined.id, 'declined'),
      );

      expect(ids(await h.store.ofCustomer(customerId, 'open'))).toEqual([unfiled.id, pending.id]);
      expect(ids(await h.store.ofCustomer(customerId, 'accepted'))).toEqual([filed.id, unfiled.id]);
      expect(ids(await h.store.ofCustomer(customerId, 'declined'))).toEqual([declined.id]);
      expect(ids(await h.store.ofCustomer(customerId, 'pending'))).toEqual([pending.id]);
      expect(await h.store.ofCustomer(randomUUID(), 'open')).toEqual([]);

      expect(
        ids(await h.store.ofProposer({ kind: 'system', id: systemId }, customerId, { limit: 2 })),
      ).toEqual([declined.id, filed.id]);
      expect(
        ids(
          await h.store.ofProposer({ kind: 'system', id: systemId }, customerId, {
            status: 'pending',
            limit: 10,
          }),
        ),
      ).toEqual([pending.id]);
    });

    // design-review-convergence 8.9 — a change request's review follow-ups on its page.
    it('lists a customer’s proposals linked to one change request — every System’s — and no other', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const changeRequestId = randomUUID();
      const first = await add({ changeRequestId });
      const second = await add({ changeRequestId });
      await add({ changeRequestId: randomUUID() });
      await add();
      const otherSystem = systemId;
      systemId = randomUUID();
      const third = await add({ changeRequestId });
      systemId = otherSystem;
      const ownCustomer = customerId;
      customerId = randomUUID();
      await add({ changeRequestId });
      customerId = ownCustomer;

      const linked = await h.store.ofChangeRequest(customerId, changeRequestId);
      expect(sortedIds(ids(linked))).toEqual(sortedIds([first.id, second.id, third.id]));
      expect(linked.every((p) => p.changeRequestId === changeRequestId)).toBe(true);
      expect(await h.store.ofChangeRequest(customerId, randomUUID())).toEqual([]);
    });

    // _plans/work-tracking-agent-interface.md, 4.4 — the decision and its signal commit together.
    it('writes an accept’s and a decline’s signal with the decision, and none for one that lost', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const accepting = await add();
      const accepted = signal(accepting.id, 'accepted');
      await h.store.accept(accepting.id, { ...decision, projectId: null }, accepted);
      const rows = await h.outbox.recent({
        subject: { kind: 'work_item_proposal', id: accepting.id },
        limit: 10,
      });
      expect(rows).toEqual([
        expect.objectContaining({
          id: accepted.id,
          type: 'work.signal.proposal_decided',
          subject: { kind: 'work_item_proposal', id: accepting.id },
          changeRequestId: null,
          customerId,
          causeKey: `proposal_decided:${accepting.id}:accepted`,
          data: accepted.data,
          publishedAt: null,
        }),
      ]);
      // Decided already: neither a second accept nor a decline writes a row.
      await expect(
        h.store.accept(
          accepting.id,
          { ...decision, projectId: null },
          signal(accepting.id, 'accepted-again'),
        ),
      ).resolves.toBeNull();
      await expect(
        h.store.decline(
          accepting.id,
          { ...decision, note: null },
          signal(accepting.id, 'declined'),
        ),
      ).resolves.toBeNull();
      expect(await causesOf(accepting.id)).toEqual([`proposal_decided:${accepting.id}:accepted`]);

      const declining = await add();
      await h.store.decline(
        declining.id,
        { ...decision, note: 'Not now.' },
        signal(declining.id, 'declined'),
      );
      expect(await causesOf(declining.id)).toEqual([`proposal_decided:${declining.id}:declined`]);
    });

    it('writes a link’s signal once, and none for a link that found the work item there', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposal = await add();
      const workItem = { id: randomUUID(), ref: 'TD-12' };
      await h.store.accept(
        proposal.id,
        { ...decision, projectId: null },
        signal(proposal.id, 'accepted'),
      );
      await h.store.linkWorkItem(
        proposal.id,
        workItem,
        signal(proposal.id, `accepted:${workItem.id}`),
      );
      await expect(
        h.store.linkWorkItem(
          proposal.id,
          { id: randomUUID(), ref: 'TD-13' },
          signal(proposal.id, `accepted:${workItem.id}:again`),
        ),
      ).resolves.toBeNull();
      expect(await causesOf(proposal.id)).toEqual([
        `proposal_decided:${proposal.id}:accepted`,
        `proposal_decided:${proposal.id}:accepted:${workItem.id}`,
      ]);
    });

    it('keeps a decision whose signal’s cause has a row already, and writes no second row', async () => {
      systemId = randomUUID();
      customerId = randomUUID();
      const proposal = await add();
      await h.store.decline(
        proposal.id,
        { ...decision, note: null },
        signal(proposal.id, 'declined'),
      );
      await h.store.reconsider(proposal.id);
      const again = await h.store.decline(
        proposal.id,
        { ...decision, note: 'Still not.' },
        signal(proposal.id, 'declined'),
      );
      expect(again).toMatchObject({ status: 'declined', note: 'Still not.' });
      expect(await causesOf(proposal.id)).toEqual([`proposal_decided:${proposal.id}:declined`]);
    });
  });
}
