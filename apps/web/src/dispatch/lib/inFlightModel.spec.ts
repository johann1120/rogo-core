// Search, filter matching and stable ordering shared by Delivery and Areas survive the old list.
import type {
  InFlightHistoryItem,
  InFlightReadyWorkItem,
  InFlightLiveView as InFlightView,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import {
  CR,
  cr,
  INTAKE,
  inFlightView,
  minutesAgo,
  PROJECT_ADMIN,
  REPO_MVP,
  TREES,
  uid,
  WI,
} from '@/dispatch/features/in-flight/__fixtures__/inFlightView';
import {
  DEFAULT_VIEW,
  type FlightFilters,
  OPEN_STATES,
  readView,
  viewParams,
  wantedDone,
} from './flightFilters';
import {
  areaOptions,
  bucketOf,
  expandAreas,
  holdOrder,
  matches,
  naturalOrder,
  searchText,
} from './inFlightModel';

const byText = (a: string, b: string): number => a.localeCompare(b);
function filtered(view: InFlightView, filters: Partial<FlightFilters> = {}) {
  const value = { ...DEFAULT_VIEW, ...filters };
  const wantedAreas = value.areas.length === 0 ? null : expandAreas(value.areas, TREES);
  return view.items.filter((item) => matches(item, value, { view, wantedAreas }));
}
describe('stable work ordering', () => {
  it('orders work items by oldest work, then their planned CR position', () => {
    const view = inFlightView(),
      order = naturalOrder(view.items, 'work_item');
    expect(order.groups.slice(0, 3)).toEqual([WI.E7, WI.E8, WI.B23]);
    expect(
      order.items.filter((id) => view.items.find((item) => item.id === id)?.workItemId === WI.E7),
    ).toEqual([CR[41], CR[42]]);
  });
  it('holds a changed row in place and puts new work last', () => {
    const view = inFlightView(),
      before = naturalOrder(view.items, 'work_item'),
      after = naturalOrder(
        [
          ...view.items.map((item) =>
            item.id === CR[41] ? { ...item, enteredAt: minutesAgo(1) } : item,
          ),
          cr({ id: uid(900), number: 90, workItemId: WI.B17, enteredAt: minutesAgo(999) }),
        ],
        'work_item',
      );
    const held = holdOrder(before.items, after.items);
    expect(held.slice(0, before.items.length)).toEqual(before.items);
    expect(held.at(-1)).toBe(uid(900));
  });
  it('drops departed work without reordering survivors', () => {
    expect(holdOrder(['a', 'b', 'c'], ['c', 'b', 'd'])).toEqual(['b', 'c', 'd']);
  });
});
describe('shared search and filters', () => {
  it('matches CR numbers, title fragments and work-item numbers', () => {
    expect(filtered(inFlightView(), { q: 'cr-44' })).toHaveLength(1);
    expect(filtered(inFlightView(), { q: 'E-7' })).toHaveLength(2);
    expect(filtered(inFlightView(), { q: 'deploy guard' })).toHaveLength(1);
  });
  it('matches archived work-item labels supplied with full history outside the live window', () => {
    const item: InFlightHistoryItem = {
      type: 'change_request',
      id: uid(880),
      number: 880,
      displayNumber: 'CR-880',
      repositoryId: REPO_MVP,
      title: 'Old CR',
      status: 'failed',
      workItemId: uid(881),
      workItem: { id: uid(881), displayNumber: 'E-881', title: 'Historical epic' },
      state: null,
      outcome: 'failed',
      terminalAt: minutesAgo(1),
      prUrl: null,
      mergeSha: null,
      mergedAt: null,
    };
    expect(searchText(item, inFlightView())).toContain('e-881 historical epic');
  });
  it('expands parent areas without including siblings and applies work-item targets to intakes and CRs', () => {
    expect(
      filtered(inFlightView(), { areas: [`${REPO_MVP}:workflow`] })
        .map((item) => item.id)
        .toSorted(byText),
    ).toEqual([CR[41], CR[43]].toSorted(byText));
    expect(
      filtered(inFlightView(), { areas: [`${REPO_MVP}:deploy`] }).map((item) => item.id),
    ).toEqual([CR[45]]);
    expect(
      filtered(inFlightView(), { areas: [`${REPO_MVP}:orchestration`] }).map((item) => item.id),
    ).toEqual([CR[41], CR[42], CR[43]]);
    expect(
      filtered(inFlightView(), { areas: [`${REPO_MVP}:observability`] }).map((item) => item.id),
    ).toEqual([INTAKE.E19]);
  });
  it('narrows projects from repositories and intakes from work-item projects', () => {
    expect(
      filtered(inFlightView(), { projects: [PROJECT_ADMIN] })
        .map((item) => item.id)
        .toSorted(byText),
    ).toEqual([CR[42], CR[44], CR[47], INTAKE.RQ16].toSorted(byText));
    expect(
      filtered(inFlightView(), { kinds: ['bug'] })
        .filter((item) => item.state === 'stuck')
        .map((item) => item.id),
    ).toEqual([CR[43], CR[45]]);
  });
  it('places held under Moving and applies the same kind/project filters to ready-to-close work', () => {
    expect(bucketOf('held')).toBe('moving');
    const view = inFlightView();
    const ready: InFlightReadyWorkItem = {
      type: 'work_item_ready',
      id: WI.E7,
      number: 7,
      displayNumber: 'E-7',
      title: 'Ready epic',
      state: 'yours',
      workItemId: WI.E7,
      since: minutesAgo(1),
      href: '/work-items?item=E-7',
    };
    expect(
      matches(ready, { ...DEFAULT_VIEW, q: 'ready', kinds: ['epic'] }, { view, wantedAreas: null }),
    ).toBe(true);
    expect(matches(ready, { ...DEFAULT_VIEW, kinds: ['bug'] }, { view, wantedAreas: null })).toBe(
      false,
    );
  });
  it('offers touched areas in tree order with the parent counted once per item', () => {
    const options = areaOptions(inFlightView(), DEFAULT_VIEW, TREES);
    const workflow = options.find((option) => option.value === `${REPO_MVP}:workflow`),
      orchestration = options.find((option) => option.value === `${REPO_MVP}:orchestration`);
    if (workflow === undefined || orchestration === undefined)
      throw new Error('Missing area option');
    expect(workflow.label).toBe('Workflow');
    expect(orchestration.count).toBeGreaterThanOrEqual(workflow.count);
    expect(options.indexOf(orchestration)).toBeLessThan(options.indexOf(workflow));
  });
});
describe('shared URL filters', () => {
  it('defaults to open states and writes no redundant state parameter', () => {
    const view = readView(new URLSearchParams());
    expect(view.states).toEqual(OPEN_STATES);
    expect(viewParams(view)['state']).toBeNull();
    expect(wantedDone(view)).toBeNull();
  });
  it('keeps explicit search/state/area links and the Areas read period', () => {
    const view = readView(
      new URLSearchParams({
        q: 'E-7',
        state: 'done',
        done: '7d',
        view: 'areas',
        areas: `${REPO_MVP}:workflow`,
      }),
    );
    expect(view.q).toBe('E-7');
    expect(view.states).toEqual(['done']);
    expect(wantedDone(view)).toBe('7d');
    expect(viewParams(view)).toMatchObject({
      q: 'E-7',
      state: ['done'],
      done: '7d',
      view: 'areas',
      areas: [`${REPO_MVP}:workflow`],
    });
  });
});
