import type {
  CompletionTarget,
  PreparedCompletion,
} from '../../core/ask/ports/CompletionResolver.port.js';
// Rogo's own one-shot calls, on the provider layer
// (_plans/llm-provider-design/design.md, D13; implementation plan 5.2): one
// request to a model and its reply — Ask's seam, no tools, no session, no
// harness. The model is named by its key, `<provider id>/<served name>`, and
// everything about how to reach it comes from the provider rows through the
// registry: the URL, the wire, how its kind spells reasoning there, the
// entry's request settings (plan 5b) and the headers (D3), the account headers
// its kind adds (R8). The credential is the box's `ROGO_PROVIDER_<ID>_KEY`,
// read per call, sent only to the provider's own URL and never logged.
//
// Every wire is built (D6, plan 6.1–6.2): Chat Completions, Responses and
// Anthropic Messages. On Anthropic Messages the URL is the host root, as that
// convention has it (`/v1/messages` is appended), the key goes in `x-api-key`,
// and no structured-output field is sent: Ask states the schema in its system
// message and checks the reply itself.
//
// System One (a decision model's typed-decision API, jev 2.1) is not text: a
// route on it is refused with a clear error, so Ask can never be pointed at Jev.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Effort } from '../../../agent-execution/core/domain/execution-profile.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import type {
  CompletionMessage,
  CompletionReply,
  CompletionRequest,
  IModelCompletion,
} from '../../core/ask/ports/ModelCompletion.port.js';
import type { ReasoningStyle } from '../../core/domain/providers/kinds.js';
import { providerKeyEnv, type Wire } from '../../core/domain/providers/provider.js';
import type { ModelRoute } from '../../core/domain/providers/route.js';
import type { IProviderRegistry } from '../../core/ports/ProviderRegistry.port.js';

// A provider answered a request with a non-2xx status. The message names the provider and the
// status; `evidence` is a bounded, secret-scrubbed quote of the body (`failureEvidence`), which an
// error serializer logs beside it — never the body whole (run-logging 2.8).
export class ProviderAnswerError extends Error {
  readonly evidence: string | undefined;

  constructor(
    readonly providerId: string,
    readonly status: number,
    body: string,
  ) {
    super(`Provider '${providerId}' answered ${String(status)}`);
    this.name = 'ProviderAnswerError';
    this.evidence = failureEvidence(body);
  }
}

// The version header every Anthropic Messages request carries.
const ANTHROPIC_VERSION = '2023-06-01';
// Anthropic Messages requires a cap; used when neither the request nor the
// entry names one.
const MESSAGES_DEFAULT_MAX_TOKENS = 4096;

// How each style is told how hard to think (D5). `none` is sent, never left
// out: for some providers a missing effort means thinking on (R21); on
// Anthropic Messages it is thinking disabled.
const REASONING: Readonly<Record<ReasoningStyle, (effort: Effort) => Record<string, unknown>>> = {
  reasoning_effort: (effort) => ({ reasoning_effort: effort }),
  openrouter_reasoning: (effort) => ({ reasoning: { effort } }),
  qwen_thinking: (effort) => ({ enable_thinking: effort !== 'none' }),
  responses_effort: (effort) => ({ reasoning: { effort } }),
  adaptive_thinking: (effort) =>
    effort === 'none'
      ? { thinking: { type: 'disabled' } }
      : { thinking: { type: 'adaptive' }, output_config: { effort } },
};

// The effort in the route's spelling; nothing when the request names none. A
// kind with no spelling on the route's wire cannot be sent one.
function reasoningOf(route: ModelRoute, effort: Effort | undefined): Record<string, unknown> {
  if (effort === undefined) return {};
  if (route.reasoning === null) {
    throw new Error(
      `Provider kind '${route.kind}' has no '${route.wire}' format built: no way to send an effort.`,
    );
  }
  return REASONING[route.reasoning](effort);
}

function trimmed(base: string): string {
  let out = base;
  while (out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

// The system messages as one text; the rest as the conversation.
function splitSystem(messages: readonly CompletionMessage[]): {
  system: string | null;
  turns: CompletionMessage[];
} {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content);
  return {
    system: system.length === 0 ? null : system.join('\n\n'),
    turns: messages.filter((m) => m.role !== 'system'),
  };
}

// One wire's request and reply, in its own shapes.
interface WireCall {
  url(base: string): string;
  auth(key: string): Record<string, string>;
  readonly headers: Readonly<Record<string, string>>;
  body(request: CompletionRequest, route: ModelRoute): Record<string, unknown>;
  reply(body: unknown): CompletionReply;
}

interface ChatCompletionBody {
  id?: string;
  model?: string;
  choices?: { message?: { content?: string | null } }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

interface ResponsesBody {
  id?: string;
  model?: string;
  output?: { type?: string; content?: { type?: string; text?: string }[] }[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
  };
}

interface MessagesBody {
  id?: string;
  model?: string;
  content?: { type?: string; text?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
}

interface Counted {
  readonly content: string;
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

function replyOf(fields: { id?: string; model?: string }, counted: Counted): CompletionReply {
  return {
    content: counted.content,
    responseId: fields.id ?? null,
    answeredModel: fields.model ?? null,
    inputTokens: counted.input,
    cachedInputTokens: Math.min(counted.input, counted.cached),
    outputTokens: counted.output,
  };
}

const bearer = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` });

// The wires a text request can go out on.
type TextWire = Exclude<Wire, 'system_one'>;

// What Rogo derives comes first, then the entry's settings over it (plan 5b),
// checked against its kind and model on save; the model and the conversation
// are Rogo's alone — the settings schema refuses them on save.
const WIRE_CALLS: Readonly<Record<TextWire, WireCall>> = {
  chat_completions: {
    url: (base) => `${base}/chat/completions`,
    auth: bearer,
    headers: {},
    body: (request, route) => ({
      ...reasoningOf(route, request.effort),
      ...(request.maxOutputTokens !== undefined && { max_tokens: request.maxOutputTokens }),
      ...(request.jsonSchema !== undefined && {
        response_format: {
          type: 'json_schema',
          json_schema: { name: request.jsonSchema.name, schema: request.jsonSchema.schema },
        },
      }),
      ...route.body,
      model: route.servedName,
      messages: request.messages,
    }),
    reply: (body) => {
      const reply = body as ChatCompletionBody;
      return replyOf(reply, {
        content: reply.choices?.[0]?.message?.content ?? '',
        input: reply.usage?.prompt_tokens ?? 0,
        cached: reply.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        output: reply.usage?.completion_tokens ?? 0,
      });
    },
  },
  responses: {
    url: (base) => `${base}/responses`,
    auth: bearer,
    headers: {},
    body: (request, route) => {
      const { system, turns } = splitSystem(request.messages);
      return {
        ...reasoningOf(route, request.effort),
        ...(request.maxOutputTokens !== undefined && {
          max_output_tokens: request.maxOutputTokens,
        }),
        ...(request.jsonSchema !== undefined && {
          text: {
            format: {
              type: 'json_schema',
              name: request.jsonSchema.name,
              schema: request.jsonSchema.schema,
            },
          },
        }),
        ...route.body,
        model: route.servedName,
        ...(system !== null && { instructions: system }),
        input: turns.map((m) => ({ role: m.role, content: m.content })),
      };
    },
    reply: (body) => {
      const reply = body as ResponsesBody;
      const content = (reply.output ?? [])
        .filter((item) => item.type === 'message')
        .flatMap((item) => item.content ?? [])
        .filter((part) => part.type === 'output_text')
        .map((part) => part.text ?? '')
        .join('');
      return replyOf(reply, {
        content,
        input: reply.usage?.input_tokens ?? 0,
        cached: reply.usage?.input_tokens_details?.cached_tokens ?? 0,
        output: reply.usage?.output_tokens ?? 0,
      });
    },
  },
  anthropic_messages: {
    url: (base) => `${base}/v1/messages`,
    auth: (key) => ({ 'x-api-key': key }),
    headers: { 'anthropic-version': ANTHROPIC_VERSION },
    body: (request, route) => {
      const { system, turns } = splitSystem(request.messages);
      return {
        ...reasoningOf(route, request.effort),
        max_tokens: request.maxOutputTokens ?? MESSAGES_DEFAULT_MAX_TOKENS,
        ...route.body,
        model: route.servedName,
        ...(system !== null && { system }),
        messages: turns,
      };
    },
    reply: (body) => {
      const reply = body as MessagesBody;
      const content = (reply.content ?? [])
        .filter((part) => part.type === 'text')
        .map((part) => part.text ?? '')
        .join('');
      // Anthropic counts cache reads apart from `input_tokens`.
      const cached = reply.usage?.cache_read_input_tokens ?? 0;
      return replyOf(reply, {
        content,
        input: (reply.usage?.input_tokens ?? 0) + cached,
        cached,
        output: reply.usage?.output_tokens ?? 0,
      });
    },
  },
};

export interface ProviderCompletionOptions {
  readonly registry: Pick<IProviderRegistry, 'route' | 'provider'>;
  // Where a provider's credential is read, by its derived name; per call.
  readonly env: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
}

export class ProviderCompletion implements IModelCompletion {
  hostsTools(_route: string): boolean {
    return false;
  }

  private readonly fetch: typeof fetch;

  constructor(private readonly options: ProviderCompletionOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  private key(route: Pick<ModelRoute, 'keyEnv'>): string | null {
    const value = new Map(Object.entries(this.options.env)).get(route.keyEnv);
    return value === undefined || value === '' ? null : value;
  }

  async hasRoute(route: string): Promise<boolean> {
    const provider = await this.options.registry.provider(route);
    return provider?.baseURL != null && !provider.disabled;
  }

  async routeIsBilled(route: string): Promise<boolean> {
    const provider = await this.options.registry.provider(route);
    if (provider?.baseURL == null || provider.disabled || !provider.keyed) return false;
    return this.key({ keyEnv: providerKeyEnv(provider.id) }) !== null;
  }

  async prepare(requested: CompletionTarget): Promise<PreparedCompletion | null> {
    const target = Object.freeze({ ...requested });
    if (!(await this.hasRoute(target.route))) return null;
    const route = structuredClone(
      await this.options.registry.route(`${target.route}/${target.model}`),
    );
    return {
      target,
      capabilities: Object.freeze({
        selection: 'configured',
        wire: route.wire,
        evidenceTools: false,
        restrictedTools: false,
        disabledProjectSettings: false,
        dataOnlyTools: false,
        readOnly: null,
        harness: null,
        turnCapUnit: null,
        contextWindow: route.entry?.contextWindow ?? null,
      }),
      complete: (request) => this.completeRoute({ ...request, ...target }, route),
    };
  }

  async complete(request: CompletionRequest): Promise<CompletionReply> {
    const route = await this.options.registry.route(`${request.route}/${request.model}`);
    return this.completeRoute(request, route);
  }

  private async completeRoute(
    request: CompletionRequest,
    route: ModelRoute,
  ): Promise<CompletionReply> {
    if (route.wire === 'system_one') {
      throw new Error(
        `Model '${route.providerId}/${route.servedName}' speaks System One, a decision model's typed API: it answers decide(), not a text request.`,
      );
    }
    const call = WIRE_CALLS[route.wire];
    const key = route.keyed ? this.key(route) : null;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...call.headers,
      ...route.headers,
      // Last: the credential is always the env's (D2, D3).
      ...(key !== null && call.auth(key)),
    };
    const res = await this.fetch(call.url(trimmed(route.baseURL)), {
      method: 'POST',
      headers,
      body: JSON.stringify(call.body(request, route)),
      ...(request.signal !== undefined && { signal: request.signal }),
    });
    if (!res.ok) {
      // The body is the provider's own reason (a refused key, an unknown model, a rate limit):
      // kept, bounded and scrubbed, on the error (run-logging 2.8).
      const body = await res.text().catch((error: unknown) => {
        return `(the body could not be read: ${errorMessage(error, 'unknown')})`;
      });
      throw new ProviderAnswerError(route.providerId, res.status, body);
    }
    return call.reply(await res.json());
  }
}
