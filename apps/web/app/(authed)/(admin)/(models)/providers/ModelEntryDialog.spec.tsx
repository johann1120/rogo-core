// @vitest-environment jsdom

// Add model / Edit model (llm-provider-design D3, D15): "Fetch models" searches the provider as
// it is typed; picking a result fills the served name and the window, the label following the
// served name until it is typed over; a provider that cannot be asked says why, and the fields
// can still be typed. An edit shows the served name as text, and a family fixed once an agent
// runs the entry. The request settings (plan 5b.8) are a typed field per setting the kind
// declares on the entry's wire, narrowed by what the provider lists the model takes.

import type {
  DiscoveredModel,
  ModelEntry,
  Provider,
  ProviderKindInfo,
  SettingDeclaration,
} from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_SETTINGS } from '@/models/lib/modelSettings';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { type EntryDraft, pickDiscovered, toggleLevel } from './entryForm';
import { ModelEntryDialog } from './ModelEntryDialog';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
  entries: [],
};

const SERVED: DiscoveredModel[] = [
  {
    servedName: 'incoai/Qwen3.8-27B-Splash',
    name: 'Qwen 3.8 27B',
    contextWindow: 262_144,
    supportedParameters: null,
  },
  { servedName: 'incoai/Qwen3.8-8B', name: null, contextWindow: null, supportedParameters: null },
];

function calls(): URL[] {
  return fetchMock.mock.calls.map(([url]) => new URL(url as string));
}

function renderDialog(
  props: { provider?: Provider; entry?: ModelEntry; kind?: ProviderKindInfo } = {},
) {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <ModelEntryDialog
        open
        provider={props.provider ?? SPLASH}
        kind={props.kind}
        entry={props.entry}
        onClose={onClose}
        onSaved={onSaved}
      />
    </BrowserApiProvider>,
  );
  return { onSaved, onClose };
}

describe('pickDiscovered', () => {
  const blank: EntryDraft = {
    servedName: '',
    label: '',
    family: '',
    contextWindow: '',
    levels: [],
    wire: null,
    preset: null,
    settings: EMPTY_SETTINGS,
    published: new Map(),
  };

  it('fills the served name and the window; the label follows the served name', () => {
    const [first] = SERVED;
    if (first === undefined) throw new Error('fixture');
    expect(pickDiscovered(blank, first)).toMatchObject({
      servedName: 'incoai/Qwen3.8-27B-Splash',
      label: 'incoai/Qwen3.8-27B-Splash',
      contextWindow: '262144',
    });
  });

  it('keeps a label typed over, and a window the provider does not report', () => {
    const [, second] = SERVED;
    if (second === undefined) throw new Error('fixture');
    expect(
      pickDiscovered({ ...blank, label: 'my label', contextWindow: '32768' }, second),
    ).toMatchObject({ servedName: 'incoai/Qwen3.8-8B', label: 'my label', contextWindow: '32768' });
  });

  it('remembers what the provider lists the model takes', () => {
    const picked = pickDiscovered(blank, {
      servedName: 'qwen/qwen3.8-flash',
      name: null,
      contextWindow: null,
      supportedParameters: ['temperature', 'top_p'],
    });
    expect(picked.published.get('qwen/qwen3.8-flash')).toEqual(['temperature', 'top_p']);
  });
});

describe('ModelEntryDialog — add', () => {
  it('searches the provider as it is typed, and a pick fills the form', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/api/providers/splash/models') {
        return Promise.resolve(Response.json({ data: SERVED }));
      }
      return Promise.resolve(Response.json({ data: { id: 'new' } }, { status: 201 }));
    });
    const { onSaved } = renderDialog();
    await user.type(screen.getByLabelText('Fetch models'), 'qwen');
    await user.click(await screen.findByRole('button', { name: 'Use incoai/Qwen3.8-27B-Splash' }));

    // One read for the settled search, not one per key.
    const searches = calls().filter((url) => url.pathname === '/api/providers/splash/models');
    expect(searches.map((url) => url.searchParams.get('q'))).toEqual(['qwen']);

    expect(screen.getByLabelText<HTMLInputElement>('Served name').value).toBe(
      'incoai/Qwen3.8-27B-Splash',
    );
    expect(screen.getByLabelText<HTMLInputElement>('Label').value).toBe(
      'incoai/Qwen3.8-27B-Splash',
    );
    expect(screen.getByLabelText<HTMLInputElement>('Window').value).toBe('262144');

    await user.type(screen.getByLabelText('Family'), 'qwen');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toBe('https://api.test/api/providers/splash/entries');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      servedName: 'incoai/Qwen3.8-27B-Splash',
      label: 'incoai/Qwen3.8-27B-Splash',
      family: 'qwen',
      contextWindow: 262_144,
    });
  });

  it('says why the provider could not be asked, and the fields stay usable', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: 'BAD_GATEWAY', message: 'http://splash.test/v1 did not answer' } },
        { status: 502 },
      ),
    );
    renderDialog();
    await user.click(screen.getByRole('button', { name: 'Fetch models' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('splash could not list its models');
    expect(alert.textContent).toContain('http://splash.test/v1 did not answer');
    await user.type(screen.getByLabelText('Served name'), 'typed/by-hand');
    expect(screen.getByLabelText<HTMLInputElement>('Label').value).toBe('typed/by-hand');
  });

  it('does not ask a provider with no URL on this box', () => {
    renderDialog({ provider: { ...SPLASH, baseUrl: null } });
    expect(screen.getByLabelText<HTMLInputElement>('Fetch models').disabled).toBe(true);
    expect(screen.getByText(/splash has no URL on this box/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for a served name and a whole window before sending', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText('Window'), '128k');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    expect(screen.getByText(/Pick a model above, or type the name/)).toBeTruthy();
    expect(screen.getByText('A whole number of tokens, e.g. 262144.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a served name the provider already has before sending', async () => {
    const user = userEvent.setup();
    const taken: ModelEntry = {
      id: '00000000-0000-4000-8000-0000000000a9',
      providerId: 'splash',
      servedName: 'incoai/Qwen3.8-8B',
      label: 'qwen-8b',
      family: 'qwen',
      contextWindow: null,
      levels: [],
      wire: null,
      preset: null,
      settings: {},
      supportedSettings: null,
      disabled: false,
      agentCount: 0,
    };
    renderDialog({ provider: { ...SPLASH, entries: [taken] } });
    await user.type(screen.getByLabelText('Served name'), 'incoai/Qwen3.8-8B');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    expect(screen.getByText('splash already has a model served as this.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // The levels a model takes (D5), in rung order whatever order they are ticked in; none
  // ticked is not stated, and is not sent.
  it('sends the levels ticked, in rung order, and the wire when not the provider’s', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { id: 'new' } }, { status: 201 }));
    const { onSaved } = renderDialog();
    const boxes = screen.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent);
    expect(boxes).toEqual([
      'none (reasoning off)',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(screen.getByText(/None ticked: not stated, and every rung passes/)).toBeTruthy();

    const wire = screen.getByLabelText<HTMLSelectElement>('Wire');
    expect(wire.value).toBe('');
    // No kind is served here, so every other wire is offered — System One (jev 2.1) among them.
    expect([...wire.options].map((o) => o.textContent)).toEqual([
      'The provider’s (Chat Completions)',
      'Responses',
      'Anthropic Messages',
      'System One',
    ]);

    await user.type(screen.getByLabelText('Served name'), 'gpt-x');
    await user.click(screen.getByLabelText('high'));
    await user.click(screen.getByLabelText('none (reasoning off)'));
    await user.click(screen.getByLabelText('low'));
    await user.selectOptions(wire, 'responses');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    const [, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      servedName: 'gpt-x',
      label: 'gpt-x',
      levels: ['none', 'low', 'high'],
      wire: 'responses',
    });
  });
});

describe('ModelEntryDialog — edit', () => {
  const ENTRY: ModelEntry = {
    id: '00000000-0000-4000-8000-0000000000a1',
    providerId: 'splash',
    servedName: 'incoai/Qwen3.8-27B-Splash',
    label: 'incoai-qwen3-8-27b-splash',
    family: 'qwen',
    contextWindow: 262_144,
    levels: ['none', 'low', 'medium', 'high'],
    wire: null,
    preset: null,
    settings: {},
    supportedSettings: null,
    disabled: false,
    agentCount: 2,
  };

  it('fixes the family once an agent runs the entry, and sends only what changed', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: ENTRY }));
    const { onSaved } = renderDialog({ entry: ENTRY });
    expect(screen.queryByLabelText('Served name')).toBeNull();
    expect(screen.getByText('incoai/Qwen3.8-27B-Splash')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Family').readOnly).toBe(true);
    expect(screen.getByText(/Fixed: 2 agents run this model/)).toBeTruthy();

    const window = screen.getByLabelText('Window');
    await user.clear(window);
    await user.type(window, '131072');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    const [url, init] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(url).toBe(`https://api.test/api/model-entries/${ENTRY.id}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ contextWindow: 131_072 });
  });

  it("says the api's refusal of a relabel under the label", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json(
        {
          error: {
            code: 'CONFLICT',
            message: 'Two agents would be named dsh-headless-splash-qwen-high.',
          },
        },
        { status: 409 },
      ),
    );
    renderDialog({ entry: ENTRY });
    const label = screen.getByLabelText('Label');
    await user.clear(label);
    await user.type(label, 'qwen');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Two agents would be named dsh-headless-splash-qwen-high.'),
    ).toBeTruthy();
    expect(screen.getByLabelText('Label').getAttribute('aria-invalid')).toBe('true');
  });

  it('shows the wire as text, ticks the levels, and sends a level taken off', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: ENTRY }));
    const { onSaved } = renderDialog({ entry: ENTRY });
    expect(screen.queryByLabelText('Wire')).toBeNull();
    expect(screen.getByText('The provider’s (Chat Completions)')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('medium').checked).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('max').checked).toBe(false);
    expect(screen.getByText(/A level an agent’s effort uses cannot be removed/)).toBeTruthy();

    await user.click(screen.getByLabelText('medium'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    const [, init] = fetchMock.mock.calls.at(0) as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ levels: ['none', 'low', 'high'] });
  });

  it("says the api's refusal to take off a level an agent uses under the levels", async () => {
    const user = userEvent.setup();
    const why = 'dsh-headless-splash-qwen-medium runs at medium; medium stays.';
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'CONFLICT', message: why } }, { status: 409 }),
    );
    renderDialog({ entry: ENTRY });
    await user.click(screen.getByLabelText('medium'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(why)).toBeTruthy();
    expect(screen.getByLabelText('medium').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('toggleLevel', () => {
  it('ticks and unticks a rung, keeping rung order', () => {
    expect(toggleLevel(['high'], 'none', true)).toEqual(['none', 'high']);
    expect(toggleLevel(['none', 'low', 'high'], 'low', false)).toEqual(['none', 'high']);
    expect(toggleLevel([], 'max', true)).toEqual(['max']);
  });
});

// The settings as the api declares them (`kinds.ts`): typed, ranged, per wire.
function setting(
  key: string,
  type: SettingDeclaration['type'],
  range: { min?: number; max?: number; gateway?: boolean } = {},
): SettingDeclaration {
  return {
    key,
    type,
    min: range.min ?? null,
    max: range.max ?? null,
    gateway: range.gateway ?? false,
  };
}

// Splash's measured set.
const SPLASH_KIND: ProviderKindInfo = {
  kind: 'openai_compatible',
  displayName: 'OpenAI-compatible',
  defaultWire: 'chat_completions',
  presets: false,
  accountFields: [],
  formats: [
    {
      wire: 'chat_completions',
      settings: [
        setting('temperature', 'number', { min: 0, max: 2 }),
        setting('top_p', 'number', { min: 0, max: 1 }),
        setting('top_k', 'integer', { min: -1 }),
        setting('seed', 'integer'),
        setting('stop', 'string_list'),
        setting('max_tokens', 'integer', { min: 1 }),
      ],
    },
    // Built, with no settings declared on it: the dialog says so.
    { wire: 'responses', settings: [] },
  ],
  decisionWires: [],
};

// OpenRouter's chat set; `provider` is its routing, a gateway field no model narrows.
const OPENROUTER_SETTINGS: SettingDeclaration[] = [
  setting('temperature', 'number', { min: 0, max: 2 }),
  setting('top_p', 'number', { min: 0, max: 1 }),
  setting('top_k', 'integer', { min: 0 }),
  setting('min_p', 'number', { min: 0, max: 1 }),
  setting('top_a', 'number', { min: 0, max: 1 }),
  setting('frequency_penalty', 'number', { min: -2, max: 2 }),
  setting('presence_penalty', 'number', { min: -2, max: 2 }),
  setting('repetition_penalty', 'number', { min: 0, max: 2 }),
  setting('seed', 'integer'),
  setting('stop', 'string_list'),
  setting('max_tokens', 'integer', { min: 1 }),
  setting('parallel_tool_calls', 'boolean'),
  setting('provider', 'object', { gateway: true }),
];

// Presets (D8): on a provider whose kind has them — as the api says, never a kind id here.
const GATEWAY: Provider = { ...SPLASH, id: 'gateway', kind: 'openrouter', keyed: true };
const PRESET_KIND: ProviderKindInfo = {
  kind: 'openrouter',
  displayName: 'OpenRouter',
  defaultWire: 'chat_completions',
  presets: true,
  accountFields: [],
  formats: [{ wire: 'chat_completions', settings: OPENROUTER_SETTINGS }],
  decisionWires: ['system_one'],
};

function chainItems(): string[] {
  const list = screen.queryByRole('list', { name: 'Chain, in order' });
  return list === null
    ? []
    : within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent);
}

function answerModelsAnd(saved: unknown): void {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (new URL(url).pathname.endsWith('/models')) {
      return Promise.resolve(Response.json({ data: SERVED }));
    }
    return Promise.resolve(Response.json(saved, { status: init?.method === 'POST' ? 201 : 200 }));
  });
}

function lastWrite(): { url: string; method: string; body: unknown } {
  const writes = fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method !== undefined,
  );
  const [url, init] = writes.at(-1) as [string, RequestInit];
  return { url, method: init.method ?? '', body: JSON.parse(init.body as string) };
}

describe('ModelEntryDialog — a preset', () => {
  it('offers no preset where the kind has none', () => {
    renderDialog({ kind: { ...PRESET_KIND, kind: 'openai_compatible', presets: false } });
    expect(screen.queryByRole('radio', { name: 'Preset' })).toBeNull();
    expect(screen.getByLabelText('Served name')).toBeTruthy();
  });

  it('adds a plain model unchanged on a kind that has presets', async () => {
    const user = userEvent.setup();
    answerModelsAnd({ data: { id: 'new' } });
    const { onSaved } = renderDialog({ provider: GATEWAY, kind: PRESET_KIND });
    expect(screen.getByRole('radio', { name: 'Model' }).getAttribute('aria-checked')).toBe('true');
    await user.type(screen.getByLabelText('Served name'), 'qwen/qwen3.8-flash');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(lastWrite().body).toEqual({
      servedName: 'qwen/qwen3.8-flash',
      label: 'qwen/qwen3.8-flash',
    });
  });

  it('adds one: the slug names its served name, the chain is picked and ordered', async () => {
    const user = userEvent.setup();
    answerModelsAnd({ data: { id: 'new' }, presetWritten: { versionId: 'v-1' } });
    const { onSaved } = renderDialog({ provider: GATEWAY, kind: PRESET_KIND });
    await user.click(screen.getByRole('radio', { name: 'Preset' }));
    expect(screen.queryByLabelText('Served name')).toBeNull();
    await user.type(screen.getByLabelText('Slug'), 'rogo-qwen');
    // Shown, never typed.
    expect(screen.getByText('@preset/rogo-qwen')).toBeTruthy();
    expect(screen.getByText('Adding it writes the preset on OpenRouter.')).toBeTruthy();

    await user.type(screen.getByLabelText('Fetch models'), 'qwen');
    await user.click(
      await screen.findByRole('button', { name: 'Add incoai/Qwen3.8-27B-Splash to the chain' }),
    );
    await user.click(screen.getByRole('button', { name: 'Add incoai/Qwen3.8-8B to the chain' }));
    expect(chainItems()).toEqual([
      '1.incoai/Qwen3.8-27B-Splashasked for',
      '2.incoai/Qwen3.8-8Bfalls back to',
    ]);
    await user.click(screen.getByRole('button', { name: 'Move incoai/Qwen3.8-8B up' }));
    expect(chainItems()).toEqual([
      '1.incoai/Qwen3.8-8Basked for',
      '2.incoai/Qwen3.8-27B-Splashfalls back to',
    ]);
    // The first window the search knew fills the empty one.
    expect(screen.getByLabelText<HTMLInputElement>('Window').value).toBe('262144');
    await user.type(screen.getByLabelText('Preset parameters (JSON)'), '{{ "temperature": 0.2 }');

    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(lastWrite()).toEqual({
      url: 'https://api.test/api/providers/gateway/entries',
      method: 'POST',
      body: {
        servedName: '@preset/rogo-qwen',
        label: 'rogo-qwen',
        contextWindow: 262_144,
        preset: {
          slug: 'rogo-qwen',
          models: ['incoai/Qwen3.8-8B', 'incoai/Qwen3.8-27B-Splash'],
          parameters: { temperature: 0.2 },
        },
      },
    });
    // The api's word on the preset reaches the page.
    expect(onSaved).toHaveBeenCalledWith(
      { entry: { id: 'new' }, presetWritten: { versionId: 'v-1' } },
      true,
    );
  });

  it('refuses a bad slug, an empty chain and parameters that name the chain, before sending', async () => {
    const user = userEvent.setup();
    answerModelsAnd({ data: { id: 'new' } });
    renderDialog({ provider: GATEWAY, kind: PRESET_KIND });
    await user.click(screen.getByRole('radio', { name: 'Preset' }));
    await user.type(screen.getByLabelText('Slug'), 'Rogo Qwen');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    expect(screen.getByText('Lowercase letters, digits and single dashes.')).toBeTruthy();
    expect(screen.getByText('Add the model asked for.')).toBeTruthy();

    await user.clear(screen.getByLabelText('Slug'));
    await user.type(screen.getByLabelText('Slug'), 'rogo-qwen');
    await user.type(screen.getByLabelText('Fetch models'), 'q');
    await user.click(
      await screen.findByRole('button', { name: 'Add incoai/Qwen3.8-8B to the chain' }),
    );
    await user.type(screen.getByLabelText('Preset parameters (JSON)'), '{{ "models": [["x"] }');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    expect(screen.getByText('model and models are the chain.')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit).method === 'POST')).toBe(
      false,
    );
  });

  it('takes a typed model id only where the provider cannot be asked', async () => {
    const user = userEvent.setup();
    renderDialog({ provider: { ...GATEWAY, baseUrl: null }, kind: PRESET_KIND });
    await user.click(screen.getByRole('radio', { name: 'Preset' }));
    await user.type(screen.getByLabelText('Model id'), 'qwen/qwen3.8-flash');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(chainItems()).toEqual(['1.qwen/qwen3.8-flashasked for']);
  });

  it('never asks for a typed id while the provider can list its models', async () => {
    const user = userEvent.setup();
    renderDialog({ provider: GATEWAY, kind: PRESET_KIND });
    await user.click(screen.getByRole('radio', { name: 'Preset' }));
    expect(screen.queryByLabelText('Model id')).toBeNull();
  });

  describe('editing one', () => {
    const PRESET_ENTRY: ModelEntry = {
      id: '00000000-0000-4000-8000-0000000000b1',
      providerId: 'gateway',
      servedName: '@preset/rogo-qwen3-8-flash',
      label: 'qwen3-8-flash',
      family: 'qwen',
      contextWindow: 262_144,
      levels: [],
      wire: null,
      preset: {
        slug: 'rogo-qwen3-8-flash',
        models: ['qwen/qwen3.8-flash', 'qwen/qwen3.8-plus'],
        parameters: {},
      },
      settings: {},
      supportedSettings: null,
      disabled: false,
      agentCount: 1,
    };

    it('keeps the slug, says a save reaches runs in progress, and sends the new chain', async () => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(Response.json({ data: PRESET_ENTRY, presetWritten: null }));
      const { onSaved } = renderDialog({
        provider: GATEWAY,
        kind: PRESET_KIND,
        entry: PRESET_ENTRY,
      });
      expect(screen.queryByLabelText('Slug')).toBeNull();
      expect(screen.getByText(/never changes: it is the served name/)).toBeTruthy();
      expect(
        screen.getByText(
          /writes a new preset version on OpenRouter; runs already in progress take it up, since OpenRouter cannot pin a version/,
        ),
      ).toBeTruthy();
      expect(chainItems()).toEqual([
        '1.qwen/qwen3.8-flashasked for',
        '2.qwen/qwen3.8-plusfalls back to',
      ]);
      await user.click(screen.getByRole('button', { name: 'Remove qwen/qwen3.8-plus' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(onSaved).toHaveBeenCalledWith({ entry: PRESET_ENTRY, presetWritten: null }, false);
      });
      expect(lastWrite()).toEqual({
        url: `https://api.test/api/model-entries/${PRESET_ENTRY.id}`,
        method: 'PATCH',
        body: {
          preset: { slug: 'rogo-qwen3-8-flash', models: ['qwen/qwen3.8-flash'], parameters: {} },
        },
      });
    });

    it('sends no preset when only the label changed', async () => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(Response.json({ data: PRESET_ENTRY }));
      renderDialog({ provider: GATEWAY, kind: PRESET_KIND, entry: PRESET_ENTRY });
      await user.clear(screen.getByLabelText('Label'));
      await user.type(screen.getByLabelText('Label'), 'flash');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });
      expect(lastWrite().body).toEqual({ label: 'flash' });
    });
  });
});

// The request settings (plan 5b.8): one typed field per setting the kind declares on the entry's
// wire, narrowed by what the provider lists the model takes; blank sends nothing.
function settingFields(): string[] {
  const group = screen.getByRole('group', { name: 'Settings' });
  return [...group.querySelectorAll('label')].map((label) => label.textContent);
}

// The settings an add posted.
function created(): { settings?: unknown } {
  return lastWrite().body as { settings?: unknown };
}

describe('ModelEntryDialog — settings', () => {
  const OPENROUTER_ENTRY: ModelEntry = {
    id: '00000000-0000-4000-8000-0000000000c1',
    providerId: 'gateway',
    servedName: 'qwen/qwen3.8-flash',
    label: 'qwen3-8-flash',
    family: 'qwen',
    contextWindow: 262_144,
    levels: [],
    wire: null,
    preset: null,
    settings: {},
    supportedSettings: ['temperature'],
    disabled: false,
    agentCount: 0,
  };

  it('offers exactly what an OpenAI-compatible kind declares, each with its range', () => {
    renderDialog({ kind: SPLASH_KIND });
    expect(settingFields()).toEqual([
      'temperature',
      'top_p',
      'top_k',
      'seed',
      'stop',
      'max_tokens',
    ]);
    expect(screen.queryByLabelText('min_p')).toBeNull();
    expect(screen.getByText('A number from 0 to 2.')).toBeTruthy();
    expect(screen.getByText('A whole number, at least -1.')).toBeTruthy();
    expect(screen.getByText(String.raw`One per line; \n for a newline.`)).toBeTruthy();
  });

  it('sends the values typed, and leaves a blank field out', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { id: 'new' } }, { status: 201 }));
    const { onSaved } = renderDialog({ kind: SPLASH_KIND });
    await user.type(screen.getByLabelText('Served name'), 'incoai/Qwen3.8-27B-Splash');
    await user.type(screen.getByLabelText('temperature'), '1');
    await user.type(screen.getByLabelText('top_p'), '0.95');
    await user.type(screen.getByLabelText('top_k'), '20');
    await user.type(screen.getByLabelText('stop'), String.raw`END{Enter}{Enter}tab\there`);
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(created().settings).toEqual({
      body: { temperature: 1, top_p: 0.95, top_k: 20, stop: ['END', 'tab\there'] },
    });
  });

  it('refuses a value out of its type or range before sending', async () => {
    const user = userEvent.setup();
    renderDialog({ kind: SPLASH_KIND });
    await user.type(screen.getByLabelText('Served name'), 'incoai/Qwen3.8-27B-Splash');
    await user.type(screen.getByLabelText('temperature'), '3');
    await user.type(screen.getByLabelText('top_k'), '1.5');
    await user.type(screen.getByLabelText('seed'), 'x');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    expect(screen.getByText("'temperature' is at most 2.")).toBeTruthy();
    expect(screen.getByText("'top_k' is a whole number.")).toBeTruthy();
    expect(screen.getByText("'seed' is a number.")).toBeTruthy();
    expect(screen.getByLabelText('temperature').getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says when the kind takes no settings on the entry’s wire', async () => {
    const user = userEvent.setup();
    renderDialog({ kind: SPLASH_KIND });
    await user.selectOptions(screen.getByLabelText('Wire'), 'responses');
    expect(settingFields()).toEqual([]);
    expect(
      screen.getByText('OpenAI-compatible takes no request settings on Responses yet.'),
    ).toBeTruthy();
  });

  it('narrows an OpenRouter model to what it takes, the gateway’s routing always offered', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: OPENROUTER_ENTRY, catalogueUnread: null }));
    const { onSaved } = renderDialog({
      provider: GATEWAY,
      kind: PRESET_KIND,
      entry: OPENROUTER_ENTRY,
    });
    expect(settingFields()).toEqual(['temperature', 'provider']);
    expect(screen.getByText(/Only what gateway lists for this model is offered/)).toBeTruthy();
    await user.type(screen.getByLabelText('temperature'), '0.7');
    await user.type(screen.getByLabelText('provider'), '{{ "order": [["deepinfra"] }');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(
        { entry: OPENROUTER_ENTRY, catalogueUnread: null },
        false,
      );
    });
    expect(lastWrite().body).toEqual({
      settings: { body: { temperature: 0.7, provider: { order: ['deepinfra'] } } },
    });
  });

  it('narrows an add to what the picked model takes, before the first save', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((url: string) => {
      if (new URL(url).pathname.endsWith('/models')) {
        return Promise.resolve(
          Response.json({
            data: [
              {
                servedName: 'qwen/qwen3.8-flash',
                name: null,
                contextWindow: null,
                supportedParameters: ['temperature', 'top_p', 'tools', 'parallel_tool_calls'],
              },
            ],
          }),
        );
      }
      return Promise.resolve(Response.json({ data: { id: 'new' } }, { status: 201 }));
    });
    const { onSaved } = renderDialog({ provider: GATEWAY, kind: PRESET_KIND });
    expect(settingFields()).toHaveLength(OPENROUTER_SETTINGS.length);
    await user.type(screen.getByLabelText('Fetch models'), 'flash');
    await user.click(await screen.findByRole('button', { name: 'Use qwen/qwen3.8-flash' }));
    expect(settingFields()).toEqual(['temperature', 'top_p', 'parallel_tool_calls', 'provider']);

    // true or false, or not sent at all.
    const parallel = screen.getByLabelText<HTMLSelectElement>('parallel_tool_calls');
    expect([...parallel.options].map((o) => o.textContent)).toEqual(['not sent', 'true', 'false']);
    await user.selectOptions(parallel, 'false');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(created().settings).toEqual({ body: { parallel_tool_calls: false } });
  });

  it('closes without a request when the stored settings are unchanged', async () => {
    const user = userEvent.setup();
    const stored: ModelEntry = {
      ...OPENROUTER_ENTRY,
      supportedSettings: null,
      settings: {
        body: {
          temperature: 1,
          top_p: 0.95,
          stop: ['a\nb', String.raw`c\n`],
          parallel_tool_calls: true,
          provider: { order: ['deepinfra'], allow_fallbacks: false },
        },
        headers: { 'X-Title': 'Rogo' },
      },
    };
    const { onClose, onSaved } = renderDialog({
      provider: GATEWAY,
      kind: PRESET_KIND,
      entry: stored,
    });
    expect(screen.getByLabelText<HTMLInputElement>('temperature').value).toBe('1');
    expect(screen.getByLabelText<HTMLTextAreaElement>('stop').value).toBe('a\\nb\nc\\\\n');
    expect(screen.getByLabelText<HTMLSelectElement>('parallel_tool_calls').value).toBe('true');
    expect(screen.getByLabelText<HTMLInputElement>('Header 1 name').value).toBe('X-Title');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClose).toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('a stored setting the model no longer takes', () => {
    const NARROWED: ModelEntry = {
      ...OPENROUTER_ENTRY,
      settings: { body: { temperature: 0.5, min_p: 0.1 } },
    };

    it('is shown apart, and blocks new settings until it is removed', async () => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(Response.json({ data: NARROWED }));
      renderDialog({ provider: GATEWAY, kind: PRESET_KIND, entry: NARROWED });
      expect(settingFields()).toEqual(['temperature', 'provider']);
      const kept = screen.getByRole('list', { name: 'No longer taken' });
      expect(within(kept).getByText('min_p')).toBeTruthy();
      expect(within(kept).getByText('0.1')).toBeTruthy();

      const temperature = screen.getByLabelText('temperature');
      await user.clear(temperature);
      await user.type(temperature, '0.7');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(
        screen.getByText("This model no longer takes 'min_p': remove it to save."),
      ).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Remove min_p' }));
      expect(screen.queryByRole('list', { name: 'No longer taken' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });
      expect(lastWrite().body).toEqual({ settings: { body: { temperature: 0.7 } } });
    });

    it('does not block an edit that leaves the settings alone', async () => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(Response.json({ data: NARROWED }));
      renderDialog({ provider: GATEWAY, kind: PRESET_KIND, entry: NARROWED });
      await user.clear(screen.getByLabelText('Label'));
      await user.type(screen.getByLabelText('Label'), 'flash');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });
      expect(lastWrite().body).toEqual({ label: 'flash' });
    });
  });

  it('sends the headers listed, and refuses the credential’s', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { id: 'new' } }, { status: 201 }));
    const { onSaved } = renderDialog({ kind: SPLASH_KIND });
    await user.type(screen.getByLabelText('Served name'), 'gpt-x');
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    await user.type(screen.getByLabelText('Header 1 name'), 'Authorization');
    await user.type(screen.getByLabelText('Header 1 value'), 'Bearer x');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    expect(screen.getByText(/'Authorization' carries the provider's key/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('Header 1 name'));
    await user.type(screen.getByLabelText('Header 1 name'), 'X-Title');
    await user.clear(screen.getByLabelText('Header 1 value'));
    await user.type(screen.getByLabelText('Header 1 value'), 'Rogo');
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    // The blank row is none.
    expect(created().settings).toEqual({ headers: { 'X-Title': 'Rogo' } });
  });

  it("says the api's refusal of a setting under the form", async () => {
    const user = userEvent.setup();
    const why =
      "Model entry 'gateway/qwen/qwen3.8-flash' cannot take 'temperature': its provider does not list it for this model. It takes: provider";
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'BAD_REQUEST', message: why } }, { status: 400 }),
    );
    renderDialog({ provider: GATEWAY, kind: PRESET_KIND, entry: OPENROUTER_ENTRY });
    await user.type(screen.getByLabelText('temperature'), '0.7');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain(why);
  });
});

// A kind's decision wires (_plans/jev/jev-openrouter-and-fallback.md 1.4): System One, offered
// beside the kind's formats. A decision model is called by Decide alone, so it takes no levels
// and is never a preset; on OpenRouter its name is typed, since "Fetch models" reads the plain
// model list, which leaves decision models out. TypeSafe lists its own.
function wireOptions(): (string | null)[] {
  return [...screen.getByLabelText<HTMLSelectElement>('Wire').options].map(
    (option) => option.textContent,
  );
}

function levelsShown(): boolean {
  return screen.queryByRole('group', { name: 'Levels' }) !== null;
}

describe('ModelEntryDialog — a decision model', () => {
  const TYPESAFE: Provider = {
    ...SPLASH,
    id: 'typesafe',
    kind: 'typesafe',
    baseUrl: 'https://typesafe.test/v1',
    wire: 'system_one',
    keyed: true,
  };
  const TYPESAFE_KIND: ProviderKindInfo = {
    kind: 'typesafe',
    displayName: 'TypeSafe',
    defaultWire: 'system_one',
    presets: false,
    accountFields: [],
    formats: [],
    decisionWires: ['system_one'],
  };

  it('offers System One on an OpenRouter provider', () => {
    renderDialog({ provider: GATEWAY, kind: PRESET_KIND });
    expect(wireOptions()).toEqual(['The provider’s (Chat Completions)', 'System One']);
  });

  it('does not offer System One on a Splash provider', () => {
    renderDialog({ kind: SPLASH_KIND });
    expect(wireOptions()).toEqual(['The provider’s (Chat Completions)', 'Responses']);
  });

  it('hides Levels and Preset on System One, says the name is typed, and sends neither', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: { id: 'new' } }, { status: 201 }));
    const { onSaved } = renderDialog({ provider: GATEWAY, kind: PRESET_KIND });
    expect(levelsShown()).toBe(true);
    expect(screen.getByRole('radio', { name: 'Preset' })).toBeTruthy();
    expect(screen.queryByText(/leaves decision models out/)).toBeNull();

    // Ticked before the wire is picked: dropped with the control.
    await user.click(screen.getByLabelText('high'));
    await user.selectOptions(screen.getByLabelText('Wire'), 'system_one');
    expect(levelsShown()).toBe(false);
    expect(screen.queryByRole('radio', { name: 'Preset' })).toBeNull();
    expect(screen.queryByLabelText('high')).toBeNull();
    expect(
      screen.getByText(
        /“Fetch models” reads gateway’s plain model list, which leaves decision models out \(e\.g\. typesafe\/jev-1\.13\)/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/only Decide calls it, so it takes no levels/)).toBeTruthy();

    await user.type(screen.getByLabelText('Served name'), 'typesafe/jev-1.13');
    await user.type(screen.getByLabelText('Family'), 'jev');
    await user.type(screen.getByLabelText('Window'), '32000');
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(lastWrite()).toEqual({
      url: 'https://api.test/api/providers/gateway/entries',
      method: 'POST',
      body: {
        servedName: 'typesafe/jev-1.13',
        label: 'typesafe/jev-1.13',
        family: 'jev',
        contextWindow: 32_000,
        wire: 'system_one',
      },
    });
  });

  it('brings Levels and Preset back when the provider’s wire is picked again', async () => {
    const user = userEvent.setup();
    renderDialog({ provider: GATEWAY, kind: PRESET_KIND });
    await user.selectOptions(screen.getByLabelText('Wire'), 'system_one');
    await user.selectOptions(screen.getByLabelText('Wire'), '');
    expect(levelsShown()).toBe(true);
    expect(screen.getByRole('radio', { name: 'Preset' })).toBeTruthy();
    expect(screen.queryByText(/leaves decision models out/)).toBeNull();
  });

  it('adds a TypeSafe model from its own listing, by its bare name, with no hint', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((url: string) => {
      if (new URL(url).pathname === '/api/providers/typesafe/models') {
        return Promise.resolve(
          Response.json({
            data: [
              {
                servedName: 'jev-1.13.0',
                name: null,
                contextWindow: 64_000,
                supportedParameters: null,
              },
            ],
          }),
        );
      }
      return Promise.resolve(Response.json({ data: { id: 'new' } }, { status: 201 }));
    });
    const { onSaved } = renderDialog({ provider: TYPESAFE, kind: TYPESAFE_KIND });
    // Its one wire is its own: nothing else is offered.
    expect(wireOptions()).toEqual(['The provider’s (System One)']);
    expect(levelsShown()).toBe(false);
    expect(screen.queryByRole('radio', { name: 'Preset' })).toBeNull();
    expect(screen.getByText(/^The name the provider serves it as\./)).toBeTruthy();
    expect(screen.queryByText(/leaves decision models out/)).toBeNull();

    await user.type(screen.getByLabelText('Fetch models'), 'jev');
    await user.click(await screen.findByRole('button', { name: 'Use jev-1.13.0' }));
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(lastWrite().body).toEqual({
      servedName: 'jev-1.13.0',
      label: 'jev-1.13.0',
      contextWindow: 64_000,
    });
  });

  it('edits an OpenRouter decision model with no Levels, sending only what changed', async () => {
    const user = userEvent.setup();
    const jev: ModelEntry = {
      id: '00000000-0000-4000-8000-0000000000d1',
      providerId: 'gateway',
      servedName: 'typesafe/jev-1.13',
      label: 'jev-1.13',
      family: 'jev',
      contextWindow: 32_000,
      levels: [],
      wire: 'system_one',
      preset: null,
      settings: {},
      supportedSettings: null,
      disabled: false,
      agentCount: 0,
    };
    fetchMock.mockResolvedValue(Response.json({ data: jev }));
    renderDialog({ provider: GATEWAY, kind: PRESET_KIND, entry: jev });
    expect(screen.getByText('System One', { selector: 'dd' })).toBeTruthy();
    expect(levelsShown()).toBe(false);
    await user.clear(screen.getByLabelText('Label'));
    await user.type(screen.getByLabelText('Label'), 'jev');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(lastWrite().body).toEqual({ label: 'jev' });
  });
});
