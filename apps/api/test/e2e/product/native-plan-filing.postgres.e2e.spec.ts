// Disposable-database acceptance proof; not part of the fixed smoke set.

import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { getIntakeActions } from '../../../src/change-requests/core/ports/IntakeActions.port.js';
import { getInFlightItems } from '../../../src/dispatch/core/ports/InFlightItems.port.js';
import { getOrgDirectory } from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { getSettingOverrides } from '../../../src/platform/core/ports/SettingOverrides.port.js';
import { AreaService } from '../../../src/product/core/areas/AreaService.js';
import { AreaSynchronizationService } from '../../../src/product/core/areas/AreaSynchronizationService.js';
import { DescriptionService } from '../../../src/product/core/descriptions/DescriptionService.js';
import { ProductReadService } from '../../../src/product/core/subjects/ProductReadService.js';
import { subjectKinds } from '../../../src/product/core/subjects/SubjectKinds.js';
import { SubjectService } from '../../../src/product/core/subjects/SubjectService.js';
import { PlanFilingService } from '../../../src/product/core/work/PlanFilingService.js';
import { ProductWorkService } from '../../../src/product/core/work/ProductWorkService.js';
import { PlanContextReader } from '../../../src/product/core/work/plan-context.js';
import { PlanFiler } from '../../../src/product/core/work/plan-file.js';
import { PlanFiles } from '../../../src/product/core/work/plan-files.js';
import { PrismaAreaMappings } from '../../../src/product/infrastructure/data/prisma/PrismaAreaMappings.js';
import { PrismaAreaStore } from '../../../src/product/infrastructure/data/prisma/PrismaAreaStore.js';
import { PrismaAreaSynchronizationStore } from '../../../src/product/infrastructure/data/prisma/PrismaAreaSynchronizationStore.js';
import { PrismaDescriptionStore } from '../../../src/product/infrastructure/data/prisma/PrismaDescriptionStore.js';
import { PrismaFeatureLinkStore } from '../../../src/product/infrastructure/data/prisma/PrismaFeatureLinkStore.js';
import { PrismaIdeaStore } from '../../../src/product/infrastructure/data/prisma/PrismaIdeaStore.js';
import { PrismaNoteStore } from '../../../src/product/infrastructure/data/prisma/PrismaNoteStore.js';
import { PrismaPlanCheckStore } from '../../../src/product/infrastructure/data/prisma/PrismaPlanCheckStore.js';
import { PrismaPlanFilingStore } from '../../../src/product/infrastructure/data/prisma/PrismaPlanFilingStore.js';
import { PrismaProductReceipts } from '../../../src/product/infrastructure/data/prisma/PrismaProductReceipts.js';
import { getAttachmentAccess } from '../../../src/work-tracking/core/ports/AttachmentAccess.port.js';
import { getAttachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';
import { getRepositoryFunctionalAreas } from '../../../src/work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import { getWorkItemCreator } from '../../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { getWorkItemEdits } from '../../../src/work-tracking/core/ports/WorkItemEdits.port.js';
import { getWorkItemOrders } from '../../../src/work-tracking/core/ports/WorkItemOrders.port.js';
import { getWorkItemReader } from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { RequestCancellationService } from '../../../src/work-tracking/core/work-items/request-cancellation.js';
import { cleanPlanFit, nativePlanFixture } from '../../_helpers/native-plan.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../../integration/_setup.js';

it('checks and files multi-area work on PostgreSQL, recovering a lost reply without duplicate work or intake', async () => {
  const connectionString = process.env['E2E_DATABASE_URL'];
  if (
    connectionString === undefined ||
    new URL(connectionString).pathname !== '/rogo_area_plan_20261126'
  )
    throw new Error('This acceptance proof requires the named disposable database');
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const h = buildTestApp();
  const { customerId, productId, projectId, repositoryId } = TEST_IDS;
  const where = { customerId };
  let ownsScope = false;
  try {
    expect(await db.productArea.count({ where })).toBe(0);
    expect(await db.productPlanFiling.count({ where })).toBe(0);
    ownsScope = true;
    const fixture = await nativePlanFixture(h);
    const org = getOrgDirectory(),
      reader = getWorkItemReader(),
      attachments = getAttachments();
    const areas = new PrismaAreaStore(db),
      mappings = new PrismaAreaMappings(db),
      ideas = new PrismaIdeaStore(db);
    const links = new PrismaFeatureLinkStore(db),
      receipts = new PrismaProductReceipts(db);
    const descriptions = new PrismaDescriptionStore(db),
      notes = new PrismaNoteStore(db);
    const logger = { warn: vi.fn() };
    const subjects = new SubjectService(subjectKinds({ org, areas, ideas }));
    const synchronization = new AreaSynchronizationService({
      areas,
      mappings,
      ideas,
      operations: new PrismaAreaSynchronizationStore(db),
      org,
      functionalAreas: getRepositoryFunctionalAreas(),
      publisher: h.product.publication,
      overrides: getSettingOverrides(),
      logger,
    });
    const by = 'ada@example.com';
    await synchronization.settingWriter().set({ level: 'customer', id: customerId }, 1, by);
    await mappings.selectRepositories({
      customerId,
      productId,
      repositoryIds: [repositoryId],
      opId: randomUUID(),
      by,
    });
    const root = await areas.create({
      customerId,
      productId,
      title: 'Billing exports',
      opId: randomUUID(),
      by,
    });
    await mappings.record({
      customerId,
      productId,
      areaId: root.id,
      repositoryId,
      functionalAreaId: 'invoicing',
      revision: 'a'.repeat(40),
      opId: randomUUID(),
      by,
    });
    const read = new ProductReadService({
      org,
      areas,
      ideas,
      links,
      descriptions,
      notes,
      attachments,
      workItems: reader,
      subjects,
      synchronization,
      inFlight: getInFlightItems,
      logger,
    });
    const context = new PlanContextReader({
      org,
      areas,
      descriptions,
      functionalAreas: getRepositoryFunctionalAreas,
      synchronization,
      reads: read,
    });
    const areaService = new AreaService({
      store: areas,
      synchronization,
      receipts,
      subjects,
      links,
      workItems: reader,
    });
    const work = new ProductWorkService({
      edits: getWorkItemEdits,
      cancellation: new RequestCancellationService(),
      orders: getWorkItemOrders,
      org,
      areas,
      links,
      receipts,
      creator: getWorkItemCreator,
      reader,
      attachments,
      access: getAttachmentAccess,
      intake: getIntakeActions,
      logger,
    });
    const checks = new PrismaPlanCheckStore(db),
      filings = new PrismaPlanFilingStore(db);
    const descriptionService = new DescriptionService({
      store: descriptions,
      subjects,
      receipts,
      attachments,
    });
    const auditEvents: string[] = [];
    const planFiles = new PlanFiles({
      attachments: getAttachments,
      access: getAttachmentAccess,
    });
    const filer = new PlanFiler({
      files: planFiles,
      context,
      checks,
      filings,
      areas: () => areaService,
      descriptions: () => descriptionService,
      work: () => work,
      orders: getWorkItemOrders,
      workItems: reader,
      audit: (event) => {
        auditEvents.push(event.type);
      },
    });
    const service = new PlanFilingService({
      files: planFiles,
      edits: getWorkItemEdits,
      context,
      checks,
      filings,
      judge: () => h.product.planJudge,
      workItems: reader,
      filer,
    });
    h.product.planJudge.answer(cleanPlanFit());
    const check = await service.check(
      {
        customerId,
        repositoryId,
        planPath: '_plans/postgres-native.md',
        planText: fixture.text.replaceAll(fixture.billing, root.id),
      },
      EVERYONE,
    );
    expect(check.errors).toEqual([]);
    if (check.checkId === null) throw new Error('A clean check was not kept');
    const original = work.createAndLink.bind(work);
    vi.spyOn(work, 'createAndLink').mockImplementationOnce(async (input) => {
      await original(input, EVERYONE);
      throw new Error('Lost committed reply');
    });
    await expect(service.file(customerId, check.checkId, by, EVERYONE)).rejects.toThrow(
      'Lost committed reply',
    );
    expect(await db.productWorkItem.count({ where })).toBe(1);
    expect(await filings.unfinished(customerId)).toHaveLength(1);
    const result = await service.file(customerId, check.checkId, by, EVERYONE);
    expect(result.workItems).toHaveLength(3);
    expect(result.dependencies).toHaveLength(1);
    expect((await service.file(customerId, check.checkId, by, EVERYONE)).again).toBe(true);
    expect(await db.productArea.count({ where })).toBe(2);
    expect(await db.productWorkItem.count({ where })).toBe(3);
    expect(await db.productWorkArea.count({ where })).toBe(4);
    expect(await filings.unfinished(customerId)).toHaveLength(0);
    expect(auditEvents).toEqual(['plan.filed']);
    const tree = await read.tree(customerId, productId, EVERYONE);
    expect(tree.workCount).toBe(3);
    expect(tree.areas.find((area) => area.id === root.id)?.workCount).toBe(3);
    for (const item of result.workItems)
      expect(await getIntakeActions().latestFor(customerId, item.workItemId)).toBeNull();
    expect(
      result.workItems.every((item) =>
        h.workItems.items.get(item.workItemId)?.projectIds.includes(projectId),
      ),
    ).toBe(true);
  } finally {
    vi.restoreAllMocks();
    resetAllPorts();
    if (ownsScope) {
      await db.productPlanFiling.deleteMany({ where });
      await db.productPlanCheck.deleteMany({ where });
      await db.productWorkArea.deleteMany({ where });
      await db.productWorkItem.deleteMany({ where });
      await db.productAreaMapping.deleteMany({ where });
      await db.productRepository.deleteMany({ where });
      await db.productDescription.deleteMany({ where });
      await db.productDescriptionRevision.deleteMany({ where });
      await db.productNote.deleteMany({ where });
      await db.productAttachmentOp.deleteMany({ where });
      await db.productReceipt.deleteMany({ where });
      await db.productAreaSyncOperation.deleteMany({ where });
      await db.productArea.updateMany({ where, data: { parentId: null } });
      await db.productArea.deleteMany({ where });
    }
    await db.$disconnect();
  }
});
