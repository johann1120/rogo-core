// @vitest-environment jsdom
// `unblock_cr` and who paused it on the CR page (_plans/dispatcher-keeps-work-moving.md 4.4, 5.3):
// the panel reads only while the change request is stuck, shows the act, why, the approval it
// needs and the history, and its button sends the act and shows what came of it — a refusal with
// its reason; nothing when it is not `unblock_cr`'s. The pause note says the Dispatcher's pause in
// its words and a person's as a person's.

import type { CrPause, UnblockResult } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PausedByNote } from './PausedByNote';
import { UnblockPanel } from './UnblockPanel';

const API = { apiUrl: 'https://api', accessToken: 't' };
const CR = '00000000-0000-4000-8000-000000000001';

function result(over: Partial<UnblockResult> = {}): UnblockResult {
  return {
    changeRequestId: CR,
    mode: 'read',
    at: '2026-11-05T10:00:00.000Z',
    mine: true,
    classification: {
      class: 'submit_rejected',
      source: 'failure',
      cause: 'step_failed',
      fingerprint: 'fp',
      stepKey: 'cr:cr:3',
      spell: 'park-1',
      model: null,
    },
    row: 'submit_rejected',
    action: 'retry_with_feedback',
    why: 'its submit was refused three times on the same field',
    needsApproval: true,
    alone: false,
    switchedOn: false,
    waitUntil: null,
    budget: { allowance: 1, used: 0, actsThisSpell: 0, maxActsPerSpell: 3 },
    outcome: 'read',
    outcomeDetail: null,
    evidence: {},
    history: [
      {
        at: '2026-11-05T09:00:00.000Z',
        by: 'system:dispatcher',
        mode: 'read',
        action: 'retry_with_feedback',
        outcome: 'suggested',
        reason: 'needs a person',
        stepKey: null,
        fingerprint: null,
        next: null,
        detail: {},
      },
    ],
    entryId: 'e-1',
    ...over,
  };
}

let answers: Map<string, unknown>;
let sent: { url: string; body: unknown }[];

beforeEach(() => {
  answers = new Map();
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
      sent.push({ url, body });
      const mode = (body as { mode?: string } | null)?.mode ?? 'get';
      const data = answers.get(`${url.split('/').at(-1) ?? ''}:${mode}`) ?? null;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data }),
      } as Response);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UnblockPanel', () => {
  it('reads nothing while the change request is not stuck', () => {
    render(<UnblockPanel api={API} crId={CR} stuck={false} moved="a" />);
    expect(sent).toEqual([]);
    expect(screen.queryByTestId('unblock-panel')).toBeNull();
  });

  it('shows the act, why, the approval it needs and the history', async () => {
    answers.set('unblock:read', result());
    render(<UnblockPanel api={API} crId={CR} stuck moved="a" />);
    expect((await screen.findByTestId('unblock-why')).textContent).toContain(
      'its submit was refused three times',
    );
    expect(screen.getByTestId('unblock-act').textContent).toContain(
      'Approve: Retry the step with the refusal fed in',
    );
    expect(screen.getByTestId('unblock-approval').textContent).toContain(
      'Sending it is your approval',
    );
    expect(screen.getByTestId('unblock-history').textContent).toContain('History (1)');
  });

  it('sends the act and shows a refusal with its reason', async () => {
    answers.set('unblock:read', result());
    answers.set(
      'unblock:act',
      result({ mode: 'act', outcome: 'refused', outcomeDetail: 'a person touched it since' }),
    );
    render(<UnblockPanel api={API} crId={CR} stuck moved="a" />);
    fireEvent.click(await screen.findByTestId('unblock-act'));
    expect((await screen.findByTestId('unblock-outcome')).textContent).toContain(
      'Refused (refused), nothing was done: a person touched it since',
    );
    expect(sent.at(-1)).toEqual({
      url: `https://api/api/change-requests/${CR}/unblock`,
      body: { mode: 'act' },
    });
    expect(screen.queryByTestId('unblock-act')).toBeNull();
  });

  // Moved from the web e2e `unblock-and-pause.spec.ts`.
  it('sends the act and shows an accepted one as sent, with what came of it', async () => {
    answers.set('unblock:read', result());
    answers.set(
      'unblock:act',
      result({ mode: 'act', outcome: 'acted', outcomeDetail: 'sent to its workflow' }),
    );
    render(<UnblockPanel api={API} crId={CR} stuck moved="a" />);
    fireEvent.click(await screen.findByTestId('unblock-act'));
    expect((await screen.findByTestId('unblock-outcome')).textContent).toContain(
      'Sent: Retry the step with the refusal fed in. sent to its workflow',
    );
    expect(sent.at(-1)).toEqual({
      url: `https://api/api/change-requests/${CR}/unblock`,
      body: { mode: 'act' },
    });
  });

  it('offers no button for a wait or an escalation, and nothing when it is not its own', async () => {
    answers.set('unblock:read', result({ action: 'escalate', needsApproval: false }));
    render(<UnblockPanel api={API} crId={CR} stuck moved="a" />);
    expect((await screen.findByTestId('unblock-action')).textContent).toContain('A person decides');
    expect(screen.queryByTestId('unblock-act')).toBeNull();
    cleanup();
    answers.set('unblock:read', result({ mine: false }));
    render(<UnblockPanel api={API} crId={CR} stuck moved="b" />);
    await vi.waitFor(() => {
      expect(sent.length).toBe(2);
    });
    expect(screen.queryByTestId('unblock-panel')).toBeNull();
  });
});

describe('PausedByNote', () => {
  it('says the Dispatcher’s pause with what clears it', async () => {
    const pause: CrPause = {
      by: 'dispatcher',
      says: 'Paused by the Dispatcher: it overlaps CR-15, which runs first.',
      reason: 'it overlaps CR-15, which runs first',
      clears: 'It resumes once that work merges or ends',
      since: '2026-11-05T01:45:57.000Z',
    };
    answers.set('pause:get', pause);
    render(<PausedByNote api={API} crId={CR} paused moved="a" />);
    expect((await screen.findByTestId('paused-by')).textContent).toContain(
      'Paused by the Dispatcher: it overlaps CR-15, which runs first. It resumes once that work merges or ends.',
    );
  });

  it('says a person’s pause as a person’s, and reads nothing when not paused', async () => {
    answers.set('pause:get', { by: 'person', says: 'Paused by a person.' });
    render(<PausedByNote api={API} crId={CR} paused moved="a" />);
    expect((await screen.findByTestId('paused-by')).textContent).toContain('Paused by a person.');
    cleanup();
    sent.length = 0;
    render(<PausedByNote api={API} crId={CR} paused={false} moved="a" />);
    expect(sent).toEqual([]);
  });
});
