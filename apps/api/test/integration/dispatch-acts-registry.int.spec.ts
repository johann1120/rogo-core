// The Dispatcher's switch through the settings page (_plans/settings-registry/settings-registry.md,
// 6.1), against the fakes as the api wires them: `dispatcher.acts` is saved and reset on
// `/api/settings` like any setting, but through `DispatchService.setActs` (its `ownWriter`), so the
// page's switch is the Dashboard's — the same action row, the same evaluation on switch-on, the
// same readers. The Dashboard's own PUT is pinned unchanged in
// `dispatch-settings-baseline.int.spec.ts`.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  DISPATCH_ACTS,
  DISPATCH_DECISION,
  DISPATCH_MAX_IMPLEMENTING,
  DISPATCH_STOP_AFTER,
} from '../../src/platform/core/domain/settings/dispatcher.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { installCrFixture } from '../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;
const auth = { 'x-test-user': 'auth0|ops' };
const KEY = DISPATCH_ACTS.key;

describe('dispatcher.acts on the settings page (settings-registry 6.1)', () => {
  let h: TestHarness;

  const pageSet = (value: unknown, scope?: object) =>
    request(h.app)
      .put(`/api/settings/${KEY}`)
      .set(auth)
      .send({ scope: scope ?? { level: 'customer', id: customerId }, value });

  const pageReset = (customer: string = customerId) =>
    request(h.app)
      .delete(`/api/settings/${KEY}`)
      .query({ level: 'customer', id: customer })
      .set(auth);

  const dashboardPut = (acts: boolean) =>
    request(h.app).put('/api/dispatch/settings').set(auth).send({ customerId, acts });

  const report = () => request(h.app).get('/api/dispatch').query({ customerId }).set(auth);

  const history = () => request(h.app).get(`/api/settings/${KEY}/history`).set(auth);

  const start = (id: string) => request(h.app).post(`/api/change-requests/${id}/start`).set(auth);

  const startedBy = (id: string) => h.store.changeRequests.get(id)?.startedBy ?? null;

  const kinds = () => h.dispatchStore.actions.map((a) => [a.kind, a.by]);

  const cr = async (declared: string[], input: Parameters<typeof seedChangeRequest>[1] = {}) => {
    const seeded = await seedChangeRequest(h, {
      title: `Declares ${declared.join(', ')}`,
      ...input,
    });
    const row = h.store.changeRequests.get(seeded.id);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(seeded.id, {
      ...row,
      metadata: {
        ...row.metadata,
        areas: declared.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
      },
    });
    return seeded;
  };

  // A change request linked to a work item of this customer, so the Dispatcher may start it.
  const linkedCr = async (declared: string[], input: Parameters<typeof cr>[1] = {}) => {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(auth)
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'A request',
        description: 'Something',
        projectIds: [projectId],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const seeded = await cr(declared, input);
    await getWorkItemChangeRequests().link(
      res.body.data.id as string,
      {
        changeRequestId: seeded.id,
        repositoryId: seeded.repositoryId,
        covers: [],
        after: [],
        source: MANUAL_SOURCE,
      },
      EVERYONE,
    );
    return seeded;
  };

  // The target branch's head as this spec's BaseMoves names it.
  let targetHead: string;

  beforeEach(async () => {
    h = buildTestApp();
    h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
    const map = await getFunctionalAreaStore().get(repositoryId);
    if (map === null) throw new Error('no code map');
    targetHead = h.baseMoves.addRepository(repositoryId, {
      index: map.index,
      at: new Date('2026-01-01T00:00:00.000Z'),
    });
  });

  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  it('a page set switches the Dispatcher on: one switched_on by the person, one evaluation, the report reads it, an overlapping start is held', async () => {
    // This kept spec exercises the legacy start hold explicitly.
    await h.settings.override(DISPATCH_STOP_AFTER, 'none', {
      level: 'repository',
      id: repositoryId,
    });
    await h.settings.override(DISPATCH_DECISION, 'hold', { level: 'repository', id: repositoryId });
    const running = await cr(['payments'], { status: 'implementation' });
    const draft = await cr(['refunds']);
    const evaluate = vi.spyOn(h.dispatch, 'evaluate').mockResolvedValue();

    const res = await pageSet(true);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      setting: { key: KEY, scopes: ['customer'], ownWriter: true },
      local: { value: true, changedBy: 'auth0|ops' },
      effective: true,
      source: { from: 'override', scope: { level: 'customer', id: customerId } },
    });
    expect(kinds()).toEqual([['switched_on', 'auth0|ops']]);
    expect(evaluate.mock.calls).toEqual([[customerId]]);
    expect(h.dispatchStore.settings.get(customerId)).toBe(true);

    expect((await report()).body.data.acts).toBe(true);
    const held = await start(draft.id);
    expect(held.status, JSON.stringify(held.body)).toBe(409);
    expect(held.body.error).toMatchObject({
      code: 'OVERLAP_HELD',
      details: { waitsFor: [{ changeRequestId: running.id }] },
    });
    expect(startedBy(draft.id)).toBeNull();
  });

  it('a page reset switches it off: one switched_off, the default revealed, a warning not a hold, no evaluation', async () => {
    // This kept spec exercises the legacy start hold explicitly.
    await h.settings.override(DISPATCH_STOP_AFTER, 'none', {
      level: 'repository',
      id: repositoryId,
    });
    await h.settings.override(DISPATCH_DECISION, 'hold', { level: 'repository', id: repositoryId });
    const running = await cr(['payments'], { status: 'implementation' });
    const draft = await cr(['refunds']);
    const evaluate = vi.spyOn(h.dispatch, 'evaluate').mockResolvedValue();
    expect((await pageSet(true)).status).toBe(200);
    evaluate.mockClear();

    const res = await pageReset();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({
      local: null,
      effective: false,
      source: { from: 'default' },
    });
    expect(kinds()).toEqual([
      ['switched_on', 'auth0|ops'],
      ['switched_off', 'auth0|ops'],
    ]);
    expect(evaluate).not.toHaveBeenCalled();
    expect(h.dispatchStore.settings.has(customerId)).toBe(false);

    expect((await report()).body.data.acts).toBe(false);
    const warned = await start(draft.id);
    expect(warned.status, JSON.stringify(warned.body)).toBe(409);
    expect(warned.body.error).toMatchObject({
      code: 'OVERLAP_WARNING',
      details: { waitsFor: [{ changeRequestId: running.id }] },
    });

    // A reset of nothing writes nothing.
    expect((await pageReset()).status).toBe(200);
    expect(kinds()).toHaveLength(2);
    const changes = (await history()).body.data as { before: unknown; after: unknown }[];
    expect(changes.map((c) => [c.before, c.after])).toEqual([
      [true, null],
      [null, true],
    ]);
  });

  it("the Dashboard's PUT is the page's override: the settings page reads it at the customer", async () => {
    vi.spyOn(h.dispatch, 'evaluate').mockResolvedValue();
    expect((await dashboardPut(true)).status).toBe(200);

    const page = await request(h.app)
      .get('/api/settings')
      .query({ level: 'customer', id: customerId })
      .set(auth);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    const view = (page.body.data as { setting: { key: string } }[]).find(
      (v) => v.setting.key === KEY,
    );
    expect(view).toMatchObject({
      local: { value: true, changedBy: 'auth0|ops' },
      effective: true,
      source: { from: 'override', scope: { level: 'customer', id: customerId } },
    });
    expect((await history()).body.data).toMatchObject([
      { before: null, after: true, changedBy: 'auth0|ops' },
    ]);
  });

  it('a page set of the value it already has writes no history, and one action, as a repeated PUT does', async () => {
    vi.spyOn(h.dispatch, 'evaluate').mockResolvedValue();
    expect((await pageSet(false)).status).toBe(200);
    expect((await pageSet(false)).status).toBe(200);
    expect(kinds()).toEqual([
      ['switched_off', 'auth0|ops'],
      ['switched_off', 'auth0|ops'],
    ]);
    expect((await history()).body.data).toHaveLength(1);
  });

  it('refuses a level other than customer, a value that is not a boolean and a customer that does not exist, writing nothing', async () => {
    const evaluate = vi.spyOn(h.dispatch, 'evaluate').mockResolvedValue();
    const global = await pageSet(true, { level: 'global', id: null });
    expect(global.status, JSON.stringify(global.body)).toBe(422);
    expect(global.body.error.details.refusal).toBe('scope_not_allowed');
    const repo = await pageSet(true, { level: 'repository', id: repositoryId });
    expect(repo.status).toBe(422);
    expect(repo.body.error.details.refusal).toBe('scope_not_allowed');
    const text = await pageSet('true');
    expect(text.status).toBe(422);
    expect(text.body.error.details.refusal).toBe('invalid_value');

    const nobody = randomUUID();
    h.settings.removeScope({ level: 'customer', id: nobody });
    const missing = await pageSet(true, { level: 'customer', id: nobody });
    expect(missing.status).toBe(422);
    expect(missing.body.error.details.refusal).toBe('scope_not_found');
    expect((await pageReset(nobody)).body.error.details.refusal).toBe('scope_not_found');

    expect(h.dispatchStore.actions).toEqual([]);
    expect(h.dispatchStore.settings.size).toBe(0);
    expect(h.settingOverrides.rows.size).toBe(0);
    expect(evaluate).not.toHaveBeenCalled();
  });

  // The hold and the switch (the hierarchy plan's 1.7; `dispatch-baseline.int.spec.ts` with the
  // switch on the store): switched on through the page, the draft overlapping running work waits;
  // a person lets the two run together, and with the switch reset nothing starts it; switched on
  // again through the page, its evaluation starts it.
  it('the hold with the switch flipped through the page: held while on, nothing restarts it while off, started once on again', async () => {
    // This kept spec exercises the legacy start hold explicitly.
    await h.settings.override(DISPATCH_STOP_AFTER, 'none', {
      level: 'repository',
      id: repositoryId,
    });
    await h.settings.override(DISPATCH_DECISION, 'hold', { level: 'repository', id: repositoryId });
    const running = await linkedCr(['payments'], { status: 'implementation' });
    const overlapping = await linkedCr(['refunds']);

    expect((await pageSet(true)).status).toBe(200);
    await h.dispatch.evaluate(customerId);
    expect(startedBy(overlapping.id)).toBeNull();
    h.dispatch.invalidate(customerId);
    expect((await h.dispatch.report(customerId, EVERYONE)).next).toMatchObject([
      {
        kind: 'ready',
        changeRequest: { id: overlapping.id },
        held: 'overlap',
        waitsFor: [{ changeRequestId: running.id, functionalAreas: ['refunds'] }],
      },
    ]);

    await h.dispatchStore.grantPermission({
      customerId,
      repositoryId,
      earlierChangeRequestId: running.id,
      laterChangeRequestId: overlapping.id,
      declaredAtGrant: ['refunds'],
      earlierDeclaredAtGrant: ['payments'],
      metAtGrant: ['refunds'],
      grantedBy: 'auth0|ops',
    });
    expect((await pageReset()).status).toBe(200);
    await h.dispatch.evaluate(customerId);
    expect(startedBy(overlapping.id)).toBeNull();

    expect((await pageSet(true)).status).toBe(200);
    await h.dispatch.evaluate(customerId);
    expect(startedBy(overlapping.id)).toBe('system:dispatcher');
    expect(
      h.dispatchStore.actions.filter((a) => a.kind === 'start').map((a) => a.changeRequestId),
    ).toEqual([overlapping.id]);
  });

  it('records shadow releases and their comparison while sending only the legacy release', async () => {
    await linkedCr(['payments'], { status: 'final_review' });
    const overlap = await linkedCr(['payments']);
    const apart = await linkedCr(['ledger']);
    const scope = { level: 'repository' as const, id: repositoryId };
    await h.settings.override(DISPATCH_STOP_AFTER, 'detailed_design', scope);
    await h.settings.override(DISPATCH_DECISION, 'shadow', scope);
    await h.settings.override(DISPATCH_MAX_IMPLEMENTING, 3, scope);
    for (const candidate of [overlap, apart]) {
      expect((await start(candidate.id)).status).toBe(202);
      // Its base is the head its branch was cut from — origin's target head, the commit BaseMoves
      // knows. The fake git and the fake BaseMoves name that head by different shas, and the start
      // no longer makes a commit of its own (_plans/cr-lands-as-one-commit.md D5), so the base it
      // records is the cut head itself: aligned here, as one origin would have it.
      await getChangeRequestService().recordBaseSha(candidate.id, targetHead);
      const row = h.store.changeRequests.get(candidate.id);
      const current = await getCrStore().read(candidate.id);
      if (row === undefined || current === null) throw new Error('missing stop fixture');
      const stoppedAt = new Date('2026-11-10T12:00:00.000Z');
      await getCrStore().apply(
        candidate.id,
        {
          generation: current.generation,
          version: current.version,
          opId: `shadow-stop:${candidate.id}`,
        },
        {
          kind: 'stopReached',
          at: 'arrived',
          stopAfter: 'detailed_design',
          stepIndex: 0,
          epoch: 1,
          when: stoppedAt.toISOString(),
        },
      );
      installCrFixture(h.store, {
        crId: candidate.id,
        status: 'paused',
        definition: h.store.crDefinitions.get(candidate.id),
        stop: { stopAfter: 'detailed_design', stoppedAt, releasedBy: null, releasedAt: null },
      });
    }
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');
    await h.dispatch.evaluate(customerId);

    expect(h.dispatcherControl.releases.map((sent) => sent.changeRequestId)).toEqual([apart.id]);
    expect(
      h.dispatchStore.actions
        .filter((action) => action.kind === 'release' && action.outcome === 'done')
        .map((action) => action.changeRequestId),
    ).toEqual([apart.id]);
    expect(
      h.dispatchStore.actions
        .filter((action) => action.kind === 'shadow_release')
        .map((action) => action.changeRequestId)
        .toSorted((a, b) => (a ?? '').localeCompare(b ?? '')),
    ).toEqual([apart.id, overlap.id].toSorted((a, b) => a.localeCompare(b)));
    const comparison = h.dispatchStore.actions.find(
      (action) => action.kind === 'shadow_comparison',
    );
    expect(JSON.parse(comparison?.reason ?? '{}')).toMatchObject({
      actual: [apart.id],
      proposed: [
        { changeRequestId: apart.id, degree: 1, allowance: 4 },
        // Scored in sync: a functional area in common with CR in final review, no file in common.
        { changeRequestId: overlap.id, degree: 2, allowance: 3 },
      ],
      differences: [{ changeRequestId: overlap.id, actual: false, proposed: true }],
    });
    expect(h.dispatcherControl.sent).toEqual([]);
  });
});
