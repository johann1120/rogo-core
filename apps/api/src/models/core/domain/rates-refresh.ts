// `pnpm prices:refresh` (CR-14): rewrites the rate snapshot from two public price lists, all or
// nothing. Every effect is injected — the fetch, the files, the clock, the output — so the
// rules are tested here and `scripts/prices-refresh.ts` only wires node's.
//
// Per needed model, through the refresh-only id map below:
//   1. LiteLLM's first-party row (`litellm_provider` the model's own vendor) wins when it lists
//      per-token input and output rates; a matching row whose rates do not parse fails the run.
//   2. Otherwise OpenRouter's listing of the model (no key), at its base `pricing`.
//   3. Otherwise the model is missing: every missing model is named and the run fails.
// Where both list a model and disagree, or OpenRouter lists a variant these rates do not model
// (a long-context tier, `:batch`, a flat per-request price), it is printed — never priced.
//
// Fetches run one after the other, each with a 15 s deadline (an abort signal, and a check of the
// clock before its body is accepted), a 32 MiB cap and no retry. Nothing is written unless both
// lists parse, no id is duplicated, every needed model is covered and the new document passes
// `parseRatesSnapshot`. The document goes to a staging file beside the target and is renamed over
// it, so a crash leaves either the old bytes or the new ones. Before anything is written, staging
// files of earlier runs older than an hour are removed; this run removes its own in `finally`.

import path from 'node:path';

import { errorMessage } from '@rogo/api-schemas/primitives';

import {
  decimalOfNumber,
  parseRatesSnapshot,
  RATES_SNAPSHOT_VERSION,
  type RatesSnapshotDocument,
  type SnapshotRateRow,
  tokenRateOf,
} from './model-rates.js';

export const LITELLM_PRICES_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

export const FETCH_DEADLINE_MS = 15_000;
export const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const STALE_STAGING_MS = 60 * 60 * 1000;

// A catalog model's ids in each list, and the LiteLLM provider that makes a row first-party.
export interface SourceIds {
  readonly litellm: string;
  readonly litellmProvider: string;
  readonly openrouter: string;
}

// Refresh-only: nothing prices through these ids. A needed model with no entry is missing.
export const SOURCE_IDS: Readonly<Record<string, SourceIds>> = {
  'gpt-6.3-astra': {
    litellm: 'gpt-6.3-astra',
    litellmProvider: 'openai',
    openrouter: 'openai/gpt-6.3-astra',
  },
  'gpt-6.1-sol': {
    litellm: 'gpt-6.1-sol',
    litellmProvider: 'openai',
    openrouter: 'openai/gpt-6.1-sol',
  },
  'gpt-6-luna': {
    litellm: 'gpt-6-luna',
    litellmProvider: 'openai',
    openrouter: 'openai/gpt-6-luna',
  },
  'grok-4.6': { litellm: 'xai/grok-4.6', litellmProvider: 'xai', openrouter: 'x-ai/grok-4.6' },
};

export interface StagingEntry {
  readonly name: string;
  readonly mtimeMs: number;
}

export interface RefreshFiles {
  // The target's current text, or null when there is none.
  readText(file: string): Promise<string | null>;
  writeText(file: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  // Removes the file; a file already gone is not an error.
  remove(file: string): Promise<void>;
  list(dir: string): Promise<StagingEntry[]>;
}

export interface RefreshDeps {
  readonly target: string;
  readonly neededModels: readonly string[];
  readonly fetch: typeof fetch;
  readonly files: RefreshFiles;
  readonly now: () => number;
  readonly out: (line: string) => void;
  readonly pid: number;
  readonly random: () => string;
  readonly sourceIds?: Readonly<Record<string, SourceIds>>;
  readonly litellmUrl?: string;
  readonly openrouterUrl?: string;
}

export type RefreshResult =
  | { readonly ok: true; readonly document: RatesSnapshotDocument; readonly changed: boolean }
  | { readonly ok: false; readonly problems: string[] };

class RefreshFailed extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('; '));
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// `<target>.<pid>.<random>.tmp`: a staging file of this target, from any run.
function isStaging(name: string, target: string): boolean {
  const prefix = `${path.basename(target)}.`;
  if (!name.startsWith(prefix) || !name.endsWith('.tmp')) return false;
  const [pid = '', random = '', extra] = name.slice(prefix.length, -'.tmp'.length).split('.');
  return extra === undefined && /^\d+$/.test(pid) && /^[A-Za-z0-9]+$/.test(random);
}

// The body, read no further than `max` bytes.
async function cappedText(response: Response, max: number, url: string): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel();
    throw new RefreshFailed([
      `${url} declares ${String(declared)} bytes, over the ${String(max)} cap`,
    ]);
  }
  if (response.body === null) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) throw new RefreshFailed([`${url} sent more than the ${String(max)}-byte cap`]);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// One list, once: a deadline, a cap, no retry. A reply that lands after the deadline is refused
// even when it arrived whole, so a late answer can never be written.
async function fetchJson(deps: RefreshDeps, url: string): Promise<unknown> {
  const started = deps.now();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`no answer within ${String(FETCH_DEADLINE_MS)} ms`));
  }, FETCH_DEADLINE_MS);
  const late = (): boolean => controller.signal.aborted || deps.now() - started > FETCH_DEADLINE_MS;
  try {
    let response: Response;
    try {
      response = await deps.fetch(url, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (error) {
      if (late()) throw new RefreshFailed([`${url} did not answer within 15 s`]);
      throw new RefreshFailed([`${url} could not be fetched: ${errorMessage(error)}`]);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new RefreshFailed([`${url} answered ${String(response.status)}`]);
    }
    const text = await cappedText(response, MAX_SOURCE_BYTES, url);
    if (late()) throw new RefreshFailed([`${url} did not answer within 15 s`]);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // silent-catch-ok: the run fails naming the list that is not JSON
      throw new RefreshFailed([`${url} is not JSON`]);
    }
  } finally {
    clearTimeout(timer);
  }
}

interface Rates {
  readonly prompt: string;
  readonly completion: string;
  readonly cacheRead: string | null;
}

type Read = { readonly rates: Rates } | { readonly malformed: string } | null;

function rateOfNumber(value: unknown): string | null {
  return typeof value === 'number' ? tokenRateOf(decimalOfNumber(value) ?? '') : null;
}

function rateOfText(value: unknown): string | null {
  return typeof value === 'string' ? tokenRateOf(value.trim()) : null;
}

// LiteLLM's first-party row for a model; null when it has none.
function litellmRates(catalogue: ReadonlyMap<string, unknown>, ids: SourceIds): Read {
  if (!catalogue.has(ids.litellm)) return null;
  const row = record(catalogue.get(ids.litellm));
  if (row['litellm_provider'] !== ids.litellmProvider) return null;
  const prompt = rateOfNumber(row['input_cost_per_token']);
  const completion = rateOfNumber(row['output_cost_per_token']);
  const cached = row['cache_read_input_token_cost'];
  const cacheRead = cached === undefined || cached === null ? null : rateOfNumber(cached);
  if (prompt === null || completion === null || (cached != null && cacheRead === null)) {
    return { malformed: `LiteLLM's ${ids.litellm} does not list valid per-token rates` };
  }
  return { rates: { prompt, completion, cacheRead } };
}

function openrouterRates(entry: Record<string, unknown>, id: string): Read {
  const pricing = record(entry['pricing']);
  const prompt = rateOfText(pricing['prompt']);
  const completion = rateOfText(pricing['completion']);
  const cached = pricing['input_cache_read'];
  const cacheRead = cached === undefined || cached === null ? null : rateOfText(cached);
  if (prompt === null || completion === null || (cached != null && cacheRead === null)) {
    return { malformed: `OpenRouter's ${id} does not list valid per-token rates` };
  }
  return { rates: { prompt, completion, cacheRead } };
}

// What OpenRouter lists beside a model's base rates that these rates do not model.
function unsupportedVariants(
  entries: readonly Record<string, unknown>[],
  entry: Record<string, unknown>,
  id: string,
): string[] {
  const pricing = record(entry['pricing']);
  const variants: string[] = [];
  if (Array.isArray(pricing['overrides']) && pricing['overrides'].length > 0) {
    variants.push(`${id}: ${String(pricing['overrides'].length)} long-context tier(s)`);
  }
  const request = rateOfText(pricing['request']);
  if (request !== null && request !== '0') variants.push(`${id}: a flat ${request} per request`);
  for (const other of entries) {
    const otherId = other['id'];
    if (typeof otherId === 'string' && otherId.startsWith(`${id}:`)) variants.push(otherId);
  }
  return variants;
}

function sameRates(a: Rates, b: Rates): boolean {
  return a.prompt === b.prompt && a.completion === b.completion && a.cacheRead === b.cacheRead;
}

function words(rates: Rates): string {
  return `prompt ${rates.prompt}, completion ${rates.completion}, cache read ${rates.cacheRead ?? 'none'}`;
}

function previousRows(text: string | null, today: string): ReadonlyMap<string, SnapshotRateRow> {
  if (text === null) return new Map();
  try {
    const parsed = parseRatesSnapshot(JSON.parse(text), today);
    return parsed.ok ? new Map(parsed.document.rows.map((row) => [row.model, row])) : new Map();
  } catch {
    // silent-catch-ok: an unreadable previous snapshot only means there is no old value to print
    return new Map();
  }
}

interface Sources {
  readonly catalogue: ReadonlyMap<string, unknown>;
  readonly entries: readonly Record<string, unknown>[];
  readonly today: string;
  readonly out: (line: string) => void;
}

type Found =
  | { readonly row: SnapshotRateRow }
  | { readonly problem: string }
  | { readonly missing: true };

// OpenRouter's one listing of the id, null when it has none; a duplicate is a problem.
function routedEntry(
  sources: Sources,
  id: string,
): { readonly entry: Record<string, unknown> | null } | { readonly problem: string } {
  const matches = sources.entries.filter((entry) => entry['id'] === id);
  if (matches.length > 1) return { problem: `OpenRouter lists ${id} more than once` };
  return { entry: matches[0] ?? null };
}

// One needed model's row: LiteLLM's first-party rates, else OpenRouter's, else missing.
function rowFor(model: string, ids: SourceIds, sources: Sources): Found {
  const listing = routedEntry(sources, ids.openrouter);
  if ('problem' in listing) return listing;
  const routed = listing.entry;
  if (routed !== null) {
    for (const variant of unsupportedVariants(sources.entries, routed, ids.openrouter)) {
      sources.out(`unsupported variant, not priced: ${variant}`);
    }
  }
  const first = litellmRates(sources.catalogue, ids);
  const fallback = routed === null ? null : openrouterRates(routed, ids.openrouter);
  if (first !== null && 'malformed' in first) return { problem: first.malformed };
  if (first !== null) {
    if (fallback !== null && 'rates' in fallback && !sameRates(first.rates, fallback.rates)) {
      sources.out(
        `disagreement on ${model}: LiteLLM ${words(first.rates)}; OpenRouter ${words(fallback.rates)}`,
      );
    }
    const at = { source: 'litellm', sourceModel: ids.litellm, asOf: sources.today } as const;
    return { row: { model, ...first.rates, ...at } };
  }
  if (fallback === null) return { missing: true };
  if ('malformed' in fallback) return { problem: fallback.malformed };
  const at = { source: 'openrouter', sourceModel: ids.openrouter, asOf: sources.today } as const;
  return { row: { model, ...fallback.rates, ...at } };
}

function rowsOf(deps: RefreshDeps, litellm: unknown, openrouter: unknown, today: string) {
  const catalogue = new Map(Object.entries(record(litellm)));
  const listed = record(openrouter)['data'];
  if (catalogue.size === 0) throw new RefreshFailed(['LiteLLM listed no models']);
  if (!Array.isArray(listed)) throw new RefreshFailed(['OpenRouter listed no models']);
  const sources: Sources = {
    catalogue,
    entries: listed.map((entry) => record(entry)),
    today,
    out: deps.out,
  };
  const sourceIds = new Map(Object.entries(deps.sourceIds ?? SOURCE_IDS));
  const problems: string[] = [];
  const missing: string[] = [];
  const rows: SnapshotRateRow[] = [];
  for (const model of deps.neededModels) {
    const ids = sourceIds.get(model);
    const found: Found = ids === undefined ? { missing: true } : rowFor(model, ids, sources);
    if ('row' in found) rows.push(found.row);
    else if ('problem' in found) problems.push(found.problem);
    else missing.push(model);
  }
  if (missing.length > 0) {
    problems.push(`priced by neither LiteLLM nor OpenRouter: ${missing.join(', ')}`);
  }
  if (problems.length > 0) throw new RefreshFailed(problems);
  return rows.toSorted((a, b) => a.model.localeCompare(b.model));
}

async function sweepStaging(deps: RefreshDeps): Promise<void> {
  const dir = path.dirname(deps.target);
  for (const entry of await deps.files.list(dir)) {
    if (!isStaging(entry.name, deps.target)) continue;
    if (deps.now() - entry.mtimeMs <= STALE_STAGING_MS) continue;
    await deps.files.remove(path.join(dir, entry.name));
    deps.out(`removed an abandoned staging file: ${entry.name}`);
  }
}

export async function refreshRatesSnapshot(deps: RefreshDeps): Promise<RefreshResult> {
  const today = new Date(deps.now()).toISOString().slice(0, 10);
  const staging = `${deps.target}.${String(deps.pid)}.${deps.random()}.tmp`;
  try {
    await sweepStaging(deps);
    const litellm = await fetchJson(deps, deps.litellmUrl ?? LITELLM_PRICES_URL);
    const openrouter = await fetchJson(deps, deps.openrouterUrl ?? OPENROUTER_MODELS_URL);
    const rows = rowsOf(deps, litellm, openrouter, today);
    const document: RatesSnapshotDocument = {
      version: RATES_SNAPSHOT_VERSION,
      unit: 'usd_per_token',
      rows,
    };
    const checked = parseRatesSnapshot(document, today);
    if (!checked.ok) throw new RefreshFailed(checked.issues);
    const text = `${JSON.stringify(document, null, 2)}\n`;
    const before = await deps.files.readText(deps.target);
    const old = previousRows(before, today);
    for (const row of rows) {
      const was = old.get(row.model);
      if (was === undefined) deps.out(`${row.model}: new, ${words(row)} (${row.source})`);
      else if (!sameRates(was, row))
        deps.out(`${row.model}: ${words(was)} → ${words(row)} (${row.source})`);
    }
    for (const model of old.keys()) {
      if (!rows.some((row) => row.model === model)) deps.out(`${model}: removed`);
    }
    await deps.files.writeText(staging, text);
    await deps.files.rename(staging, deps.target);
    return { ok: true, document, changed: before !== text };
  } catch (error) {
    if (error instanceof RefreshFailed) return { ok: false, problems: error.problems };
    return { ok: false, problems: [errorMessage(error)] };
  } finally {
    await deps.files.remove(staging);
  }
}
