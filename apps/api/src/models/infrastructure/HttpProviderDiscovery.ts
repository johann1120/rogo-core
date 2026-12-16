// "Fetch models" over HTTP (_plans/llm-provider-design/design.md, D3): the
// OpenAI-style `GET <url>/models` every provider kind Rogo knows answers —
// `{ data: [{ id, name?, context_length? }] }`. Splash and OpenRouter both
// give `context_length`; OpenRouter also nests one under `top_provider`, which
// is read when the top-level one is missing. OpenRouter also lists each
// model's `supported_parameters` — what it takes (plan 5b.3); Splash lists none.
//
// TypeSafe lists `{ models: [{ name, description, release_date }] }` instead
// (its kind's `modelList`, jev 2.1); a name is the served name, and no window is
// given.
//
// On Anthropic Messages the URL is the host root, so the list is
// `GET <url>/v1/models` (plan 6.2). An Ollama provider's list gives no window:
// each model's comes from `POST <root>/api/show` (`ollama.ts`, plan 6.3), and
// it answers on `GET <root>/api/version`.
//
// The credential is the box's `ROGO_PROVIDER_<ID>_KEY`, read per call like the
// harnesses and the pricer read it, and sent only to the provider's own URL,
// only when the provider is keyed. It is never returned, logged, or put in an
// error.

import type { DiscoveredModel } from '@rogo/api-schemas';
import { getLogger } from '../../logger.js';
import { httpStatusClass } from '../core/domain/providers/errors.js';
import { providerKind } from '../core/domain/providers/kinds.js';

import { providerKeyEnv } from '../core/domain/providers/provider.js';
import {
  type DiscoveryTarget,
  type IProviderDiscovery,
  ProviderUnreachableError,
} from '../core/ports/ProviderDiscovery.port.js';
import { numCtxOf, ollamaRoot } from './ollama.js';

export interface HttpProviderDiscoveryOptions {
  // Where a provider's credential is read, by the variable its id derives.
  readonly env: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

// What a provider's answer may quote back in an error.
const BODY_EXCERPT = 300;
// The version header an Anthropic Messages endpoint is asked with.
const ANTHROPIC_VERSION = '2023-06-01';

interface ListedModel {
  id?: unknown;
  name?: unknown;
  context_length?: unknown;
  top_provider?: { context_length?: unknown } | null;
  supported_parameters?: unknown;
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item): item is string => typeof item === 'string')
    ? value
    : null;
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function discovered(item: ListedModel): DiscoveredModel | null {
  if (typeof item.id !== 'string' || item.id === '') return null;
  return {
    servedName: item.id,
    name: typeof item.name === 'string' && item.name !== '' ? item.name : null,
    contextWindow:
      positiveInt(item.context_length) ?? positiveInt(item.top_provider?.context_length),
    supportedParameters: stringList(item.supported_parameters),
  };
}

// TypeSafe's list: each model by its name, which is what a request names it by.
function namedModels(url: string, body: unknown): DiscoveredModel[] {
  const models = (body as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) {
    throw new ProviderUnreachableError(
      url,
      `GET ${url} did not answer with a { models: [...] } model list.`,
    );
  }
  return models.flatMap((item: unknown) => {
    const name = (item as { name?: unknown } | null)?.name;
    if (typeof name !== 'string' || name === '') return [];
    return [{ servedName: name, name: null, contextWindow: null, supportedParameters: null }];
  });
}

function modelsUrl(provider: DiscoveryTarget): string {
  let base = provider.baseURL;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return provider.wire === 'anthropic_messages' ? `${base}/v1/models` : `${base}/models`;
}

export class HttpProviderDiscovery implements IProviderDiscovery {
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: HttpProviderDiscoveryOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private key(providerId: string): string | null {
    const value = new Map(Object.entries(this.options.env)).get(providerKeyEnv(providerId));
    return value === undefined || value === '' ? null : value;
  }

  keySet(providerId: string): boolean {
    return this.key(providerId) !== null;
  }

  async models(provider: DiscoveryTarget): Promise<DiscoveredModel[]> {
    const url = modelsUrl(provider);
    const key = provider.keyed ? this.key(provider.id) : null;
    const body = await this.send('GET', url, provider, key);
    if (providerKind(provider.kind).modelList === 'models') return namedModels(url, body);
    const data = (body as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) {
      throw new ProviderUnreachableError(
        url,
        `GET ${url} did not answer with a { data: [...] } model list.`,
      );
    }
    const models = data.flatMap((item: unknown) => {
      const model = typeof item === 'object' && item !== null ? discovered(item) : null;
      return model === null ? [] : [model];
    });
    if (provider.kind !== 'ollama') return models;
    return Promise.all(
      models.map(async (model) => ({
        ...model,
        contextWindow: await this.ollamaWindow(provider, key, model.servedName),
      })),
    );
  }

  async answers(provider: DiscoveryTarget): Promise<void> {
    if (provider.kind === 'ollama') {
      const key = provider.keyed ? this.key(provider.id) : null;
      await this.send('GET', `${ollamaRoot(provider.baseURL)}/api/version`, provider, key);
      return;
    }
    await this.models(provider);
  }

  // The window Ollama serves the model at: its `num_ctx`, or null when its
  // Modelfile sets none.
  private async ollamaWindow(
    provider: DiscoveryTarget,
    key: string | null,
    model: string,
  ): Promise<number | null> {
    const shown = await this.send(
      'POST',
      `${ollamaRoot(provider.baseURL)}/api/show`,
      provider,
      key,
      {
        model,
      },
    );
    return numCtxOf((shown as { parameters?: unknown } | null)?.parameters);
  }

  private async send(
    method: 'GET' | 'POST',
    url: string,
    provider: DiscoveryTarget,
    key: string | null,
    body?: unknown,
  ): Promise<unknown> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (key !== null) {
      if (provider.wire === 'anthropic_messages') headers['x-api-key'] = key;
      else headers['authorization'] = `Bearer ${key}`;
    }
    if (provider.wire === 'anthropic_messages') headers['anthropic-version'] = ANTHROPIC_VERSION;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await this.fetch(url, {
        method,
        headers,
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new ProviderUnreachableError(
        url,
        `${method} ${url} failed: ${reason(error, this.timeoutMs)}`,
        error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'unreachable',
      );
    }
    const text = await res.text().catch((error: unknown) => {
      getLogger().debug({ err: error, url }, 'provider.discovery.body_unread');
      return '';
    });
    if (!res.ok) {
      const excerpt = text.trim().slice(0, BODY_EXCERPT);
      const quoted = excerpt === '' ? '.' : `: ${excerpt}`;
      throw new ProviderUnreachableError(
        url,
        `${method} ${url} answered ${String(res.status)}${quoted}`,
        httpStatusClass(res.status),
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ProviderUnreachableError(
        url,
        `${method} ${url} did not answer with JSON.`,
        'server_error',
      );
    }
  }
}

// Node's fetch says only "fetch failed"; what failed (a refused connection, a
// name that does not resolve) is its cause.
function reason(error: unknown, timeoutMs: number): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError') return `no answer within ${String(timeoutMs / 1000)} s.`;
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
  return `${error.message}${cause}`;
}
