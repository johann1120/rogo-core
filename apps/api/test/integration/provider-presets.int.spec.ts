// Preset entries through the api (_plans/llm-provider-design/design.md, D8, D15; R22, R42;
// implementation plan 3.1, 3.2): a preset is an entry on a kind with presets, served as
// `@preset/<slug>`; saving one brings OpenRouter's preset to it first — a version written only
// when the designated one differs — and a write OpenRouter refuses saves nothing. OpenRouter's
// real adapter over a stubbed fetch: nothing reaches OpenRouter.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerProviderPresets } from '../../src/models/core/ports/ProviderPresets.port.js';
import { getProviderRegistry } from '../../src/models/core/ports/ProviderRegistry.port.js';
import { OpenRouterPresets } from '../../src/models/infrastructure/providers/openrouter/presets.js';
import {
  type FakeProviderRegistry,
  fakeProvider,
} from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

const OPENROUTER = {
  id: 'openrouter',
  kind: 'openrouter',
  baseUrl: 'https://openrouter.test/api/v1',
  keyed: true,
};
const SPLASH = { id: 'splash', kind: 'openai_compatible', baseUrl: 'https://splash.test/v1' };

const SLUG = 'rogo-qwen3-8-flash';
const CHAIN = ['qwen/qwen3.8-flash', 'qwen/qwen3-coder-next', 'qwen/qwen3.8-27b'];
const PRESET = { slug: SLUG, models: CHAIN, parameters: {} };
const QWEN_PRESET = {
  servedName: `@preset/${SLUG}`,
  label: 'qwen3-8-flash',
  family: 'qwen',
  preset: PRESET,
};
const GET_URL = `https://openrouter.test/api/v1/presets/${SLUG}`;
const POST_URL = `${GET_URL}/chat/completions`;

interface Call {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

interface EntryBody {
  id: string;
  servedName: string;
  preset: unknown;
}

interface ChangeBody {
  eventType: string;
  data: { before: unknown; after: unknown };
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

// OpenRouter as a stub: the designated config it holds (none: 404), what a POST answers.
function openRouter(options: { held?: Record<string, unknown> | null; post?: () => Response }): {
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchStub: typeof fetch = (input, init) => {
    const url = urlOf(input);
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      url,
      authorization: new Headers(init?.headers).get('authorization'),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    });
    if (method === 'POST') {
      return Promise.resolve(
        options.post?.() ??
          Response.json({ data: { designated_version: { id: 'ver-2', version: 2, config: {} } } }),
      );
    }
    const held = options.held ?? null;
    if (held === null) return Promise.resolve(new Response('', { status: 404 }));
    return Promise.resolve(
      Response.json({
        data: {
          designated_version: { id: 'ver-1', version: 1, config: held, system_prompt: null },
        },
      }),
    );
  };
  registerProviderPresets(
    'openrouter',
    new OpenRouterPresets({
      env: { ROGO_PROVIDER_OPENROUTER_KEY: 'sk-or-inference' },
      fetch: fetchStub,
    }),
  );
  return { calls };
}

describe('preset entries', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  const api = () => request(harness.app);

  async function createProvider(body: object = OPENROUTER): Promise<void> {
    const res = await api().post('/api/providers').set(auth).send(body);
    expect(res.status).toBe(201);
  }

  async function entries(providerId = 'openrouter'): Promise<EntryBody[]> {
    const res = await api().get('/api/providers').set(auth);
    const provider = (res.body.data as { id: string; entries: EntryBody[] }[]).find(
      (p) => p.id === providerId,
    );
    return provider?.entries ?? [];
  }

  async function history(providerId = 'openrouter'): Promise<ChangeBody[]> {
    const res = await api().get(`/api/providers/${providerId}/history`).set(auth);
    return res.body.data as ChangeBody[];
  }

  // A preset entry made while OpenRouter already runs it: nothing written.
  async function presetEntry(): Promise<EntryBody> {
    const stub = openRouter({ held: { model: CHAIN[0], models: CHAIN } });
    await createProvider();
    const res = await api().post('/api/providers/openrouter/entries').set(auth).send(QWEN_PRESET);
    expect(res.status).toBe(201);
    stub.calls.length = 0;
    return res.body.data as EntryBody;
  }

  describe('creating one', () => {
    it('writes the preset to OpenRouter, then stores and serves the entry with it', async () => {
      const stub = openRouter({ held: null });
      await createProvider();
      const res = await api().post('/api/providers/openrouter/entries').set(auth).send(QWEN_PRESET);
      expect(res.status).toBe(201);
      expect(res.body.presetWritten).toEqual({ versionId: 'ver-2' });
      expect(res.body.data).toMatchObject({ servedName: `@preset/${SLUG}`, preset: PRESET });
      expect(stub.calls).toEqual([
        { method: 'GET', url: GET_URL, authorization: 'Bearer sk-or-inference', body: null },
        {
          method: 'POST',
          url: POST_URL,
          authorization: 'Bearer sk-or-inference',
          body: {
            model: CHAIN[0],
            models: CHAIN,
            messages: [{ role: 'user', content: 'Preset written by Rogo.' }],
          },
        },
      ]);
      expect(await entries()).toEqual([expect.objectContaining({ preset: PRESET })]);
      const [created] = await history();
      expect(created?.eventType).toBe('model_entry.created');
      expect(created?.data.after).toMatchObject({ preset: PRESET });
    });

    it('writes nothing when OpenRouter already runs that chain and those parameters', async () => {
      const stub = openRouter({ held: { models: CHAIN, model: CHAIN[0] } });
      await createProvider();
      const res = await api().post('/api/providers/openrouter/entries').set(auth).send(QWEN_PRESET);
      expect(res.status).toBe(201);
      expect(res.body.presetWritten).toBeNull();
      expect(stub.calls.map((call) => call.method)).toEqual(['GET']);
    });

    it('serves a plain entry with no preset, and writes nothing for it', async () => {
      const stub = openRouter({ held: null });
      await createProvider(SPLASH);
      const res = await api()
        .post('/api/providers/splash/entries')
        .set(auth)
        .send({ servedName: 'incoai/Qwen3.8-27B-Splash', label: 'Qwen 27B' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ data: { preset: null }, presetWritten: null });
      expect(stub.calls).toEqual([]);
    });

    it('refuses, asking OpenRouter nothing: a kind without presets, another served name, a hand-made preset', async () => {
      const stub = openRouter({ held: null });
      await createProvider();
      await createProvider(SPLASH);
      const onSplash = await api()
        .post('/api/providers/splash/entries')
        .set(auth)
        .send(QWEN_PRESET);
      expect(onSplash.status).toBe(400);
      expect(onSplash.body.error.message).toContain('OpenAI-compatible providers have no presets');
      const misnamed = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ ...QWEN_PRESET, servedName: CHAIN[0] });
      expect(misnamed.status).toBe(400);
      expect(misnamed.body.error.message).toContain(`Send '@preset/${SLUG}' as the served name`);
      const handMade = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ servedName: '@preset/hand-made', label: 'hand-made' });
      expect(handMade.status).toBe(400);
      expect(handMade.body.error.message).toContain('Rogo writes every preset it runs');
      expect(stub.calls).toEqual([]);
      expect(await entries()).toEqual([]);
    });

    it('refuses a preset parameter that is the chain’s', async () => {
      openRouter({ held: null });
      await createProvider();
      const res = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send({ ...QWEN_PRESET, preset: { ...PRESET, parameters: { model: 'x' } } });
      expect(res.status).toBe(400);
    });

    it('refuses a taken served name before writing anything', async () => {
      await presetEntry();
      const stub = openRouter({ held: null });
      const twin = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send(QWEN_PRESET);
      expect(twin.status).toBe(409);
      expect(stub.calls).toEqual([]);
    });

    it('refuses on a box without the key, naming what to set', async () => {
      const asked: string[] = [];
      registerProviderPresets(
        'openrouter',
        new OpenRouterPresets({
          env: {},
          fetch: (input) => {
            asked.push(urlOf(input));
            return Promise.reject(new Error('no network'));
          },
        }),
      );
      await createProvider();
      const keyless = await api()
        .post('/api/providers/openrouter/entries')
        .set(auth)
        .send(QWEN_PRESET);
      expect(keyless.status).toBe(400);
      expect(keyless.body.error.message).toContain(
        'set ROGO_PROVIDER_OPENROUTER_MANAGEMENT_KEY, or ROGO_PROVIDER_OPENROUTER_KEY',
      );
      expect(asked).toEqual([]);
      expect(await entries()).toEqual([]);
    });

    it('refuses on a box where the provider has no URL', async () => {
      const stub = openRouter({ held: null });
      const rows = getProviderRegistry() as FakeProviderRegistry;
      rows.providers.push(
        fakeProvider({ id: 'openrouter', kind: 'openrouter', baseURL: null, keyed: true }),
      );
      const res = await api().post('/api/providers/openrouter/entries').set(auth).send(QWEN_PRESET);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('no URL on this box');
      expect(stub.calls).toEqual([]);
    });

    it('saves nothing when OpenRouter refuses the write, and says why with a 502', async () => {
      const stub = openRouter({
        held: null,
        post: () =>
          Response.json({ error: { message: 'management key required' } }, { status: 403 }),
      });
      await createProvider();
      const res = await api().post('/api/providers/openrouter/entries').set(auth).send(QWEN_PRESET);
      expect(res.status).toBe(502);
      expect(res.body.error).toEqual({
        code: 'PRESET_NOT_WRITTEN',
        message:
          'The preset was not written to the provider, so nothing was saved. ' +
          `POST ${POST_URL} answered 403: {"error":{"message":"management key required"}}`,
        retriable: false,
      });
      expect(JSON.stringify(res.body)).not.toContain('sk-or-inference');
      expect(stub.calls.map((call) => call.method)).toEqual(['GET', 'POST']);
      const editor = await editorOf(harness, 'tester');
      expect(
        await editor.refused('model_entry_add', { providerId: 'openrouter', ...QWEN_PRESET }),
      ).toContain('management key required');
      await closeEditors();
      expect(await entries()).toEqual([]);
      expect((await history()).map((change) => change.eventType)).toEqual(['provider.created']);
    });

    it('says a failure that may clear is worth retrying', async () => {
      openRouter({ held: null, post: () => new Response('', { status: 503 }) });
      await createProvider();
      const res = await api().post('/api/providers/openrouter/entries').set(auth).send(QWEN_PRESET);
      expect(res.status).toBe(502);
      expect(res.body.error.retriable).toBe(true);
    });
  });

  describe('editing one', () => {
    it('writes another chain and parameters, then stores them and records the change', async () => {
      const entry = await presetEntry();
      const stub = openRouter({ held: { model: CHAIN[0], models: CHAIN } });
      const preset = { ...PRESET, models: [CHAIN[2]], parameters: { temperature: 0.2 } };
      const res = await api().patch(`/api/model-entries/${entry.id}`).set(auth).send({ preset });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ data: { preset }, presetWritten: { versionId: 'ver-2' } });
      expect(stub.calls.map((call) => [call.method, call.body])).toEqual([
        ['GET', null],
        [
          'POST',
          {
            temperature: 0.2,
            model: CHAIN[2],
            models: [CHAIN[2]],
            messages: [{ role: 'user', content: 'Preset written by Rogo.' }],
          },
        ],
      ]);
      const [changed] = await history();
      expect(changed).toMatchObject({
        eventType: 'model_entry.preset_changed',
        data: { before: PRESET, after: preset },
      });
    });

    it('writes and records nothing for the preset OpenRouter and the entry already have', async () => {
      const entry = await presetEntry();
      const stub = openRouter({ held: { model: CHAIN[0], models: CHAIN } });
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ preset: PRESET });
      expect(res.status).toBe(200);
      expect(res.body.presetWritten).toBeNull();
      expect(stub.calls.map((call) => call.method)).toEqual(['GET']);
      expect((await history())[0]?.eventType).toBe('model_entry.created');
    });

    it('writes the entry’s preset back when OpenRouter’s was changed by hand', async () => {
      const entry = await presetEntry();
      const stub = openRouter({ held: { model: 'other/model', models: ['other/model'] } });
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ preset: PRESET });
      expect(res.body.presetWritten).toEqual({ versionId: 'ver-2' });
      expect(stub.calls.map((call) => call.method)).toEqual(['GET', 'POST']);
    });

    it('asks OpenRouter nothing for an edit that carries no preset', async () => {
      const entry = await presetEntry();
      const stub = openRouter({ held: null });
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ label: 'qwen flash' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ data: { label: 'qwen flash' }, presetWritten: null });
      expect(stub.calls).toEqual([]);
    });

    it('refuses another slug: the served name never changes', async () => {
      const entry = await presetEntry();
      const stub = openRouter({ held: null });
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ preset: { ...PRESET, slug: 'rogo-other' } });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain(
        `'@preset/${SLUG}' is not '@preset/rogo-other'. A preset under another slug is a new entry.`,
      );
      expect(stub.calls).toEqual([]);
    });

    it('refuses a preset on an entry of a kind without presets', async () => {
      openRouter({ held: null });
      await createProvider(SPLASH);
      const created = await api()
        .post('/api/providers/splash/entries')
        .set(auth)
        .send({ servedName: `@preset/${SLUG}`, label: 'not a preset here' });
      expect(created.status).toBe(201);
      const res = await api()
        .patch(`/api/model-entries/${(created.body.data as EntryBody).id}`)
        .set(auth)
        .send({ preset: PRESET });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('have no presets');
    });

    it('changes nothing when OpenRouter refuses the write', async () => {
      const entry = await presetEntry();
      openRouter({
        held: { model: CHAIN[0], models: CHAIN },
        post: () => new Response('rate limited', { status: 429 }),
      });
      const preset = { ...PRESET, models: [CHAIN[1]] };
      const res = await api()
        .patch(`/api/model-entries/${entry.id}`)
        .set(auth)
        .send({ preset, label: 'renamed' });
      expect(res.status).toBe(502);
      expect(res.body.error).toMatchObject({ code: 'PRESET_NOT_WRITTEN', retriable: true });
      expect(await entries()).toEqual([
        expect.objectContaining({ label: 'qwen3-8-flash', preset: PRESET }),
      ]);
      expect((await history())[0]?.eventType).toBe('model_entry.created');
    });
  });
});
