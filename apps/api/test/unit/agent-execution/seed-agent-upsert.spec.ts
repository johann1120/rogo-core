// The seed's agent write (`prisma/seed-agents.ts` `upsertSeedAgent`, run by `prisma/seed.ts` for
// every `SEED_AGENTS` row on every container start), over a fake `agent` delegate that upserts the
// way Prisma does: `create` when the id is new, `update` merged over the row when it exists.
//
// A seeded agent's budgets are written when the row is created and never again, so an operator's
// edit survives a boot; its profile fields and description are the seed's and come back
// (_plans/agent-run-caps-as-settings.md 3.2; formerly the seed-idempotent e2e on Postgres). The turn
// cap is no column (it is a setting) — `run-caps.spec.ts` holds that half.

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

const seedOf = (id: string) => {
  const a = SEED_AGENTS.find((s) => s.id === id);
  if (a === undefined) throw new Error(`no seeded agent ${id}`);
  return a;
};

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

  it('never writes the budgets on update — only on create', async () => {
    const { db, calls } = fakeDb();
    await seedAll(db);
    for (const call of calls) {
      expect(call.update).not.toHaveProperty('maxBudgetUsd');
      expect(call.update).not.toHaveProperty('taskBudgetTokens');
      expect(call.create).toHaveProperty('maxBudgetUsd');
      expect(call.create).toHaveProperty('taskBudgetTokens');
    }
  });

  it("keeps a seeded agent's budgets the operator changed, and sets its profile back", async () => {
    const id = CATALOG_AGENT_IDS.claudeChain;
    const { db, rows } = fakeDb();
    await seedAll(db);
    const seeded = rows.get(id);
    if (seeded === undefined) throw new Error(`no seeded agent ${id}`);
    const harness = seeded['harness'];

    // The operator edits the budgets, and (a trade-off the header names) the description.
    rows.set(id, {
      ...seeded,
      maxBudgetUsd: 12.34,
      taskBudgetTokens: 123_456,
      description: 'an operator’s note',
    });
    await seedAll(db);

    const after = rows.get(id);
    expect(after?.['maxBudgetUsd']).toBe(12.34);
    expect(after?.['taskBudgetTokens']).toBe(123_456);
    expect(after?.['description']).toBe(seedOf(id).description);
    expect(after?.['harness']).toBe(harness);
    expect(after?.['harness']).toBe('claude_code');
  });

  it('restates a model row’s type and lineage on update, and only a model row’s', async () => {
    const { db, calls } = fakeDb();
    await seedAll(db);
    for (const [i, a] of SEED_AGENTS.entries()) {
      const update = calls.at(i)?.update;
      if (a.type === 'model') expect(update).toMatchObject({ type: 'model', family: a.family });
      else {
        expect(update).not.toHaveProperty('type');
        expect(update).not.toHaveProperty('family');
      }
    }
  });
});
