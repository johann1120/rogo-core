import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAreaService } from '../../../src/product/core/areas/AreaService.js';
import { getPlanFilingService } from '../../../src/product/core/work/PlanFilingService.js';
import { getProductWorkService } from '../../../src/product/core/work/ProductWorkService.js';
import { getWorkItemStore } from '../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { cleanPlanFit, nativePlanFixture } from '../../_helpers/native-plan.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const { customerId, productId, projectId, repositoryId, clientId } = TEST_IDS;
let h: TestHarness, billing: string, text: string;
const by = 'ada@example.com';
const write = () => ({ customerId, by, opId: randomUUID() });
const service = () => getPlanFilingService();
const check = (planText = text) =>
  service().check(
    { customerId, repositoryId, planPath: '_plans/invoice-exports.md', planText },
    EVERYONE,
  );
beforeEach(async () => {
  h = buildTestApp();
  const fixture = await nativePlanFixture(h, by);
  billing = fixture.billing;
  text = fixture.text;
  await h.product.descriptions.write({
    ...write(),
    subject: { kind: 'area', id: billing },
    body: 'Every way invoices leave.',
    baseRevision: 0,
    source: 'person',
    sourceNoteIds: [],
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
async function existingWork(status: 'todo' | 'done' = 'todo') {
  const item = await getProductWorkService().createAndLink(
    {
      customerId,
      productId,
      projectId,
      areaIds: [billing],
      opId: randomUUID(),
      by: { kind: 'person', sub: by },
      draft: {
        customerId,
        clientId,
        projectIds: [projectId],
        title: 'Existing export',
        description: 'Context',
        kind: 'request',
        status: 'todo',
        functionalAreas: [],
      },
      keepAttachmentIds: [],
    },
    EVERYONE,
  );
  if (status === 'done')
    await getWorkItemStore().setStatus(
      customerId,
      item.id,
      { status: 'done', cancelReason: null, duplicateOfId: null },
      new Date(item.updatedAt),
    );
  return item;
}
describe('Native plan context/check identity', () => {
  it('names product areas with content, full paths and unique open product work', async () => {
    const open = await existingWork(),
      closed = await existingWork('done');
    const child = await h.product.areas.create({
      ...write(),
      productId,
      parentId: billing,
      title: 'Child',
    });
    const link = await h.product.links.getAreas(customerId, open.id);
    await h.product.links.replaceAreas({
      ...write(),
      productId,
      projectId,
      workItemId: open.id,
      areaIds: [billing, child.id],
      baseVersion: link?.version ?? 0,
    });
    const context = await service().context(customerId, repositoryId, EVERYONE);
    expect(context).toMatchObject({
      formatVersion: 2,
      product: { id: productId },
      project: { id: projectId },
      productAreas: expect.arrayContaining([
        {
          id: billing,
          title: 'Billing exports',
          parentId: null,
          path: ['Billing exports'],
          description: 'Every way invoices leave.',
          openWorkItems: expect.any(Array),
        },
      ]),
      synchronization: { enforcedDepth: 1, repositoryIds: [repositoryId] },
    });
    expect(context.productWorkItems.map((row) => row.id)).toEqual([open.id]);
    expect(
      context.productAreas.find((row) => row.id === billing)?.openWorkItems.map((row) => row.id),
    ).toEqual([open.id]);
    expect(context.productWorkItems.map((row) => row.id)).not.toContain(closed.id);
    expect(context.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect((await service().context(customerId, repositoryId, EVERYONE)).digest).toBe(
      context.digest,
    );
  });
  it('reports unreadable or missing maps instead of hiding publication state', async () => {
    h.product.mapOverrides.set(repositoryId, {
      status: 'unreadable',
      headSha: null,
      messages: ['Branch unavailable'],
      areas: [],
    });
    expect((await service().context(customerId, repositoryId, EVERYONE)).codeMap).toMatchObject({
      status: 'unreadable',
      messages: ['Branch unavailable'],
    });
    h.product.mapOverrides.set(repositoryId, {
      status: 'none',
      headSha: null,
      messages: [],
      areas: [],
    });
    expect((await service().context(customerId, repositoryId, EVERYONE)).codeMap.status).toBe(
      'none',
    );
  });
  it('moves its digest on area/content/work versions, N, selected repository scope and map revision', async () => {
    const before = (await service().context(customerId, repositoryId, EVERYONE)).digest;
    await h.product.descriptions.write({
      ...write(),
      subject: { kind: 'area', id: billing },
      body: 'Edited',
      baseRevision: 1,
      source: 'person',
      sourceNoteIds: [],
    });
    const described = (await service().context(customerId, repositoryId, EVERYONE)).digest;
    expect(described).not.toBe(before);
    await getAreaService().create({ ...write(), productId, parentId: billing, title: 'Audit' });
    const added = (await service().context(customerId, repositoryId, EVERYONE)).digest;
    expect(added).not.toBe(described);
    const map = h.product.mapOverrides.get(repositoryId);
    if (map === undefined) throw new Error('Missing map');
    h.product.mapOverrides.set(repositoryId, { ...map, headSha: 'b'.repeat(40) });
    const published = (await service().context(customerId, repositoryId, EVERYONE)).digest;
    expect(published).not.toBe(added);
    const original = h.product.synchronization.choices.bind(h.product.synchronization);
    const choices = vi
      .spyOn(h.product.synchronization, 'choices')
      .mockImplementation(async (...args) => ({
        ...(await original(...args)),
        enforcedDepth: 2,
      }));
    expect((await service().context(customerId, repositoryId, EVERYONE)).digest).not.toBe(
      published,
    );
    const deeper = (await service().context(customerId, repositoryId, EVERYONE)).digest;
    choices.mockImplementation(async (...args) => ({
      ...(await original(...args)),
      enforcedDepth: 2,
      repositoryIds: [],
    }));
    expect((await service().context(customerId, repositoryId, EVERYONE)).digest).not.toBe(deeper);
  });
  it('refuses another customer’s repository and scopes areas/work to this product', async () => {
    await expect(service().context(randomUUID(), repositoryId, EVERYONE)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(service().context(customerId, randomUUID(), EVERYONE)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const foreign = await h.product.areas.create({
      ...write(),
      productId: randomUUID(),
      title: 'Foreign',
    });
    expect(
      (await service().context(customerId, repositoryId, EVERYONE)).productAreas.map(
        (row) => row.id,
      ),
    ).not.toContain(foreign.id);
  });
  it('checks and keeps the parsed v2 grid once, with no repeat model call', async () => {
    await existingWork();
    h.product.planJudge.answer(cleanPlanFit());
    const first = await check(),
      again = await check();
    expect(first).toEqual(again);
    expect(first).toMatchObject({
      formatVersion: 2,
      errors: [],
      warnings: [],
      fit: { status: 'checked' },
    });
    expect(h.product.planJudge.questions).toHaveLength(1);
    expect(h.product.planJudge.questions[0]?.existing[0]).toMatchObject({
      id: billing,
      parentId: null,
      path: ['Billing exports'],
      description: 'Every way invoices leave.',
      openWorkItems: [{ title: 'Existing export' }],
    });
    const kept = await h.product.planChecks.get(customerId, first.checkId ?? '');
    if (kept?.formatVersion !== 2) throw new Error('Expected native kept check');
    expect(kept.grid.workItems.map((row) => row.ref)).toEqual(['W1', 'W3', 'W2']);
    expect(kept.grid.workItems[0]?.productAreaRefs).toEqual(['A1', 'A2']);
    expect(kept.edges).toEqual([
      { later: 'W2', earlier: { ref: 'W1' }, why: 'the audit line names the export batch' },
    ]);
  });
  it('asks again when the context moves after a kept check', async () => {
    h.product.planJudge.answer(cleanPlanFit(), cleanPlanFit());
    const first = await check();
    await getAreaService().create({ ...write(), productId, parentId: billing, title: 'Audit' });
    const second = await check();
    expect(second.checkId).not.toBe(first.checkId);
    expect(second.digest).toBe(first.digest);
    expect(h.product.planJudge.questions).toHaveLength(2);
  });
  it('keeps no not_checked result and asks again next time', async () => {
    h.product.planJudge.answer({ ok: false, cause: 'no_model' }, cleanPlanFit());
    expect(await check()).toMatchObject({ checkId: null, fit: { status: 'not_checked' } });
    expect(h.product.planChecks.records.size).toBe(0);
    expect((await check()).checkId).not.toBeNull();
    expect(h.product.planJudge.questions).toHaveLength(2);
  });
  it('shares one attempt between concurrent checks', async () => {
    h.product.planJudge.answer(cleanPlanFit());
    let release: () => void = vi.fn();
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = h.product.planJudge.judge.bind(h.product.planJudge);
    const judge = vi.spyOn(h.product.planJudge, 'judge').mockImplementation(async (...args) => {
      await waiting;
      return original(...args);
    });
    const both = Promise.all([check(), check()]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    const [a, b] = await both;
    expect(a).toEqual(b);
    expect(judge).toHaveBeenCalledOnce();
  });
  it('runs rules first and keeps nothing or asks no judge on an invalid functional area', async () => {
    const result = await check(
      text.replace('Functional areas: invoicing', 'Functional areas: absent-area'),
    );
    expect(result).toMatchObject({ checkId: null, fit: { status: 'not_checked' } });
    expect(result.errors.map((row) => row.code)).toContain('unknown_area');
    expect(h.product.planJudge.questions).toHaveLength(0);
  });
  it('rejects a Rogo header naming another repository', async () => {
    const result = await check(text.replace('Rogo: Test Repository ·', 'Rogo: Wrong repository ·'));
    expect(result.errors.map((row) => row.code)).toContain('no_header');
    expect(h.product.planJudge.questions).toHaveLength(0);
  });
  it('rejects foreign areas and unresolved dependency targets without a model call', async () => {
    const foreign = await h.product.areas.create({
      ...write(),
      customerId: randomUUID(),
      productId,
      title: 'Foreign',
    });
    const result = await check(text.replaceAll(billing, foreign.id));
    expect(result.errors.map((row) => row.code)).toContain('unknown_product_area');
    const dependencies = await check(
      text.replace(
        /\| P4 \| W3 Two money formatters \| invoicing \|[^|]*\| \|/,
        '| P4 | W3 Two money formatters | invoicing | RQ-999 — foreign | |',
      ),
    );
    expect(dependencies.errors.map((row) => row.code)).toContain('unknown_dependency');
    expect(h.product.planJudge.questions).toHaveLength(0);
  });
  it('reads explicit v1 history while refusing to execute it or cross customer scope', async () => {
    const key = {
        customerId,
        repositoryId,
        planPath: '_plans/old.md',
        digest: 'old-digest',
        contextDigest: 'old-context',
      },
      checkId = randomUUID();
    const legacy = {
      ...key,
      formatVersion: 1 as const,
      id: checkId,
      createdAt: new Date().toISOString(),
      raw: {
        grid: { features: [{ id: 'old-feature' }] },
        edges: [],
        result: { fit: { old: true } },
      },
    };
    h.product.planChecks.records.set('legacy-check', legacy);
    const filing = {
      customerId,
      repositoryId,
      planPath: key.planPath,
      digest: key.digest,
      id: randomUUID(),
      checkId,
      by,
      formatVersion: 1 as const,
      status: 'filing' as const,
      filed: null,
      createdAt: new Date().toISOString(),
      filedAt: null,
    };
    h.product.planFilings.records.set('legacy-filing', filing);
    expect(await service().history(customerId, repositoryId, key.planPath)).toEqual({
      filings: [{ filing, check: legacy }],
    });
    expect(await service().history(randomUUID(), repositoryId, key.planPath)).toEqual({
      filings: [],
    });
    await expect(service().file(customerId, checkId, by, EVERYONE)).rejects.toMatchObject({
      code: 'PLAN_CHANGED',
    });
    h.product.planJudge.answer(cleanPlanFit());
    const current = await check();
    await expect(
      service().file(customerId, current.checkId ?? '', by, EVERYONE),
    ).rejects.toMatchObject({
      code: 'PLAN_CHANGED',
    });
  });
});
