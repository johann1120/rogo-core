// OpenRouter's preset API (_plans/llm-provider-design/design.md, D8; implementation plan 3.2):
// the designated version read, a version written, which key is sent, and failures that name the
// URL and quote the answer without ever the key. A stubbed fetch only: nothing reaches OpenRouter.

import { describe, expect, it } from 'vitest';

import { PresetApiError } from '../../../src/models/core/ports/ProviderPresets.port.js';
import { OpenRouterPresets } from '../../../src/models/infrastructure/providers/openrouter/presets.js';

const OPENROUTER = { id: 'openrouter', keyed: true, baseURL: 'https://openrouter.test/api/v1/' };
const SLUG = 'rogo-qwen3-8-flash';
const CHAIN = ['qwen/qwen3.8-flash', 'qwen/qwen3-coder-next', 'qwen/qwen3.8-27b'];

interface Call {
  url: string;
  method: string;
  authorization: string | null;
  contentType: string | null;
  body: unknown;
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

function stubFetch(answer: (call: Call) => Promise<Response>): {
  calls: Call[];
  fetch: typeof fetch;
} {
  const calls: Call[] = [];
  const fetchStub: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      url: urlOf(input),
      method: init?.method ?? 'GET',
      authorization: headers.get('authorization'),
      contentType: headers.get('content-type'),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    };
    calls.push(call);
    return answer(call);
  };
  return { calls, fetch: fetchStub };
}

// A preset answer as OpenRouter's GET and POST give it.
function presetAnswer(version: Record<string, unknown> | null): Promise<Response> {
  return Promise.resolve(
    Response.json({
      data: {
        id: 'preset-1',
        slug: SLUG,
        designated_version_id: version === null ? null : version['id'],
        designated_version: version,
      },
    }),
  );
}

const VERSION_1 = {
  id: 'ver-1',
  preset_id: 'preset-1',
  version: 1,
  config: { model: CHAIN[0], models: CHAIN },
  system_prompt: null,
};

const INFERENCE_KEY: NodeJS.ProcessEnv = { ROGO_PROVIDER_OPENROUTER_KEY: 'sk-or-inference' };

function presets(
  fetchStub: typeof fetch,
  env: NodeJS.ProcessEnv = INFERENCE_KEY,
): OpenRouterPresets {
  return new OpenRouterPresets({ env, fetch: fetchStub });
}

async function failure(promise: Promise<unknown>): Promise<PresetApiError> {
  const error: unknown = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(PresetApiError);
  return error as PresetApiError;
}

describe('OpenRouterPresets', () => {
  describe('designated', () => {
    it('reads the designated version with the key, from the provider’s own URL', async () => {
      const stub = stubFetch(() => presetAnswer(VERSION_1));
      const designated = await presets(stub.fetch).designated(OPENROUTER, SLUG);
      expect(designated).toEqual({
        versionId: 'ver-1',
        version: 1,
        config: { model: CHAIN[0], models: CHAIN },
        systemPrompt: null,
      });
      expect(stub.calls).toEqual([
        {
          url: `https://openrouter.test/api/v1/presets/${SLUG}`,
          method: 'GET',
          authorization: 'Bearer sk-or-inference',
          contentType: null,
          body: null,
        },
      ]);
    });

    it('reads a version’s system prompt', async () => {
      const stub = stubFetch(() => presetAnswer({ ...VERSION_1, system_prompt: 'Be brief.' }));
      const designated = await presets(stub.fetch).designated(OPENROUTER, SLUG);
      expect(designated?.systemPrompt).toBe('Be brief.');
    });

    it('answers null for a slug the workspace has no preset by, and for one with no version', async () => {
      const missing = stubFetch(() =>
        Promise.resolve(Response.json({ error: { message: 'Not found' } }, { status: 404 })),
      );
      expect(await presets(missing.fetch).designated(OPENROUTER, SLUG)).toBeNull();
      const versionless = stubFetch(() => presetAnswer(null));
      expect(await presets(versionless.fetch).designated(OPENROUTER, SLUG)).toBeNull();
    });

    it('refuses an answer that is not a preset, naming the URL', async () => {
      const stub = stubFetch(() => Promise.resolve(Response.json({ data: [] })));
      const error = await failure(presets(stub.fetch).designated(OPENROUTER, SLUG));
      expect(error.message).toBe(
        `GET https://openrouter.test/api/v1/presets/${SLUG} did not answer with a preset.`,
      );
    });
  });

  describe('write', () => {
    it('posts the config, with the one message the request schema requires, and answers the version', async () => {
      const stub = stubFetch(() =>
        presetAnswer({
          ...VERSION_1,
          id: 'ver-2',
          version: 2,
          config: { model: 'a', models: ['a'] },
        }),
      );
      const written = await presets(stub.fetch).write(OPENROUTER, SLUG, {
        temperature: 0.2,
        model: 'a',
        models: ['a'],
      });
      expect(written).toEqual({ versionId: 'ver-2' });
      expect(stub.calls).toEqual([
        {
          url: `https://openrouter.test/api/v1/presets/${SLUG}/chat/completions`,
          method: 'POST',
          authorization: 'Bearer sk-or-inference',
          contentType: 'application/json',
          body: {
            temperature: 0.2,
            model: 'a',
            models: ['a'],
            messages: [{ role: 'user', content: 'Preset written by Rogo.' }],
          },
        },
      ]);
    });

    it('refuses an answer that names no version it wrote', async () => {
      const stub = stubFetch(() => presetAnswer(null));
      const error = await failure(
        presets(stub.fetch).write(OPENROUTER, SLUG, { model: 'a', models: ['a'] }),
      );
      expect(error.message).toContain('did not answer with the version it wrote');
      expect(error.status).toBe(200);
    });
  });

  describe('the key', () => {
    it('sends the management key when the env sets one, over the provider’s own', async () => {
      const stub = stubFetch(() => presetAnswer(VERSION_1));
      const env = {
        ROGO_PROVIDER_OPENROUTER_KEY: 'sk-or-inference',
        ROGO_PROVIDER_OPENROUTER_MANAGEMENT_KEY: 'sk-or-management',
      };
      await presets(stub.fetch, env).designated(OPENROUTER, SLUG);
      await presets(stub.fetch, env).write(OPENROUTER, SLUG, { model: 'a', models: ['a'] });
      expect(stub.calls.map((call) => call.authorization)).toEqual([
        'Bearer sk-or-management',
        'Bearer sk-or-management',
      ]);
    });

    it('takes an empty management key as unset', async () => {
      const stub = stubFetch(() => presetAnswer(VERSION_1));
      const env = {
        ROGO_PROVIDER_OPENROUTER_KEY: 'sk-or-inference',
        ROGO_PROVIDER_OPENROUTER_MANAGEMENT_KEY: '',
      };
      await presets(stub.fetch, env).designated(OPENROUTER, SLUG);
      expect(stub.calls[0]?.authorization).toBe('Bearer sk-or-inference');
    });

    it('says whether the box holds either key, and reads only the provider’s own', () => {
      const none = stubFetch(() => presetAnswer(VERSION_1)).fetch;
      expect(presets(none, {}).keySet('openrouter')).toBe(false);
      expect(presets(none, { ROGO_PROVIDER_OPENROUTER_KEY: '' }).keySet('openrouter')).toBe(false);
      expect(presets(none, { ROGO_PROVIDER_OTHER_KEY: 'sk' }).keySet('openrouter')).toBe(false);
      expect(
        presets(none, { ROGO_PROVIDER_OPENROUTER_MANAGEMENT_KEY: 'sk' }).keySet('openrouter'),
      ).toBe(true);
      expect(presets(none, { ROGO_PROVIDER_OPENROUTER_KEY: 'sk' }).keySet('openrouter')).toBe(true);
    });

    it('sends no key to a provider that is not keyed', async () => {
      const stub = stubFetch(() => presetAnswer(VERSION_1));
      await presets(stub.fetch).designated({ ...OPENROUTER, keyed: false }, SLUG);
      expect(stub.calls[0]?.authorization).toBeNull();
    });
  });

  describe('failures', () => {
    it('names the URL and the status, quotes at most 300 characters, and never the key', async () => {
      const said = `{"error":{"message":"Forbidden for sk-or-management: management key required"}}${'x'.repeat(300)}TAIL`;
      const stub = stubFetch(() => Promise.resolve(new Response(said, { status: 403 })));
      const env = { ROGO_PROVIDER_OPENROUTER_MANAGEMENT_KEY: 'sk-or-management' };
      const error = await failure(
        presets(stub.fetch, env).write(OPENROUTER, SLUG, { model: 'a', models: ['a'] }),
      );
      const url = `https://openrouter.test/api/v1/presets/${SLUG}/chat/completions`;
      expect(error.url).toBe(url);
      expect(error.status).toBe(403);
      expect(error.errorClass).toBe('auth');
      expect(error.message.startsWith(`POST ${url} answered 403: `)).toBe(true);
      expect(error.message).toContain('Forbidden for [key]: management key required');
      expect(error.message).not.toContain('sk-or-management');
      expect(error.message).not.toContain('TAIL');
      expect(error.message.length).toBeLessThanOrEqual(`POST ${url} answered 403: `.length + 300);
    });

    it('classes a GET’s failure by its status, a 404 aside', async () => {
      const stub = stubFetch(() => Promise.resolve(new Response('', { status: 429 })));
      const error = await failure(presets(stub.fetch).designated(OPENROUTER, SLUG));
      expect(error.message).toBe(
        `GET https://openrouter.test/api/v1/presets/${SLUG} answered 429.`,
      );
      expect(error.errorClass).toBe('rate_limited');
    });

    it('names the cause when the provider cannot be reached', async () => {
      const refused = new TypeError('fetch failed', {
        cause: new Error('connect ECONNREFUSED 10.0.0.1:443'),
      });
      const stub = stubFetch(() => Promise.reject(refused));
      const error = await failure(presets(stub.fetch).designated(OPENROUTER, SLUG));
      expect(error.message).toBe(
        `GET https://openrouter.test/api/v1/presets/${SLUG} failed: fetch failed (connect ECONNREFUSED 10.0.0.1:443)`,
      );
      expect(error.status).toBeNull();
      expect(error.errorClass).toBe('unreachable');
      expect(error.message).not.toContain('sk-or-inference');
    });

    it('says so when the answer is not JSON', async () => {
      const stub = stubFetch(() => Promise.resolve(new Response('<html>', { status: 200 })));
      const error = await failure(presets(stub.fetch).designated(OPENROUTER, SLUG));
      expect(error.message).toContain('did not answer with JSON');
      expect(error.errorClass).toBe('server_error');
    });
  });
});
