// `prices:refresh` (CR-14, P2.S2), against scripted price lists and an in-memory directory: a
// first-party LiteLLM row wins, OpenRouter fills a model LiteLLM lacks, disagreements and
// unsupported variants are printed, and every failure — a list that fails or does not parse, a
// duplicate id, a model neither prices, a reply after the deadline, a crash before the rename —
// leaves the target's bytes as they were. A rerun recomputes the same file, and staging files
// older than an hour are removed at the next run.

import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  FETCH_DEADLINE_MS,
  LITELLM_PRICES_URL,
  MAX_SOURCE_BYTES,
  OPENROUTER_MODELS_URL,
  type RefreshDeps,
  type RefreshFiles,
  refreshRatesSnapshot,
  STALE_STAGING_MS,
} from '../../../src/models/core/domain/rates-refresh.js';

const DIR = '/repo/providers';
const TARGET = path.join(DIR, 'rates-snapshot.json');
const NOW = Date.parse('2026-11-03T12:00:00.000Z');
const NEEDED = ['gpt-6-luna', 'gpt-6.1-sol', 'grok-4.6'];
const ORIGINAL = '{"version":1,"unit":"usd_per_token","rows":[]}\n';

const LITELLM = {
  'gpt-6.1-sol': {
    litellm_provider: 'openai',
    input_cost_per_token: 0.000_002,
    output_cost_per_token: 0.000_01,
    cache_read_input_token_cost: 1e-7,
  },
  'gpt-6-luna': {
    litellm_provider: 'openai',
    input_cost_per_token: 1e-7,
    output_cost_per_token: 5e-7,
    cache_read_input_token_cost: 1e-8,
  },
  'xai/grok-4.6': {
    litellm_provider: 'xai',
    input_cost_per_token: 0.000_002,
    output_cost_per_token: 0.000_006,
    cache_read_input_token_cost: 5e-7,
  },
  'azure/gpt-6.1-sol': {
    litellm_provider: 'azure',
    input_cost_per_token: 0.000_002_2,
    output_cost_per_token: 0.000_011,
  },
};

const OPENROUTER = {
  data: [
    {
      id: 'openai/gpt-6.1-sol',
      pricing: {
        prompt: '0.000002',
        completion: '0.00001',
        input_cache_read: '0.0000001',
        overrides: [{ min_prompt_tokens: 272_000, prompt: '0.000004' }],
      },
    },
    { id: 'openai/gpt-6.1-sol:batch', pricing: { prompt: '0.000001', completion: '0.000005' } },
    {
      id: 'openai/gpt-6-luna',
      pricing: { prompt: '0.0000001', completion: '0.0000005', input_cache_read: '0.00000001' },
    },
    { id: 'x-ai/grok-4.6', pricing: { prompt: '0.000003', completion: '0.000006' } },
  ],
};

class MemoryFiles implements RefreshFiles {
  readonly files = new Map<string, { text: string; mtimeMs: number }>();
  failRename = false;
  constructor(private readonly now: () => number) {}

  readText(file: string): Promise<string | null> {
    return Promise.resolve(this.files.get(file)?.text ?? null);
  }
  writeText(file: string, text: string): Promise<void> {
    this.files.set(file, { text, mtimeMs: this.now() });
    return Promise.resolve();
  }
  rename(from: string, to: string): Promise<void> {
    // A crash between staging and the rename: the staged file stays behind.
    if (this.failRename) return Promise.reject(new Error('killed before rename'));
    const staged = this.files.get(from);
    if (staged === undefined) return Promise.reject(new Error(`ENOENT ${from}`));
    this.files.delete(from);
    this.files.set(to, staged);
    return Promise.resolve();
  }
  remove(file: string): Promise<void> {
    this.files.delete(file);
    return Promise.resolve();
  }
  list(dir: string): Promise<{ name: string; mtimeMs: number }[]> {
    return Promise.resolve(
      [...this.files]
        .filter(([file]) => path.dirname(file) === dir)
        .map(([file, { mtimeMs }]) => ({ name: path.basename(file), mtimeMs })),
    );
  }
}

interface Asked {
  readonly signal: AbortSignal | undefined;
  // Moves the run's clock on, as a slow reply does.
  readonly advance: (ms: number) => void;
}

type Answer = (asked: Asked) => Promise<Response>;

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

function json(body: unknown): Answer {
  return () => Promise.resolve(Response.json(body));
}

function rig(answers: { litellm?: Answer; openrouter?: Answer } = {}) {
  let clock = NOW;
  const files = new MemoryFiles(() => clock);
  files.files.set(TARGET, { text: ORIGINAL, mtimeMs: NOW - 1000 });
  const out: string[] = [];
  const fetched: string[] = [];
  const advance = (ms: number): void => {
    clock += ms;
  };
  const fetchStub = ((input: string | URL | Request, init?: RequestInit) => {
    const url = urlOf(input);
    fetched.push(url);
    const answer =
      url === LITELLM_PRICES_URL
        ? (answers.litellm ?? json(LITELLM))
        : (answers.openrouter ?? json(OPENROUTER));
    return answer({ signal: init?.signal ?? undefined, advance });
  }) as typeof fetch;
  const deps: RefreshDeps = {
    target: TARGET,
    neededModels: NEEDED,
    fetch: fetchStub,
    files,
    now: () => clock,
    out: (line) => out.push(line),
    pid: 4242,
    random: () => 'abc123',
  };
  return {
    deps,
    files,
    out,
    fetched,
    advance,
    target: () => files.files.get(TARGET)?.text,
  };
}

describe('refreshRatesSnapshot — choosing a source', () => {
  it('writes LiteLLM’s first-party rows, sorted, as a valid version-1 document', async () => {
    const r = rig();
    const result = await refreshRatesSnapshot(r.deps);
    expect(result.ok).toBe(true);
    expect(JSON.parse(r.target() ?? '')).toEqual({
      version: 1,
      unit: 'usd_per_token',
      rows: [
        {
          model: 'gpt-6-luna',
          prompt: '0.0000001',
          completion: '0.0000005',
          cacheRead: '0.00000001',
          source: 'litellm',
          sourceModel: 'gpt-6-luna',
          asOf: '2026-11-03',
        },
        {
          model: 'gpt-6.1-sol',
          prompt: '0.000002',
          completion: '0.00001',
          cacheRead: '0.0000001',
          source: 'litellm',
          sourceModel: 'gpt-6.1-sol',
          asOf: '2026-11-03',
        },
        {
          model: 'grok-4.6',
          prompt: '0.000002',
          completion: '0.000006',
          cacheRead: '0.0000005',
          source: 'litellm',
          sourceModel: 'xai/grok-4.6',
          asOf: '2026-11-03',
        },
      ],
    });
    expect(r.fetched).toEqual([LITELLM_PRICES_URL, OPENROUTER_MODELS_URL]);
  });

  it('falls back to OpenRouter only where LiteLLM has no first-party row, a missing cache read null', async () => {
    const rest = Object.fromEntries(
      Object.entries(LITELLM).filter(([id]) => id !== 'xai/grok-4.6'),
    );
    const r = rig({ litellm: json({ ...rest, 'kyma/grok-4.6': { litellm_provider: 'kyma' } }) });
    const result = await refreshRatesSnapshot(r.deps);
    expect(result.ok).toBe(true);
    const rows = (JSON.parse(r.target() ?? '') as { rows: { model: string }[] }).rows;
    expect(rows.find((row) => row.model === 'grok-4.6')).toEqual({
      model: 'grok-4.6',
      prompt: '0.000003',
      completion: '0.000006',
      cacheRead: null,
      source: 'openrouter',
      sourceModel: 'x-ai/grok-4.6',
      asOf: '2026-11-03',
    });
  });

  it('prints old → new values, disagreements and unsupported variants', async () => {
    const r = rig();
    await refreshRatesSnapshot(r.deps);
    expect(r.out).toContain(
      'disagreement on grok-4.6: LiteLLM prompt 0.000002, completion 0.000006, cache read 0.0000005; OpenRouter prompt 0.000003, completion 0.000006, cache read none',
    );
    expect(r.out).toContain(
      'unsupported variant, not priced: openai/gpt-6.1-sol: 1 long-context tier(s)',
    );
    expect(r.out).toContain('unsupported variant, not priced: openai/gpt-6.1-sol:batch');
    expect(r.out).toContain(
      'gpt-6.1-sol: new, prompt 0.000002, completion 0.00001, cache read 0.0000001 (litellm)',
    );
    const changedSol = {
      ...LITELLM,
      'gpt-6.1-sol': { ...LITELLM['gpt-6.1-sol'], input_cost_per_token: 0.000_002_5 },
    };
    const moved = rig({ litellm: json(changedSol) });
    moved.files.files.set(TARGET, { text: r.target() ?? '', mtimeMs: NOW });
    await refreshRatesSnapshot(moved.deps);
    expect(moved.out).toContain(
      'gpt-6.1-sol: prompt 0.000002, completion 0.00001, cache read 0.0000001 → prompt 0.0000025, completion 0.00001, cache read 0.0000001 (litellm)',
    );
  });

  it('recomputes the same target on a rerun, reporting it unchanged', async () => {
    const r = rig();
    await refreshRatesSnapshot(r.deps);
    const first = r.target();
    const second = await refreshRatesSnapshot(r.deps);
    expect(second.ok && second.changed).toBe(false);
    expect(r.target()).toBe(first);
  });
});

async function failsKeepingTarget(r: ReturnType<typeof rig>): Promise<string[]> {
  const result = await refreshRatesSnapshot(r.deps);
  expect(result.ok).toBe(false);
  expect(r.target()).toBe(ORIGINAL);
  expect([...r.files.files.keys()]).toEqual([TARGET]);
  return result.ok ? [] : result.problems;
}

// A whole reply that lands after the deadline.
const late: Answer = ({ advance }) => {
  advance(FETCH_DEADLINE_MS + 1);
  return Promise.resolve(Response.json(OPENROUTER));
};

// A reply that declares a body over the cap.
function oversized(): Promise<Response> {
  return Promise.resolve(
    new Response('{}', { headers: { 'content-length': String(MAX_SOURCE_BYTES + 1) } }),
  );
}

describe('refreshRatesSnapshot — failures write nothing', () => {
  it('names every model neither source prices', async () => {
    const r = rig({ litellm: json({ 'azure/x': {} }), openrouter: json({ data: [] }) });
    expect(await failsKeepingTarget(r)).toEqual([
      'priced by neither LiteLLM nor OpenRouter: gpt-6-luna, gpt-6.1-sol, grok-4.6',
    ]);
  });

  it('names a needed model the id map does not know', async () => {
    const r = rig();
    const problems = await failsKeepingTarget({
      ...r,
      deps: { ...r.deps, neededModels: [...NEEDED, 'brand-new-model'] },
    });
    expect(problems).toEqual(['priced by neither LiteLLM nor OpenRouter: brand-new-model']);
  });

  it('fails on a fetch that throws, a refusal, or a list that is not JSON', async () => {
    const answers: Answer[] = [
      () => Promise.reject(new Error('ECONNRESET')),
      () => Promise.resolve(new Response('no', { status: 503 })),
      () => Promise.resolve(new Response('{not json')),
    ];
    for (const answer of answers) {
      expect(await failsKeepingTarget(rig({ openrouter: answer }))).toHaveLength(1);
      expect(await failsKeepingTarget(rig({ litellm: answer }))).toHaveLength(1);
    }
  });

  it('fails on a duplicated OpenRouter id', async () => {
    const r = rig({
      litellm: json({ 'azure/x': {} }),
      openrouter: json({ data: [...OPENROUTER.data, OPENROUTER.data[0]] }),
    });
    const problems = await failsKeepingTarget(r);
    expect(problems).toContain('OpenRouter lists openai/gpt-6.1-sol more than once');
  });

  it('fails on a malformed first-party row instead of falling back', async () => {
    const r = rig({
      litellm: json({
        ...LITELLM,
        'gpt-6-luna': { litellm_provider: 'openai', input_cost_per_token: 'cheap' },
      }),
    });
    expect(await failsKeepingTarget(r)).toEqual([
      "LiteLLM's gpt-6-luna does not list valid per-token rates",
    ]);
  });

  it('fails on a body over the 32 MiB cap', async () => {
    expect(await failsKeepingTarget(rig({ litellm: oversized }))).toHaveLength(1);
  });

  it('fails on a reply that arrives after the 15 s deadline, even whole', async () => {
    expect(await failsKeepingTarget(rig({ openrouter: late }))).toEqual([
      `${OPENROUTER_MODELS_URL} did not answer within 15 s`,
    ]);
  });

  it('passes each fetch an abort signal, and asks once with no retry', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const r = rig({
      litellm: ({ signal }) => {
        signals.push(signal);
        return Promise.reject(new Error('down'));
      },
    });
    await failsKeepingTarget(r);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(r.fetched).toEqual([LITELLM_PRICES_URL]);
  });

  it('keeps the target on a crash before the rename, and removes its own staging file', async () => {
    const r = rig();
    r.files.failRename = true;
    await failsKeepingTarget(r);
  });
});

describe('refreshRatesSnapshot — staging files', () => {
  const stale = path.join(DIR, 'rates-snapshot.json.111.dead01.tmp');
  const fresh = path.join(DIR, 'rates-snapshot.json.222.live02.tmp');
  const other = path.join(DIR, 'notes.txt');

  it('removes staging files older than an hour at the next run, and leaves younger ones and other files', async () => {
    const r = rig();
    r.files.files.set(stale, { text: 'x', mtimeMs: NOW - STALE_STAGING_MS - 1 });
    r.files.files.set(fresh, { text: 'y', mtimeMs: NOW - STALE_STAGING_MS + 60_000 });
    r.files.files.set(other, { text: 'z', mtimeMs: 0 });
    await refreshRatesSnapshot(r.deps);
    expect(r.files.files.has(stale)).toBe(false);
    expect(r.files.files.has(fresh)).toBe(true);
    expect(r.files.files.has(other)).toBe(true);
    // An hour on, the next run removes the one that was young.
    r.advance(STALE_STAGING_MS);
    await refreshRatesSnapshot(r.deps);
    expect(r.files.files.has(fresh)).toBe(false);
  });

  it('sweeps even on a run that then fails', async () => {
    const r = rig({ litellm: () => Promise.reject(new Error('down')) });
    r.files.files.set(stale, { text: 'x', mtimeMs: NOW - STALE_STAGING_MS - 1 });
    await refreshRatesSnapshot(r.deps);
    expect(r.files.files.has(stale)).toBe(false);
    expect(r.target()).toBe(ORIGINAL);
  });
});
