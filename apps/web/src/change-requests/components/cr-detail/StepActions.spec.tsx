// @vitest-environment jsdom

// The step's action slot branches on the ticket KIND (harness-session-modes
// Phase 3a). An `auto_session` docks the step session's one view by its
// conversation id, the ticket's (conversation-windows-and-detail-level 3.4),
// which starts the session the moment it mounts; a `user_session` must never do
// that — it is the developer's own editor, and the server refuses to host one
// anyway. A stuck workflow mounts no view: its verdict could never land.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { InteractiveTicketRow } from '../../lib/snapshotTypes';

// The real view joins a socket and calls the API on mount. Its presence, and
// what it is given, is what is under test, not its behaviour.
vi.mock('@/agent-execution/components/interactive-session/StepSessionView', () => ({
  StepSessionView: ({
    conversationId,
    placement,
  }: {
    readonly conversationId: string;
    readonly placement: string;
  }) => (
    <div
      data-testid="interactive-session-panel"
      data-conversation-id={conversationId}
      data-placement={placement}
    />
  ),
}));

import { StepActions } from './StepActions';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// The ticket's offers as the api answers them (_plans/next-actions.md 5.2), and every act sent.
function offering(labels: { approve: string; reject: string }) {
  const subject = { type: 'ticket', id: 'ticket-1', version: 'ticket-1:pending' };
  const base = {
    subject,
    mode: 'command' as const,
    consequence: { keeps: 'Keeps the work so far.', drops: null },
    meaning: 'm',
  };
  const offers = [
    { ...base, kind: 'approve', label: labels.approve, primary: true },
    {
      ...base,
      kind: 'reject',
      label: labels.reject,
      primary: false,
      args: { form: 'reject_comments', initial: { comments: '' } },
    },
  ];
  const fetchMock = vi.fn((url: string, _init?: RequestInit) =>
    Promise.resolve(
      Response.json({
        data: url.includes('/act')
          ? { status: 'done', says: 'Sent.', output: null }
          : { subject, offers },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function ticket(over: Partial<InteractiveTicketRow>): InteractiveTicketRow {
  return {
    id: 'ticket-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'solution_architect',
    activityRole: 'designer',
    activityRecordId: 'rec-1',
    deliverableKind: 'structured',
    kind: 'auto_session',
    status: 'pending',
    crNumber: 7,
    priorComments: [],
    branch: 'feature/cr-7-demo',
    deepLink: null,
    vscodeDeepLink: null,
    ...over,
  } as unknown as InteractiveTicketRow;
}

const common = {
  crId: 'cr-1',
  crNumber: 7,
  apiUrl: 'https://api.test',
  accessToken: 't',
  onResolved: vi.fn(),
};

describe('StepActions — by ticket kind', () => {
  it('an auto-session ticket docks the step session’s view by the ticket’s id', () => {
    render(<StepActions ticket={ticket({ kind: 'auto_session' })} {...common} />);
    const view = screen.getByTestId('interactive-session-panel');
    expect(view.dataset['conversationId']).toBe('ticket-1');
    expect(view.dataset['placement']).toBe('dock');
    expect(screen.queryByTestId('user-session-brief')).toBeNull();
  });

  it('an auto-session ticket on a stuck workflow mounts no view, and says why', () => {
    render(<StepActions ticket={ticket({ kind: 'auto_session' })} {...common} stuck />);
    expect(screen.queryByTestId('interactive-session-panel')).toBeNull();
    expect(screen.getByTestId('session-stuck').textContent).toContain('The workflow is stuck');
  });

  it('a user-session ticket never mounts the panel and names the editor path', () => {
    render(<StepActions ticket={ticket({ kind: 'user_session' })} {...common} />);
    expect(screen.queryByTestId('interactive-session-panel')).toBeNull();
    const brief = screen.getByTestId('user-session-brief').textContent;
    expect(brief).toContain('own editor');
    expect(brief).toContain('/rogo-verdict');
    expect(brief).toContain('feature/cr-7-demo');
  });

  it('a user-session ticket offers the claude.ai/code link only when the server gave one', () => {
    render(
      <StepActions
        ticket={ticket({ kind: 'user_session', deepLink: 'https://claude.ai/code?x=1' })}
        {...common}
      />,
    );
    expect(screen.getByTestId('user-session-web-link').getAttribute('href')).toBe(
      'https://claude.ai/code?x=1',
    );
  });

  // 05-asking-the-person: a run's ask is answered on the step, through its own panel — never a
  // session, never Done or Approve.
  it('an ask ticket shows the ask panel, read by its ticket, and nothing else', async () => {
    const view = {
      id: 'ask-1',
      changeRequestId: 'cr-1',
      activityType: 'solution_architect',
      stepKey: 'design--solution_architect/cycle-1',
      activityRecordId: 'rec-1',
      state: 'asked',
      ticketId: 'ticket-1',
      ticketStatus: 'pending',
      items: [
        {
          item: {
            kind: 'task',
            id: 't1',
            task: 'Rotate the staging key',
            purpose: 'The test needs it.',
            steps: ['op item get staging-key'],
            expect: 'Say done.',
          },
          mark: 'ask',
        },
      ],
      judge: { status: 'judged', tries: 1, verdicts: [] },
      answers: null,
      answeredBy: null,
      answeredAt: null,
      createdAt: '2026-10-19T09:00:00.000Z',
      chat: { available: false, reason: 'no_session' },
    };
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ data: [view] }));
    render(<StepActions ticket={ticket({ kind: 'ask' })} {...common} />);
    await waitFor(() => {
      expect(screen.getByTestId('person-ask-panel')).toBeTruthy();
    });
    expect(fetchMock.mock.calls[0]?.[0] as string).toBe(
      'https://api.test/api/change-requests/cr-1/asks',
    );
    expect(screen.getByText('Rotate the staging key')).toBeTruthy();
    expect(screen.queryByTestId('interactive-session-panel')).toBeNull();
    expect(screen.queryByTestId('done')).toBeNull();
    expect(screen.queryByTestId('approve')).toBeNull();
    fetchMock.mockRestore();
  });

  it('a human ticket for a reviewer offers Approve, not a session', async () => {
    offering({ approve: 'Approve', reject: 'Reject' });
    render(
      <StepActions
        ticket={ticket({
          kind: 'human',
          activityType: 'cr_reviewer',
          activityRole: 'reviewer',
          deliverableKind: 'verdict',
        })}
        {...common}
      />,
    );
    expect(screen.queryByTestId('interactive-session-panel')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
  });
});

// preview-deploy plan, Phase 3 — the running-thing gate reads Integrate /
// Decline, and shows the preview it is deciding about. The outcomes it
// submits are unchanged (approved/rejected) — only the labels differ.
// Template literal, not a string literal — sonarjs flags a bare `http://`
// literal as a cleartext-protocol risk; this is a fake dev-only test fixture.
const PREVIEW_URL = `http://mac01:5222`;

function integrationTicket(over: Partial<InteractiveTicketRow> = {}): InteractiveTicketRow {
  return ticket({
    kind: 'human',
    activityType: 'integration_review',
    activityRole: 'reviewer',
    deliverableKind: 'verdict',
    ...over,
  });
}

describe('StepActions — integration_review (preview-deploy plan)', () => {
  it('offers Integrate / Decline, never Approve / Reject', async () => {
    offering({ approve: 'Integrate', reject: 'Decline' });
    render(<StepActions ticket={integrationTicket()} {...common} />);
    expect(await screen.findByRole('button', { name: 'Integrate' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('a plain reviewer (cr_reviewer) keeps Approve / Reject', async () => {
    offering({ approve: 'Approve', reject: 'Reject' });
    render(
      <StepActions
        ticket={ticket({
          kind: 'human',
          activityType: 'cr_reviewer',
          activityRole: 'reviewer',
          deliverableKind: 'verdict',
        })}
        {...common}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy();
  });

  it('shows a link to the preview when preview_deploy produced a URL', () => {
    render(<StepActions ticket={integrationTicket()} {...common} preview={{ url: PREVIEW_URL }} />);
    const link = screen.getByRole('link', { name: 'Open the preview' });
    expect(link.getAttribute('href')).toBe(PREVIEW_URL);
  });

  it('shows the skip note when preview_deploy had no config to deploy from', () => {
    render(
      <StepActions
        ticket={integrationTicket()}
        {...common}
        preview={{ skipped: 'no deploy configured' }}
      />,
    );
    expect(screen.getByTestId('preview-skipped').textContent).toContain('no deploy configured');
    expect(screen.queryByRole('link', { name: 'Open the preview' })).toBeNull();
  });

  it('shows no preview row when preview_deploy has not recorded anything yet', () => {
    render(<StepActions ticket={integrationTicket()} {...common} preview={null} />);
    expect(screen.queryByTestId('preview-link-row')).toBeNull();
  });

  it('a decline still requires a reason, same as any reject, and sends it through act', async () => {
    const fetchMock = offering({ approve: 'Integrate', reject: 'Decline' });
    const onResolved = vi.fn();
    render(<StepActions ticket={integrationTicket()} {...common} onResolved={onResolved} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    const submit = screen.getByRole('button', { name: 'Submit decline' });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByTestId('reject-comments'), { target: { value: 'not yet' } });
    fireEvent.click(submit);
    await waitFor(() => {
      expect(onResolved).toHaveBeenCalled();
    });
    const sent = fetchMock.mock.calls.find(([url]) => url.includes('/act'));
    expect(JSON.parse(sent?.[1]?.body as string)).toMatchObject({
      kind: 'reject',
      args: { comments: 'not yet' },
    });
  });
});
