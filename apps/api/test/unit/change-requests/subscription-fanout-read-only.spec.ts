// Only read-only steps run side by side in one worktree (_plans/subscription-fallback/design.md,
// D6): every validator a gate can schedule together is a read-only contract or a system step. A
// run that fails over to another subscription link skips the workspace restore when read-only —
// which is safe only because of this — so a gate that ever fans a WRITING step out beside others
// fails here first. A read-only run on a harness that cannot hold one (Codex) works in its own
// copy of the worktree, never in the shared one, so it changes nothing its siblings read
// (codex-look-only-steps.md).

import { describe, expect, it } from 'vitest';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { STEP_TABLES } from '../../../src/change-requests/core/pipeline/step-tables.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/registry.js';

function validatorsOf(config: Record<string, unknown> | undefined): string[] {
  if (config === undefined) return [];
  const flat = Array.isArray(config['validator_activity_types'])
    ? (config['validator_activity_types'] as string[])
    : [];
  const byLevel = (config['validators_by_level'] ?? {}) as Record<string, string[]>;
  return [...flat, ...Object.values(byLevel).flat()];
}

describe('the fan-out', () => {
  it('schedules only read-only contracts and system steps side by side', () => {
    registerActivityContracts();
    const scheduled = new Set(
      Object.values(STEP_TABLES)
        .flat()
        .filter((row) => row.kind === 'gate_cycle')
        .flatMap((row) => validatorsOf(row.config as Record<string, unknown> | undefined)),
    );
    expect(scheduled.size).toBeGreaterThan(0);
    const writing = [...scheduled].filter((type) => {
      const definition = activityTypeDefinition(type);
      if (definition === null) throw new Error(`unknown activity type ${type}`);
      if (definition.mode === 'system' || definition.structuredContract === undefined) return false;
      return getStructuredContract(definition.structuredContract).writesWorktree === true;
    });
    expect(writing).toEqual([]);
  });
});
