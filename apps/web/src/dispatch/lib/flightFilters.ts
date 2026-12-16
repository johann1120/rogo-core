// Shared URL filters for Delivery and Functional areas; per-person defaults use usePreference.
// How Delivery's list is grouped and folded is the `delivery.list` preference, not the URL.

import {
  type InFlightDone,
  inFlightDoneSchema,
  STATION_IDS,
  type StationId,
  type WorkItemKind,
  workItemKindSchema,
} from '@rogo/api-schemas';

export type FlightMode = 'pipeline' | 'areas';
export type GroupBy = 'work_item' | 'repository' | 'none';

/** What the State filter offers. Held is shown under Moving: it is running work an outage stopped. */
export const FILTER_STATES = ['yours', 'stuck', 'moving', 'queued', 'paused', 'done'] as const;
export type FilterState = (typeof FILTER_STATES)[number];

/** The default: open work only (decided item 5). */
export const OPEN_STATES: readonly FilterState[] = ['yours', 'stuck', 'moving', 'queued', 'paused'];

export interface FlightFilters {
  readonly mode: FlightMode;
  readonly q: string;
  readonly states: readonly FilterState[];
  /** The period Done covers, when `states` holds it. */
  readonly done: InFlightDone;
  readonly kinds: readonly WorkItemKind[];
  /** `repositoryId:functionalAreaId`; a parent covers its children. */
  readonly areas: readonly string[];
  readonly projects: readonly string[];
  readonly station: StationId | null;
  /** The Functional areas view's repository and area. */
  readonly repo: string | null;
  readonly area: string | null;
}

export const DEFAULT_VIEW: FlightFilters = {
  mode: 'pipeline',
  q: '',
  states: OPEN_STATES,
  done: 'today',
  kinds: [],
  areas: [],
  projects: [],
  station: null,
  repo: null,
  area: null,
};

/** Every key the view is kept under. */
export const VIEW_KEYS = [
  'view',
  'q',
  'state',
  'done',
  'kind',
  'areas',
  'project',
  'station',
  'repo',
  'area',
] as const;

// Set or cleared, as `useUrlState` writes it: `null` or `[]` removes the key.
export type ViewParams = Record<string, string | readonly string[] | null>;

function listOf(params: URLSearchParams, key: string): string[] {
  return params
    .getAll(key)
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value !== '');
}

function isFilterState(value: string): value is FilterState {
  return (FILTER_STATES as readonly string[]).includes(value);
}

function isStation(value: string): value is StationId {
  return (STATION_IDS as readonly string[]).includes(value);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

/** The view a URL holds; what it does not name is the default. */
export function readView(params: URLSearchParams): FlightFilters {
  const states = listOf(params, 'state').filter((value) => isFilterState(value));
  const done = inFlightDoneSchema.safeParse(params.get('done'));
  const station = params.get('station');
  return {
    mode: params.get('view') === 'areas' ? 'areas' : 'pipeline',
    q: params.get('q') ?? '',
    states: states.length > 0 ? FILTER_STATES.filter((s) => states.includes(s)) : OPEN_STATES,
    done: done.success ? done.data : 'today',
    kinds: listOf(params, 'kind').filter(
      (value): value is WorkItemKind => workItemKindSchema.safeParse(value).success,
    ),
    areas: listOf(params, 'areas'),
    projects: listOf(params, 'project'),
    station: station !== null && isStation(station) ? station : null,
    repo: params.get('repo'),
    area: params.get('area'),
  };
}

/** Whether the URL names any of the view (a visit that does is not restored from memory). */
export function viewInUrl(params: URLSearchParams): boolean {
  return VIEW_KEYS.some((key) => params.has(key));
}

/** The period the one read asks for: the view's, when State holds Done; null for open work only. */
export function wantedDone(view: Pick<FlightFilters, 'states' | 'done'>): InFlightDone | null {
  return view.states.includes('done') ? view.done : null;
}

/** Every key the view is kept under, set or cleared. */
export function viewParams(view: FlightFilters): ViewParams {
  return {
    view: view.mode === 'areas' ? 'areas' : null,
    q: view.q === '' ? null : view.q,
    state: sameSet(view.states, OPEN_STATES)
      ? null
      : FILTER_STATES.filter((s) => view.states.includes(s)),
    done: view.states.includes('done') && view.done !== 'today' ? view.done : null,
    kind: view.kinds,
    areas: view.areas,
    project: view.projects,
    station: view.station,
    repo: view.repo,
    area: view.area,
  };
}
