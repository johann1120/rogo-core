// _plans/agent-run-caps-as-settings.md 2.5 — an attempt's `caps` carries the effective turn cap and
// the setting it came from (`maxTurnsSetting`). A record written before the key existed has none,
// and the record view reads it the same, the key simply absent.

import { describe, expect, it } from 'vitest';

import { RecordViewBuilder } from '../../../src/run-insights/core/run-analysis/checks/view-builder.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';

const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const BEFORE = { maxTurns: 100, maxBudgetUsd: null, taskBudgetTokens: null, budget: null };
const AFTER = { ...BEFORE, maxTurns: 1000, maxTurnsSetting: 'harnesses.headless.maxTurns' };

describe("an attempt's caps in the record view", () => {
  it('reads an old row without maxTurnsSetting and a new row with it', async () => {
    const store = new InMemoryRunRecordStore();
    const { recordId } = await writeFixtureRecord(store, {
      customerId: CUSTOMER,
      attempts: [
        {
          id: 'old',
          activityType: 'developer',
          startedAt: '2026-10-01T00:00:00.000Z',
          extra: { caps: BEFORE },
        },
        {
          id: 'new',
          activityType: 'developer',
          startedAt: '2026-10-28T00:00:00.000Z',
          extra: { caps: AFTER },
        },
      ],
    });
    const view = await new RecordViewBuilder(store).build(recordId);
    const [old, current] = view?.attempts ?? [];
    expect(old?.caps).toEqual(BEFORE);
    expect(old?.caps?.['maxTurnsSetting']).toBeUndefined();
    expect(current?.caps).toEqual(AFTER);
  });
});
