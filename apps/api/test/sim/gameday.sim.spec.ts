// J5 — the standing game-day RUN. Executes the versioned scenario library
// (gameday-scenarios.ts): every 'sim' scenario runs through the J1 harness and
// must reach its expected terminal with all J4 invariants green; every 'infra'
// scenario's PORT_FAULT_INJECTION policy must parse (so the operator runbook
// never rots). This is the composition of J1 + J3 + J4 as a repeatable habit.
//
// Lives in the `sim` project (real interpreter + dev server) — not `pnpm check`.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseFaultPolicy } from '../../src/platform/infrastructure/fault-injection/portFaults.js';

import { assertRunInvariants, createSimHarness, type SimHarness } from './_harness.js';
import {
  INFRA_GAME_DAY_SCENARIOS,
  type InfraGameDayScenario,
  SIM_GAME_DAY_SCENARIOS,
  type SimScenario,
} from './gameday-scenarios.js';

const SIM: readonly SimScenario[] = SIM_GAME_DAY_SCENARIOS;
const INFRA: readonly InfraGameDayScenario[] = INFRA_GAME_DAY_SCENARIOS;

let harness: SimHarness;
beforeAll(async () => {
  harness = await createSimHarness();
}, 120_000);
afterAll(async () => {
  await harness.shutdown();
});

describe('J5 — game-day: executable (sim) scenarios', () => {
  it.each(
    SIM.map((s) => [s.name, s] as const),
  )('scenario %s: reaches its expected terminal with invariants green', async (_name, scenario) => {
    const { result, events } = await harness.run(scenario.plan);
    // The resilience claim: the CR reached the expected outcome…
    expect(result.finalStatus).toBe(scenario.expect);
    // …and every J4 invariant held (throws with the seed to reproduce if not).
    assertRunInvariants(scenario.plan, result, events);
  });
});

describe('J5 — game-day: infra scenario runbooks stay valid', () => {
  it('every infra scenario has a parseable PORT_FAULT_INJECTION policy', () => {
    for (const scenario of INFRA) {
      // Fails loudly here (not at 3am on the e2e stack) if a runbook's policy rots.
      const policy = parseFaultPolicy(scenario.faultPolicy, false);
      expect(policy.rules.length).toBeGreaterThan(0);
      expect(scenario.runbook.length).toBeGreaterThan(0);
    }
  });

  it('exposes a non-trivial, uniquely-named scenario library', () => {
    const names = [...SIM, ...INFRA].map((s) => s.name);
    expect(new Set(names).size).toBe(names.length); // no dupes
    expect(SIM.length).toBeGreaterThanOrEqual(4);
    expect(INFRA.length).toBeGreaterThanOrEqual(3);
  });
});
