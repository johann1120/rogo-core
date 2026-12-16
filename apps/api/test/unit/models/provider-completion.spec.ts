// Rogo's one-shot calls on the provider layer (llm-provider-design D13, D3, D5;
// implementation plan 5.2, 6.1–6.2): the model key through the registry, the
// provider's URL and the env's key, the kind's reasoning spelling on the wire,
// and the entry's settings over what Rogo derives, never over the model or the
// messages — on Chat Completions, Responses and Anthropic Messages.

import { describe, expect, it, vi } from 'vitest';
import type { ProviderKind, Wire } from '../../../src/models/core/domain/providers/provider.js';
import {
  ProviderAnswerError,
  ProviderCompletion,
} from '../../../src/models/infrastructure/providers/ProviderCompletion.js';
import {
  type FakeModelEntry,
  type FakeProvider,
  FakeProviderRegistry,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const REPLY = {
  id: 'gen-1',
  model: 'qwen/qwen3.8-flash',
  choices: [{ message: { content: '{"ok":true}' } }],
  usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 40 } },
};

const KEYED: NodeJS.ProcessEnv = { ROGO_PROVIDER_GATEWAY_KEY: 'sk-gw' };

function client(env: NodeJS.ProcessEnv = KEYED, reply: unknown = REPLY) {
  const fetch = vi.fn(() => Promise.resolve(Response.json(reply)));
  const registry = new FakeProviderRegistry({
    providers: [
      {
        id: 'gateway',
        kind: 'openrouter',
        baseURL: 'https://gateway.test/api/v1/',
        keyed: true,
        settings: { headers: { 'X-Title': 'rogo' } },
      },
      { id: 'local', kind: 'openai_compatible', baseURL: 'https://local.test/v1' },
      { id: 'off', kind: 'openai_compatible', baseURL: 'https://off.test/v1', disabled: true },
      { id: 'nourl', kind: 'openai_compatible', baseURL: null },
      {
        id: 'splash_responses',
        kind: 'openai_compatible',
        baseURL: 'https://splash.test/v1',
        wire: 'responses',
      },
      // The Anthropic convention: the URL is the host root.
      {
        id: 'splash_messages',
        kind: 'openai_compatible',
        baseURL: 'https://splash.test/',
        wire: 'anthropic_messages',
        keyed: true,
      },
    ],
    entries: [
      {
        id: 'e-1',
        providerId: 'gateway',
        servedName: '@preset/rogo-x',
        label: 'x',
        family: 'qwen',
        contextWindow: null,
        settings: { body: { temperature: 0.7, top_p: 0.9 }, headers: { 'X-Title': 'rogo-entry' } },
      },
      {
        id: 'e-2',
        providerId: 'gateway',
        servedName: 'o/thinker',
        label: 'thinker',
        family: 'o',
        contextWindow: null,
        wire: 'responses',
      },
      {
        id: 'e-3',
        providerId: 'splash_messages',
        servedName: 'qwen',
        label: 'qwen',
        family: 'qwen',
        contextWindow: null,
        settings: { body: { top_k: 20 } },
      },
    ],
  });
  return { completion: new ProviderCompletion({ registry, env, fetch }), fetch };
}

function sent(fetch: ReturnType<typeof vi.fn>): {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
  return {
    url,
    headers: init.headers as Record<string, string>,
    body: JSON.parse(init.body as string) as Record<string, unknown>,
  };
}

describe('ProviderCompletion', () => {
  it("sends the kind's reasoning, the settings over what Rogo derives, and the env's key", async () => {
    const { completion, fetch } = client();
    const reply = await completion.complete({
      route: 'gateway',
      model: '@preset/rogo-x',
      messages: [{ role: 'user', content: 'hi' }],
      jsonSchema: { name: 'p', schema: { type: 'object' } },
      maxOutputTokens: 300,
      effort: 'low',
    });
    const request = sent(fetch);
    expect(request.url).toBe('https://gateway.test/api/v1/chat/completions');
    expect(request.headers).toEqual({
      'content-type': 'application/json',
      'X-Title': 'rogo-entry',
      authorization: 'Bearer sk-gw',
    });
    expect(request.body).toEqual({
      reasoning: { effort: 'low' },
      max_tokens: 300,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'p', schema: { type: 'object' } },
      },
      temperature: 0.7,
      top_p: 0.9,
      model: '@preset/rogo-x',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(reply).toEqual({
      content: '{"ok":true}',
      responseId: 'gen-1',
      answeredModel: 'qwen/qwen3.8-flash',
      inputTokens: 100,
      cachedInputTokens: 40,
      outputTokens: 7,
    });
  });

  it('sends no credential to a provider that takes none, and reasoning off as none', async () => {
    const { completion, fetch } = client();
    await completion.complete({
      route: 'local',
      model: 'qwen',
      messages: [{ role: 'user', content: 'hi' }],
      effort: 'none',
    });
    const request = sent(fetch);
    expect(request.headers['authorization']).toBeUndefined();
    expect(request.body['reasoning_effort']).toBe('none');
  });

  it('refuses an effort on a format its kind has not built', async () => {
    const { completion } = client();
    await expect(
      completion.complete({ route: 'gateway', model: 'o/thinker', messages: [], effort: 'low' }),
    ).rejects.toThrow(/has no 'responses' format built/);
  });

  it('speaks Responses: instructions apart, reasoning.effort, max_output_tokens', async () => {
    const { completion, fetch } = client(KEYED, {
      id: 'resp-1',
      model: 'qwen',
      output: [
        { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'hmm' }] },
        { type: 'message', content: [{ type: 'output_text', text: 'PONG' }] },
      ],
      usage: { input_tokens: 50, output_tokens: 3, input_tokens_details: { cached_tokens: 10 } },
    });
    const reply = await completion.complete({
      route: 'splash_responses',
      model: 'qwen',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'ping' },
      ],
      jsonSchema: { name: 'p', schema: { type: 'object' } },
      maxOutputTokens: 64,
      effort: 'none',
    });
    const request = sent(fetch);
    expect(request.url).toBe('https://splash.test/v1/responses');
    expect(request.headers['authorization']).toBeUndefined();
    expect(request.body).toEqual({
      reasoning: { effort: 'none' },
      max_output_tokens: 64,
      text: { format: { type: 'json_schema', name: 'p', schema: { type: 'object' } } },
      model: 'qwen',
      instructions: 'be brief',
      input: [{ role: 'user', content: 'ping' }],
    });
    expect(reply).toEqual({
      content: 'PONG',
      responseId: 'resp-1',
      answeredModel: 'qwen',
      inputTokens: 50,
      cachedInputTokens: 10,
      outputTokens: 3,
    });
  });

  it('speaks Anthropic Messages: /v1/messages on the root, x-api-key, adaptive thinking', async () => {
    const env = { ROGO_PROVIDER_SPLASH_MESSAGES_KEY: 'sk-m' };
    const { completion, fetch } = client(env, {
      id: 'msg-1',
      model: 'qwen',
      content: [
        { type: 'thinking', thinking: 'hmm', signature: '' },
        { type: 'text', text: 'PONG' },
      ],
      usage: { input_tokens: 40, output_tokens: 5, cache_read_input_tokens: 8 },
    });
    const reply = await completion.complete({
      route: 'splash_messages',
      model: 'qwen',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'ping' },
      ],
      jsonSchema: { name: 'p', schema: { type: 'object' } },
      effort: 'high',
    });
    const request = sent(fetch);
    expect(request.url).toBe('https://splash.test/v1/messages');
    expect(request.headers).toEqual({
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': 'sk-m',
    });
    // No schema field: Ask states it in its system message and checks the reply.
    expect(request.body).toEqual({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
      max_tokens: 4096,
      top_k: 20,
      model: 'qwen',
      system: 'be brief',
      messages: [{ role: 'user', content: 'ping' }],
    });
    expect(reply).toMatchObject({ content: 'PONG', inputTokens: 48, cachedInputTokens: 8 });

    await completion.complete({
      route: 'splash_messages',
      model: 'qwen',
      messages: [{ role: 'user', content: 'ping' }],
      effort: 'none',
    });
    const [, init] = fetch.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ thinking: { type: 'disabled' } });
  });

  it('has a route only for an enabled provider with a URL, billed only while its key is set', async () => {
    const { completion } = client();
    expect(await completion.hasRoute('gateway')).toBe(true);
    expect(await completion.hasRoute('off')).toBe(false);
    expect(await completion.hasRoute('nourl')).toBe(false);
    expect(await completion.hasRoute('nobody')).toBe(false);
    expect(await completion.routeIsBilled('gateway')).toBe(true);
    expect(await completion.routeIsBilled('local')).toBe(false);
    expect(await client({}).completion.routeIsBilled('gateway')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Per wire and per kind (moved from the jev 0.7 providers baseline): one keyed provider per
// wire, its headers and an entry's headers and settings on each.
// ---------------------------------------------------------------------------

const WIRES = ['chat_completions', 'responses', 'anthropic_messages'] as const;

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

function completionOver(
  providers: readonly FakeProvider[],
  entries: readonly FakeModelEntry[],
  env: NodeJS.ProcessEnv,
  answer: () => Response = () => Response.json({}),
) {
  const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(answer()));
  const registry = new FakeProviderRegistry({ providers, entries });
  const completion = new ProviderCompletion({ registry, env, fetch });
  const sentAt = (index = 0) => {
    const call = fetch.mock.calls.at(index);
    if (call === undefined) throw new Error(`no call ${String(index)}`);
    const [input, init = {}] = call;
    return {
      url: urlOf(input),
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
    };
  };
  return { completion, fetch, sent: sentAt };
}

const TURNS = [
  { role: 'user' as const, content: 'ping' },
  { role: 'assistant' as const, content: 'pong' },
  { role: 'user' as const, content: 'again' },
];

function onWire(wire: Wire, baseURL: string): { provider: FakeProvider; entry: FakeModelEntry } {
  return {
    provider: {
      id: 'p',
      kind: 'openai_compatible',
      baseURL,
      wire,
      keyed: true,
      settings: { headers: { 'X-Title': 'rogo' } },
    },
    entry: {
      id: 'e-1',
      providerId: 'p',
      servedName: 'm',
      label: 'm',
      family: 'qwen',
      contextWindow: null,
      settings: { body: { temperature: 0.5 }, headers: { 'X-Entry': 'e' } },
    },
  };
}

const KEY = { ROGO_PROVIDER_P_KEY: 'sk-p' };

describe('ProviderCompletion per wire', () => {
  it("puts the entry's settings over what Rogo derives, never over the model or the messages", async () => {
    const { provider } = onWire('chat_completions', 'https://p.test/v1');
    const { completion, sent: sentAt } = completionOver(
      [provider],
      [
        {
          id: 'e-2',
          providerId: 'p',
          servedName: 'm',
          label: 'm',
          family: null,
          contextWindow: null,
          // Refused on save (`model`, `messages` are a run's); here as if a row held them.
          settings: { body: { max_tokens: 99, model: ['other'], messages: [] } },
        },
      ],
      KEY,
    );
    await completion.complete({ route: 'p', model: 'm', messages: TURNS, maxOutputTokens: 300 });
    expect(sentAt().body).toEqual({ max_tokens: 99, model: 'm', messages: TURNS });
  });

  it.each(WIRES)('sends no credential on %s when the key is missing or not taken', async (wire) => {
    const { provider, entry } = onWire(wire, 'https://p.test/v1');
    const missing = completionOver([provider], [entry], {});
    await missing.completion.complete({ route: 'p', model: 'm', messages: TURNS });
    const notTaken = completionOver([{ ...provider, keyed: false }], [entry], KEY);
    await notTaken.completion.complete({ route: 'p', model: 'm', messages: TURNS });
    for (const request of [missing.sent(), notTaken.sent()]) {
      expect(request.headers).not.toHaveProperty('authorization');
      expect(request.headers).not.toHaveProperty('x-api-key');
    }
  });

  it.each(
    WIRES,
  )('refuses a non-2xx answer on %s, naming the provider and the status', async (wire) => {
    const { provider, entry } = onWire(wire, 'https://p.test/v1');
    const { completion } = completionOver([provider], [entry], KEY, () =>
      Response.json({ error: 'down' }, { status: 503 }),
    );
    await expect(completion.complete({ route: 'p', model: 'm', messages: TURNS })).rejects.toThrow(
      "Provider 'p' answered 503",
    );
  });

  // run-logging 2.8: the provider's own reason is kept, bounded and scrubbed, on the error.
  it('keeps a bounded, scrubbed quote of a non-2xx body as the error evidence', async () => {
    const { provider, entry } = onWire('chat_completions', 'https://p.test/v1');
    const reason = `{"error":{"message":"model m not found","key":"sk-ant-api03-${'a'.repeat(40)}"}}`;
    const padded = `${reason}${' '.repeat(10_000)}`;
    const { completion } = completionOver(
      [provider],
      [entry],
      KEY,
      () => new Response(padded, { status: 404 }),
    );
    const failure = await completion.complete({ route: 'p', model: 'm', messages: TURNS }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ProviderAnswerError);
    expect(failure).toMatchObject({ providerId: 'p', status: 404 });
    const evidence = (failure as ProviderAnswerError).evidence ?? '';
    expect(evidence).toContain('model m not found');
    expect(evidence).not.toContain('a'.repeat(40));
    expect(evidence.length).toBeLessThanOrEqual(4096);
  });

  it('reads each wire’s reply back into one shape', async () => {
    const replies = new Map<Wire, unknown>([
      [
        'chat_completions',
        {
          id: 'c-1',
          model: 'mc',
          choices: [{ message: { content: 'C' } }],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 2,
            prompt_tokens_details: { cached_tokens: 4 },
          },
        },
      ],
      [
        'responses',
        {
          id: 'r-1',
          model: 'mr',
          output: [
            { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'hmm' }] },
            {
              type: 'message',
              content: [{ type: 'output_text', text: 'R1' }, { type: 'refusal' }],
            },
            { type: 'message', content: [{ type: 'output_text', text: 'R2' }] },
          ],
          usage: { input_tokens: 20, output_tokens: 3, input_tokens_details: { cached_tokens: 5 } },
        },
      ],
      [
        'anthropic_messages',
        {
          id: 'a-1',
          model: 'ma',
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'A1' },
            { type: 'text', text: 'A2' },
          ],
          usage: { input_tokens: 30, output_tokens: 4, cache_read_input_tokens: 6 },
        },
      ],
    ]);
    const expected = new Map<Wire, unknown>([
      [
        'chat_completions',
        {
          content: 'C',
          responseId: 'c-1',
          answeredModel: 'mc',
          inputTokens: 10,
          cachedInputTokens: 4,
          outputTokens: 2,
        },
      ],
      [
        'responses',
        {
          content: 'R1R2',
          responseId: 'r-1',
          answeredModel: 'mr',
          inputTokens: 20,
          cachedInputTokens: 5,
          outputTokens: 3,
        },
      ],
      [
        // Anthropic counts cache reads apart from input_tokens: they are added.
        'anthropic_messages',
        {
          content: 'A1A2',
          responseId: 'a-1',
          answeredModel: 'ma',
          inputTokens: 36,
          cachedInputTokens: 6,
          outputTokens: 4,
        },
      ],
    ]);
    for (const wire of WIRES) {
      const { provider, entry } = onWire(wire, 'https://p.test/v1');
      const { completion } = completionOver([provider], [entry], KEY, () =>
        Response.json(replies.get(wire)),
      );
      expect(await completion.complete({ route: 'p', model: 'm', messages: TURNS })).toEqual(
        expected.get(wire),
      );
      // An empty answer is an empty reply, never a throw.
      const empty = completionOver([provider], [entry], KEY, () => Response.json({}));
      expect(await empty.completion.complete({ route: 'p', model: 'm', messages: TURNS })).toEqual({
        content: '',
        responseId: null,
        answeredModel: null,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
      });
    }
  });
});

describe("ProviderCompletion: each kind's reasoning spelling", () => {
  // Per kind × built wire: the fields `high` and `none` add to the body.
  const SPELLED: readonly [ProviderKind, Wire, unknown, unknown][] = [
    [
      'openai_compatible',
      'chat_completions',
      { reasoning_effort: 'high' },
      { reasoning_effort: 'none' },
    ],
    [
      'openai_compatible',
      'responses',
      { reasoning: { effort: 'high' } },
      { reasoning: { effort: 'none' } },
    ],
    [
      'openai_compatible',
      'anthropic_messages',
      { thinking: { type: 'adaptive' }, output_config: { effort: 'high' } },
      { thinking: { type: 'disabled' } },
    ],
    [
      'openrouter',
      'chat_completions',
      { reasoning: { effort: 'high' } },
      { reasoning: { effort: 'none' } },
    ],
    ['alibaba', 'chat_completions', { enable_thinking: true }, { enable_thinking: false }],
    ['ollama', 'chat_completions', { reasoning_effort: 'high' }, { reasoning_effort: 'none' }],
  ];

  const ROGO_FIELDS = new Set(['model', 'messages', 'input', 'max_tokens']);

  it.each(SPELLED)('%s on %s', async (kind, wire, high, none) => {
    const { completion, sent: sentAt } = completionOver(
      [{ id: 'p', kind, baseURL: 'https://p.test/v1', wire }],
      [],
      {},
    );
    await completion.complete({ route: 'p', model: 'm', messages: TURNS, effort: 'high' });
    await completion.complete({ route: 'p', model: 'm', messages: TURNS, effort: 'none' });
    const reasoning = (index: number) =>
      Object.fromEntries(
        Object.entries(sentAt(index).body).filter(([key]) => !ROGO_FIELDS.has(key)),
      );
    expect(reasoning(0)).toEqual(high);
    expect(reasoning(1)).toEqual(none);
  });

  it("sends an Alibaba provider's workspace as its header", async () => {
    const { completion, sent: sentAt } = completionOver(
      [
        {
          id: 'p',
          kind: 'alibaba',
          baseURL: 'https://dashscope.test/compatible-mode/v1',
          account: { workspace: 'ws-1' },
        },
      ],
      [],
      {},
    );
    await completion.complete({ route: 'p', model: 'qwen', messages: TURNS });
    expect(sentAt().url).toBe('https://dashscope.test/compatible-mode/v1/chat/completions');
    expect(sentAt().headers).toEqual({
      'content-type': 'application/json',
      'X-DashScope-WorkSpace': 'ws-1',
    });
  });

  it('refuses an effort on a format the kind has not built, and sends the call without one', async () => {
    const {
      completion,
      fetch,
      sent: sentAt,
    } = completionOver(
      [{ id: 'p', kind: 'openrouter', baseURL: 'https://or.test/api/v1' }],
      [
        {
          id: 'e-r',
          providerId: 'p',
          servedName: 'o/r',
          label: 'r',
          family: null,
          contextWindow: null,
          wire: 'responses',
        },
      ],
      {},
    );
    await expect(
      completion.complete({ route: 'p', model: 'o/r', messages: TURNS, effort: 'low' }),
    ).rejects.toThrow(
      "Provider kind 'openrouter' has no 'responses' format built: no way to send an effort.",
    );
    expect(fetch).not.toHaveBeenCalled();
    await completion.complete({ route: 'p', model: 'o/r', messages: TURNS });
    expect(sentAt().url).toBe('https://or.test/api/v1/responses');
    expect(sentAt().body).toEqual({ model: 'o/r', input: TURNS });
  });
});
