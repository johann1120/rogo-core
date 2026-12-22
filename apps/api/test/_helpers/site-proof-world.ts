import { randomUUID } from 'node:crypto';
import { type InFlightChangeRequestItem, workItemInputSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { FakeCustomerReleaseAnswers } from '../../src/change-requests/core/ports/__fakes__/FakeCustomerReleaseAnswers.js';
import { FakeFinishedActivities } from '../../src/change-requests/core/ports/__fakes__/FakeFinishedActivities.js';
import { registerRequestProgress } from '../../src/dispatch/core/ports/RequestProgress.port.js';
import { ProductProgress } from '../../src/dispatch/core/product-progress/ProductProgress.js';
import { person } from '../../src/shared/core/domain/actor.js';
import type { Role } from '../../src/shared/core/domain/permission.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import type { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import { getWorkItemNoteStore } from '../../src/work-tracking/core/work-items/ports/WorkItemNoteStore.port.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { TEST_IDS } from '../integration/_setup.js';
import { OPERATOR, type SiteFixture, siteFixture } from './site.js';
import { EVERYONE } from './tool-call.js';

const { customerId, clientId, productId, projectId, repositoryId } = TEST_IDS;
export const PROOF_AGENT = '00000000-0000-4000-8000-000000000030';
const MOMENT = '2026-12-01T10:00:00.000Z';
export const PROOF_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
export const proofBase = `/site/v1/products/${productId}`;

function store() {
  return getWorkItemStore() as FakeWorkItemStore;
}

async function work(title: string, at: { customer?: string; project?: string } = {}) {
  const input = workItemInputSchema.parse({
    kind: 'request',
    status: 'in_progress',
    customerId: at.customer ?? customerId,
    clientId,
    projectIds: [at.project ?? projectId],
    title,
    description: `${title} text`,
    functionalAreas: [],
  });
  return store().create(input, person('auth0|operator'));
}

function building(id: string): InFlightChangeRequestItem {
  return {
    type: 'change_request',
    id,
    station: 'build',
    state: 'moving',
    step: { activityType: 'developer', label: 'Developer' },
    since: MOMENT,
    lastProgressAt: MOMENT,
    done: null,
    workItemId: null,
  } as InFlightChangeRequestItem;
}

export interface ProofWorld {
  personId: string;
  f: SiteFixture;
  headers: Record<string, string>;
  itemId: string;
  secondId: string;
  areaId: string;
  areaVersion: number;
  parentAreaId: string;
  otherAreaId: string;
  fileId: string;
  conversationId: string;
  planted: string[];
  allowedText: string[];
}

export async function proofWorld(role: Role): Promise<ProofWorld> {
  const f = await siteFixture();
  await request(f.h.app)
    .put('/api/activity-assignments')
    .set(OPERATOR)
    .send({
      activityType: 'assist',
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: PROOF_AGENT,
    })
    .expect(200);
  const histories = new FakeFinishedActivities();
  const releases = new FakeCustomerReleaseAnswers();
  const changeRequestId = randomUUID();
  registerRequestProgress(
    new ProductProgress({
      inFlight: () =>
        Promise.resolve({ items: [building(changeRequestId)], holding: false, unreadable: [] }),
      finished: () => histories,
      releases: () => releases,
      changedAreas: () => Promise.resolve(new Map()),
      repositories: () => Promise.resolve([]),
    }),
  );
  const ada = await f.person('ada@example.com', role);
  await f.people.give(ada.id, 'viewer', { kind: 'customer', id: f.other.customerId });
  const repository = await f.repository(projectId);
  const area = await f.area('Payments', { repositoryId: repository });
  const cards = await f.area('Cards', { parentId: area.id });
  const refunds = await f.area('Refunds', { parentId: area.id });
  const limits = await f.area('Limits', { parentId: cards.id });
  const item = await work('Export');
  const second = await work('Import');
  await store().link(
    item.id,
    {
      changeRequestId,
      repositoryId,
      covers: [],
      after: [],
      source: { feature: 'manual', id: null },
    },
    EVERYONE,
  );
  histories.set(changeRequestId, {
    ending: 'open',
    activities: [
      {
        station: 'design',
        activityType: 'solution_architect',
        phaseNumber: null,
        outcome: 'done',
        rounds: 2,
        startedAt: MOMENT,
        finishedAt: MOMENT,
      },
    ],
  });
  releases.answers.set(changeRequestId, { state: 'not_released' });
  await getWorkItemNoteStore().add({
    workItemId: item.id,
    customerId,
    body: 'Also for cards',
    createdBy: 'auth0|operator',
    opId: 'op-1',
  });
  const file = await getAttachments().upload(person('auth0|operator'), {
    customerId,
    filename: 'screen.png',
    contentType: 'image/png',
    content: PROOF_PNG,
  });
  await getAttachments().link(customerId, { kind: 'work_item', id: item.id }, [file.id]);
  await request(f.h.app)
    .post('/api/product/ideas')
    .set(OPERATOR)
    .send({ customerId, opId: randomUUID(), projectId, title: 'Dark mode' })
    .expect(201);
  const theirs = await work('Their secret work', {
    customer: f.other.customerId,
    project: f.other.projectId,
  });
  const repositoryName = f.h.store.repositories.get(repository)?.name ?? '';
  return {
    f,
    personId: ada.id,
    headers: ada.headers,
    itemId: item.id,
    secondId: second.id,
    areaId: limits.id,
    areaVersion: limits.version,
    parentAreaId: cards.id,
    otherAreaId: refunds.id,
    fileId: file.id,
    conversationId: randomUUID(),
    planted: [
      customerId,
      clientId,
      repository,
      repositoryName,
      changeRequestId,
      PROOF_AGENT,
      f.other.customerId,
      f.other.productId,
      f.other.projectId,
      f.site.id,
      f.other.site.id,
      theirs.id,
      'Their secret work',
      'Other customer',
      'Other product',
      'Other project',
      'operator',
    ].filter((value) => value.length > 0),
    allowedText: [],
  };
}
