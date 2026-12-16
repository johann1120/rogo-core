// @vitest-environment jsdom

// A work item's files in the pane (target-chat-and-attachments, 2.4), through `WorkItemPane`.
// Pinned: a stored work item's files are read from `GET /api/attachments?ownerKind=work_item&
// ownerId=<id>` and listed; a file attached with "Attach a file" (or pasted into a text field)
// dirties the pane and the PATCH carries `attachmentIds` in the order attached; Remove dirties
// it and the PATCH sends the rest; Discard brings the stored files back; a work item read
// without `attachmentIds` sends no such key unless its files are changed; two uploads that
// settle together both land (`usePaneDraft.update`); the api's problem on `attachmentIds` shows
// under the tray.

import type {
  AttachmentWire,
  ChoicesResponse,
  FunctionalAreasResponse,
  WorkItem,
  WorkItemListRow,
} from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import type { OpenPane } from './pageData';
import { WorkItemPane, type WorkItemPaneProps } from './WorkItemPane';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(),
}));

const CLIENT = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const PRODUCT = '00000000-0000-4000-8000-000000000101';
const P1 = '00000000-0000-4000-8000-000000000111';
const R1 = '00000000-0000-4000-8000-000000000121';
const B17 = '00000000-0000-4000-8000-000000000017';

const T0 = '2026-09-20T10:00:00.000Z';
const T1 = '2026-09-27T08:00:00.000Z';
const T3 = '2026-09-27T09:30:00.000Z';

const ME = 'ops@example.com';
const TENANT = { clientId: CLIENT, customerId: CUSTOMER, productId: null, access: 'all' as const };

const CHOICES: ChoicesResponse = {
  products: [
    {
      id: PRODUCT,
      name: 'Rogo',
      projects: [{ id: P1, name: 'rogo-mvp', repositories: [{ id: R1, name: 'rogo-mvp' }] }],
    },
  ],
  initiatives: [],
};

const AREAS: FunctionalAreasResponse = {
  repositories: [
    {
      repositoryId: R1,
      repositoryName: 'rogo-mvp',
      hasCodeMap: true,
      areas: [],
      warnings: [],
      refreshedAt: T1,
    },
  ],
  unknownRepositoryIds: [],
};

const ROWS: WorkItemListRow[] = [
  {
    id: B17,
    kind: 'bug',
    number: 17,
    displayNumber: 'B-17',
    title: 'Facts are lost when the worker restarts',
    status: 'in_progress',
    cancelReason: null,
    duplicateOfId: null,
    initiativeId: null,
    projectIds: [P1],
    functionalAreas: [],
    severity: 'high',
    changeRequestIds: [],
    comesAfter: [],
    context: false,
    rollup: null,
    createdBy: null,
    createdAt: T0,
    updatedAt: T1,
  },
];

// A stable uuid per file name.
function idOf(filename: string): string {
  const hex = Buffer.from(filename, 'utf8').toString('hex');
  return `00000000-0000-4000-8000-${hex.padEnd(12, '0').slice(0, 12)}`;
}

function wire(
  filename: string,
  contentType: AttachmentWire['contentType'] = 'text/plain',
): AttachmentWire {
  return {
    id: idOf(filename),
    customerId: CUSTOMER,
    filename,
    contentType,
    bytes: 4,
    createdAt: T0,
  };
}

const OLD = wire('old.log');
const OLDER = wire('older.log');

// Read without its files (the routes that answer one alone add `attachmentIds`).
const BARE_BUG: WorkItem = {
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
  functionalAreas: [],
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

const BUG: WorkItem = { ...BARE_BUG, attachmentIds: [OLDER.id, OLD.id] };

// ── the api ──────────────────────────────────────────────────────────────────

function jsonOf(body: RequestInit['body']): Record<string, unknown> {
  if (typeof body !== 'string') throw new TypeError('No JSON body was sent');
  return JSON.parse(body) as Record<string, unknown>;
}

const LIST = `/api/attachments?customerId=${CUSTOMER}&ownerKind=work_item&ownerId=${B17}`;
const UPLOAD = '/api/attachments?customerId=';

interface ApiOptions {
  // What the list route answers for B17; a Response for a refusal.
  readonly stored?: readonly AttachmentWire[] | Response;
  // Hold every upload until `release`.
  readonly hold?: boolean;
  // What a save answers, when not the saved work item.
  readonly refuseSave?: Response;
}

function stubApi({ stored = [OLDER, OLD], hold = false, refuseSave }: ApiOptions = {}) {
  const held: (() => void)[] = [];
  const fetch = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(LIST)) {
      return Promise.resolve(stored instanceof Response ? stored : Response.json({ data: stored }));
    }
    if (url.includes(UPLOAD) && init?.method === 'POST') {
      const query = new URL(url).searchParams;
      const file = wire(
        query.get('filename') ?? '',
        (query.get('contentType') ?? 'text/plain') as AttachmentWire['contentType'],
      );
      const answer = Response.json({ data: file }, { status: 201 });
      if (!hold) return Promise.resolve(answer);
      return new Promise<Response>((resolve) => {
        held.push(() => {
          resolve(answer);
        });
      });
    }
    if (url.endsWith(`/api/work-items/${B17}`) && init?.method === 'PATCH') {
      if (refuseSave !== undefined) return Promise.resolve(refuseSave);
      const body = jsonOf(init.body);
      return Promise.resolve(
        Response.json({
          data: {
            ...BARE_BUG,
            ...body,
            updatedAt: T3,
            attachmentIds: body['attachmentIds'] ?? BUG.attachmentIds,
          },
        }),
      );
    }
    if (url.endsWith('/api/work-items') && init?.method === 'POST') {
      const body = jsonOf(init.body);
      return Promise.resolve(Response.json({ data: { ...BARE_BUG, ...body } }, { status: 201 }));
    }
    if (url.includes('/api/work-items/aids/')) {
      return Promise.resolve(Response.json({ data: { suggestions: [] } }));
    }
    return Promise.resolve(
      Response.json({ error: { code: 'NOT_STUBBED', message: url } }, { status: 500 }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  return {
    fetch,
    release: () => {
      for (const go of held.splice(0)) go();
    },
  };
}

function patches(fetch: ReturnType<typeof stubApi>['fetch']): Record<string, unknown>[] {
  return fetch.mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => jsonOf(init?.body));
}

function uploads(fetch: ReturnType<typeof stubApi>['fetch']) {
  return fetch.mock.calls.filter(
    ([input, init]) => String(input).includes(UPLOAD) && init?.method === 'POST',
  );
}

// ── rendering ────────────────────────────────────────────────────────────────

function renderPane(open: OpenPane, overrides: Partial<WorkItemPaneProps> = {}) {
  const onSaved = vi.fn();
  const onCreated = vi.fn();
  const props: WorkItemPaneProps = {
    open,
    tenant: TENANT,
    me: ME,
    choices: CHOICES,
    functionalAreas: AREAS,
    allItems: ROWS,
    onClose: vi.fn(),
    onOpenItem: vi.fn(),
    onNew: vi.fn(),
    onCreated,
    onSaved,
    onDeleted: vi.fn(),
    ...overrides,
  };
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <WorkItemPane {...props} />
    </BrowserApiProvider>,
  );
  return { onSaved, onCreated };
}

const tray = () => screen.getByRole('list', { name: 'Attachments' });
const trayNames = () =>
  within(tray())
    .getAllByRole('listitem')
    .map((li) => li.querySelector('.font-medium')?.textContent);
const fileInput = () =>
  screen.getByLabelText<HTMLInputElement>('Attachments', { selector: 'input' });
const dirty = () => screen.queryByText('Unsaved changes') !== null;
const title = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' });

async function save(user: ReturnType<typeof userEvent.setup>, onSaved: ReturnType<typeof vi.fn>) {
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => {
    expect(onSaved).toHaveBeenCalled();
  });
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:http://web.test/1');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// ── the tray ────────────────────────────────────────────────────────────────

describe('PaneAttachments — a stored work item', () => {
  it('lists the files read back from the attachments route, and is clean', async () => {
    const { fetch } = stubApi();
    renderPane({ mode: 'item', item: BUG });
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log']);
    });
    const list = fetch.mock.calls.filter(([input]) => String(input).endsWith(LIST));
    expect(list).toHaveLength(1);
    expect(new Headers(list[0]?.[1]?.headers).get('authorization')).toBe('Bearer t');
    expect(dirty()).toBe(false);
  });

  it('a file attached is uploaded, dirties the pane, and the save sends it after the others', async () => {
    const { fetch } = stubApi();
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log']);
    });

    await user.upload(fileInput(), new File(['boom'], 'new.log', { type: 'text/plain' }));
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log', 'new.log']);
    });
    expect(uploads(fetch)).toHaveLength(1);
    expect(new URL(String(uploads(fetch)[0]?.[0])).searchParams.get('customerId')).toBe(CUSTOMER);
    expect(dirty()).toBe(true);

    await save(user, onSaved);
    expect(patches(fetch)).toHaveLength(1);
    expect(patches(fetch)[0]?.['attachmentIds']).toEqual([OLDER.id, OLD.id, idOf('new.log')]);
    await waitFor(() => {
      expect(dirty()).toBe(false);
    });
    expect(trayNames()).toEqual(['older.log', 'old.log', 'new.log']);
  });

  it('Remove dirties the pane and the save sends the rest', async () => {
    const { fetch } = stubApi();
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    await user.click(await screen.findByRole('button', { name: 'Remove older.log' }));
    expect(trayNames()).toEqual(['old.log']);
    expect(dirty()).toBe(true);

    await save(user, onSaved);
    expect(patches(fetch)[0]?.['attachmentIds']).toEqual([OLD.id]);
  });

  it('removing the last one sends an empty list and the tray goes', async () => {
    const { fetch } = stubApi({ stored: [OLD] });
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: { ...BUG, attachmentIds: [OLD.id] } });
    await user.click(await screen.findByRole('button', { name: 'Remove old.log' }));
    expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
    await save(user, onSaved);
    expect(patches(fetch)[0]?.['attachmentIds']).toEqual([]);
  });

  it('Discard brings the stored files back and the pane is clean', async () => {
    const { fetch } = stubApi();
    const user = userEvent.setup();
    renderPane({ mode: 'item', item: BUG });
    await user.click(await screen.findByRole('button', { name: 'Remove old.log' }));
    await user.upload(fileInput(), new File(['boom'], 'new.log', { type: 'text/plain' }));
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'new.log']);
    });
    expect(dirty()).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(trayNames()).toEqual(['older.log', 'old.log']);
    expect(dirty()).toBe(false);
    expect(patches(fetch)).toHaveLength(0);
  });

  it('removing a file and attaching it back is clean again', async () => {
    stubApi({ stored: [OLD] });
    const user = userEvent.setup();
    renderPane({ mode: 'item', item: { ...BUG, attachmentIds: [OLD.id] } });
    await user.click(await screen.findByRole('button', { name: 'Remove old.log' }));
    expect(dirty()).toBe(true);
    await user.upload(fileInput(), new File(['boom'], 'old.log', { type: 'text/plain' }));
    await waitFor(() => {
      expect(trayNames()).toEqual(['old.log']);
    });
    expect(dirty()).toBe(false);
  });

  it('two uploads that settle together both land', async () => {
    const { fetch, release } = stubApi({ hold: true });
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log']);
    });

    await user.upload(fileInput(), [
      new File(['a'], 'a.log', { type: 'text/plain' }),
      new File(['b'], 'b.log', { type: 'text/plain' }),
    ]);
    expect(uploads(fetch)).toHaveLength(2);
    expect(within(tray()).getAllByText('uploading…')).toHaveLength(2);
    release();
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log', 'a.log', 'b.log']);
    });

    await save(user, onSaved);
    expect(patches(fetch)[0]?.['attachmentIds']).toEqual([
      OLDER.id,
      OLD.id,
      idOf('a.log'),
      idOf('b.log'),
    ]);
  });

  it('an image pasted into a text field is written there and attached', async () => {
    const { fetch } = stubApi();
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BUG });
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log']);
    });
    const happened = screen.getByLabelText<HTMLTextAreaElement>('What happened');
    happened.setSelectionRange(happened.value.length, happened.value.length);
    fireEvent.paste(happened, {
      clipboardData: {
        files: [new File(['png'], 'shot.png', { type: 'image/png' })],
        types: ['Files'],
        getData: () => '',
      },
    });
    const ref = `![shot.png](attachment:${idOf('shot.png')})`;
    await waitFor(() => {
      expect(happened.value).toBe(`${BARE_BUG.description}\n${ref}`);
    });
    expect(trayNames()).toEqual(['older.log', 'old.log', 'shot.png']);

    await save(user, onSaved);
    expect(patches(fetch)[0]).toMatchObject({
      description: `${BARE_BUG.description}\n${ref}`,
      attachmentIds: [OLDER.id, OLD.id, idOf('shot.png')],
    });
  });

  it("shows the api's problem on attachmentIds under the tray", async () => {
    stubApi({
      stored: [OLD],
      refuseSave: Response.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'VALIDATION_FAILED',
            details: {
              problems: [{ field: 'attachmentIds', message: 'Not this customer’s file.' }],
            },
          },
        },
        { status: 422 },
      ),
    });
    const user = userEvent.setup();
    renderPane({ mode: 'item', item: { ...BUG, attachmentIds: [OLD.id] } });
    await user.click(await screen.findByRole('button', { name: 'Remove old.log' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Not this customer’s file.')).toBeTruthy();
    expect(dirty()).toBe(true);
  });
});

describe('PaneAttachments — a work item read without its files', () => {
  it('lists its stored files and sends no attachmentIds when they are untouched', async () => {
    const { fetch } = stubApi();
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BARE_BUG });
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log']);
    });
    expect(dirty()).toBe(false);

    await user.type(title(), '!');
    await save(user, onSaved);
    expect(patches(fetch)).toHaveLength(1);
    expect(patches(fetch)[0]).not.toHaveProperty('attachmentIds');
  });

  it('a file attached sends the stored ones and the new one', async () => {
    const { fetch } = stubApi();
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BARE_BUG });
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log']);
    });
    await user.upload(fileInput(), new File(['boom'], 'new.log', { type: 'text/plain' }));
    await waitFor(() => {
      expect(trayNames()).toEqual(['older.log', 'old.log', 'new.log']);
    });
    expect(dirty()).toBe(true);
    await save(user, onSaved);
    expect(patches(fetch)[0]?.['attachmentIds']).toEqual([OLDER.id, OLD.id, idOf('new.log')]);
  });

  // A draft read without its files waits for the list before anything is attached: a save that
  // sent only a new file would unlink every one the work item has. When the list cannot be read,
  // it says so, takes no file, and a save sends no `attachmentIds`.
  it('takes no file while its list is unknown, says so when it cannot be read, and keeps the files', async () => {
    const { fetch } = stubApi({
      stored: Response.json({ error: { code: 'BOOM', message: 'down' } }, { status: 500 }),
    });
    const user = userEvent.setup();
    const { onSaved } = renderPane({ mode: 'item', item: BARE_BUG });
    expect(await screen.findByText(/Its files could not be read/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Attach a file' })).toHaveProperty('disabled', true);
    await user.type(screen.getByLabelText('What happened'), ' again');
    await save(user, onSaved);
    expect(patches(fetch)[0]).not.toHaveProperty('attachmentIds');
  });
});

describe('PaneAttachments — a new work item', () => {
  it('reads no list, and creates with the files attached', async () => {
    const { fetch } = stubApi();
    const user = userEvent.setup();
    const { onCreated } = renderPane({ mode: 'new', kind: 'bug', initiativeId: null });
    expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
    await user.upload(fileInput(), new File(['boom'], 'new.log', { type: 'text/plain' }));
    await waitFor(() => {
      expect(trayNames()).toEqual(['new.log']);
    });
    await user.type(title(), 'Login fails');
    await user.type(screen.getByLabelText('What happened'), 'It 500s');
    await user.type(screen.getByLabelText('What should happen'), 'It logs in');
    await user.click(screen.getByRole('button', { name: /^Create bug/ }));
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalled();
    });
    const create = fetch.mock.calls.find(
      ([input, init]) => String(input).endsWith('/api/work-items') && init?.method === 'POST',
    );
    expect(jsonOf(create?.[1]?.body)).toMatchObject({
      attachmentIds: [idOf('new.log')],
    });
  });
});
