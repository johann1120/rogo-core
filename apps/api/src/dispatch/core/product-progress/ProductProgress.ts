import {
  functionalAreasOf,
  type InFlightChangeRequestItem,
  type InFlightIntakeItem,
  type InFlightItem,
  STATION_IDS,
  STATIONS,
  type StationId,
  stationIndex,
} from '@rogo/api-schemas';
import type {
  SiteActivity,
  SiteReleased,
  SiteStation,
  SiteStationState,
  SiteStatus,
  SiteWorkflow,
  SiteWorkflowStation,
} from '@rogo/site-api';
import {
  allReleased,
  type CustomerReleaseAnswer,
  type CustomerReleaseAnswers,
} from '../../../change-requests/core/ports/CustomerReleaseAnswers.port.js';
import type {
  ChangeHistory,
  FinishedActivities,
  FinishedActivity,
  RunningActivity,
} from '../../../change-requests/core/ports/FinishedActivities.port.js';
import type { ChangedAreas } from '../../../change-requests/core/ports/PipelineView.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type {
  ProgressPart,
  ProgressRequest,
  RequestFunctionalArea,
  RequestProgress,
} from '../ports/RequestProgress.port.js';
import {
  activityName,
  partsSummary,
  sentencesOf,
  type TemplateFacts,
  waitingForPart,
} from './templates.js';

export interface InFlightSnapshot {
  items: InFlightItem[];
  holding: boolean;
  unreadable: readonly string[];
}

export interface ProductProgressDeps {
  inFlight: (customerId: string, viewer: Viewer) => Promise<InFlightSnapshot>;
  finished: () => FinishedActivities;
  releases: () => CustomerReleaseAnswers;
  changedAreas: (changeRequestIds: string[]) => Promise<Map<string, ChangedAreas>>;
  repositories: (customerId: string) => Promise<readonly { id: string; projectId: string }[]>;
  verdictOf?: (customerId: string, intakeId: string) => Promise<string | null>;
  now?: () => Date;
  warn?: (message: string, fields: Record<string, unknown>) => void;
}

export const WITH_DELIVERY = 'With the delivery team';
const WAITING: ReadonlySet<string> = new Set(['yours', 'stuck', 'held', 'paused']);
const NOT_RELEASED: SiteReleased = { state: 'not_released', at: null };
const UNAVAILABLE: SiteReleased = { state: 'unavailable', at: null };

const STATION_SENTENCES: ReadonlyMap<StationId, string> = new Map<StationId, string>([
  ['intake', 'The request is being read and made clear.'],
  ['queued', 'The change is waiting for its turn.'],
  ['design', 'The design is being written.'],
  ['design_review', 'The design is being reviewed.'],
  ['plan', 'The work is being planned.'],
  ['plan_review', 'The plan is being reviewed.'],
  ['build', 'The change is being built.'],
  ['final_review', 'The whole change is being checked before it is merged.'],
  ['done', 'The change is finished.'],
]);

interface Live {
  items: Map<string, InFlightChangeRequestItem>;
  intakes: Map<string, InFlightIntakeItem>;
  startable: Set<string>;
  holding: boolean;
  unreadable: ReadonlySet<string>;
}

interface Change {
  id: string;
  live: InFlightChangeRequestItem | null;
  history: ChangeHistory | null;
}

interface Place {
  station: StationId;
  waiting: boolean;
  changedAt: string;
  sentence: string;
  start?: 'you' | 'itself';
}

function liveOf(snapshot: InFlightSnapshot): Live {
  const items = new Map<string, InFlightChangeRequestItem>();
  const intakes = new Map<string, InFlightIntakeItem>();
  for (const item of snapshot.items) {
    if (item.type === 'change_request') items.set(item.id, item);
    if (item.type === 'intake') intakes.set(item.workItemId, item);
  }
  return {
    items,
    intakes,
    startable: new Set(),
    holding: snapshot.holding,
    unreadable: new Set(snapshot.unreadable),
  };
}

function releasedOf(answer: CustomerReleaseAnswer | undefined): SiteReleased {
  if (answer === undefined) return UNAVAILABLE;
  return { state: answer.state, at: answer.state === 'released' ? answer.at : null };
}

function stationName(id: StationId): string {
  return STATIONS.find((station) => station.id === id)?.label ?? id;
}

function statesAt(current: StationId | null, all: SiteStationState): SiteStatus['stations'] {
  return STATION_IDS.map((id) => {
    if (current === null) return { id, state: all };
    const at = stationIndex(id) - stationIndex(current);
    if (at === 0) return { id, state: 'current' };
    return { id, state: at < 0 ? 'done' : 'ahead' };
  });
}

function finishedLive(item: InFlightChangeRequestItem): boolean {
  return item.state === 'done' || item.station === 'done';
}

function liveActivity(item: InFlightChangeRequestItem): RunningActivity | null {
  const { activityType, cycle, phase } = item.step;
  if (activityType === null || finishedLive(item)) return null;
  return {
    activityType,
    station: item.station,
    rounds: cycle?.number ?? 1,
    phaseNumber: phase?.number ?? null,
    startedAt: item.since,
  };
}

function placeOfActivity(activity: RunningActivity, title: string, changedAt: string): Place {
  return {
    station: activity.station,
    waiting: false,
    changedAt,
    sentence: runningOf(activity, title, false).happened,
  };
}

function placeOfChange(item: InFlightChangeRequestItem, title: string): Place {
  const activity = liveActivity(item);
  const changedAt = item.lastProgressAt ?? item.since;
  const place = activity
    ? placeOfActivity(activity, title, changedAt)
    : { station: item.station, changedAt, sentence: STATION_SENTENCES.get(item.station) ?? '' };
  return { ...place, waiting: WAITING.has(item.state) };
}

const START_SENTENCES: Readonly<Record<'manual' | 'auto', string>> = {
  manual: 'Waiting for you to start it.',
  auto: 'Starts by itself.',
};

function placeOfIntake(item: InFlightIntakeItem, start: 'manual' | 'auto' | undefined): Place {
  if (start !== undefined)
    return {
      station: 'intake',
      waiting: false,
      changedAt: item.since,
      sentence: start === 'auto' ? START_SENTENCES.auto : START_SENTENCES.manual,
      start: start === 'auto' ? 'itself' : 'you',
    };
  return {
    station: 'intake',
    waiting: item.state === 'yours',
    changedAt: item.since,
    sentence: STATION_SENTENCES.get('intake') ?? '',
  };
}

function onHold(status: SiteStatus, held: ProgressPart['held']): SiteStatus {
  if (held === undefined || status.bucket === 'done') return status;
  return {
    ...status,
    label: 'On hold',
    held: true,
    waitingOn: null,
    sentence: `On hold by ${held.by}.`,
    changedAt: held.at,
  };
}

function furthestBehind(places: readonly Place[]): Place | null {
  return places.toSorted((a, b) => stationIndex(a.station) - stationIndex(b.station)).at(0) ?? null;
}

function dayOf(iso: string | null): string | null {
  return iso === null ? null : iso.slice(0, 10);
}

function overlaps(a: FinishedActivity, b: FinishedActivity): boolean {
  if (!a.startedAt || !a.finishedAt || !b.startedAt || !b.finishedAt) return false;
  return a.startedAt < b.finishedAt && b.startedAt < a.finishedAt;
}

function activityOf(
  activity: FinishedActivity,
  beside: readonly FinishedActivity[],
  title: string,
): SiteActivity {
  const facts: TemplateFacts = {
    title,
    rounds: activity.rounds,
    phase: activity.phaseNumber,
    date: dayOf(activity.finishedAt),
  };
  return {
    name: activityName(activity.activityType, facts),
    outcome: activity.outcome,
    ...sentencesOf(activity.activityType, activity.outcome, facts),
    finishedAt: activity.finishedAt,
    rounds: activity.rounds,
    sideBySide: beside.some((other) => other !== activity && overlaps(activity, other)),
  };
}

function runningOf(activity: RunningActivity, title: string, stuck: boolean): SiteActivity {
  const facts: TemplateFacts = {
    title,
    rounds: activity.rounds,
    phase: activity.phaseNumber,
    date: null,
  };
  const outcome = stuck ? 'failed' : 'running';
  return {
    name: activityName(activity.activityType, facts),
    outcome,
    ...sentencesOf(activity.activityType, outcome, facts),
    finishedAt: null,
    rounds: facts.rounds,
    sideBySide: false,
  };
}

function currentOf(change: Change): StationId | null {
  if (change.live) return finishedLive(change.live) ? null : change.live.station;
  return change.history?.running?.station ?? null;
}

function stationState(
  id: StationId,
  change: Change,
  activities: readonly SiteActivity[],
): SiteStationState {
  const current = currentOf(change);
  if (current === id) return 'current';
  if (activities.length > 0 && activities.every((activity) => activity.outcome === 'skipped'))
    return 'skipped';
  const finished =
    (change.live !== null && finishedLive(change.live)) || change.history?.ending === 'completed';
  if (finished) return 'done';
  if (current !== null) return stationIndex(id) < stationIndex(current) ? 'done' : 'ahead';
  return activities.length > 0 ? 'done' : 'ahead';
}

function stationSummary(id: StationId, state: SiteStationState): string {
  if (state === 'current') return STATION_SENTENCES.get(id) ?? 'This step is in progress.';
  if (state === 'done') return 'This step is finished.';
  if (state === 'skipped') return 'This step was not needed.';
  return 'This step has not started yet.';
}

function stationsOf(change: Change, title: string): SiteWorkflowStation[] {
  const finished = change.history?.activities ?? [];
  const recorded = change.history?.running;
  const running = change.live ? (liveActivity(change.live) ?? recorded) : recorded;
  return STATIONS.map((station) => {
    const here = finished.filter((activity) => activity.station === station.id);
    const activities = here.map((activity) => activityOf(activity, here, title));
    if (running?.station === station.id && currentOf(change) === station.id)
      activities.push(runningOf(running, title, change.live?.state === 'stuck'));
    const state = stationState(station.id, change, activities);
    const summary = activities.at(-1)?.happened ?? stationSummary(station.id, state);
    return { id: station.id, name: station.label, state, summary, activities };
  });
}

type Placed = Pick<SiteStatus, 'bucket' | 'label' | 'station' | 'sentence' | 'stations'> &
  Partial<Pick<SiteStatus, 'waitingOn' | 'changedAt' | 'start' | 'close'>>;

const DELIVERY_WAIT = {
  label: WITH_DELIVERY,
  waitingOn: 'delivery',
  sentence: 'This is with the delivery team. Nothing is needed from you.',
} as const;

const WITH_THE_TEAM: Placed = {
  ...DELIVERY_WAIT,
  bucket: 'in_flight',
  station: null,
  stations: statesAt(null, 'ahead'),
};

const NEEDS_YOU: Pick<SiteStatus, 'label' | 'waitingOn' | 'sentence'> = {
  label: 'Needs you',
  waitingOn: 'you',
  sentence: 'A question is waiting for your answer.',
};

const TO_CLOSE = {
  label: 'Waiting to be marked done',
  sentence: 'The work is finished and waits for the product owner to mark it done.',
  close: 'owner',
} as const;

const YOU_CLOSE = {
  label: 'Waiting for you to mark it done',
  waitingOn: 'you',
  sentence: 'The work is finished. Check it, then mark it done.',
  close: 'you',
} as const;

function atPlace(place: Place): Placed {
  return {
    bucket: place.station === 'intake' ? 'not_started' : 'in_flight',
    label: place.waiting ? WITH_DELIVERY : stationName(place.station),
    station: place.station,
    waitingOn: place.waiting ? 'delivery' : null,
    changedAt: place.changedAt,
    sentence: place.waiting ? WITH_THE_TEAM.sentence : place.sentence,
    stations: statesAt(place.station, 'ahead'),
    ...(place.start !== undefined && { start: place.start }),
  };
}

function finishing(unmerged: boolean): Placed {
  return {
    bucket: 'in_flight',
    station: 'done',
    stations: statesAt('done', 'done'),
    ...(unmerged
      ? {
          label: 'Waiting to be merged',
          sentence: 'The work is finished and waits to be merged.',
        }
      : TO_CLOSE),
  };
}

function forCloser(status: SiteStatus, request: ProgressRequest): SiteStatus {
  if (status.close === undefined || status.waitingOn !== null || status.held) return status;
  return request.canClose === true ? { ...status, ...YOU_CLOSE } : status;
}

function untouched(started: boolean): Placed {
  return {
    bucket: started ? 'in_flight' : 'not_started',
    label: started ? 'In progress' : 'Not started',
    station: null,
    sentence: started ? 'Work has started.' : 'No work has started yet.',
    stations: statesAt(null, 'ahead'),
  };
}

function members(request: ProgressRequest): readonly ProgressPart[] {
  return request.parts && request.parts.length > 1 ? request.parts : [request];
}

function partView(part: ProgressPart, parts: readonly ProgressPart[], status: SiteStatus) {
  const waits = part.waits ?? [];
  const prior = (state: 'waiting' | 'ended') =>
    parts.filter((candidate) =>
      waits.some((wait) => wait.state === state && wait.workItemId === candidate.id),
    );
  const waiting = prior('waiting');
  const ended = prior('ended');
  const earlier = ended[0] ?? waiting[0];
  const shown =
    earlier && status.bucket !== 'done' && status.waitingOn !== 'you'
      ? {
          ...status,
          ...waitingForPart(earlier.title, ended.length > 0),
          waitingOn: 'delivery' as const,
        }
      : status;
  return {
    id: part.id,
    title: part.title,
    waitsFor: waiting.map((p) => p.id),
    ended: ended.map((p) => p.id),
    status: shown,
  };
}

function overall(parts: NonNullable<SiteStatus['parts']>, released: SiteReleased): SiteStatus {
  const first = parts[0];
  if (!first) throw new Error('Missing request members');
  const statuses = parts.map((part) => part.status);
  const done = statuses.filter((s) => s.bucket === 'done');
  const allDone = done.length === parts.length;
  const started = statuses.some((s) => s.bucket !== 'not_started');
  const question = statuses.find((s) => s.waitingOn === 'you');
  const waiting =
    parts.find((p) => p.ended.length > 0 && p.status.waitingOn === 'delivery') ??
    parts.find((p) => p.waitsFor.length > 0 && p.status.waitingOn === 'delivery');
  const active =
    statuses.find((s) => s.bucket === 'in_flight') ?? statuses.find((s) => s.bucket !== 'done');
  const finished =
    statuses.some((s) => s.close !== undefined) &&
    statuses.every((s) => s.bucket === 'done' || s.close !== undefined);
  const base = question ?? active ?? statuses.find((s) => s.station === 'done') ?? first.status;
  const words = question ?? waiting?.status;
  const status: SiteStatus = {
    ...base,
    parts,
    released,
    changedAt:
      statuses
        .flatMap((s) => s.changedAt ?? [])
        .toSorted((a, b) => a.localeCompare(b))
        .at(-1) ?? null,
    upToDate: statuses.every((s) => s.upToDate),
    ...(started &&
      !allDone && { bucket: 'in_flight' as const, ...partsSummary(done.length, parts.length) }),
    ...(words && { label: words.label, sentence: words.sentence, waitingOn: words.waitingOn }),
    ...(finished && TO_CLOSE),
  };
  if (!finished) delete status.close;
  return status;
}

export class ProductProgress implements RequestProgress {
  constructor(private readonly deps: ProductProgressDeps) {}

  stations(): SiteStation[] {
    return STATIONS.map((station) => ({ id: station.id, name: station.label }));
  }

  private async live(customerId: string, viewer: Viewer): Promise<Live | null> {
    return this.deps.inFlight(customerId, viewer).then(
      (snapshot) => liveOf(snapshot),
      (error: unknown) => {
        this.deps.warn?.('product_progress.in_flight_unavailable', { err: error, customerId });
        return null;
      },
    );
  }

  private async startable(
    customerId: string,
    live: Live,
    open: readonly ProgressPart[],
  ): Promise<void> {
    const { verdictOf } = this.deps;
    if (verdictOf === undefined) return;
    const submitted = open.flatMap((request) => {
      const intake = live.intakes.get(request.id);
      return request.start !== undefined && intake?.status === 'submitted' ? [intake.id] : [];
    });
    const verdicts = await Promise.all(
      submitted.map((id) =>
        verdictOf(customerId, id).then(
          (verdict) => [id, verdict] as const,
          (error: unknown) => {
            this.deps.warn?.('product_progress.verdict_unavailable', { err: error, customerId });
            return [id, null] as const;
          },
        ),
      ),
    );
    for (const [id, verdict] of verdicts) if (verdict === 'proceed') live.startable.add(id);
  }

  private async histories(ids: readonly string[]): Promise<Map<string, ChangeHistory> | null> {
    if (ids.length === 0) return new Map();
    return this.deps
      .finished()
      .of(ids)
      .then(
        (found) => found,
        (error: unknown) => {
          this.deps.warn?.('product_progress.history_unavailable', { err: error });
          return null;
        },
      );
  }

  private async releases(
    ids: readonly string[],
  ): Promise<Map<string, CustomerReleaseAnswer> | null> {
    if (ids.length === 0) return new Map();
    return this.deps
      .releases()
      .releasedOf(ids)
      .then(
        (found) => found,
        (error: unknown) => {
          this.deps.warn?.('product_progress.releases_unavailable', { err: error });
          return null;
        },
      );
  }

  private released(
    request: ProgressRequest,
    answers: Map<string, CustomerReleaseAnswer> | null,
  ): SiteReleased {
    if (request.changeRequestIds.length === 0) return NOT_RELEASED;
    if (answers === null) return UNAVAILABLE;
    const mine = request.changeRequestIds.map(
      (id): CustomerReleaseAnswer => answers.get(id) ?? { state: 'unavailable' },
    );
    return releasedOf(allReleased(mine));
  }

  private status(
    request: ProgressRequest,
    live: Live | null,
    histories: Map<string, ChangeHistory> | null,
    released: SiteReleased,
    computedAt: string,
  ): SiteStatus {
    const base = { released, computedAt, changedAt: request.changedAt, waitingOn: null };
    if (request.state === 'done')
      return {
        ...base,
        bucket: 'done',
        label: 'Done',
        station: 'done',
        sentence: 'This request is done.',
        stations: statesAt(null, 'done'),
        upToDate: true,
      };
    if (request.state === 'canceled')
      return {
        ...base,
        bucket: 'done',
        label: 'Canceled',
        station: null,
        sentence: 'This request was canceled.',
        stations: statesAt(null, 'skipped'),
        upToDate: true,
      };
    if (request.kind === 'idea')
      return {
        ...base,
        bucket: 'not_started',
        label: 'Idea',
        station: null,
        sentence: 'This is an idea. No work has started.',
        stations: statesAt(null, 'ahead'),
        upToDate: true,
      };
    const status: SiteStatus =
      live === null
        ? {
            ...base,
            bucket: request.state === 'in_progress' ? 'in_flight' : 'not_started',
            label: request.state === 'in_progress' ? 'In progress' : 'Not started',
            station: null,
            sentence: 'Where this request stands cannot be read right now.',
            stations: statesAt(null, 'ahead'),
            upToDate: false,
          }
        : onHold(this.open(request, live, histories, base), request.held);
    if (!request.question) return status;
    return { ...status, ...(request.question === 'you' ? NEEDS_YOU : DELIVERY_WAIT) };
  }

  private open(
    request: ProgressRequest,
    live: Live,
    histories: Map<string, ChangeHistory> | null,
    base: Pick<SiteStatus, 'released' | 'computedAt' | 'changedAt' | 'waitingOn'>,
  ): SiteStatus {
    const items = request.changeRequestIds.flatMap((id) => live.items.get(id) ?? []);
    const moving = items.filter((item) => !finishedLive(item));
    const intake = live.intakes.get(request.id);
    const absent = request.changeRequestIds.filter((id) => !live.items.has(id));
    const recorded = absent.flatMap((id) => histories?.get(id)?.running ?? []);
    const places = [
      ...moving.map((item) => placeOfChange(item, request.title)),
      ...recorded.map((activity) =>
        placeOfActivity(activity, request.title, activity.startedAt ?? request.changedAt),
      ),
      ...(intake
        ? [placeOfIntake(intake, live.startable.has(intake.id) ? request.start : undefined)]
        : []),
    ];
    const unknown = absent.some((id) => live.unreadable.has(id) || !histories?.has(id));
    const upToDate = !unknown && !live.holding && recorded.length === 0;
    const place = furthestBehind(places);
    if (place !== null) return { ...base, ...atPlace(place), upToDate };
    const endings = absent.map((id) => histories?.get(id)?.ending ?? 'open');
    if (endings.some((ending) => ending === 'failed' || ending === 'open'))
      return { ...base, ...WITH_THE_TEAM, upToDate };
    if (items.length > 0 || endings.includes('completed'))
      return { ...base, ...finishing(items.some((item) => item.done?.merged === false)), upToDate };
    return { ...base, ...untouched(request.state === 'in_progress'), upToDate };
  }

  async statusOf(
    customerId: string,
    requests: readonly ProgressRequest[],
    viewer: Viewer,
  ): Promise<Map<string, SiteStatus>> {
    const computedAt = (this.deps.now?.() ?? new Date()).toISOString();
    const inputs = requests.flatMap((request) => members(request));
    const open = inputs.filter(
      (request) => request.state !== 'done' && request.state !== 'canceled',
    );
    const live = open.length > 0 ? await this.live(customerId, viewer) : null;
    if (live !== null) await this.startable(customerId, live, open);
    const absent = open.flatMap((request) =>
      request.changeRequestIds.filter((id) => !live?.items.has(id)),
    );
    const all = inputs.flatMap((request) => request.changeRequestIds);
    const [histories, releases] = await Promise.all([
      this.histories(live === null ? [] : absent),
      this.releases(all),
    ]);
    return new Map(
      requests.map((request) => {
        const parts = members(request);
        const status = (part: ProgressPart) =>
          this.status(part, live, histories, this.released(part, releases), computedAt);
        if (parts.length === 1) return [request.id, forCloser(status(request), request)] as const;
        const released = this.released(
          { ...request, changeRequestIds: parts.flatMap((part) => part.changeRequestIds) },
          releases,
        );
        return [
          request.id,
          forCloser(
            onHold(
              overall(
                parts.map((part) => partView(part, parts, status(part))),
                released,
              ),
              request.held,
            ),
            request,
          ),
        ] as const;
      }),
    );
  }

  private async changed(ids: readonly string[]): Promise<Map<string, ChangedAreas>> {
    if (ids.length === 0) return new Map();
    return this.deps.changedAreas([...ids]).then(
      (found) => found,
      (error: unknown) => {
        this.deps.warn?.('product_progress.changed_areas_unavailable', { err: error });
        return new Map();
      },
    );
  }

  private async projectsOf(customerId: string): Promise<Map<string, string>> {
    return this.deps.repositories(customerId).then(
      (found) => new Map(found.map((repository) => [repository.id, repository.projectId])),
      (error: unknown) => {
        this.deps.warn?.('product_progress.repositories_unavailable', { err: error, customerId });
        return new Map<string, string>();
      },
    );
  }

  async functionalAreasOf(
    customerId: string,
    requests: readonly ProgressRequest[],
    viewer: Viewer,
  ): Promise<Map<string, RequestFunctionalArea[]>> {
    const idsOf = (request: ProgressRequest) =>
      members(request).flatMap((part) => part.changeRequestIds);
    const all = [...new Set(requests.flatMap((request) => idsOf(request)))];
    if (all.length === 0) return new Map(requests.map((request) => [request.id, []]));
    const [live, projects] = await Promise.all([
      this.live(customerId, viewer),
      this.projectsOf(customerId),
    ]);
    const changed = await this.changed(all.filter((id) => !live?.items.has(id)));
    const sourceOf = (id: string): ChangedAreas | undefined => {
      const item = live?.items.get(id);
      return item ? { repositoryId: item.repositoryId, areas: item.areas } : changed.get(id);
    };
    return new Map(
      requests.map((request) => {
        const seen = new Set<string>();
        const out: RequestFunctionalArea[] = [];
        for (const id of idsOf(request)) {
          const source = sourceOf(id);
          const projectId = source && projects.get(source.repositoryId);
          if (!source || projectId === undefined) continue;
          for (const areaId of functionalAreasOf(source.areas)) {
            const key = `${source.repositoryId}:${areaId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ projectId, repositoryId: source.repositoryId, id: areaId });
          }
        }
        return [request.id, out] as const;
      }),
    );
  }

  async workflowOf(
    customerId: string,
    request: ProgressRequest,
    viewer: Viewer,
  ): Promise<SiteWorkflow> {
    const computedAt = (this.deps.now?.() ?? new Date()).toISOString();
    const parts = members(request);
    const ids = parts.flatMap((part) => part.changeRequestIds);
    const owners = new Map(
      parts.flatMap((part) => part.changeRequestIds.map((id) => [id, part] as const)),
    );
    const [live, histories, releases] = await Promise.all([
      this.live(customerId, viewer),
      this.histories(ids),
      this.releases(ids),
    ]);
    const changes = ids.map(
      (id): Change => ({
        id,
        live: live?.items.get(id) ?? null,
        history: histories?.get(id) ?? null,
      }),
    );
    const unknown = changes.some(
      (change) =>
        change.history === null || (change.live === null && change.history.ending === 'open'),
    );
    const changeView = live && { ...live, intakes: new Map<string, InFlightIntakeItem>() };
    return {
      changes: changes.map((change) => {
        const startedAt = change.history?.startedAt ?? null;
        const released = releasedOf(releases?.get(change.id));
        const part = owners.get(change.id) ?? request;
        const stations = stationsOf(change, part.title);
        const input = { ...part, changeRequestIds: [change.id] };
        const status = this.status(input, changeView, histories, released, computedAt);
        const view = partView(part, parts, status);
        return {
          ...(parts.length > 1 && {
            partId: view.id,
            title: view.title,
            waitsFor: view.waitsFor,
            ended: view.ended,
          }),
          startedAt,
          released,
          stations,
          status: { ...view.status, stations: stations.map(({ id, state }) => ({ id, state })) },
        };
      }),
      computedAt,
      upToDate: live !== null && !live.holding && !unknown,
    };
  }
}
