// Providers and model entries edited through the api (_plans/llm-provider-design/design.md, D2,
// D3, D15; implementation plan 1b.2): list, create, edit, disable, "fetch models", history, and
// the edits D15 refuses. The rows are the ones the registry routes through, so a disable here
// is a run refused there.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { providerKind } from '../../src/models/core/domain/providers/kinds.js';
import type { ProviderKind } from '../../src/models/core/domain/providers/provider.js';
import { registerProviderDiscovery } from '../../src/models/core/ports/ProviderDiscovery.port.js';
import { getProviderRegistry } from '../../src/models/core/ports/ProviderRegistry.port.js';
import { HttpProviderDiscovery } from '../../src/models/infrastructure/HttpProviderDiscovery.js';
import {
  type FakeProviderRegistry,
  fakeProvider,
} from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

const SPLASH = { id: 'splash', kind: 'openai_compatible', baseUrl: 'https://splash.test/v1' };
const OPENROUTER = {
  id: 'openrouter',
  kind: 'openrouter',
  baseUrl: 'https://openrouter.test/api/v1/',
  keyed: true,
};
const QWEN = { servedName: 'incoai/Qwen3.8-27B-Splash', label: 'Qwen 27B', family: 'qwen' };
const QWEN_KEY = 'splash/incoai/Qwen3.8-27B-Splash';

interface EntryBody {
  id: string;
  label: string;
  family: string | null;
  disabled: boolean;
  agentCount: number;
}

interface ChangeBody {
  eventType: string;
  userId: string | null;
  data: { providerId: string; entryId?: string; before: unknown; after: unknown };
}

// A dsh headless agent at high effort; on `entryId` when given.
function agentOn(model: string, entryId: string | null = null) {
  return getAgentService().create({
    type: 'model',
    harness: 'dsh',
    model,
    mode: 'headless',
    effort: 'high',
    ...(entryId !== null && { modelEntryId: entryId }),
  });
}

interface Call {
  url: string;
  authorization: string | null;
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

// A provider's `/models` answer, and every call made to it.
function stubFetch(answer: () => Promise<Response>): { calls: Call[]; fetch: typeof fetch } {
  const calls: Call[] = [];
  const fetchStub: typeof fetch = (input, init) => {
    const url = urlOf(input);
    calls.push({ url, authorization: new Headers(init?.headers).get('authorization') });
    return answer();
  };
  return { calls, fetch: fetchStub };
}

const LISTED = {
  data: [
    ...Array.from({ length: 60 }, (_, i) => ({
      id: `vendor/model-${String(i)}`,
      name: `Model ${String(i)}`,
      context_length: 1000 + i,
    })),
    { id: 'qwen/qwen3.8-27b', name: 'Qwen: Qwen3.8 27B', top_provider: { context_length: 2048 } },
    { name: 'no id, not a model' },
  ],
};

function listing(): Promise<Response> {
  return Promise.resolve(Response.json(LISTED));
}

// Discovery with both providers' keys set on this "box".
function discoverWith(fetchStub: typeof fetch): void {
  registerProviderDiscovery(
    new HttpProviderDiscovery({
      env: { ROGO_PROVIDER_OPENROUTER_KEY: 'sk-or', ROGO_PROVIDER_SPLASH_KEY: 'sk-splash' },
      fetch: fetchStub,
    }),
  );
}

describe('/api/providers', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  const api = () => request(harness.app);

  async function createProvider(body: object = SPLASH) {
    const res = await api().post('/api/providers').set(auth).send(body);
    expect(res.status).toBe(201);
    return res.body.data as { id: string };
  }

  async function createEntry(providerId = 'splash', body: object = QWEN): Promise<EntryBody> {
    const res = await api().post(`/api/providers/${providerId}/entries`).set(auth).send(body);
    expect(res.status).toBe(201);
    return res.body.data as EntryBody;
  }

  async function history(providerId = 'splash'): Promise<ChangeBody[]> {
    const res = await api().get(`/api/providers/${providerId}/history`).set(auth);
    expect(res.status).toBe(200);
    return res.body.data as ChangeBody[];
  }

  describe('list and create', () => {
    it('lists providers by id with their entries by label, the key named and never sent', async () => {
      registerProviderDiscovery(
        new HttpProviderDiscovery({ env: { ROGO_PROVIDER_OPENROUTER_KEY: 'sk-secret' } }),
      );
      await createProvider(SPLASH);
      await createProvider(OPENROUTER);
      await createEntry('splash', { servedName: 'b-model', label: 'Zeta' });
      await createEntry('splash', { servedName: 'a-model', label: 'Alpha' });

      const res = await api().get('/api/providers').set(auth);
      expect(res.status).toBe(200);
      const [openrouter, splash] = res.body.data as {
        id: string;
        keyed: boolean;
        keySet: boolean;
        keyEnv: string;
        baseUrl: string;
        entries: EntryBody[];
      }[];
      expect(openrouter).toMatchObject({
        id: 'openrouter',
        keyed: true,
        keySet: true,
        keyEnv: 'ROGO_PROVIDER_OPENROUTER_KEY',
        baseUrl: 'https://openrouter.test/api/v1/',
      });
      expect(splash).toMatchObject({ id: 'splash', keyed: false, keySet: false, disabled: false });
      expect(splash?.entries.map((e) => e.label)).toEqual(['Alpha', 'Zeta']);
      expect(splash?.entries[0]).toMatchObject({ family: null, agentCount: 0, settings: {} });
      expect(JSON.stringify(res.body)).not.toContain('sk-secret');
    });

    it('records the creation with who made it', async () => {
      await createProvider({ ...SPLASH, settings: { headers: { 'X-Title': 'rogo' } } });
      expect(await history()).toEqual([
        expect.objectContaining({
          eventType: 'provider.created',
          userId: 'tester',
          data: {
            providerId: 'splash',
            before: null,
            after: {
              kind: 'openai_compatible',
              baseUrl: 'https://splash.test/v1',
              wire: 'chat_completions',
              keyed: false,
              account: {},
              settings: { headers: { 'X-Title': 'rogo' } },
            },
          },
        }),
      ]);
    });

    it('speaks Chat Completions unless created with another wire', async () => {
      const splash = await createProvider(SPLASH);
      const responses = await createProvider({
        ...SPLASH,
        id: 'splash_responses',
        wire: 'responses',
      });
      expect(splash).toMatchObject({ wire: 'chat_completions' });
      expect(responses).toMatchObject({ wire: 'responses' });
      const bad = await api()
        .post('/api/providers')
        .set(auth)
        .send({ ...SPLASH, id: 'other', wire: 'websocket' });
      expect(bad.status).toBe(400);
    });

    it('refuses a second provider with the same id', async () => {
      await createProvider();
      const res = await api().post('/api/providers').set(auth).send(SPLASH);
      expect(res.status).toBe(409);
      expect(res.body.error.message).toContain("'splash' already exists");
    });

    it.each([
      ['an id an env file cannot spell', { ...SPLASH, id: 'Splash-1' }],
      ['an unknown kind', { ...SPLASH, kind: 'vertex' }],
      ['a URL that is not http(s)', { ...SPLASH, baseUrl: 'ml01:11434' }],
      ['no URL', { id: 'splash', kind: 'openai_compatible' }],
      [
        "request settings, which are the entry's (plan 5b.4)",
        { ...SPLASH, settings: { body: { temperature: 0.2 } } },
      ],
      [
        'a header carrying a credential',
        { ...SPLASH, settings: { headers: { Authorization: 'Bearer x' } } },
      ],
    ])('refuses %s', async (_what, body) => {
      const res = await api().post('/api/providers').set(auth).send(body);
      expect(res.status).toBe(400);
    });
  });

  describe('editing a provider', () => {
    it('changes URL, settings and disabled, one recorded change each, newest first', async () => {
      await createProvider();
      const res = await api()
        .patch('/api/providers/splash')
        .set(auth)
        .send({
          baseUrl: 'https://splash2.test/v1',
          settings: { headers: { 'x-team': 'rogo' } },
          disabled: true,
        });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        baseUrl: 'https://splash2.test/v1',
        settings: { headers: { 'x-team': 'rogo' } },
        disabled: true,
      });
      const changes = await history();
      expect(changes.map((c) => c.eventType).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'provider.created',
        'provider.disabled',
        'provider.settings_changed',
        'provider.url_changed',
      ]);
      expect(changes.at(-1)?.eventType).toBe('provider.created');
      expect(changes.find((c) => c.eventType === 'provider.url_changed')?.data).toEqual({
        providerId: 'splash',
        before: 'https://splash.test/v1',
        after: 'https://splash2.test/v1',
      });
    });

    it('records nothing for an edit that moves nothing, and enabling again is its own change', async () => {
      await createProvider();
      await api().patch('/api/providers/splash').set(auth).send({ baseUrl: SPLASH.baseUrl });
      expect(await history()).toHaveLength(1);
      await api().patch('/api/providers/splash').set(auth).send({ disabled: true });
      await api().patch('/api/providers/splash').set(auth).send({ disabled: false });
      expect((await history()).slice(0, 2).map((c) => c.eventType)).toEqual([
        'provider.enabled',
        'provider.disabled',
      ]);
    });

    it.each([
      ['its kind', { kind: 'openrouter' }],
      ['whether it is keyed', { keyed: true }],
      ['its wire', { wire: 'responses' }],
      ['its id', { id: 'other' }],
      ['an empty URL', { baseUrl: '' }],
      ['no URL', { baseUrl: null }],
    ])('refuses to change %s', async (_what, body) => {
      await createProvider();
      const res = await api().patch('/api/providers/splash').set(auth).send(body);
      expect(res.status).toBe(400);
    });

    it('answers 404 for a provider that does not exist', async () => {
      const patch = await api().patch('/api/providers/nope').set(auth).send({ disabled: true });
      expect(patch.status).toBe(404);
      const changes = await api().get('/api/providers/nope/history').set(auth);
      expect(changes.status).toBe(404);
    });

    it('keeps at most 50 changes in the history', async () => {
      await createProvider();
      for (let i = 0; i < 51; i += 1) {
        await api()
          .patch('/api/providers/splash')
          .set(auth)
          .send({ disabled: i % 2 === 0 });
      }
      const changes = await history();
      expect(changes).toHaveLength(50);
      // The 51st toggle (i = 50) disabled it.
      expect(changes[0]?.eventType).toBe('provider.disabled');
    });
  });

  describe('account settings', () => {
    const DASHSCOPE = {
      id: 'dashscope',
      kind: 'alibaba',
      baseUrl: 'https://dashscope-intl.test/compatible-mode/v1',
      keyed: true,
    };

    it('creates an Alibaba provider with a workspace and records it', async () => {
      const created = await createProvider({ ...DASHSCOPE, account: { workspace: 'ws-1' } });
      expect(created).toMatchObject({ kind: 'alibaba', account: { workspace: 'ws-1' } });
      const [first] = await history('dashscope');
      expect(first?.data.after).toMatchObject({ account: { workspace: 'ws-1' } });
    });

    it('refuses an account field the kind does not take, naming the field and the kind', async () => {
      const created = await api()
        .post('/api/providers')
        .set(auth)
        .send({ ...OPENROUTER, account: { workspace: 'ws-1' } });
      expect(created.status).toBe(400);
      expect(created.body.error.message).toContain("'workspace'");
      expect(created.body.error.message).toContain("'openrouter'");

      await createProvider(OPENROUTER);
      const patched = await api()
        .patch('/api/providers/openrouter')
        .set(auth)
        .send({ account: { workspace: 'ws-1' } });
      expect(patched.status).toBe(400);
      expect(await history('openrouter')).toHaveLength(1);
    });

    it('refuses an account field no kind has', async () => {
      const res = await api()
        .post('/api/providers')
        .set(auth)
        .send({ ...DASHSCOPE, account: { region: 'cn-beijing' } });
      expect(res.status).toBe(400);
    });

    it('changes the account, records it once, and the next route sends the workspace', async () => {
      await createProvider(DASHSCOPE);
      await createEntry('dashscope', { servedName: 'qwen3-max', label: 'Qwen3 Max' });
      const registry = getProviderRegistry();
      expect((await registry.route('dashscope/qwen3-max')).headers).toEqual({});

      const res = await api()
        .patch('/api/providers/dashscope')
        .set(auth)
        .send({ account: { workspace: 'ws-2' } });
      expect(res.status).toBe(200);
      expect(res.body.data.account).toEqual({ workspace: 'ws-2' });
      expect((await registry.route('dashscope/qwen3-max')).headers).toEqual({
        'X-DashScope-WorkSpace': 'ws-2',
      });

      await api()
        .patch('/api/providers/dashscope')
        .set(auth)
        .send({ account: { workspace: 'ws-2' } });
      const changes = await history('dashscope');
      expect(changes.filter((c) => c.eventType === 'provider.account_changed')).toEqual([
        expect.objectContaining({
          data: { providerId: 'dashscope', before: {}, after: { workspace: 'ws-2' } },
        }),
      ]);
    });
  });

  describe('model entries', () => {
    it('creates an entry and records it against its provider', async () => {
      await createProvider();
      const entry = await createEntry();
      expect(entry).toMatchObject({ ...QWEN, contextWindow: null, disabled: false, agentCount: 0 });
      const [created] = await history();
      expect(created).toMatchObject({
        eventType: 'model_entry.created',
        data: { providerId: 'splash', entryId: entry.id, before: null },
      });
    });

    it('refuses a second entry for the same served name, and an entry on no provider', async () => {
      await createProvider();
      await createEntry();
      const twin = await api().post('/api/providers/splash/entries').set(auth).send(QWEN);
      expect(twin.status).toBe(409);
      const orphan = await api().post('/api/providers/nope/entries').set(auth).send(QWEN);
      expect(orphan.status).toBe(404);
    });

    it('refuses to change an entry’s provider, served name or wire', async () => {
      await createProvider();
      const entry = await createEntry();
      for (const body of [
        { servedName: 'other' },
        { providerId: 'openrouter' },
        { wire: 'responses' },
      ]) {
        const res = await api().patch(`/api/model-entries/${entry.id}`).set(auth).send(body);
        expect(res.status).toBe(400);
      }
    });

    it('answers 404 for an entry that does not exist', async () => {
      const res = await api()
        .patch('/api/model-entries/00000000-0000-4000-8000-00000000ffff')
        .set(auth)
        .send({ label: 'x' });
      expect(res.status).toBe(404);
    });

    it('relabels an entry, window and settings too, each change recorded', async () => {
      await createProvider();
      const entry = await createEntry();
      await agentOn(QWEN_KEY, entry.id);
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ label: 'Qwen 3.8', contextWindow: 249_849, settings: { body: { top_p: 0.9 } } });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        label: 'Qwen 3.8',
        contextWindow: 249_849,
        agentCount: 1,
      });
      const types = (await history()).map((c) => c.eventType);
      expect(types).toEqual(
        expect.arrayContaining([
          'model_entry.label_changed',
          'model_entry.window_changed',
          'model_entry.settings_changed',
        ]),
      );
    });

    it('refuses a relabel that would give two agents one name, naming both', async () => {
      await createProvider();
      const entry = await createEntry();
      const onEntry = await agentOn(QWEN_KEY, entry.id);
      // Named `dsh-headless-splash-other-model-high`, from its id: no entry describes it.
      const twin = await agentOn('splash/other-model');
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ label: 'Other Model' });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toContain('dsh-headless-splash-other-model-high');
      expect(res.body.error.message).toContain(onEntry.id);
      expect(res.body.error.message).toContain(twin.id);
      expect((await history()).map((c) => c.eventType)).not.toContain('model_entry.label_changed');
    });

    it('stores levels lowest rung first, each once, and takes the provider’s wire by default', async () => {
      await createProvider();
      const entry = await createEntry('splash', {
        ...QWEN,
        levels: ['max', 'low', 'none', 'low'],
      });
      expect(entry).toMatchObject({ levels: ['none', 'low', 'max'], wire: null });
      const responses = await createEntry('splash', {
        servedName: 'other',
        label: 'Other',
        wire: 'responses',
      });
      expect(responses).toMatchObject({ levels: [], wire: 'responses' });
      const listed = await api().get('/api/providers').set(auth);
      expect(listed.body.data[0].entries).toEqual([
        expect.objectContaining({ label: 'Other', levels: [], wire: 'responses' }),
        expect.objectContaining({ label: 'Qwen 27B', levels: ['none', 'low', 'max'], wire: null }),
      ]);
      const bad = await api()
        .post('/api/providers/splash/entries')
        .set(auth)
        .send({ servedName: 'x', label: 'X', levels: ['turbo'] });
      expect(bad.status).toBe(400);
    });

    it('changes levels and records the move as arrays', async () => {
      await createProvider();
      const entry = await createEntry('splash', { ...QWEN, levels: ['low', 'high'] });
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ levels: ['xhigh', 'medium', 'low', 'high'] });
      expect(res.status).toBe(200);
      expect(res.body.data.levels).toEqual(['low', 'medium', 'high', 'xhigh']);
      const [changed] = await history();
      expect(changed).toMatchObject({
        eventType: 'model_entry.levels_changed',
        data: {
          entryId: entry.id,
          before: ['low', 'high'],
          after: ['low', 'medium', 'high', 'xhigh'],
        },
      });
      // The same levels in another order are no change.
      await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ levels: ['high', 'xhigh', 'low', 'medium'] });
      expect((await history())[0]?.eventType).toBe('model_entry.levels_changed');
      expect(await history()).toHaveLength(3);
    });

    it('keeps a level while an agent on the entry runs at it, naming both', async () => {
      await createProvider();
      const entry = await createEntry('splash', { ...QWEN, levels: ['low', 'medium', 'high'] });
      // At effort `high`.
      const agent = await agentOn(QWEN_KEY, entry.id);

      const refused = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ levels: ['low', 'medium'] });
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain("'high'");
      expect(refused.body.error.message).toContain(agent.id);
      expect(refused.body.error.message).toContain('not removed while an agent uses it');

      // A level nobody runs at goes, and one is added.
      const allowed = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ levels: ['medium', 'high', 'max'] });
      expect(allowed.status).toBe(200);
      expect(allowed.body.data.levels).toEqual(['medium', 'high', 'max']);
    });

    it('treats no levels as every rung: stating some must keep the ones agents run at', async () => {
      await createProvider();
      const entry = await createEntry();
      await agentOn(QWEN_KEY, entry.id);
      const refused = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ levels: ['low'] });
      expect(refused.status).toBe(409);
      const kept = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ levels: ['low', 'high'] });
      expect(kept.status).toBe(200);
    });

    it('fixes the family once an agent runs the entry, and not before', async () => {
      await createProvider();
      const used = await createEntry();
      const unused = await createEntry('splash', { servedName: 'spare', label: 'Spare' });
      await agentOn(QWEN_KEY, used.id);

      const refused = await api()
        .patch(`/api/model-entries/${used.id}`)
        .set(auth)
        .send({ family: 'llama' });
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain('a new entry');

      // Saying the family it already has is no change, so it is not refused.
      const same = await api()
        .patch(`/api/model-entries/${used.id}`)
        .set(auth)
        .send({ family: 'qwen', label: 'Qwen' });
      expect(same.status).toBe(200);

      const free = await api()
        .patch(`/api/model-entries/${unused.id}`)
        .set(auth)
        .send({ family: 'llama' });
      expect(free.status).toBe(200);
      expect(free.body.data.family).toBe('llama');
    });

    it('refuses a run on a disabled entry or provider at once, and routes again once enabled', async () => {
      await createProvider();
      const entry = await createEntry();
      const registry = getProviderRegistry();
      expect((await registry.route(QWEN_KEY)).baseURL).toBe('https://splash.test/v1');

      await api().patch(`/api/model-entries/${entry.id}`).set(auth).send({ disabled: true });
      await expect(registry.route(QWEN_KEY)).rejects.toThrow(/is disabled/);
      await api().patch(`/api/model-entries/${entry.id}`).set(auth).send({ disabled: false });
      expect((await registry.route(QWEN_KEY)).entry?.id).toBe(entry.id);

      await api().patch('/api/providers/splash').set(auth).send({ disabled: true });
      await expect(registry.route(QWEN_KEY)).rejects.toThrow(/provider 'splash' is disabled/);
      const types = (await history()).map((c) => c.eventType);
      expect(types).toEqual(
        expect.arrayContaining([
          'model_entry.disabled',
          'model_entry.enabled',
          'provider.disabled',
        ]),
      );
    });
  });

  // Plan 5b: an entry's settings are its kind's declared ones for its format,
  // narrowed by what the provider publishes the model takes.
  describe('request formats (plan 6)', () => {
    it('refuses a provider or an entry on a format its kind has not built', async () => {
      const provider = await api()
        .post('/api/providers')
        .set(auth)
        .send({ ...OPENROUTER, wire: 'responses' });
      expect(provider.status).toBe(400);
      expect(provider.body.error.message).toContain(
        "provider kind 'openrouter' has no such format built. It speaks: chat_completions",
      );
      await createProvider(OPENROUTER);
      const entry = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ ...QWEN, servedName: 'o/m', wire: 'anthropic_messages' });
      expect(entry.status).toBe(400);
      expect(entry.body.error.message).toContain("cannot speak 'anthropic_messages'");
    });

    it('takes on Anthropic Messages only the levels it can say, and no x-api-key header', async () => {
      await createProvider({
        ...SPLASH,
        id: 'splash_messages',
        baseUrl: 'https://splash.test',
        wire: 'anthropic_messages',
      });
      const minimal = await api()
        .post('/api/providers/splash_messages/entries')
        .set(auth)
        .send({ ...QWEN, levels: ['none', 'minimal', 'high'] });
      expect(minimal.status).toBe(400);
      expect(minimal.body.error.message).toContain(
        "cannot take 'minimal' on the 'anthropic_messages' format",
      );
      const header = await api()
        .post('/api/providers/splash_messages/entries')
        .set(auth)
        .send({ ...QWEN, settings: { headers: { 'X-Api-Key': 'nope' } } });
      expect(header.status).toBe(400);
      expect(header.body.error.message).toContain("'X-Api-Key' carries the provider's key");
      const ok = await api()
        .post('/api/providers/splash_messages/entries')
        .set(auth)
        .send({
          ...QWEN,
          levels: ['none', 'high'],
          settings: { body: { top_k: 20, stop_sequences: ['END'], max_tokens: 2048 } },
        });
      expect(ok.status).toBe(201);
      // The same header is only a header on another format.
      const chat = await api()
        .post('/api/providers')
        .set(auth)
        .send({ ...SPLASH, settings: { headers: { 'X-Api-Key': 'fine-here' } } });
      expect(chat.status).toBe(201);
    });
  });

  // _plans/jev/jev-openrouter-and-fallback.md 1.2: a kind's decision wire is spoken by an entry
  // with no preset and no levels, and by a provider only as its kind's default wire.
  describe('decision wires', () => {
    const TYPESAFE = {
      id: 'typesafe',
      kind: 'typesafe',
      baseUrl: 'https://api.typesafe.test/v1',
      wire: 'system_one',
      keyed: true,
    };
    const JEV = { servedName: 'typesafe/jev-1.13', label: 'Jev 1.13', family: 'jev' };

    it('creates a TypeSafe provider on System One, and an entry inheriting its wire', async () => {
      expect(await createProvider(TYPESAFE)).toMatchObject({ wire: 'system_one' });
      const entry = await api()
        .post('/api/providers/typesafe/entries')
        .set(auth)
        .send({ servedName: 'jev-1.13.0', label: 'jev-1.13.0', family: 'jev' });
      expect(entry.status).toBe(201);
      expect(entry.body.data).toMatchObject({ wire: null, levels: [], preset: null });
      // Its decision wire alone: a chat provider of the kind is refused, naming it.
      const chat = await api()
        .post('/api/providers')
        .set(auth)
        .send({ ...TYPESAFE, id: 'typesafe_chat', wire: 'chat_completions' });
      expect(chat.status).toBe(400);
      expect(chat.body.error.message).toContain(
        "provider kind 'typesafe' has no such format built. It speaks: system_one",
      );
    });

    it('creates an OpenRouter entry on System One without asking the catalogue', async () => {
      const stub = stubFetch(listing);
      discoverWith(stub.fetch);
      await createProvider(OPENROUTER);
      const res = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ ...JEV, contextWindow: 32_000, wire: 'system_one' });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        wire: 'system_one',
        levels: [],
        preset: null,
        supportedSettings: null,
      });
      // OpenRouter's plain `/models` omits its decision models: nothing to read, nothing unread.
      expect(res.body.catalogueUnread).toBeNull();
      expect(stub.calls).toEqual([]);
    });

    it("refuses System One as an OpenRouter provider's wire, and on a Splash entry", async () => {
      const provider = await api()
        .post('/api/providers')
        .set(auth)
        .send({ ...OPENROUTER, wire: 'system_one' });
      expect(provider.status).toBe(400);
      expect(provider.body.error.message).toContain(
        "it is a decision wire of provider kind 'openrouter', set on a model entry, never on the provider",
      );
      await createProvider(SPLASH);
      const splash = await api()
        .post('/api/providers/splash/entries')
        .set(auth)
        .send({ ...JEV, wire: 'system_one' });
      expect(splash.status).toBe(400);
      expect(splash.body.error.message).toContain(
        "cannot speak 'system_one': provider kind 'openai_compatible' has no such format built",
      );
    });

    it('refuses an OpenRouter System One entry with a preset, levels or a request setting', async () => {
      await createProvider(OPENROUTER);
      const preset = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({
          servedName: '@preset/jev-decide',
          label: 'Jev preset',
          wire: 'system_one',
          preset: { slug: 'jev-decide', models: ['typesafe/jev-1.13'] },
        });
      expect(preset.status).toBe(400);
      expect(preset.body.error.message).toContain(
        "cannot be a preset on the 'system_one' decision wire",
      );
      const levels = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ ...JEV, wire: 'system_one', levels: ['low'] });
      expect(levels.status).toBe(400);
      expect(levels.body.error.message).toContain(
        "cannot take 'low' on the 'system_one' decision wire",
      );
      const setting = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ ...JEV, wire: 'system_one', settings: { body: { temperature: 0 } } });
      expect(setting.status).toBe(400);
      expect(setting.body.error.message).toContain("on the 'system_one' format. It takes: none");
    });

    it('refuses levels or a preset added to a System One entry later', async () => {
      await createProvider(OPENROUTER);
      const entry = await createEntry('openrouter', { ...JEV, wire: 'system_one' });
      const levels = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ levels: ['high'] });
      expect(levels.status).toBe(400);
      expect(levels.body.error.message).toContain(
        "cannot take 'high' on the 'system_one' decision wire",
      );
      const preset = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ preset: { slug: 'jev-decide', models: ['typesafe/jev-1.13'] } });
      expect(preset.status).toBe(400);
      expect(preset.body.error.message).toContain(
        "cannot be a preset on the 'system_one' decision wire",
      );
      // Its label and window still move.
      const label = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ label: 'Jev', contextWindow: 64_000, levels: [] });
      expect(label.status).toBe(200);
    });
  });

  describe('request settings', () => {
    // OpenRouter's catalogue as it lists each model's parameters.
    const CATALOGUE = {
      data: [
        { id: 'a/one', supported_parameters: ['temperature', 'top_p', 'top_k', 'tools'] },
        { id: 'a/two', supported_parameters: ['temperature', 'top_p', 'seed'] },
        { id: 'a/plain' },
      ],
    };
    const catalogue = (): Promise<Response> => Promise.resolve(Response.json(CATALOGUE));

    it('takes what the kind declares and refuses another key, naming what it takes', async () => {
      await createProvider();
      await createEntry('splash', { ...QWEN, settings: { body: { temperature: 1, top_k: 20 } } });
      const res = await api()
        .post('/api/providers/splash/entries')
        .set(auth)
        .send({ ...QWEN, servedName: 'other', settings: { body: { min_p: 0.1 } } });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain("cannot take 'min_p'");
      expect(res.body.error.message).toContain('temperature, top_p, top_k, seed, stop, max_tokens');
    });

    it.each([
      ['a fraction for a whole number', { top_k: 1.5 }, "'top_k' is a whole number"],
      ['a value out of range', { temperature: 3 }, "'temperature' is at most 2"],
      ['a number for a list', { stop: 1 }, "'stop' is a list of strings"],
    ])('refuses %s', async (_what, body, message) => {
      await createProvider();
      const res = await api()
        .post('/api/providers/splash/entries')
        .set(auth)
        .send({ ...QWEN, settings: { body } });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain(message);
    });

    it('narrows by the catalogue, keeps the gateway field, and stores what the model takes', async () => {
      discoverWith(stubFetch(catalogue).fetch);
      await createProvider(OPENROUTER);
      const refused = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ servedName: 'a/two', label: 'two', settings: { body: { top_k: 20 } } });
      expect(refused.status).toBe(400);
      expect(refused.body.error.message).toContain('does not list it for this model');
      const res = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({
          servedName: 'a/two',
          label: 'two',
          settings: { body: { seed: 7, provider: { sort: 'price' } } },
        });
      expect(res.status).toBe(201);
      expect(res.body.data.supportedSettings).toEqual(['temperature', 'top_p', 'seed']);
      expect(res.body.catalogueUnread).toBeNull();
    });

    it("checks a preset's parameters against what every model in its chain takes", async () => {
      discoverWith(stubFetch(catalogue).fetch);
      await createProvider(OPENROUTER);
      // Refused before the preset is written, so no preset store is asked.
      const preset = { slug: 'rogo-x', models: ['a/one', 'a/two'], parameters: { top_k: 20 } };
      const res = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ servedName: '@preset/rogo-x', label: 'x', preset });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain(
        "The preset of 'openrouter/@preset/rogo-x' cannot take 'top_k'",
      );
    });

    it('saves with the stored set when the catalogue cannot be read, and says so', async () => {
      await createProvider(OPENROUTER);
      const res = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ servedName: 'a/two', label: 'two', settings: { body: { top_k: 20 } } });
      expect(res.status).toBe(201);
      expect(res.body.data.supportedSettings).toBeNull();
      expect(res.body.catalogueUnread).toContain('openrouter.test');
    });

    it('refuses settings on an entry an agent runs where they would not be sent', async () => {
      await createProvider();
      const entry = await createEntry();
      await getAgentService().create({
        type: 'model',
        harness: 'dsh',
        model: QWEN_KEY,
        mode: 'user_session',
        effort: 'high',
        modelEntryId: entry.id,
      });
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ settings: { body: { temperature: 1 } } });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toContain("in mode 'user_session' cannot carry");
    });
  });

  describe('fetch models', () => {
    it('asks the provider with its key and returns at most 50', async () => {
      const stub = stubFetch(listing);
      discoverWith(stub.fetch);
      await createProvider(OPENROUTER);
      const res = await api().get('/api/providers/openrouter/models').set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(50);
      expect(res.body.data[0]).toEqual({
        servedName: 'vendor/model-0',
        name: 'Model 0',
        contextWindow: 1000,
        supportedParameters: null,
      });
      expect(stub.calls).toEqual([
        { url: 'https://openrouter.test/api/v1/models', authorization: 'Bearer sk-or' },
      ]);
    });

    it('searches served names and names, ignoring case, and reads a nested window', async () => {
      discoverWith(stubFetch(listing).fetch);
      await createProvider(OPENROUTER);
      const byName = await api().get('/api/providers/openrouter/models?q=QWEN3.8').set(auth);
      expect(byName.body.data).toEqual([
        {
          servedName: 'qwen/qwen3.8-27b',
          name: 'Qwen: Qwen3.8 27B',
          contextWindow: 2048,
          supportedParameters: null,
        },
      ]);
      const byId = await api().get('/api/providers/openrouter/models?q=model-1').set(auth);
      expect(byId.body.data).toHaveLength(11);
    });

    it('sends no key to a provider that is not keyed', async () => {
      const stub = stubFetch(listing);
      discoverWith(stub.fetch);
      await createProvider(SPLASH);
      await api().get('/api/providers/splash/models').set(auth);
      expect(stub.calls).toEqual([{ url: 'https://splash.test/v1/models', authorization: null }]);
    });

    it('answers 502 naming the URL and quoting at most 300 characters of a failed answer', async () => {
      const body = `${'x'.repeat(300)}TAIL`;
      discoverWith(stubFetch(() => Promise.resolve(new Response(body, { status: 503 }))).fetch);
      await createProvider(SPLASH);
      const res = await api().get('/api/providers/splash/models').set(auth);
      expect(res.status).toBe(502);
      expect(res.body.error.message).toContain('https://splash.test/v1/models answered 503');
      expect(res.body.error.message).not.toContain('TAIL');
    });

    it('answers 502 naming the URL and the cause when the provider cannot be reached', async () => {
      const refused = new TypeError('fetch failed', {
        cause: new Error('connect ECONNREFUSED 10.0.0.1:443'),
      });
      discoverWith(stubFetch(() => Promise.reject(refused)).fetch);
      await createProvider(SPLASH);
      const res = await api().get('/api/providers/splash/models').set(auth);
      expect(res.status).toBe(502);
      expect(res.body.error.message).toContain('https://splash.test/v1/models');
      expect(res.body.error.message).toContain('ECONNREFUSED');
    });

    it('answers 400 for a provider with no URL on this box', async () => {
      const rows = getProviderRegistry() as FakeProviderRegistry;
      rows.providers.push(fakeProvider({ id: 'splash', kind: 'openai_compatible', baseURL: null }));
      const res = await api().get('/api/providers/splash/models').set(auth);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('no URL');
    });
  });
});

// A kind's settings as the api serves them: one row per format it declares.
function formatsOf(kind: ProviderKind) {
  return Object.entries(providerKind(kind).formats).map(([wire, format]) => ({
    wire,
    settings: format.settings,
  }));
}

describe('/api/providers/kinds', () => {
  let kindsHarness: TestHarness;
  beforeEach(() => {
    kindsHarness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  // The web reads a kind's name and the account settings it takes from here,
  // never from a copy of its own (R13).
  it('serves every kind as it is declared', async () => {
    const res = await request(kindsHarness.app)
      .get('/api/providers/kinds')
      .set({ 'x-test-user': 'tester' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      {
        kind: 'openai_compatible',
        displayName: 'OpenAI-compatible',
        defaultWire: 'chat_completions',
        presets: false,
        accountFields: [],
        formats: formatsOf('openai_compatible'),
        decisionWires: [],
      },
      {
        kind: 'openrouter',
        displayName: 'OpenRouter',
        defaultWire: 'chat_completions',
        presets: true,
        accountFields: [],
        formats: formatsOf('openrouter'),
        decisionWires: ['system_one'],
      },
      {
        kind: 'alibaba',
        displayName: 'Alibaba Cloud Model Studio',
        defaultWire: 'chat_completions',
        presets: false,
        accountFields: ['workspace'],
        formats: formatsOf('alibaba'),
        decisionWires: [],
      },
      {
        kind: 'ollama',
        displayName: 'Ollama',
        defaultWire: 'chat_completions',
        presets: false,
        accountFields: [],
        formats: formatsOf('ollama'),
        decisionWires: [],
      },
      // A decision model's provider (jev 2.1): its one wire, no format built.
      {
        kind: 'typesafe',
        displayName: 'TypeSafe',
        defaultWire: 'system_one',
        presets: false,
        accountFields: [],
        formats: [],
        decisionWires: ['system_one'],
      },
    ]);
    // Each format's settings, typed: OpenRouter's routing object is its gateway field.
    const openrouter = (res.body.data as { formats: { settings: { key: string }[] }[] }[])[1];
    expect(openrouter?.formats[0]?.settings).toContainEqual({
      key: 'provider',
      type: 'object',
      min: null,
      max: null,
      gateway: true,
    });
  });
});

// From the jev plan's Phase 0 baseline (providers.baseline.int.spec.ts, merged here): disabling a
// model entry (unused, run by an agent, in an agent's fallback chain) and its provider — the
// status, the resulting rows, the recorded change, the agent rows left as they were, the route
// refused — and deleting: no delete route for an entry or a provider, so a DELETE is a 404.
const TODAY_QWEN = { servedName: 'qwen-27b', label: 'Qwen 27B', family: 'qwen' };
const TODAY_QWEN_SMALL = { servedName: 'qwen-8b', label: 'Qwen 8B', family: 'qwen' };
const TODAY_QWEN_KEY = 'splash/qwen-27b';
const TODAY_QWEN_SMALL_KEY = 'splash/qwen-8b';

describe('providers baseline › disabling and deleting a model entry — today', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  const api = () => request(harness.app);

  async function setUp(): Promise<{ big: EntryBody; small: EntryBody }> {
    expect((await api().post('/api/providers').set(auth).send(SPLASH)).status).toBe(201);
    const big = await api().post('/api/providers/splash/entries').set(auth).send(TODAY_QWEN);
    const small = await api()
      .post('/api/providers/splash/entries')
      .set(auth)
      .send(TODAY_QWEN_SMALL);
    expect([big.status, small.status]).toEqual([201, 201]);
    return { big: big.body.data as EntryBody, small: small.body.data as EntryBody };
  }

  async function entries(): Promise<EntryBody[]> {
    const res = await api().get('/api/providers').set(auth);
    expect(res.status).toBe(200);
    const [splash] = res.body.data as { entries: EntryBody[] }[];
    return splash?.entries ?? [];
  }

  async function changeTypes(): Promise<string[]> {
    const res = await api().get('/api/providers/splash/history').set(auth);
    return (res.body.data as { eventType: string }[]).map((change) => change.eventType);
  }

  function disable(entryId: string, disabled = true) {
    return api().patch(`/api/model-entries/${entryId}`).set(auth).send({ disabled });
  }

  it('an unused entry: 200, disabled, recorded, refused at route; enabling brings it back', async () => {
    const { big } = await setUp();
    const off = await disable(big.id);
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({
      data: { id: big.id, disabled: true, agentCount: 0 },
      presetWritten: null,
      catalogueUnread: null,
    });
    expect((await entries()).map((entry) => [entry.label, entry.disabled])).toEqual([
      ['Qwen 27B', true],
      ['Qwen 8B', false],
    ]);
    expect((await changeTypes())[0]).toBe('model_entry.disabled');
    await expect(getProviderRegistry().route(TODAY_QWEN_KEY)).rejects.toThrow(
      `model entry '${TODAY_QWEN_KEY}' is disabled: enable it on the Providers page.`,
    );

    // Disabling it again moves nothing and records nothing.
    const again = await disable(big.id);
    expect(again.status).toBe(200);
    expect(again.body.data.disabled).toBe(true);
    expect((await changeTypes()).filter((type) => type === 'model_entry.disabled')).toHaveLength(1);

    const on = await disable(big.id, false);
    expect(on.status).toBe(200);
    expect(on.body.data.disabled).toBe(false);
    expect((await changeTypes())[0]).toBe('model_entry.enabled');
    expect((await getProviderRegistry().route(TODAY_QWEN_KEY)).entry?.id).toBe(big.id);
  });

  it('an entry an agent runs, or falls back to: 200 too, the agents left as they are', async () => {
    const { big, small } = await setUp();
    const agent = await getAgentService().create({
      type: 'model',
      harness: 'dsh',
      model: TODAY_QWEN_KEY,
      mode: 'headless',
      effort: 'high',
      modelEntryId: big.id,
      fallbackEntryIds: [small.id],
    });

    const primary = await disable(big.id);
    expect(primary.status).toBe(200);
    expect(primary.body.data).toMatchObject({ id: big.id, disabled: true, agentCount: 1 });

    // A fallback link is not counted as running the entry, and is not refused either.
    const fallback = await disable(small.id);
    expect(fallback.status).toBe(200);
    expect(fallback.body.data).toMatchObject({ id: small.id, disabled: true, agentCount: 0 });

    const after = await getAgentService().findById(agent.id);
    expect(after).toMatchObject({
      id: agent.id,
      model: TODAY_QWEN_KEY,
      modelEntryId: big.id,
      fallbackEntryIds: [small.id],
      isActive: true,
    });
    await expect(getProviderRegistry().route(TODAY_QWEN_KEY)).rejects.toThrow(/is disabled/);
    await expect(getProviderRegistry().route(TODAY_QWEN_SMALL_KEY)).rejects.toThrow(/is disabled/);
  });

  it('a provider whose entry an agent runs: 200, its entries kept as they were', async () => {
    const { big } = await setUp();
    await getAgentService().create({
      type: 'model',
      harness: 'dsh',
      model: TODAY_QWEN_KEY,
      mode: 'headless',
      effort: 'high',
      modelEntryId: big.id,
    });
    const off = await api().patch('/api/providers/splash').set(auth).send({ disabled: true });
    expect(off.status).toBe(200);
    expect(off.body.data).toMatchObject({ id: 'splash', disabled: true });
    expect(
      (off.body.data.entries as EntryBody[]).map((entry) => [
        entry.label,
        entry.disabled,
        entry.agentCount,
      ]),
    ).toEqual([
      ['Qwen 27B', false, 1],
      ['Qwen 8B', false, 0],
    ]);
    expect((await changeTypes())[0]).toBe('provider.disabled');
    await expect(getProviderRegistry().route(TODAY_QWEN_KEY)).rejects.toThrow(
      "provider 'splash' is disabled: enable it on the Providers page.",
    );
  });

  it('deleting: no route for an entry or a provider — 404, and nothing changes', async () => {
    const { big } = await setUp();
    await getAgentService().create({
      type: 'model',
      harness: 'dsh',
      model: TODAY_QWEN_KEY,
      mode: 'headless',
      effort: 'high',
      modelEntryId: big.id,
    });
    const before = await entries();
    const unused = await api()
      .delete(`/api/model-entries/${before[1]?.id ?? ''}`)
      .set(auth);
    const used = await api().delete(`/api/model-entries/${big.id}`).set(auth);
    const provider = await api().delete('/api/providers/splash').set(auth);
    expect([unused.status, used.status, provider.status]).toEqual([404, 404, 404]);
    expect(await entries()).toEqual(before);
    expect(await changeTypes()).not.toContain('model_entry.disabled');
    expect((await getProviderRegistry().route(TODAY_QWEN_KEY)).entry?.id).toBe(big.id);
  });
});
