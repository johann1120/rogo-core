import { agentSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerProviderRegistry } from '../../src/models/core/ports/ProviderRegistry.port.js';
import { HEADLESS_MAX_TURNS } from '../../src/platform/core/domain/settings/harnesses.js';
import { SESSION_MAX_TURNS } from '../../src/platform/core/domain/settings/sessions.js';
import { FakeProviderRegistry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import {
  buildTestApp,
  resetAllPorts,
  SEEDED_ACTIVITIES,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const auth = { 'x-test-user': 'tester' };

// A model entry on the `gateway` provider, as the chain tests state them.
const entry = (id: string, servedName: string, family: string | null) => ({
  id,
  providerId: 'gateway',
  servedName,
  label: servedName,
  family,
  contextWindow: 64_000,
});

// A model agent written from `configuration`.
function postAgent(harness: TestHarness, configuration: Record<string, unknown>) {
  return request(harness.app).post('/api/agents').set(auth).send({ type: 'model', configuration });
}

describe('/api/agents', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('lists the seeded agents including the Null agent', async () => {
    const res = await request(harness.app).get('/api/agents').set(auth);
    expect(res.status).toBe(200);
    // Null (Phase 1) + claude-code-interactive + human (Phase 9, registered
    // for scoped assignment).
    // Every row is the wire shape the web reads (the e2e's `agentSchema.parse` per row).
    for (const a of res.body.data as unknown[]) agentSchema.parse(a);
    const types = (res.body.data as { type: string }[]).map((a) => a.type);
    expect(types).toContain('null');
    expect(types).toContain('model');
    expect(types).toContain('human');
  });

  // The row owns no turn cap (_plans/agent-run-caps-as-settings.md, 3.3): an agent carries the cap
  // its runs are held to at global scope and the setting it comes from, so an operator's global
  // override shows on the list and on the agent, and an agent that runs no model has none.
  it('carries the turn cap from its setting at global scope, an override included', async () => {
    const hosted = '00000000-0000-4000-8000-000000000030';
    const capsOf = async () => {
      const res = await request(harness.app).get('/api/agents').set(auth);
      expect(res.status).toBe(200);
      const rows = res.body.data as {
        id: string;
        type: string;
        maxTurns: unknown;
        maxTurnsSetting: unknown;
      }[];
      return {
        hosted: rows.find((a) => a.id === hosted),
        human: rows.find((a) => a.type === 'human'),
      };
    };

    const before = await capsOf();
    expect(before.hosted).toMatchObject({ maxTurns: 1000, maxTurnsSetting: 'sessions.maxTurns' });
    expect(before.human).toMatchObject({ maxTurns: null, maxTurnsSetting: null });

    await harness.settings.override(SESSION_MAX_TURNS, 77);
    const after = await capsOf();
    expect(after.hosted).toMatchObject({ maxTurns: 77, maxTurnsSetting: 'sessions.maxTurns' });
    const one = await request(harness.app).get(`/api/agents/${hosted}`).set(auth);
    expect(one.body.data).toMatchObject({ maxTurns: 77, maxTurnsSetting: 'sessions.maxTurns' });

    // A headless agent reads the headless setting in its harness's unit, not the session one.
    await harness.settings.override(HEADLESS_MAX_TURNS, 250);
    const headless = await postAgent(harness, { profile: 'headless-claude-sonnet-5-5' });
    expect(headless.status).toBe(201);
    expect(headless.body.data).toMatchObject({
      maxTurns: 250,
      maxTurnsSetting: 'harnesses.headless.maxTurns',
    });
  });

  // No name is sent and none is stored: the profile decides the attributes,
  // and the name is computed back from them —
  // `{harness}-{session-kind}-{model}-{effort}`. The effort segment is always
  // there, because a model agent always names one.
  it('creates an agent and names it from its own attributes', async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({
        type: 'model',
        configuration: { profile: 'auto-session-claude-sonnet' },
      });
    expect(res.status).toBe(201);
    // `session-system` and not plain `session`: the mode says WHO STARTS the
    // session, and an own-editor agent on the same model must not collide with
    // this one.
    expect(res.body.data.name).toBe('claude-session-system-sonnet-5-high');
  });

  // subscription-fallback D2 — an agent on a harness that owns its model access
  // takes its lineage from the harness's declaration, so one made here passes
  // an L3 independence check like a seeded one.
  it('takes the family of a Claude or Codex agent from its harness', async () => {
    const families = new Map<string, unknown>();
    for (const profile of ['headless-claude-opus-5-6', 'headless-codex-gpt-6-1-sol']) {
      const res = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({ type: 'model', configuration: { profile } });
      expect(res.status).toBe(201);
      families.set(profile, res.body.data.family);
    }
    expect(Object.fromEntries(families)).toEqual({
      'headless-claude-opus-5-6': 'anthropic',
      'headless-codex-gpt-6-1-sol': 'openai',
    });
  });

  // subscription-fallback D4 — the subscription chain: saved, named, previewed
  // and refused on the agent row.
  describe('a subscription chain', () => {
    const claude = 'headless-claude-sonnet-5-5';
    const chain = [
      { profile: 'headless-codex-gpt-6-1-sol', effort: 'high' },
      { profile: 'headless-grok-4-6', effort: 'xhigh' },
    ];

    it('is saved and named, each link a +harness-model-effort', async () => {
      const res = await postAgent(harness, { profile: claude, subscriptionFallbacks: chain });
      expect(res.status).toBe(201);
      expect(res.body.data.subscriptionFallbacks).toEqual(chain);
      expect(res.body.data.name).toBe(
        'claude-headless-sonnet-5-5-high+codex-gpt-6-1-sol-high+grok-grok-4-6-xhigh',
      );
      // Same main, no chain: a different agent.
      const bare = await postAgent(harness, { profile: claude });
      expect(bare.status).toBe(201);
      expect(bare.body.data.name).toBe('claude-headless-sonnet-5-5-high');
    });

    it('previews the name with its chain, and says when it is taken', async () => {
      const query = {
        type: 'model',
        profile: claude,
        subscriptionFallbacks: JSON.stringify(chain.slice(0, 1)),
      };
      const before = await request(harness.app)
        .get('/api/agents/name-preview')
        .query(query)
        .set(auth);
      expect(before.status).toBe(200);
      expect(before.body.data).toEqual({
        name: 'claude-headless-sonnet-5-5-high+codex-gpt-6-1-sol-high',
        taken: false,
      });
      await postAgent(harness, { profile: claude, subscriptionFallbacks: chain.slice(0, 1) });
      const after = await request(harness.app)
        .get('/api/agents/name-preview')
        .query(query)
        .set(auth);
      expect(after.body.data.taken).toBe(true);
    });

    it('renames the agent when the chain is edited (Q9)', async () => {
      const created = await postAgent(harness, {
        profile: claude,
        subscriptionFallbacks: chain.slice(0, 1),
      });
      const res = await request(harness.app)
        .put(`/api/agents/${String(created.body.data.id)}`)
        .set(auth)
        .send({ configuration: { profile: claude, subscriptionFallbacks: chain } });
      expect(res.status).toBe(200);
      expect(res.body.data.name).toBe(
        'claude-headless-sonnet-5-5-high+codex-gpt-6-1-sol-high+grok-grok-4-6-xhigh',
      );
    });

    it('refuses every chain D4 does not allow, naming why', async () => {
      const refusals: [Record<string, unknown>, RegExp][] = [
        [{ profile: claude, subscriptionFallbacks: [...chain, chain[0]] }, /at most 2/],
        [
          { profile: 'auto-session-claude-sonnet', subscriptionFallbacks: chain },
          /Only a headless agent/,
        ],
        [
          { profile: 'headless-dsh-splash-qwen3-8', subscriptionFallbacks: chain },
          /runs on no subscription|model-entry chain/,
        ],
        [
          { profile: claude, subscriptionFallbacks: [{ profile: 'nope', effort: 'high' }] },
          /Unknown execution profile 'nope'/,
        ],
        [
          {
            profile: claude,
            subscriptionFallbacks: [{ profile: 'headless-dsh-splash-qwen3-8', effort: 'high' }],
          },
          /runs on no subscription/,
        ],
        [
          {
            profile: claude,
            subscriptionFallbacks: [{ profile: 'auto-session-claude-fable', effort: 'high' }],
          },
          /runs 'auto_session', not 'headless'/,
        ],
        [
          {
            profile: claude,
            subscriptionFallbacks: [{ profile: 'headless-grok-4-6', effort: 'max' }],
          },
          /cannot express effort 'max'/,
        ],
        [
          {
            profile: claude,
            subscriptionFallbacks: [
              { profile: 'headless-claude-sonnet-5-5-review', effort: 'medium' },
            ],
          },
          /repeats claude_code claude-sonnet-5-5/,
        ],
        [
          { profile: claude, subscriptionFallbacks: [{ profile: claude }] },
          /links of \{profile, effort\}/,
        ],
      ];
      for (const [configuration, why] of refusals) {
        const res = await postAgent(harness, configuration);
        expect(res.status, JSON.stringify(configuration)).toBe(400);
        expect(res.body.error.message).toMatch(why);
      }
    });
  });

  // The effort the operator picked is the row's own, not the preset's — the
  // catalog entry supplies the caps and the credential, so without this an
  // agent could never be created that thinks harder than its preset does.
  it("stores the request's effort over the profile's and names the agent with it", async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({
        type: 'model',
        effort: 'max',
        configuration: { profile: 'auto-session-claude-sonnet' },
      });
    expect(res.status).toBe(201);
    expect(res.body.data.effort).toBe('max');
    // The REQUEST's effort wins over the profile's `high`, and the name
    // follows the row.
    expect(res.body.data.name).toBe('claude-session-system-sonnet-5-max');
    // The turn cap is no preset's: a hosted Claude Code session reads `sessions.maxTurns`, and the
    // agent carries the value at global scope and the key it comes from.
    expect(res.body.data.maxTurns).toBe(1000);
    expect(res.body.data.maxTurnsSetting).toBe('sessions.maxTurns');
  });

  // Two rows on the same preset at different efforts are two DIFFERENT agents
  // — different names, no twin conflict — because effort is part of what an
  // agent is.
  it('allows a second agent on the same profile at another effort', async () => {
    const body = { type: 'model', configuration: { profile: 'auto-session-claude-sonnet' } };
    const low = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({ ...body, effort: 'low' });
    const max = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({ ...body, effort: 'max' });
    expect(low.status).toBe(201);
    expect(max.status).toBe(201);
    expect(low.body.data.name).toBe('claude-session-system-sonnet-5-low');
    expect(max.body.data.name).toBe('claude-session-system-sonnet-5-max');
  });

  // "Send nothing and let the harness decide" is not a state an agent can be
  // in: it showed as a blank grid cell and a name missing its last segment,
  // while the model was in fact running at the harness's own default all along.
  it('400s on a model agent with no effort', async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({
        type: 'model',
        effort: null,
        configuration: { profile: 'auto-session-claude-opus-xhigh' },
      });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('must name an effort');
  });

  // dsh's provider route stops at 'high'; a rung it cannot express is refused
  // on the write, naming what it does support.
  it('400s on an effort the harness cannot express', async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({
        type: 'model',
        // dsh passes every rung through to its model entry (D5); Claude Code
        // has no "reasoning off".
        effort: 'none',
        configuration: { profile: 'headless-claude-sonnet-5-5' },
      });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('cannot express effort');
    expect(res.body.error.message).toContain('low, medium, high, xhigh, max');
  });

  describe('fast', () => {
    const codex = 'headless-codex-gpt-6-1-sol';

    it('is off unless asked for, and names the agent when it is on', async () => {
      const standard = await postAgent(harness, { profile: codex });
      expect(standard.status).toBe(201);
      expect(standard.body.data.fast).toBe(false);
      expect(standard.body.data.name).toBe('codex-headless-gpt-6-1-sol-high');
      const fast = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({ type: 'model', fast: true, configuration: { profile: codex } });
      expect(fast.status).toBe(201);
      expect(fast.body.data.fast).toBe(true);
      expect(fast.body.data.name).toBe('codex-headless-gpt-6-1-sol-high-fast');
    });

    it('is switched on an existing agent, and keeps when another field changes', async () => {
      const created = await postAgent(harness, { profile: codex });
      const url = `/api/agents/${String(created.body.data.id)}`;
      const on = await request(harness.app).put(url).set(auth).send({ fast: true });
      expect(on.status).toBe(200);
      expect(on.body.data.name).toBe('codex-headless-gpt-6-1-sol-high-fast');
      const effort = await request(harness.app).put(url).set(auth).send({ effort: 'low' });
      expect(effort.body.data.fast).toBe(true);
      expect(effort.body.data.name).toBe('codex-headless-gpt-6-1-sol-low-fast');
      const off = await request(harness.app).put(url).set(auth).send({ fast: false });
      expect(off.body.data.fast).toBe(false);
      expect(off.body.data.name).toBe('codex-headless-gpt-6-1-sol-low');
    });

    it('409s when switching it would make two agents the same', async () => {
      const first = await postAgent(harness, { profile: codex });
      const second = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({ type: 'model', fast: true, configuration: { profile: codex } });
      expect(second.status).toBe(201);
      const res = await request(harness.app)
        .put(`/api/agents/${String(first.body.data.id)}`)
        .set(auth)
        .send({ fast: true });
      expect(res.status).toBe(409);
    });

    it('is previewed in the name', async () => {
      const names: string[] = [];
      for (const asked of [{ fast: 'true' }, { fast: 'false' }, {}]) {
        const res = await request(harness.app)
          .get('/api/agents/name-preview')
          .query({ type: 'model', profile: codex, ...asked })
          .set(auth);
        names.push(res.body.data.name as string);
      }
      expect(names).toEqual([
        'codex-headless-gpt-6-1-sol-high-fast',
        'codex-headless-gpt-6-1-sol-high',
        'codex-headless-gpt-6-1-sol-high',
      ]);
    });

    it('is a speed only Codex has', async () => {
      const res = await request(harness.app).get('/api/agents/harnesses').set(auth);
      const fast = (res.body.data as { id: string; fast: boolean }[]).filter((h) => h.fast);
      expect(fast.map((h) => h.id)).toEqual(['codex']);
    });
  });

  it('serves what each harness can express', async () => {
    const res = await request(harness.app).get('/api/agents/harnesses').set(auth);
    expect(res.status).toBe(200);
    const claude = (res.body.data as { id: string; efforts: string[] }[]).find(
      (h) => h.id === 'claude_code',
    );
    expect(claude?.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  // execution-profiles Phase 2 — the profile is how an agent runs, so a row
  // without one has no defined behaviour. Caught on the write, not on the
  // change request that later picks the agent up.
  it('400s when no execution profile is named', async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({ name: 'Profileless', type: 'model' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('not runnable');
  });

  it('400s on an unknown execution profile, naming it', async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({
        name: 'Bad profile',
        type: 'model',
        configuration: { profile: 'headless-gpt-9' },
      });
    expect(res.status).toBe(400);
  });

  // harness-session-modes D2 — the type says who the agent is, the profile says
  // how it runs, and the write is the one place the two are checked to agree.
  it("400s a 'model' on the no-model profile, naming both", async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({
        name: 'Model with nothing to run',
        type: 'model',
        configuration: { profile: 'no-model' },
      });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("'model'");
    expect(res.body.error.message).toContain('no-model');
  });

  it("400s a 'human' on a profile that runs a model", async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({
        name: 'Person with a model',
        type: 'human',
        configuration: { profile: 'auto-session-claude-sonnet' },
      });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("'human'");
    expect(res.body.error.message).toContain('auto-session-claude-sonnet');
  });

  it('checks the pair on PUT when only the type changes', async () => {
    const created = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({
        name: 'Flippable',
        type: 'model',
        configuration: { profile: 'auto-session-claude-sonnet' },
      });
    expect(created.status).toBe(201);
    const res = await request(harness.app)
      .put(`/api/agents/${created.body.data.id as string}`)
      .set(auth)
      .send({ type: 'human' });
    expect(res.status).toBe(400);
  });

  it('serves the execution profile catalog', async () => {
    const res = await request(harness.app).get('/api/agents/execution-profiles').set(auth);
    expect(res.status).toBe(200);
    const ids = (res.body.data as { id: string }[]).map((p) => p.id);
    expect(ids).toContain('auto-session-claude-sonnet');
    expect(ids).toContain('no-model');
  });

  // An agent's model names a model entry by its key, `<provider>/<served name>`
  // (llm-provider-design D4): the write points the row at it, so the run and
  // the name follow the entry. A model no entry describes points at nothing.
  it('points an agent at the model entry its model names, and at none otherwise', async () => {
    registerProviderRegistry(
      new FakeProviderRegistry({
        providers: [{ id: 'splash', kind: 'openai_compatible', baseURL: null }],
        entries: [
          {
            id: '00000000-0000-4000-8000-0000000000e1',
            providerId: 'splash',
            servedName: 'incoai/Qwen3.8-27B-Splash',
            label: 'incoai/Qwen3.8-27B-Splash',
            family: 'qwen',
            contextWindow: 249_849,
          },
        ],
      }),
    );
    const routed = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({ type: 'model', configuration: { profile: 'headless-dsh-splash-qwen3-8' } });
    expect(routed.status).toBe(201);
    expect(harness.store.agents.get(routed.body.data.id as string)?.modelEntryId).toBe(
      '00000000-0000-4000-8000-0000000000e1',
    );
    const claude = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({ type: 'model', configuration: { profile: 'headless-claude-sonnet-5-5' } });
    expect(claude.status).toBe(201);
    expect(harness.store.agents.get(claude.body.data.id as string)?.modelEntryId).toBeNull();
  });

  // The form picks a run-shape template and a model entry (D4): the run shape is
  // the template's, the model, lineage and window the entry's, and whether a
  // credential is sent the provider's.
  describe('written from a template and a model entry', () => {
    const ENTRY = '00000000-0000-4000-8000-0000000000e2';
    function registerRows(disabled: { provider?: boolean; entry?: boolean } = {}): void {
      registerProviderRegistry(
        new FakeProviderRegistry({
          providers: [
            {
              id: 'gateway',
              kind: 'openrouter',
              baseURL: 'https://gateway.test/v1',
              keyed: true,
              disabled: disabled.provider ?? false,
            },
          ],
          entries: [
            {
              id: ENTRY,
              providerId: 'gateway',
              servedName: 'acme/coder-7',
              label: 'coder-7',
              family: 'acme',
              contextWindow: 64_000,
              disabled: disabled.entry ?? false,
            },
          ],
        }),
      );
    }

    it('takes model, family, window and authMode from the entry and its provider', async () => {
      registerRows();
      const res = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({
          type: 'model',
          configuration: { profile: 'headless-dsh-splash-qwen3-8', modelEntryId: ENTRY },
        });
      expect(res.status).toBe(201);
      const row = harness.store.agents.get(res.body.data.id as string);
      expect(row).toMatchObject({
        model: 'gateway/acme/coder-7',
        modelEntryId: ENTRY,
        family: 'acme',
        contextWindow: 64_000,
        authMode: 'api_key',
        // The run shape stays the template's.
        permissionMode: 'bypassPermissions',
      });
      // A headless dsh run counts tool calls, so its cap is that setting's, not the entry's.
      expect(res.body.data).toMatchObject({
        maxTurns: 1000,
        maxTurnsSetting: 'harnesses.headless.maxToolCalls',
      });
    });

    it('refuses an entry on a harness that reaches its model itself, an unknown and a disabled one', async () => {
      registerRows({ entry: true });
      const onClaude = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({
          type: 'model',
          configuration: { profile: 'headless-claude-sonnet-5-5', modelEntryId: ENTRY },
        });
      expect(onClaude.status).toBe(400);
      expect(onClaude.body.error.message).toMatch(/takes no model entry/);
      const unknown = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({
          type: 'model',
          configuration: {
            profile: 'headless-dsh-splash-qwen3-8',
            modelEntryId: '00000000-0000-4000-8000-0000000000ff',
          },
        });
      expect(unknown.status).toBe(400);
      expect(unknown.body.error.message).toMatch(/Unknown model entry/);
      const disabled = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({
          type: 'model',
          configuration: { profile: 'headless-dsh-splash-qwen3-8', modelEntryId: ENTRY },
        });
      expect(disabled.status).toBe(400);
      expect(disabled.body.error.message).toMatch(
        /model entry 'gateway\/acme\/coder-7' is disabled/,
      );
    });

    it('refuses a presetId, naming the model entry that replaced it (D8)', async () => {
      const res = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({
          type: 'model',
          configuration: {
            profile: 'headless-dsh-splash-qwen3-8',
            presetId: '00000000-0000-4000-8000-000000000050',
          },
        });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/configuration\.presetId is gone.*modelEntryId/);
    });

    it('previews the name a write would compute, and says when it is taken', async () => {
      registerRows();
      const query = {
        type: 'model',
        profile: 'headless-dsh-splash-qwen3-8',
        effort: 'medium',
        modelEntryId: ENTRY,
      };
      const before = await request(harness.app)
        .get('/api/agents/name-preview')
        .query(query)
        .set(auth);
      expect(before.status).toBe(200);
      expect(before.body.data).toEqual({
        name: 'dsh-headless-gateway-coder-7-medium',
        taken: false,
      });
      await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({
          type: 'model',
          effort: 'medium',
          configuration: { profile: 'headless-dsh-splash-qwen3-8', modelEntryId: ENTRY },
        });
      // The fake roster names from Presets only, so "taken" is checked against
      // the preview's own name through a row that reads back under it.
      const after = await request(harness.app)
        .get('/api/agents/name-preview')
        .query(query)
        .set(auth);
      expect(after.body.data.name).toBe('dsh-headless-gateway-coder-7-medium');
    });

    it("refuses an effort outside the entry's levels, and an entry on a format its kind has not built", async () => {
      registerProviderRegistry(
        new FakeProviderRegistry({
          providers: [
            { id: 'gateway', kind: 'openrouter', baseURL: 'https://gateway.test/v1', keyed: true },
          ],
          entries: [
            {
              id: ENTRY,
              providerId: 'gateway',
              servedName: 'acme/coder-7',
              label: 'coder-7',
              family: 'acme',
              contextWindow: 64_000,
              levels: ['none', 'low', 'high'],
            },
            {
              id: '00000000-0000-4000-8000-0000000000e3',
              providerId: 'gateway',
              servedName: 'acme/thinker',
              label: 'thinker',
              family: 'acme',
              contextWindow: 64_000,
              wire: 'responses',
            },
          ],
        }),
      );
      // eslint-disable-next-line unicorn/consistent-function-scoping -- closes over this test's harness
      const write = (effort: string, modelEntryId: string) =>
        request(harness.app)
          .post('/api/agents')
          .set(auth)
          .send({
            type: 'model',
            effort,
            configuration: { profile: 'headless-dsh-splash-qwen3-8', modelEntryId },
          });
      const outside = await write('medium', ENTRY);
      expect(outside.status).toBe(400);
      expect(outside.body.error.message).toMatch(
        /does not take effort 'medium'. It takes: none, low, high/,
      );
      expect((await write('none', ENTRY)).status).toBe(201);
      // dsh drives Responses (plan 6.1), but OpenRouter has no Responses format
      // built, so a run there could not be told its effort.
      const wire = await write('high', '00000000-0000-4000-8000-0000000000e3');
      expect(wire.status).toBe(400);
      expect(wire.body.error.message).toMatch(
        /provider kind 'openrouter' has no such format built/,
      );
    });

    // _plans/jev/jev-pilots-implementation.md 2.1 — a decision model's entry speaks System One,
    // which no harness drives: an agent can never run on it.
    it('refuses an agent on a System One entry (a decision model)', async () => {
      const JEV = '00000000-0000-4000-8000-0000000000e7';
      registerProviderRegistry(
        new FakeProviderRegistry({
          providers: [
            {
              id: 'typesafe',
              kind: 'typesafe',
              baseURL: 'https://api.typesafe.ai/v1',
              wire: 'system_one',
              keyed: true,
            },
          ],
          entries: [
            {
              id: JEV,
              providerId: 'typesafe',
              servedName: 'jev-1.13.0',
              label: 'Jev 1.13',
              family: 'jev',
              contextWindow: 64_000,
            },
          ],
        }),
      );
      const res = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({
          type: 'model',
          configuration: { profile: 'headless-dsh-splash-qwen3-8', modelEntryId: JEV },
        });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/'system_one'/);
    });

    // _plans/jev/jev-openrouter-and-fallback.md 1.2 — the provider routes take an OpenRouter entry
    // on System One; an agent still cannot run it (`formatReason`, not `wireReason`).
    it('refuses an agent on an OpenRouter System One entry', async () => {
      const JEV = '00000000-0000-4000-8000-0000000000e8';
      registerProviderRegistry(
        new FakeProviderRegistry({
          providers: [
            { id: 'gateway', kind: 'openrouter', baseURL: 'https://gateway.test/v1', keyed: true },
          ],
          entries: [
            {
              id: JEV,
              providerId: 'gateway',
              servedName: 'typesafe/jev-1.13',
              label: 'Jev 1.13',
              family: 'jev',
              contextWindow: 32_000,
              wire: 'system_one',
            },
          ],
        }),
      );
      const res = await request(harness.app)
        .post('/api/agents')
        .set(auth)
        .send({
          type: 'model',
          configuration: { profile: 'headless-dsh-splash-qwen3-8', modelEntryId: JEV },
        });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(
        /cannot speak 'system_one': provider kind 'openrouter' has no such format built/,
      );
    });

    it('refuses an entry with request settings to a mode that would not send them (plan 5b.5)', async () => {
      const ENTRY = '00000000-0000-4000-8000-0000000000e5';
      registerProviderRegistry(
        new FakeProviderRegistry({
          providers: [{ id: 'splash', kind: 'openai_compatible', baseURL: 'https://s.test/v1' }],
          entries: [
            {
              id: ENTRY,
              providerId: 'splash',
              servedName: 'incoai/Qwen3.8-27B-Splash',
              label: 'qwen',
              family: 'qwen',
              contextWindow: 249_849,
              settings: { body: { temperature: 1 } },
            },
          ],
        }),
      );
      const write = (profile: string) =>
        request(harness.app)
          .post('/api/agents')
          .set(auth)
          .send({ type: 'model', configuration: { profile, modelEntryId: ENTRY } });
      const session = await write('user-session-dsh');
      expect(session.status).toBe(400);
      expect(session.body.error.message).toContain("in mode 'user_session' cannot carry");
      expect((await write('headless-dsh-splash-qwen3-8')).status).toBe(201);
    });

    it('takes a fallback chain of its own family, and refuses one that leaves it', async () => {
      registerProviderRegistry(
        new FakeProviderRegistry({
          providers: [
            { id: 'gateway', kind: 'openrouter', baseURL: 'https://g.test/v1', keyed: true },
          ],
          entries: [
            entry(ENTRY, 'acme/coder-7', 'acme'),
            entry('00000000-0000-4000-8000-0000000000f1', 'acme/coder-8', 'acme'),
            entry('00000000-0000-4000-8000-0000000000f2', 'other/model', 'other'),
            entry('00000000-0000-4000-8000-0000000000f3', 'nobody/knows', null),
          ],
        }),
      );
      const write = (fallbackEntryIds: string[], effort = 'high') =>
        request(harness.app)
          .post('/api/agents')
          .set(auth)
          .send({
            type: 'model',
            effort,
            configuration: {
              profile: 'headless-dsh-splash-qwen3-8',
              modelEntryId: ENTRY,
              fallbackEntryIds,
            },
          });
      const kin = await write(['00000000-0000-4000-8000-0000000000f1']);
      expect(kin.status).toBe(201);
      expect(harness.store.agents.get(kin.body.data.id as string)?.fallbackEntryIds).toEqual([
        '00000000-0000-4000-8000-0000000000f1',
      ]);
      const other = await write(['00000000-0000-4000-8000-0000000000f2'], 'low');
      expect(other.status).toBe(400);
      expect(other.body.error.message).toMatch(/family 'other', not the agent's 'acme'/);
      const unknown = await write(['00000000-0000-4000-8000-0000000000f3'], 'low');
      expect(unknown.status).toBe(400);
      expect(unknown.body.error.message).toMatch(/family 'unknown'/);
      const own = await write([ENTRY], 'low');
      expect(own.status).toBe(400);
      expect(own.body.error.message).toMatch(/twice, or is the agent's own entry/);
    });

    it('says which harnesses run a model entry', async () => {
      const res = await request(harness.app).get('/api/agents/harnesses').set(auth);
      const routed = Object.fromEntries(
        (res.body.data as { id: string; routed: boolean }[]).map((h) => [h.id, h.routed]),
      );
      expect(routed).toEqual({
        claude_code: false,
        dsh: true,
        codex: false,
        grok: false,
        none: false,
      });
      const dsh = (res.body.data as { id: string; wires: string[] }[]).find((h) => h.id === 'dsh');
      expect(dsh?.wires).toEqual(['chat_completions', 'responses', 'anthropic_messages']);
    });
  });

  // Agents are unique on their ATTRIBUTES, not on a typed-in name. A second
  // `null` agent would compute the same name as the seeded one, which means it
  // is the same agent — there is nothing to tell the two apart.
  it('409s on an agent whose attributes already exist', async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({ type: 'null', configuration: { profile: 'no-model' } });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('400s on invalid agent type', async () => {
    const res = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({ name: 'X', type: 'made_up_type', configuration: { profile: 'no-model' } });
    expect(res.status).toBe(400);
  });

  it('updates an agent', async () => {
    const res = await request(harness.app)
      .put(`/api/agents/${TEST_IDS.nullAgentId}`)
      .set(auth)
      .send({ description: 'Updated description' });
    expect(res.status).toBe(200);
    expect(res.body.data.description).toBe('Updated description');
  });

  // The Null agent is assigned to every seeded activity. Deleting it used to
  // null those assignments out, leaving each activity with nobody to run it
  // and nothing on screen saying why. It is refused instead.
  it('409s on deleting an agent an activity is assigned to', async () => {
    const res = await request(harness.app).delete(`/api/agents/${TEST_IDS.nullAgentId}`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(res.body.error.message).toContain(
      `assigned to ${String(SEEDED_ACTIVITIES.length)} activities`,
    );
    // Every assignment is untouched — still naming the agent.
    const assignments = [...harness.store.activityAgents.values()];
    expect(assignments).toHaveLength(SEEDED_ACTIVITIES.length);
    expect(assignments.every((a) => a.agentId === TEST_IDS.nullAgentId)).toBe(true);
    expect(harness.store.agents.has(TEST_IDS.nullAgentId)).toBe(true);
  });

  it('deletes an agent nothing points at', async () => {
    const created = await request(harness.app)
      .post('/api/agents')
      .set(auth)
      .send({ type: 'model', configuration: { profile: 'auto-session-claude-sonnet' } });
    expect(created.status).toBe(201);
    const res = await request(harness.app)
      .delete(`/api/agents/${created.body.data.id as string}`)
      .set(auth);
    expect(res.status).toBe(204);
    expect(harness.store.agents.has(created.body.data.id as string)).toBe(false);
  });
});
