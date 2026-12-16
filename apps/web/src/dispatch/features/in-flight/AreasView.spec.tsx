// @vitest-environment jsdom
// The Functional areas view: repositories as tabs with their counts; the tree
// with its counts, bars and chips, cross-cutting areas marked and files no
// area claims last; the answer for the whole repository until an area is
// picked, then for the area and the areas under it; a repository with no code
// map, an area gone from the map and a repository not the customer's each
// said plainly; the filters narrowing the tree and the answer; Done asking
// for finished work; and a re-read of the line reading both again. Across
// repositories (stage 4, 10): the first tab, the capabilities with their
// counts and chips naming each repository, the capability's answer over every
// member, the filters narrowing both, and none yet saying what to do.

import type {
  InFlightAreaAnswer,
  InFlightAreas,
  InFlightCapabilityAnswer,
} from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VIEW, type FlightFilters, OPEN_STATES } from '@/dispatch/lib/flightFilters';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import {
  CR,
  CUSTOMER,
  changeRequestRefs,
  inFlightAreas,
  inFlightView,
  orchestrationAnswer,
  PROJECT_ADMIN,
  REPO_ADMIN,
  REPO_MVP,
  REPO_SITE,
  repositoryAnswer,
  uid,
  WI,
} from './__fixtures__/inFlightView';
import { AreasView, type AreasViewProps } from './AreasView';

const UNKNOWN_REPO = uid(777);
const urls: string[] = [];

// Across repositories: Orchestration in rogo-mvp and Projections in rogo-admin, and a member of
// rogo-admin gone from its code map; Landing, with nothing on it.
const ORCHESTRATION = uid(900);
const LANDING = uid(901);

function capabilities(): InFlightAreas['capabilities'] {
  return [
    {
      id: ORCHESTRATION,
      name: 'Orchestration',
      members: [
        { repositoryId: REPO_MVP, functionalAreaId: 'orchestration' },
        { repositoryId: REPO_ADMIN, functionalAreaId: 'projections' },
        { repositoryId: REPO_ADMIN, functionalAreaId: 'old-landing' },
      ],
      count: 4,
      touches: [
        {
          kind: 'work_item',
          id: WI.E7,
          how: 'targets',
          repositoryId: REPO_MVP,
          functionalAreaId: 'orchestration',
        },
        {
          kind: 'change_request',
          id: CR[41],
          how: 'changed',
          files: 12,
          undeclared: false,
          repositoryId: REPO_MVP,
          functionalAreaId: 'orchestration',
        },
        {
          kind: 'change_request',
          id: CR[41],
          how: 'changed',
          files: 4,
          undeclared: false,
          repositoryId: REPO_MVP,
          functionalAreaId: 'workflow',
        },
        {
          kind: 'change_request',
          id: CR[43],
          how: 'declared',
          repositoryId: REPO_MVP,
          functionalAreaId: 'workflow',
        },
        {
          kind: 'change_request',
          id: CR[42],
          how: 'declared',
          repositoryId: REPO_ADMIN,
          functionalAreaId: 'projections',
        },
      ],
    },
    {
      id: LANDING,
      name: 'Landing',
      members: [{ repositoryId: REPO_ADMIN, functionalAreaId: 'landing' }],
      count: 0,
      touches: [],
    },
  ];
}

function capabilityAnswer(id: string): InFlightCapabilityAnswer {
  const none = { under: [], targets: [], changed: [], declared: [] };
  if (id === LANDING) {
    return {
      capability: { id, name: 'Landing' },
      members: [
        {
          repositoryId: REPO_ADMIN,
          repositoryName: 'rogo-admin',
          functionalAreaId: 'landing',
          area: { id: 'landing', name: 'Landing' },
          ...none,
        },
      ],
      workItems: {},
      changeRequests: {},
    };
  }
  return {
    capability: { id, name: 'Orchestration' },
    members: [
      {
        repositoryId: REPO_MVP,
        repositoryName: 'rogo-mvp',
        functionalAreaId: 'orchestration',
        area: { id: 'orchestration', name: 'Orchestration' },
        under: [{ id: 'workflow', name: 'Workflow' }],
        targets: [{ id: WI.E7, through: ['orchestration'] }],
        changed: [
          {
            id: CR[41],
            files: [
              { areaId: 'orchestration', files: 12, undeclared: false },
              { areaId: 'workflow', files: 4, undeclared: false },
            ],
          },
        ],
        declared: [{ id: CR[43], through: ['workflow'] }],
      },
      {
        repositoryId: REPO_ADMIN,
        repositoryName: 'rogo-admin',
        functionalAreaId: 'projections',
        area: { id: 'projections', name: 'Projections' },
        ...none,
        declared: [{ id: CR[42], through: ['projections'] }],
      },
      {
        repositoryId: REPO_ADMIN,
        repositoryName: 'rogo-admin',
        functionalAreaId: 'old-landing',
        area: null,
        ...none,
      },
    ],
    workItems: { [WI.E7]: inFlightAreas().workItems[WI.E7] ?? never() },
    changeRequests: changeRequestRefs(),
  };
}

function never(): never {
  throw new Error('fixture: no E-7');
}

let withCapabilities: InFlightAreas['capabilities'] = [];
// A deeper map for rogo-mvp than the fixture's; null: the fixture's.
let withAreas: InFlightAreas['areas'] | null = null;

function deep(id: string, name: string, parent: string, depth: number) {
  return { id, name, parent, depth, crossCutting: false, touches: [], count: 0 };
}

// The tree's rows, in the order shown.
function ids(): (string | undefined)[] {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="area-row"]')].map(
    (row) => row.dataset['area'],
  );
}

function respond(status: number, body: unknown): Response {
  return {
    ok: status === 200,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

const notFound = (message: string, details?: unknown) =>
  respond(404, { error: { code: 'NOT_FOUND', message, details } });

function areasFor(repositoryId: string | null): Response {
  if (repositoryId === UNKNOWN_REPO) return notFound('Repository is not the customer’s');
  if (repositoryId === REPO_SITE) {
    const site: InFlightAreas = inFlightAreas({
      repositoryId: REPO_SITE,
      hasCodeMap: false,
      refreshedAt: null,
      areas: [],
      unclaimed: [],
    });
    return respond(200, { data: site });
  }
  return respond(200, {
    data: inFlightAreas({
      capabilities: withCapabilities,
      ...(withAreas === null ? {} : { areas: withAreas }),
    }),
  });
}

function answerFor(areaId: string | null): Response {
  if (areaId === 'gone') {
    return notFound('Area gone is not in the code map of rogo-mvp', {
      refreshedAt: '2026-09-28T11:50:00.000Z',
    });
  }
  const answer: InFlightAreaAnswer =
    areaId === 'orchestration' ? orchestrationAnswer() : repositoryAnswer();
  return respond(200, { data: answer });
}

beforeEach(() => {
  urls.length = 0;
  withCapabilities = [];
  withAreas = null;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      urls.push(url);
      const parsed = new URL(url);
      if (parsed.pathname === '/api/in-flight/areas/capability') {
        const id = parsed.searchParams.get('capabilityId') ?? '';
        return Promise.resolve(respond(200, { data: capabilityAnswer(id) }));
      }
      if (parsed.pathname === '/api/in-flight/areas/answer') {
        return Promise.resolve(answerFor(parsed.searchParams.get('areaId')));
      }
      return Promise.resolve(areasFor(parsed.searchParams.get('repositoryId')));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function view(props: AreasViewProps) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <AreasView {...props} />
    </BrowserApiProvider>
  );
}

function renderView(
  over: Omit<Partial<AreasViewProps>, 'filters'> & { filters?: Partial<FlightFilters> } = {},
) {
  const onSelect = vi.fn();
  const props: AreasViewProps = {
    customerId: CUSTOMER,
    view: inFlightView(),
    repositoryId: null,
    areaId: null,
    revision: 0,
    onSelect,
    ...over,
    filters: { ...DEFAULT_VIEW, mode: 'areas', ...over.filters },
  };
  const result = render(view(props));
  return { ...result, onSelect, props };
}

function rowOf(areaId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-slot="area-row"][data-area="${areaId}"]`);
  if (row === null) throw new Error(`no row ${areaId}`);
  return row;
}

function countOf(areaId: string): string {
  return rowOf(areaId).querySelector('[data-slot="area-count"]')?.textContent ?? '';
}

const answer = () => screen.getByRole('complementary', { name: 'The answer' });

describe('AreasView — the tree', () => {
  it('shows the repositories as tabs with their counts, and the tree with counts, bars and chips', async () => {
    renderView();
    await screen.findByRole('list', { name: 'Functional areas of rogo-mvp' });
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Across repositories0',
      'rogo-mvp7',
      'rogo-admin1',
      'rogo-siteno map',
    ]);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('false');
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(countOf('orchestration')).toBe('3');
    expect(countOf('workflow')).toBe('2');
    const bar = (id: string) =>
      rowOf(id).querySelector<HTMLElement>('[data-slot="area-count"] span')?.style.width;
    expect(bar('orchestration')).toBe('1.5rem');
    expect(bar('workflow')).toBe('1rem');
    const chips = [
      ...rowOf('orchestration').querySelectorAll<HTMLElement>('[data-slot="area-touch"]'),
    ];
    expect(chips.map((chip) => chip.dataset['touch'])).toEqual(['targets', 'changed']);
    expect(rowOf('change-requests').querySelector('[data-undeclared]')).not.toBeNull();
    expect(rowOf('observability').textContent).toContain('cross-cutting');
    // Pin flipped by functional-area-hierarchy 4.5: "functional area", never "area" alone.
    expect(rowOf('').textContent).toContain('No functional area');
  });

  // functional-area-hierarchy 4.5: a deep map folds — the third level and below hidden, a
  // chevron on a row with functional areas under it, the picked one's ancestors open.
  it('folds a deep map, a chevron opening a row and its count holding what it hides', async () => {
    const base = inFlightAreas();
    withAreas = [
      ...base.areas.slice(0, 2),
      deep('engine', 'Engine', 'workflow', 2),
      deep('replay', 'Replay', 'engine', 3),
      ...base.areas.slice(2),
    ];
    renderView();
    await screen.findByRole('list', { name: 'Functional areas of rogo-mvp' });
    expect(ids()).toEqual([
      'orchestration',
      'workflow',
      'change-requests',
      'deploy',
      'observability',
      '',
    ]);
    expect(countOf('workflow')).toBe('2');
    const chevron = within(rowOf('workflow')).getByRole('button', {
      name: 'Show the functional areas under Workflow',
    });
    expect(chevron.getAttribute('aria-expanded')).toBe('false');
    expect(
      within(rowOf('orchestration'))
        .getByRole('button', { name: 'Hide the functional areas under Orchestration' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(
      within(rowOf('deploy')).queryByRole('button', { name: /functional areas under/ }),
    ).toBeNull();

    await userEvent.click(chevron);
    expect(ids()).toContain('engine');
    expect(ids()).not.toContain('replay');
    expect(chevron.getAttribute('aria-expanded')).toBe('true');
    cleanup();

    renderView({ areaId: 'replay' });
    await screen.findByRole('list', { name: 'Functional areas of rogo-mvp' });
    expect(ids().slice(0, 4)).toEqual(['orchestration', 'workflow', 'engine', 'replay']);
  });

  it('a tab picks its repository', async () => {
    const { onSelect } = renderView();
    await userEvent.click(await screen.findByRole('tab', { name: /rogo-admin/ }));
    expect(onSelect).toHaveBeenCalledWith(REPO_ADMIN, null);
  });

  it('a repository with no code map says so, and offers /rogo-code-map', async () => {
    renderView({ repositoryId: REPO_SITE });
    expect(await screen.findByText('rogo-site has no code map yet')).toBeTruthy();
    expect(screen.getByText('/rogo-code-map')).toBeTruthy();
    expect(within(answer()).getByText('Pick a repository with a code map.')).toBeTruthy();
    expect(urls.some((url) => url.includes('/areas/answer'))).toBe(false);
  });

  it('a repository in the link that is not the customer’s falls back, and says so', async () => {
    renderView({ repositoryId: UNKNOWN_REPO });
    expect(
      await screen.findByText(
        "The repository in the link is not this customer's; showing rogo-mvp.",
      ),
    ).toBeTruthy();
    expect(urls[0]).toContain(`repositoryId=${UNKNOWN_REPO}`);
    expect(urls[1]).toBe(`http://api.test/api/in-flight/areas?customerId=${CUSTOMER}`);
  });
});

describe('AreasView — the answer', () => {
  it('answers for the whole repository until an area is picked', async () => {
    renderView();
    expect(await within(answer()).findByRole('heading', { name: 'rogo-mvp' })).toBeTruthy();
    expect(answer().textContent).toContain('What open work touches');
    expect(answer().textContent).toContain('the whole repository');
    expect(
      within(answer()).getByText(
        '2 work items and 4 change requests. 3 of them have already changed files here.',
      ),
    ).toBeTruthy();
    const targets = within(answer()).getByRole('region', { name: 'Work items that target it' });
    expect(targets.textContent).toContain('through Orchestration');
    expect(targets.textContent).toContain('through Observability');
    const unclaimed = within(answer()).getByRole('region', {
      name: 'Changed files no functional area claims',
    });
    expect(unclaimed.textContent).toContain('CR-48');
    expect(unclaimed.textContent).toContain('2 files');
    expect(answer().textContent).toContain(
      'Amber: changed without declaring the functional area. A fact, not a finding.',
    );
    expect(urls.at(-1)).toBe(
      `http://api.test/api/in-flight/areas/answer?customerId=${CUSTOMER}&repositoryId=${REPO_MVP}`,
    );
  });

  it('picks an area, answers for it and the areas under it, and a second click lets it go', async () => {
    const first = renderView();
    await userEvent.click(await screen.findByRole('button', { name: 'Orchestration' }));
    expect(first.onSelect).toHaveBeenCalledWith(REPO_MVP, 'orchestration');
    cleanup();

    const { onSelect } = renderView({ areaId: 'orchestration' });
    expect(await within(answer()).findByRole('heading', { name: 'Orchestration' })).toBeTruthy();
    expect(answer().textContent).toContain('in rogo-mvp, and the 1 functional area under it');
    const picked = screen.getByRole('button', { name: 'Orchestration', pressed: true });
    const changed = within(answer()).getByRole('region', {
      name: 'Change requests that changed it',
    });
    expect(changed.textContent).toContain('CR-41');
    expect(changed.textContent).toContain('Orchestration12 files');
    const declared = within(answer()).getByRole('region', {
      name: 'Change requests that declared it, nothing committed here yet',
    });
    expect(declared.textContent).toContain('CR-43');
    expect(declared.textContent).toContain('Stuck');
    expect(declared.textContent).toContain('through Workflow');
    await userEvent.click(picked);
    expect(onSelect).toHaveBeenLastCalledWith(REPO_MVP, null);
    await userEvent.click(within(answer()).getByRole('button', { name: 'Everything in rogo-mvp' }));
    expect(onSelect).toHaveBeenLastCalledWith(REPO_MVP, null);
  });

  it('an area gone from the code map says when the map was read', async () => {
    const { onSelect } = renderView({ areaId: 'gone' });
    expect(await within(answer()).findByText('gone is no longer in the code map')).toBeTruthy();
    expect(answer().textContent).toContain('The map was read');
    await userEvent.click(
      within(answer()).getByRole('button', { name: 'Show the whole repository' }),
    );
    expect(onSelect).toHaveBeenCalledWith(REPO_MVP, null);
  });
});

describe('AreasView — the filters, Done and live', () => {
  it('Type narrows the tree’s counts and the answer', async () => {
    renderView({ filters: { kinds: ['bug'] } });
    await screen.findByRole('list', { name: 'Functional areas of rogo-mvp' });
    expect(countOf('orchestration')).toBe('1');
    expect(countOf('observability')).toBe('0');
    expect(
      await within(answer()).findByText(
        '0 work items and 2 change requests. 1 of them has already changed files here.',
      ),
    ).toBeTruthy();
    expect(
      within(answer()).queryByRole('region', { name: 'Work items that target it' }),
    ).toBeNull();
  });

  it('Project narrows the tabs to its repositories', async () => {
    renderView({ filters: { projects: [PROJECT_ADMIN] } });
    expect(
      await screen.findByText('rogo-mvp is not in the projects picked. Pick a repository above.'),
    ).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Across repositories0',
      'rogo-admin1',
      'rogo-siteno map',
    ]);
  });

  it('Done asks both reads for finished work, and the answer says work, not open work', async () => {
    renderView({ filters: { states: [...OPEN_STATES, 'done'], done: '7d' } });
    await within(answer()).findByRole('heading', { name: 'rogo-mvp' });
    expect(urls.every((url) => url.includes('done=7d'))).toBe(true);
    expect(answer().textContent).toContain('What work touches');
  });

  it('reads both again when the line reads again, keeping the answer on screen meanwhile', async () => {
    const { rerender, props } = renderView();
    await within(answer()).findByRole('heading', { name: 'rogo-mvp' });
    expect(urls).toHaveLength(2);
    rerender(view({ ...props, revision: 1 }));
    expect(within(answer()).getByRole('heading', { name: 'rogo-mvp' })).toBeTruthy();
    await vi.waitFor(() => {
      expect(urls).toHaveLength(4);
    });
  });
});

const capabilityRow = (id: string): HTMLElement => {
  const row = document.querySelector<HTMLElement>(
    `[data-slot="capability-row"][data-capability="${id}"]`,
  );
  if (row === null) throw new Error(`no capability row ${id}`);
  return row;
};

describe('AreasView — across repositories', () => {
  beforeEach(() => {
    withCapabilities = capabilities();
  });

  it('is the first tab, with the count of capabilities, and picks itself', async () => {
    const { onSelect } = renderView();
    const across = await screen.findByRole('tab', { name: /Across repositories/ });
    await vi.waitFor(() => {
      expect(across.textContent).toBe('Across repositories2');
    });
    expect(screen.getAllByRole('tab')[0]).toBe(across);
    await userEvent.click(across);
    expect(onSelect).toHaveBeenCalledWith('across', null);
  });

  it('lists the capabilities with their counts, bars and chips naming each repository', async () => {
    renderView({ repositoryId: 'across' });
    await screen.findByRole('list', { name: 'Capabilities' });
    expect(
      screen.getByRole('tab', { name: /Across repositories/ }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByRole('tab', { name: /rogo-mvp/ }).getAttribute('aria-selected')).toBe(
      'false',
    );
    const row = capabilityRow(ORCHESTRATION);
    expect(row.textContent).toContain('3 members, 2 repositories');
    expect(row.querySelector('[data-slot="area-count"]')?.textContent).toBe('4');
    expect(row.querySelector<HTMLElement>('[data-slot="area-count"] span')?.style.width).toBe(
      '1.5rem',
    );
    const chips = [...row.querySelectorAll<HTMLElement>('[data-slot="area-touch"]')];
    expect(chips.map((chip) => chip.dataset['touch'])).toEqual([
      'targets',
      'changed',
      'changed',
      'declared',
      'declared',
    ]);
    expect(chips.at(-1)?.textContent).toContain('rogo-admin');
    expect(chips.at(-1)?.title).toBe(
      'CR-42 ' +
        (changeRequestRefs()[CR[42]]?.title ?? '') +
        ': declared it in rogo-admin; nothing committed here yet',
    );
    expect(capabilityRow(LANDING).querySelector('[data-slot="area-count"]')?.textContent).toBe('0');
    expect(screen.getByRole('link', { name: 'Capabilities' }).getAttribute('href')).toBe(
      '/capabilities',
    );
    // The areas read asks for no repository; no repository's answer is read.
    expect(urls[0]).toBe(`http://api.test/api/in-flight/areas?customerId=${CUSTOMER}`);
    expect(urls.some((url) => url.includes('/areas/answer'))).toBe(false);
  });

  it('answers for the first capability: every member, in every repository, as one', async () => {
    renderView({ repositoryId: 'across' });
    expect(await within(answer()).findByRole('heading', { name: 'Orchestration' })).toBeTruthy();
    expect(urls.at(-1)).toBe(
      `http://api.test/api/in-flight/areas/capability?customerId=${CUSTOMER}&capabilityId=${ORCHESTRATION}`,
    );
    expect(answer().textContent).toContain(
      'a capability: Orchestration and the 1 functional area under it in rogo-mvp, Projections in rogo-admin and old-landing (not in the code map) in rogo-admin',
    );
    expect(
      within(answer()).getByText(
        '1 work item and 3 change requests. 1 of them has already changed files here.',
      ),
    ).toBeTruthy();
    const targets = within(answer()).getByRole('region', { name: 'Work items that target it' });
    expect(targets.textContent).toContain('through Orchestration in rogo-mvp');
    const changed = within(answer()).getByRole('region', {
      name: 'Change requests that changed it',
    });
    expect(changed.textContent).toContain('Orchestration12 files');
    expect(changed.textContent).toContain('Workflow4 files');
    expect(changed.textContent).toContain('rogo-mvp');
    const declared = within(answer()).getByRole('region', {
      name: 'Change requests that declared it, nothing committed here yet',
    });
    expect(declared.textContent).toContain('CR-43');
    expect(declared.textContent).toContain('CR-42');
    expect(declared.textContent).toContain('rogo-admin');
  });

  it('a row picks its capability, and the link’s capability is the one answered', async () => {
    const first = renderView({ repositoryId: 'across' });
    await screen.findByRole('list', { name: 'Capabilities' });
    await userEvent.click(screen.getByRole('button', { name: 'Landing' }));
    expect(first.onSelect).toHaveBeenCalledWith('across', LANDING);
    cleanup();

    urls.length = 0;
    renderView({ repositoryId: 'across', areaId: LANDING });
    expect(await within(answer()).findByRole('heading', { name: 'Landing' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Landing', pressed: true })).toBeTruthy();
    expect(within(answer()).getByText('No open work touches it.')).toBeTruthy();
    expect(urls.at(-1)).toContain(`capabilityId=${LANDING}`);
  });

  it('the search narrows the counts, the chips and the answer', async () => {
    renderView({ repositoryId: 'across', filters: { q: 'CR-42' } });
    await screen.findByRole('list', { name: 'Capabilities' });
    const row = capabilityRow(ORCHESTRATION);
    expect(row.querySelector('[data-slot="area-count"]')?.textContent).toBe('1');
    expect(row.querySelectorAll('[data-slot="area-touch"]')).toHaveLength(1);
    expect(await within(answer()).findByText('0 work items and 1 change request.')).toBeTruthy();
  });

  it('with no capability yet, says what to do and links to Capabilities', async () => {
    withCapabilities = [];
    renderView({ repositoryId: 'across' });
    expect(await screen.findByRole('heading', { name: 'No capabilities yet' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Capabilities' }).getAttribute('href')).toBe(
      '/capabilities',
    );
    expect(within(answer()).getByText('No capability yet.')).toBeTruthy();
    expect(urls.some((url) => url.includes('/areas/capability'))).toBe(false);
  });
});
