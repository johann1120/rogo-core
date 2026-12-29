// The WorkItemReader port CONTRACT (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): a work item as change request intake reads it, for every kind,
// over the work item store under test — the fake in `pnpm check`
// (WorkItemReader.fake.spec.ts), Prisma on the e2e database
// (test/e2e/work-tracking/work-item-reader.contract.e2e.spec.ts).
//
// `similar` asks Ask; the model is a fake scripted per case.

import { randomUUID } from 'node:crypto';
import type { WorkItemKind } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureAsk } from '../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog } from '../../src/models/core/ask/ports/AskLog.port.js';
import { registerModelCompletion } from '../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import { registerOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { Viewer } from '../../src/shared/core/domain/access-scope.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { AttachmentsService } from '../../src/work-tracking/core/attachments/attachments.js';
import { FakeAttachmentStore } from '../../src/work-tracking/core/attachments/ports/__fakes__/FakeAttachmentStore.js';
import { FakeArchiveReader } from '../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import { registerAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { registerWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemReaderService } from '../../src/work-tracking/core/work-items/work-item-reader.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  type ContractOrg,
  contractOrgDirectory,
  type WorkItemPortsHarness,
  workItemInput,
} from './WorkItemPorts.harness.js';

// What each kind reads as: its sections in its form's words, its lines, and
// what its form settled.
const EXPECTED = new Map<
  WorkItemKind,
  {
    prefix: string;
    sections: { label: string; text: string }[];
    doneWhen: string[];
    settled: { name: string; value: string }[];
  }
>([
  [
    'initiative',
    {
      prefix: 'I',
      sections: [
        { label: 'Outcome', text: 'What the initiative is' },
        { label: 'Success measure', text: 'Churn under 2%' },
      ],
      doneWhen: [],
      settled: [],
    },
  ],
  [
    'epic',
    {
      prefix: 'E',
      sections: [
        { label: 'Goal', text: 'What the epic is' },
        { label: 'Out of scope', text: 'Mobile' },
      ],
      doneWhen: ['It works', 'It is fast'],
      settled: [],
    },
  ],
  [
    'request',
    {
      prefix: 'RQ',
      sections: [
        { label: "What's needed", text: 'What the request is' },
        { label: 'Why it matters', text: 'Operators ask for it' },
      ],
      doneWhen: ['It works', 'It is fast'],
      settled: [{ name: 'Type', value: 'Feature' }],
    },
  ],
  [
    'bug',
    {
      prefix: 'B',
      sections: [
        { label: 'What happened', text: 'What the bug is' },
        { label: 'Steps to reproduce', text: '1. Open\n2. Click' },
        { label: 'Environment', text: 'production, v1.4.2' },
        { label: 'Evidence', text: 'corr_abc' },
      ],
      // What should happen is DW1.
      doneWhen: ['It logs in', 'It works', 'It is fast'],
      settled: [{ name: 'Severity', value: 'High' }],
    },
  ],
  [
    'tech_debt',
    {
      prefix: 'TD',
      sections: [
        { label: 'What it is', text: 'What the tech_debt is' },
        { label: 'What it costs', text: 'Every deploy takes an hour' },
        { label: 'Proposed fix', text: 'Cache the build' },
        { label: 'Found in', text: 'CR-12' },
      ],
      doneWhen: ['It works', 'It is fast'],
      settled: [{ name: 'Category', value: 'Operations' }],
    },
  ],
]);

const KINDS: WorkItemKind[] = ['initiative', 'epic', 'request', 'bug', 'tech_debt'];

export function describeWorkItemReaderContract(
  name: string,
  factory: () => Promise<WorkItemPortsHarness>,
): void {
  describe(`WorkItemReader contract — ${name}`, () => {
    let h: WorkItemPortsHarness;
    let used: string[] = [];
    let model: FakeModelCompletion;
    const orgs = contractOrgDirectory();
    const reader = new WorkItemReaderService();

    function org(): ContractOrg {
      const o = orgs.add();
      used.push(o.customerId);
      return o;
    }

    beforeAll(async () => {
      h = await factory();
      registerWorkItemStore(h.store);
      registerOrgDirectory(orgs.directory);
      // Its files (_plans/target-chat-and-attachments.md, 2.5) are read through Attachments.
      registerAttachments(
        new AttachmentsService({
          store: new FakeAttachmentStore(),
          archives: new FakeArchiveReader(),
          retentionHours: 24,
        }),
      );
    });

    beforeEach(() => {
      model = new FakeModelCompletion();
      registerModelCompletion(model);
      registerModelUses(new FakeModelUses());
      registerAskLog(new FakeAskLog());
      configureAsk({ defaultModel: 'fake/model', timeoutMs: 2000, captureContent: false });
    });

    afterEach(async () => {
      await h.reset(used);
      used = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it.each(KINDS)('reads a %s in its own words', async (kind) => {
      const o = org();
      const item = await h.store.create(workItemInput(o, kind), null);
      const expected = EXPECTED.get(kind);
      if (expected === undefined) throw new Error(`no expectation for ${kind}`);
      const read = await reader.get(o.customerId, item.id, EVERYONE);
      expect(read).toMatchObject({
        id: item.id,
        customerId: o.customerId,
        clientId: o.clientId,
        kind,
        displayNumber: `${expected.prefix}-${String(item.number)}`,
        title: `A ${kind}`,
        status: 'todo',
        updatedAt: item.updatedAt.toISOString(),
        sections: expected.sections,
        doneWhen: expected.doneWhen.map((text, index) => ({ id: `DW${String(index + 1)}`, text })),
        settled: expected.settled,
        reporter: 'ops@example.com',
      });
    });

    it('leaves out the text and the settled fields a work item leaves empty', async () => {
      const o = org();
      const request = await h.store.create(
        workItemInput(o, 'request', { why: '  ', requestType: null, acceptanceCriteria: null }),
        null,
      );
      const read = await reader.get(o.customerId, request.id, EVERYONE);
      expect(read?.sections).toEqual([{ label: "What's needed", text: 'What the request is' }]);
      expect(read?.settled).toEqual([]);
      expect(read?.doneWhen).toEqual([]);
      expect(read?.attachments).toEqual([]);
    });

    it('reads the proposed approach apart from the sections, and none when it is blank', async () => {
      const o = org();
      const request = await h.store.create(
        workItemInput(o, 'request', { guidance: '  1. Add the column\n2. Read it  ' }),
        null,
      );
      const read = await reader.get(o.customerId, request.id, EVERYONE);
      expect(read?.guidance).toBe('1. Add the column\n2. Read it');
      expect(read?.sections.map((section) => section.text).join('\n')).not.toContain(
        'Add the column',
      );
      const plain = await h.store.create(workItemInput(o, 'bug'), null);
      expect((await reader.get(o.customerId, plain.id, EVERYONE))?.guidance).toBeNull();
    });

    it("names an Epic's Initiative among what its form settled", async () => {
      const o = org();
      const initiative = await h.store.create(workItemInput(o, 'initiative'), null);
      const epic = await h.store.create(
        workItemInput(o, 'epic', { initiativeId: initiative.id }),
        null,
      );
      expect((await reader.get(o.customerId, epic.id, EVERYONE))?.settled).toEqual([
        { name: 'Initiative', value: `I-${String(initiative.number)} A initiative` },
      ]);
    });

    it("reads the repositories of its product, the customer's others, and its areas in order", async () => {
      const o = org();
      const areas = [
        { repositoryId: o.repoB, functionalAreaId: 'landing' },
        { repositoryId: o.repoA, functionalAreaId: 'orchestration' },
      ];
      const epic = await h.store.create(
        workItemInput(o, 'epic', { projectIds: [o.projectA, o.projectB], functionalAreas: areas }),
        null,
      );
      const read = await reader.get(o.customerId, epic.id, EVERYONE);
      expect(read?.repositories.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
        { id: o.repoB, name: 'rogo-admin', defaultBranch: 'main' },
        { id: o.repoA, name: 'rogo-mvp', defaultBranch: 'develop' },
      ]);
      expect(read?.otherRepositories).toEqual([
        { id: o.repoC, name: 'rogo-landing', projectId: o.projectC },
      ]);
      expect(read?.functionalAreas).toEqual(areas);
    });

    it("reads every repository of its product, its own project's first", async () => {
      const o = org();
      const request = await h.store.create(
        workItemInput(o, 'request', { projectIds: [o.projectB] }),
        null,
      );
      const read = await reader.get(o.customerId, request.id, EVERYONE);
      expect(read?.repositories).toEqual([
        { id: o.repoB, name: 'rogo-admin', defaultBranch: 'main' },
        { id: o.repoA, name: 'rogo-mvp', defaultBranch: 'develop' },
      ]);
      expect(read?.otherRepositories).toEqual([
        { id: o.repoC, name: 'rogo-landing', projectId: o.projectC },
      ]);
    });

    it('reads nothing of another customer, or of a work item that is not there', async () => {
      const o = org();
      const other = org();
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      expect(await reader.get(other.customerId, bug.id, EVERYONE)).toBeNull();
      expect(await reader.get(o.customerId, randomUUID(), EVERYONE)).toBeNull();
      expect(await reader.similar(other.customerId, bug.id, EVERYONE)).toEqual([]);
    });

    it("finds the customer's open work items like it, through Ask", async () => {
      const o = org();
      const bug = await h.store.create(
        workItemInput(o, 'bug', { title: 'Login loops after SSO' }),
        null,
      );
      const twin = await h.store.create(
        workItemInput(o, 'bug', { title: 'SSO login bounces' }),
        null,
      );
      await h.store.create(
        workItemInput(o, 'request', {
          title: 'Closed long ago',
          status: 'canceled',
          cancelReason: 'wont_do',
        }),
        null,
      );
      model.reply(
        JSON.stringify({
          items: [
            { workItem: `B-${String(twin.number)}`, reason: 'The same loop.' },
            { workItem: `B-${String(bug.number)}`, reason: 'Itself: never offered.' },
          ],
        }),
      );
      expect(await reader.similar(o.customerId, bug.id, EVERYONE)).toEqual([
        {
          id: twin.id,
          displayNumber: `B-${String(twin.number)}`,
          title: 'SSO login bounces',
          status: 'todo',
        },
      ]);
      const asked = JSON.stringify(model.requests[0]?.messages);
      expect(asked).toContain('SSO login bounces');
      expect(asked).not.toContain('Closed long ago');
    });

    it('finds none when Ask has no model', async () => {
      const o = org();
      const bug = await h.store.create(workItemInput(o, 'bug'), null);
      await h.store.create(workItemInput(o, 'bug', { title: 'Another' }), null);
      configureAsk({ defaultModel: null, timeoutMs: 2000, captureContent: false });
      expect(await reader.similar(o.customerId, bug.id, EVERYONE)).toEqual([]);
      expect(model.requests).toEqual([]);
    });

    it.each(
      KINDS,
    )('publishes the full %s wire detail with dates and creation identity', async (kind) => {
      const o = org();
      const item = await h.store.create(workItemInput(o, kind), {
        kind: 'person',
        sub: 'auth0|ada',
      });
      const full = await reader.detail(o.customerId, item.id, EVERYONE);
      expect(full).toMatchObject({
        id: item.id,
        kind,
        title: item.title,
        description: item.description,
        createdBy: { kind: 'person', name: 'auth0|ada' },
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
        attachmentIds: [],
      });
      expect(await reader.detail(randomUUID(), item.id, EVERYONE)).toBeNull();
    });
    it('restricts source rows before filters, context, counts, search, and related reads', async () => {
      const o = org();
      const { customerId, projectA, projectB, projectC } = o;
      const owner = await h.store.create(
        workItemInput(o, 'initiative', { title: 'Hidden initiative' }),
        null,
      );
      const epic = await h.store.create(workItemInput(o, 'epic', { initiativeId: owner.id }), null);
      const hidden = await h.store.create(
        workItemInput(o, 'request', { projectIds: [projectB], title: 'Hidden sibling' }),
        null,
      );
      await h.store.create(
        workItemInput(o, 'request', { projectIds: [projectC], title: 'Another product' }),
        null,
      );
      await h.store.create(
        workItemInput(o, 'epic', { projectIds: [projectA, projectB], title: 'Multiple' }),
        null,
      );
      const productId = (await orgs.directory.placeOf('project', projectA))?.productId;
      if (!productId) throw new Error('Expected product');
      {
        const viewer = Viewer.person('person', {
          placesWith: () => [{ kind: 'project', id: projectA }],
        });
        const page = await h.store.list({ customerId, kinds: ['epic'] }, viewer);
        expect(page).toMatchObject({
          rows: [{ id: epic.id, initiativeId: null, context: false }],
          total: 1,
          customerTotal: 1,
        });
        expect(page.counts.kind).toEqual({ epic: 1 });
        expect(page.counts.project).toEqual({ [projectA]: 1 });
        expect(await reader.list(customerId, { limit: 1, projectIds: [projectB] }, viewer)).toEqual(
          [],
        );
        expect(await reader.list(customerId, { limit: 1, q: 'Hidden' }, viewer)).toEqual([]);
        expect(
          await reader.list(customerId, { limit: 1, q: String(hidden.number) }, viewer),
        ).toEqual([]);
        expect(await reader.get(customerId, hidden.id, viewer)).toBeNull();
        expect(await reader.get(customerId, epic.id, viewer)).toMatchObject({
          settled: [],
          otherRepositories: [],
        });
        expect(await reader.detail(customerId, epic.id, viewer)).toMatchObject({
          initiativeId: null,
        });
        expect(await h.store.ownerOf(hidden.id)).toMatchObject({ customerId });
      }
      {
        const viewer = Viewer.person('person', {
          placesWith: () => [{ kind: 'product', id: productId }],
        });
        expect((await h.store.list({ customerId }, viewer)).customerTotal).toBe(2);
        expect(
          await reader.list(customerId, { limit: 5, projectIds: [projectB] }, viewer),
        ).toMatchObject([{ id: hidden.id }]);
      }
      {
        const viewer = Viewer.person('person', {
          placesWith: () => [{ kind: 'customer', id: customerId }],
        });
        expect((await h.store.list({ customerId }, viewer)).customerTotal).toBe(5);
        expect(await reader.detail(customerId, epic.id, viewer)).toMatchObject({
          initiativeId: owner.id,
        });
      }
      {
        const viewer = Viewer.person('person', { placesWith: () => [] });
        expect(await h.store.list({ customerId }, viewer)).toMatchObject({
          rows: [],
          total: 0,
          customerTotal: 0,
        });
      }
    });
    it('fails closed when a work item no longer resolves to its own customer', async () => {
      const o = org();
      const other = org();
      const stale = await h.store.create(
        workItemInput(o, 'request', { projectIds: [other.projectA] }),
        null,
      );
      {
        const viewer = Viewer.person('person', {
          placesWith: () => [
            { kind: 'customer', id: o.customerId },
            { kind: 'customer', id: other.customerId },
          ],
        });
        expect(await reader.list(o.customerId, { limit: 10 }, viewer)).toEqual([]);
        expect(await reader.get(o.customerId, stale.id, viewer)).toBeNull();
        expect(await reader.get(other.customerId, stale.id, viewer)).toBeNull();
      }
    });

    it('reads a creation timestamp and the operation before a proposal is linked', async () => {
      const o = org();
      const opId = `proposal:${randomUUID()}`;
      const row = await h.store.create(workItemInput(o, 'request'), null, undefined, {
        opId,
        payloadDigest: 'a'.repeat(64),
      });
      expect(await reader.detail(o.customerId, row.id, EVERYONE)).not.toHaveProperty('opId');
      expect(
        await reader.detail(o.customerId, row.id, EVERYONE, { includeCreationOperation: true }),
      ).toMatchObject({ opId });
      expect(
        await reader.detail(org().customerId, row.id, EVERYONE, { includeCreationOperation: true }),
      ).toBeNull();
      expect(
        await reader.list(o.customerId, { limit: 1, createdSince: row.createdAt }, EVERYONE),
      ).toMatchObject([{ id: row.id, createdAt: row.createdAt.toISOString() }]);
      expect(
        await reader.list(
          o.customerId,
          {
            limit: 1,
            createdSince: new Date(row.createdAt.getTime() + 1),
          },
          EVERYONE,
        ),
      ).toEqual([]);
    });

    it('filters project and excluded work item ids before the page limit, and names summary projects', async () => {
      const o = org();
      const keep = await h.store.create(
        workItemInput(o, 'request', { title: 'Keep this older item' }),
        null,
      );
      const exclude = await h.store.create(
        workItemInput(o, 'request', { title: 'Excluded newer item' }),
        null,
      );
      await h.store.create(workItemInput(o, 'request', { projectIds: [o.projectC] }), null);
      const rows = await reader.list(
        o.customerId,
        {
          projectIds: [o.projectA],
          notIn: [exclude.id],
          limit: 1,
        },
        EVERYONE,
      );
      expect(rows.map((row) => row.id)).toEqual([keep.id]);
      expect(rows[0]?.projects).toEqual([{ id: o.projectA, name: 'rogo-mvp' }]);
    });
    it('filters work items that already have change requests before applying the limit', async () => {
      const o = org();
      const keep = await h.store.create(workItemInput(o, 'request'), null);
      const linked = await h.store.create(workItemInput(o, 'request'), null);
      await h.store.link(
        linked.id,
        {
          changeRequestId: randomUUID(),
          repositoryId: o.repoA,
          covers: [],
          after: [],
          source: { feature: 'manual', id: null },
        },
        EVERYONE,
      );
      const rows = await reader.list(
        o.customerId,
        { withoutChangeRequests: true, limit: 1 },
        EVERYONE,
      );
      expect(rows.map((row) => row.id)).toEqual([keep.id]);
    });
    it('pages with a stable cursor without repeats and omits hierarchy-only context before the cap', async () => {
      const o = org();
      const initiative = await h.store.create(workItemInput(o, 'initiative'), null);
      const epic = await h.store.create(
        workItemInput(o, 'epic', { initiativeId: initiative.id }),
        null,
      );
      const first = await reader.list(o.customerId, { kinds: ['epic'], limit: 1 }, EVERYONE);
      expect(first.map((row) => row.id)).toEqual([epic.id]);
      const one = await h.store.create(workItemInput(o, 'request'), null),
        two = await h.store.create(workItemInput(o, 'request'), null),
        three = await h.store.create(workItemInput(o, 'request'), null);
      const page = await reader.list(o.customerId, { kinds: ['request'], limit: 2 }, EVERYONE);
      expect(page.map((row) => row.id)).toEqual([three.id, two.id]);
      const next = await reader.list(
        o.customerId,
        {
          kinds: ['request'],
          limit: 2,
          cursor: two.id,
        },
        EVERYONE,
      );
      expect(next.map((row) => row.id)).toEqual([one.id]);
      expect(await reader.list(o.customerId, { limit: 2, cursor: randomUUID() }, EVERYONE)).toEqual(
        [],
      );
    });
  });
}
