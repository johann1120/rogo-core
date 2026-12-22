import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// The WorkInFlight contract over the in-memory wiring the integration harness builds — the
// InFlightService over PipelineView, work items and intake on their fakes, as the api wires it
// over Prisma — part of `pnpm check`.

import { randomUUID } from 'node:crypto';

import type { InFlightView } from '@rogo/api-schemas';
import request from 'supertest';
import { expect } from 'vitest';

import { getWorkInFlight } from '../../src/dispatch/core/ports/WorkInFlight.port.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from '../integration/_setup.js';
import { describeWorkInFlightContract } from './WorkInFlight.contract.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;
const auth = { 'x-test-user': 'auth0|ops' };

function org(h: TestHarness, over: { customer?: string; project?: string } = {}) {
  const now = new Date();
  const base = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
  const customer = over.customer ?? randomUUID();
  const product = randomUUID();
  const project = over.project ?? randomUUID();
  if (over.customer === undefined) {
    h.store.customers.set(customer, { ...base, id: customer, clientId, name: 'Another' });
  }
  if (over.project === undefined) {
    h.store.products.set(product, { ...base, id: product, customerId: customer, name: 'P' });
    h.store.projects.set(project, { ...base, id: project, productId: product, name: 'Q' });
  }
  const repo = randomUUID();
  h.store.repositories.set(repo, {
    ...base,
    id: repo,
    projectId: project,
    name: `repo-${repo.slice(0, 4)}`,
    repoUrl: `https://example.com/${repo}.git`,
    defaultBranch: 'main',
    clonePath: null,
  });
  return { customer, repo };
}

function ok(res: request.Response, status: number): Record<string, unknown> {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data as Record<string, unknown>;
}

describeWorkInFlightContract('the in-memory wiring', () => {
  const h = buildTestApp();
  // The seeded repository carries the code map; a second one of the customer, none.
  h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
  const bare = org(h, { customer: customerId, project: projectId }).repo;

  return Promise.resolve({
    port: getWorkInFlight(),
    customerId,
    repositoryId,
    bareRepositoryId: bare,
    async shown(customer) {
      const res = await request(h.app)
        .get('/api/in-flight')
        .query({ customerId: customer })
        .set(auth);
      return ok(res, 200) as unknown as InFlightView;
    },
    async workItem({ kind, targets = [] }) {
      const res = await request(h.app)
        .post('/api/work-items')
        .set(auth)
        .send({
          clientId,
          customerId,
          kind,
          title: `A ${kind}`,
          description: 'Something',
          projectIds: [projectId],
          functionalAreas: targets.map((functionalAreaId) => ({ repositoryId, functionalAreaId })),
          ...(kind === 'bug' && { expected: 'It works' }),
        });
      const data = ok(res, 201) as { id: string; displayNumber: string };
      return { id: data.id, displayNumber: data.displayNumber };
    },
    async changeRequest({ workItemId, status, declared = [] }) {
      const cr = await seedChangeRequest(h, status === undefined ? {} : { status });
      const row = h.store.changeRequests.get(cr.id);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(cr.id, {
        ...row,
        metadata: {
          ...row.metadata,
          areas: declared.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
        },
      });
      if (workItemId !== undefined) {
        await getWorkItemChangeRequests().link(
          workItemId,
          {
            changeRequestId: cr.id,
            repositoryId: cr.repositoryId,
            covers: [],
            after: [],
            source: MANUAL_SOURCE,
          },
          EVERYONE,
        );
      }
      return { id: cr.id, displayNumber: `CR-${String(cr.number)}` };
    },
    async after(laterId, earlierId, note) {
      const res = await request(h.app)
        .put(`/api/work-items/change-requests/${laterId}/after/${earlierId}`)
        .set(auth)
        .send({ customerId, note: note ?? null });
      ok(res, 200);
    },
    async workItemAfter(laterId, earlierId) {
      const res = await request(h.app)
        .put(`/api/work-items/${laterId}/after/${earlierId}`)
        .set(auth)
        .send({ customerId, note: null });
      ok(res, 200);
    },
    async setStatus(changeRequestId, status) {
      const row = await setCrFixtureStatus(h.store, changeRequestId, status);
      if (status === 'completed') {
        // This scenario declares already-finished work, strictly before either open read.
        h.store.changeRequests.set(changeRequestId, {
          ...row,
          completedAt: new Date(Date.now() - 1000),
        });
        installStoredCrFixture(h.store, changeRequestId);
      }
    },
    changed(changeRequestId, paths) {
      const phaseId = randomUUID();
      h.store.implementationPhases.set(phaseId, {
        id: phaseId,
        changeRequestId,
        phaseNumber: 1,
        phaseName: 'Phase 1',
        status: 'completed',
        description: null,
        commitSha: 'abc',
      });
      h.store.phaseChanges.set(phaseId, {
        phaseId,
        parentSha: 'p',
        sha: 'abc',
        files: paths.map((path) => ({
          path,
          op: 'M',
          additions: 1,
          deletions: 0,
          pipeline: false,
        })),
        diff: '',
        truncated: false,
        createdAt: new Date(),
      });
      installStoredCrFixture(h.store, changeRequestId);
    },
    designed(changeRequestId, areas, files = []) {
      const id = randomUUID();
      const at = new Date();
      h.store.activityRecords.set(id, {
        id,
        changeRequestId,
        phaseId: null,
        activityType: 'detailed_design',
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: {
          activityType: 'detailed_design',
          changeRequestId,
          phaseId: null,
          stepKey: 'default-cr-4--detailed_design/cycle-1',
          parameters: {},
        },
        outputData: {
          areas,
          files: files.map((path) => ({ path, status: 'existing', areas: [] })),
        },
        errorMessage: null,
        correlationId: 'corr-contract',
        deliveredSha: null,
        lastProgressAt: null,
        startedAt: at,
        completedAt: at,
        createdAt: at,
        updatedAt: at,
      });
      installStoredCrFixture(h.store, changeRequestId);
    },
    async otherCustomer() {
      const { customer, repo } = org(h);
      const cr = await seedChangeRequest(h, { repositoryId: repo, status: 'design' });
      return { customerId: customer, changeRequestId: cr.id };
    },
    teardown() {
      resetAllPorts();
    },
  });
});
