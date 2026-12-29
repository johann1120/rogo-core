import { randomUUID } from 'node:crypto';
import {
  type InFlightChangeRequestItem,
  type InFlightIntakeItem,
  type InFlightItem,
  STATION_IDS,
  type StationId,
} from '@rogo/api-schemas';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { FakeCustomerReleaseAnswers } from '../../../src/change-requests/core/ports/__fakes__/FakeCustomerReleaseAnswers.js';
import { FakeFinishedActivities } from '../../../src/change-requests/core/ports/__fakes__/FakeFinishedActivities.js';
import type { FinishedActivity } from '../../../src/change-requests/core/ports/FinishedActivities.port.js';
import type { ChangedAreas } from '../../../src/change-requests/core/ports/PipelineView.port.js';
import type { ProgressRequest } from '../../../src/dispatch/core/ports/RequestProgress.port.js';
import {
  type InFlightSnapshot,
  ProductProgress,
  WITH_DELIVERY,
} from '../../../src/dispatch/core/product-progress/ProductProgress.js';
import {
  DEFAULT_TEMPLATE,
  sentencesOf,
  TEMPLATES,
  templateKey,
  templateOf,
} from '../../../src/dispatch/core/product-progress/templates.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CUSTOMER = randomUUID();
const NOW = new Date('2026-12-10T09:00:00.000Z');
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 10, minutes)).toISOString();

function change(
  station: StationId,
  over: Partial<InFlightChangeRequestItem> = {},
): InFlightChangeRequestItem {
  return {
    type: 'change_request',
    id: randomUUID(),
    station,
    state: 'moving',
    step: { activityType: null, label: station },
    since: at(0),
    lastProgressAt: at(5),
    done: null,
    workItemId: null,
    ...over,
  } as InFlightChangeRequestItem;
}

function request(over: Partial<ProgressRequest> = {}): ProgressRequest {
  return {
    id: randomUUID(),
    kind: 'request',
    state: 'in_progress',
    title: 'Export the list',
    changedAt: at(1),
    changeRequestIds: [],
    ...over,
  };
}

function finished(
  station: StationId,
  activityType: string,
  over: Partial<FinishedActivity> = {},
): FinishedActivity {
  return {
    station,
    activityType,
    phaseNumber: null,
    outcome: 'done',
    rounds: 1,
    startedAt: null,
    finishedAt: null,
    ...over,
  };
}

const CURRENT_STEP: ReadonlyMap<StationId, string | null> = new Map<StationId, string | null>([
  ['queued', null],
  ['design', 'solution_architect'],
  ['design_review', 'design_review_l2'],
  ['plan', 'release_planner'],
  ['plan_review', 'plan_review_l1'],
  ['build', 'developer'],
  ['final_review', 'cr_reviewer'],
]);

describe('the product view of progress', () => {
  let snapshot: InFlightSnapshot | Error;
  let histories: FakeFinishedActivities;
  let releases: FakeCustomerReleaseAnswers;
  let progress: ProductProgress;
  let changedAreas: Map<string, ChangedAreas>;
  let repositories: { id: string; projectId: string }[];
  const warned: string[] = [];

  const live = (...items: InFlightItem[]) => {
    snapshot = { items, holding: false, unreadable: [] };
  };
  const one = async (asked: ProgressRequest) => {
    const found = await progress.statusOf(CUSTOMER, [asked], EVERYONE);
    const status = found.get(asked.id);
    if (!status) throw new Error('no status');
    return status;
  };

  beforeEach(() => {
    warned.length = 0;
    changedAreas = new Map();
    repositories = [];
    live();
    histories = new FakeFinishedActivities();
    releases = new FakeCustomerReleaseAnswers();
    progress = new ProductProgress({
      inFlight: () =>
        snapshot instanceof Error ? Promise.reject(snapshot) : Promise.resolve(snapshot),
      finished: () => histories,
      releases: () => releases,
      changedAreas: (ids) =>
        Promise.resolve(new Map([...changedAreas].filter(([id]) => ids.includes(id)))),
      repositories: () => Promise.resolve(repositories),
      now: () => NOW,
      warn: (message) => {
        warned.push(message);
      },
    });
  });

  it('keeps each workflow with its part and gives questions priority over waits', async () => {
    const first = request({ title: 'Statement data', state: 'done', changeRequestIds: ['a'] });
    const second = request({
      title: 'Export',
      changeRequestIds: ['b'],
      waits: [{ workItemId: first.id, state: 'waiting' }],
    });
    const combined = { ...first, parts: [first, second] };
    live(change('design', { id: 'b' }));
    const status = await one(combined);
    expect(status).toMatchObject({
      bucket: 'in_flight',
      label: 'Waiting',
      sentence: expect.stringContaining(first.title),
    });
    expect(status.parts?.[1]).toMatchObject({ id: second.id, waitsFor: [first.id] });
    expect((await progress.workflowOf(CUSTOMER, combined, EVERYONE)).changes[1]).toMatchObject({
      partId: second.id,
      title: 'Export',
      waitsFor: [first.id],
    });
    expect(
      await one({ ...combined, parts: [first, { ...second, question: 'you' }] }),
    ).toMatchObject({ label: 'Needs you', waitingOn: 'you' });
    expect(
      await one({
        ...combined,
        parts: [first, { ...second, waits: [{ workItemId: first.id, state: 'ended' }] }],
      }),
    ).toMatchObject({ label: 'Needs attention' });
    expect(
      await one({
        ...combined,
        parts: [first, { ...second, waits: [{ workItemId: first.id, state: 'merged' }] }],
      }),
    ).toMatchObject({ label: 'In progress', waitingOn: null });
  });

  it('reports done and released across every part', async () => {
    const first = request({ state: 'done', changeRequestIds: ['a'] });
    const second = request({ state: 'done', changeRequestIds: ['b'] });
    const combined = { ...first, parts: [first, second] };
    releases.answers.set('a', { state: 'released', at: at(1) });
    releases.answers.set('b', { state: 'not_released' });
    expect(await one(combined)).toMatchObject({
      bucket: 'done',
      released: { state: 'not_released' },
    });
    releases.answers.set('b', { state: 'released', at: at(4) });
    expect(await one(combined)).toMatchObject({
      bucket: 'done',
      released: { state: 'released', at: at(4) },
    });
  });
  it('names the nine stations in order', () => {
    expect(progress.stations().map((station) => station.id)).toEqual([...STATION_IDS]);
    expect(progress.stations().every((station) => station.name.length > 0)).toBe(true);
  });

  it.each([
    ...CURRENT_STEP.entries(),
  ])('places a change at %s: done before it, current there, ahead after', async (station, activityType) => {
    const item = change(station, {
      step: { activityType, label: 'x' },
      state: station === 'queued' ? 'queued' : 'moving',
    });
    live(item);
    const status = await one(request({ changeRequestIds: [item.id] }));
    const index = STATION_IDS.indexOf(station);
    expect(status).toEqual({
      bucket: 'in_flight',
      label: progress.stations().at(index)?.name,
      station,
      waitingOn: null,
      changedAt: at(5),
      sentence: expect.any(String) as string,
      stations: STATION_IDS.map((id, at_) => {
        if (at_ === index) return { id, state: 'current' };
        return { id, state: at_ < index ? 'done' : 'ahead' };
      }),
      released: { state: 'unavailable', at: null },
      computedAt: NOW.toISOString(),
      upToDate: true,
    });
    expect(status.sentence.length).toBeGreaterThan(10);
  });

  it('reads every Delivery wait as "With the delivery team", never as "needs you"', async () => {
    for (const state of ['yours', 'stuck', 'held', 'paused'] as const) {
      const item = change('design_review', { state });
      live(item);
      const status = await one(request({ changeRequestIds: [item.id] }));
      expect(status).toMatchObject({
        bucket: 'in_flight',
        label: WITH_DELIVERY,
        station: 'design_review',
        waitingOn: 'delivery',
      });
    }
    const intake = {
      type: 'intake',
      id: randomUUID(),
      workItemId: randomUUID(),
      station: 'intake',
      state: 'yours',
      since: at(2),
    } as InFlightIntakeItem;
    live(intake);
    expect(await one(request({ id: intake.workItemId, state: 'todo' }))).toMatchObject({
      bucket: 'not_started',
      label: WITH_DELIVERY,
      station: 'intake',
      waitingOn: 'delivery',
      changedAt: at(2),
    });
    live({ ...intake, state: 'moving' });
    expect(await one(request({ id: intake.workItemId, state: 'todo' }))).toMatchObject({
      label: 'Intake',
      waitingOn: null,
    });
  });

  it('says "Needs you" while a product question is open, and never on a closed request or an idea', async () => {
    const item = change('design_review', { state: 'yours' });
    live(item);
    expect(await one(request({ changeRequestIds: [item.id], question: 'you' }))).toMatchObject({
      bucket: 'in_flight',
      label: 'Needs you',
      station: 'design_review',
      waitingOn: 'you',
      sentence: 'A question is waiting for your answer.',
    });
    expect(await one(request({ state: 'todo', question: 'you' }))).toMatchObject({
      bucket: 'not_started',
      label: 'Needs you',
      waitingOn: 'you',
    });
    for (const closed of [
      request({ state: 'done', question: 'you' }),
      request({ state: 'canceled', question: 'you' }),
      request({ kind: 'idea', state: null, question: 'you' }),
    ])
      expect((await one(closed)).waitingOn).toBeNull();
  });

  it('says a sent-back step in the sentence, from the round the step is in', async () => {
    const item = change('design', {
      step: { activityType: 'solution_architect', label: 'x', cycle: { number: 3, of: 4 } },
    });
    live(item);
    const status = await one(request({ changeRequestIds: [item.id] }));
    expect(status.sentence).toBe(
      'The design is being written: what will change and how it fits what is there. It was sent back 2 times.',
    );
  });

  it('gives a request with no change its bucket and label from its kind and state', async () => {
    expect(await one(request({ state: 'todo' }))).toMatchObject({
      bucket: 'not_started',
      label: 'Not started',
      station: null,
      released: { state: 'not_released', at: null },
      upToDate: true,
    });
    expect(await one(request({ state: 'in_progress' }))).toMatchObject({
      bucket: 'in_flight',
      label: 'In progress',
    });
    expect(await one(request({ kind: 'idea', state: null }))).toMatchObject({
      bucket: 'not_started',
      label: 'Idea',
    });
    const done = await one(request({ state: 'done' }));
    expect(done).toMatchObject({ bucket: 'done', label: 'Done', station: 'done' });
    expect(done.stations.every((station) => station.state === 'done')).toBe(true);
    const canceled = await one(request({ kind: 'bug', state: 'canceled' }));
    expect(canceled).toMatchObject({ bucket: 'done', label: 'Canceled', station: null });
    expect(canceled.stations.every((station) => station.state === 'skipped')).toBe(true);
  });

  it('takes the change furthest behind as the status of a request with several', async () => {
    const ahead = change('build', { step: { activityType: 'developer', label: 'x' } });
    const behind = change('design', {
      step: { activityType: 'solution_architect', label: 'x' },
      lastProgressAt: at(9),
    });
    const merged = change('done', {
      state: 'done',
      done: { merged: true, prUrl: null, mergeSha: 'x', at: at(3) },
    });
    live(ahead, behind, merged);
    const asked = request({ changeRequestIds: [merged.id, ahead.id, behind.id] });
    expect(await one(asked)).toMatchObject({
      station: 'design',
      label: 'Design',
      changedAt: at(9),
    });
    const workflow = await progress.workflowOf(CUSTOMER, asked, EVERYONE);
    expect(workflow.changes).toHaveLength(3);
    expect(
      workflow.changes.map(
        (entry) => entry.stations.find((station) => station.state === 'current')?.id ?? null,
      ),
    ).toEqual([null, 'build', 'design']);
  });

  it('reads a failed change and one finished with its pull request open', async () => {
    const failed = randomUUID();
    histories.set(failed, { ending: 'failed', activities: [] });
    expect(await one(request({ changeRequestIds: [failed] }))).toMatchObject({
      bucket: 'in_flight',
      label: WITH_DELIVERY,
      waitingOn: 'delivery',
    });
    const open = change('done', {
      state: 'done',
      done: { merged: false, prUrl: 'x', mergeSha: null, at: at(3) },
    });
    live(open);
    expect(await one(request({ changeRequestIds: [open.id] }))).toMatchObject({
      bucket: 'in_flight',
      label: 'Waiting to be merged',
      station: 'done',
    });
    const completed = randomUUID();
    histories.set(completed, { ending: 'completed', activities: [] });
    live();
    expect(await one(request({ changeRequestIds: [completed] }))).toMatchObject({
      bucket: 'in_flight',
      label: 'Waiting to be marked done',
      station: 'done',
      waitingOn: null,
      close: 'owner',
      upToDate: true,
    });
    expect(
      await one({ ...request({ changeRequestIds: [completed] }), canClose: true }),
    ).toMatchObject({
      bucket: 'in_flight',
      label: 'Waiting for you to mark it done',
      waitingOn: 'you',
      close: 'you',
    });
  });

  it('asks for a request of several parts to be marked done only when every part has finished', async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    histories.set(first, { ending: 'completed', activities: [] });
    histories.set(second, { ending: 'completed', activities: [] });
    const moving = change('build');
    live(moving);
    const parts = (last: string) => ({
      ...request(),
      canClose: true,
      parts: [
        { ...request({ changeRequestIds: [first] }), id: 'part-1' },
        { ...request({ changeRequestIds: [last] }), id: 'part-2' },
      ],
    });
    const early = await one(parts(moving.id));
    expect(early.close).toBeUndefined();
    expect(early.waitingOn).toBeNull();
    expect(await one(parts(second))).toMatchObject({ waitingOn: 'you', close: 'you' });
  });

  it('carries released from the release answers: all changes, or not', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    releases.answers.set(a, { state: 'released', at: at(30) });
    releases.answers.set(b, { state: 'not_released' });
    expect((await one(request({ state: 'done', changeRequestIds: [a] }))).released).toEqual({
      state: 'released',
      at: at(30),
    });
    expect((await one(request({ state: 'done', changeRequestIds: [a, b] }))).released).toEqual({
      state: 'not_released',
      at: null,
    });
    releases.answers.set(b, { state: 'unavailable' });
    expect((await one(request({ state: 'done', changeRequestIds: [a, b] }))).released).toEqual({
      state: 'unavailable',
      at: null,
    });
  });

  it('says when it is not up to date: the view unavailable, holding, or a change it cannot place', async () => {
    const item = change('build');
    snapshot = new Error('down');
    const unread = await one(request({ changeRequestIds: [item.id] }));
    expect(unread).toMatchObject({ upToDate: false, bucket: 'in_flight', label: 'In progress' });
    expect(unread.computedAt).toBe(NOW.toISOString());
    expect(warned).toContain('product_progress.in_flight_unavailable');
    snapshot = { items: [item], holding: true, unreadable: [] };
    expect((await one(request({ changeRequestIds: [item.id] }))).upToDate).toBe(false);
    const lost = randomUUID();
    snapshot = { items: [], holding: false, unreadable: [lost] };
    expect((await one(request({ changeRequestIds: [lost] }))).upToDate).toBe(false);
    expect((await one(request({ state: 'done', changeRequestIds: [lost] }))).upToDate).toBe(true);
  });

  it('lists the workflow of a change: finished activities, a skipped step, the running one', async () => {
    const item = change('build', {
      step: {
        activityType: 'developer',
        label: 'x',
        phase: { number: 2, of: 3 },
      },
    });
    live(item);
    histories.set(item.id, {
      ending: 'open',
      activities: [
        finished('design', 'solution_architect', {
          rounds: 2,
          startedAt: at(0),
          finishedAt: at(3),
        }),
        finished('design', 'detailed_design', { outcome: 'skipped', rounds: 0 }),
        finished('design_review', 'detailed_design_review_l1', { outcome: 'skipped', rounds: 0 }),
        finished('plan', 'release_planner', { startedAt: at(4), finishedAt: at(5) }),
        finished('plan_review', 'plan_review_l2', { startedAt: at(5), finishedAt: null }),
        finished('build', 'developer', { phaseNumber: 1, startedAt: at(6), finishedAt: at(9) }),
        finished('build', 'local_verification', {
          phaseNumber: 1,
          startedAt: at(7),
          finishedAt: at(8),
        }),
        finished('build', 'phase_committer', {
          phaseNumber: 1,
          startedAt: at(9),
          finishedAt: at(10),
        }),
        finished('build', 'remote_ci', { phaseNumber: 1, startedAt: at(8), finishedAt: null }),
      ],
    });
    releases.answers.set(item.id, { state: 'not_released' });
    const workflow = await progress.workflowOf(
      CUSTOMER,
      request({ changeRequestIds: [item.id] }),
      EVERYONE,
    );
    expect(workflow).toMatchObject({ computedAt: NOW.toISOString(), upToDate: true });
    const [only] = workflow.changes;
    expect(only?.released).toEqual({ state: 'not_released', at: null });
    const stations = new Map(only?.stations.map((station) => [station.id, station]));
    expect(only?.stations.map((station) => station.id)).toEqual([...STATION_IDS]);
    expect(only?.stations.map((station) => station.state)).toEqual([
      'done',
      'done',
      'done',
      'skipped',
      'done',
      'done',
      'current',
      'ahead',
      'ahead',
    ]);
    expect(stations.get('design')?.activities).toEqual([
      {
        name: 'Design',
        outcome: 'done',
        happened: 'The design was written. It was sent back once. That was on 2026-12-01.',
        decided: 'How the request will be met.',
        next: 'The design is reviewed.',
        means: 'Nothing is needed from you.',
        finishedAt: at(3),
        rounds: 2,
        sideBySide: false,
      },
      {
        name: 'Detailed design',
        outcome: 'skipped',
        happened: '"Export the list" did not need this step.',
        decided: 'The step was left out.',
        next: 'The detailed design is reviewed.',
        means: 'Nothing is needed from you.',
        finishedAt: null,
        rounds: 0,
        sideBySide: false,
      },
    ]);
    const build = stations.get('build')?.activities ?? [];
    expect(build.map((entry) => [entry.name, entry.outcome, entry.sideBySide])).toEqual([
      ['Building, part 1', 'done', true],
      ['Checks, part 1', 'done', true],
      ['Saving the part, part 1', 'done', false],
      ['Automated checks, part 1', 'done', false],
      ['Building, part 2', 'running', false],
    ]);
    expect(stations.get('plan_review')?.activities.at(0)).toMatchObject({
      finishedAt: null,
      sideBySide: false,
    });
  });

  it('uses the recorded start and running activity even before the live view catches up', async () => {
    const id = randomUUID();
    histories.set(id, {
      ending: 'open',
      startedAt: at(1),
      activities: [],
      running: {
        station: 'design',
        activityType: 'solution_architect',
        phaseNumber: null,
        startedAt: at(3),
        rounds: 1,
      },
    });
    const asked = request({ changeRequestIds: [id] });
    const workflow = await progress.workflowOf(CUSTOMER, asked, EVERYONE);
    const [change] = workflow.changes;
    expect(change).toMatchObject({
      startedAt: at(1),
      status: { station: 'design', upToDate: false },
    });
    expect(change?.stations.find((s) => s.id === 'design')).toMatchObject({
      state: 'current',
      summary: 'The design is being written: what will change and how it fits what is there.',
      activities: [{ outcome: 'running', name: 'Design' }],
    });
    expect((await one(asked)).station).toBe('design');
  });

  it('lists a finished change with every station done, and no change as no workflow', async () => {
    const id = randomUUID();
    histories.set(id, {
      ending: 'completed',
      activities: [finished('final_review', 'cr_closer', { startedAt: at(1), finishedAt: at(2) })],
    });
    const workflow = await progress.workflowOf(
      CUSTOMER,
      request({ changeRequestIds: [id] }),
      EVERYONE,
    );
    expect(workflow.upToDate).toBe(true);
    expect(workflow.changes[0]?.startedAt).toBeNull();
    expect(workflow.changes.at(0)?.stations.every((station) => station.state === 'done')).toBe(
      true,
    );
    expect(await progress.workflowOf(CUSTOMER, request(), EVERYONE)).toEqual({
      changes: [],
      computedAt: NOW.toISOString(),
      upToDate: true,
    });
    const unknown = await progress.workflowOf(
      CUSTOMER,
      request({ changeRequestIds: [randomUUID()] }),
      EVERYONE,
    );
    expect(unknown.upToDate).toBe(false);
  });
});

function activityTypes(): string[] {
  const found = new Set<string>();
  for (const kind of ['cr', 'phase'] as const) {
    for (const step of buildDefaultDefinition(kind).steps) {
      if (step.kind === 'activity') found.add(step.activityType);
      if (step.kind === 'gate_cycle') {
        found.add(step.config.producerActivityType);
        for (const validator of step.config.validatorActivityTypes) found.add(validator);
      }
    }
  }
  return [...found];
}

describe('the templates', () => {
  const OUTCOMES = ['running', 'done', 'skipped', 'failed'] as const;
  const facts = { title: 'Export the list', rounds: 3, phase: 2, date: '2026-12-01' };

  it('has a template for every activity in the step tables', () => {
    const missing = activityTypes().filter((type) => !TEMPLATES.has(templateKey(type)));
    expect(missing).toEqual([]);
  });

  it('covers a new activity with the default sentences', () => {
    expect(templateOf('something_new')).toBe(DEFAULT_TEMPLATE);
    for (const outcome of OUTCOMES) {
      const said = sentencesOf('something_new', outcome, facts);
      expect(Object.values(said).every((sentence) => sentence.length > 0)).toBe(true);
    }
  });

  it('never says a path, a file name or a step id', () => {
    const types = [...TEMPLATES.keys(), 'something_new'];
    const said = types.flatMap((type) => [
      templateOf(type).name,
      ...OUTCOMES.flatMap((outcome) => {
        const { happened, decided, next, means } = sentencesOf(type, outcome, facts);
        return [happened, decided, next, means];
      }),
    ]);
    const forbidden = [/[/\\]/, /\.[a-z]{1,4}\b/, /default-/, /_/, /\bcr\b/i, /cycle/i];
    for (const sentence of said)
      for (const pattern of forbidden) expect(sentence).not.toMatch(pattern);
    for (const type of activityTypes()) expect(said.join('\n')).not.toContain(type);
  });
});

function areas(declared: string[], changed: string[] = [], designed?: string[]) {
  return {
    declared,
    changed: changed.map((areaId) => ({ areaId, files: 1, undeclared: false })),
    unclaimed: 0,
    ...(designed && { designed }),
  };
}

function progressWith(
  items: InFlightItem[],
  changed: Map<string, ChangedAreas>,
  repositories: { id: string; projectId: string }[],
) {
  return new ProductProgress({
    inFlight: () => Promise.resolve({ items, holding: false, unreadable: [] }),
    finished: () => new FakeFinishedActivities(),
    releases: () => new FakeCustomerReleaseAnswers(),
    changedAreas: (ids) =>
      Promise.resolve(new Map([...changed].filter(([id]) => ids.includes(id)))),
    repositories: () => Promise.resolve(repositories),
  });
}

describe("a request's functional areas", () => {
  const repoA = randomUUID();
  const repoB = randomUUID();
  const repoC = randomUUID();
  const project = randomUUID();
  const other = randomUUID();
  it('keeps the same area id apart in two repositories of one project', async () => {
    const live = change('build', { id: 'a', repositoryId: repoA, areas: areas(['api']) });
    const done = new Map<string, ChangedAreas>([
      ['b', { repositoryId: repoB, areas: areas(['ui'], ['api']) }],
    ]);
    const asked = request({ changeRequestIds: ['a', 'b'] });
    const found = await progressWith([live], done, [
      { id: repoA, projectId: project },
      { id: repoB, projectId: project },
    ]).functionalAreasOf(CUSTOMER, [asked], EVERYONE);
    expect(found.get(asked.id)).toEqual([
      { projectId: project, repositoryId: repoA, id: 'api' },
      { projectId: project, repositoryId: repoB, id: 'api' },
      { projectId: project, repositoryId: repoB, id: 'ui' },
    ]);
  });

  it('answers empty for undetermined requests beside determined ones', async () => {
    const live = change('design', {
      id: 'a',
      repositoryId: repoA,
      areas: areas([], [], ['billing']),
    });
    const blank = change('queued', { id: 'c', repositoryId: repoA, areas: areas([]) });
    const determined = request({ changeRequestIds: ['a'] });
    const undetermined = request({ changeRequestIds: ['c'] });
    const none = request();
    const found = await progressWith([live, blank], new Map(), [
      { id: repoA, projectId: other },
    ]).functionalAreasOf(CUSTOMER, [determined, undetermined, none], EVERYONE);
    expect(found.get(determined.id)).toEqual([
      { projectId: other, repositoryId: repoA, id: 'billing' },
    ]);
    expect(found.get(undetermined.id)).toEqual([]);
    expect(found.get(none.id)).toEqual([]);
  });

  it('gives nothing for a repository with no code map', async () => {
    const done = new Map<string, ChangedAreas>([['a', { repositoryId: repoC, areas: areas([]) }]]);
    const asked = request({ changeRequestIds: ['a'] });
    const found = await progressWith([], done, [
      { id: repoC, projectId: project },
    ]).functionalAreasOf(CUSTOMER, [asked], EVERYONE);
    expect(found.get(asked.id)).toEqual([]);
  });

  it('reads every part of a grouped request', async () => {
    const first = request({ changeRequestIds: ['a'] });
    const second = request({ changeRequestIds: ['b'] });
    const grouped = { ...first, parts: [first, second] };
    const done = new Map<string, ChangedAreas>([
      ['a', { repositoryId: repoA, areas: areas(['one']) }],
      ['b', { repositoryId: repoA, areas: areas(['two', 'one']) }],
    ]);
    const found = await progressWith([], done, [
      { id: repoA, projectId: project },
    ]).functionalAreasOf(CUSTOMER, [grouped], EVERYONE);
    expect(found.get(grouped.id)?.map((area) => area.id)).toEqual(['one', 'two']);
  });
});
