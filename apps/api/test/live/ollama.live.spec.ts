// The `ollama` kind against a real Ollama (implementation plan 6.3): its
// window discovered from `/api/show`, a headless dsh turn on it with `none`
// reaching the request — a missing effort means thinking on there (R21) — and
// that window written into `run.yml` and served.
//
// No Ollama host runs on our boxes: `pnpm test:live` (`scripts/test-live.sh`)
// starts a throwaway container beside the local stack, with a small model whose
// Modelfile states its `num_ctx`, and removes it after. The provider row is
// `ollama_live`, never `ollama`: that id would make ml01's retired agent row
// resolve again. Found or made through the api, enabled while the spec runs,
// disabled after (D15: rows that have run are kept). Not a pipeline step: a
// small model on CPU in Docker on macOS will not deliver one.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { mapAgentToConfig } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { type SharedHandles, wireSharedPorts } from '../../src/infrastructure/wiring.js';
import { getProviderRegistry } from '../../src/models/core/ports/ProviderRegistry.port.js';
import { recordedTurn } from './recorded-turn.js';

const PROVIDER = 'ollama_live';
// Any headless dsh template: the agent differs from its own by its entry.
const TEMPLATE = 'headless-dsh-splash-qwen3-8';

function required(name: string): string {
  const value = new Map(Object.entries(process.env)).get(name);
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set: run this through \`pnpm test:live\` (scripts/test-live.sh), which starts the throwaway Ollama`,
    );
  }
  return value;
}

const envApiBase = process.env['ROGO_API_URL'];
const API_BASE =
  envApiBase === undefined || envApiBase === '' ? 'http://127.0.0.1:4500/api' : envApiBase;

async function api<T>(method: string, route: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${route}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route} → ${String(res.status)}: ${text}`);
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

interface ProviderJson {
  readonly id: string;
  readonly disabled: boolean;
  readonly entries: readonly { id: string; servedName: string }[];
}

let handles: SharedHandles | undefined;

beforeAll(async () => {
  handles = await wireSharedPorts();
});

afterAll(async () => {
  try {
    await api('PATCH', `/providers/${PROVIDER}`, { disabled: true });
  } catch {
    // Never made (its setup failed first): nothing to disable.
  }
  if (handles === undefined) return;
  await handles.stopEventDelivery();
  await handles.database.close();
  handles.redisClient.disconnect();
  await handles.temporalConnection.close();
  await handles.sessionToolHost.close();
});

describe('Ollama, a kind of its own', () => {
  it('discovers the window, sends none, and runs on that window', async ({ annotate }) => {
    if (handles === undefined) throw new Error('ports not wired');
    const url = required('ROGO_LIVE_OLLAMA_URL');
    const model = required('ROGO_LIVE_OLLAMA_MODEL');
    const context = Number(required('ROGO_LIVE_OLLAMA_CONTEXT'));

    // The provider, enabled at the container's URL.
    const { data: providers } = await api<{ data: ProviderJson[] }>('GET', '/providers');
    let provider = providers.find((p) => p.id === PROVIDER);
    if (provider === undefined) {
      const made = await api<{ data: ProviderJson }>('POST', '/providers', {
        id: PROVIDER,
        kind: 'ollama',
        baseUrl: url,
        keyed: false,
      });
      provider = made.data;
    }
    await api('PATCH', `/providers/${PROVIDER}`, { baseUrl: url, disabled: false });

    // Discovery reads the window the Modelfile states, from /api/show.
    const { data: listed } = await api<{
      data: { servedName: string; contextWindow: number | null }[];
    }>('GET', `/providers/${PROVIDER}/models?q=${encodeURIComponent(model)}`);
    const discovered = listed.find((m) => m.servedName.split(':')[0] === model);
    if (discovered === undefined) {
      throw new Error(`Ollama does not list '${model}': ${JSON.stringify(listed)}`);
    }
    expect(discovered.contextWindow).toBe(context);

    // The entry and an agent on it at effort none, found or made.
    let entryId = provider.entries.find((e) => e.servedName === discovered.servedName)?.id;
    if (entryId === undefined) {
      const made = await api<{ data: { id: string } }>('POST', `/providers/${PROVIDER}/entries`, {
        servedName: discovered.servedName,
        label: 'Qwen3 0.6B live',
        family: 'qwen',
        contextWindow: discovered.contextWindow,
      });
      entryId = made.data.id;
    }
    const found = await handles.prisma.agent.findFirst({
      where: { modelEntryId: entryId, effort: 'none' },
      select: { id: true },
    });
    const agentId =
      found?.id ??
      (
        await api<{ data: { id: string } }>('POST', '/agents', {
          type: 'model',
          effort: 'none',
          description: 'Live row (plan 6.3): Qwen3 0.6B on a throwaway Ollama, headless.',
          configuration: { profile: TEMPLATE, modelEntryId: entryId },
        })
      ).data.id;
    // Made through the api: this process's registry may hold an older read.
    getProviderRegistry().invalidate?.();
    const row = await getAgentService().findById(agentId);
    if (row === null) throw new Error(`agent ${agentId} is not in the database`);
    const config = mapAgentToConfig(row);
    if (config.model === null || config.authMode === null) {
      throw new Error(`${row.name} is not a runnable headless agent`);
    }

    const turn = await recordedTurn(handles.sessionToolHost, {
      harness: config.harness,
      model: config.model,
      authMode: config.authMode,
      ...(config.effort !== null && { effort: config.effort }),
      contextWindow: config.contextWindow,
    });
    const chats = turn.requests.filter((r) => r.path.endsWith('/chat/completions'));

    // What the server holds the model at, now that it is loaded.
    let root = url;
    while (root.endsWith('/')) root = root.slice(0, -1);
    if (root.endsWith('/v1')) root = root.slice(0, -3);
    const ps = (await (await fetch(`${root}/api/ps`)).json()) as {
      models?: { name?: string; context_length?: number }[];
    };
    const served = ps.models?.find((m) => m.name === discovered.servedName)?.context_length;

    await annotate(
      JSON.stringify({
        agent: row.name,
        finalText: turn.result.finalText,
        durationMs: turn.durationMs,
        requests: chats.length,
        reasoningEffort: chats.map((r) => r.body?.['reasoning_effort']),
        discoveredWindow: discovered.contextWindow,
        runYmlWindow: turn.block?.models[0]?.contextWindow ?? null,
        servedWindow: served ?? null,
      }),
      'ollama turn',
    );

    // The turn round-tripped. Not that it says PONG: a 0.6B model with
    // thinking off does not reliably echo it (2026-10-02: "pong", then "PING").
    expect(turn.result.finalText.trim()).not.toBe('');
    expect(turn.result.usage.outputTokens).toBeGreaterThan(0);
    expect(chats.length).toBeGreaterThan(0);
    for (const request of chats) expect(request.body?.['reasoning_effort']).toBe('none');
    expect(turn.block?.models[0]?.contextWindow).toBe(context);
    expect(served).toBe(context);
  });
});
