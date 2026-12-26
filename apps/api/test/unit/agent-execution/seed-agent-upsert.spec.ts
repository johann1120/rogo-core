// The seed's agent write (`prisma/seed-agents.ts` `upsertSeedAgent`, run by `prisma/seed.ts` for
// every `SEED_AGENTS` row on every container start), over a fake `agent` delegate that upserts the
// way Prisma does: `create` when the id is new, `update` merged over the row when it exists.
//
// A model agent is created once and never changed again, so every edit an operator makes to it
// survives a boot. A row that runs no model is brought up to date.

import { describe, expect, it } from 'vitest';

import { SEED_AGENTS, seedAgentFields, upsertSeedAgent } from '../../../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../../../src/agent-execution/core/assignments/global-default-policy.js';

type Row = Record<string, unknown> & { id: string };

interface UpsertArgs {
  where: { id: string };
  update: Record<string, unknown>;
  create: Row;
}

function fakeDb() {
  const rows = new Map<string, Row>();
  const calls: UpsertArgs[] = [];
  const agent = {
    upsert: (args: UpsertArgs) => {
      calls.push(args);
      const existing = rows.get(args.where.id);
      const next = existing === undefined ? { ...args.create } : { ...existing, ...args.update };
      rows.set(args.where.id, next);
      return Promise.resolve(next);
    },
  };
  return { db: { agent } as unknown as Parameters<typeof upsertSeedAgent>[0], rows, calls };
}

async function seedAll(db: Parameters<typeof upsertSeedAgent>[0]) {
  for (const a of SEED_AGENTS) await upsertSeedAgent(db, a);
}

describe('the seed’s agent upsert', () => {
  it('creates every seeded agent keyed on its fixed id, budgets included', async () => {
    const { db, rows } = fakeDb();
    await seedAll(db);
    expect([...rows.keys()]).toEqual(SEED_AGENTS.map((a) => a.id));
    for (const a of SEED_AGENTS) {
      const fields = seedAgentFields(a);
      expect(rows.get(a.id)).toMatchObject({
        id: a.id,
        type: a.type,
        description: a.description,
        maxBudgetUsd: fields.maxBudgetUsd,
        taskBudgetTokens: fields.taskBudgetTokens,
        modelEntryId: a.modelEntryId,
        configuration: a.configuration,
      });
    }
  });

  it('keeps every edit an operator made to a model agent', async () => {
    const id = CATALOG_AGENT_IDS.claudeChain;
    const { db, rows } = fakeDb();
    await seedAll(db);
    const seeded = rows.get(id);
    if (seeded === undefined) throw new Error(`no seeded agent ${id}`);
    const edited = {
      ...seeded,
      model: 'claude-sonnet-5-5',
      effort: 'low',
      subscriptionFallbacks: [],
      maxBudgetUsd: 12.34,
      taskBudgetTokens: 123_456,
      description: 'an operator’s note',
    };
    rows.set(id, edited);

    await seedAll(db);

    expect(rows.get(id)).toEqual(edited);
  });

  it('updates only the rows that run no model', async () => {
    const { db, calls } = fakeDb();
    await seedAll(db);
    for (const [i, a] of SEED_AGENTS.entries()) {
      const update = calls.at(i)?.update;
      if (a.type === 'model') expect(update).toEqual({});
      else expect(update).toMatchObject({ configuration: a.configuration });
      expect(update).not.toHaveProperty('maxBudgetUsd');
      expect(update).not.toHaveProperty('taskBudgetTokens');
    }
  });
});
