// `plan_file` (_plans/plans-in-rogo-work-units.md, Phase 5) on the real app with every port faked:
// refused without a clean, current check; a filing that creates the new features and their
// descriptions, creates and links each work item with its proposed approach, writes the
// dependencies with their notes, keeps every override, starts no intake and writes `plan.filed`
// once; a repeat that returns the same ids; a failure after each stage then a retry that files no
// duplicate; two identical concurrent calls; a changed plan refused while its earlier items are
// open; and the act through the editor and through a conversation's card, STALE when the context
// moved.

import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { toolsets } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { getAreaService } from '../../src/product/core/areas/AreaService.js';
import { getDescriptionService } from '../../src/product/core/descriptions/DescriptionService.js';
import { getPlanFilingService } from '../../src/product/core/work/PlanFilingService.js';
import { getProductWorkService } from '../../src/product/core/work/ProductWorkService.js';
import type { PlanFileResult } from '../../src/product/core/work/plan-file.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemOrders } from '../../src/work-tracking/core/ports/WorkItemOrders.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { cleanPlanFit, nativePlanFixture } from '../_helpers/native-plan.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const ADA = 'ada@example.com';
const CUSTOMER = TEST_IDS.customerId;
const clean = cleanPlanFit;

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

const file = (checkId: string): Promise<PlanFileResult> =>
  getPlanFilingService().file(CUSTOMER, checkId, ADA, EVERYONE);

const detail = async (id: string) => {
  const item = await getWorkItemReader().detail(CUSTOMER, id, EVERYONE);
  if (item === null) throw new Error(`no work item ${id}`);
  return item;
};

const itemsOf = async () =>
  (await getWorkItemStore().list({ customerId: CUSTOMER, limit: 100 }, EVERYONE)).rows.filter(
    (row) => !row.context,
  );

const areasTitled = async (title: string) =>
  (await getAreaService().list(CUSTOMER, TEST_IDS.productId, EVERYONE)).filter(
    (f) => f.title === title,
  );

const refs = (result: PlanFileResult) =>
  Object.fromEntries(result.workItems.map((w) => [w.ref, w.workItemId]));

function planFileTool() {
  const tool = toolsets()
    .find((set) => set.id === 'product')
    ?.tools.find((t) => t.name === 'plan_file');
  if (tool?.act === undefined) throw new Error('plan_file is not a catalog act');
  return tool.act;
}

const existing = async () =>
  getProductWorkService().createAndLink(
    {
      customerId: CUSTOMER,
      productId: TEST_IDS.productId,
      projectId: TEST_IDS.projectId,
      areaIds: [],
      opId: 'an-existing-request',
      by: { kind: 'person', sub: ADA },
      keepAttachmentIds: [],
      draft: {
        kind: 'request',
        clientId: TEST_IDS.clientId,
        customerId: CUSTOMER,
        projectIds: [TEST_IDS.projectId],
        title: 'Exports please',
        description: 'We need exports.',
        reporter: 'Grace',
        status: 'todo',
        functionalAreas: [],
      },
    },
    EVERYONE,
  );
const naming = (text: string, number: string) =>
  text.replace('Kind: request', `Kind: request\nExisting: ${number}`);

describe('plan_file', () => {
  let h: TestHarness;
  let billing: string;
  let planText: string;
  const clients: Client[] = [];

  const check = async (text = planText): Promise<string> => {
    const result = await getPlanFilingService().check(
      {
        customerId: CUSTOMER,
        repositoryId: TEST_IDS.repositoryId,
        planPath: '_plans/invoice-exports.md',
        planText: text,
      },
      EVERYONE,
    );
    if (result.checkId === null) throw new Error(JSON.stringify(result));
    return result.checkId;
  };

  beforeEach(async () => {
    h = buildTestApp();
    const fixture = await nativePlanFixture(h, ADA);
    billing = fixture.billing;
    planText = fixture.text;
  });

  afterEach(async () => {
    for (const mcp of clients.splice(0)) await mcp.close();
    vi.restoreAllMocks();
    resetAllPorts();
  });

  describe('refused (5.1)', () => {
    it('for a check that is not the customer’s, or not there', async () => {
      await expect(file('99999999-9999-4999-8999-999999999999')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('for a check with errors — the fit judge’s misfit stands until overridden', async () => {
      const misfit = clean();
      misfit.newAreas[0] = {
        area: 'A2',
        verdict: 'duplicate_of',
        of: billing,
        reason: 'The existing area covers it.',
      };
      h.product.planJudge.answer(misfit);
      const checkId = await check();
      await expect(file(checkId)).rejects.toMatchObject({ code: 'PLAN_NOT_CLEAN' });
      expect(await itemsOf()).toEqual([]);
    });

    it('for a check whose context moved since: STALE, nothing filed', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      await getAreaService().create({
        customerId: CUSTOMER,
        opId: 'plan-file-audit',
        by: ADA,
        productId: TEST_IDS.productId,
        parentId: billing,
        title: 'Audit trail',
      });
      await expect(file(checkId)).rejects.toMatchObject({ code: 'STALE' });
      expect(await itemsOf()).toEqual([]);
    });
  });

  describe('filing (5.2–5.5)', () => {
    it('creates new areas and work with complete area sets and dependency edges; no intake', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const result = await file(checkId);
      expect(result).toMatchObject({ checkId, again: false });
      expect(result.next).toMatch(/No intake was started/);

      // F1 is the existing feature; F2 is new, with its description.
      const [refund] = await areasTitled('Refund audit');
      if (refund === undefined) throw new Error('F2 was not created');
      expect(result.areas).toEqual([
        { ref: 'A1', areaId: billing, created: false },
        { ref: 'A2', areaId: refund.id, created: true },
      ]);
      expect(
        (await h.product.descriptions.get(CUSTOMER, { kind: 'area', id: refund.id }))?.body,
      ).toBe(
        'Every refund leaves an audit line an auditor can follow. Risk: the audit table grows with refunds.',
      );

      // Each work item, linked to its feature, with its words and its proposed approach.
      const ids = refs(result);
      expect(Object.keys(ids)).toEqual(['W1', 'W3', 'W2']);
      expect(result.workItems.map((w) => w.displayNumber)).toEqual(['RQ-1', 'TD-2', 'B-3']);
      const w1 = await detail(ids['W1'] ?? '');
      expect(w1).toMatchObject({
        kind: 'request',
        title: 'Export invoices as CSV',
        requestType: 'feature',
        why: "Accounting asks for the month's invoices every month.",
        acceptanceCriteria:
          "The export table holds one row per invoice line.\nThe invoice list has an Export button that downloads the month's CSV.",
        projectIds: [TEST_IDS.projectId],
        functionalAreas: [{ repositoryId: TEST_IDS.repositoryId, functionalAreaId: 'invoicing' }],
        status: 'todo',
      });
      expect(w1.guidance).toContain('**P1 — Add the export table** — delivers DW1');
      expect(w1.description).toContain(
        'Filed from the plan `_plans/invoice-exports.md` (phases P1, P2)',
      );
      expect(w1.description).toContain(`check ${checkId}`);
      const w2 = await detail(ids['W2'] ?? '');
      expect(w2).toMatchObject({
        kind: 'bug',
        severity: 'high',
        expected: 'Every refund writes one audit line.',
      });
      expect((await h.product.links.getAreas(CUSTOMER, ids['W1'] ?? ''))?.areaIds).toEqual(
        expect.arrayContaining([billing, refund.id]),
      );
      expect((await h.product.links.getAreas(CUSTOMER, ids['W2'] ?? ''))?.areaIds).toEqual([
        refund.id,
      ]);

      // W2 comes after W1, with the grid's why as its note.
      const edges = await getWorkItemStore().workItemOrder({ later: [ids['W2'] ?? ''] }, EVERYONE);
      expect(edges.map((e) => [e.workItemId, e.afterWorkItemId, e.note])).toEqual([
        [ids['W2'], ids['W1'], 'the audit line names the export batch'],
      ]);
      expect(result.dependencies).toEqual([
        { later: ids['W2'], earlier: ids['W1'], note: 'the audit line names the export batch' },
      ]);

      // No intake started.
      for (const id of Object.values(ids)) {
        expect(await getIntakeActions().latestFor(CUSTOMER, id)).toBeNull();
      }

      // One `plan.filed` line.
      const filed = h.audit.ofType('plan.filed');
      expect(filed).toHaveLength(1);
      expect(filed[0]?.payload).toMatchObject({
        checkId,
        planPath: '_plans/invoice-exports.md',
        repositoryId: TEST_IDS.repositoryId,
        filingId: result.filingId,
        by: ADA,
        overrides: [],
      });
    });

    it('resolves proposed parents before their children regardless of definition order', async () => {
      const answer = clean();
      answer.newAreas.push({ area: 'A3', verdict: 'justified', reason: 'Shared audit context' });
      h.product.planJudge.answer(answer);
      const text = planText
        .replace('Parent: A1', 'Parent: A3')
        .replace(
          '## Work item W1',
          '## Product area A3 — Audit platform\n\nArea: new\nParent: A1\n\n## Work item W1',
        );
      const result = await file(await check(text));
      const parent = result.areas.find((row) => row.ref === 'A3'),
        child = result.areas.find((row) => row.ref === 'A2');
      expect(await getAreaService().get(CUSTOMER, child?.areaId ?? '')).toMatchObject({
        parentId: parent?.areaId,
      });
      expect(result.areas.map((row) => row.ref)).toEqual(['A1', 'A2', 'A3']);
      const w1 = await h.product.links.getAreas(CUSTOMER, refs(result)['W1'] ?? '');
      expect(w1?.areaIds).toHaveLength(2);
    });

    it('blocks work while an enforced new-area publication is pending and resumes the same filing', async () => {
      h.product.planJudge.answer(clean());
      const text = planText.replace(
        'Parent: A1',
        `Parent: none\nNew functional area: ${TEST_IDS.repositoryId} · settlements\nPurpose: Settlement audit and recovery.`,
      );
      const checkId = await check(text);
      h.product.publication.pending = true;
      await expect(file(checkId)).rejects.toMatchObject({ code: 'SYNC_PENDING' });
      expect(await itemsOf()).toEqual([]);
      expect(await h.product.planFilings.unfinished(CUSTOMER)).toHaveLength(1);
      h.product.publication.pending = false;
      const result = await file(checkId);
      const areaId = result.areas.find((row) => row.ref === 'A2')?.areaId;
      expect(
        await h.product.mappings.list({ customerId: CUSTOMER, productId: TEST_IDS.productId }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            areaId,
            repositoryId: TEST_IDS.repositoryId,
            functionalAreaId: 'settlements',
          }),
        ]),
      );
      expect(
        h.product.mapOverrides
          .get(TEST_IDS.repositoryId)
          ?.areas.filter((row) => row.id === 'settlements'),
      ).toHaveLength(1);
      expect(await itemsOf()).toHaveLength(3);
    });

    it('files a ★ new area as its work item’s proposed approach, not as an area the code map lacks', async () => {
      h.product.planJudge.answer(clean());
      const text = planText
        .replace(
          '| P2 | W1 Export invoices as CSV | invoicing |',
          '| P2 | W1 Export invoices as CSV | ★ invoice-exports |',
        )
        .replace('Functional areas: invoicing', 'Functional areas: invoicing, ★ export-formats');
      const checkId = await check(text);
      const result = await file(checkId);
      const w1 = await detail(refs(result)['W1'] ?? '');
      expect(w1.functionalAreas).toEqual([
        { repositoryId: TEST_IDS.repositoryId, functionalAreaId: 'invoicing' },
      ]);
      expect(w1.guidance).toContain(
        '**New functional areas:** `export-formats`, `invoice-exports` — not in the code map yet',
      );
    });

    it('a draft of the later work item waits until the earlier one is done (readiness, unchanged)', async () => {
      h.product.planJudge.answer(clean());
      const result = await file(await check());
      const ids = refs(result);
      const draft = await seedChangeRequest(h, { title: 'Audit each refund' });
      await getWorkItemChangeRequests().link(
        ids['W2'] ?? '',
        {
          changeRequestId: draft.id,
          repositoryId: draft.repositoryId,
          covers: [],
          after: [],
          source: MANUAL_SOURCE,
        },
        EVERYONE,
      );
      const res = await request(h.app)
        .get(`/api/work-items/${ids['W2'] ?? ''}/order?customerId=${CUSTOMER}`)
        .set({ 'x-test-user': ADA });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const w1 = await detail(ids['W1'] ?? '');
      expect(res.body.data.changeRequests[0]?.readiness).toEqual({
        kind: 'waits',
        on: [{ kind: 'work_item', id: w1.id, displayNumber: w1.displayNumber, status: 'todo' }],
      });
    });

    it('keeps each override on what it concerns and in plan.filed', async () => {
      const text = planText.replace(
        '| P3 | W2 Refunds leave no audit line | refunds | W1 — the audit line names the export batch | |',
        '| P3 | W2 Refunds leave no audit line | refunds | W1 — the audit line names the export batch | A2 fit_duplicate_of: refunds need their own context |',
      );
      const misfit = clean();
      misfit.newAreas[0] = {
        area: 'A2',
        verdict: 'duplicate_of',
        of: billing,
        reason: 'The existing area covers it.',
      };
      h.product.planJudge.answer(misfit);
      const checkId = await check(text);
      const result = await file(checkId);
      const refund = result.areas.find((area) => area.ref === 'A2');
      const description = await h.product.descriptions.get(CUSTOMER, {
        kind: 'area',
        id: refund?.areaId ?? '',
      });
      expect(description?.body).toContain(
        'Filed over the fit judge: fit_duplicate_of on A2 — refunds need their own context',
      );
      expect(h.audit.ofType('plan.filed')[0]?.payload).toMatchObject({
        overrides: [
          {
            on: { kind: 'area', ref: 'A2' },
            finding: 'fit_duplicate_of',
            reason: 'refunds need their own context',
          },
        ],
      });
    });
  });

  describe('recoverable (5.6)', () => {
    it('a repeat returns the items already filed and files nothing new', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const first = await file(checkId);
      const again = await file(checkId);
      expect(again).toEqual({ ...first, again: true });
      expect(await itemsOf()).toHaveLength(3);
      expect(await areasTitled('Refund audit')).toHaveLength(1);
      expect(h.audit.ofType('plan.filed')).toHaveLength(1);
    });

    it.each([
      ['the new area', () => vi.spyOn(getAreaService(), 'create')],
      ['its description', () => vi.spyOn(getDescriptionService(), 'write')],
      ['the second work item', () => vi.spyOn(getProductWorkService(), 'createAndLink')],
      ['the edge', () => vi.spyOn(getWorkItemOrders(), 'put')],
      ['the filing record', () => vi.spyOn(h.product.planFilings, 'complete')],
    ] as const)('a failure at %s, then a retry, files no duplicate', async (stage, spy) => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const work = getProductWorkService();
      const createAndLink = work.createAndLink.bind(work);
      const failing = spy();
      if (stage === 'the second work item') {
        let calls = 0;
        vi.spyOn(work, 'createAndLink').mockImplementation(async (input) => {
          calls += 1;
          if (calls === 2) throw new Error('the database is away');
          return createAndLink(input, EVERYONE);
        });
      } else {
        failing.mockRejectedValueOnce(new Error('the database is away'));
      }
      await expect(file(checkId)).rejects.toThrow('the database is away');
      if (stage === 'the second work item') failing.mockRestore();
      const result = await file(checkId);
      expect(result.again).toBe(false);
      expect(await itemsOf()).toHaveLength(3);
      expect(await areasTitled('Refund audit')).toHaveLength(1);
      const ids = refs(result);
      expect(
        await getWorkItemStore().workItemOrder({ later: [ids['W2'] ?? ''] }, EVERYONE),
      ).toHaveLength(1);
      expect(h.audit.ofType('plan.filed')).toHaveLength(1);
    });

    it('refuses changed commands after a creation reservation instead of silently filing a different draft', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const work = getProductWorkService(),
        createAndLink = work.createAndLink.bind(work);
      let calls = 0;
      const refusing = vi.spyOn(work, 'createAndLink').mockImplementation((input) => {
        calls += 1;
        return calls === 2
          ? createAndLink(
              {
                ...input,
                draft: {
                  ...input.draft,
                  functionalAreas: [
                    { repositoryId: TEST_IDS.repositoryId, functionalAreaId: 'not-mapped' },
                  ],
                },
              },
              EVERYONE,
            )
          : createAndLink(input, EVERYONE);
      });
      await expect(file(checkId)).rejects.toThrow('Not in the code map');
      refusing.mockRestore();
      await expect(file(checkId)).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      expect(await itemsOf()).toHaveLength(1);
    });

    it('resumes the reservation’s original check when a newer check has the same content digest', async () => {
      h.product.planJudge.answer(clean());
      const originalCheck = await check();
      const work = getProductWorkService(),
        original = work.createAndLink.bind(work);
      let calls = 0;
      const failing = vi.spyOn(work, 'createAndLink').mockImplementation((input) => {
        calls += 1;
        return calls === 2
          ? Promise.reject(new Error('Interrupted after first work item'))
          : original(input, EVERYONE);
      });
      await expect(file(originalCheck)).rejects.toThrow('Interrupted');
      failing.mockRestore();
      h.product.planJudge.answer(clean());
      const newer = await check();
      expect(newer).not.toBe(originalCheck);
      const result = await file(newer);
      expect(result.checkId).toBe(originalCheck);
      expect(await itemsOf()).toHaveLength(3);
      expect((await detail(refs(result)['W1'] ?? '')).description).toContain(
        `check ${originalCheck}`,
      );
      expect(await areasTitled('Refund audit')).toHaveLength(1);
    });

    it('refuses an execution-scope move during partial filing without moving or duplicating its work', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const work = getProductWorkService(),
        original = work.createAndLink.bind(work);
      let calls = 0;
      const failing = vi.spyOn(work, 'createAndLink').mockImplementation((input) => {
        calls += 1;
        return calls === 2 ? Promise.reject(new Error('Interrupted')) : original(input, EVERYONE);
      });
      await expect(file(checkId)).rejects.toThrow('Interrupted');
      failing.mockRestore();
      const product = h.store.products.get(TEST_IDS.productId),
        project = h.store.projects.get(TEST_IDS.projectId);
      if (product === undefined || project === undefined) throw new Error('Missing org fixture');
      const movedProduct = '00000000-0000-4000-8000-000000000099';
      h.store.products.set(movedProduct, { ...product, id: movedProduct, name: 'Moved product' });
      h.store.projects.set(project.id, { ...project, productId: movedProduct });
      await expect(file(checkId)).rejects.toMatchObject({ code: 'PLAN_CHANGED' });
      const items = await itemsOf();
      expect(items).toHaveLength(1);
      expect(await h.product.links.getAreas(CUSTOMER, items[0]?.id ?? '')).toMatchObject({
        productId: TEST_IDS.productId,
      });
    });

    it('two identical concurrent calls file it once', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const [one, two] = await Promise.all([file(checkId), file(checkId)]);
      expect(refs(one)).toEqual(refs(two));
      expect(await itemsOf()).toHaveLength(3);
      expect(await areasTitled('Refund audit')).toHaveLength(1);
      expect(h.audit.ofType('plan.filed')).toHaveLength(1);
    });

    it('a changed plan is refused while its earlier version’s work items are open, naming them', async () => {
      h.product.planJudge.answer(clean(), clean());
      const first = await file(await check());
      // The plan edited after its filing: F2 is now the feature it made, and a step changed.
      const f2 = first.areas.find((area) => area.ref === 'A2')?.areaId ?? '';
      const changed = planText
        .replace(
          '## Product area A2 — Refund audit\n\nArea: new',
          `## Product area A2 — Refund audit\n\nArea: ${f2}`,
        )
        .replace('2. Stream the CSV.', '2. Stream the CSV, by month.');
      const answer = clean();
      answer.newAreas = [];
      h.product.planJudge.answer(answer, answer);
      const checkId = await check(changed);
      const refused = await file(checkId).catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: 'PLAN_CHANGED' });
      const numbers = await Promise.all(
        first.workItems.map(async (w) => (await detail(w.workItemId)).displayNumber),
      );
      for (const number of numbers) expect((refused as Error).message).toContain(number);
      // Closed, the earlier items no longer hold it.
      for (const w of first.workItems) {
        const item = await detail(w.workItemId);
        await getWorkItemStore().setStatus(
          CUSTOMER,
          w.workItemId,
          { status: 'canceled', cancelReason: 'wont_do', duplicateOfId: null },
          new Date(item.updatedAt),
        );
      }
      // Its context moved (its open work items closed): check again, then file.
      const fresh = await check(changed);
      expect(fresh).not.toBe(checkId);
      const second = await file(fresh);
      expect(second.again).toBe(false);
      expect(second.workItems).toHaveLength(3);
    });
  });

  describe('into a work item that already exists', () => {
    it('replaces its text and areas, keeps the rest, and creates only the others', async () => {
      const item = await existing();
      h.product.planJudge.answer(clean());
      const checkId = await check(naming(planText, item.displayNumber));
      const summary = await getPlanFilingService().filingSummary(CUSTOMER, checkId, EVERYONE);
      expect(summary).toMatchObject({
        workItems: 2,
        updatedWorkItems: [{ displayNumber: item.displayNumber, title: 'Exports please' }],
      });
      const result = await file(checkId);
      expect(result.workItems.map((w) => [w.ref, w.created])).toEqual([
        ['W1', false],
        ['W3', true],
        ['W2', true],
      ]);
      expect(refs(result)['W1']).toBe(item.id);
      expect(await itemsOf()).toHaveLength(3);
      const updated = await detail(item.id);
      expect(updated).toMatchObject({
        displayNumber: item.displayNumber,
        title: 'Export invoices as CSV',
        reporter: 'Grace',
        status: 'todo',
        requestType: 'feature',
      });
      expect(updated.guidance).toContain('**P1 — Add the export table**');
      expect((await h.product.links.getAreas(CUSTOMER, item.id))?.areaIds).toHaveLength(2);
      expect(await getIntakeActions().latestFor(CUSTOMER, item.id)).toBeNull();
      expect(await file(checkId)).toEqual({ ...result, again: true });
    });

    it('gives a request made on the site the plan’s title and text there too', async () => {
      const item = await existing();
      const link = await h.product.links.getAreas(CUSTOMER, item.id);
      await h.product.links.replaceAreas({
        customerId: CUSTOMER,
        productId: TEST_IDS.productId,
        projectId: TEST_IDS.projectId,
        workItemId: item.id,
        areaIds: [],
        opId: 'site-words',
        by: ADA,
        baseVersion: link?.version ?? 0,
        request: { id: item.id, title: 'Exports please', text: 'We need exports.' },
      });
      h.product.planJudge.answer(clean());
      await file(await check(naming(planText, item.displayNumber)));
      expect(await h.product.links.getAreas(CUSTOMER, item.id)).toMatchObject({
        requestTitle: 'Export invoices as CSV',
        requestText: expect.stringContaining('one CSV file'),
      });
    });

    it('a failure after the update, then a retry, keeps one work item', async () => {
      const item = await existing();
      h.product.planJudge.answer(clean());
      const checkId = await check(naming(planText, item.displayNumber));
      vi.spyOn(getWorkItemOrders(), 'put').mockRejectedValueOnce(new Error('away'));
      await expect(file(checkId)).rejects.toThrow('away');
      const version = (await detail(item.id)).updatedAt;
      await file(checkId);
      expect((await detail(item.id)).updatedAt).toBe(version);
      expect(await itemsOf()).toHaveLength(3);
    });

    it('refuses one edited since the check, and one with a change request under way', async () => {
      const item = await existing();
      h.product.planJudge.answer(clean());
      const checkId = await check(naming(planText, item.displayNumber));
      const draft = await seedChangeRequest(h, { title: 'Exports' });
      await getWorkItemChangeRequests().link(
        item.id,
        {
          changeRequestId: draft.id,
          repositoryId: draft.repositoryId,
          covers: [],
          after: [],
          source: MANUAL_SOURCE,
        },
        EVERYONE,
      );
      await expect(file(checkId)).rejects.toMatchObject({ code: 'STALE' });
      await expect(check(naming(planText, item.displayNumber))).rejects.toThrow('existing_item');
      expect((await detail(item.id)).title).toBe('Exports please');
    });

    it('files a changed plan again into the items it filed before', async () => {
      h.product.planJudge.answer(clean());
      const first = await file(await check());
      const area = first.areas.find((row) => row.ref === 'A2')?.areaId ?? '';
      const number = (ref: string) =>
        first.workItems.find((w) => w.ref === ref)?.displayNumber ?? '';
      const again = planText
        .replace('Area: new', `Area: ${area}`)
        .replace('2. Stream the CSV.', '2. Stream the CSV, by month.')
        .replace('Kind: request', `Kind: request\nExisting: ${number('W1')}`)
        .replace('Kind: bug', `Kind: bug\nExisting: ${number('W2')}`)
        .replace('Kind: tech_debt', `Kind: tech_debt\nExisting: ${number('W3')}`);
      h.product.planJudge.answer({ ...clean(), newAreas: [] });
      const second = await file(await check(again));
      expect(refs(second)).toEqual(refs(first));
      expect(await itemsOf()).toHaveLength(3);
      expect((await detail(refs(first)['W1'] ?? '')).guidance).toContain('by month');
    });
  });

  describe('the act (5.7)', () => {
    async function connect(): Promise<Client> {
      if (!h.app.listening) await once(h.app, 'listening');
      const { port } = h.app.address() as AddressInfo;
      const mcp = new Client({ name: 'spec', version: '0' });
      const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${String(port)}/api/agent-tools/mcp`),
        { requestInit: { headers: { 'x-test-user': ADA, 'x-rogo-client': 'claude_code' } } },
      );
      await mcp.connect(transport as unknown as Parameters<Client['connect']>[0]);
      clients.push(mcp);
      return mcp;
    }

    it('runs in the person’s editor after their client asked, as the person', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const mcp = await connect();
      const result = (await mcp.callTool({
        name: 'plan_file',
        arguments: { customerId: CUSTOMER, checkId },
      })) as ToolResult;
      expect(result.isError, JSON.stringify(result)).toBeFalsy();
      const filed = json(result) as unknown as PlanFileResult;
      expect(filed.workItems).toHaveLength(3);
      const w1 = await detail(refs(filed)['W1'] ?? '');
      expect(w1.createdBy).toMatchObject({ kind: 'person' });
    });

    const conversationCaller = {
      kind: 'person_via_model' as const,
      way: 'conversation' as const,
      sub: ADA,
      conversationId: '00000000-0000-4000-8000-0000000000c1',
      model: 'fake-model',
      customerId: CUSTOMER,
    };

    it('files one card in a conversation, named by its counts, approved into a filing', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const card = (await planFileTool().request(
        conversationCaller,
        {
          customerId: CUSTOMER,
          checkId,
        },
        EVERYONE,
      )) as { status: string; requestId: string; summary: string };
      expect(card.status).toBe('needs_approval');
      expect(card.summary).toContain(
        'File plan Invoice exports and refund audit: 3 new work items, 1 new product area, 1 dependency.',
      );
      const res = await request(h.app)
        .post(`/api/agent-approvals/${card.requestId}/approve`)
        .set({ 'x-test-user': ADA });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ request: { status: 'approved' } });
      expect(await itemsOf()).toHaveLength(3);
    });

    it('refuses the card STALE when a feature changed between the card and the approval', async () => {
      h.product.planJudge.answer(clean());
      const checkId = await check();
      const card = (await planFileTool().request(
        conversationCaller,
        {
          customerId: CUSTOMER,
          checkId,
        },
        EVERYONE,
      )) as { requestId: string };
      await getAreaService().create({
        customerId: CUSTOMER,
        opId: 'plan-file-late-feature',
        by: ADA,
        productId: TEST_IDS.productId,
        parentId: billing,
        title: 'Audit trail',
      });
      const res = await request(h.app)
        .post(`/api/agent-approvals/${card.requestId}/approve`)
        .set({ 'x-test-user': ADA });
      expect(res.body.data).toMatchObject({
        request: { status: 'failed', result: { code: 'stale' } },
      });
      expect(await itemsOf()).toEqual([]);
    });
  });
});
