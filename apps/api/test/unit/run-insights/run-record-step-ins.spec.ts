// The run record's step-ins part (04-join-any-session, "Audit and run audit"): the `step_ins`
// assembler reads the CR's step-ins from its source into one json part — none when nobody stepped
// in — and the record view hands them to `steps.stepped_in@1` as `stepIns`, empty without the part.

import { describe, expect, it } from 'vitest';

import { RecordViewBuilder } from '../../../src/run-insights/core/run-analysis/checks/view-builder.js';
import {
  STEP_INS_KIND,
  STEP_INS_ROLE,
  stepInsAssembler,
} from '../../../src/run-insights/core/run-record/assemble/step-ins.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';

const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const INPUT = {
  changeRequestId: 'cr-1',
  kind: 'final' as const,
  run: { generation: 0, runId: null, endedAt: null },
  cr: null,
  identity: null,
  attempts: [],
  finalHead: null,
};
const ROWS = [
  { id: 'si-1', mode: 'steer', outcome: 'carried_on', requestedBy: 'auth0|ann' },
  { id: 'si-2', mode: 'copy', outcome: 'closed', requestedBy: 'auth0|bo' },
];

describe('the step_ins part', () => {
  it('is one json part of the CR’s step-ins, read for the CR asked', async () => {
    const asked: string[] = [];
    const assembler = stepInsAssembler({
      stepInsOf: (changeRequestId) => {
        asked.push(changeRequestId);
        return Promise.resolve(ROWS);
      },
    });
    expect(assembler.kind).toBe(STEP_INS_KIND);
    const assembled = await assembler.assemble(INPUT);
    expect(asked).toEqual(['cr-1']);
    expect(assembled.parts.map((p) => p.role)).toEqual([STEP_INS_ROLE]);
    expect(assembled.parts[0]?.part).toMatchObject({ kind: STEP_INS_KIND, encoding: 'json' });
    expect(assembled.parts[0]?.part.json).toEqual({ stepIns: ROWS });
  });

  it('is no part at all when nobody stepped in', async () => {
    const assembled = await stepInsAssembler({ stepInsOf: () => Promise.resolve([]) }).assemble(
      INPUT,
    );
    expect(assembled).toEqual({ parts: [], gaps: [] });
  });

  it('reaches the record view as `stepIns`, empty on a record without it', async () => {
    const store = new InMemoryRunRecordStore();
    const assembled = await stepInsAssembler({ stepInsOf: () => Promise.resolve(ROWS) }).assemble(
      INPUT,
    );
    const withPart = await writeFixtureRecord(store, {
      customerId: CUSTOMER,
      parts: assembled.parts,
    });
    const without = await writeFixtureRecord(store, { customerId: CUSTOMER });
    const builder = new RecordViewBuilder(store);

    const view = await builder.build(withPart.recordId);
    expect(view?.partRoles).toContain(STEP_INS_ROLE);
    expect(view?.stepIns.map((row) => row['id'])).toEqual(['si-1', 'si-2']);
    expect((await builder.build(without.recordId))?.stepIns).toEqual([]);
  });
});
