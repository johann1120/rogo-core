// @vitest-environment jsdom
// `next_to_run` on the Dashboard (_plans/dispatcher-keeps-work-moving.md 4.4): nothing while nothing
// is held; each held change request with its action, why and history; a redo that needs a person
// says so and links to its page; the button sends the chosen one's act and says what came of it —
// done, or nothing sent and why.

import type { NextCandidate, NextToRunResult } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { NextToRunPanel } from './NextToRunPanel';

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const CR = '00000000-0000-4000-8000-000000000017';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const OTHER_CR = '00000000-0000-4000-8000-000000000023';

function candidate(over: Partial<NextCandidate> = {}): NextCandidate {
  return {
    changeRequestId: CR,
    display: 'CR-17',
    state: 'paused',
    blockers: [],
    action: { kind: 'resume' },
    approvalNeeded: false,
    why: 'the Dispatcher paused it and nothing holds it now',
    history: [
      {
        id: 'h-1',
        service: 'next_to_run',
        mode: 'act',
        action: 'resume',
        outcome: 'refused',
        reason: 'refused within the hour',
        by: 'system:dispatcher',
        at: '2026-11-05T09:00:00.000Z',
        next: 'same',
      },
    ],
    ...over,
  };
}

function result(over: Partial<NextToRunResult> = {}): NextToRunResult {
  return {
    customerId: CUSTOMER,
    mode: 'read',
    candidates: [candidate()],
    chosen: CR,
    awaitingApproval: null,
    summary: 'CR-17: the Dispatcher paused it and nothing holds it now',
    acted: null,
    heldBy: null,
    ...over,
  };
}

let answers: Map<string, NextToRunResult>;
let sent: unknown[];

function panel(customerId = CUSTOMER) {
  return (
    <BrowserApiProvider apiUrl="https://api" accessToken="t">
      <NextToRunPanel customerId={customerId} revision={1} />
    </BrowserApiProvider>
  );
}

function renderPanel() {
  return render(panel());
}

beforeEach(() => {
  answers = new Map();
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) => {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        customerId: string;
        mode: string;
      };
      sent.push(body);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            data: answers.get(`${body.customerId}:${body.mode}`) ?? answers.get(body.mode) ?? null,
          }),
      } as Response);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('NextToRunPanel', () => {
  it('shows nothing while nothing is held', async () => {
    answers.set('read', result({ candidates: [], chosen: null, summary: 'nothing is held' }));
    renderPanel();
    await vi.waitFor(() => {
      expect(sent).toEqual([{ customerId: CUSTOMER, mode: 'read' }]);
    });
    expect(screen.queryByTestId('next-to-run')).toBeNull();
  });

  it('shows each held change request with its action, why and history', async () => {
    answers.set('read', result());
    renderPanel();
    const panel = await screen.findByTestId('next-to-run');
    expect(panel.textContent).toContain('CR-17');
    expect(panel.textContent).toContain('the Dispatcher paused it and nothing holds it now');
    expect(screen.getByTestId('next-to-run-act').textContent).toBe('Resume: CR-17');
    expect(screen.getByTestId('next-to-run-history').textContent).toContain('History (1)');
  });

  it('folds the held change requests under a closed disclosure', async () => {
    answers.set('read', result());
    renderPanel();
    const fold = await screen.findByTestId('next-to-run-candidates');
    expect((fold as HTMLDetailsElement).open).toBe(false);
    expect(fold.querySelector('summary')?.textContent).toContain('Next to run1 held');
    expect(within(fold).getAllByTestId('next-to-run-candidate')).toHaveLength(1);
  });

  it('a redo that needs a person says so and links to its page', async () => {
    answers.set(
      'read',
      result({
        chosen: null,
        candidates: [
          candidate({
            action: {
              kind: 'redo',
              step: 'detailed_design',
              why: 'out of date',
              note: null,
              key: 'k',
              stage: 'committed',
            },
            approvalNeeded: true,
          }),
        ],
      }),
    );
    renderPanel();
    expect((await screen.findByTestId('next-to-run-approval')).textContent).toContain(
      'Needs a person’s approval',
    );
    expect(screen.queryByTestId('next-to-run-act')).toBeNull();
    expect(screen.getByRole('link', { name: 'its page' }).getAttribute('href')).toBe(
      `/delivery?cr=${CR}`,
    );
  });

  it('sends the act and says what came of it', async () => {
    answers.set('read', result());
    answers.set(
      'act',
      result({
        mode: 'act',
        acted: { changeRequestId: CR, action: 'resume', outcome: 'done', reason: null },
        summary: 'Resumed CR-17',
      }),
    );
    renderPanel();
    fireEvent.click(await screen.findByTestId('next-to-run-act'));
    expect((await screen.findByTestId('next-to-run-outcome')).textContent).toBe('Resumed CR-17');
    expect(sent.at(-1)).toEqual({ customerId: CUSTOMER, mode: 'act' });
  });

  it('lets the person approve a committed redo and shows a refusal with its reason', async () => {
    answers.set(
      'read',
      result({
        chosen: null,
        awaitingApproval: CR,
        candidates: [
          candidate({
            action: {
              kind: 'redo',
              step: 'detailed_design',
              why: 'main moved',
              note: null,
              key: 'redo-1',
              stage: 'committed',
            },
            approvalNeeded: true,
          }),
        ],
      }),
    );
    answers.set(
      'act',
      result({
        mode: 'act',
        acted: {
          changeRequestId: CR,
          action: 'redo',
          outcome: 'refused',
          reason: 'A person is editing its design.',
        },
      }),
    );
    renderPanel();
    expect((await screen.findByTestId('next-to-run-approval')).textContent).toContain(
      'Sending it here is your approval',
    );
    expect(sent).toEqual([{ customerId: CUSTOMER, mode: 'read' }]);
    fireEvent.click(screen.getByTestId('next-to-run-act'));
    expect((await screen.findByTestId('next-to-run-outcome')).textContent).toBe(
      'Refused: A person is editing its design.',
    );
    expect(sent.at(-1)).toEqual({ customerId: CUSTOMER, mode: 'act' });
  });

  it('nothing sent says why', async () => {
    answers.set('read', result());
    answers.set('act', result({ mode: 'act', heldBy: 'switched_off' }));
    renderPanel();
    fireEvent.click(await screen.findByTestId('next-to-run-act'));
    expect((await screen.findByTestId('next-to-run-outcome')).textContent).toBe(
      'Nothing was sent: the Dispatcher is switched off for this customer.',
    );
  });

  it('after an act, a customer switch shows the new customer’s held work, not the old outcome', async () => {
    answers.set('read', result());
    answers.set(
      'act',
      result({
        mode: 'act',
        acted: { changeRequestId: CR, action: 'resume', outcome: 'done', reason: null },
        summary: 'Resumed CR-17',
      }),
    );
    answers.set(
      `${OTHER}:read`,
      result({
        customerId: OTHER,
        candidates: [candidate({ changeRequestId: OTHER_CR, display: 'CR-23' })],
        chosen: OTHER_CR,
        summary: 'CR-23: the Dispatcher paused it and nothing holds it now',
      }),
    );
    const { rerender } = renderPanel();
    fireEvent.click(await screen.findByTestId('next-to-run-act'));
    await screen.findByTestId('next-to-run-outcome');

    rerender(panel(OTHER));
    expect((await screen.findByTestId('next-to-run-act')).textContent).toContain('CR-23');
    expect(screen.queryByTestId('next-to-run-outcome')).toBeNull();
  });

  it('a failed act is not carried over to the next customer', async () => {
    answers.set('read', result());
    answers.set(
      `${OTHER}:read`,
      result({
        customerId: OTHER,
        candidates: [candidate({ changeRequestId: OTHER_CR })],
        chosen: OTHER_CR,
      }),
    );
    const { rerender } = renderPanel();
    vi.mocked(fetch).mockImplementationOnce(() =>
      Promise.resolve({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ error: { code: 'INTERNAL', message: 'boom' } }),
      } as Response),
    );
    fireEvent.click(await screen.findByTestId('next-to-run-act'));
    await screen.findByTestId('next-to-run-error');

    rerender(panel(OTHER));
    await screen.findByTestId('next-to-run-act');
    expect(screen.queryByTestId('next-to-run-error')).toBeNull();
  });
});
