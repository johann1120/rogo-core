import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { captureIdea } from '../../src/product/core/capture/capture.js';
import { fileProposedWork } from '../../src/product/core/work/file-proposed-work.js';
import type { SystemActor } from '../../src/shared/core/domain/actor.js';
import { WorkItemProblemsError } from '../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import {
  getWorkItemProposals,
  ProposalRefusedError,
  registerWorkItemProposals,
} from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { FakeWorkItemProposalStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemProposalStore.js';
import {
  type WorkItemProposalsDeps,
  WorkItemProposalsService,
} from '../../src/work-tracking/core/work-items/proposals.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

let h: TestHarness;
let store: FakeWorkItemProposalStore;
let capture: ReturnType<typeof vi.fn<NonNullable<WorkItemProposalsDeps['captureIdea']>>>;
let fileWork: ReturnType<typeof vi.fn<NonNullable<WorkItemProposalsDeps['fileWork']>>>;
const ada = { 'x-test-user': 'ada@example.com' };
const grace = { 'x-test-user': 'grace@example.com' };
const { customerId, projectId } = TEST_IDS;

const system: SystemActor = {
  kind: 'system',
  systemId: randomUUID(),
  name: 'Ticket boards',
  customerId,
};

const DRAFT = {
  title: 'Keep the checkout draft',
  description: 'The draft disappears.',
  expected: 'Keep it.',
  steps: 'Open two tabs.',
};

function wire(): void {
  registerWorkItemProposals(
    new WorkItemProposalsService({
      store,
      linkOf: (id) => `http://web.test/work-item-proposals/${id}`,
      captureIdea: capture,
      fileWork,
    }),
  );
}

async function propose(fileInProjectId?: string): Promise<string> {
  const key = `monday:${randomUUID()}:${randomUUID()}`;
  const { proposal } = await getWorkItemProposals().propose(
    system,
    {
      kind: 'bug',
      draft: DRAFT,
      rationale: 'A ticket reported it.',
      key,
      ...(fileInProjectId === undefined ? {} : { fileInProjectId }),
    },
    EVERYONE,
  );
  return proposal.id;
}

function accept(id: string, by = ada, picked?: string) {
  return request(h.app)
    .post(`/api/work-item-proposals/${id}/accept`)
    .set(by)
    .send({ customerId, ...(picked === undefined ? {} : { projectId: picked }) });
}

function fileIt(id: string, by = ada) {
  return request(h.app).post(`/api/work-item-proposals/${id}/file`).set(by).send({ customerId });
}

function decided(id: string) {
  return h.signalOutbox.rows
    .filter(
      (row) =>
        row.type === 'work.signal.proposal_decided' &&
        row.subject.kind === 'work_item_proposal' &&
        row.subject.id === id,
    )
    .map((row) => row.data as { decision: string; workItemId: string | null });
}

async function workItems(): Promise<number> {
  return (await h.workItems.listSources(customerId, EVERYONE)).length;
}

beforeEach(() => {
  h = buildTestApp();
  store = new FakeWorkItemProposalStore();
  capture = vi.fn((input) => captureIdea({ ...input, fileIds: [] }, EVERYONE));
  fileWork = vi.fn(fileProposedWork);
  wire();
});
afterEach(resetAllPorts);

describe('a proposal that names the project it is filed in', () => {
  it('is filed as a work item in that project when accepted, its intake started, and never captured', async () => {
    const id = await propose(projectId);
    const before = await workItems();
    const shown = await request(h.app)
      .get(`/api/work-item-proposals/${id}?customerId=${customerId}`)
      .set(ada);
    expect(shown.body.data).toMatchObject({ fileInProjectId: projectId });
    expect(shown.body.data.captureAsIdea).toBeUndefined();

    const accepted = await accept(id);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const workItem = accepted.body.data.workItem as { id: string; displayNumber: string };
    expect(workItem).toEqual({ id: expect.any(String), displayNumber: expect.any(String) });
    expect(accepted.body.data.idea).toBeUndefined();
    expect(accepted.body.data.filingError).toBeNull();
    expect(capture).not.toHaveBeenCalled();
    expect(await workItems()).toBe(before + 1);

    const stored = await store.get(id);
    expect(stored).toMatchObject({
      status: 'accepted',
      projectId,
      workItemId: workItem.id,
      workItemRef: workItem.displayNumber,
    });
    expect(fileWork.mock.calls[0]?.[0]).toMatchObject({
      customerId,
      projectId,
      opId: `proposal:${id}`,
      by: 'ada@example.com',
    });
    expect(fileWork.mock.calls[0]?.[0].draft).toMatchObject({
      title: DRAFT.title,
      projectIds: [projectId],
      reporter: system.systemId,
    });
    expect(await getIntakeActions().latestFor(customerId, workItem.id)).not.toBeNull();
    expect(decided(id)).toEqual([
      expect.objectContaining({ decision: 'accepted', workItemId: null }),
      expect.objectContaining({ decision: 'accepted', workItemId: workItem.id }),
    ]);
  });

  it('keeps it pending when the person picks a project of another customer', async () => {
    const id = await propose(projectId);
    const refused = await accept(id, ada, randomUUID());
    expect(refused.status).toBe(422);
    expect((await store.get(id))?.status).toBe('pending');
    expect(fileWork).not.toHaveBeenCalled();
  });

  it('is refused at propose when its project is not one of the customer’s', async () => {
    await expect(propose(randomUUID())).rejects.toBeInstanceOf(WorkItemProblemsError);
    expect(store.proposals.size).toBe(0);
  });

  it('declined, it files nothing, signals the decline and is not proposed again', async () => {
    const id = await propose(projectId);
    const key = (await store.get(id))?.key ?? '';
    const before = await workItems();
    const declined = await request(h.app)
      .post(`/api/work-item-proposals/${id}/decline`)
      .set(ada)
      .send({ customerId, note: 'Not ours.' });
    expect(declined.status, JSON.stringify(declined.body)).toBe(200);
    expect(await workItems()).toBe(before);
    expect(fileWork).not.toHaveBeenCalled();
    expect(decided(id)).toEqual([
      expect.objectContaining({ decision: 'declined', workItemId: null }),
    ]);
    await expect(
      getWorkItemProposals().propose(
        system,
        {
          kind: 'bug',
          draft: DRAFT,
          rationale: 'Again.',
          key,
          fileInProjectId: projectId,
        },
        EVERYONE,
      ),
    ).rejects.toMatchObject({ refusal: 'DECLINED' });
    await expect(
      getWorkItemProposals().propose(
        system,
        {
          kind: 'bug',
          draft: DRAFT,
          rationale: 'Again.',
          key,
          fileInProjectId: projectId,
        },
        EVERYONE,
      ),
    ).rejects.toBeInstanceOf(ProposalRefusedError);
  });

  it('stays accepted with the reason when its filing fails, and File it files it', async () => {
    const id = await propose(projectId);
    const before = await workItems();
    fileWork.mockRejectedValueOnce(new Error('Work items are down'));
    const accepted = await accept(id);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.data).toMatchObject({
      workItem: null,
      filingError: 'Work items are down',
    });
    expect(await store.get(id)).toMatchObject({
      status: 'accepted',
      workItemId: null,
      filingError: 'Work items are down',
    });
    expect(await workItems()).toBe(before);

    const filed = await fileIt(id);
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    const workItem = filed.body.data.workItem as { id: string };
    expect(await store.get(id)).toMatchObject({ workItemId: workItem.id, filingError: null });
    expect(await workItems()).toBe(before + 1);
    expect(decided(id).map((row) => row.workItemId)).toEqual([null, workItem.id]);
  });

  it('files one work item when the reply of a finished filing was lost and another person files it again', async () => {
    const id = await propose(projectId);
    const before = await workItems();
    fileWork.mockImplementationOnce(async (input) => {
      await fileProposedWork(input, EVERYONE);
      throw new Error('Reply lost');
    });
    const accepted = await accept(id);
    expect(accepted.body.data).toMatchObject({ workItem: null, filingError: 'Reply lost' });
    expect(await workItems()).toBe(before + 1);

    wire();
    const filed = await fileIt(id, grace);
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    expect(filed.body.data.filingError).toBeNull();
    const workItem = filed.body.data.workItem as { id: string };
    expect(await workItems()).toBe(before + 1);
    expect(fileWork.mock.calls[1]?.[0]).toEqual(fileWork.mock.calls[0]?.[0]);
    expect((await fileIt(id, grace)).body.data.workItem).toMatchObject({ id: workItem.id });
    expect(fileWork).toHaveBeenCalledTimes(2);
    expect(decided(id).map((row) => row.workItemId)).toEqual([null, workItem.id]);
  });
});

describe('a System proposal that names no project', () => {
  it('is still captured as an idea and files no work item', async () => {
    const id = await propose();
    const before = await workItems();
    const accepted = await accept(id, ada, projectId);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.data).toMatchObject({
      workItem: null,
      idea: { id: expect.any(String), title: DRAFT.title },
    });
    expect(accepted.body.data.proposal.fileInProjectId).toBeUndefined();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(fileWork).not.toHaveBeenCalled();
    expect(await workItems()).toBe(before);
  });
});
