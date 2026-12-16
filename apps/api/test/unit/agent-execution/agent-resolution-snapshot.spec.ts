// What each seeded model agent's harness is handed (llm-provider-design D16), stated as the
// property rather than a snapshot: the model, effort and caps its profile names reach the runner
// and the harness the runner starts; a Claude Code child is handed the subscription token and no
// other credential; a Codex child is handed none; and a provider key no agent names reaches no
// child at all.
//
// Provider URLs and credentials come from a fixture, never the box's env, so the result is the same
// on every machine.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SEED_AGENTS,
  SEED_MODEL_ENTRIES,
  SEED_PROVIDERS,
  seedAgentFields,
} from '../../../prisma/seed-agents.js';
import type { AgentConfig } from '../../../src/agent-execution/core/domain/agent.js';
import { mapAgentToConfig } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { effectiveMaxTurns } from '../../../src/agent-execution/core/domain/run-caps.js';
import { registerSessionTracker } from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { registerActivityHeartbeat } from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import { envProviderUrls } from '../../../src/models/core/domain/providers/provider.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeProviderRegistry } from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { CREDENTIAL, type ResolutionInputs, resolveAgent } from '../../live/agent-resolution.js';

// A box with every route a seeded agent names, plus a key no seeded agent
// names: it must never reach a child.
const ENV_FIXTURE: NodeJS.ProcessEnv = {
  PATH: '/usr/bin',
  ROGO_PROVIDER_SPLASH_URL: 'https://splash.fixture/v1',
  ROGO_PROVIDER_OPENROUTER_URL: 'https://openrouter.fixture/api/v1',
  ROGO_PROVIDER_OPENROUTER_KEY: 'fixture-openrouter-key',
  ROGO_PROVIDER_OLLAMA_URL: 'https://ollama.fixture/v1',
  ROGO_PROVIDER_UNUSED_KEY: 'fixture-unused-key',
  ANTHROPIC_API_KEY: 'fixture-anthropic-key',
  CLAUDE_CODE_OAUTH_TOKEN: 'fixture-oauth-token',
};

// The seeded provider and entry rows, their URLs copied from the fixture's
// `ROGO_PROVIDER_*_URL` the way the seed copies a box's into an empty row. The
// fixture's `ollama` URL has no row to land in, so it is unused (D14).
const FIXTURE_URLS = envProviderUrls(ENV_FIXTURE);
const INPUTS: ResolutionInputs = {
  env: ENV_FIXTURE,
  routes: new FakeProviderRegistry({
    providers: SEED_PROVIDERS.map((p) => ({ ...p, baseURL: FIXTURE_URLS.get(p.id) ?? null })),
    entries: SEED_MODEL_ENTRIES,
  }),
  redactCredentials: false,
};

const CREATED = new Date('2026-01-01T00:00:00.000Z');

// The seeded row as the database holds it, read the way `PrismaAgentService`
// reads it: joined to its model entry, whose provider and label its name is
// computed with.
function seededConfig(seed: (typeof SEED_AGENTS)[number]): AgentConfig {
  const fields = seedAgentFields(seed);
  const entry = SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null;
  const agent = mapAgent({
    id: seed.id,
    description: seed.description,
    type: seed.type,
    family: seed.family,
    ...fields,
    modelEntryId: seed.modelEntryId,
    modelEntry: entry,
    configuration: seed.configuration,
    isActive: true,
    createdAt: CREATED,
    updatedAt: CREATED,
  });
  return mapAgentToConfig(agent);
}

// The parts of `resolveAgent`'s answer this spec reads.
interface Resolved {
  runParams?: Record<string, unknown>;
  claudeCode?: Record<string, unknown> & { childCredentials: Record<string, string> };
  codex?: {
    configOptions: { id: string; value: unknown }[];
    childCredentials: Record<string, string>;
  };
  dsh?: { childCredentials: Record<string, string> };
}

describe('seeded agents resolve to what their harness is given', () => {
  beforeEach(() => {
    registerSessionTracker(new FakeSessionTracker(createInMemoryStore()));
    registerActivityHeartbeat(new FakeActivityHeartbeat());
    // Claude Code's child environment is built from the process env, not a
    // parameter, so the process env is made the fixture's: every credential the
    // box running the test happens to hold is removed, and the fixture's set.
    for (const name of Object.keys(process.env)) {
      // eslint-disable-next-line unicorn/no-useless-undefined -- stubEnv removes a variable only when handed undefined
      if (CREDENTIAL.test(name)) vi.stubEnv(name, undefined);
    }
    for (const [name, value] of Object.entries(ENV_FIXTURE)) {
      if (CREDENTIAL.test(name) && value !== undefined) vi.stubEnv(name, value);
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('hands each harness the model, effort and caps its profile names, and only its own credential', async () => {
    const headless = SEED_AGENTS.filter((seed) => seededConfig(seed).mode === 'headless');
    expect(headless.length).toBeGreaterThan(0);
    for (const seed of headless) {
      const config = seededConfig(seed);
      const resolved = (await resolveAgent(config, INPUTS)) as Resolved;
      const why = `${seed.id} (${seed.profile})`;

      // The profile's model, effort and caps reach the runner unraised. The turn cap is no row's
      // (_plans/agent-run-caps-as-settings.md 3.2): the setting's default in the harness's unit.
      expect(resolved.runParams, why).toMatchObject({
        model: config.model,
        effort: config.effort,
        maxTurns: effectiveMaxTurns(config, defaultHeadlessRunCaps()),
        maxBudgetUsd: config.maxBudgetUsd,
        taskBudgetTokens: config.taskBudgetTokens,
      });

      const children = [
        resolved.claudeCode?.childCredentials,
        resolved.codex?.childCredentials,
        resolved.dsh?.childCredentials,
      ].filter((credentials) => credentials !== undefined);
      expect(children, why).toHaveLength(1);
      for (const credentials of children) {
        expect(Object.keys(credentials), why).not.toContain('ROGO_PROVIDER_UNUSED_KEY');
        expect(Object.values(credentials), why).not.toContain('fixture-unused-key');
      }

      if (config.harness === 'claude_code') {
        expect(resolved.claudeCode, why).toMatchObject({
          model: config.model,
          effort: config.effort,
          maxTurns: effectiveMaxTurns(config, defaultHeadlessRunCaps()),
          maxBudgetUsd: config.maxBudgetUsd,
          childCredentials: { CLAUDE_CODE_OAUTH_TOKEN: 'fixture-oauth-token' },
        });
        expect(Object.keys(resolved.claudeCode?.childCredentials ?? {}), why).toEqual([
          'CLAUDE_CODE_OAUTH_TOKEN',
        ]);
      }
      if (config.harness === 'codex') {
        expect(resolved.codex?.childCredentials, why).toEqual({});
        expect(resolved.codex?.configOptions, why).toEqual(
          expect.arrayContaining([
            { id: 'model', value: config.model },
            { id: 'reasoning_effort', value: config.effort },
          ]),
        );
      }
    }
  });
});
