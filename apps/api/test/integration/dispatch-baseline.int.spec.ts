import {
  DISPATCH_DECISION,
  DISPATCH_STOP_AFTER,
} from '../../src/platform/core/domain/settings/dispatcher.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// The Dispatcher's baseline through the real chain (_plans/functional-areas/
// functional-area-hierarchy.md, Phase 0, step 0.3), against the fakes: two or more change
// requests read by the real Dashboard view and started through `startLinked`, as the api wires it.
// Pinned before Phase 5 made overlapping work wait, and rewritten by it where it meant to:
// - switched on, the draft that overlaps running work waits for it until a person lets the two
//   run together; the one after a running change request waits until that completes, then
//   starts with its note carried; each starts once;
// - a claimed draft whose workflow has not yet moved its status is started work: the next
//   evaluation does not try it again;
// - one after a failed change request is never started by the Dispatcher;
// - a completed change request with its PR open counts as started work until its merge is seen;
// - a person's Start of a draft that overlaps running work is warned, switched off, on either
//   route, and goes through when they say start it anyway (the start admission, 5.3).
// `test/unit/dispatch/dispatch-baseline.spec.ts` pins the same rules over fixed facts.
//
// A pin Phase 5 changes on purpose says so in a comment starting "Phase 5 changes this"; one it
// changed says why in a line starting "Phase 5:".

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requirementsPathRel } from '../../src/change-requests/core/deliverables/index.js';
import { CARRIED_HEADING } from '../../src/change-requests/core/pipeline/carried-section.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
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

describe('the Dispatcher with two or more change requests, through the chain (Phase 0.3)', () => {
  let h: TestHarness;

  const workItem = async (kind: string) => {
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
        ...(kind === 'bug' && { expected: 'It works' }),
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string; displayNumber: string };
  };

  // A change request of the test repository, linked to a work item, declaring functional areas.
  const linkedCr = async (
    workItemId: string,
    declared: string[],
    input: Parameters<typeof seedChangeRequest>[1] = {},
  ) => {
    const cr = await seedChangeRequest(h, { title: `Declares ${declared.join(', ')}`, ...input });
    const row = h.store.changeRequests.get(cr.id);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(cr.id, {
      ...row,
      metadata: {
        ...row.metadata,
        areas: declared.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
      },
    });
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
    return cr;
  };

  const putAfter = async (laterId: string, earlierId: string, note: string | null = null) => {
    const res = await request(h.app)
      .put(`/api/work-items/change-requests/${laterId}/after/${earlierId}`)
      .set(auth)
      .send({ customerId, note });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  const report = async () => {
    h.dispatch.invalidate(customerId);
    return h.dispatch.report(customerId, EVERYONE);
  };

  // The closer's record, as it writes its output.
  const closed = (changeRequestId: string, output: Record<string, unknown>) => {
    const now = new Date();
    const id = randomUUID();
    h.store.activityRecords.set(id, {
      id,
      changeRequestId,
      phaseId: null,
      activityType: 'cr_closer',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: null,
      outputData: { shape: 'system_result', ...output },
      errorMessage: null,
      correlationId: null,
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  };

  const startedBy = (id: string) => h.store.changeRequests.get(id)?.startedBy ?? null;
  const starts = () =>
    h.dispatchStore.actions
      .filter((a) => a.kind === 'start')
      .map((a) => [a.changeRequestId, a.outcome]);

  // The brief the CR's branch holds, as its start wrote it.
  // The brief the start wrote: in the store and in the worktree alike, and never committed
  // (_plans/cr-lands-as-one-commit.md D5).
  function requirementsOf(crId: string): string | undefined {
    const cr = h.store.changeRequests.get(crId);
    if (cr === undefined) throw new Error(`no CR ${crId}`);
    const path = requirementsPathRel(cr.crNumber, cr.slug);
    const tree = h.store.worktrees.get(worktreeKey(cr.repositoryId, cr.id));
    const written = tree?.files.get(path);
    expect(h.store.producedDocuments.get(`${cr.id}:${path}`)?.content).toBe(written);
    expect(tree?.committedContent.get(path)).toBeUndefined();
    return written;
  }

  beforeEach(async () => {
    h = buildTestApp();
    await h.settings.override(DISPATCH_DECISION, 'hold', { level: 'repository', id: repositoryId });
    await h.settings.override(DISPATCH_STOP_AFTER, 'none', {
      level: 'repository',
      id: repositoryId,
    });
    // The test repository's code map: payments with refunds under it, and ledger beside it.
    h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
    const map = await getFunctionalAreaStore().get(repositoryId);
    if (map === null) throw new Error('no code map');
    h.baseMoves.addRepository(repositoryId, {
      index: map.index,
      at: new Date('2026-01-01T00:00:00.000Z'),
    });
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('switched on, holds the draft that overlaps running work until a person lets it run, starts the one after the running one once it completes, each once', async () => {
    const running = await linkedCr((await workItem('bug')).id, ['payments'], {
      status: 'implementation',
    });
    const overlapping = await linkedCr((await workItem('request')).id, ['refunds']);
    const next = await linkedCr((await workItem('epic')).id, ['ledger'], {
      requirements: '# Audit\n\nAudit the postings.',
    });
    await putAfter(next.id, running.id, 'Read what payments changed');
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');

    // Phase 5 changes this: an overlap holds a start. The draft that overlaps running CR-1
    // waits for it and is not tried; the one after CR-1 waits on it and is not tried either.
    await h.dispatch.evaluate(customerId);
    expect(startedBy(overlapping.id)).toBeNull();
    expect(startedBy(next.id)).toBeNull();
    expect(starts()).toEqual([]);
    expect((await report()).next).toMatchObject([
      {
        kind: 'ready',
        changeRequest: { id: overlapping.id },
        held: 'overlap',
        waitsFor: [{ changeRequestId: running.id, functionalAreas: ['refunds'] }],
        // Switched on, a person's start of it would be refused: the permission is the way on.
        proposes: null,
      },
    ]);

    // A person lets it run beside CR-1: the next evaluation starts it.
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
    await h.dispatch.evaluate(customerId);
    expect(startedBy(overlapping.id)).toBe('system:dispatcher');
    expect(starts()).toEqual([[overlapping.id, 'done']]);

    // Claimed, its status is still `draft` until its workflow's first step moves it. Phase 5
    // changes this: the claim is the reservation — it is started work, no longer a draft whose
    // turn has come ...
    const claimed = await report();
    expect(claimed.overlaps).toMatchObject([
      { a: { id: running.id, started: true }, b: { id: overlapping.id, started: true } },
    ]);
    expect(claimed.next).toEqual([]);
    // ... so the next evaluation does not try it again: started once, logged once.
    await h.dispatch.evaluate(customerId);
    expect(starts()).toEqual([[overlapping.id, 'done']]);
    expect([...h.store.startedWorkflows.keys()]).toEqual([`cr-${overlapping.id}`]);

    // Its workflow moves it to design: running work, both started, nobody to order, and the
    // permission lets them run together: nothing to pause.
    await setCrFixtureStatus(h.store, overlapping.id, 'design');
    const both = await report();
    expect(both.overlaps).toMatchObject([
      {
        a: { id: running.id, started: true },
        b: { id: overlapping.id, started: true },
        functionalAreas: [{ a: 'payments', b: 'refunds' }],
        proposes: null,
        permission: null,
      },
    ]);
    expect(h.dispatcherControl.sent).toEqual([]);
    // Waiting is not Next's: nothing is ready.
    expect(both.next).toEqual([]);

    await setCrFixtureStatus(h.store, running.id, 'completed');
    await h.dispatch.evaluate(customerId);
    expect(startedBy(next.id)).toBe('system:dispatcher');
    const brief = requirementsOf(next.id);
    expect(brief?.startsWith('# Audit\n\nAudit the postings.')).toBe(true);
    expect(brief).toContain(CARRIED_HEADING);
    expect(brief).toContain(`- From CR-${String(running.number)}: Read what payments changed`);

    // Once its workflow moved it too, another evaluation starts nothing again.
    await setCrFixtureStatus(h.store, next.id, 'design');
    await h.dispatch.evaluate(customerId);
    expect(starts()).toEqual([
      [overlapping.id, 'done'],
      [next.id, 'done'],
    ]);
    expect([...h.store.startedWorkflows.keys()].toSorted((x, y) => x.localeCompare(y))).toEqual(
      [`cr-${overlapping.id}`, `cr-${next.id}`].toSorted((x, y) => x.localeCompare(y)),
    );
    expect(startedBy(running.id)).toBeNull();
  });

  it('never starts a draft after a failed change request, and starts the others', async () => {
    const failed = await linkedCr((await workItem('bug')).id, ['ledger'], { status: 'failed' });
    const ended = await linkedCr((await workItem('epic')).id, ['ledger']);
    await putAfter(ended.id, failed.id);
    const ready = await linkedCr((await workItem('request')).id, ['payments']);
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');
    await h.dispatch.evaluate(customerId);
    expect(startedBy(ready.id)).toBe('system:dispatcher');
    // Start anyway stays a person's: the Dispatcher never tries it.
    expect(startedBy(ended.id)).toBeNull();
    expect(starts()).toEqual([[ready.id, 'done']]);
  });

  it('counts a completed change request with its PR open as started work until its merge is seen', async () => {
    const first = await linkedCr((await workItem('bug')).id, ['payments'], {
      status: 'implementation',
    });
    const draft = await linkedCr((await workItem('request')).id, ['payments']);
    const overlapping = await report();
    expect(overlapping.overlaps).toMatchObject([
      {
        a: { id: first.id },
        b: { id: draft.id },
        functionalAreas: [{ a: 'payments', b: 'payments' }],
      },
    ]);
    // Phase 5: it waits for the running one.
    expect(overlapping.next).toMatchObject([
      { kind: 'ready', changeRequest: { id: draft.id }, held: 'overlap' },
    ]);

    // Phase 5 changes this: a completed change request not yet merged counts as started work
    // until its merge is seen. Its closer integrated it and opened its PR; nobody merged it.
    await getChangeRequestService().setPrUrl(first.id, 'https://example.com/pull/1');
    closed(first.id, {
      merged: false,
      integrated: true,
      prUrl: 'https://example.com/pull/1',
      mergeSha: null,
    });
    await setCrFixtureStatus(h.store, first.id, 'completed');
    const completed = await report();
    // Done work is no overlap finding of its own; the draft still waits for it.
    expect(completed.overlaps).toEqual([]);
    expect(completed.next).toMatchObject([
      {
        kind: 'ready',
        changeRequest: { id: draft.id },
        held: 'overlap',
        waitsFor: [{ changeRequestId: first.id, ref: { started: true, state: 'done' } }],
      },
    ]);

    // A person merges the PR on the host: once the merge lands, an evaluation sees it, records
    // it, and the draft is plainly ready.
    const createdAt = h.store.changeRequests.get(first.id)?.createdAt ?? new Date();
    const merge = h.baseMoves.merge(
      repositoryId,
      [['README.md']],
      new Date(createdAt.getTime() + 60_000),
      first.id,
    );
    await h.baseMoves.refresh(repositoryId);
    await h.dispatch.evaluate(customerId);
    expect(await h.dispatchStore.mergesSeen(customerId)).toMatchObject([
      { changeRequestId: first.id, sha: merge },
    ]);
    expect((await report()).next).toMatchObject([
      { kind: 'ready', changeRequest: { id: draft.id }, held: 'switched_off', waitsFor: [] },
    ]);
  });

  it('warns a person who starts a draft that overlaps running work, on either route, and starts it anyway when asked', async () => {
    const running = await linkedCr((await workItem('bug')).id, ['payments'], {
      status: 'implementation',
    });
    const child = await linkedCr((await workItem('request')).id, ['refunds']);
    const same = await linkedCr((await workItem('epic')).id, ['payments']);
    // Phase 5: both wait for running CR-1; switched off, the start is a person's to make.
    expect((await report()).next).toMatchObject([
      {
        kind: 'ready',
        changeRequest: { id: child.id },
        held: 'overlap',
        waitsFor: [{ changeRequestId: running.id }],
        proposes: { kind: 'start' },
      },
      {
        kind: 'ready',
        changeRequest: { id: same.id },
        held: 'overlap',
        waitsFor: [{ changeRequestId: running.id }],
        proposes: { kind: 'start' },
      },
    ]);

    // Phase 5: a person's start checks the same overlap (the start admission, 5.3). Switched
    // off, it warns on either route, naming what it waits for, and claims nothing.
    const runningRef = `CR-${String(running.number)}`;
    const linked = await request(h.app)
      .post(`/api/work-items/change-requests/${child.id}/start?customerId=${customerId}`)
      .set(auth);
    expect(linked.status, JSON.stringify(linked.body)).toBe(409);
    expect(linked.body.error).toMatchObject({
      code: 'OVERLAP_WARNING',
      retriable: false,
      details: {
        reason: 'overlap',
        waitsFor: [{ changeRequestId: running.id, ref: runningRef, functionalAreas: ['refunds'] }],
      },
    });
    const old = await request(h.app).post(`/api/change-requests/${same.id}/start`).set(auth);
    expect(old.status, JSON.stringify(old.body)).toBe(409);
    expect(old.body.error).toMatchObject({
      code: 'OVERLAP_WARNING',
      details: { waitsFor: [{ changeRequestId: running.id, functionalAreas: ['payments'] }] },
    });
    expect(startedBy(child.id)).toBeNull();
    expect(startedBy(same.id)).toBeNull();

    // The same requests with Start anyway start them.
    const linkedAnyway = await request(h.app)
      .post(
        `/api/work-items/change-requests/${child.id}/start?customerId=${customerId}&anyway=true`,
      )
      .set(auth);
    expect(linkedAnyway.status, JSON.stringify(linkedAnyway.body)).toBe(202);
    expect(linkedAnyway.body).toEqual({
      workflowId: `cr-${child.id}`,
      correlationId: expect.any(String),
    });
    const oldAnyway = await request(h.app)
      .post(`/api/change-requests/${same.id}/start`)
      .set(auth)
      .send({ anyway: true });
    expect(oldAnyway.status, JSON.stringify(oldAnyway.body)).toBe(202);
    expect(startedBy(child.id)).toBe('auth0|ops');
    expect(startedBy(same.id)).toBe('auth0|ops');

    // Their workflows move them into implementation for this legacy pause-suggestion case.
    await setCrFixtureStatus(h.store, child.id, 'implementation');
    await setCrFixtureStatus(h.store, same.id, 'implementation');
    const after_ = await report();
    expect(after_.next).toEqual([]);
    expect(after_.overlaps).toHaveLength(3);
    // Phase 5: three running that came to overlap with no permission: switched off, each pair
    // suggests pausing its later-started one (no start time recorded here: the id decides).
    expect(after_.overlaps.map((o) => o.proposes?.kind)).toEqual(['pause', 'pause', 'pause']);
  });
});
