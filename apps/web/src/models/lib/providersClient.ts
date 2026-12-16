// Providers and their model entries, from the browser (_plans/llm-provider-design/design.md,
// D2, D3, D15): `/api/providers`, `/api/model-entries`. The Providers page reads the list on
// the server; from here it adds a provider or an entry, edits one (an edit of `disabled`
// disables or enables it), searches what a provider serves, and reads a provider's history.
// Nothing is ever deleted, and no key is ever sent: a provider's key is
// `ROGO_PROVIDER_<ID>_KEY` in the box's env, named from its id.

import {
  type CreateModelEntryBody,
  type CreateProviderBody,
  type DiscoveredModel,
  type ModelEntry,
  modelEntrySavedSchema,
  type PresetWritten,
  type Provider,
  type ProviderChange,
  presetWrittenSchema,
  type UpdateModelEntryBody,
  type UpdateProviderBody,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { type BrowserApi, BrowserApiError, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

/** The env variable a provider's key is read from, named from its id (D2). */
export function keyEnvOf(providerId: string): string {
  return `ROGO_PROVIDER_${providerId.toUpperCase()}_KEY`;
}

export async function addProvider(api: BrowserApi, body: CreateProviderBody): Promise<Provider> {
  const envelope = await browserFetch<Envelope<Provider>>(api, '/api/providers', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return envelope.data;
}

// What is sent changes, the rest stays; `{ disabled: true }` disables it.
export async function changeProvider(
  api: BrowserApi,
  id: string,
  body: UpdateProviderBody,
): Promise<Provider> {
  const envelope = await browserFetch<Envelope<Provider>>(
    api,
    `/api/providers/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
  );
  return envelope.data;
}

/** The models a provider says it serves matching `q`, at most 50 ("fetch models", D3). */
export async function discoverModels(
  api: BrowserApi,
  providerId: string,
  q: string,
  signal?: AbortSignal,
): Promise<DiscoveredModel[]> {
  const params = new URLSearchParams({ q });
  const envelope = await browserFetch<Envelope<DiscoveredModel[]>>(
    api,
    `/api/providers/${encodeURIComponent(providerId)}/models?${params.toString()}`,
    signal === undefined ? {} : { signal },
  );
  return envelope.data;
}

/**
 * What saving an entry did (D8, plan 5b.3): the entry, and — when the api says — the preset
 * version it wrote on the provider (`null`: none was written, the preset was already this) and
 * why the provider's list of what the model takes could not be read (`null`: it was, or the
 * provider keeps none). Each absent when the api did not say; nothing depends on them.
 */
export interface EntrySaved {
  readonly entry: ModelEntry;
  readonly presetWritten?: PresetWritten;
  readonly catalogueUnread?: string | null;
}

interface EntryEnvelope {
  readonly data: ModelEntry;
  readonly presetWritten?: unknown;
  readonly catalogueUnread?: unknown;
}

function savedOf(envelope: EntryEnvelope): EntrySaved {
  const written = presetWrittenSchema.safeParse(envelope.presetWritten);
  const unread = modelEntrySavedSchema.shape.catalogueUnread.safeParse(envelope.catalogueUnread);
  return {
    entry: envelope.data,
    ...('presetWritten' in envelope && written.success && { presetWritten: written.data }),
    ...('catalogueUnread' in envelope && unread.success && { catalogueUnread: unread.data }),
  };
}

export async function addModelEntry(
  api: BrowserApi,
  providerId: string,
  body: CreateModelEntryBody,
): Promise<EntrySaved> {
  const envelope = await browserFetch<EntryEnvelope>(
    api,
    `/api/providers/${encodeURIComponent(providerId)}/entries`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return savedOf(envelope);
}

export async function changeModelEntry(
  api: BrowserApi,
  id: string,
  body: UpdateModelEntryBody,
): Promise<EntrySaved> {
  const envelope = await browserFetch<EntryEnvelope>(
    api,
    `/api/model-entries/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
  );
  return savedOf(envelope);
}

/** Every recorded change to a provider and its entries, newest first (D15). */
export async function providerHistory(
  api: BrowserApi,
  providerId: string,
  signal?: AbortSignal,
): Promise<ProviderChange[]> {
  const envelope = await browserFetch<Envelope<ProviderChange[]>>(
    api,
    `/api/providers/${encodeURIComponent(providerId)}/history`,
    signal === undefined ? {} : { signal },
  );
  return envelope.data;
}

// ── What a refusal says about a form ────────────────────────────────────────

const issuesSchema = z.array(
  z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() }),
);

/**
 * The body validation's issues (`VALIDATION_FAILED`, zod's `[{ path, message }]`) as
 * `[path, message]` pairs, the first message per path kept. Empty when the failure is not one.
 */
export function validationIssuesOf(error: unknown): [readonly (string | number)[], string][] {
  if (!(error instanceof BrowserApiError) || error.code !== 'VALIDATION_FAILED') return [];
  const issues = issuesSchema.safeParse(error.details);
  return issues.success ? issues.data.map((issue) => [issue.path, issue.message]) : [];
}

/** What a failed request says in words, for the line under a form. */
export function failureWords(error: unknown): string {
  const why = errorMessage(error, 'the request failed');
  return `It was not saved: ${why}.`;
}
