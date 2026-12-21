// @vitest-environment jsdom

// One proposal in the proposals dialog's detail (CR-9), on the real workspace: the provenance said
// once on one meta line with its age, then What, Why and the rest of the draft, the description
// not repeated and what was written kept as written; Accept straight away when the change request
// gives the project, after picking one when it does not (or when the api says it gives none);
// Decline with a note; Reconsider; File it for an accept whose filing did not finish; the filed
// link; a busy proposal disabled when shown again; and All proposals back to the list. A Review
// follow-ups proposal's original finding folded beneath its summary, closed (CR-12).

import {
  type ChoiceProduct,
  ORIGINAL_FINDING_MARKER,
  REVIEW_FOLLOW_UPS_SYSTEM_ID,
  type WorkItemProposalWire,
} from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Button } from '@/shared/components/ui/button';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { ProposalDetail } from './ProposalDetail';
import { useProposals } from './useProposals';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const PROJECT = '00000000-0000-4000-8000-0000000000b1';
const PRODUCTS: ChoiceProduct[] = [
  {
    id: '00000000-0000-4000-8000-0000000000b0',
    name: 'Rogo',
    projects: [{ id: PROJECT, name: 'rogo-mvp-test', repositories: [] }],
  },
];

function proposal(
  over: Partial<WorkItemProposalWire> & Pick<WorkItemProposalWire, 'id'>,
): WorkItemProposalWire {
  return {
    customerId: CUSTOMER,
    kind: 'tech_debt',
    key: `models/${over.id.slice(-2)}`,
    status: 'pending',
    draft: {
      title: 'Raise the developer’s turn cap',
      description: 'It costs a failed attempt per CR.',
      cost: 'A failed attempt per CR',
      foundIn: 'apps/api/agents',
    },
    rationale: 'Three runs hit the cap.',
    changeRequestId: null,
    changeRequestRef: null,
    proposer: { kind: 'system', id: '00000000-0000-4000-8000-0000000000c1', name: 'Rogo ops bots' },
    proposedBy: 'models',
    decidedBy: null,
    decidedAt: null,
    note: null,
    projectId: null,
    workItemId: null,
    workItemRef: null,
    filingError: null,
    link: `http://web.test/work-item-proposals/${over.id}`,
    createdAt: '2026-10-07T10:00:00.000Z',
    updatedAt: '2026-10-07T10:00:00.000Z',
    ...over,
  };
}

const FROM_CR = proposal({
  id: '00000000-0000-4000-8000-0000000000f1',
  changeRequestId: '00000000-0000-4000-8000-0000000000e1',
  changeRequestRef: 'CR-12',
  proposer: { kind: 'system', id: '00000000-0000-4000-8000-0000000000c2', name: 'cr-reviewer' },
  proposedBy: 'cr-reviewer',
  // The proposer wrote its own name into its prose: that stays as written.
  rationale: 'cr-reviewer saw it in CR-12.\n\n  Twice.',
});
const NO_CR = proposal({
  id: '00000000-0000-4000-8000-0000000000f2',
  kind: 'request',
  draft: { title: 'Switch the fast tier’s fallback', description: 'The leaderboard moved.' },
});
const UNFILED = proposal({
  id: '00000000-0000-4000-8000-0000000000f3',
  status: 'accepted',
  decidedBy: 'ada@example.com',
  draft: { title: 'Cap the retries', description: 'They loop.', cost: 'Tokens' },
  filingError: 'the database went away',
});
const DECLINED = proposal({
  id: '00000000-0000-4000-8000-0000000000f4',
  status: 'declined',
  decidedBy: 'ada@example.com',
  note: 'Not this quarter.',
  draft: { title: 'Drop the old queue', description: 'Nothing uses it.', cost: 'A worker' },
});
const FILED = proposal({
  id: '00000000-0000-4000-8000-0000000000f5',
  status: 'accepted',
  decidedBy: 'ada@example.com',
  workItemId: '00000000-0000-4000-8000-0000000000d5',
  workItemRef: 'TD-5',
});

const fetchMock = vi.fn();
const onFiled = vi.fn();
let reads: Record<string, unknown>;
let posted: { status: number; body: unknown };
// A POST held until the spec lets it go.
let hold: Promise<void> | null;
let releaseHold: (() => void) | null = null;

beforeEach(() => {
  reads = {};
  posted = { status: 200, body: { data: null } };
  hold = null;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.test', '');
    if ((init.method ?? 'GET') === 'POST') {
      if (hold !== null) await hold;
      return Response.json(posted.body, { status: posted.status });
    }
    const found = Object.entries(reads).find(([prefix]) => path.startsWith(prefix));
    if (found === undefined) {
      return Response.json(
        { error: { code: 'NOT_FOUND', message: 'No proposal' } },
        { status: 404 },
      );
    }
    return Response.json({ data: found[1] });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  onFiled.mockClear();
});

function openList(...rows: WorkItemProposalWire[]): void {
  reads[`/api/work-item-proposals?customerId=${CUSTOMER}&status=open`] = rows;
}

// The workspace, opened on a proposal by its link, with its detail and the selection's controls.
function Harness({ linked }: { readonly linked: string }) {
  const workspace = useProposals(CUSTOMER, linked);
  const shown = workspace.selected?.proposal ?? null;
  return (
    <div>
      {workspace.rows.map((row) => (
        <Button
          key={row.id}
          type="button"
          onClick={() => {
            workspace.select(row.id);
          }}
        >
          {`Select ${row.draft.title}`}
        </Button>
      ))}
      <output data-testid="list-shown">{String(workspace.listShown)}</output>
      {shown === null ? null : (
        <ProposalDetail
          key={shown.id}
          proposal={shown}
          products={PRODUCTS}
          workspace={workspace}
          onFiled={onFiled}
        />
      )}
    </div>
  );
}

function renderDetail(linked: string) {
  return render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <Harness linked={linked} />
    </BrowserApiProvider>,
  );
}

function posts(): { path: string; body: unknown }[] {
  return fetchMock.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(([url, init]) => ({
      path: String(url).replace('https://api.test', ''),
      body: JSON.parse((init as RequestInit).body as string),
    }));
}

const filed = (
  row: WorkItemProposalWire,
  ref: string | null,
  filingError: string | null = null,
) => ({
  data: {
    proposal: { ...row, status: 'accepted', workItemRef: ref },
    workItem:
      ref === null ? null : { id: '00000000-0000-4000-8000-0000000000d9', displayNumber: ref },
    filingError,
  },
});

describe('ProposalDetail — what it says', () => {
  it('says the provenance once on one meta line with its age, then What, Why and the draft', async () => {
    openList(FROM_CR);
    renderDetail(FROM_CR.id);
    const detail = await screen.findByRole('article', { name: 'Raise the developer’s turn cap' });
    const meta = within(detail).getByTestId('proposal-meta');
    expect(meta.textContent).toMatch(/^cr-reviewer · from CR-12 · /);
    expect(within(meta).getByText((_, el) => el?.tagName === 'TIME')).toBeTruthy();
    const headings = within(detail)
      .getAllByRole('heading', { level: 4 })
      .map((h) => h.textContent);
    expect(headings).toEqual(['What', 'Why']);
    expect(within(detail).getByText('It costs a failed attempt per CR.')).toBeTruthy();
    const draft = detail.querySelector('dl');
    expect([...(draft?.querySelectorAll('dt') ?? [])].map((dt) => dt.textContent)).toEqual([
      'What it costs',
      'Found in',
    ]);
    // The description is said once, under What.
    expect(within(detail).getAllByText('It costs a failed attempt per CR.')).toHaveLength(1);
  });

  it('keeps what the proposer wrote as written, its own name and its whitespace included', async () => {
    openList(FROM_CR);
    renderDetail(FROM_CR.id);
    const detail = await screen.findByRole('article');
    const why = within(detail).getByText(
      (_, el) => el?.textContent === FROM_CR.rationale && el.tagName === 'P',
    );
    expect(why.className).toContain('whitespace-pre-wrap');
  });
});

describe('ProposalDetail — what a person does with it', () => {
  it('accepts one from a change request at once and hands the work item to the page', async () => {
    openList(FROM_CR);
    posted = { status: 200, body: filed(FROM_CR, 'TD-7') };
    renderDetail(FROM_CR.id);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => {
      expect(onFiled).toHaveBeenCalledWith(FROM_CR.id, 'TD-7', expect.any(Number));
    });
    expect(posts()).toEqual([
      { path: `/api/work-item-proposals/${FROM_CR.id}/accept`, body: { customerId: CUSTOMER } },
    ]);
  });

  it('asks for the project when the draft names no change request, and files it there', async () => {
    openList(NO_CR);
    posted = { status: 200, body: filed(NO_CR, 'RQ-3') };
    renderDetail(NO_CR.id);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await userEvent.click(screen.getByRole('button', { name: 'Accept and file' }));
    expect(screen.getByText('Pick the project it is filed in.')).toBeTruthy();
    expect(posts()).toEqual([]);
    await userEvent.selectOptions(screen.getByLabelText('Project'), PROJECT);
    await userEvent.click(screen.getByRole('button', { name: 'Accept and file' }));
    await waitFor(() => {
      expect(onFiled).toHaveBeenCalledWith(NO_CR.id, 'RQ-3', expect.any(Number));
    });
    expect(posts()[0]?.body).toEqual({ customerId: CUSTOMER, projectId: PROJECT });
  });

  it('offers the project a proposal names already picked, and files it there', async () => {
    const named = { ...NO_CR, fileInProjectId: PROJECT };
    openList(named);
    posted = { status: 200, body: filed(named, 'RQ-4') };
    renderDetail(named.id);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(screen.getByLabelText<HTMLSelectElement>('Project').value).toBe(PROJECT);
    expect(posts()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Accept and file' }));
    await waitFor(() => {
      expect(onFiled).toHaveBeenCalledWith(named.id, 'RQ-4', expect.any(Number));
    });
    expect(posts()[0]?.body).toEqual({ customerId: CUSTOMER, projectId: PROJECT });
  });

  it('asks for the project when the api says the change request gives none', async () => {
    openList(FROM_CR);
    posted = {
      status: 422,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'The work item is not valid.',
          details: { problems: [{ field: 'projectIds', message: 'Pick the project.' }] },
        },
      },
    };
    renderDetail(FROM_CR.id);
    await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Pick the project.')).toBeTruthy();
    expect(screen.getByLabelText('Project').getAttribute('aria-invalid')).toBe('true');
    expect(onFiled).not.toHaveBeenCalled();
  });

  it('declines with a note', async () => {
    openList(NO_CR);
    posted = { status: 200, body: { data: { ...NO_CR, status: 'declined' } } };
    renderDetail(NO_CR.id);
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await userEvent.type(screen.getByLabelText('Why not (optional)'), 'Not this quarter.');
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => {
      expect(posts()).toEqual([
        {
          path: `/api/work-item-proposals/${NO_CR.id}/decline`,
          body: { customerId: CUSTOMER, note: 'Not this quarter.' },
        },
      ]);
    });
  });

  it('reconsiders a declined one', async () => {
    openList();
    reads[`/api/work-item-proposals/${DECLINED.id}?customerId=${CUSTOMER}`] = DECLINED;
    posted = { status: 200, body: { data: { ...DECLINED, status: 'pending' } } };
    renderDetail(DECLINED.id);
    expect(await screen.findByText('Declined by ada@example.com: Not this quarter.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reconsider' }));
    await waitFor(() => {
      expect(posts()).toEqual([
        {
          path: `/api/work-item-proposals/${DECLINED.id}/reconsider`,
          body: { customerId: CUSTOMER },
        },
      ]);
    });
  });

  it('says an accept whose filing did not finish, and File it files it', async () => {
    openList(UNFILED);
    renderDetail(UNFILED.id);
    expect((await screen.findByTestId('proposal-not-filed')).textContent).toBe(
      'Accepted by ada@example.com; its work item was not filed: the database went away.',
    );
    posted = { status: 200, body: filed(UNFILED, null, 'the database went away') };
    await userEvent.click(screen.getByRole('button', { name: 'File it' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Accepted, but the work item was not filed: the database went away. File it to try again.',
    );
    posted = { status: 200, body: filed(UNFILED, 'TD-9') };
    await userEvent.click(await screen.findByRole('button', { name: 'File it' }));
    await waitFor(() => {
      expect(onFiled).toHaveBeenCalledWith(UNFILED.id, 'TD-9', expect.any(Number));
    });
  });

  it('opens a filed one’s work item from its link', async () => {
    openList();
    reads[`/api/work-item-proposals/${FILED.id}?customerId=${CUSTOMER}`] = FILED;
    renderDetail(FILED.id);
    await userEvent.click(await screen.findByRole('button', { name: 'TD-5' }));
    expect(onFiled).toHaveBeenCalledWith(FILED.id, 'TD-5', expect.any(Number));
    expect(posts()).toEqual([]);
  });

  it('keeps a busy proposal’s actions disabled when it is shown again', async () => {
    openList(NO_CR, FROM_CR);
    hold = new Promise((resolve) => {
      releaseHold = resolve;
    });
    posted = { status: 200, body: { data: { ...NO_CR, status: 'declined' } } };
    renderDetail(NO_CR.id);
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await userEvent.type(screen.getByLabelText('Why not (optional)'), 'Later.');
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await userEvent.click(screen.getByRole('button', { name: `Select ${FROM_CR.draft.title}` }));
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', false);
    await userEvent.click(screen.getByRole('button', { name: `Select ${NO_CR.draft.title}` }));
    expect(screen.getByRole('button', { name: 'Decline' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Why not (optional)')).toHaveProperty('value', 'Later.');
    releaseHold?.();
    await waitFor(() => {
      expect(posts()).toHaveLength(1);
    });
  });

  it('All proposals shows the list and keeps the form', async () => {
    openList(NO_CR);
    renderDetail(NO_CR.id);
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await userEvent.type(screen.getByLabelText('Why not (optional)'), 'Later.');
    await userEvent.click(screen.getByRole('button', { name: 'All proposals' }));
    expect(screen.getByTestId('list-shown').textContent).toBe('true');
    expect(screen.getByLabelText('Why not (optional)')).toHaveProperty('value', 'Later.');
  });
});

// CR-12: the reviewer's original finding, folded under the model-written summary.
const SUMMARY = 'The audit log has no retention. Set a retention period.';
const STEP_LINE = 'Raised in review step phase-4--code_review_l3 (c3).';
const FINDING = `${'Phase 4 delivers none of its three Delivers. '.repeat(20)}\nK2 lands only a text-only local queue.`;
const REVIEW_SYSTEM = {
  kind: 'system' as const,
  id: REVIEW_FOLLOW_UPS_SYSTEM_ID,
  name: 'Review follow-ups',
};
function followUp(id: string, description: string, title = `Follow-up ${id.slice(-2)}`) {
  return proposal({
    id,
    changeRequestId: '00000000-0000-4000-8000-0000000000e1',
    changeRequestRef: 'CR-12',
    proposer: REVIEW_SYSTEM,
    proposedBy: 'code_review_l3',
    draft: {
      title,
      description,
      cost: 'Not assessed in review',
      proposedFix: 'Build phase 1 first.',
      foundIn: '_docs/conversations.md:342',
    },
  });
}
const ENRICHED = `${SUMMARY}\n\nObligation: check.side-effects#2.\n\n${STEP_LINE}\n\n${ORIGINAL_FINDING_MARKER}\n${FINDING}`;
const FOLDED = followUp('00000000-0000-4000-8000-0000000000a6', ENRICHED);
const FOLDED_TOO = followUp('00000000-0000-4000-8000-0000000000a7', ENRICHED, 'Another follow-up');

// The detail with no key of its own: only the disclosure's key can close it again.
function Unkeyed({
  shown,
  visit,
}: {
  readonly shown: WorkItemProposalWire;
  readonly visit: number;
}) {
  const workspace = useProposals(CUSTOMER, null);
  return (
    <ProposalDetail
      proposal={shown}
      products={PRODUCTS}
      workspace={{ ...workspace, visit }}
      onFiled={onFiled}
    />
  );
}

function renderUnkeyed(shown: WorkItemProposalWire, visit: number) {
  const tree = (props: { shown: WorkItemProposalWire; visit: number }) => (
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <Unkeyed shown={props.shown} visit={props.visit} />
    </BrowserApiProvider>
  );
  const view = render(tree({ shown, visit }));
  return {
    rerender: (next: WorkItemProposalWire, nextVisit: number) => {
      view.rerender(tree({ shown: next, visit: nextVisit }));
    },
  };
}

const detailsOf = (article: HTMLElement) => article.querySelector('details');

describe("ProposalDetail — a review follow-up's original finding", () => {
  it('shows the summary and folds the full finding into a closed, focusable disclosure', async () => {
    openList(FOLDED);
    renderDetail(FOLDED.id);
    const detail = await screen.findByRole('article', { name: FOLDED.draft.title });
    const what = within(detail).getByText(
      (_, el) => el?.tagName === 'P' && el.textContent.startsWith(SUMMARY),
    );
    expect(what.textContent).toBe(
      `${SUMMARY}\n\nObligation: check.side-effects#2.\n\n${STEP_LINE}`,
    );
    expect(what.textContent).not.toContain(ORIGINAL_FINDING_MARKER);
    const details = detailsOf(detail);
    expect(details?.open).toBe(false);
    const summary = within(detail).getByText("Reviewer's original finding");
    expect(summary.tagName).toBe('SUMMARY');
    expect(details?.querySelector('p')?.textContent).toBe(FINDING);
    expect(details?.querySelector('p')?.className).toContain('whitespace-pre-wrap');
    // A native <summary>: in the tab order, opened by Enter or Space in a browser (jsdom does not
    // activate it from the keyboard; proposals-dialog.spec.ts presses Enter on it), and by a click.
    summary.focus();
    expect(document.activeElement).toBe(summary);
    await userEvent.click(summary);
    expect(details?.open).toBe(true);
  });

  it('keeps the fix, the location, the step line, Why and the actions as they are', async () => {
    openList(FOLDED);
    renderDetail(FOLDED.id);
    const detail = await screen.findByRole('article', { name: FOLDED.draft.title });
    expect(
      within(detail)
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.textContent),
    ).toEqual(['What', 'Why']);
    const draft = detail.querySelector('dl');
    expect([...(draft?.querySelectorAll('dd') ?? [])].map((dd) => dd.textContent)).toEqual([
      'Not assessed in review',
      'Build phase 1 first.',
      '_docs/conversations.md:342',
    ]);
    expect(
      within(detail).getByText(/Raised in review step phase-4--code_review_l3 \(c3\)\./),
    ).toBeTruthy();
    expect(within(detail).getByText(FOLDED.rationale)).toBeTruthy();
    expect(within(detail).getByRole('button', { name: 'Accept' })).toBeTruthy();
    expect(within(detail).getByRole('button', { name: 'Decline' })).toBeTruthy();
  });

  it('shows another proposer’s description whole, marker and all', async () => {
    const other = { ...FOLDED, proposer: FROM_CR.proposer };
    openList(other);
    renderDetail(other.id);
    const detail = await screen.findByRole('article', { name: other.draft.title });
    expect(detailsOf(detail)).toBeNull();
    expect(
      within(detail).getByText((_, el) => el?.tagName === 'P' && el.textContent === ENRICHED),
    ).toBeTruthy();
  });

  it('shows a review follow-up with no marker line whole, as today', async () => {
    const legacy = followUp('00000000-0000-4000-8000-0000000000a8', `${FINDING}\n\n${STEP_LINE}`);
    openList(legacy);
    renderDetail(legacy.id);
    const detail = await screen.findByRole('article', { name: legacy.draft.title });
    expect(detailsOf(detail)).toBeNull();
    expect(
      within(detail).getByText(
        (_, el) => el?.tagName === 'P' && el.textContent === legacy.draft.description,
      ),
    ).toBeTruthy();
  });

  it('folds at the first marker line: a legacy finding quoting the marker loses nothing', async () => {
    // Today's draft whose finding itself holds the marker line, then a second one.
    const legacy = followUp(
      '00000000-0000-4000-8000-0000000000a9',
      `It quotes:\n${ORIGINAL_FINDING_MARKER}\nthe rest\n${ORIGINAL_FINDING_MARKER}\nmore\n\n${STEP_LINE}`,
    );
    openList(legacy);
    renderDetail(legacy.id);
    const detail = await screen.findByRole('article', { name: legacy.draft.title });
    expect(within(detail).getByText('It quotes:')).toBeTruthy();
    expect(detailsOf(detail)?.querySelector('p')?.textContent).toBe(
      `the rest\n${ORIGINAL_FINDING_MARKER}\nmore\n\n${STEP_LINE}`,
    );
  });

  it('renders HTML in the finding as text', async () => {
    const html = followUp(
      '00000000-0000-4000-8000-0000000000aa',
      `${SUMMARY}\n\n${ORIGINAL_FINDING_MARKER}\n<img src=x onerror="alert(1)"><b>bold</b>`,
    );
    openList(html);
    renderDetail(html.id);
    const detail = await screen.findByRole('article', { name: html.draft.title });
    const original = detailsOf(detail)?.querySelector('p');
    expect(original?.textContent).toBe('<img src=x onerror="alert(1)"><b>bold</b>');
    expect(original?.querySelector('img')).toBeNull();
    expect(original?.querySelector('b')).toBeNull();
  });

  it('opens closed again on another selection and on a new customer visit', async () => {
    openList(FOLDED, FOLDED_TOO);
    const view = renderUnkeyed(FOLDED, 1);
    const first = await screen.findByRole('article', { name: FOLDED.draft.title });
    await userEvent.click(within(first).getByText("Reviewer's original finding"));
    expect(detailsOf(first)?.open).toBe(true);

    // Another proposal, the detail itself kept: its disclosure is closed.
    view.rerender(FOLDED_TOO, 1);
    const second = await screen.findByRole('article', { name: FOLDED_TOO.draft.title });
    expect(detailsOf(second)?.open).toBe(false);
    await userEvent.click(within(second).getByText("Reviewer's original finding"));
    expect(detailsOf(second)?.open).toBe(true);

    // The same proposal on a new visit to the customer: closed.
    view.rerender(FOLDED_TOO, 2);
    const again = await screen.findByRole('article', { name: FOLDED_TOO.draft.title });
    expect(detailsOf(again)?.open).toBe(false);
  });
});

it('an accepted System proposal names its captured idea after a fresh read, without opening a work item', async () => {
  const captured = proposal({
    ...FROM_CR,
    status: 'accepted',
    decidedBy: 'ada@example.com',
    captureAsIdea: true,
    idea: { id: '00000000-0000-4000-8000-0000000000d1', title: 'Checkout idea' },
  });
  openList();
  reads[`/api/work-item-proposals/${captured.id}?customerId=${CUSTOMER}`] = captured;
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="token">
      <Harness linked={captured.id} />
    </BrowserApiProvider>,
  );
  expect(await screen.findByText('Checkout idea')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Checkout idea' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'File it' })).toBeNull();
  expect(screen.queryByText(/work item was not filed/)).toBeNull();
  expect(onFiled).not.toHaveBeenCalled();
});
it('a successful idea capture result updates the workspace without a false filing failure', async () => {
  const pending = proposal({ ...FROM_CR, captureAsIdea: true });
  openList(pending);
  reads[`/api/work-item-proposals/${pending.id}?customerId=${CUSTOMER}`] = pending;
  const captured = {
    ...pending,
    status: 'accepted' as const,
    idea: { id: '00000000-0000-4000-8000-0000000000d2', title: 'Captured checkout' },
    decidedBy: 'ada@example.com',
  };
  posted = {
    status: 200,
    body: { data: { proposal: captured, idea: captured.idea, workItem: null, filingError: null } },
  };
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="token">
      <Harness linked={pending.id} />
    </BrowserApiProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
  expect(await screen.findByText('Captured checkout')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(onFiled).not.toHaveBeenCalled();
});
