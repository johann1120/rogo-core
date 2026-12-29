import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getIntakeActions } from '../../../src/change-requests/core/ports/IntakeActions.port.js';
import { getOrgDirectory } from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { getAreaStore } from '../../../src/product/core/ports/AreaStore.port.js';
import { getFeatureLinkStore } from '../../../src/product/core/ports/FeatureLinkStore.port.js';
import { getProductReceipts } from '../../../src/product/core/ports/ProductReceipts.port.js';
import {
  getProductWorkService,
  ProductWorkService,
} from '../../../src/product/core/work/ProductWorkService.js';
import { getAttachmentAccess } from '../../../src/work-tracking/core/ports/AttachmentAccess.port.js';
import { getAttachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';
import { getWorkItemCreator } from '../../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { getWorkItemEdits } from '../../../src/work-tracking/core/ports/WorkItemEdits.port.js';
import { getWorkItemOrders } from '../../../src/work-tracking/core/ports/WorkItemOrders.port.js';
import { getWorkItemReader } from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { RequestCancellationService } from '../../../src/work-tracking/core/work-items/request-cancellation.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
async function input() {
  const feature = await h.product.areas.create({
    customerId: TEST_IDS.customerId,
    productId: TEST_IDS.productId,
    title: 'Area',
    opId: randomUUID(),
    by: 'ada',
  });
  return {
    customerId: TEST_IDS.customerId,
    productId: TEST_IDS.productId,
    projectId: TEST_IDS.projectId,
    areaIds: [feature.id],
    opId: randomUUID(),
    by: { kind: 'person' as const, sub: 'ada' },
    draft: {
      kind: 'request' as const,
      status: 'todo' as const,
      customerId: TEST_IDS.customerId,
      clientId: TEST_IDS.clientId,
      projectIds: [TEST_IDS.projectId],
      title: 'Build a part',
      description: 'A request',
      functionalAreas: [],
    },
    keepAttachmentIds: [],
  };
}
async function once() {
  return getWorkItemReader().list(TEST_IDS.customerId, { limit: 100 }, EVERYONE);
}
describe('ProductWorkService preserved recovery', () => {
  it('recovers a lost create reply after commit, keeping the orphan visible and avoiding another work item', async () => {
    const args = await input();
    const creator = getWorkItemCreator();
    const original = creator.create.bind(creator);
    let lose = true;
    vi.spyOn(creator, 'create').mockImplementation(async (...values) => {
      const result = await original(...values);
      if (lose) {
        lose = false;
        throw new Error('reply lost');
      }
      return result;
    });
    await expect(getProductWorkService().create(args, EVERYONE)).rejects.toThrow('reply lost');
    const orphan = (await once())[0];
    expect(orphan).toBeDefined();
    expect(await h.product.links.getAreas(args.customerId, orphan?.id ?? '')).toBeNull();
    const result = await getProductWorkService().create(args, EVERYONE);
    expect(result.id).toBe(orphan?.id);
    expect(await once()).toHaveLength(1);
  });
  it.each([
    'link',
    'attachments',
    'detail',
    'intake',
  ] as const)('retries after %s failure without duplicating prior committed steps', async (stage) => {
    const args = await input();
    if (stage === 'link')
      vi.spyOn(getFeatureLinkStore(), 'replaceAreas').mockRejectedValueOnce(
        new Error('interrupted'),
      );
    if (stage === 'attachments')
      vi.spyOn(getAttachments(), 'link').mockRejectedValueOnce(new Error('interrupted'));
    if (stage === 'detail')
      vi.spyOn(getWorkItemReader(), 'detail').mockRejectedValueOnce(new Error('interrupted'));
    if (stage === 'intake')
      vi.spyOn(getIntakeActions(), 'start').mockRejectedValueOnce(new Error('interrupted'));
    await expect(getProductWorkService().create(args, EVERYONE)).rejects.toThrow('interrupted');
    expect(await once()).toHaveLength(1);
    const result = await getProductWorkService().create(args, EVERYONE);
    expect(await once()).toHaveLength(1);
    expect((await h.product.links.getAreas(args.customerId, result.id))?.areaIds).toEqual(
      args.areaIds,
    );
    expect(await getIntakeActions().latestFor(args.customerId, result.id)).not.toBeNull();
  });
  it('a new service after restart resumes from receipts, and concurrent retry creates once', async () => {
    const args = await input();
    const [a, b] = await Promise.all([
      getProductWorkService().create(args, EVERYONE),
      getProductWorkService().create(args, EVERYONE),
    ]);
    expect(a.id).toBe(b.id);
    expect(await once()).toHaveLength(1);
    const restarted = new ProductWorkService({
      edits: getWorkItemEdits,
      cancellation: new RequestCancellationService(),
      orders: getWorkItemOrders,
      org: getOrgDirectory(),
      areas: getAreaStore(),
      links: getFeatureLinkStore(),
      receipts: getProductReceipts(),
      creator: getWorkItemCreator,
      reader: getWorkItemReader(),
      attachments: getAttachments(),
      access: getAttachmentAccess,
      intake: getIntakeActions,
      logger: { warn: vi.fn() },
    });
    expect((await restarted.create(args, EVERYONE)).id).toBe(a.id);
    await expect(
      getProductWorkService().create(
        { ...args, draft: { ...args.draft, title: 'Other meaning' } },
        EVERYONE,
      ),
    ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
  });
});
