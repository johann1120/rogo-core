// Make it an Epic (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): each kind's own text moved into the description under its
// heading, the "Done when" ids kept, the number kept, projects added; refused
// with a change request, for a closed work item and for a kind that is not
// made one. The ordinary update still refuses a kind change.

import { randomUUID } from 'node:crypto';

import { type WorkItemInput, workItemInputSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  registerWorkSignal,
  resetWorkSignal,
} from '../../../src/dispatch/core/ports/WorkSignal.port.js';
import {
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { person } from '../../../src/shared/core/domain/actor.js';
import { FakeChangeRequestGateway } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeWorkSignal } from '../../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import {
  convertToEpic,
  epicConversionOf,
} from '../../../src/work-tracking/core/work-items/convert-to-epic.js';
import { doneWhenLines } from '../../../src/work-tracking/core/work-items/done-when.js';
import {
  CannotConvertError,
  HasChangeRequestsError,
  WorkItemProblemsError,
} from '../../../src/work-tracking/core/work-items/errors.js';
import { MANUAL_SOURCE } from '../../../src/work-tracking/core/work-items/links.js';
import { FakeWorkItemStore } from '../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import type { WorkItem } from '../../../src/work-tracking/core/work-items/types.js';
import { updateWorkItem } from '../../../src/work-tracking/core/work-items/work-item-service.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const byText = (a: string, b: string): number => a.localeCompare(b);

const CLIENT = randomUUID();
const CUSTOMER = randomUUID();
const PRODUCT = randomUUID();
const P1 = randomUUID();
const P2 = randomUUID();
const R1 = randomUUID();
const R2 = randomUUID();

function input(overrides: Record<string, unknown>): WorkItemInput {
  return workItemInputSchema.parse({
    clientId: CLIENT,
    customerId: CUSTOMER,
    title: 'Reopen a closed change request',
    description: 'Let an operator reopen one.',
    projectIds: [P1],
    ...overrides,
  });
}

describe('Make it an Epic', () => {
  let store: FakeWorkItemStore;
  let gateway: FakeChangeRequestGateway;

  beforeEach(() => {
    store = new FakeWorkItemStore();
    registerWorkItemStore(store);
    registerOrgDirectory(
      new FakeOrgDirectory({
        clients: [{ id: CLIENT, name: 'Shyfox' }],
        customers: [{ id: CUSTOMER, clientId: CLIENT, name: 'Rogo' }],
        products: [
          {
            id: PRODUCT,
            customerId: CUSTOMER,
            name: 'Rogo',
            projects: [
              { id: P1, productId: PRODUCT, name: 'rogo-mvp' },
              { id: P2, productId: PRODUCT, name: 'rogo-admin' },
            ],
          },
        ],
        repositories: [
          { id: R1, projectId: P1, name: 'rogo-mvp', defaultBranch: 'develop' },
          { id: R2, projectId: P2, name: 'rogo-admin', defaultBranch: 'main' },
        ],
      }),
    );
    gateway = new FakeChangeRequestGateway();
    registerChangeRequestGateway(gateway);
    registerWorkSignal(new FakeWorkSignal());
  });

  afterEach(() => {
    resetWorkItemStore();
    resetOrgDirectory();
    resetChangeRequestGateway();
    resetWorkSignal();
  });

  const create = (overrides: Record<string, unknown>): Promise<WorkItem> =>
    store.create(input(overrides), person('ops@example.com'));

  describe('epicConversionOf', () => {
    it("moves a Request's why it matters under its heading", async () => {
      const request = await create({
        kind: 'request',
        why: 'Operators ask for it weekly.',
        acceptanceCriteria: 'It reopens\nIts history stays',
      });
      expect(epicConversionOf(request, [])).toEqual({
        description:
          'Let an operator reopen one.\n\n## Why it matters\n\nOperators ask for it weekly.',
        acceptanceCriteria: 'It reopens\nIts history stays',
        projectIds: [P1],
      });
    });

    it('moves the proposed approach after the kind’s own text: an Epic takes none', async () => {
      const request = await create({
        kind: 'request',
        why: 'Operators ask for it weekly.',
        guidance: '1. Add the button\n2. Keep the history',
      });
      expect(epicConversionOf(request, []).description).toBe(
        'Let an operator reopen one.\n\n## Why it matters\n\nOperators ask for it weekly.\n\n## Proposed approach — strong default, not binding\n\n1. Add the button\n2. Keep the history',
      );
      const epic = await convertToEpic(CUSTOMER, request.id, [], request.updatedAt, EVERYONE);
      expect(epic.guidance).toBeNull();
      expect(epic.description).toContain('## Proposed approach');
    });

    it("moves a Bug's steps, environment and evidence; What should happen becomes DW1", async () => {
      const bug = await create({
        kind: 'bug',
        description: 'The worker restart drops facts.',
        expected: 'Every fact reaches the audit record.',
        steps: '1. Start a CR\n2. Restart the worker',
        environment: 'production, v1.4.2',
        evidence: 'corr_abc',
        acceptanceCriteria: 'No fact is lost',
      });
      const change = epicConversionOf(bug, [P2]);
      expect(change.description).toBe(
        [
          'The worker restart drops facts.',
          '## Steps to reproduce\n\n1. Start a CR\n2. Restart the worker',
          '## Environment\n\nproduction, v1.4.2',
          '## Evidence\n\ncorr_abc',
        ].join('\n\n'),
      );
      expect(change.acceptanceCriteria).toBe(
        'Every fact reaches the audit record.\nNo fact is lost',
      );
      expect(change.projectIds.toSorted(byText)).toEqual([P1, P2].toSorted(byText));
    });

    it("moves Tech debt's cost, proposed fix and found in, and leaves out what is empty", async () => {
      const debt = await create({
        kind: 'tech_debt',
        description: 'Sessions read the CR in 40 places.',
        cost: 'Every change touches them all.',
        foundIn: 'CR-12',
      });
      expect(epicConversionOf(debt, []).description).toBe(
        [
          'Sessions read the CR in 40 places.',
          '## What it costs\n\nEvery change touches them all.',
          '## Found in\n\nCR-12',
        ].join('\n\n'),
      );
      expect(epicConversionOf(debt, []).acceptanceCriteria).toBeNull();
    });
  });

  describe('convertToEpic', () => {
    it('keeps the number and every DW id, adds the projects, and drops the old kind', async () => {
      await create({ kind: 'request' });
      const bug = await create({
        kind: 'bug',
        expected: 'It logs in',
        steps: 'Open it',
        acceptanceCriteria: 'It is fast',
      });
      const before = doneWhenLines(bug);
      const epic = await convertToEpic(CUSTOMER, bug.id, [P2], bug.updatedAt, EVERYONE);
      expect(epic).toMatchObject({ id: bug.id, kind: 'epic', number: 2, outOfScope: null });
      expect(epic.projectIds.toSorted(byText)).toEqual([P1, P2].toSorted(byText));
      expect(doneWhenLines(epic)).toEqual(before);
      expect('expected' in epic).toBe(false);
      expect(epic.description).toContain('## Steps to reproduce\n\nOpen it');
    });

    it('refuses a work item with a change request, naming it', async () => {
      const request = await create({ kind: 'request' });
      const cr = gateway.seed({ repositoryId: R1, title: 'Reopen', status: 'design' });
      await store.link(
        request.id,
        {
          changeRequestId: cr.id,
          repositoryId: R1,
          covers: [],
          after: [],
          source: MANUAL_SOURCE,
        },
        EVERYONE,
      );
      const moved = await store.findById(CUSTOMER, request.id, EVERYONE);
      if (moved === null) throw new Error('the request is there');
      const refused = convertToEpic(CUSTOMER, request.id, [], moved.updatedAt, EVERYONE);
      await expect(refused).rejects.toBeInstanceOf(HasChangeRequestsError);
      await expect(refused).rejects.toMatchObject({ changeRequests: [{ id: cr.id }] });
      expect((await store.findById(CUSTOMER, request.id, EVERYONE))?.kind).toBe('request');
    });

    it('does not count a link whose change request no longer exists', async () => {
      const request = await create({ kind: 'request' });
      const gone = randomUUID();
      await store.link(
        request.id,
        {
          changeRequestId: gone,
          repositoryId: R1,
          covers: [],
          after: [],
          source: MANUAL_SOURCE,
        },
        EVERYONE,
      );
      const moved = await store.findById(CUSTOMER, request.id, EVERYONE);
      if (moved === null) throw new Error('the request is there');
      const epic = await convertToEpic(CUSTOMER, request.id, [], moved.updatedAt, EVERYONE);
      expect(epic.kind).toBe('epic');
      expect(await store.linksOf([request.id], EVERYONE)).toEqual([]);
    });

    it('refuses an Epic, an Initiative, and a closed work item', async () => {
      const epic = await create({ kind: 'epic' });
      const initiative = await create({ kind: 'initiative', projectIds: [] });
      const done = await create({ kind: 'bug', expected: 'x', status: 'done' });
      await expect(convertToEpic(CUSTOMER, epic.id, [], epic.updatedAt, EVERYONE)).rejects.toThrow(
        'It is an Epic already.',
      );
      await expect(
        convertToEpic(CUSTOMER, initiative.id, [], initiative.updatedAt, EVERYONE),
      ).rejects.toThrow('An Initiative is not made an Epic.');
      await expect(
        convertToEpic(CUSTOMER, done.id, [], done.updatedAt, EVERYONE),
      ).rejects.toBeInstanceOf(CannotConvertError);
    });

    it("refuses to add a project that is not the customer's", async () => {
      const request = await create({ kind: 'request' });
      await expect(
        convertToEpic(CUSTOMER, request.id, [randomUUID()], request.updatedAt, EVERYONE),
      ).rejects.toBeInstanceOf(WorkItemProblemsError);
    });

    it('still refuses a kind change through the ordinary update', async () => {
      const request = await create({ kind: 'request' });
      await expect(
        updateWorkItem(
          request.id,
          input({ kind: 'epic', projectIds: [P1] }),
          request.updatedAt,
          EVERYONE,
        ),
      ).rejects.toMatchObject({
        problems: [{ field: 'kind', message: "A work item's kind does not change." }],
      });
    });
  });
});
