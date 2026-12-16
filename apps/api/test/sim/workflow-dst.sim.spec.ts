// J1 — deterministic simulation of the REAL CR workflow interpreter. Runs a
// batch of seeded scenarios (complete / fail / block+resume / cancel /
// pause+resume) through @temporalio/testing's time-skipping server and asserts
// the J4 invariants on each run's recorded event trajectory. A failure prints
// the seed for exact replay. Lives in the `sim` project (bundle + test-server
// cost) — not the fast `pnpm check`.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assertRunInvariants, createSimHarness, planForSeed, type SimHarness } from './_harness.js';

let harness: SimHarness;

beforeAll(async () => {
  harness = await createSimHarness();
}, 120_000);

afterAll(async () => {
  await harness.shutdown();
});

describe('J1 — workflow interpreter DST', () => {
  // A spread of seeds covering all five scenario kinds and a range of target
  // steps. Each run spins a pristine dev server, so the count is bounded; the
  // explicit cancel/block cases below pin the two control paths specifically.
  const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);

  it.each(SEEDS)('seed %i: real interpreter run satisfies the J4 invariants', async (seed) => {
    const plan = planForSeed(seed);
    const { result, events } = await harness.run(plan);

    // The run reached a legal terminal (never wedged mid-flight).
    expect(['completed', 'failed', 'cancelled']).toContain(result.finalStatus);
    // The recorded trajectory holds every invariant (throws with the seed if not).
    assertRunInvariants(plan, result, events);
  });

  it('a cancel scenario actually reaches cancelled and cleans up once', async () => {
    // seed chosen so planForSeed → cancel; assert the specific terminal.
    let cancelSeed = -1;
    for (let s = 1; s < 500 && cancelSeed < 0; s++) {
      if (planForSeed(s).scenario === 'cancel') cancelSeed = s;
    }
    expect(cancelSeed).toBeGreaterThan(0);
    const plan = planForSeed(cancelSeed);
    const { result, events } = await harness.run(plan);
    expect(result.finalStatus).toBe('cancelled');
    expect(events.filter((e) => e.type === 'cr.workflow.cancelled')).toHaveLength(1);
    assertRunInvariants(plan, result, events);
  });

  it('a block scenario parks then resumes to completion', async () => {
    let blockSeed = -1;
    for (let s = 1; s < 500 && blockSeed < 0; s++) {
      if (planForSeed(s).scenario === 'block') blockSeed = s;
    }
    expect(blockSeed).toBeGreaterThan(0);
    const plan = planForSeed(blockSeed);
    const { result, events } = await harness.run(plan);
    // Entered blocked (emitted cr.blocked) and still finished cleanly.
    expect(events.some((e) => e.type === 'cr.state.changed' && e.data['park'] != null)).toBe(true);
    expect(result.finalStatus).toBe('completed');
    assertRunInvariants(plan, result, events);
  });
});
