// @vitest-environment jsdom

import type {
  Agent,
  ExecutionProfileDto,
  HarnessCapabilitiesDto,
  ModelEntry,
  Provider,
} from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import type { NewAgentInput } from './actions';
import { NewAgentForm } from './NewAgentForm';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const fetchMock = vi.fn();

// The api's name preview, answered from the query it is asked with: the form
// shows what the api says and computes nothing itself.
function previewName(params: URLSearchParams): string {
  return ['api', params.get('profile'), params.get('modelEntryId'), params.get('effort')]
    .filter((part) => part !== null)
    .join(':');
}

let taken = new Set<string>();

beforeEach(() => {
  taken = new Set();
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/agents/name-preview') {
      const name = previewName(searchParams);
      return Promise.resolve(Response.json({ data: { name, taken: taken.has(name) } }));
    }
    return Promise.resolve(Response.json({ error: { message: 'unexpected' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function profile(overrides: Partial<ExecutionProfileDto> = {}): ExecutionProfileDto {
  return {
    id: 'auto-session-claude-sonnet',
    description: 'Claude Code session Rogo hosts, Sonnet 5.',
    // A session profile: only claude_code reaches the xhigh/max rungs these
    // tests exercise.
    mode: 'auto_session',
    harness: 'claude_code',
    model: 'claude-sonnet-5',
    effort: 'high',
    // A general-purpose profile owns no turn cap: its runs read the session setting.
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: 200_000,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    ...overrides,
  };
}

const HARNESSES: HarnessCapabilitiesDto[] = [
  {
    id: 'claude_code',
    displayName: 'Claude Code',
    modes: ['headless', 'auto_session', 'user_session'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    authModes: ['subscription', 'api_key'],
    usdMetered: true,
    fast: false,
    routed: false,
    wires: [],
  },
  {
    id: 'dsh',
    displayName: 'DeepSeek Harness',
    modes: ['headless', 'auto_session', 'user_session'],
    // dsh passes effort through: all seven rungs (D5).
    efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    authModes: ['api_key', 'none'],
    usdMetered: false,
    fast: false,
    routed: true,
    // dsh drives Chat Completions only, for now (D6).
    wires: ['chat_completions'],
  },
];

// Two dsh templates for the headless kind: the first is the one an entry pick
// is written from.
const DSH_PRODUCER = profile({
  id: 'headless-dsh-producer',
  mode: 'headless',
  harness: 'dsh',
  model: 'template-default-model',
  effort: 'medium',
});
const DSH_REVIEWER = profile({
  id: 'headless-dsh-reviewer',
  mode: 'headless',
  harness: 'dsh',
  model: 'another-template-model',
  effort: 'high',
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

function provider(over: Partial<Provider> & Pick<Provider, 'id' | 'entries'>): Provider {
  return {
    kind: 'openai_compatible',
    baseUrl: 'http://splash.test/v1',
    wire: 'chat_completions',
    keyed: false,
    account: {},
    keySet: false,
    keyEnv: `ROGO_PROVIDER_${over.id.toUpperCase()}_KEY`,
    settings: {},
    disabled: false,
    ...over,
  };
}

const SPLASH_QWEN = entry({ id: '00000000-0000-4000-8000-0000000000a1', label: 'Qwen 3.8 Splash' });
const SPLASH_OLD = entry({
  id: '00000000-0000-4000-8000-0000000000a2',
  label: 'Retired model',
  disabled: true,
});
// States its levels: reasoning off up to high, nothing above.
const OPENROUTER_FLASH = entry({
  id: '00000000-0000-4000-8000-0000000000b1',
  providerId: 'openrouter',
  label: 'qwen3-8-flash',
  levels: ['none', 'low', 'medium', 'high'],
});
// Takes two rungs only, neither of them the template's `medium`.
const OPENROUTER_TWO = entry({
  id: '00000000-0000-4000-8000-0000000000b2',
  providerId: 'openrouter',
  label: 'two-rung-model',
  levels: ['none', 'low'],
});
// On a wire dsh does not drive: its own, or its provider's.
const RESPONSES_ENTRY = entry({
  id: '00000000-0000-4000-8000-0000000000b3',
  providerId: 'openrouter',
  label: 'speaks-responses',
  wire: 'responses',
});
const ON_RESPONSES_PROVIDER = entry({
  id: '00000000-0000-4000-8000-0000000000d1',
  providerId: 'oai',
  label: 'on-a-responses-provider',
});
const GONE_ENTRY = entry({
  id: '00000000-0000-4000-8000-0000000000c1',
  providerId: 'gone',
  label: 'On a disabled provider',
});

const PROVIDERS: Provider[] = [
  provider({ id: 'splash', entries: [SPLASH_QWEN, SPLASH_OLD] }),
  provider({
    id: 'openrouter',
    kind: 'openrouter',
    keyed: true,
    entries: [OPENROUTER_FLASH, OPENROUTER_TWO, RESPONSES_ENTRY],
  }),
  provider({ id: 'oai', wire: 'responses', entries: [ON_RESPONSES_PROVIDER] }),
  provider({ id: 'gone', disabled: true, entries: [GONE_ENTRY] }),
];

// For the fallback chain (D7): another family, and a model whose family is not stated.
const DEEPSEEK_A = entry({
  id: '00000000-0000-4000-8000-0000000000e1',
  providerId: 'gateway',
  label: 'ds-a',
  family: 'deepseek',
});
const DEEPSEEK_B = entry({
  id: '00000000-0000-4000-8000-0000000000e2',
  providerId: 'gateway',
  label: 'ds-b',
  family: 'deepseek',
});
const NAMELESS = entry({
  id: '00000000-0000-4000-8000-0000000000e3',
  providerId: 'gateway',
  label: 'nameless',
  family: null,
});
const FALLBACK_PROVIDERS: Provider[] = [
  ...PROVIDERS,
  provider({ id: 'gateway', entries: [DEEPSEEK_A, DEEPSEEK_B, NAMELESS] }),
];

function renderForm({
  profiles = [profile()],
  providers = PROVIDERS,
  harnesses = HARNESSES,
  onCreate = vi.fn<(input: NewAgentInput) => Promise<Agent>>(),
}: {
  profiles?: ExecutionProfileDto[];
  providers?: Provider[];
  harnesses?: HarnessCapabilitiesDto[];
  onCreate?: (input: NewAgentInput) => Promise<Agent>;
} = {}) {
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <NewAgentForm
        profiles={profiles}
        harnesses={harnesses}
        providers={providers}
        onCreate={onCreate}
      />
    </BrowserApiProvider>,
  );
}

function effortOptions(): string[] {
  return [...screen.getByLabelText<HTMLSelectElement>('Effort').options].map((o) => o.value);
}

function previewCalls(): URLSearchParams[] {
  return fetchMock.mock.calls
    .map(([url]) => new URL(url as string))
    .filter((url) => url.pathname === '/api/agents/name-preview')
    .map((url) => url.searchParams);
}

// Picks a subscription fallback in the chain's add select.
function addFallback(value: string) {
  fireEvent.change(screen.getByLabelText('If the subscription runs out'), { target: { value } });
}

describe('NewAgentForm — effort', () => {
  // There is no "default" entry: a model agent always names a real rung, and
  // the options are what the harness declares, not what the presets carry.
  it('offers every rung the harness declares, not just the presets carry', () => {
    renderForm();
    expect(effortOptions()).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  // Claude Code declares `low` … `max`: `none` and `minimal` are never offered for it.
  it('offers a routed harness every rung when the entry states no level', () => {
    renderForm({ profiles: [DSH_PRODUCER] });
    expect(screen.getByLabelText<HTMLSelectElement>('Model').value).toBe(SPLASH_QWEN.id);
    expect(effortOptions()).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('offers only the levels the picked entry takes, and says what none means', () => {
    renderForm({ profiles: [DSH_PRODUCER] });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: OPENROUTER_FLASH.id } });
    expect(effortOptions()).toEqual(['none', 'low', 'medium', 'high']);
    const none = [...screen.getByLabelText<HTMLSelectElement>('Effort').options].find(
      (option) => option.value === 'none',
    );
    expect(none?.textContent).toBe('none (reasoning off)');
  });

  // A pick the new entry does not take is reset — to the template's own
  // effort when the entry takes it, else to the nearest rung under it.
  it('resets an effort the newly picked entry does not take', async () => {
    renderForm({ profiles: [DSH_PRODUCER] });
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'max' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: OPENROUTER_FLASH.id } });
    expect(screen.getByLabelText<HTMLSelectElement>('Effort').value).toBe('medium');
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'high' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: OPENROUTER_TWO.id } });
    expect(screen.getByLabelText<HTMLSelectElement>('Effort').value).toBe('low');
    expect(
      await screen.findByText(`api:headless-dsh-producer:${OPENROUTER_TWO.id}:low`),
    ).toBeTruthy();
  });

  // The picker starts on the template's own effort, so the operator sees what
  // they would get before touching the field.
  it('starts on the preset effort', async () => {
    renderForm({
      profiles: [
        profile({ id: 'auto-session-claude-opus-xhigh', model: 'claude-opus-5', effort: 'xhigh' }),
      ],
    });
    expect(screen.getByLabelText<HTMLSelectElement>('Effort').value).toBe('xhigh');
    expect(await screen.findByText('api:auto-session-claude-opus-xhigh:xhigh')).toBeTruthy();
  });
});

describe('NewAgentForm — the name comes from the api', () => {
  it("shows the api's preview, and asks again when a pick changes", async () => {
    renderForm();
    expect(await screen.findByText('api:auto-session-claude-sonnet:high')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'max' } });
    expect(await screen.findByText('api:auto-session-claude-sonnet:max')).toBeTruthy();
    expect(screen.queryByText('api:auto-session-claude-sonnet:high')).toBeNull();
    const last = previewCalls().at(-1);
    expect(last?.get('type')).toBe('model');
    expect(last?.get('profile')).toBe('auto-session-claude-sonnet');
    expect(last?.get('effort')).toBe('max');
    expect(last?.has('modelEntryId')).toBe(false);
  });

  // Nothing is said while the api is asked: no stale name, no guess.
  it('shows nothing while the preview is asked', async () => {
    const pending: { answer?: (response: Response) => void } = {};
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          pending.answer = resolve;
        }),
    );
    renderForm();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(document.querySelector('#new-agent-name')?.textContent).toBe('');
    pending.answer?.(Response.json({ data: { name: 'from-the-api', taken: false } }));
    expect(await screen.findByText('from-the-api')).toBeTruthy();
  });

  it('says the name is taken and will not add it', async () => {
    taken.add('api:auto-session-claude-sonnet:high');
    renderForm();
    expect(
      await screen.findByText('api:auto-session-claude-sonnet:high already exists'),
    ).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add agent' }).disabled).toBe(
      true,
    );
  });

  it('says why the api cannot run the combination, and will not add it', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        Response.json(
          { error: { code: 'BAD_REQUEST', message: "model entry is disabled: provider 'gone'" } },
          { status: 400 },
        ),
      ),
    );
    renderForm();
    expect(await screen.findByText("model entry is disabled: provider 'gone'")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add agent' }).disabled).toBe(
      true,
    );
  });
});

describe('NewAgentForm — a harness that owns its model access', () => {
  it('offers the catalog models and sends the profile that names the pick', async () => {
    const onCreate = vi.fn().mockResolvedValue({});
    renderForm({
      profiles: [
        profile(),
        profile({ id: 'auto-session-claude-opus-xhigh', model: 'claude-opus-5', effort: 'xhigh' }),
      ],
      onCreate,
    });
    const model = screen.getByLabelText<HTMLSelectElement>('Model');
    expect([...model.options].map((o) => o.value)).toEqual(['claude-sonnet-5', 'claude-opus-5']);
    fireEvent.change(model, { target: { value: 'claude-opus-5' } });
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'max' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        description: '',
        type: 'model',
        profile: 'auto-session-claude-opus-xhigh',
        effort: 'max',
      });
    });
  });
});

describe('NewAgentForm — a routed harness runs a model entry', () => {
  it('lists the enabled entries on a wire the harness drives, under their providers', () => {
    renderForm({ profiles: [DSH_PRODUCER, DSH_REVIEWER] });
    const model = screen.getByLabelText<HTMLSelectElement>('Model');
    const groups = [...model.querySelectorAll('optgroup')].map((group) => ({
      provider: group.label,
      entries: [...group.querySelectorAll('option')].map((o) => o.textContent),
    }));
    expect(groups).toEqual([
      { provider: 'splash', entries: ['Qwen 3.8 Splash'] },
      { provider: 'openrouter', entries: ['qwen3-8-flash', 'two-rung-model'] },
    ]);
    // No catalog model is offered beside them.
    expect(within(model).queryByText('template-default-model')).toBeNull();
    // Nor a model on a wire dsh does not drive: its own, or its provider's.
    expect(within(model).queryByText('speaks-responses')).toBeNull();
    expect(within(model).queryByText('on-a-responses-provider')).toBeNull();
  });

  it('says so beside a provider with no URL on this box', () => {
    const NO_URL = entry({
      id: '00000000-0000-4000-8000-0000000000f1',
      providerId: 'nourl',
      label: 'no-url-chat',
    });
    renderForm({
      profiles: [DSH_PRODUCER],
      providers: [provider({ id: 'nourl', baseUrl: null, entries: [NO_URL] })],
    });
    const model = screen.getByLabelText<HTMLSelectElement>('Model');
    expect([...model.querySelectorAll('optgroup')].map((group) => group.label)).toEqual([
      'nourl (no URL on this box)',
    ]);
    expect(model.value).toBe(NO_URL.id);
  });

  it("sends the picked entry with the kind's first template, and previews that", async () => {
    const onCreate = vi.fn().mockResolvedValue({});
    renderForm({ profiles: [DSH_PRODUCER, DSH_REVIEWER], onCreate });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: OPENROUTER_FLASH.id } });
    expect(
      await screen.findByText(`api:headless-dsh-producer:${OPENROUTER_FLASH.id}:medium`),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'cheap reviews' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        description: 'cheap reviews',
        type: 'model',
        profile: 'headless-dsh-producer',
        effort: 'medium',
        modelEntryId: OPENROUTER_FLASH.id,
      });
    });
  });

  it('says no model speaks a wire the harness drives, when that is why', () => {
    renderForm({
      profiles: [DSH_PRODUCER],
      providers: [provider({ id: 'oai', wire: 'responses', entries: [ON_RESPONSES_PROVIDER] })],
    });
    expect(
      screen.getByText(
        /No enabled model speaks a wire DeepSeek Harness drives \(Chat Completions\)/,
      ),
    ).toBeTruthy();
  });

  it('says where to add one when no entry is enabled', () => {
    renderForm({ profiles: [DSH_PRODUCER], providers: [] });
    expect(screen.getByText(/No enabled model on any provider/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add one on Providers.' }).getAttribute('href')).toBe(
      '/providers',
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add agent' }).disabled).toBe(
      true,
    );
  });

  it('keeps a legal effort across a harness change, and lands on the first entry', () => {
    renderForm({ profiles: [profile(), DSH_PRODUCER] });
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'xhigh' } });
    fireEvent.change(screen.getByLabelText('Harness'), { target: { value: 'dsh' } });
    expect(screen.getByLabelText<HTMLSelectElement>('Model').value).toBe(SPLASH_QWEN.id);
    // The first entry states no level, and dsh passes xhigh through.
    expect(screen.getByLabelText<HTMLSelectElement>('Effort').value).toBe('xhigh');
  });
});

function fallbackOptions(): string[] {
  return [...screen.getByLabelText<HTMLSelectElement>('Fall back to').options]
    .filter((option) => option.value !== '')
    .map((option) => option.textContent);
}
function chain(): string[] {
  const list = screen.queryByRole('list', { name: 'Fallback models, in order' });
  return list === null
    ? []
    : within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent);
}
function add(id: string): void {
  fireEvent.change(screen.getByLabelText('Fall back to'), { target: { value: id } });
}

describe('NewAgentForm — fall back to', () => {
  it('offers the picked model’s family on a wire the harness drives, not the model itself', () => {
    renderForm({ profiles: [DSH_PRODUCER], providers: FALLBACK_PROVIDERS });
    expect(screen.getByLabelText<HTMLSelectElement>('Model').value).toBe(SPLASH_QWEN.id);
    expect(fallbackOptions()).toEqual(['qwen3-8-flash', 'two-rung-model']);
    expect(
      screen.getByText(
        'Used, in order, when the model’s provider is rate-limited, down or failing. Stays in the model’s family.',
      ),
    ).toBeTruthy();
  });

  it('adds, reorders and removes links, and sends the chain in order', async () => {
    const onCreate = vi.fn<(input: NewAgentInput) => Promise<Agent>>();
    renderForm({ profiles: [DSH_PRODUCER], providers: FALLBACK_PROVIDERS, onCreate });
    add(OPENROUTER_TWO.id);
    add(OPENROUTER_FLASH.id);
    expect(chain()).toEqual(['1.openrouter · two-rung-model', '2.openrouter · qwen3-8-flash']);
    // What is in the chain is not offered again.
    expect(fallbackOptions()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Move openrouter · qwen3-8-flash up' }));
    expect(chain()).toEqual(['1.openrouter · qwen3-8-flash', '2.openrouter · two-rung-model']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove openrouter · two-rung-model' }));
    expect(chain()).toEqual(['1.openrouter · qwen3-8-flash']);
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        description: '',
        type: 'model',
        profile: 'headless-dsh-producer',
        effort: 'medium',
        modelEntryId: SPLASH_QWEN.id,
        fallbackEntryIds: [OPENROUTER_FLASH.id],
      });
    });
  });

  it('keeps the chain within a family, and resets it when the family changes', () => {
    renderForm({ profiles: [DSH_PRODUCER], providers: FALLBACK_PROVIDERS });
    add(OPENROUTER_TWO.id);
    add(OPENROUTER_FLASH.id);
    // Same family: the chain stays, less the model now picked.
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: OPENROUTER_FLASH.id } });
    expect(chain()).toEqual(['1.openrouter · two-rung-model']);
    // Another family: the chain is reset, and that family is offered.
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: DEEPSEEK_A.id } });
    expect(chain()).toEqual([]);
    expect(fallbackOptions()).toEqual(['ds-b']);
  });

  it('offers none for a model whose family is not stated, and says why', () => {
    renderForm({ profiles: [DSH_PRODUCER], providers: FALLBACK_PROVIDERS });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: NAMELESS.id } });
    expect(screen.getByLabelText<HTMLSelectElement>('Fall back to').disabled).toBe(true);
    expect(
      screen.getByText('The model’s family is not stated, so it cannot fail over.'),
    ).toBeTruthy();
  });

  it('has no chain for a harness that owns its model access', () => {
    renderForm({ profiles: [profile()], providers: FALLBACK_PROVIDERS });
    expect(screen.queryByLabelText('Fall back to')).toBeNull();
  });
});

describe('NewAgentForm — USD limit per run', () => {
  const LIMIT = 'USD limit per run';

  it('is not asked for when nothing the agent runs on is billed', () => {
    renderForm({ profiles: [DSH_PRODUCER] });
    // Splash takes no key: nothing is billed, so there is nothing to stop.
    expect(screen.queryByLabelText(LIMIT)).toBeNull();
    cleanup();
    renderForm({ profiles: [profile()] });
    expect(screen.queryByLabelText(LIMIT)).toBeNull();
  });

  it('is asked for when the model, or a model it falls back to, is on a keyed provider', () => {
    renderForm({ profiles: [DSH_PRODUCER] });
    add(OPENROUTER_FLASH.id);
    expect(screen.getByLabelText<HTMLInputElement>(LIMIT).value).toBe('');
    expect(screen.getByText(/Stops a run that spends past it/)).toBeTruthy();
    cleanup();
    renderForm({ profiles: [DSH_PRODUCER] });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: OPENROUTER_FLASH.id } });
    expect(screen.getByLabelText(LIMIT)).toBeTruthy();
  });

  it('sends the ceiling typed', async () => {
    const onCreate = vi.fn<(input: NewAgentInput) => Promise<Agent>>();
    renderForm({ profiles: [DSH_PRODUCER], onCreate });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: OPENROUTER_FLASH.id } });
    fireEvent.change(screen.getByLabelText(LIMIT), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({ modelEntryId: OPENROUTER_FLASH.id, maxBudgetUsd: 5 }),
      );
    });
  });

  it('is hidden and cleared when nothing billed is left', () => {
    renderForm({ profiles: [DSH_PRODUCER] });
    add(OPENROUTER_FLASH.id);
    fireEvent.change(screen.getByLabelText(LIMIT), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove openrouter · qwen3-8-flash' }));
    expect(screen.queryByLabelText(LIMIT)).toBeNull();
    add(OPENROUTER_FLASH.id);
    expect(screen.getByLabelText<HTMLInputElement>(LIMIT).value).toBe('');
  });

  it('asks for a positive number, and will not add the agent until it is one', () => {
    renderForm({ profiles: [DSH_PRODUCER] });
    add(OPENROUTER_FLASH.id);
    fireEvent.change(screen.getByLabelText(LIMIT), { target: { value: '-2' } });
    expect(screen.getByText('A positive number of USD, or empty for none.')).toBeTruthy();
    expect(screen.getByLabelText(LIMIT).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add agent' }).disabled).toBe(
      true,
    );
  });

  it("starts on the template's ceiling, and sends none when it is cleared", async () => {
    const onCreate = vi.fn<(input: NewAgentInput) => Promise<Agent>>();
    renderForm({ profiles: [{ ...DSH_PRODUCER, maxBudgetUsd: 3 }], onCreate });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: OPENROUTER_FLASH.id } });
    expect(screen.getByLabelText<HTMLInputElement>(LIMIT).value).toBe('3');
    fireEvent.change(screen.getByLabelText(LIMIT), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ maxBudgetUsd: null }));
    });
  });
});

// subscription-fallback D4, R3 — on a headless agent of a subscription harness, up to two other
// subscriptions to fall back to, each at an effort its harness takes.
describe('NewAgentForm — if the subscription runs out', () => {
  const SUBSCRIPTION_HARNESSES: HarnessCapabilitiesDto[] = [
    ...HARNESSES,
    {
      id: 'codex',
      displayName: 'Codex',
      modes: ['headless'],
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      authModes: ['subscription'],
      usdMetered: false,
      fast: true,
      routed: false,
      wires: [],
    },
    {
      id: 'grok',
      displayName: 'Grok',
      modes: ['headless'],
      efforts: ['low', 'medium', 'high', 'xhigh'],
      authModes: ['subscription'],
      usdMetered: false,
      fast: false,
      routed: false,
      wires: [],
    },
  ];
  const CLAUDE_HEADLESS = profile({
    id: 'headless-claude-sonnet-5-5',
    mode: 'headless',
    model: 'claude-sonnet-5-5',
    effort: 'high',
  });
  const CODEX = profile({
    id: 'headless-codex-gpt-6-1-sol',
    mode: 'headless',
    harness: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
  });
  const GROK = profile({
    id: 'headless-grok-4-6',
    mode: 'headless',
    harness: 'grok',
    model: 'grok-4.6',
    effort: 'high',
  });
  const subscriptionProfiles = [CLAUDE_HEADLESS, CODEX, GROK, DSH_PRODUCER];

  it('offers the other subscriptions, at most two, each with its own harness’s efforts', () => {
    renderForm({ profiles: subscriptionProfiles, harnesses: SUBSCRIPTION_HARNESSES });
    const add = screen.getByLabelText<HTMLSelectElement>('If the subscription runs out');
    expect([...add.options].map((o) => o.value)).toEqual([
      '',
      'headless-codex-gpt-6-1-sol',
      'headless-grok-4-6',
    ]);
    addFallback('headless-grok-4-6');
    const grokEffort = screen.getByLabelText<HTMLSelectElement>('Effort for Grok · grok-4.6');
    expect([...grokEffort.options].map((o) => o.value)).toEqual(['low', 'medium', 'high', 'xhigh']);
    addFallback('headless-codex-gpt-6-1-sol');
    expect(add.disabled).toBe(true);
    const order = within(screen.getByRole('list', { name: 'Subscription fallbacks, in order' }));
    expect(order.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('Grok · grok-4.6'),
      expect.stringContaining('Codex · gpt-6.1-sol'),
    ]);
  });

  it('previews the name with the chain and sends it in order', async () => {
    const onCreate = vi.fn().mockResolvedValue({});
    renderForm({ profiles: subscriptionProfiles, harnesses: SUBSCRIPTION_HARNESSES, onCreate });
    addFallback('headless-codex-gpt-6-1-sol');
    fireEvent.change(screen.getByLabelText('Effort for Codex · gpt-6.1-sol'), {
      target: { value: 'max' },
    });
    await waitFor(() => {
      expect(previewCalls().at(-1)?.get('subscriptionFallbacks')).toBe(
        JSON.stringify([{ profile: 'headless-codex-gpt-6-1-sol', effort: 'max' }]),
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        description: '',
        type: 'model',
        profile: 'headless-claude-sonnet-5-5',
        effort: 'high',
        subscriptionFallbacks: [{ profile: 'headless-codex-gpt-6-1-sol', effort: 'max' }],
      });
    });
  });

  it('offers fast for Codex, off until ticked, and sends it', async () => {
    const onCreate = vi.fn().mockResolvedValue({});
    renderForm({ profiles: subscriptionProfiles, harnesses: SUBSCRIPTION_HARNESSES, onCreate });
    expect(screen.queryByLabelText('Fast')).toBeNull();
    fireEvent.change(screen.getByLabelText('Harness'), { target: { value: 'codex' } });
    const fast = screen.getByLabelText<HTMLInputElement>('Fast');
    expect(fast.checked).toBe(false);
    fireEvent.click(fast);
    await waitFor(() => {
      expect(previewCalls().at(-1)?.get('fast')).toBe('true');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        description: '',
        type: 'model',
        profile: 'headless-codex-gpt-6-1-sol',
        effort: 'high',
        fast: true,
      });
    });
  });

  it('offers fast to a Claude agent that falls back to Codex, and drops it with the link', () => {
    renderForm({ profiles: subscriptionProfiles, harnesses: SUBSCRIPTION_HARNESSES });
    addFallback('headless-grok-4-6');
    expect(screen.queryByLabelText('Fast')).toBeNull();
    addFallback('headless-codex-gpt-6-1-sol');
    fireEvent.click(screen.getByLabelText('Fast'));
    expect(screen.getByText(/only when the run falls back to Codex/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Harness'), { target: { value: 'grok' } });
    fireEvent.change(screen.getByLabelText('Harness'), { target: { value: 'codex' } });
    expect(screen.getByLabelText<HTMLInputElement>('Fast')).toBeTruthy();
  });

  it('has no chain for a routed harness or a hosted session', () => {
    renderForm({ profiles: [DSH_PRODUCER, profile()], harnesses: SUBSCRIPTION_HARNESSES });
    expect(screen.queryByLabelText('If the subscription runs out')).toBeNull();
    fireEvent.change(screen.getByLabelText('Harness'), { target: { value: 'claude_code' } });
    expect(screen.queryByLabelText('If the subscription runs out')).toBeNull();
  });

  it('shows the server’s reason when it refuses the chain', async () => {
    const onCreate = vi.fn().mockRejectedValue(new Error('Fallback repeats claude_code'));
    renderForm({ profiles: subscriptionProfiles, harnesses: SUBSCRIPTION_HARNESSES, onCreate });
    addFallback('headless-grok-4-6');
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }));
    expect(await screen.findByText('Fallback repeats claude_code')).toBeTruthy();
  });
});
