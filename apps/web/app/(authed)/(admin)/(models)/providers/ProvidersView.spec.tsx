// @vitest-environment jsdom

// The Providers page (llm-provider-design D2, D3, D15): each provider's kind, URL on this box
// (or that it has none), whether it takes a key and whether this box holds it; its models with
// served name, family, window and how many agents run each; disabled ones marked. Disabling asks
// first, enabling does not; the history lists who changed what. The exposure is said once.

import type { ModelEntry, ModelRatesResponse, Provider, ProviderKindInfo } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { changeLinesOf } from './ProviderHistoryDialog';
import { ProvidersView } from './ProvidersView';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/providers',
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

function entry(over: Partial<ModelEntry> & Pick<ModelEntry, 'id' | 'label'>): ModelEntry {
  return {
    providerId: 'splash',
    servedName: over.label,
    family: 'qwen',
    contextWindow: 262_144,
    levels: [],
    wire: null,
    preset: null,
    settings: {},
    supportedSettings: null,
    disabled: false,
    agentCount: 0,
    ...over,
  };
}

const QWEN = entry({
  id: '00000000-0000-4000-8000-0000000000a1',
  label: 'incoai-qwen3-8-27b-splash',
  servedName: 'incoai/Qwen3.8-27B-Splash',
  levels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  agentCount: 2,
});
const OLD = entry({
  id: '00000000-0000-4000-8000-0000000000a2',
  label: 'retired',
  family: null,
  contextWindow: null,
  levels: ['low', 'high'],
  wire: 'responses',
  disabled: true,
});

const SPLASH: Provider = {
  id: 'splash',
  kind: 'openai_compatible',
  baseUrl: 'http://splash.test/v1',
  wire: 'chat_completions',
  keyed: false,
  account: {},
  keySet: false,
  keyEnv: 'ROGO_PROVIDER_SPLASH_KEY',
  settings: {},
  disabled: false,
  entries: [QWEN, OLD],
};
const OPENROUTER: Provider = {
  id: 'openrouter',
  kind: 'openrouter',
  baseUrl: null,
  wire: 'chat_completions',
  keyed: true,
  account: {},
  keySet: false,
  keyEnv: 'ROGO_PROVIDER_OPENROUTER_KEY',
  settings: {},
  disabled: true,
  entries: [],
};

// The kinds as `GET /api/providers/kinds` serves them: the dialog restates none of this.
const KINDS: ProviderKindInfo[] = [
  {
    kind: 'openai_compatible',
    displayName: 'OpenAI-compatible',
    defaultWire: 'chat_completions',
    presets: false,
    accountFields: [],
    formats: [],
    decisionWires: [],
  },
  {
    kind: 'openrouter',
    displayName: 'OpenRouter',
    defaultWire: 'chat_completions',
    presets: true,
    accountFields: [],
    formats: [],
    decisionWires: ['system_one'],
  },
  {
    kind: 'alibaba',
    displayName: 'Alibaba Cloud Model Studio',
    defaultWire: 'chat_completions',
    presets: false,
    accountFields: ['workspace'],
    formats: [],
    decisionWires: [],
  },
];

// The Model rates section's list (CR-14): one model the snapshot prices, with no provider row.
const MODEL_RATES: ModelRatesResponse = {
  unit: 'usd_per_token',
  snapshotValid: true,
  data: [
    {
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
    },
  ],
};

function renderPage(providers: Provider[] = [SPLASH, OPENROUTER]) {
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <ProvidersView providers={providers} kinds={KINDS} modelRates={MODEL_RATES} />
    </BrowserApiProvider>,
  );
}

function section(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

describe('ProvidersView — what it shows', () => {
  it('says the exposure once', () => {
    renderPage();
    expect(
      screen.getByText(/Any signed-in user can change a provider’s URL; the next run then sends/),
    ).toBeTruthy();
  });

  it('shows each provider’s kind, URL and key on this box', () => {
    renderPage();
    const splash = within(section('splash'));
    expect(splash.getByText('OpenAI-compatible')).toBeTruthy();
    expect(splash.getByText('http://splash.test/v1')).toBeTruthy();
    expect(splash.getByText('Chat Completions')).toBeTruthy();
    expect(splash.queryByText('Workspace')).toBeNull();
    expect(splash.getByText('not needed')).toBeTruthy();

    const openrouter = within(section('openrouter'));
    expect(openrouter.getByText('no URL on this box')).toBeTruthy();
    expect(openrouter.getByText('ROGO_PROVIDER_OPENROUTER_KEY')).toBeTruthy();
    expect(openrouter.getByText(/missing on this box/)).toBeTruthy();
    expect(openrouter.getByText('disabled')).toBeTruthy();
    expect(openrouter.getByText(/No model on openrouter yet/)).toBeTruthy();
  });

  it('names an Alibaba provider’s kind and shows its workspace', () => {
    renderPage([
      {
        ...SPLASH,
        id: 'model_studio',
        kind: 'alibaba',
        account: { workspace: 'ws-123' },
        entries: [],
      },
    ]);
    const studio = within(section('model_studio'));
    expect(studio.getByText('Alibaba Cloud Model Studio')).toBeTruthy();
    expect(studio.getByText('Workspace')).toBeTruthy();
    expect(studio.getByText('ws-123')).toBeTruthy();
  });

  it('lists the models with served name, family, window and agents', () => {
    renderPage();
    const table = screen.getByRole('table', { name: 'Models on splash' });
    const [, first, second] = within(table).getAllByRole('row');
    expect(first?.textContent).toContain('incoai-qwen3-8-27b-splash');
    expect(first?.textContent).toContain('incoai/Qwen3.8-27B-Splash');
    expect(first?.textContent).toContain('262,144');
    expect(first?.textContent).toContain('2 agents');
    expect(first?.textContent).toContain('all');
    // The provider's own wire is not repeated on its models.
    expect(first?.textContent).not.toContain('speaks');
    expect(second?.textContent).toContain('disabled');
    expect(second?.textContent).toContain('0 agents');
    expect(second?.textContent).toContain('low, high');
    expect(second?.textContent).toContain('speaks Responses');
  });
});

describe('ProvidersView — model rates (CR-14)', () => {
  it('shows the Model rates section below the providers, with a model no provider row names', () => {
    renderPage();
    const rates = section('Model rates');
    expect(within(rates).getByRole('heading', { name: 'gpt-6-luna', level: 3 })).toBeTruthy();
  });

  it('shows the Model rates section with no provider at all', () => {
    renderPage([]);
    expect(screen.getByText(/No provider yet/)).toBeTruthy();
    expect(within(section('Model rates')).getByText(/API-equivalent estimate/)).toBeTruthy();
  });
});

describe('ProvidersView — a preset entry', () => {
  const FLASH = entry({
    id: '00000000-0000-4000-8000-0000000000a7',
    providerId: 'openrouter',
    label: 'qwen3-8-flash',
    servedName: '@preset/rogo-qwen3-8-flash',
    preset: {
      slug: 'rogo-qwen3-8-flash',
      models: ['qwen/qwen3.8-flash', 'qwen/qwen3.8-plus', 'qwen/qwen3.6-flash'],
      parameters: {},
    },
  });
  const GATEWAY: Provider = {
    ...OPENROUTER,
    baseUrl: 'https://openrouter.test/api/v1',
    disabled: false,
    entries: [FLASH],
  };

  it('shows its chain in a few words on its row', () => {
    renderPage([GATEWAY]);
    const table = screen.getByRole('table', { name: 'Models on openrouter' });
    const words = within(table).getByText('Preset · qwen/qwen3.8-flash → 2 fallbacks');
    expect(words.getAttribute('title')).toBe(
      'qwen/qwen3.8-flash → qwen/qwen3.8-plus → qwen/qwen3.6-flash',
    );
  });

  it('says what a save did to the preset', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json({ data: FLASH, presetWritten: { versionId: 'v-2' } }),
    );
    renderPage([GATEWAY]);
    await user.click(screen.getByRole('button', { name: 'Edit qwen3-8-flash' }));
    await user.click(await screen.findByRole('button', { name: 'Remove qwen/qwen3.6-flash' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved. Wrote preset version v-2.')).toBeTruthy();
  });

  // Plan 5b.3: a save that could not read the provider's list kept the one stored before.
  it('says when a save could not read what the provider lists the model takes', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json({
        data: FLASH,
        presetWritten: null,
        catalogueUnread: 'https://openrouter.test/api/v1 did not answer',
      }),
    );
    renderPage([GATEWAY]);
    await user.click(screen.getByRole('button', { name: 'Edit qwen3-8-flash' }));
    await user.click(await screen.findByRole('button', { name: 'Remove qwen/qwen3.6-flash' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const notice = await screen.findByText(/^Saved\. Preset unchanged\. openrouter’s list/);
    expect(notice.textContent).toBe(
      'Saved. Preset unchanged. openrouter’s list of what the model takes could not be read (https://openrouter.test/api/v1 did not answer): the list stored before was kept, and the settings were checked against it.',
    );
  });
});

describe('ProvidersView — disable and enable', () => {
  it('asks before disabling a provider, then patches it and reads the page again', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { ...SPLASH, disabled: true } }));
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Disable splash' }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/2 agents on its models show as disabled/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Disable' }));
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(url).toBe('https://api.test/api/providers/splash');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ disabled: true });
    expect(screen.getByText('splash disabled.')).toBeTruthy();
  });

  it('enables a disabled model at once', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { ...OLD, disabled: false } }));
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Enable retired' }));
    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(url).toBe(`https://api.test/api/model-entries/${OLD.id}`);
    expect(JSON.parse(init.body as string)).toEqual({ disabled: false });
  });

  it('says a refusal in a banner', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'HTTP_ERROR', message: 'database down' } }, { status: 500 }),
    );
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Enable openrouter' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'openrouter was not enabled: database down',
    );
  });
});

describe('ProvidersView — history', () => {
  it('lists who changed what, before → after', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json({
        data: [
          {
            id: '00000000-0000-4000-8000-0000000000f2',
            eventType: 'model_entry.updated',
            at: '2026-10-01T10:00:00.000Z',
            userId: 'auth0|operator',
            data: {
              providerId: 'splash',
              entryId: QWEN.id,
              before: { label: 'qwen', contextWindow: 131_072 },
              after: { label: 'incoai-qwen3-8-27b-splash', contextWindow: 131_072 },
            },
          },
          {
            id: '00000000-0000-4000-8000-0000000000f1',
            eventType: 'provider.url_changed',
            at: '2026-09-30T10:00:00.000Z',
            userId: null,
            data: { providerId: 'splash', before: null, after: 'http://splash.test/v1' },
          },
        ],
      }),
    );
    renderPage();
    await user.click(screen.getByRole('button', { name: 'History of splash' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('auth0|operator');
    expect(fetchMock.mock.calls.at(0)?.[0]).toBe('https://api.test/api/providers/splash/history');
    const rows = within(dialog).getAllByRole('row');
    expect(rows[1]?.textContent).toContain('incoai-qwen3-8-27b-splash updated');
    expect(rows[1]?.textContent).toContain('label: qwen → incoai-qwen3-8-27b-splash');
    expect(rows[1]?.textContent).not.toContain('contextWindow');
    expect(rows[2]?.textContent).toContain('Rogo');
    expect(rows[2]?.textContent).toContain('splash url changed');
    expect(rows[2]?.textContent).toContain('— → http://splash.test/v1');
  });
});

describe('changeLinesOf', () => {
  it('lists the fields that differ, a missing side as a dash', () => {
    expect(changeLinesOf({ a: 1, b: 'x' }, { a: 1, b: 'y', c: true })).toEqual([
      { field: 'b', before: 'x', after: 'y' },
      { field: 'c', before: '—', after: 'true' },
    ]);
    expect(changeLinesOf('same', 'same')).toEqual([]);
  });
});
