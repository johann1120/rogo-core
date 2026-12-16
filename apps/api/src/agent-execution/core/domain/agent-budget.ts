// The USD ceiling an agent may carry (_plans/llm-provider-design/design.md, D9,
// R44).
//
// An agent on a model entry is metered by its provider: a keyed provider bills,
// one with no key is free (D9). The ceiling binds on a metered run — the runner
// prices each request as it lands and stops at the next turn past it (Phase
// 4c) — and a free run is never stopped by it, so a free agent carries none: a
// ceiling nothing can reach is a promise nobody keeps. A chain onto a metered
// provider makes an agent metered (D7). An agent with no entry (Claude Code) is
// metered by its harness, and keeps the caps its catalog entry sets.
//
// Checked when an agent is written, where its entry is known; the catalog
// keeps checking its own entries against the harness (`profile-catalog.ts`).

import { type HarnessId, harnessCapabilities } from './execution-profile.js';

export interface AgentBudgetFields {
  readonly modelEntryId: string | null;
  // Whether the agent's entry, or any entry of its fallback chain, is on a
  // keyed provider. Read only when it has an entry.
  readonly metered: boolean;
  readonly harness: HarnessId;
  readonly maxBudgetUsd: number | null;
}

// Why this agent may not carry its ceiling, or null when it may.
export function budgetRefusal(agent: AgentBudgetFields): string | null {
  if (agent.maxBudgetUsd === null) return null;
  if (agent.maxBudgetUsd <= 0) return 'maxBudgetUsd must be more than 0.';
  if (agent.modelEntryId !== null) {
    return agent.metered
      ? null
      : `its provider is free (it takes no key), so nothing is billed for maxBudgetUsd ` +
          `(${String(agent.maxBudgetUsd)}) to stop.`;
  }
  if (!harnessCapabilities(agent.harness).usdMetered) {
    return `harness '${agent.harness}' reports no USD cost, so maxBudgetUsd must be null.`;
  }
  return null;
}
