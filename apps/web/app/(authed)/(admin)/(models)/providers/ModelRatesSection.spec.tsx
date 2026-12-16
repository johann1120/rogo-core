// @vitest-environment jsdom

// The Providers page's Model rates (CR-14): every model is listed whether or not a provider row
// names it, with its effective rates per 1M tokens and their origin, the snapshot's source and
// date, and an override's editor and time as the api verified them. A save sends per-token rates
// converted exactly, a blank cache read as null and an entered 0 as zero; a clear says what
// applies instead; a failed save says so and reads the rates again before a retry.

import type { ModelRateRow, ModelRatesResponse } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { ESTIMATE_LABEL, ModelRatesSection } from './ModelRatesSection';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LUNA: ModelRateRow = {
  model: 'gpt-6-luna',
  unit: 'usd_per_token',
  effective: { prompt: '0.0000001', completion: '0.0000005', cacheRead: '0.00000001' },
  origin: 'snapshot',
  snapshot: {
    prompt: '0.0000001',
    completion: '0.0000005',
    cacheRead: '0.00000001',
    source: 'litellm',
    sourceModel: 'gpt-6-luna',
    asOf: '2026-11-03',
  },
  override: null,
  needed: true,
};

const OVERRIDDEN: ModelRateRow = {
  ...LUNA,
  origin: 'override',
  effective: { prompt: '0.000003', completion: '0.000015', cacheRead: null },
  override: {
    prompt: '0.000003',
    completion: '0.000015',
    cacheRead: null,
    updatedBy: 'auth0|operator',
    updatedAt: '2026-11-03T10:00:00.000Z',
  },
};

// A model no provider row names and the snapshot lacks.
const ORPHAN: ModelRateRow = {
  model: 'openrouter/x-ai/grok-4.6',
  unit: 'usd_per_token',
  effective: null,
  origin: 'none',
  snapshot: null,
  override: null,
  needed: false,
};

function rates(data: ModelRateRow[], snapshotValid = true): ModelRatesResponse {
  return { data, unit: 'usd_per_token', snapshotValid };
}

function renderSection(modelRates: ModelRatesResponse) {
  return render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="tok">
      <ModelRatesSection modelRates={modelRates} />
    </BrowserApiProvider>,
  );
}

function card(model: string): HTMLElement {
  const heading = screen.getByRole('heading', { name: model, level: 3 });
  const item = heading.closest('li');
  if (item === null) throw new Error(`no card for ${model}`);
  return item;
}

function sent(index = 0): { url: string; method: string; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(index) as [string, RequestInit];
  return {
    url,
    method: init.method ?? 'GET',
    body: init.body === undefined ? undefined : JSON.parse(init.body as string),
  };
}

describe('ModelRatesSection — what it shows', () => {
  it('labels the values as API-equivalent estimates in USD per 1M tokens', () => {
    renderSection(rates([LUNA]));
    const region = screen.getByRole('region', { name: 'Model rates' });
    expect(region.textContent).toContain(ESTIMATE_LABEL);
    expect(within(region).getAllByText(/USD per 1M tokens/).length).toBeGreaterThan(0);
  });

  it('shows the effective rates per 1M, their origin and the snapshot’s source and date', () => {
    renderSection(rates([LUNA]));
    const luna = card('gpt-6-luna');
    expect(within(luna).getByText('Snapshot', { selector: '[data-slot="pill"]' })).toBeTruthy();
    expect(within(luna).getByText('Prompt $0.1 · Completion $0.5 · Cache read $0.01')).toBeTruthy();
    expect(
      within(luna).getByText('Snapshot: litellm (gpt-6-luna), as of 2026-11-03.'),
    ).toBeTruthy();
    expect(within(luna).getByLabelText('Prompt')).toHaveProperty('value', '0.1');
  });

  it('lists a model no provider row names, with no rate', () => {
    renderSection(rates([ORPHAN]));
    const orphan = card('openrouter/x-ai/grok-4.6');
    expect(within(orphan).getByText('No rate', { selector: '[data-slot="pill"]' })).toBeTruthy();
    expect(
      within(orphan).getByText('No rate: its subscription requests stay unpriced.'),
    ).toBeTruthy();
    expect(within(orphan).getByText('Not in the snapshot.')).toBeTruthy();
  });

  it('shows an override’s verified editor and time, and what Clear falls back to', async () => {
    renderSection(rates([OVERRIDDEN]));
    const luna = card('gpt-6-luna');
    expect(within(luna).getByText('Override', { selector: '[data-slot="pill"]' })).toBeTruthy();
    await waitFor(() => {
      expect(within(luna).getByText(/Saved by auth0\|operator,/).textContent).toMatch(/Nov 3/);
    });
    expect(
      within(luna).getByText(
        'gpt-6-luna then takes the snapshot’s rate (litellm, as of 2026-11-03).',
      ),
    ).toBeTruthy();
  });

  it('warns when the snapshot did not load', () => {
    renderSection(rates([ORPHAN], false));
    expect(screen.getByText(/The rate snapshot did not load/)).toBeTruthy();
  });
});

describe('ModelRatesSection — saving and clearing', () => {
  it('saves per-token rates converted exactly: a blank cache read null, an entered 0 zero', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: OVERRIDDEN }));
    renderSection(rates([ORPHAN]));
    const orphan = card('openrouter/x-ai/grok-4.6');
    await user.type(within(orphan).getByLabelText('Prompt'), '3');
    await user.type(within(orphan).getByLabelText('Completion'), '0');
    await user.click(
      within(orphan).getByRole('button', { name: 'Save openrouter/x-ai/grok-4.6 rates' }),
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(sent()).toEqual({
      url: 'https://api.test/api/providers/model-rates',
      method: 'PUT',
      body: {
        model: 'openrouter/x-ai/grok-4.6',
        prompt: '0.000003',
        completion: '0',
        cacheRead: null,
      },
    });
  });

  it('refuses more than six decimals per 1M before anything is sent', async () => {
    const user = userEvent.setup();
    renderSection(rates([LUNA]));
    const luna = card('gpt-6-luna');
    const prompt = within(luna).getByLabelText('Prompt');
    await user.clear(prompt);
    await user.type(prompt, '0.0000001');
    expect(within(luna).getByText('at most 6 decimals per 1M tokens')).toBeTruthy();
    expect(
      within(luna).getByRole('button', { name: 'Save gpt-6-luna rates' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the saved override as the api answered it', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: OVERRIDDEN }));
    renderSection(rates([LUNA]));
    const luna = card('gpt-6-luna');
    await user.click(within(luna).getByRole('button', { name: 'Save gpt-6-luna rates' }));
    expect(await screen.findByText('Saved. gpt-6-luna is priced at the override.')).toBeTruthy();
    expect(
      within(card('gpt-6-luna')).getByText('Prompt $3 · Completion $15 · Cache read none'),
    ).toBeTruthy();
  });

  it('clears an override and says the snapshot applies again', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: LUNA }));
    renderSection(rates([OVERRIDDEN]));
    await user.click(
      within(card('gpt-6-luna')).getByRole('button', { name: 'Clear gpt-6-luna override' }),
    );
    expect(
      await screen.findByText(
        'Cleared. gpt-6-luna then takes the snapshot’s rate (litellm, as of 2026-11-03).',
      ),
    ).toBeTruthy();
    expect(sent()).toMatchObject({
      url: 'https://api.test/api/providers/model-rates?model=gpt-6-luna',
      method: 'DELETE',
    });
    expect(
      within(card('gpt-6-luna')).getByText('Snapshot', { selector: '[data-slot="pill"]' }),
    ).toBeTruthy();
  });

  it('on a failed save, says so and reads the rates again, showing what the api holds', async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: 'INTERNAL', message: 'Internal server error' } },
          { status: 500 },
        ),
      )
      // The write landed after all: the re-read shows it.
      .mockResolvedValueOnce(Response.json(rates([OVERRIDDEN])));
    renderSection(rates([LUNA]));
    await user.click(
      within(card('gpt-6-luna')).getByRole('button', { name: 'Save gpt-6-luna rates' }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'gpt-6-luna was not saved: Internal server error. The rates shown were read again; try again.',
    );
    expect(sent(1)).toMatchObject({
      url: 'https://api.test/api/providers/model-rates',
      method: 'GET',
    });
    expect(
      within(card('gpt-6-luna')).getByText('Override', { selector: '[data-slot="pill"]' }),
    ).toBeTruthy();
  });
});
