// @vitest-environment jsdom

// Add provider / Edit provider (llm-provider-design D2, D15): the key variable a new provider
// implies, spelled live from its id; the form's own checks (id shape and taken, URL, headers)
// said under each field before anything is sent; the body posted; the api's 409 said under the
// id; an edit sending only what changed, and nothing when nothing did. A provider holds
// transport only (plan 5b.4): its headers, a list, and no request setting.

import type { Provider, ProviderKindInfo } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { keyLineOf, ProviderDialog } from './ProviderDialog';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function provider(over: Partial<Provider> & Pick<Provider, 'id'>): Provider {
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
    entries: [],
    ...over,
  };
}

const SPLASH = provider({ id: 'splash' });

// The kinds as `GET /api/providers/kinds` serves them: the dialog restates none of this.
const CHAT_ONLY = [{ wire: 'chat_completions' as const, settings: [] }];
const KINDS: ProviderKindInfo[] = [
  {
    kind: 'openai_compatible',
    displayName: 'OpenAI-compatible',
    defaultWire: 'chat_completions',
    presets: false,
    accountFields: [],
    formats: [
      { wire: 'chat_completions', settings: [] },
      { wire: 'responses', settings: [] },
      { wire: 'anthropic_messages', settings: [] },
    ],
    decisionWires: [],
  },
  {
    kind: 'openrouter',
    displayName: 'OpenRouter',
    defaultWire: 'chat_completions',
    presets: true,
    accountFields: [],
    formats: CHAT_ONLY,
    // Its entries' decision wire; never a provider's wire on this kind.
    decisionWires: ['system_one'],
  },
  {
    kind: 'alibaba',
    displayName: 'Alibaba Cloud Model Studio',
    defaultWire: 'chat_completions',
    presets: false,
    accountFields: ['workspace'],
    formats: CHAT_ONLY,
    decisionWires: [],
  },
];

function sent(index = 0): { url: string; method: string; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(index) as [string, RequestInit];
  return { url, method: init.method ?? 'GET', body: JSON.parse(init.body as string) };
}

function renderDialog(
  props: { provider?: Provider; providers?: Provider[]; kinds?: ProviderKindInfo[] } = {},
) {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <ProviderDialog
        open
        provider={props.provider}
        providers={props.providers ?? [SPLASH]}
        kinds={props.kinds ?? KINDS}
        onClose={onClose}
        onSaved={onSaved}
      />
    </BrowserApiProvider>,
  );
  return { onSaved, onClose };
}

describe('keyLineOf', () => {
  it('names the key variable from the id, upper-cased', () => {
    expect(keyLineOf('my_box', true)).toContain('ROGO_PROVIDER_MY_BOX_KEY');
    expect(keyLineOf('my_box', false)).toContain('No key is sent');
    expect(keyLineOf('  ', true)).toContain('ROGO_PROVIDER_<ID>_KEY');
  });
});

describe('ProviderDialog — add', () => {
  it('spells the key variable as the id is typed', async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(screen.getByText(/ROGO_PROVIDER_<ID>_KEY/)).toBeTruthy();
    await user.type(screen.getByLabelText('Id'), 'vllm_box');
    expect(
      screen.getByText(/No key is sent\. A key would be ROGO_PROVIDER_VLLM_BOX_KEY/),
    ).toBeTruthy();
    await user.click(screen.getByLabelText('Takes a key'));
    expect(
      screen.getByText(/Rogo sends ROGO_PROVIDER_VLLM_BOX_KEY from this box’s env/),
    ).toBeTruthy();
  });

  it('says what is wrong under each field, and sends nothing', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText('Id'), 'Splash-2');
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    await user.type(screen.getByLabelText('Header 1 name'), 'Authorization');
    await user.type(screen.getByLabelText('Header 1 value'), 'Bearer x');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(screen.getByText('Lowercase letters, digits and underscores only.')).toBeTruthy();
    expect(screen.getByText('Give the URL its API is served at.')).toBeTruthy();
    expect(screen.getByText(/'Authorization' carries the provider's key/)).toBeTruthy();
    expect(screen.getByLabelText('Id').getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an id another provider has before sending', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText('Id'), 'splash');
    await user.type(screen.getByLabelText('URL'), 'http://other.test/v1');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(screen.getByText('A provider has this id.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the provider, headers included, and hands back what the api made', async () => {
    const user = userEvent.setup();
    const made = provider({ id: 'openrouter_eu', kind: 'openrouter', keyed: true });
    fetchMock.mockResolvedValue(Response.json({ data: made }, { status: 201 }));
    const { onSaved } = renderDialog();
    await user.type(screen.getByLabelText('Id'), 'openrouter_eu');
    await user.selectOptions(screen.getByLabelText('Kind'), 'openrouter');
    await user.type(screen.getByLabelText('URL'), 'https://openrouter.test/api/v1');
    await user.click(screen.getByLabelText('Takes a key'));
    // Transport only: the request settings are a model's, on its entry.
    expect(screen.queryByRole('group', { name: 'Settings' })).toBeNull();
    expect(screen.queryByLabelText('temperature')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    await user.type(screen.getByLabelText('Header 1 name'), 'X-Title');
    await user.type(screen.getByLabelText('Header 1 value'), 'Rogo');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(made, true);
    });
    expect(sent()).toEqual({
      url: 'https://api.test/api/providers',
      method: 'POST',
      body: {
        id: 'openrouter_eu',
        kind: 'openrouter',
        baseUrl: 'https://openrouter.test/api/v1',
        wire: 'chat_completions',
        keyed: true,
        settings: { headers: { 'X-Title': 'Rogo' } },
      },
    });
  });

  it('asks for both halves of a header, and each name once', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText('Id'), 'vllm');
    await user.type(screen.getByLabelText('URL'), 'http://vllm.test/v1');
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    await user.type(screen.getByLabelText('Header 1 name'), 'X-Title');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(screen.getByText("Give 'X-Title' a value, or remove its row.")).toBeTruthy();

    await user.type(screen.getByLabelText('Header 1 value'), 'Rogo');
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    await user.type(screen.getByLabelText('Header 2 name'), 'x-title');
    await user.type(screen.getByLabelText('Header 2 value'), 'Other');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(screen.getByText("'x-title' is listed twice.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // A wire is a shape, never a vendor (D6); Chat Completions unless picked otherwise.
  it('sends the wire picked, Chat Completions by default', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: SPLASH }, { status: 201 }));
    renderDialog();
    expect(screen.getByLabelText<HTMLSelectElement>('Wire').value).toBe('chat_completions');
    expect(
      [...screen.getByLabelText<HTMLSelectElement>('Wire').options].map((o) => o.textContent),
    ).toEqual(['Chat Completions', 'Responses', 'Anthropic Messages']);
    await user.type(screen.getByLabelText('Id'), 'oai_box');
    await user.type(screen.getByLabelText('URL'), 'http://oai.test/v1');
    await user.selectOptions(screen.getByLabelText('Wire'), 'responses');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(sent().body).toMatchObject({ id: 'oai_box', wire: 'responses' });
  });

  // OpenRouter's decision wire (System One, jev-openrouter-and-fallback 1.4) is its entries',
  // never its providers': the kind's fixture carries it, and it is not offered here.
  it('offers only the wires the picked kind has built', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.selectOptions(screen.getByLabelText('Kind'), 'openrouter');
    expect(
      [...screen.getByLabelText<HTMLSelectElement>('Wire').options].map((o) => o.textContent),
    ).toEqual(['Chat Completions']);
  });

  // _plans/jev/jev-pilots-implementation.md 2.1: a decision model's kind builds no format; its
  // default wire is its one wire, and no other kind is offered it.
  it("offers a kind's default wire when it builds no format (TypeSafe: System One)", async () => {
    const user = userEvent.setup();
    renderDialog({
      kinds: [
        ...KINDS,
        {
          kind: 'typesafe',
          displayName: 'TypeSafe',
          defaultWire: 'system_one',
          presets: false,
          accountFields: [],
          formats: [],
          decisionWires: ['system_one'],
        },
      ],
    });
    const wires = () =>
      [...screen.getByLabelText<HTMLSelectElement>('Wire').options].map((o) => o.textContent);
    await user.selectOptions(screen.getByLabelText('Kind'), 'typesafe');
    expect(wires()).toEqual(['System One']);
    expect(screen.getByLabelText<HTMLSelectElement>('Wire').value).toBe('system_one');
    await user.selectOptions(screen.getByLabelText('Kind'), 'openai_compatible');
    expect(wires()).toEqual(['Chat Completions', 'Responses', 'Anthropic Messages']);
  });

  // Before the api has served the kinds, nothing narrows the wires.
  it('offers every wire while the kinds are unknown, Chat Completions picked', () => {
    renderDialog({ kinds: [] });
    expect(screen.getByLabelText<HTMLSelectElement>('Kind').options).toHaveLength(0);
    const wire = screen.getByLabelText<HTMLSelectElement>('Wire');
    expect([...wire.options].map((o) => o.textContent)).toEqual([
      'Chat Completions',
      'Responses',
      'Anthropic Messages',
      'System One',
    ]);
    expect(wire.value).toBe('chat_completions');
  });

  // Alibaba Cloud Model Studio: the workspace is an account setting; the region is the URL.
  it('asks an Alibaba provider for its workspace, and sends it as its account', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: SPLASH }, { status: 201 }));
    renderDialog();
    expect(screen.queryByLabelText('Workspace')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Kind'), 'alibaba');
    expect(screen.getByText(/workspace id, sent with every request/)).toBeTruthy();
    await user.type(screen.getByLabelText('Id'), 'model_studio');
    await user.type(
      screen.getByLabelText('URL'),
      'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    );
    await user.type(screen.getByLabelText('Workspace'), 'ws-123');
    await user.click(screen.getByLabelText('Takes a key'));
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(sent().body).toMatchObject({
      id: 'model_studio',
      kind: 'alibaba',
      account: { workspace: 'ws-123' },
    });
  });

  // The kinds' facts are the api's: the list, the names, the default wire and the account
  // fields all follow what it serves, whatever the kind is called.
  it('follows the served kinds: their names, default wires and account fields', async () => {
    const user = userEvent.setup();
    renderDialog({
      kinds: [
        {
          kind: 'openrouter',
          displayName: 'Served name for OpenRouter',
          defaultWire: 'responses',
          presets: true,
          accountFields: ['workspace'],
          formats: [{ wire: 'responses', settings: [] }],
          decisionWires: ['system_one'],
        },
        {
          kind: 'openai_compatible',
          displayName: 'Plain',
          defaultWire: 'chat_completions',
          presets: false,
          accountFields: [],
          formats: CHAT_ONLY,
          decisionWires: [],
        },
      ],
    });
    const kind = screen.getByLabelText<HTMLSelectElement>('Kind');
    expect([...kind.options].map((o) => o.textContent)).toEqual([
      'Served name for OpenRouter',
      'Plain',
    ]);
    expect(kind.value).toBe('openrouter');
    expect(screen.getByLabelText<HTMLSelectElement>('Wire').value).toBe('responses');
    expect(screen.getByLabelText('Workspace')).toBeTruthy();
    await user.selectOptions(kind, 'openai_compatible');
    expect(screen.getByLabelText<HTMLSelectElement>('Wire').value).toBe('chat_completions');
    expect(screen.queryByLabelText('Workspace')).toBeNull();
  });

  it('sends no account for a kind that takes none, whatever was typed before', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: SPLASH }, { status: 201 }));
    renderDialog();
    await user.selectOptions(screen.getByLabelText('Kind'), 'alibaba');
    await user.type(screen.getByLabelText('Workspace'), 'ws-123');
    await user.selectOptions(screen.getByLabelText('Kind'), 'openai_compatible');
    expect(screen.queryByLabelText('Workspace')).toBeNull();
    await user.type(screen.getByLabelText('Id'), 'vllm');
    await user.type(screen.getByLabelText('URL'), 'http://vllm.test/v1');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(sent().body).not.toHaveProperty('account');
  });

  it("says the api's 409 under the id", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      Response.json({ error: { code: 'CONFLICT', message: 'taken' } }, { status: 409 }),
    );
    const { onSaved } = renderDialog();
    await user.type(screen.getByLabelText('Id'), 'local_vllm');
    await user.type(screen.getByLabelText('URL'), 'http://vllm.test/v1');
    await user.click(screen.getByRole('button', { name: 'Add provider' }));
    expect(await screen.findByText('A provider has this id.')).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('ProviderDialog — edit', () => {
  const OPENROUTER = provider({
    id: 'openrouter',
    kind: 'openrouter',
    baseUrl: 'https://openrouter.test/api/v1',
    keyed: true,
    keySet: true,
    settings: { headers: { 'X-Title': 'Rogo' } },
  });

  it('shows id, kind, wire and key as text, and offers no field for them', () => {
    renderDialog({ provider: OPENROUTER, providers: [OPENROUTER] });
    expect(screen.queryByLabelText('Id')).toBeNull();
    expect(screen.queryByLabelText('Kind')).toBeNull();
    expect(screen.queryByLabelText('Wire')).toBeNull();
    expect(screen.getByText('Chat Completions')).toBeTruthy();
    expect(screen.queryByLabelText('Takes a key')).toBeNull();
    expect(screen.getByText('ROGO_PROVIDER_OPENROUTER_KEY')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Header 1 name').value).toBe('X-Title');
    expect(screen.getByLabelText<HTMLInputElement>('Header 1 value').value).toBe('Rogo');
  });

  it('sends every header when one changed, and none once the last is removed', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: OPENROUTER }));
    renderDialog({ provider: OPENROUTER, providers: [OPENROUTER] });
    await user.click(screen.getByRole('button', { name: 'Add header' }));
    await user.type(screen.getByLabelText('Header 2 name'), 'HTTP-Referer');
    await user.type(screen.getByLabelText('Header 2 value'), 'https://rogo.test');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(sent(0).body).toEqual({
      settings: { headers: { 'X-Title': 'Rogo', 'HTTP-Referer': 'https://rogo.test' } },
    });

    await user.click(screen.getByRole('button', { name: 'Remove header 2' }));
    await user.click(screen.getByRole('button', { name: 'Remove header 1' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(sent(1).body).toEqual({ settings: {} });
  });

  it('sends only the URL when only the URL changed', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(Response.json({ data: OPENROUTER }));
    const { onSaved } = renderDialog({ provider: OPENROUTER, providers: [OPENROUTER] });
    const url = screen.getByLabelText('URL');
    await user.clear(url);
    await user.type(url, 'https://eu.openrouter.test/api/v1');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalled();
    });
    expect(sent()).toEqual({
      url: 'https://api.test/api/providers/openrouter',
      method: 'PATCH',
      body: { baseUrl: 'https://eu.openrouter.test/api/v1' },
    });
  });

  it('never clears a URL', async () => {
    const user = userEvent.setup();
    renderDialog({ provider: OPENROUTER, providers: [OPENROUTER] });
    await user.clear(screen.getByLabelText('URL'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('A URL is changed, never cleared.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('closes without a request when nothing changed', async () => {
    const user = userEvent.setup();
    const { onClose, onSaved } = renderDialog({ provider: OPENROUTER, providers: [OPENROUTER] });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClose).toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('an Alibaba provider', () => {
    const STUDIO = provider({
      id: 'model_studio',
      kind: 'alibaba',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      keyed: true,
      keySet: true,
      account: { workspace: 'ws-123' },
    });

    it('edits the workspace, and sends the account only when it changed', async () => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(Response.json({ data: STUDIO }));
      const { onSaved } = renderDialog({ provider: STUDIO, providers: [STUDIO] });
      expect(screen.getByText('Alibaba Cloud Model Studio')).toBeTruthy();
      const workspace = screen.getByLabelText<HTMLInputElement>('Workspace');
      expect(workspace.value).toBe('ws-123');
      await user.clear(workspace);
      await user.type(workspace, 'ws-456');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(onSaved).toHaveBeenCalled();
      });
      expect(sent().body).toEqual({ account: { workspace: 'ws-456' } });
    });

    it('clears the workspace with an empty account', async () => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(Response.json({ data: STUDIO }));
      renderDialog({ provider: STUDIO, providers: [STUDIO] });
      await user.clear(screen.getByLabelText('Workspace'));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });
      expect(sent().body).toEqual({ account: {} });
    });

    it("says the api's refusal of the account under the workspace", async () => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(
        Response.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Validation failed',
              details: [{ path: ['account', 'workspace'], message: 'Not a workspace id.' }],
            },
          },
          { status: 400 },
        ),
      );
      renderDialog({ provider: STUDIO, providers: [STUDIO] });
      await user.type(screen.getByLabelText('Workspace'), '!');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText('Not a workspace id.')).toBeTruthy();
    });
  });
});
