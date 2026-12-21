import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import type { Role } from '../../src/shared/core/domain/permission.js';
import { installProjectedInputUpdates } from '../_helpers/cr-state-controls.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, productId, projectId } = TEST_IDS;
const auth = { 'x-test-user': 'person' };

interface Grant {
  role: Role;
  at: 'product' | 'otherProduct' | 'customer' | 'everything';
}

const ALLOWED: Grant[] = [
  { role: 'product_owner', at: 'product' },
  { role: 'engineer', at: 'customer' },
  { role: 'super_admin', at: 'everything' },
];
const REFUSED: Grant[] = [
  { role: 'requester', at: 'product' },
  { role: 'viewer', at: 'product' },
  { role: 'product_owner', at: 'otherProduct' },
];

function placeOf(grant: Grant, otherProduct: string) {
  if (grant.at === 'everything') return { kind: 'everything' } as const;
  if (grant.at === 'customer') return { kind: 'customer', id: customerId } as const;
  return { kind: 'product', id: grant.at === 'product' ? productId : otherProduct } as const;
}

async function as(grant: Grant) {
  const people = new FakePeopleStore();
  const h = buildTestApp(people);
  installProjectedInputUpdates(h.store);
  await people.bootstrap(['operator']);
  const person = await people.create({
    name: 'Person',
    identities: [{ provider: 'auth0', subject: 'person' }],
  });
  const product = h.store.products.get(productId);
  if (product === undefined) throw new Error('missing product');
  const otherProduct = randomUUID();
  h.store.products.set(otherProduct, { ...product, id: otherProduct, name: 'Other product' });
  const place = placeOf(grant, otherProduct);
  await people.give(person.id, grant.role, place);
  return h;
}

function ticket(h: TestHarness, changeRequestId: string, activityType: string): string {
  const id = randomUUID();
  const row: InteractiveTicketRow = {
    id,
    changeRequestId,
    phaseId: null,
    activityType,
    activityRecordId: `rec-${id}`,
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 1,
    crSlug: 'demo',
    repositoryId: TEST_IDS.repositoryId,
    worktreePath: '/data/rogo/repos/repo/worktrees/demo',
    branch: 'cr-demo',
    promptSeed: null,
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
  h.store.interactiveTickets.set(id, row);
  const now = new Date();
  h.store.activityRecords.set(row.activityRecordId, {
    id: row.activityRecordId,
    changeRequestId,
    phaseId: null,
    activityType,
    agentId: null,
    status: 'waiting',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: { shape: 'human_task', summary: 'waiting', ticketId: id, waitingFor: 'x' },
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  installTicketWaitFixture(h.store, row);
  return id;
}

async function submittedIntake(h: TestHarness): Promise<string> {
  const created = await request(h.app)
    .post('/api/work-items')
    .set({ 'x-test-user': 'operator' })
    .send({
      clientId,
      customerId,
      kind: 'request',
      title: 'Show the VAT number on invoices',
      description: "Every invoice shows the customer's VAT number.",
      acceptanceCriteria: 'The invoice shows the VAT number',
      projectIds: [projectId],
    })
    .expect(201);
  const workItemId = (created.body as { data: { id: string } }).data.id;
  const started = await getIntakeActions().start(customerId, workItemId, 'system:ops');
  await h.intake.launcher.settled();
  return started.id;
}

const decided = (status: number) => status !== 403 && status !== 404 && status < 500;

afterEach(resetAllPorts);

describe('work.control on Core’s own controls', () => {
  it.each(ALLOWED)('lets a $role at the $at pause, resume and cancel', async (grant) => {
    const h = await as(grant);
    const cr = await seedChangeRequest(h, { title: 'Controlled' });
    for (const act of ['pause', 'resume', 'cancel']) {
      const reply = await request(h.app)
        .post(`/api/change-requests/${cr.id}/${act}`)
        .set(auth)
        .send({});
      expect(
        decided(reply.status),
        `${act}: ${String(reply.status)} ${JSON.stringify(reply.body)}`,
      ).toBe(true);
    }
  });

  it.each(REFUSED)('refuses a $role at the $at pause, resume and cancel', async (grant) => {
    const h = await as(grant);
    const cr = await seedChangeRequest(h, { title: 'Controlled' });
    for (const act of ['pause', 'resume', 'cancel']) {
      const reply = await request(h.app)
        .post(`/api/change-requests/${cr.id}/${act}`)
        .set(auth)
        .send({});
      expect(decided(reply.status), `${act}: ${String(reply.status)}`).toBe(false);
    }
  });

  it.each(ALLOWED)('lets a $role at the $at approve an intake', async (grant) => {
    const h = await as(grant);
    const intakeId = await submittedIntake(h);
    const reply = await request(h.app)
      .post(`/api/cr-intake/intakes/${intakeId}/approve`)
      .set(auth)
      .send({ customerId, version: 1 });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    await h.intake.launcher.settled();
  });

  it.each(REFUSED)('refuses a $role at the $at an intake approval', async (grant) => {
    const h = await as(grant);
    const intakeId = await submittedIntake(h);
    const reply = await request(h.app)
      .post(`/api/cr-intake/intakes/${intakeId}/approve`)
      .set(auth)
      .send({ customerId, version: 1 });
    expect(decided(reply.status), `${String(reply.status)} ${JSON.stringify(reply.body)}`).toBe(
      false,
    );
    await h.intake.launcher.settled();
  });

  it.each(ALLOWED)('lets a $role at the $at decide integration_review', async (grant) => {
    const h = await as(grant);
    const cr = await seedChangeRequest(h, { title: 'Controlled' });
    const id = ticket(h, cr.id, 'integration_review');
    const reply = await request(h.app)
      .post(`/api/change-requests/${cr.id}/tickets/${id}/resolve`)
      .set(auth)
      .send({ outcome: 'approved' });
    expect(decided(reply.status), `${String(reply.status)} ${JSON.stringify(reply.body)}`).toBe(
      true,
    );
  });

  it.each(REFUSED)('refuses a $role at the $at integration_review', async (grant) => {
    const h = await as(grant);
    const cr = await seedChangeRequest(h, { title: 'Controlled' });
    const id = ticket(h, cr.id, 'integration_review');
    const reply = await request(h.app)
      .post(`/api/change-requests/${cr.id}/tickets/${id}/resolve`)
      .set(auth)
      .send({ outcome: 'approved' });
    expect(decided(reply.status), `${String(reply.status)} ${JSON.stringify(reply.body)}`).toBe(
      false,
    );
  });

  it('keeps every other ticket cr.approve: a product owner is refused, an engineer is not', async () => {
    const owner = await as({ role: 'product_owner', at: 'product' });
    const cr = await seedChangeRequest(owner, { title: 'Reviewed' });
    const id = ticket(owner, cr.id, 'cr_reviewer');
    await request(owner.app)
      .post(`/api/change-requests/${cr.id}/tickets/${id}/resolve`)
      .set(auth)
      .send({ outcome: 'approved' })
      .expect(403);
    resetAllPorts();
    const engineer = await as({ role: 'engineer', at: 'customer' });
    const other = await seedChangeRequest(engineer, { title: 'Reviewed' });
    const otherTicket = ticket(engineer, other.id, 'cr_reviewer');
    const reply = await request(engineer.app)
      .post(`/api/change-requests/${other.id}/tickets/${otherTicket}/resolve`)
      .set(auth)
      .send({ outcome: 'approved' });
    expect(decided(reply.status), `${String(reply.status)} ${JSON.stringify(reply.body)}`).toBe(
      true,
    );
  });
});
