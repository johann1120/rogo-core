// @vitest-environment jsdom

// The Subscriptions page (subscription-fallback D11): each subscription's state in words — a
// cooldown whose time has passed reads as over; what is left of each usage window and when it
// resets, or that usage was never read; the Codex warning above one run at a time; a save sends
// only what changed; Clear cooldown only while a cooldown is in force; what the api refused,
// said in a banner.

import type { PlanFigures, Subscription } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { formatStamp } from '@/shared/lib/formatDuration';

import { SubscriptionsView, type SubscriptionsViewProps } from './SubscriptionsView';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/subscriptions',
  useSearchParams: () => new URLSearchParams(),
}));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

const HOUR = 60 * 60 * 1000;
const LATER = new Date(Date.now() + 3 * HOUR).toISOString();
const NEXT_WEEK = new Date(Date.now() + 5 * 24 * HOUR).toISOString();
const EARLIER = new Date(Date.now() - HOUR).toISOString();
const FOUR_MIN_AGO = new Date(Date.now() - 4 * 60 * 1000).toISOString();

function subscription(over: Partial<Subscription> = {}): Subscription {
  return {
    harness: 'claude_code',
    displayName: 'Claude Code',
    concurrencyNote: null,
    loggedIn: true,
    enabled: true,
    maxConcurrent: 1,
    minPercentLeft: 10,
    maxAnalysis: 1,
    maxQuestions: 4,
    planPriceUsdMonthly: null,
    cooldown: null,
    usage: null,
    leases: [],
    ...over,
  };
}

const CLAUDE = subscription();
const CODEX = subscription({
  harness: 'codex',
  displayName: 'Codex',
  concurrencyNote: 'Two runs at once on this box can both refresh the token. Keep it at 1.',
});
const GROK = subscription({ harness: 'grok', displayName: 'Grok' });

function renderPage(subscriptions: Subscription[] = [CLAUDE, CODEX, GROK]) {
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <SubscriptionsView subscriptions={subscriptions} />
    </BrowserApiProvider>,
  );
}

function card(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

function statusOf(name: string): string | null | undefined {
  return card(name).querySelector('[data-slot="pill"]')?.textContent;
}

describe('SubscriptionsView — what it shows', () => {
  it('lists one card per subscription, under the page’s title and purpose', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Subscriptions', level: 1 })).toBeTruthy();
    expect(
      screen.getByText(/Your own plans on the harnesses that reach their vendor/),
    ).toBeTruthy();
    expect(screen.getAllByRole('region')).toHaveLength(3);
    expect(card('Claude Code')).toBeTruthy();
    expect(card('Codex')).toBeTruthy();
    expect(card('Grok')).toBeTruthy();
  });

  it('says Available with no cooldown', () => {
    renderPage([CLAUDE]);
    expect(statusOf('Claude Code')).toBe('Available');
  });

  it('says Disabled before anything else', () => {
    renderPage([
      subscription({
        enabled: false,
        cooldown: { until: LATER, reason: 'rate_limited', model: null },
      }),
    ]);
    expect(statusOf('Claude Code')).toBe('Disabled');
  });

  it('says Needs login for a subscription with no login here, and where to log in', () => {
    renderPage([subscription({ loggedIn: false })]);
    expect(statusOf('Claude Code')).toBe('Needs login');
    expect(within(card('Claude Code')).getByText(/No login in this environment/)).toBeTruthy();
  });

  it('says Needs login, and what to do', () => {
    renderPage([subscription({ cooldown: { until: LATER, reason: 'needs_login', model: null } })]);
    expect(statusOf('Claude Code')).toBe('Needs login');
    expect(
      within(card('Claude Code')).getByText(
        'Log in again in this environment, then clear the cooldown.',
      ),
    ).toBeTruthy();
  });

  it('says Exhausted until the cooldown ends', () => {
    renderPage([subscription({ cooldown: { until: LATER, reason: 'exhausted', model: null } })]);
    expect(statusOf('Claude Code')).toBe(`Exhausted until ${formatStamp(LATER)}`);
  });

  it('says Cooling down until the cooldown ends, rate-limited or unavailable', () => {
    renderPage([
      subscription({ cooldown: { until: LATER, reason: 'rate_limited', model: null } }),
      subscription({
        harness: 'codex',
        displayName: 'Codex',
        cooldown: { until: LATER, reason: 'unavailable', model: null },
      }),
    ]);
    expect(statusOf('Claude Code')).toBe(`Cooling down until ${formatStamp(LATER)}`);
    expect(
      within(card('Claude Code')).getByText('The vendor rate-limited the last run.'),
    ).toBeTruthy();
    expect(statusOf('Codex')).toBe(`Cooling down until ${formatStamp(LATER)}`);
  });

  it('names the model when only one model cools down', () => {
    renderPage([
      subscription({ cooldown: { until: LATER, reason: 'rate_limited', model: 'claude-opus-4' } }),
    ]);
    expect(statusOf('Claude Code')).toBe(`claude-opus-4 cooling down until ${formatStamp(LATER)}`);
  });

  it('reads a cooldown whose time has passed as over', () => {
    renderPage([subscription({ cooldown: { until: EARLIER, reason: 'exhausted', model: null } })]);
    expect(statusOf('Claude Code')).toBe('Available');
    expect(
      within(card('Claude Code')).queryByRole('button', { name: /Clear cooldown/ }),
    ).toBeNull();
  });

  it('shows what is left of each window and when it resets, and when it was read', () => {
    renderPage([
      subscription({
        minPercentLeft: 10,
        usage: {
          windows: [
            { name: 'five_hour', usedPercent: 27.6, resetsAt: LATER },
            { name: 'seven_day', usedPercent: 93, resetsAt: NEXT_WEEK, model: 'opus' },
            { name: 'monthly', usedPercent: 120, resetsAt: null },
          ],
          source: 'rate_limit_event',
          observedAt: FOUR_MIN_AGO,
        },
      }),
    ]);
    const lines = within(screen.getByRole('list', { name: 'Usage of Claude Code' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(lines).toEqual([
      `five_hour: 72 % left · resets ${formatStamp(LATER)}`,
      `seven_day (opus): 7 % left · resets ${formatStamp(NEXT_WEEK)}`,
      'monthly: 0 % left',
    ]);
    const claude = within(card('Claude Code'));
    expect(claude.getByText('4 min ago')).toBeTruthy();
    expect(claude.getByText('rate_limit_event')).toBeTruthy();
    expect(claude.queryByText('Paid overage in use')).toBeNull();
    expect(claude.queryByText('Usage not read yet.')).toBeNull();
  });

  it('says a window has reset since it was read', () => {
    renderPage([
      subscription({
        usage: {
          windows: [{ name: 'five_hour', usedPercent: 80, resetsAt: EARLIER }],
          source: 'codex rollout',
          observedAt: FOUR_MIN_AGO,
        },
      }),
    ]);
    expect(within(card('Claude Code')).getByRole('listitem').textContent).toBe(
      'five_hour: 20 % left · reset since this read',
    );
  });

  it('warns when paid overage is in use', () => {
    renderPage([
      subscription({
        usage: { windows: [], source: 'rate_limit_event', observedAt: FOUR_MIN_AGO, overage: true },
      }),
    ]);
    expect(within(card('Claude Code')).getByText('Paid overage in use')).toBeTruthy();
  });

  it('says when usage was never read', () => {
    renderPage([CLAUDE]);
    expect(within(card('Claude Code')).getByText('Usage not read yet.')).toBeTruthy();
  });

  it('lists the slots held, or says none is', () => {
    renderPage([
      subscription({
        maxConcurrent: 2,
        leases: [
          {
            id: 'l-1',
            kind: 'headless',
            holder: 'act-rec-123',
            acquiredAt: FOUR_MIN_AGO,
            expiresAt: LATER,
          },
        ],
      }),
      CODEX,
    ]);
    const table = screen.getByRole('table', { name: 'Slots held on Claude Code' });
    const [, row] = within(table).getAllByRole('row');
    expect(row?.textContent).toContain('Headless run');
    expect(row?.textContent).toContain('act-rec-123');
    expect(row?.textContent).toContain('4 min ago');
    expect(row?.textContent).toContain(formatStamp(LATER));
    expect(within(card('Claude Code')).getByText('· 1 of 2 in use')).toBeTruthy();
    expect(within(card('Codex')).getByText('No run holds a slot.')).toBeTruthy();
  });
});

describe('SubscriptionsView — the Codex warning', () => {
  // The harness declaration's note, as the api serves it.
  const WARNING = /Two runs at once on this box can both refresh the token/;

  it('says nothing at one run at a time', () => {
    renderPage([CODEX]);
    expect(within(card('Codex')).queryByText(WARNING)).toBeNull();
  });

  it('warns on Codex above one, and on no other subscription', () => {
    renderPage([
      { ...CODEX, maxConcurrent: 2 },
      { ...CLAUDE, maxConcurrent: 4 },
    ]);
    expect(within(card('Codex')).getByText(WARNING)).toBeTruthy();
    expect(within(card('Claude Code')).queryByText(WARNING)).toBeNull();
  });

  it('warns as soon as more than one is typed', async () => {
    const user = userEvent.setup();
    renderPage([CODEX]);
    const codex = within(card('Codex'));
    const max = codex.getByLabelText('Max concurrent');
    await user.clear(max);
    await user.type(max, '3');
    expect(codex.getByText(WARNING)).toBeTruthy();
  });
});

describe('SubscriptionsView — settings', () => {
  it('saves only what changed, then reads the page again', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { ...GROK, minPercentLeft: 20 } }));
    renderPage();
    const grok = within(card('Grok'));
    const save = grok.getByRole<HTMLButtonElement>('button', { name: 'Save Grok settings' });
    expect(save.disabled).toBe(true);

    const stop = grok.getByLabelText('Stop at % left');
    await user.clear(stop);
    await user.type(stop, '20');
    await user.click(save);

    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(url).toBe('https://api.test/api/subscriptions/grok');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ minPercentLeft: 20 });
    expect(grok.getByText('Saved.')).toBeTruthy();
  });

  it('sends enabled alone when only it changed', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { ...CODEX, enabled: false } }));
    renderPage([CODEX]);
    const codex = within(card('Codex'));
    await user.click(codex.getByRole('checkbox', { name: 'Enabled' }));
    await user.click(codex.getByRole('button', { name: 'Save Codex settings' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    const [, init] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ enabled: false });
  });

  // tokens-and-cost-everywhere 6.2: the plan's monthly price, set and cleared.
  it('sets a monthly price, and clears it when emptied', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { ...CODEX, planPriceUsdMonthly: 200 } }));
    renderPage([CODEX, subscription({ planPriceUsdMonthly: 100 })]);
    const codex = within(card('Codex'));
    await user.type(codex.getByLabelText('Monthly price (USD)'), '200');
    await user.click(codex.getByRole('button', { name: 'Save Codex settings' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    const [, set] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(JSON.parse(set.body as string)).toEqual({ planPriceUsdMonthly: 200 });

    const claude = within(card('Claude Code'));
    const price = claude.getByLabelText<HTMLInputElement>('Monthly price (USD)');
    expect(price.value).toBe('100');
    await user.clear(price);
    await user.click(claude.getByRole('button', { name: 'Save Claude Code settings' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    const [, cleared] = fetchMock.mock.calls.at(1) as [string, RequestInit];
    expect(JSON.parse(cleared.body as string)).toEqual({ planPriceUsdMonthly: null });
  });

  it('refuses a price that is not dollars and cents before sending anything', async () => {
    const user = userEvent.setup();
    renderPage([CODEX]);
    const codex = within(card('Codex'));
    const price = codex.getByLabelText('Monthly price (USD)');
    await user.type(price, '19.999');
    expect(price.getAttribute('aria-invalid')).toBe('true');
    expect(codex.getByText(/USD to the cent, from 0 to 100,000/)).toBeTruthy();
    expect(
      codex.getByRole<HTMLButtonElement>('button', { name: 'Save Codex settings' }).disabled,
    ).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a number out of range before sending anything', async () => {
    const user = userEvent.setup();
    renderPage([CODEX]);
    const codex = within(card('Codex'));
    const max = codex.getByLabelText('Max concurrent');
    await user.clear(max);
    await user.type(max, '17');
    expect(codex.getByText('A whole number from 1 to 16.')).toBeTruthy();
    expect(max.getAttribute('aria-invalid')).toBe('true');
    expect(
      codex.getByRole<HTMLButtonElement>('button', { name: 'Save Codex settings' }).disabled,
    ).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says what the api said when a save is refused', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'HTTP_ERROR', message: 'database down' } }, { status: 500 }),
    );
    renderPage([CODEX]);
    const codex = within(card('Codex'));
    const stop = codex.getByLabelText('Stop at % left');
    await user.clear(stop);
    await user.type(stop, '5');
    await user.click(codex.getByRole('button', { name: 'Save Codex settings' }));
    expect((await codex.findByRole('alert')).textContent).toContain('Not saved: database down');
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('SubscriptionsView — Clear cooldown and Refresh usage', () => {
  const COOLING = subscription({
    harness: 'codex',
    displayName: 'Codex',
    cooldown: { until: LATER, reason: 'needs_login', model: null },
  });

  it('offers Clear cooldown only while a cooldown is in force', () => {
    renderPage([CLAUDE, COOLING]);
    expect(
      within(card('Claude Code')).queryByRole('button', { name: /Clear cooldown/ }),
    ).toBeNull();
    expect(
      within(card('Codex')).getByRole('button', { name: 'Clear cooldown on Codex' }),
    ).toBeTruthy();
    expect(
      within(card('Claude Code')).getByRole('button', { name: 'Refresh usage of Claude Code' }),
    ).toBeTruthy();
  });

  it('clears a cooldown, then reads the page again', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { ...COOLING, cooldown: null } }));
    renderPage([COOLING]);
    await user.click(screen.getByRole('button', { name: 'Clear cooldown on Codex' }));
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(url).toBe('https://api.test/api/subscriptions/codex/clear-cooldown');
    expect(init.method).toBe('POST');
    expect(screen.getByText('Cooldown cleared.')).toBeTruthy();
  });

  it('says the 409 when the box still has no login', async () => {
    const user = userEvent.setup();
    const message =
      'Codex has no login in this environment yet: log in first, then clear the cooldown.';
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'CONFLICT', message } }, { status: 409 }),
    );
    renderPage([COOLING]);
    await user.click(screen.getByRole('button', { name: 'Clear cooldown on Codex' }));
    expect((await screen.findByRole('status')).textContent).toContain(message);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('says the 502 when the vendor did not report its usage', async () => {
    const user = userEvent.setup();
    const message = 'Codex did not report its usage: Error: timed out';
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'USAGE_NOT_READ', message } }, { status: 502 }),
    );
    renderPage([CODEX]);
    await user.click(screen.getByRole('button', { name: 'Refresh usage of Codex' }));
    expect((await screen.findByRole('alert')).textContent).toContain(message);
    const [url, init] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(url).toBe('https://api.test/api/subscriptions/codex/refresh-usage');
    expect(init.method).toBe('POST');
  });
});

// A plan figure's usage, as the api builds it.
const usage = (over: Record<string, unknown> = {}) => ({
  chargedUsd: 0,
  estimatedUsd: 480,
  records: 12,
  unpricedRecords: 0,
  lowerBound: null,
  running: false,
  tokens: { in: 2_000_000, cached: 1_200_000, out: 100_000 },
  unknownCachedSessions: 0,
  ...over,
});

// tokens-and-cost-everywhere 6.5: this month on the plans — each plan's value at its current
// price, tokens and API-equivalent $, and each model's $ per 1M, cache-hit and savings.
describe('SubscriptionsView — this month on the plans', () => {
  const FIGURES: PlanFigures = {
    month: '2026-11',
    plans: [
      {
        subscription: 'claude_code',
        planPriceUsdMonthly: 200,
        sessions: 12,
        runningSessions: 1,
        usage: usage({ running: true }),
        planValue: 2.4,
        planValueLowerBound: true,
        models: [],
      },
      {
        subscription: 'codex',
        planPriceUsdMonthly: null,
        sessions: 0,
        runningSessions: 0,
        usage: usage({ estimatedUsd: 0, records: 0, tokens: null }),
        planValue: null,
        planValueLowerBound: false,
        models: [],
      },
    ],
    models: [
      {
        model: 'claude-opus-5-5',
        sessions: 12,
        runningSessions: 1,
        usage: usage(),
        usdPerMillionTokens: 228.57,
        cacheHitRate: 0.6,
        savings: { status: 'known', usd: 2.28 },
      },
      {
        model: null,
        sessions: 1,
        runningSessions: 0,
        usage: usage({
          estimatedUsd: 0,
          unpricedRecords: 1,
          records: 1,
          lowerBound: { usd: 0, estimatedUsd: 0 },
        }),
        usdPerMillionTokens: null,
        cacheHitRate: null,
        savings: { status: 'rates_unavailable', usd: null },
      },
    ],
  };

  function renderMonth(month: NonNullable<SubscriptionsViewProps['month']>) {
    render(
      <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
        <SubscriptionsView subscriptions={[CLAUDE, CODEX]} month={month} />
      </BrowserApiProvider>,
    );
  }

  it('shows each plan’s value at current price, its ~$ and tokens, and its price', () => {
    renderMonth({ figures: FIGURES });
    const section = screen.getByTestId('plan-month');
    expect(
      within(section).getByRole('heading', { name: /This month · November 2026/ }),
    ).toBeTruthy();
    expect(section.textContent).toContain('API-equivalent at list price');
    const plans = within(section).getAllByTestId('plan-month-plan');
    expect(plans.map((p) => within(p).getByTestId('plan-month-value').textContent)).toEqual([
      'at least 2.4× its price',
      'no price set',
    ]);
    expect(within(must(plans[0])).getByTestId('plan-month-usage').textContent).toBe(
      '~$480 so far · 2.1M tokens (100k out)',
    );
    expect(plans[0]?.textContent).toContain('$200 a month');
    expect(plans[0]?.textContent).toContain('1 still running');
    expect(plans[1]?.textContent).toContain('no sessions this month');
  });

  it('shows each model’s $ per 1M, cache-hit and savings, and says what is not known', () => {
    renderMonth({ figures: FIGURES });
    const rows = screen.getAllByTestId('plan-month-model');
    expect(rows[0]?.textContent).toContain('claude-opus-5-5');
    expect(rows[0]?.textContent).toContain('~$229 per 1M tokens');
    expect(rows[0]?.textContent).toContain('60% cached');
    expect(rows[0]?.textContent).toContain('~$2.28 saved');
    expect(rows[1]?.textContent).toContain('unknown model');
    expect(rows[1]?.textContent).toContain('not priced');
    expect(rows[1]?.textContent).toContain('cache unknown');
    expect(rows[1]?.textContent).toContain('rates unavailable');
  });

  it('a failed read is shown as such, and the settings still load', () => {
    renderMonth({ error: new Error('view gone') });
    expect(screen.getByTestId('load-error').textContent).toContain('view gone');
    expect(card('Claude Code')).toBeTruthy();
  });
});

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
