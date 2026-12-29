import { randomUUID } from 'node:crypto';
import {
  type SiteControlName,
  type SiteRequestControls,
  siteCloseReplySchema,
  siteControlReplySchema,
  siteErrorSchema,
  siteWorkPolicyReplySchema,
} from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  getIntakeActions,
  IntakeActionError,
} from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getInFlightService } from '../../src/dispatch/core/in-flight/InFlightService.js';
import { ComposedRequestWork } from '../../src/infrastructure/request-work.js';
import { getWorkByPolicy } from '../../src/product/core/policy/work-by-policy.js';
import { getFeatureLinkStore } from '../../src/product/core/ports/FeatureLinkStore.port.js';
import { getProductWorkService } from '../../src/product/core/work/ProductWorkService.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import {
  getWorkItemChangeRequests,
  StartRefusedError,
} from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { installProjectedInputUpdates } from '../_helpers/cr-state-controls.js';
import { type SiteFixture, siteFixture } from '../_helpers/site.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});

const { clientId, customerId, productId, projectId } = TEST_IDS;
const base = `/site/v1/products/${productId}`;
const work = new ComposedRequestWork();
const byId = (a: string, b: string) => a.localeCompare(b);

type Headers = Record<string, string>;

interface World {
  f: SiteFixture;
  analyse: () => Promise<void>;
  owner: { id: string; headers: Headers };
  requester: { id: string; headers: Headers };
  viewer: { id: string; headers: Headers };
}

async function world(): Promise<World> {
  const f = await siteFixture();
  installProjectedInputUpdates(f.h.store);
  const { launcher } = f.h.intake;
  const launch = launcher.launch.bind(launcher);
  const waiting: Parameters<typeof launch>[0][] = [];
  vi.spyOn(launcher, 'launch').mockImplementation((input) => {
    waiting.push(input);
    return Promise.resolve();
  });
  const analyse = async () => {
    for (const input of waiting.splice(0)) await launch(input);
    await launcher.settled();
  };
  const owner = await f.person('owner@example.com', 'product_owner');
  const requester = await f.person('req@example.com', 'requester');
  const viewer = await f.person('view@example.com', 'viewer');
  return { f, analyse, owner, requester, viewer };
}

async function created(w: World, title = 'Export'): Promise<string> {
  const reply = await request(w.f.app)
    .post(`${base}/requests?project=${projectId}`)
    .set(w.owner.headers)
    .send({ opId: randomUUID(), kind: 'request', title, text: `${title} the list` })
    .expect(201);
  return (reply.body as { data: { id: string } }).data.id;
}

async function controls(w: World, id: string, headers = w.owner.headers) {
  const reply = await request(w.f.app).get(`${base}/requests/${id}`).set(headers).expect(200);
  return (reply.body as { data: { controls?: SiteRequestControls } }).data.controls;
}

async function offered(w: World, id: string): Promise<SiteRequestControls> {
  const found = await controls(w, id);
  if (found === undefined) throw new Error('no controls');
  return found;
}

function act(
  w: World,
  id: string,
  name: SiteControlName,
  version: string,
  opId = randomUUID(),
  headers = w.owner.headers,
) {
  return request(w.f.app)
    .post(`${base}/requests/${id}/${name}`)
    .set(headers)
    .send({ opId, version });
}

async function acted(w: World, id: string, name: SiteControlName, opId = randomUUID()) {
  const reply = await act(w, id, name, (await offered(w, id)).version, opId);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return siteControlReplySchema.parse(reply.body).data;
}

function refusal(reply: request.Response) {
  expect(reply.status).toBe(400);
  return siteErrorSchema.parse(reply.body).error;
}

async function onlyChange(workItemId: string) {
  const [change] = await work.ofWorkItem(customerId, workItemId, EVERYONE);
  if (change === undefined) throw new Error('no change request');
  return change;
}

async function running(w: World, id: string): Promise<string> {
  await w.analyse();
  await acted(w, id, 'start');
  const crId = (await onlyChange(id)).id;
  await setCrFixtureStatus(w.f.h.store, crId, 'design');
  return crId;
}

function sent(w: World, changeRequestId: string): string[] {
  return w.f.h.store.sentUpdates
    .filter((update) => update.workflowId === `cr-${changeRequestId}`)
    .map((update) => JSON.stringify(update.args[0]));
}

function reviewTicket(w: World, changeRequestId: string, preview: string | null): string {
  const id = randomUUID();
  const row: InteractiveTicketRow = {
    id,
    changeRequestId,
    phaseId: null,
    activityType: 'integration_review',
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
  w.f.h.store.interactiveTickets.set(id, row);
  const now = new Date();
  const record = (recordId: string, activityType: string, outputData: Record<string, unknown>) =>
    w.f.h.store.activityRecords.set(recordId, {
      id: recordId,
      changeRequestId,
      phaseId: null,
      activityType,
      agentId: null,
      status: activityType === 'integration_review' ? 'waiting' : 'completed',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData,
      errorMessage: null,
      correlationId: 'corr-1',
      deliveredSha: null,
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  record(row.activityRecordId, 'integration_review', {
    shape: 'human_task',
    summary: 'waiting',
    ticketId: id,
    waitingFor: 'x',
  });
  if (preview !== null) record(`rec-preview-${id}`, 'preview_deploy', { previewUrl: preview });
  installTicketWaitFixture(w.f.h.store, row);
  return id;
}

describe('the controls on a site request', () => {
  it('shows the controls and the work policy to the product owner only', async () => {
    const w = await world();
    const id = await created(w);
    expect(await controls(w, id)).toMatchObject({
      start: { offered: false, reason: 'The analysis is still running.' },
      hold: { offered: true },
      resume: { offered: false, reason: 'It is not on hold.' },
      cancel: { offered: true },
      release: { offered: false, reason: 'Nothing is waiting to be released.' },
      held: null,
      preview: null,
    });
    expect(await controls(w, id, w.requester.headers)).toBeUndefined();
    const policy = await request(w.f.app).get(`${base}/work-policy`).set(w.owner.headers);
    expect(siteWorkPolicyReplySchema.parse(policy.body).data).toEqual({
      version: 0,
      accept: 'manual',
      start: 'manual',
      release: 'manual',
      paused: [],
    });
  });

  it.each(['requester', 'viewer'] as const)('refuses every act to a %s', async (role) => {
    const w = await world();
    const id = await created(w);
    const { version } = await offered(w, id);
    const headers = role === 'requester' ? w.requester.headers : w.viewer.headers;
    for (const name of ['start', 'hold', 'resume', 'cancel', 'release', 'close'] as const) {
      const reply = await act(w, id, name, version, randomUUID(), headers);
      expect(reply.status).toBe(403);
      expect(siteErrorSchema.parse(reply.body).error.code).toBe('NOT_ALLOWED');
    }
    const policy = await request(w.f.app)
      .put(`${base}/work-policy`)
      .set(headers)
      .send({ opId: randomUUID(), version: 0, accept: 'auto', start: 'auto', release: 'auto' });
    expect(policy.status).toBe(403);
  });

  it('refuses Start while the analysis runs, then approves it and the work starts', async () => {
    const w = await world();
    const id = await created(w);
    const early = refusal(await act(w, id, 'start', (await offered(w, id)).version));
    expect(early).toMatchObject({
      code: 'INVALID',
      reason: 'not_offered',
      message: 'The analysis is still running.',
    });
    await w.analyse();
    const intake = await getIntakeActions().latestFor(customerId, id);
    expect(intake).toMatchObject({ status: 'submitted', verdict: 'proceed' });
    expect(await acted(w, id, 'start')).toMatchObject({ act: 'start', done: [id] });
    const change = await onlyChange(id);
    expect(change.lifecycle).toBe('running');
    expect(w.f.h.store.changeRequests.get(change.id)?.startedBy).not.toBeNull();
    expect((await offered(w, id)).start).toEqual({
      offered: false,
      reason: 'It has started already.',
    });
  });

  it('refuses a stale version and answers a replay with its first result', async () => {
    const w = await world();
    const id = await created(w);
    const { version } = await offered(w, id);
    const opId = randomUUID();
    const first = await act(w, id, 'hold', version, opId);
    expect(first.status).toBe(200);
    const again = await act(w, id, 'hold', version, opId);
    expect(again.status).toBe(200);
    expect(siteControlReplySchema.parse(again.body).data.done).toEqual(
      siteControlReplySchema.parse(first.body).data.done,
    );
    expect(refusal(await act(w, id, 'resume', version))).toMatchObject({
      reason: 'stale_version',
    });
    const reused = await act(w, id, 'resume', (await offered(w, id)).version, opId);
    expect(refusal(reused)).toMatchObject({ reason: 'operation_reused' });
  });

  it('holds a running request at its next gate and resumes only what it paused', async () => {
    const w = await world();
    const id = await created(w);
    const crId = await running(w, id);
    const held = await acted(w, id, 'hold');
    expect(held.done).toEqual([id]);
    expect(held.controls).toMatchObject({
      held: { by: 'owner' },
      start: { offered: false, reason: 'It is on hold. Resume it first.' },
      hold: { offered: false, reason: 'It is on hold already.' },
      resume: { offered: true },
    });
    expect(sent(w, crId).some((input) => input.includes('pause'))).toBe(true);
    const detail = await request(w.f.app)
      .get(`${base}/requests/${id}`)
      .set(w.requester.headers)
      .expect(200);
    expect((detail.body as { data: { status: { label: string } } }).data.status.label).toBe(
      'On hold',
    );
    await setCrFixtureStatus(w.f.h.store, crId, 'paused');
    const resumed = await acted(w, id, 'resume');
    expect(resumed.controls).toMatchObject({ held: null, hold: { offered: true } });
    expect(sent(w, crId).map((input) => (JSON.parse(input) as { kind: string }).kind)).toEqual([
      'pause',
      'unpause',
    ]);
  });

  it('leaves a pause another person made when the owner resumes their hold', async () => {
    const w = await world();
    const id = await created(w);
    const crId = await running(w, id);
    await setCrFixtureStatus(w.f.h.store, crId, 'paused');
    await acted(w, id, 'hold');
    await acted(w, id, 'resume');
    expect(sent(w, crId)).toEqual([]);
    expect((await onlyChange(id)).lifecycle).toBe('paused');
  });

  it('holds a request before delivery and refuses Start until it is resumed', async () => {
    const w = await world();
    const id = await created(w);
    await w.analyse();
    await acted(w, id, 'hold');
    expect(refusal(await act(w, id, 'start', (await offered(w, id)).version))).toMatchObject({
      reason: 'not_offered',
      message: 'It is on hold. Resume it first.',
    });
    await acted(w, id, 'resume');
    expect((await offered(w, id)).start).toEqual({ offered: true });
  });

  it('withdraws a request whose analysis is running', async () => {
    const w = await world();
    const id = await created(w);
    expect(await acted(w, id, 'cancel')).toMatchObject({ done: [id] });
    expect((await getWorkItemStore().findById(customerId, id, EVERYONE))?.status).toBe('canceled');
    expect((await getIntakeActions().latestFor(customerId, id))?.status).toBe('cancelled');
    expect((await offered(w, id)).cancel).toEqual({ offered: false, reason: 'It is finished.' });
  });

  it('cancels running work before the first commit and refuses after it', async () => {
    const w = await world();
    const before = await created(w, 'Before');
    const crBefore = await running(w, before);
    expect(await acted(w, before, 'cancel')).toMatchObject({ done: [before] });
    expect(sent(w, crBefore).some((input) => input.includes('cancel'))).toBe(true);
    const after = await created(w, 'After');
    const crAfter = await running(w, after);
    const phase = await getPhaseService().create({
      changeRequestId: crAfter,
      phaseNumber: 1,
      phaseName: 'Build',
    });
    await getPhaseService().recordCommit(phase.id, 'abc123', 'Build it');
    const refused = refusal(await act(w, after, 'cancel', (await offered(w, after)).version));
    expect(refused).toMatchObject({
      reason: 'not_offered',
      message: 'The work is built; ask the delivery team.',
    });
  });

  it('releases the work waiting at integration review and shows its preview', async () => {
    const w = await world();
    const id = await created(w);
    const crId = await running(w, id);
    const ticketId = reviewTicket(w, crId, 'https://preview.example.com/cr-1');
    const shown = await offered(w, id);
    expect(shown).toMatchObject({
      release: { offered: true },
      preview: 'https://preview.example.com/cr-1',
      cancel: { offered: false, reason: 'The work is built; ask the delivery team.' },
    });
    expect(await acted(w, id, 'release')).toMatchObject({ done: [id] });
    expect(w.f.h.store.interactiveTickets.get(ticketId)).toMatchObject({
      status: 'resolved',
      outcome: 'approved',
    });
  });

  it('asks the product owner to mark finished work done, and closes it once they do', async () => {
    const w = await world();
    const id = await created(w);
    const crId = await running(w, id);
    expect((await offered(w, id)).close).toEqual({
      offered: false,
      reason: 'Nothing is waiting to be marked done.',
    });
    await setCrFixtureStatus(w.f.h.store, crId, 'completed');
    const recordId = `rec-close-${crId}`;
    const now = new Date();
    w.f.h.store.activityRecords.set(recordId, {
      id: recordId,
      changeRequestId: crId,
      phaseId: null,
      activityType: 'cr_closer',
      agentId: null,
      status: 'completed',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: { shape: 'system_result', summary: 'merged', merged: true, mergeSha: 'abc123' },
      errorMessage: null,
      correlationId: 'corr-1',
      deliveredSha: null,
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const projection = w.f.h.store.crProjections.get(crId);
    if (projection === undefined) throw new Error('no projection');
    projection.state.delivery.mergeRecordRef = { kind: 'activity_record', id: recordId };
    getInFlightService().invalidate(customerId);
    const status = async (headers: Headers) => {
      const reply = await request(w.f.app).get(`${base}/requests/${id}`).set(headers).expect(200);
      return (reply.body as { data: { status: object } }).data.status;
    };
    expect(await status(w.owner.headers)).toMatchObject({
      label: 'Waiting for you to mark it done',
      waitingOn: 'you',
      close: 'you',
    });
    expect(await status(w.requester.headers)).toMatchObject({
      label: 'Waiting to be marked done',
      waitingOn: null,
      close: 'owner',
    });
    const { version } = await offered(w, id);
    const opId = randomUUID();
    const reply = await act(w, id, 'close', version, opId);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(siteCloseReplySchema.parse(reply.body).data).toMatchObject({ act: 'close', done: [id] });
    expect((await getWorkItemStore().findById(customerId, id, EVERYONE))?.status).toBe('done');
    expect(await status(w.owner.headers)).toMatchObject({ bucket: 'done', label: 'Done' });
    expect((await act(w, id, 'close', version, opId)).status).toBe(200);
  });
});

async function twoParts(w: World) {
  const repository = await w.f.repository(w.f.siblingProjectId);
  w.f.h.intake.checkouts.addRepository(repository, 'Second');
  const made = await getProductWorkService().create(
    {
      customerId,
      productId,
      projectId,
      areaIds: [],
      opId: randomUUID(),
      by: { kind: 'person', sub: siteSubject(w.f.site.id, w.owner.id) },
      draft: {
        kind: 'request',
        status: 'todo',
        customerId,
        clientId,
        projectIds: [projectId],
        title: 'Export invoices',
        description: 'Export invoices monthly',
        functionalAreas: [],
      },
      keepAttachmentIds: [],
      parts: [
        { projectId, title: 'Collect invoices', text: 'Collect', functionalAreas: [], after: [] },
        {
          projectId: w.f.siblingProjectId,
          title: 'Show invoices',
          text: 'Display',
          functionalAreas: [],
          after: [projectId],
        },
      ],
    },
    EVERYONE,
  );
  const links = await getFeatureLinkStore().ofProduct(customerId, productId, EVERYONE);
  const second = links.find((link) => link.projectId === w.f.siblingProjectId)?.workItemId;
  if (second === undefined) throw new Error('missing second part');
  return { id: made.id, first: made.id, second };
}

async function approved(w: World) {
  const parts = await twoParts(w);
  const chain = getWorkItemChangeRequests();
  const startLinked = chain.startLinked.bind(chain);
  vi.spyOn(chain, 'startLinked').mockImplementation(async (changeRequestId, options) => {
    const links = await getWorkItemStore().linksOf([parts.second], EVERYONE);
    if (links.some((link) => link.changeRequestId === changeRequestId))
      throw new StartRefusedError('NOT_READY', 'It waits for the first part.');
    return startLinked(changeRequestId, options, EVERYONE);
  });
  await w.analyse();
  const started = await acted(w, parts.id, 'start');
  expect(started.done.toSorted(byId)).toEqual([parts.first, parts.second].toSorted(byId));
  const first = await onlyChange(parts.first);
  const second = await onlyChange(parts.second);
  expect(first.lifecycle).toBe('running');
  expect(second.lifecycle).toBe('draft');
  return { ...parts, firstCr: first.id, secondCr: second.id };
}

describe('a request of two parts, the second after the first', () => {
  it('releases the part at review and passes on why the waiting part cannot start', async () => {
    const w = await world();
    const parts = await approved(w);
    await setCrFixtureStatus(w.f.h.store, parts.firstCr, 'design');
    reviewTicket(w, parts.firstCr, null);
    expect((await acted(w, parts.id, 'release')).done).toEqual([parts.first]);
    const waiting = refusal(await act(w, parts.id, 'start', (await offered(w, parts.id)).version));
    expect(waiting).toMatchObject({
      reason: 'not_offered',
      message: 'It waits for earlier work to finish first.',
    });
  });

  it('cancels the running part, cancels the waiting draft and withdraws its part', async () => {
    const w = await world();
    const parts = await approved(w);
    await setCrFixtureStatus(w.f.h.store, parts.firstCr, 'design');
    const cancelled = await acted(w, parts.id, 'cancel');
    expect(cancelled.done.toSorted(byId)).toEqual([parts.first, parts.second].toSorted(byId));
    expect(sent(w, parts.firstCr).some((input) => input.includes('cancel'))).toBe(true);
    expect(w.f.h.store.changeRequests.get(parts.secondCr)?.status).toBe('cancelled');
    expect((await getWorkItemStore().findById(customerId, parts.second, EVERYONE))?.status).toBe(
      'canceled',
    );
  });

  it('returns the parts done when the second part fails, and a repeat finishes the rest', async () => {
    const w = await world();
    const parts = await twoParts(w);
    await w.analyse();
    const secondIntake = await getIntakeActions().latestFor(customerId, parts.second);
    if (secondIntake === null) throw new Error('missing second intake');
    const intake = getIntakeActions();
    const approve = intake.approve.bind(intake);
    const spy = vi
      .spyOn(intake, 'approve')
      .mockImplementation((id, ...rest) =>
        id === secondIntake.id
          ? Promise.reject(new IntakeActionError('APPROVE_INCOMPLETE', 409, 'Not now'))
          : approve(id, ...rest),
      );
    const opId = randomUUID();
    const { version } = await offered(w, parts.id);
    const partial = await act(w, parts.id, 'start', version, opId);
    expect(partial.status).toBe(200);
    expect(siteControlReplySchema.parse(partial.body).data.done).toEqual([parts.first]);
    spy.mockRestore();
    const finished = await act(w, parts.id, 'start', version, opId);
    expect(siteControlReplySchema.parse(finished.body).data.done.toSorted(byId)).toEqual(
      [parts.first, parts.second].toSorted(byId),
    );
    expect(await work.ofWorkItem(customerId, parts.second, EVERYONE)).toHaveLength(1);
    const replayed = await act(w, parts.id, 'start', version, opId);
    expect(siteControlReplySchema.parse(replayed.body).data.done.toSorted(byId)).toEqual(
      [parts.first, parts.second].toSorted(byId),
    );
  });
});

describe('the work policy on the site', () => {
  it('saves the product owner’s choice, refuses a stale version and answers a replay', async () => {
    const w = await world();
    const opId = randomUUID();
    const body = { opId, version: 0, accept: 'manual', start: 'auto', release: 'manual' };
    const saved = await request(w.f.app)
      .put(`${base}/work-policy`)
      .set(w.owner.headers)
      .send(body)
      .expect(200);
    expect(siteWorkPolicyReplySchema.parse(saved.body).data).toMatchObject({
      version: 1,
      start: 'auto',
      paused: [],
    });
    await request(w.f.app).put(`${base}/work-policy`).set(w.owner.headers).send(body).expect(200);
    const stale = await request(w.f.app)
      .put(`${base}/work-policy`)
      .set(w.owner.headers)
      .send({ ...body, opId: randomUUID(), release: 'auto' });
    expect(refusal(stale)).toMatchObject({ reason: 'stale_version' });
  });
});

async function turnOn(w: World, modes: { start?: 'auto'; release?: 'auto' }) {
  await request(w.f.app)
    .put(`${base}/work-policy`)
    .set(w.owner.headers)
    .send({
      opId: randomUUID(),
      version: 0,
      accept: 'manual',
      start: modes.start ?? 'manual',
      release: modes.release ?? 'manual',
    })
    .expect(200);
}

async function submittedIntake(id: string) {
  const intake = await getIntakeActions().latestFor(customerId, id);
  if (intake?.submittedVersion == null) throw new Error('no submitted intake');
  return { id: intake.id, version: intake.submittedVersion };
}

describe('work by the product owner’s policy, and a hold on every start path', () => {
  it('starts a proceed request by itself as the product owner, once', async () => {
    const w = await world();
    await turnOn(w, { start: 'auto' });
    const id = await created(w);
    await w.analyse();
    const intake = await submittedIntake(id);
    expect(await getWorkByPolicy().intakeChanged(customerId, intake.id)).toBe('done');
    const change = await onlyChange(id);
    expect(change.lifecycle).toBe('running');
    expect(w.f.h.store.changeRequests.get(change.id)?.startedBy).not.toBeNull();
    expect(await getWorkByPolicy().intakeChanged(customerId, intake.id)).toBe('not_due');
  });

  it('does not start a held request by policy, and starts it on the sweep once resumed', async () => {
    const w = await world();
    await turnOn(w, { start: 'auto' });
    const id = await created(w);
    await w.analyse();
    await acted(w, id, 'hold');
    const intake = await submittedIntake(id);
    expect(await getWorkByPolicy().intakeChanged(customerId, intake.id)).toBe('held');
    expect(await work.ofWorkItem(customerId, id, EVERYONE)).toEqual([]);
    await acted(w, id, 'resume');
    await getWorkByPolicy().sweep();
    expect((await onlyChange(id)).lifecycle).toBe('running');
  });

  it('leaves the change waiting when Core approves a held request, until the owner resumes and starts it', async () => {
    const w = await world();
    const id = await created(w);
    await w.analyse();
    await acted(w, id, 'hold');
    const intake = await submittedIntake(id);
    await getIntakeActions().approve(
      intake.id,
      customerId,
      { version: intake.version },
      'auth0|operator',
    );
    const waiting = await onlyChange(id);
    expect(waiting.lifecycle).toBe('draft');
    await expect(
      getWorkItemChangeRequests().startLinked(
        waiting.id,
        {
          by: { kind: 'person', sub: 'auth0|operator' },
          anyway: true,
        },
        EVERYONE,
      ),
    ).rejects.toMatchObject({ refusal: 'OWNER_HOLD' });
    await acted(w, id, 'resume');
    expect(await acted(w, id, 'start')).toMatchObject({ done: [id] });
    expect((await onlyChange(id)).lifecycle).toBe('running');
  });

  it('releases the work at integration review by itself as the product owner', async () => {
    const w = await world();
    await turnOn(w, { release: 'auto' });
    const id = await created(w);
    const crId = await running(w, id);
    const ticketId = reviewTicket(w, crId, null);
    expect(await getWorkByPolicy().ticketOpened(crId)).toBe('done');
    expect(w.f.h.store.interactiveTickets.get(ticketId)).toMatchObject({
      status: 'resolved',
      outcome: 'approved',
    });
  });

  it('leaves the release to a person while the request is held', async () => {
    const w = await world();
    await turnOn(w, { release: 'auto' });
    const id = await created(w);
    const crId = await running(w, id);
    const ticketId = reviewTicket(w, crId, null);
    await acted(w, id, 'hold');
    expect(await getWorkByPolicy().ticketOpened(crId)).toBe('held');
    expect(w.f.h.store.interactiveTickets.get(ticketId)).toMatchObject({ status: 'pending' });
  });
});
