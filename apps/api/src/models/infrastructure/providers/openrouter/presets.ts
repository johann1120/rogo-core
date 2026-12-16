// OpenRouter's presets, read and written over its API
// (_plans/llm-provider-design/design.md, D8; implementation plan 3.2):
//
//   GET  <url>/presets/{slug}
//        → { data: { designated_version: { id, version, config, system_prompt } } };
//          404 when the workspace has no preset by that slug.
//   POST <url>/presets/{slug}/chat/completions
//        → a Chat Completions request body. OpenRouter keeps its configuration
//          fields (`model`, `models`, `temperature`, `provider`…) as a new
//          version, designates it at once, and creates the preset when it does
//          not exist; it answers with the preset and that version.
//
// The body is the version's config (`presetConfigOf`: `{ model, models,
// ...parameters }`), the shape a GET hands back, plus one user message:
// `messages` is required by the request schema and never kept (only a system
// message would be, as the version's system prompt, and Rogo's presets have
// none).
//
// The key: `ROGO_PROVIDER_<ID>_MANAGEMENT_KEY` when the env sets one, else the
// provider's own `ROGO_PROVIDER_<ID>_KEY`, read per call and sent only to the
// provider's own URL, only when the provider is keyed. It is never returned or
// logged, and is cut out of any answer an error quotes.

import { isRecord } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../../logger.js';
import { httpStatusClass } from '../../../core/domain/providers/errors.js';
import type {
  DesignatedPreset,
  PresetConfig,
  PresetTarget,
} from '../../../core/domain/providers/presets.js';
import {
  providerKeyEnv,
  providerManagementKeyEnv,
} from '../../../core/domain/providers/provider.js';
import { type IProviderPresets, PresetApiError } from '../../../core/ports/ProviderPresets.port.js';

export interface OpenRouterPresetsOptions {
  // Where a provider's keys are read, by the variables its id derives.
  readonly env: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

// What an answer may quote back in an error.
const BODY_EXCERPT = 300;

// The one message a write carries, because the request schema requires one.
const WRITE_MESSAGES = [{ role: 'user', content: 'Preset written by Rogo.' }] as const;

// A successful answer: its status and its JSON body. A GET's 404 (the
// workspace has no preset by that slug) comes back as one, with no body.
interface Answer {
  readonly status: number;
  readonly body: unknown;
}

function recordAt(value: unknown, key: string): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const found = new Map(Object.entries(value)).get(key);
  return isRecord(found) ? found : null;
}

function stringAt(value: Record<string, unknown>, key: string): string | null {
  const found = new Map(Object.entries(value)).get(key);
  return typeof found === 'string' && found !== '' ? found : null;
}

function presetsUrl(baseURL: string, slug: string): string {
  let base = baseURL;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return `${base}/presets/${encodeURIComponent(slug)}`;
}

// The designated version out of a preset answer; null when there is none, and
// undefined when the answer is not a preset at all.
function designatedOf(answer: unknown): DesignatedPreset | null | undefined {
  const data = recordAt(answer, 'data');
  if (data === null) return undefined;
  const version = new Map(Object.entries(data)).get('designated_version');
  if (version === null || version === undefined) return null;
  if (!isRecord(version)) return undefined;
  const versionId = stringAt(version, 'id');
  const config = recordAt(version, 'config');
  if (versionId === null || config === null) return undefined;
  const number = new Map(Object.entries(version)).get('version');
  return {
    versionId,
    version: typeof number === 'number' && Number.isInteger(number) ? number : null,
    config,
    systemPrompt: stringAt(version, 'system_prompt'),
  };
}

// A non-2xx answer: the status, and at most 300 characters of what OpenRouter
// said, with the key cut out should the answer echo it.
function refusal(
  request: string,
  url: string,
  status: number,
  text: string,
  key: string | null,
): PresetApiError {
  const said = text.trim();
  const excerpt = (key === null ? said : said.replaceAll(key, '[key]')).slice(0, BODY_EXCERPT);
  const quoted = excerpt === '' ? '.' : `: ${excerpt}`;
  return new PresetApiError(
    url,
    `${request} answered ${String(status)}${quoted}`,
    status,
    httpStatusClass(status),
  );
}

// Node's fetch says only "fetch failed"; what failed is its cause.
function reason(error: unknown, timeoutMs: number): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError') return `no answer within ${String(timeoutMs / 1000)} s.`;
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
  return `${error.message}${cause}`;
}

export class OpenRouterPresets implements IProviderPresets {
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: OpenRouterPresetsOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private key(providerId: string): string | null {
    const env = new Map(Object.entries(this.options.env));
    for (const name of [providerManagementKeyEnv(providerId), providerKeyEnv(providerId)]) {
      const value = env.get(name);
      if (value !== undefined && value !== '') return value;
    }
    return null;
  }

  keySet(providerId: string): boolean {
    return this.key(providerId) !== null;
  }

  async designated(provider: PresetTarget, slug: string): Promise<DesignatedPreset | null> {
    const url = presetsUrl(provider.baseURL, slug);
    const answer = await this.call('GET', url, provider, null);
    if (answer.status === 404) return null;
    const designated = designatedOf(answer.body);
    if (designated === undefined) {
      throw new PresetApiError(
        url,
        `GET ${url} did not answer with a preset.`,
        answer.status,
        'unknown',
      );
    }
    return designated;
  }

  async write(
    provider: PresetTarget,
    slug: string,
    config: PresetConfig,
  ): Promise<{ versionId: string }> {
    const url = `${presetsUrl(provider.baseURL, slug)}/chat/completions`;
    const answer = await this.call('POST', url, provider, { ...config, messages: WRITE_MESSAGES });
    const designated = designatedOf(answer.body);
    if (designated === undefined || designated === null) {
      throw new PresetApiError(
        url,
        `POST ${url} did not answer with the version it wrote.`,
        answer.status,
        'unknown',
      );
    }
    return { versionId: designated.versionId };
  }

  // One request. Every failure but a GET's 404 is a `PresetApiError` naming
  // the URL.
  private async call(
    method: 'GET' | 'POST',
    url: string,
    provider: PresetTarget,
    body: Record<string, unknown> | null,
  ): Promise<Answer> {
    const key = provider.keyed ? this.key(provider.id) : null;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== null) headers['content-type'] = 'application/json';
    if (key !== null) headers['authorization'] = `Bearer ${key}`;
    let res: Response;
    try {
      res = await this.fetch(url, {
        method,
        headers,
        ...(body !== null && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new PresetApiError(
        url,
        `${method} ${url} failed: ${reason(error, this.timeoutMs)}`,
        null,
        timedOut ? 'timeout' : 'unreachable',
      );
    }
    const text = await res.text().catch((error: unknown) => {
      getLogger().debug({ err: error, url }, 'provider.presets.body_unread');
      return '';
    });
    if (method === 'GET' && res.status === 404) return { status: 404, body: null };
    if (!res.ok) throw refusal(`${method} ${url}`, url, res.status, text, key);
    try {
      return { status: res.status, body: JSON.parse(text) as unknown };
    } catch {
      throw new PresetApiError(
        url,
        `${method} ${url} did not answer with JSON.`,
        res.status,
        'server_error',
      );
    }
  }
}
