// Every agent row of a real database, resolved to what its harness is given
// (llm-provider-design D16, "Migration"). The resolution snapshot proves the
// SEEDED agents; this proves the rows an environment actually holds — the ones
// made in the UI included — survive a migration that rewires them.
//
// Run before a migration with `AGENT_RESOLUTION_OUT=<file>` to capture, then
// against the migrated copy with `AGENT_RESOLUTION_BASELINE=<file>` to compare.
// `DATABASE_URL` says which database; routes come from its provider rows, and
// the credentials from the container's env. Credential values are written as
// short hashes, never as themselves.
//
// It reads; it writes nothing to the database.

import { readFileSync, writeFileSync } from 'node:fs';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mapAgentToConfig } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { registerSessionTracker } from '../../src/agent-execution/core/ports/SessionTracker.port.js';
import { PrismaAgentService } from '../../src/agent-execution/infrastructure/data/prisma/PrismaAgentService.js';
import { registerActivityHeartbeat } from '../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import { PrismaProviderRegistry } from '../../src/models/infrastructure/data/prisma/PrismaProviderRegistry.js';
import { FakeActivityHeartbeat } from '../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeSessionTracker } from '../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { type ResolutionInputs, resolveAgent } from './agent-resolution.js';

function setting(name: string): string | null {
  const value = new Map(Object.entries(process.env)).get(name);
  return value === undefined || value === '' ? null : value;
}

const OUT = setting('AGENT_RESOLUTION_OUT');
const BASELINE = setting('AGENT_RESOLUTION_BASELINE');
const DATABASE_URL = setting('DATABASE_URL');

let prisma: PrismaClient;

beforeAll(() => {
  if (DATABASE_URL === null) throw new Error('DATABASE_URL is unset');
  if (OUT === null && BASELINE === null) {
    throw new Error('set AGENT_RESOLUTION_OUT (capture) or AGENT_RESOLUTION_BASELINE (compare)');
  }
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
  registerSessionTracker(new FakeSessionTracker(createInMemoryStore()));
  registerActivityHeartbeat(new FakeActivityHeartbeat());
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function resolveEveryRow(): Promise<Record<string, unknown>> {
  const inputs: ResolutionInputs = {
    env: process.env,
    routes: new PrismaProviderRegistry(prisma),
    redactCredentials: true,
  };
  const service = new PrismaAgentService(prisma);
  const agents = [];
  let cursor: string | null = null;
  do {
    const page = await service.list({ limit: 100, ...(cursor !== null && { cursor }) });
    agents.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor !== null);
  const resolved: Record<string, unknown> = {};
  for (const agent of agents) {
    try {
      resolved[agent.id] = await resolveAgent(mapAgentToConfig(agent), inputs);
    } catch (error) {
      resolved[agent.id] = {
        name: agent.name,
        refused: errorMessage(error),
      };
    }
  }
  return resolved;
}

describe('every agent row of the database', () => {
  it('resolves as the capture says', async () => {
    const resolved = await resolveEveryRow();
    expect(Object.keys(resolved).length).toBeGreaterThan(0);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's own capture path
    if (OUT !== null) writeFileSync(OUT, `${JSON.stringify(resolved, null, 2)}\n`);
    if (BASELINE !== null) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's own capture path
      const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Record<string, unknown>;
      expect(resolved).toEqual(baseline);
    }
  });
});
