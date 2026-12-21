// @vitest-environment jsdom

// A System's hooks on the Systems page (_plans/cr-retro/improvement-bot.md, 2.5): each hook's URL,
// events and how its last delivery went; add one (the secret shown once), test one, re-send the last
// day, switch one off, remove one after asking; and what it says with no hooks or none readable.

import {
  type BotHookDeliveryWire,
  type BotHookWire,
  hookedEventTypeSchema,
  type System,
} from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { deliveryWords, HOOK_EVENTS, SystemHooks } from './SystemHooks';

const SYSTEM: System = {
  id: '00000000-0000-4000-8000-0000000000c1',
  name: 'Analyst',
  auth0ClientId: 'analyst-client',
  customerId: '00000000-0000-4000-8000-0000000000d1',
  builtIn: false,
  active: true,
  createdBy: 'auth0|operator',
  createdAt: '2026-10-05T10:00:00.000Z',
};
// The operations System: no customer, it hears every customer's events of its types
// (_plans/change-request-agent-interface.md, 5.6).
const OPERATIONS: System = {
  ...SYSTEM,
  id: '00000000-0000-4000-8000-0000000000c2',
  name: 'Rogo ops bots',
  customerId: null,
};
const HOOK_ID = '00000000-0000-4000-8000-0000000000f1';

function delivery(over: Partial<BotHookDeliveryWire> = {}): BotHookDeliveryWire {
  return {
    id: '00000000-0000-4000-8000-0000000000a1',
    type: 'cr.retrospective.finished',
    eventId: 'retrospective-finished:r1',
    redelivery: 0,
    changeRequestId: null,
    attempts: 1,
    nextAt: null,
    deliveredAt: '2026-10-05T11:00:00.000Z',
    givenUpAt: null,
    lastAttemptAt: '2026-10-05T11:00:00.000Z',
    lastStatus: 204,
    lastError: null,
    createdAt: '2026-10-05T11:00:00.000Z',
    ...over,
  };
}

function hook(over: Partial<BotHookWire> = {}): BotHookWire {
  return {
    id: HOOK_ID,
    systemId: SYSTEM.id,
    customerId: SYSTEM.customerId,
    url: 'https://bot.example/hooks/rogo',
    events: ['cr.run_record.sealed', 'cr.retrospective.finished'],
    active: true,
    createdBy: 'auth0|operator',
    createdAt: '2026-10-05T10:30:00.000Z',
    recent: [delivery()],
    ...over,
  };
}

const fetchMock = vi.fn();
const changed = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  changed.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function answer(data: unknown, status = 200): Response {
  return Response.json({ data }, { status });
}

function sent(index = 0): { url: string; method: string; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(index) as [string, RequestInit];
  return {
    url,
    method: init.method ?? 'GET',
    body: init.body === undefined ? undefined : JSON.parse(init.body as string),
  };
}

function renderHooks(hooks: readonly BotHookWire[] | null = [hook()], system: System = SYSTEM) {
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <SystemHooks system={system} hooks={hooks} onChanged={changed} />
    </BrowserApiProvider>,
  );
}

const base = `https://api.test/api/systems/${SYSTEM.id}/hooks`;

describe('SystemHooks', () => {
  it('lists each hook with its events and how its last delivery went', () => {
    renderHooks();
    const list = screen.getByRole('list');
    expect(within(list).getByText('https://bot.example/hooks/rogo')).toBeTruthy();
    expect(within(list).getByText('Run recorded · Retrospective finished')).toBeTruthy();
    expect(within(list).getByText('Retrospective finished delivered')).toBeTruthy();
  });

  it('says what a failing or given-up delivery is', () => {
    expect(
      deliveryWords(
        delivery({ deliveredAt: null, lastStatus: 503, lastError: 'HTTP 503', nextAt: 'x' }),
      ),
    ).toMatchObject({
      tone: 'warning',
      text: 'Retrospective finished failing (HTTP 503), tried 1×',
    });
    expect(
      deliveryWords(
        delivery({
          deliveredAt: null,
          givenUpAt: '2026-10-06T11:00:00.000Z',
          lastError: 'HTTP 500',
        }),
      ),
    ).toMatchObject({ tone: 'destructive', text: 'Retrospective finished given up: HTTP 500' });
    expect(deliveryWords(delivery({ deliveredAt: null, attempts: 0 }))).toMatchObject({
      tone: 'muted',
      text: 'Retrospective finished queued',
    });
  });

  it('adds a hook and shows its secret once', async () => {
    fetchMock.mockResolvedValueOnce(answer({ hook: hook(), secret: 'rhs_shown_once' }, 201));
    renderHooks([]);
    expect(screen.getByText('No hooks: its bot hears of nothing.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add hook' }));
    await userEvent.type(screen.getByLabelText('URL'), 'https://bot.example/hooks/rogo');
    await userEvent.click(screen.getByLabelText('Audit written'));
    await userEvent.click(
      within(screen.getByRole('form')).getByRole('button', { name: 'Add hook' }),
    );
    expect(sent()).toEqual({
      url: base,
      method: 'POST',
      body: {
        url: 'https://bot.example/hooks/rogo',
        events: ['cr.run_record.sealed', 'cr.retrospective.finished', 'cr.run_audit.audited'],
      },
    });
    expect(screen.getByText('rhs_shown_once')).toBeTruthy();
    expect(changed).toHaveBeenCalledOnce();
  });

  it('says why an add was refused, under the URL', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: { code: 'BAD_URL', message: 'a hook URL is http or https' } },
        { status: 422 },
      ),
    );
    renderHooks([]);
    await userEvent.click(screen.getByRole('button', { name: 'Add hook' }));
    await userEvent.type(screen.getByLabelText('URL'), 'https://bot.example');
    await userEvent.click(
      within(screen.getByRole('form')).getByRole('button', { name: 'Add hook' }),
    );
    expect(screen.getByText('a hook URL is http or https')).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();
  });

  it('tests a hook and says what came of it', async () => {
    fetchMock.mockResolvedValueOnce(answer(delivery({ type: 'ping', lastStatus: 204 })));
    renderHooks();
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(sent()).toMatchObject({ url: `${base}/${HOOK_ID}/test`, method: 'POST' });
    expect(screen.getByRole('status').textContent).toContain('The test was delivered (HTTP 204).');
  });

  it('re-sends the last day, and switches a hook off', async () => {
    fetchMock
      .mockResolvedValueOnce(answer({ queued: 3, truncated: false }, 202))
      .mockResolvedValueOnce(answer(hook({ active: false })));
    renderHooks();
    await userEvent.click(screen.getByRole('button', { name: 'Re-send last day' }));
    const redeliver = sent(0);
    expect(redeliver.url).toBe(`${base}/${HOOK_ID}/redeliver`);
    expect(Date.now() - Date.parse((redeliver.body as { since: string }).since)).toBeGreaterThan(
      23 * 60 * 60 * 1000,
    );
    expect(screen.getByRole('status').textContent).toContain(
      '3 events of the last day queued again.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Switch off' }));
    expect(sent(1)).toEqual({
      url: `${base}/${HOOK_ID}`,
      method: 'PATCH',
      body: { active: false },
    });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('removes a hook only after asking', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    renderHooks();
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(
      within(screen.getByRole('alertdialog', { name: 'Remove this hook?' })).getByRole('button', {
        name: 'Remove',
      }),
    );
    expect(sent()).toMatchObject({ url: `${base}/${HOOK_ID}`, method: 'DELETE' });
    expect(changed).toHaveBeenCalledOnce();
  });

  it('offers every type the schema has, each named', async () => {
    expect(HOOK_EVENTS.map((e) => e.type)).toEqual(hookedEventTypeSchema.options);
    renderHooks([]);
    await userEvent.click(screen.getByRole('button', { name: 'Add hook' }));
    for (const { label } of HOOK_EVENTS) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(new Set(HOOK_EVENTS.map((e) => e.label)).size).toBe(HOOK_EVENTS.length);
    expect(HOOK_EVENTS.every((e) => e.label !== e.type)).toBe(true);
  });

  it('starts a customer System’s hook on runs and retrospectives, no signals', async () => {
    renderHooks([]);
    expect(screen.queryByText('every customer’s events')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add hook' }));
    const checked = HOOK_EVENTS.filter(
      ({ label }) => screen.getByLabelText<HTMLInputElement>(label).checked,
    ).map((e) => e.type);
    expect(checked).toEqual(['cr.run_record.sealed', 'cr.retrospective.finished']);
  });

  it('starts the operations System’s hook on the signals, and adds it', async () => {
    const signals = hookedEventTypeSchema.options.filter(
      (t) => t.startsWith('cr.signal.') || t.startsWith('work.signal.'),
    );
    fetchMock.mockResolvedValueOnce(
      answer(
        {
          hook: hook({ systemId: OPERATIONS.id, customerId: null, events: signals }),
          secret: 'rhs_ops',
        },
        201,
      ),
    );
    renderHooks([], OPERATIONS);
    expect(screen.getByText('every customer’s events')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add hook' }));
    expect(signals).toHaveLength(12);
    for (const { type, label } of HOOK_EVENTS) {
      expect(screen.getByLabelText<HTMLInputElement>(label).checked).toBe(signals.includes(type));
    }
    await userEvent.type(screen.getByLabelText('URL'), 'https://ops.example/hooks/rogo');
    await userEvent.click(
      within(screen.getByRole('form')).getByRole('button', { name: 'Add hook' }),
    );
    expect(sent()).toEqual({
      url: `https://api.test/api/systems/${OPERATIONS.id}/hooks`,
      method: 'POST',
      body: { url: 'https://ops.example/hooks/rogo', events: signals },
    });
    expect(screen.getByText('rhs_ops')).toBeTruthy();
  });

  it('names a signal hook’s events and deliveries', () => {
    renderHooks(
      [
        hook({
          systemId: OPERATIONS.id,
          customerId: null,
          events: ['cr.signal.needs_you', 'cr.signal.failed'],
          recent: [delivery({ type: 'cr.signal.needs_you' })],
        }),
      ],
      OPERATIONS,
    );
    const list = screen.getByRole('list');
    expect(within(list).getByText('Needs you · Failed')).toBeTruthy();
    expect(within(list).getByText('Needs you delivered')).toBeTruthy();
  });

  it('names a work signal hook’s events and deliveries', () => {
    renderHooks(
      [
        hook({
          systemId: OPERATIONS.id,
          customerId: null,
          events: ['work.signal.ready_to_close', 'work.signal.proposal_decided'],
          recent: [delivery({ type: 'work.signal.ready_to_close' })],
        }),
      ],
      OPERATIONS,
    );
    const list = screen.getByRole('list');
    expect(within(list).getByText('Work ready to close · Proposal decided')).toBeTruthy();
    expect(within(list).getByText('Work ready to close delivered')).toBeTruthy();
  });

  it('says when its hooks could not be read', () => {
    renderHooks(null);
    expect(screen.getByText('Its hooks could not be read.')).toBeTruthy();
  });
});
