// An entry's request settings and window reach a real dsh run (implementation
// plan 5b.10): the Splash entry's sampling is in every request dsh sends, and
// the `run.yml` Rogo writes carries the entry's window.
//
// The proof is a recording proxy in front of Splash for one PONG turn. The
// runner is built here, on an in-memory registry holding the database's own
// rows with only the Splash provider's URL pointed at the proxy — no provider
// row is changed or added. The proxy forwards each request to Splash's real
// URL and records its body; the launch profile is wrapped to keep the files it
// writes. A Splash that is down fails the spec, as the seeded-agents spec does.
//
// Runs inside the LOCAL api container (`pnpm test:live`): dsh is spawned
// there, so the proxy on 127.0.0.1 is the one it reaches.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CATALOG_AGENT_IDS } from '../../src/agent-execution/core/assignments/global-default-policy.js';
import { mapAgentToConfig } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { type SharedHandles, wireSharedPorts } from '../../src/infrastructure/wiring.js';
import { recordedTurn } from './recorded-turn.js';

let handles: SharedHandles | undefined;

beforeAll(async () => {
  handles = await wireSharedPorts();
});

afterAll(async () => {
  if (handles === undefined) return;
  await handles.stopEventDelivery();
  await handles.database.close();
  handles.redisClient.disconnect();
  await handles.temporalConnection.close();
  await handles.sessionToolHost.close();
});

describe('Splash entry settings reach the request', () => {
  it("sends the entry's sampling on every request, and writes its window", async ({ annotate }) => {
    if (handles === undefined) throw new Error('ports not wired');
    const row = await getAgentService().findById(CATALOG_AGENT_IDS.headlessProducer);
    if (row === null) throw new Error('the Splash producer is not in the database');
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
    const { result, durationMs, route: real, block } = turn;
    const entry = real.entry;
    if (entry === null) throw new Error(`${config.model} has no model entry`);
    const sampling = entry.settings.body ?? {};
    // The seeded entry's settings (plan 5b.6): a run with none proves nothing.
    expect(Object.keys(sampling).length).toBeGreaterThan(0);
    expect(entry.contextWindow).not.toBeNull();

    const chats = turn.requests.filter((r) => r.path.endsWith('/chat/completions'));
    await annotate(
      JSON.stringify({
        agent: row.name,
        upstream: real.baseURL,
        finalText: result.finalText,
        durationMs,
        requests: chats.length,
        sent: chats.map((r) => {
          const sent = new Map(Object.entries(r.body ?? {}));
          return Object.fromEntries(Object.keys(sampling).map((key) => [key, sent.get(key)]));
        }),
        runYmlBody: block?.body ?? null,
        runYmlWindow: block?.models[0]?.contextWindow ?? null,
      }),
      'entry settings',
    );

    expect(result.finalText).toContain('PONG');
    // Every request dsh sent carried each of the entry's settings, as stored.
    expect(chats.length).toBeGreaterThan(0);
    for (const request of chats) expect(request.body).toMatchObject(sampling);
    // The window is the entry's, in the model block Rogo wrote.
    expect(block?.models[0]?.contextWindow).toBe(entry.contextWindow);
  });
});
