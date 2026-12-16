// @vitest-environment jsdom
// The work item pane: each kind's properties and text, the required messages
// and focus, the kind switch, "Create another", the unsaved-changes guard,
// delete from ⋯, the notice when a project change takes functional areas, a
// row's status change reaching the open pane, the STALE notice, and the
// model's aids — by pointer and by keyboard. With Assist suggestions waiting
// (CR-13, the binding stubbed below): a new one's leave-dialog Save resolves
// not saved and keeps the person and the draft; a stored one still saves; and
// with none waiting, Create stays enabled and its title check runs as before.

import type {
  ChoicesResponse,
  FunctionalArea,
  FunctionalAreasResponse,
  WorkItem,
  WorkItemListRow,
} from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FormAssist } from '@/shared/components/form-assist/useFormAssist';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import type { OpenPane } from './pageData';
import { WorkItemPane, type WorkItemPaneProps } from './WorkItemPane';

// The pane opens an intake it starts (stage 2, chunk 4f) through the router.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(),
}));

const CLIENT = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const PRODUCT = '00000000-0000-4000-8000-0000000000f1';
const P1 = '00000000-0000-4000-8000-0000000000a1';
const P2 = '00000000-0000-4000-8000-0000000000a2';
const R1 = '00000000-0000-4000-8000-0000000000b1';
const R2 = '00000000-0000-4000-8000-0000000000b2';
const I3 = '00000000-0000-4000-8000-0000000000c3';
const E7 = '00000000-0000-4000-8000-0000000000c7';
const E8 = '00000000-0000-4000-8000-0000000000c8';
const B17 = '00000000-0000-4000-8000-000000000017';
const B25 = '00000000-0000-4000-8000-000000000025';
const RQ22 = '00000000-0000-4000-8000-000000000022';
const B31 = '00000000-0000-4000-8000-000000000031';

const T0 = '2026-09-20T10:00:00.000Z';
const T1 = '2026-09-27T08:00:00.000Z';
const T2 = '2026-09-27T09:00:00.000Z';
const T3 = '2026-09-27T09:30:00.000Z';

const ME = 'ops@example.com';
const TENANT = { clientId: CLIENT, customerId: CUSTOMER, productId: null, access: 'all' as const };

const CHOICES: ChoicesResponse = {
  products: [
    {
      id: PRODUCT,
      name: 'Rogo',
      projects: [
        { id: P1, name: 'rogo-mvp', repositories: [{ id: R1, name: 'rogo-mvp' }] },
        { id: P2, name: 'rogo-admin', repositories: [{ id: R2, name: 'rogo-admin' }] },
      ],
    },
  ],
  initiatives: [
    {
      id: I3,
      kind: 'initiative',
      number: 3,
      displayNumber: 'I-3',
      title: 'Audit trail',
      status: 'in_progress',
    },
  ],
};

function area(id: string, name: string): FunctionalArea {
  return {
    id,
    name,
    purpose: '',
    features: [],
    // Plan step 2.2 (functional-area-hierarchy): every folder naming it, and its former ids.
    dirs: [''],
    parent: null,
    depth: 0,
    crossCutting: false,
    formerly: [],
  };
}

const AREAS: FunctionalAreasResponse = {
  repositories: [
    {
      repositoryId: R1,
      repositoryName: 'rogo-mvp',
      hasCodeMap: true,
      areas: [
        area('orchestration', 'Orchestration'),
        area('workflow', 'Workflow'),
        area('change-requests', 'Change requests'),
      ],
      warnings: [],
      refreshedAt: T1,
    },
    {
      repositoryId: R2,
      repositoryName: 'rogo-admin',
      hasCodeMap: true,
      areas: [area('landing', 'Landing')],
      warnings: [],
      refreshedAt: T1,
    },
  ],
  unknownRepositoryIds: [],
};

const ORCHESTRATION = { repositoryId: R1, functionalAreaId: 'orchestration' };
const WORKFLOW = { repositoryId: R1, functionalAreaId: 'workflow' };
const LANDING = { repositoryId: R2, functionalAreaId: 'landing' };

function row(overrides: Partial<WorkItemListRow> & Pick<WorkItemListRow, 'id'>): WorkItemListRow {
  return {
    kind: 'request',
    number: 1,
    displayNumber: 'RQ-1',
    title: 'A work item',
    status: 'todo',
    cancelReason: null,
    duplicateOfId: null,
    initiativeId: null,
    projectIds: [P1],
    functionalAreas: [],
    severity: null,
    changeRequestIds: [],
    comesAfter: [],
    context: false,
    rollup: null,
    createdBy: null,
    createdAt: T0,
    updatedAt: T1,
    ...overrides,
  };
}

// Newest first: the latest work item's project (rogo-mvp) is a new one's default.
const ROWS: WorkItemListRow[] = [
  row({
    id: B17,
    kind: 'bug',
    number: 17,
    displayNumber: 'B-17',
    title: 'Facts are lost when the worker restarts',
    status: 'in_progress',
    severity: 'high',
    functionalAreas: [ORCHESTRATION, WORKFLOW],
  }),
  row({
    id: E7,
    kind: 'epic',
    number: 7,
    displayNumber: 'E-7',
    title: 'Evidence events from the pipeline',
    status: 'in_progress',
    initiativeId: I3,
    projectIds: [P1, P2],
    functionalAreas: [ORCHESTRATION, LANDING],
  }),
  row({
    id: E8,
    kind: 'epic',
    number: 8,
    displayNumber: 'E-8',
    title: 'Landing and projections',
    status: 'done',
    initiativeId: I3,
    projectIds: [P2],
    functionalAreas: [LANDING],
  }),
  row({
    id: I3,
    kind: 'initiative',
    number: 3,
    displayNumber: 'I-3',
    title: 'Audit trail',
    status: 'in_progress',
    projectIds: [],
  }),
  row({ id: RQ22, number: 22, displayNumber: 'RQ-22', title: 'Reopen a closed change request' }),
];

const BUG: WorkItem = {
  id: B17,
  clientId: CLIENT,
  customerId: CUSTOMER,
  number: 17,
  displayNumber: 'B-17',
  title: 'Facts are lost when the worker restarts',
  description: 'After a restart the facts never reach the audit record.',
  acceptanceCriteria: null,
  guidance: null,
  status: 'in_progress',
  cancelReason: null,
  duplicateOfId: null,
  reporter: ME,
  projectIds: [P1],
  functionalAreas: [ORCHESTRATION, WORKFLOW],
  createdBy: { kind: 'person', name: ME },
  createdAt: T0,
  updatedAt: T1,
  kind: 'bug',
  severity: 'high',
  expected: 'Every fact reaches the audit record once.',
  steps: null,
  environment: null,
  evidence: null,
  proposedFix: null,
};

const INITIATIVE: WorkItem = {
  id: I3,
  clientId: CLIENT,
  customerId: CUSTOMER,
  number: 3,
  displayNumber: 'I-3',
  title: 'Audit trail',
  description: 'Every change request leaves a record an auditor can check.',
  acceptanceCriteria: null,
  guidance: null,
  status: 'in_progress',
  cancelReason: null,
  duplicateOfId: null,
  reporter: ME,
  projectIds: [],
  functionalAreas: [],
  createdBy: { kind: 'person', name: ME },
  createdAt: T0,
  updatedAt: T1,
  kind: 'initiative',
  successMeasure: 'An auditor can answer who approved what.',
};

const NEW_BUG: OpenPane = { mode: 'new', kind: 'bug', initiativeId: null };

// The suggestions Assist has waiting, by field; null leaves the pane's own binding alone.
const waiting = vi.hoisted(() => ({ fields: null as Record<string, unknown> | null }));

vi.mock('./PaneAssistPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./PaneAssistPanel')>();
  return {
    ...actual,
    usePaneAssist: (args: Parameters<typeof actual.usePaneAssist>[0]) => {
      const real = actual.usePaneAssist(args);
      if (waiting.fields === null) return real;
      const fields = new Map(Object.entries(waiting.fields));
      const assist: FormAssist = {
        pending: (field) =>
          fields.has(field)
            ? {
                proposalId: 'p-1',
                field,
                value: fields.get(field),
                rationale: '',
                changedSince: false,
              }
            : null,
        pendingFields: [...fields.keys()],
        accept: () => Promise.resolve(),
        dismiss: () => Promise.resolve(),
      };
      return { ...real, assist };
    },
  };
});

// ── the api ──────────────────────────────────────────────────────────────────

type Route = (url: string, init: RequestInit) => Response | undefined;

// Answers the routes a test names; the aids answer "nothing to suggest"
// unless a route says otherwise, and anything else fails loudly.
function stubApi(route?: Route) {
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const answer = route?.(url, init);
    if (answer !== undefined) return Promise.resolve(answer);
    if (url.includes('/api/work-items/aids/')) {
      return Promise.resolve(Response.json({ data: { suggestions: [] } }));
    }
    return Promise.resolve(
      Response.json({ error: { code: 'NOT_STUBBED', message: url } }, { status: 500 }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

// The pane's writes. The aids (similar work, suggested areas) POST too, but they are reads: one
// is sent whenever the description pauses for the aid's pause, which a slow run's typing does.
function writes(fetch: ReturnType<typeof stubApi>, method: string) {
  return fetch.mock.calls.filter(
    ([url, init]) => init?.method === method && !String(url).includes('/api/work-items/aids/'),
  );
}

function bodyOf(
  call: readonly [unknown, (RequestInit | undefined)?] | undefined,
): Record<string, unknown> {
  const body = call?.[1]?.body;
  if (typeof body !== 'string') throw new TypeError('No JSON body was sent');
  return JSON.parse(body) as Record<string, unknown>;
}

function refused(status: number, code: string, details: unknown): Response {
  return Response.json({ error: { code, message: code, details } }, { status });
}

// ── rendering ────────────────────────────────────────────────────────────────

function renderPane(open: OpenPane, overrides: Partial<WorkItemPaneProps> = {}) {
  const handlers = {
    onClose: vi.fn(),
    onOpenItem: vi.fn(),
    onNew: vi.fn(),
    onCreated: vi.fn(),
    onSaved: vi.fn(),
    onDeleted: vi.fn(),
  };
  const props: WorkItemPaneProps = {
    open,
    tenant: TENANT,
    me: ME,
    choices: CHOICES,
    functionalAreas: AREAS,
    allItems: ROWS,
    ...handlers,
    ...overrides,
  };
  const pane = (next: Partial<WorkItemPaneProps>) => (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <WorkItemPane {...props} {...next} />
    </BrowserApiProvider>
  );
  const view = render(pane({}));
  return {
    ...handlers,
    rerender: (next: Partial<WorkItemPaneProps>) => {
      view.rerender(pane(next));
    },
  };
}

const title = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' });
// A property's control, found through its label (a picker's trigger carries
// labelled icons of its own, so the label's `for` is the one sure way).
const trigger = (label: string): HTMLElement => {
  const element = screen.getByText(label, { selector: 'label' });
  const control =
    element instanceof HTMLLabelElement
      ? document.querySelector<HTMLElement>(`[id="${element.htmlFor}"]`)
      : null;
  if (control === null) throw new Error(`No control for ${label}`);
  return control;
};
const follows = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const option = (name: string) =>
  screen.getByRole('option', { name: (accessible) => accessible.startsWith(name) });
// The pane's header: its main action sits there, before Copy link and ⋯.
const header = (): HTMLElement => {
  const bar = screen.getByRole('button', { name: 'Copy a link to this work item' }).parentElement;
  if (bar === null) throw new Error('No pane header');
  return bar;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  waiting.fields = null;
});

// ── the layout, per kind ────────────────────────────────────────────────────

describe('WorkItemPane — each kind', () => {
  it('lays out a new Bug in its own words, starting at the title', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);

    expect(document.activeElement).toBe(title());
    expect(screen.getByRole('radio', { name: 'Bug' }).getAttribute('aria-checked')).toBe('true');
    for (const label of ['Status', 'Severity', 'Project', 'Functional areas', 'Environment']) {
      expect(trigger(label)).toBeTruthy();
    }
    expect(screen.queryByText('Initiative', { selector: 'label' })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Type' })).toBeNull();
    // The defaults: To Do, Medium, the latest work item's project, the signed-in user.
    expect(trigger('Status').textContent).toContain('To Do');
    expect(trigger('Severity').textContent).toContain('Medium');
    expect(trigger('Project').textContent).toContain('rogo-mvp');
    expect(screen.getByLabelText<HTMLInputElement>('Reporter').value).toBe(ME);

    // The text: what happened, what should happen, "Done when", then the steps.
    const happened = screen.getByLabelText('What happened');
    const expected = screen.getByLabelText('What should happen');
    const doneWhen = screen.getByRole('group', { name: 'Done when' });
    const steps = screen.getByLabelText('Steps to reproduce');
    expect(follows(happened, expected) && follows(expected, doneWhen)).toBe(true);
    expect(follows(doneWhen, steps)).toBe(true);

    // Enter in the title moves on to the description.
    await user.type(title(), 'Facts go missing{Enter}');
    expect(document.activeElement).toBe(happened);

    // Evidence is folded until added, then takes the caret; so is the proposed fix, after it.
    expect(screen.queryByLabelText('Evidence')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Evidence' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Evidence'));
    expect(screen.queryByLabelText('Proposed fix')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Proposed fix' }));
    const proposedFix = screen.getByLabelText('Proposed fix');
    expect(document.activeElement).toBe(proposedFix);
    expect(follows(screen.getByLabelText('Evidence'), proposedFix)).toBe(true);
    expect(screen.getByRole('button', { name: /^Create bug/ })).toBeTruthy();
  });

  it("shows a Request's type, Tech debt's category, and an Epic's initiative and projects", () => {
    stubApi();
    renderPane({ mode: 'new', kind: 'request', initiativeId: null });
    const type = screen.getByRole('radiogroup', { name: 'Type' });
    expect(
      within(type).getByRole('radio', { name: 'Let intake decide' }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.getByLabelText("What's needed")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Why it matters' })).toBeTruthy();
    expect(screen.queryByText('Severity', { selector: 'label' })).toBeNull();
    cleanup();

    renderPane({ mode: 'new', kind: 'tech_debt', initiativeId: null });
    expect(screen.getByLabelText<HTMLSelectElement>('Category').value).toBe('');
    expect(screen.getByLabelText('Found in')).toBeTruthy();
    expect(screen.getByLabelText('What it is')).toBeTruthy();
    expect(screen.getByLabelText('What it costs')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Proposed fix' })).toBeTruthy();
    cleanup();

    // "Add epic" on I-3: the Initiative is already chosen.
    renderPane({ mode: 'new', kind: 'epic', initiativeId: 'I-3' });
    expect(trigger('Initiative').textContent).toContain('Audit trail');
    expect(trigger('Projects').textContent).toContain('rogo-mvp');
    expect(screen.getByLabelText('Goal')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Out of scope' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Done when' })).toBeTruthy();
  });

  it("shows an Initiative's roll-up and its Epics, opens them, and adds one from the header", async () => {
    stubApi();
    const user = userEvent.setup();
    const { onOpenItem, onNew } = renderPane({ mode: 'item', item: INITIATIVE });

    expect(screen.getByText('1 of 2 done, 1 in progress')).toBeTruthy();
    expect(screen.getByText('Orchestration')).toBeTruthy();
    expect(screen.getByText('Landing')).toBeTruthy();
    expect(screen.queryByText('Project', { selector: 'label' })).toBeNull();
    expect(screen.getByLabelText('Outcome')).toBeTruthy();
    expect(screen.getByLabelText('Success measure')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Done when' })).toBeNull();

    const epics = screen.getByRole('region', { name: 'Epics' });
    await user.click(within(epics).getByRole('button', { name: /Evidence events/ }));
    expect(onOpenItem).toHaveBeenCalledWith('E-7');
    expect(within(epics).queryByRole('button', { name: 'Add epic' })).toBeNull();
    await user.click(within(header()).getByRole('button', { name: 'Add epic' }));
    expect(onNew).toHaveBeenCalledWith('epic', 'I-3');
  });

  it('shows a stored Bug with its change requests and when it was made', () => {
    stubApi();
    renderPane({ mode: 'item', item: BUG });
    expect(screen.getByText('B-17')).toBeTruthy();
    expect(title().value).toBe(BUG.title);
    expect(trigger('Status').textContent).toContain('In Progress');
    expect(
      within(screen.getByRole('region', { name: 'Change requests' })).getByText(
        /No change requests yet/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/^Created/).textContent).toContain('by ops');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('offers one shared Ask on a stored work item', () => {
    stubApi();
    renderPane({ mode: 'item', item: BUG });
    expect(screen.getAllByRole('button', { name: 'Ask' })).toHaveLength(1);
    expect(screen.queryByTestId('ask-button')).toBeNull();
  });

  it('offers the same shared Ask on a new one', () => {
    stubApi();
    renderPane(NEW_BUG);
    expect(screen.getAllByRole('button', { name: 'Ask' })).toHaveLength(1);
    expect(screen.queryByTestId('ask-button')).toBeNull();
  });

  it('says a work item the link names is not there', async () => {
    stubApi();
    const user = userEvent.setup();
    const { onClose } = renderPane({ mode: 'missing', ref: 'B-99' });
    expect(screen.getByText('No work item B-99')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});

// ── writing one ─────────────────────────────────────────────────────────────

describe('WorkItemPane — required fields', () => {
  it('says what is missing, focuses the first, and sends nothing until it is written', async () => {
    const fetch = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);

    await user.click(screen.getByRole('button', { name: /^Create bug/ }));
    expect(screen.getByText('Give it a title.')).toBeTruthy();
    expect(screen.getByText('Say what happened.')).toBeTruthy();
    expect(screen.getByText('Say what should happen.')).toBeTruthy();
    expect(document.activeElement).toBe(title());
    expect(title().getAttribute('aria-invalid')).toBe('true');

    // Fixed fields lose their message at once; mod+↵ tries again (Ctrl: jsdom is not a Mac).
    await user.type(title(), 'Login fails');
    expect(screen.queryByText('Give it a title.')).toBeNull();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(document.activeElement).toBe(screen.getByLabelText('What happened'));
    expect(writes(fetch, 'POST')).toHaveLength(0);
  });

  it("maps the api's problems to their fields", async () => {
    const fetch = stubApi((url, init) =>
      init.method === 'POST' && url.endsWith('/api/work-items')
        ? refused(422, 'VALIDATION_FAILED', {
            problems: [{ field: 'projectIds', message: 'Choose the project.' }],
          })
        : undefined,
    );
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    await user.type(title(), 'Login fails');
    await user.type(screen.getByLabelText('What happened'), 'It 500s');
    await user.type(screen.getByLabelText('What should happen'), 'It logs in');
    await user.click(screen.getByRole('button', { name: /^Create bug/ }));

    expect(await screen.findByText('Choose the project.')).toBeTruthy();
    expect(document.activeElement).toBe(trigger('Project'));
    expect(writes(fetch, 'POST')).toHaveLength(1);
  });
});

describe('WorkItemPane — a new one', () => {
  it('keeps the text and the project when its kind changes', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'new', kind: 'request', initiativeId: null });
    await user.type(title(), 'Reopen a canceled change request');
    await user.type(screen.getByLabelText("What's needed"), 'An operator needs it back.');

    await user.click(screen.getByRole('radio', { name: 'Bug' }));
    expect(title().value).toBe('Reopen a canceled change request');
    expect(screen.getByLabelText<HTMLTextAreaElement>('What happened').value).toBe(
      'An operator needs it back.',
    );
    expect(trigger('Project').textContent).toContain('rogo-mvp');
    expect(screen.getByRole('button', { name: /^Create bug/ })).toBeTruthy();
  });

  it('"Create another" reports the new one and starts afresh on the same kind and project', async () => {
    const created: WorkItem = { ...BUG, id: B31, number: 31, displayNumber: 'B-31' };
    const fetch = stubApi((url, init) =>
      init.method === 'POST' && url.endsWith('/api/work-items')
        ? Response.json({ data: created }, { status: 201 })
        : undefined,
    );
    const user = userEvent.setup();
    const { onCreated } = renderPane(NEW_BUG);

    await user.click(trigger('Project'));
    await user.click(option('rogo-admin'));
    await user.type(title(), 'Login fails');
    await user.type(screen.getByLabelText('What happened'), 'It 500s');
    await user.type(screen.getByLabelText('What should happen'), 'It logs in');
    await user.click(screen.getByRole('checkbox', { name: 'Create another' }));
    await user.click(screen.getByRole('button', { name: /^Create bug/ }));

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(created, true);
    });
    expect(bodyOf(writes(fetch, 'POST')[0])).toMatchObject({
      kind: 'bug',
      title: 'Login fails',
      projectIds: [P2],
      reporter: ME,
    });
    expect(title().value).toBe('');
    expect(screen.getByLabelText<HTMLTextAreaElement>('What happened').value).toBe('');
    expect(screen.getByRole('radio', { name: 'Bug' }).getAttribute('aria-checked')).toBe('true');
    expect(trigger('Project').textContent).toContain('rogo-admin');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Create another' }).checked).toBe(
      true,
    );
    expect(screen.getByText('Created B-31')).toBeTruthy();
  });
});

// ── leaving, deleting ───────────────────────────────────────────────────────

describe('WorkItemPane — leaving with changes', () => {
  it('closes at once when clean', async () => {
    stubApi();
    const user = userEvent.setup();
    const { onClose } = renderPane({ mode: 'item', item: BUG });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks first when there are changes; Discard changes closes', async () => {
    stubApi();
    const user = userEvent.setup();
    const { onClose } = renderPane({ mode: 'item', item: BUG });
    await user.type(title(), ' again');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();

    // Esc first steps out of the field, then asks to close.
    await user.keyboard('{Escape}');
    expect(document.activeElement).not.toBe(title());
    await user.keyboard('{Escape}');
    const dialog = screen.getByRole('alertdialog', { name: 'Save B-17 first?' });
    expect(onClose).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opening another work item from the pane asks too, and Save saves before going', async () => {
    const fetch = stubApi((_url, init) =>
      init.method === 'PATCH'
        ? Response.json({ data: { ...INITIATIVE, updatedAt: T2 } })
        : undefined,
    );
    const user = userEvent.setup();
    const { onOpenItem } = renderPane({ mode: 'item', item: INITIATIVE });
    await user.type(screen.getByLabelText('Success measure'), ' Quickly.');
    const epics = screen.getByRole('region', { name: 'Epics' });
    await user.click(within(epics).getByRole('button', { name: /Landing and projections/ }));
    expect(onOpenItem).not.toHaveBeenCalled();

    const dialog = screen.getByRole('alertdialog', { name: 'Save I-3 first?' });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onOpenItem).toHaveBeenCalledWith('E-8');
    });
    expect(writes(fetch, 'PATCH')).toHaveLength(1);
  });
});

async function openDelete(user: ReturnType<typeof userEvent.setup>, noun: string) {
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(screen.getByRole('menuitem', { name: `Delete ${noun}…` }));
}

describe('WorkItemPane — delete from ⋯', () => {
  it("lists an Initiative's Epics, and Cancel it instead sets the draft to save", async () => {
    stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'item', item: INITIATIVE });
    await openDelete(user, 'initiative');

    const dialog = screen.getByRole('alertdialog', { name: 'Delete I-3?' });
    expect(within(dialog).getByText('Its Epics stay, with no Initiative:')).toBeTruthy();
    expect(within(dialog).getByText('Evidence events from the pipeline')).toBeTruthy();
    expect(within(dialog).getByText('Landing and projections')).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel it instead' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(trigger('Status').textContent).toContain('Canceled');
    expect(trigger('Status').textContent).toContain("(won't do)");
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
  });

  it('deletes, and tells the page', async () => {
    const fetch = stubApi((_url, init) =>
      init.method === 'DELETE' ? new Response(null, { status: 204 }) : undefined,
    );
    const user = userEvent.setup();
    const { onDeleted } = renderPane({ mode: 'item', item: BUG });
    await openDelete(user, 'bug');
    await user.click(screen.getByRole('button', { name: 'Delete B-17' }));
    await waitFor(() => {
      expect(onDeleted).toHaveBeenCalled();
    });
    expect(writes(fetch, 'DELETE')).toHaveLength(1);
  });

  it('names the work items that duplicate it, and offers only to keep it', async () => {
    stubApi((_url, init) =>
      init.method === 'DELETE'
        ? refused(409, 'HAS_DUPLICATES', {
            duplicates: [{ id: B25, displayNumber: 'B-25', title: 'Worker restart drops facts' }],
          })
        : undefined,
    );
    const user = userEvent.setup();
    const { onDeleted } = renderPane({ mode: 'item', item: BUG });
    await openDelete(user, 'bug');
    await user.click(screen.getByRole('button', { name: 'Delete B-17' }));

    const dialog = await screen.findByRole('alertdialog', { name: 'B-17 cannot be deleted' });
    expect(within(dialog).getByText('Worker restart drops facts')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Delete B-17' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Keep B-17' })).toBeTruthy();
    expect(onDeleted).not.toHaveBeenCalled();
  });
});

// ── what changes under it ───────────────────────────────────────────────────

describe('WorkItemPane — projects and functional areas', () => {
  it('removes the areas of a repository no longer chosen, says so, and Undo puts them back', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'item', item: BUG });
    expect(screen.getByText('Orchestration')).toBeTruthy();

    await user.click(trigger('Project'));
    await user.click(option('rogo-admin'));
    expect(
      screen.getByText('Removed Orchestration, Workflow: they belong to rogo-mvp.'),
    ).toBeTruthy();
    expect(screen.queryByText('Orchestration')).toBeNull();
    expect(trigger('Project').textContent).toContain('rogo-admin');

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(trigger('Project').textContent).toContain('rogo-mvp');
    expect(screen.getByText('Orchestration')).toBeTruthy();
    expect(screen.getByText('Workflow')).toBeTruthy();
    expect(screen.queryByText(/^Removed/)).toBeNull();
  });

  it('takes a suggested functional area as if picked by hand', async () => {
    stubApi((url) =>
      url.endsWith('/aids/suggest-functional-areas')
        ? Response.json({
            data: {
              suggestions: [
                {
                  repositoryId: R1,
                  functionalAreaId: 'change-requests',
                  reason: 'It is about CRs.',
                },
              ],
            },
          })
        : undefined,
    );
    const user = userEvent.setup();
    renderPane({ mode: 'new', kind: 'request', initiativeId: null });
    await user.type(screen.getByLabelText("What's needed"), 'Reopen a canceled change request');

    const take = await screen.findByRole(
      'button',
      { name: 'Add Change requests' },
      { timeout: 3000 },
    );
    await user.click(take);
    expect(screen.getByRole('button', { name: 'Remove Change requests' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Change requests' })).toBeNull();
  });
});

describe('WorkItemPane — changed elsewhere', () => {
  it("takes a row's status change into the draft without losing an edited title", async () => {
    const fetch = stubApi((_url, init) =>
      init.method === 'PATCH' ? Response.json({ data: { ...BUG, updatedAt: T3 } }) : undefined,
    );
    const user = userEvent.setup();
    const { rerender, onSaved } = renderPane({ mode: 'item', item: BUG });
    await user.clear(title());
    await user.type(title(), 'Facts vanish on restart');

    rerender({ open: { mode: 'item', item: { ...BUG, status: 'done', updatedAt: T2 } } });
    expect(trigger('Status').textContent).toContain('Done');
    expect(title().value).toBe('Facts vanish on restart');

    // mod+S; Ctrl, since jsdom is not a Mac.
    await user.keyboard('{Control>}s{/Control}');
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(bodyOf(writes(fetch, 'PATCH')[0])).toMatchObject({
      title: 'Facts vanish on restart',
      status: 'done',
      updatedAt: T2,
    });
  });

  it('keeps the draft when a save is STALE: Keep mine saves over the current version', async () => {
    const theirs: WorkItem = { ...BUG, title: 'Changed elsewhere', updatedAt: T3 };
    let saves = 0;
    const fetch = stubApi((_url, init) => {
      if (init.method !== 'PATCH') return;
      saves += 1;
      return saves === 1
        ? refused(409, 'STALE', { current: theirs })
        : Response.json({ data: { ...BUG, title: 'Mine', updatedAt: '2026-09-27T10:00:00.000Z' } });
    });
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    await user.clear(title());
    await user.type(title(), 'Mine');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toContain('saved elsewhere');
    expect(title().value).toBe('Mine');
    expect(onSaved).not.toHaveBeenCalled();

    await user.click(within(notice).getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    const [first, second] = writes(fetch, 'PATCH');
    expect(bodyOf(first)).toMatchObject({ title: 'Mine', updatedAt: T1 });
    expect(bodyOf(second)).toMatchObject({ title: 'Mine', updatedAt: T3 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Reload drops the draft for the current version', async () => {
    const theirs: WorkItem = { ...BUG, title: 'Changed elsewhere', updatedAt: T3 };
    stubApi((_url, init) =>
      init.method === 'PATCH' ? refused(409, 'STALE', { current: theirs }) : undefined,
    );
    const user = userEvent.setup();
    renderPane({ mode: 'item', item: BUG });
    await user.clear(title());
    await user.type(title(), 'Mine');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const notice = await screen.findByRole('alert');
    await user.click(within(notice).getByRole('button', { name: 'Reload' }));
    expect(title().value).toBe('Changed elsewhere');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('WorkItemPane — similar work', () => {
  it('asks when the title loses focus with three words, and opens a suggestion', async () => {
    stubApi((url) =>
      url.endsWith('/aids/similar-work')
        ? Response.json({
            data: {
              suggestions: [
                {
                  workItem: {
                    id: RQ22,
                    kind: 'request',
                    displayNumber: 'RQ-22',
                    title: 'Reopen a closed change request',
                    status: 'todo',
                  },
                  reason: 'Asks for the same thing.',
                },
              ],
            },
          })
        : undefined,
    );
    const user = userEvent.setup();
    const { onOpenItem } = renderPane({ mode: 'item', item: BUG });
    await user.clear(title());
    await user.type(title(), 'Reopen canceled requests');
    await user.tab();

    expect(await screen.findByText('Asks for the same thing.')).toBeTruthy();
    await user.click(screen.getByRole('link', { name: /Reopen a closed change request/ }));
    // The title was edited: leaving asks first.
    const dialog = screen.getByRole('alertdialog', { name: 'Save B-17 first?' });
    await user.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    expect(onOpenItem).toHaveBeenCalledWith('RQ-22');
  });
});

// ── saving, as it behaves today (target-chat-and-attachments, Phase 0) ──────
//
// Characterization of the save path before the draft carries attachments:
// the exact body a create and an update send, what each hands the page, how
// "dirty" is computed (from the draft, so typing back the original is clean),
// what Discard does for a stored and a new work item, how long an api problem
// stays, and a failure no field owns. Together with "required fields", "a new
// one" and "changed elsewhere" above, every outcome of `usePaneSave` is pinned.

const footer = (): HTMLElement => {
  const bar = screen.getByText(/^Updated/).closest('div[class*="border-t"]');
  if (!(bar instanceof HTMLElement)) throw new Error('No stored footer');
  return bar;
};

describe('WorkItemPane — saving (characterization)', () => {
  it('creates with exactly the form’s input, and without "Create another" hands the page the item', async () => {
    const created: WorkItem = { ...BUG, id: B31, number: 31, displayNumber: 'B-31' };
    const fetch = stubApi((url, init) =>
      init.method === 'POST' && url.endsWith('/api/work-items')
        ? Response.json({ data: created }, { status: 201 })
        : undefined,
    );
    const user = userEvent.setup();
    const { onCreated } = renderPane(NEW_BUG);
    await user.type(title(), 'Login fails');
    await user.type(screen.getByLabelText('What happened'), 'It 500s');
    await user.type(screen.getByLabelText('What should happen'), 'It logs in');
    await user.click(screen.getByRole('button', { name: 'Proposed fix' }));
    await user.type(screen.getByLabelText('Proposed fix'), 'Refresh the token first');
    await user.click(screen.getByRole('button', { name: /^Create bug/ }));

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(created, false);
    });
    // Debounced aid requests may finish during typing; pin the create itself.
    const posts = writes(fetch, 'POST').filter(
      ([url]) => String(url) === 'http://api.test/api/work-items',
    );
    expect(posts).toHaveLength(1);
    expect(String(posts[0]?.[0])).toBe('http://api.test/api/work-items');
    expect(bodyOf(posts[0])).toEqual({
      kind: 'bug',
      clientId: CLIENT,
      customerId: CUSTOMER,
      title: 'Login fails',
      description: 'It 500s',
      acceptanceCriteria: null,
      status: 'todo',
      cancelReason: null,
      duplicateOfId: null,
      reporter: ME,
      projectIds: [P1],
      functionalAreas: [],
      severity: 'medium',
      expected: 'It logs in',
      steps: null,
      environment: null,
      evidence: null,
      proposedFix: 'Refresh the token first',
      // A new draft's files (target-chat-and-attachments 2.4): none attached.
      attachmentIds: [],
    });
    // No "Created B-31" here: the page opens the created work item instead.
    expect(screen.queryByText('Created B-31')).toBeNull();
  });

  it('updates with exactly the form’s input over the version it read, and comes back clean', async () => {
    const saved: WorkItem = { ...BUG, title: 'Facts vanish on restart', updatedAt: T2 };
    const fetch = stubApi((_url, init) =>
      init.method === 'PATCH' ? Response.json({ data: saved }) : undefined,
    );
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    expect(footer().dataset['dirty']).toBeUndefined();
    await user.clear(title());
    await user.type(title(), 'Facts vanish on restart');
    expect(footer().dataset['dirty']).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(saved);
    });
    const patches = writes(fetch, 'PATCH');
    expect(patches).toHaveLength(1);
    expect(String(patches[0]?.[0])).toBe(`http://api.test/api/work-items/${B17}`);
    expect(bodyOf(patches[0])).toEqual({
      kind: 'bug',
      clientId: CLIENT,
      customerId: CUSTOMER,
      title: 'Facts vanish on restart',
      description: 'After a restart the facts never reach the audit record.',
      acceptanceCriteria: null,
      status: 'in_progress',
      cancelReason: null,
      duplicateOfId: null,
      reporter: ME,
      projectIds: [P1],
      functionalAreas: [ORCHESTRATION, WORKFLOW],
      severity: 'high',
      expected: 'Every fact reaches the audit record once.',
      steps: null,
      environment: null,
      evidence: null,
      proposedFix: null,
      updatedAt: T1,
    });
    expect(screen.getByRole('status').textContent).toBe('Saved');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(footer().dataset['dirty']).toBeUndefined();
    expect(title().value).toBe('Facts vanish on restart');
  });

  it('shows a stored Bug’s proposed fix unfolded, and saves an edit of it', async () => {
    const stored: WorkItem = { ...BUG, proposedFix: 'Flush the outbox before exit' };
    const saved: WorkItem = {
      ...stored,
      proposedFix: 'Flush the outbox before exit on SIGTERM',
      updatedAt: T2,
    };
    const fetch = stubApi((_url, init) =>
      init.method === 'PATCH' ? Response.json({ data: saved }) : undefined,
    );
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: stored });
    const field = screen.getByLabelText<HTMLTextAreaElement>('Proposed fix');
    expect(field.value).toBe('Flush the outbox before exit');
    // Appended to, not cleared: an emptied field that was never opened by hand folds away.
    await user.type(field, ' on SIGTERM');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(saved);
    });
    const patches = writes(fetch, 'PATCH');
    expect(patches).toHaveLength(1);
    expect(bodyOf(patches[0])).toMatchObject({
      kind: 'bug',
      proposedFix: 'Flush the outbox before exit on SIGTERM',
      updatedAt: T1,
    });
  });

  // A new case (_plans/plans-in-rogo-work-units.md, 1.6): the proposed approach.
  it('shows a stored Bug’s proposed approach unfolded, edits it, and an unrelated edit keeps it', async () => {
    const approach = '1. Flush the outbox\n2. Then exit';
    const stored: WorkItem = { ...BUG, guidance: approach };
    const saved: WorkItem = { ...stored, title: 'Facts vanish on restart', updatedAt: T2 };
    const fetch = stubApi((_url, init) =>
      init.method === 'PATCH' ? Response.json({ data: saved }) : undefined,
    );
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: stored });
    const field = screen.getByLabelText<HTMLTextAreaElement>(
      'Proposed approach — strong default, not binding',
    );
    expect(field.value).toBe(approach);
    await user.clear(title());
    await user.type(title(), 'Facts vanish on restart');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(saved);
    });
    expect(bodyOf(writes(fetch, 'PATCH')[0])).toMatchObject({
      title: 'Facts vanish on restart',
      guidance: approach,
    });
  });

  it('folds the proposed approach on a new Bug until added, and offers none on an Epic', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'new', kind: 'bug', initiativeId: null });
    const add = screen.getByRole('button', {
      name: 'Proposed approach — strong default, not binding',
    });
    await user.click(add);
    expect(
      screen.getByLabelText<HTMLTextAreaElement>('Proposed approach — strong default, not binding')
        .value,
    ).toBe('');
    cleanup();
    renderPane({ mode: 'new', kind: 'epic', initiativeId: null });
    expect(
      screen.queryByRole('button', { name: 'Proposed approach — strong default, not binding' }),
    ).toBeNull();
  });

  it('is dirty from what would be sent: typing back the original is clean again', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'item', item: BUG });
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    await user.type(title(), '!');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    await user.keyboard('{Backspace}');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('Discard changes on a stored one goes back to it, forgets its messages and sends nothing', async () => {
    const fetch = stubApi((_url, init) =>
      init.method === 'PATCH'
        ? refused(422, 'VALIDATION_FAILED', {
            problems: [{ field: 'title', message: 'That title is taken.' }],
          })
        : undefined,
    );
    const user = userEvent.setup();
    const { onClose } = renderPane({ mode: 'item', item: BUG });
    await user.clear(title());
    await user.type(title(), 'Taken');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That title is taken.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(title().value).toBe(BUG.title);
    expect(screen.queryByText('That title is taken.')).toBeNull();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(writes(fetch, 'PATCH')).toHaveLength(1);
  });

  it('Discard on a new one closes at once, without asking, and sends nothing', async () => {
    const fetch = stubApi();
    const user = userEvent.setup();
    const { onClose } = renderPane(NEW_BUG);
    await user.type(title(), 'Login fails');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(writes(fetch, 'POST')).toHaveLength(0);
  });

  it('keeps an api problem while its field still holds what was sent, and drops it once changed', async () => {
    stubApi((_url, init) =>
      init.method === 'PATCH'
        ? refused(422, 'VALIDATION_FAILED', {
            problems: [{ field: 'title', message: 'That title is taken.' }],
          })
        : undefined,
    );
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    await user.clear(title());
    await user.type(title(), 'Taken');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('That title is taken.')).toBeTruthy();
    expect(document.activeElement).toBe(title());
    // Another field changing leaves it.
    await user.type(screen.getByLabelText('What happened'), ' Again.');
    expect(screen.getByText('That title is taken.')).toBeTruthy();
    // Its own field changing takes it away.
    await user.click(title());
    await user.type(title(), '!');
    expect(screen.queryByText('That title is taken.')).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('says a failure no field owns in its words, and keeps the draft', async () => {
    stubApi((_url, init) =>
      init.method === 'PATCH'
        ? Response.json(
            { error: { code: 'BOOM', message: 'The database is down.' } },
            { status: 500 },
          )
        : undefined,
    );
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    await user.clear(title());
    await user.type(title(), 'Mine');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect((await screen.findByRole('alert')).textContent).toBe('The database is down.');
    expect(title().value).toBe('Mine');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });
});

// ── Assist suggestions waiting (CR-13) ──────────────────────────────────────

describe('WorkItemPane — suggestions waiting', () => {
  it('with none waiting, Create is enabled, and a missing title is said and focused on the click', async () => {
    const fetch = stubApi();
    const user = userEvent.setup();
    renderPane(NEW_BUG);
    const create = screen.getByRole<HTMLButtonElement>('button', { name: /^Create bug/ });
    // Required fields left empty never disable it.
    expect(create.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: /to accept or dismiss$/ })).toBeNull();
    await user.click(create);
    expect(screen.getByText('Give it a title.')).toBeTruthy();
    expect(document.activeElement).toBe(title());
    expect(writes(fetch, 'POST')).toHaveLength(0);
  });

  it('a new one’s leave dialog cannot create while one waits, and keeps the person and the draft', async () => {
    const fetch = stubApi();
    const user = userEvent.setup();
    const { onClose, rerender } = renderPane(NEW_BUG);
    await user.type(title(), 'Login fails');
    await user.type(screen.getByLabelText('What happened'), 'It 500s');
    await user.type(screen.getByLabelText('What should happen'), 'It logs in');
    // Esc steps out of the field, then asks to close.
    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');
    const dialog = screen.getByRole('alertdialog', { name: 'Create this bug first?' });
    const create = () =>
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Create bug' });
    expect(create().disabled).toBe(false);

    // A suggestion lands while it asks.
    waiting.fields = { evidence: 'The worker log' };
    rerender({});
    expect(create().disabled).toBe(true);
    expect(dialog.textContent).toContain('Assist suggestions are waiting');
    await user.click(create());
    expect(writes(fetch, 'POST')).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();

    // Staying keeps the draft, and the footer says what is waiting.
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(title().value).toBe('Login fails');
    expect(screen.getByRole('button', { name: '1 suggestion to accept or dismiss' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a stored one saves while suggestions wait, with no note and no gate', async () => {
    const fetch = stubApi((_url, init) =>
      init.method === 'PATCH' ? Response.json({ data: { ...BUG, updatedAt: T2 } }) : undefined,
    );
    waiting.fields = { evidence: 'The worker log' };
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    await user.type(title(), ' again');
    expect(screen.queryByRole('button', { name: /to accept or dismiss$/ })).toBeNull();
    await user.keyboard('{Control>}s{/Control}');
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(writes(fetch, 'PATCH')).toHaveLength(1);
  });
  it('creates a prefilled feature draft through the injected creator while retaining the pane save contract', async () => {
    const fetch = stubApi();
    const created: WorkItem = { ...BUG, id: B31, number: 31, displayNumber: 'B-31' };
    const onCreate = vi.fn(() => Promise.resolve(created));
    const { onCreated } = renderPane(NEW_BUG, {
      onCreate,
      prefill: {
        title: 'Feature issue',
        description: 'A part is broken',
        expected: 'It works',
        projectIds: [P2],
      },
    });
    expect(title().value).toBe('Feature issue');
    await userEvent.click(screen.getByRole('button', { name: /^Create bug/ }));
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(created, false);
    });
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'bug', title: 'Feature issue', projectIds: [P2] }),
    );
    expect(
      writes(fetch, 'POST').filter((call) => String(call[0]).endsWith('/api/work-items')),
    ).toHaveLength(0);
  });
});
