// `dispatch.progress` (_plans/dispatcher-keeps-work-moving.md 5.4): fails per stalled customer,
// naming the root, the one action and since when; passes with no stall; never blocking.

import { describe, expect, it } from 'vitest';

import { DispatchPulse } from '../../../src/dispatch/core/pulse.js';
import { DispatchProgressReadinessCheck } from '../../../src/platform/core/health/DispatchProgressReadinessCheck.js';

const stall = {
  customerId: 'k1',
  changeRequestId: 'cr17',
  display: 'CR-17',
  action: 'its code is committed — a person approves the redo of its detailed_design',
  evidence: {},
};

describe('DispatchProgressReadinessCheck', () => {
  it('passes with no stall, and is not blocking', async () => {
    const pulse = new DispatchPulse();
    const check = new DispatchProgressReadinessCheck({
      stalls: () => pulse.stalls(),
      customerName: () => Promise.resolve('Shyfox'),
    });
    expect(check.blocking).toBe(false);
    expect(await check.run()).toMatchObject({ passed: true });
  });

  it('names the customer, the root, the action and since when; keeps since; clears', async () => {
    const pulse = new DispatchPulse();
    const first = new Date('2026-11-05T01:00:00.000Z');
    expect(pulse.recordStall('k1', stall, first)).toBe(true);
    expect(pulse.recordStall('k1', stall, new Date('2026-11-05T02:00:00.000Z'))).toBe(false);
    const check = new DispatchProgressReadinessCheck({
      stalls: () => pulse.stalls(),
      customerName: () => Promise.resolve('Shyfox'),
    });
    const outcome = await check.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain('Shyfox');
    expect(outcome.detail).toContain('CR-17');
    expect(outcome.detail).toContain('a person approves');
    expect(outcome.detail).toContain(first.toISOString());
    pulse.recordStall('k1', null, new Date());
    expect((await check.run()).passed).toBe(true);
  });
});
