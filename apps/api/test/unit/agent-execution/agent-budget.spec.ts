// The USD ceiling an agent may carry (llm-provider-design D9, R44): on a
// metered (keyed) provider, never on a free one; Claude's caps still pass.

import { describe, expect, it } from 'vitest';

import { SEED_AGENTS, seedAgentFields } from '../../../prisma/seed-agents.js';
import { budgetRefusal } from '../../../src/agent-execution/core/domain/agent-budget.js';

describe('budgetRefusal', () => {
  it('accepts a ceiling on an agent whose provider bills', () => {
    expect(
      budgetRefusal({ modelEntryId: 'e-1', metered: true, harness: 'dsh', maxBudgetUsd: 5 }),
    ).toBeNull();
  });

  it('refuses one on a free provider: nothing is billed to stop', () => {
    expect(
      budgetRefusal({ modelEntryId: 'e-1', metered: false, harness: 'dsh', maxBudgetUsd: 5 }),
    ).toMatch(/provider is free/);
  });

  it('refuses one on a harness that reports no USD and runs no entry', () => {
    expect(
      budgetRefusal({ modelEntryId: null, metered: false, harness: 'dsh', maxBudgetUsd: 5 }),
    ).toMatch(/harness 'dsh' reports no USD cost/);
  });

  it("accepts Claude Code's caps, no ceiling anywhere, and refuses a ceiling of nothing", () => {
    expect(
      budgetRefusal({
        modelEntryId: null,
        metered: false,
        harness: 'claude_code',
        maxBudgetUsd: 10,
      }),
    ).toBeNull();
    expect(
      budgetRefusal({ modelEntryId: 'e-1', metered: false, harness: 'dsh', maxBudgetUsd: null }),
    ).toBeNull();
    expect(
      budgetRefusal({ modelEntryId: 'e-1', metered: true, harness: 'dsh', maxBudgetUsd: 0 }),
    ).toMatch(/more than 0/);
  });

  it('passes every seeded agent', () => {
    const metered = new Set([
      '00000000-0000-4000-8000-000000000050',
      '00000000-0000-4000-8000-000000000051',
    ]);
    for (const agent of SEED_AGENTS) {
      const fields = seedAgentFields(agent);
      expect(
        budgetRefusal({
          modelEntryId: agent.modelEntryId,
          metered: agent.modelEntryId !== null && metered.has(agent.modelEntryId),
          harness: fields.harness,
          maxBudgetUsd: fields.maxBudgetUsd,
        }),
      ).toBeNull();
    }
  });
});
