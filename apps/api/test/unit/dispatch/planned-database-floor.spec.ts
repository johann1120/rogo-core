import { type DatabaseTarget, deliveryLayoutOf } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { renderChangeList } from '../../../src/change-requests/core/activities/solution-design/renderers.js';
import { plannedDatabaseTargetsOf } from '../../../src/change-requests/core/pipeline/in-flight/planned-database-targets.js';
import { SelectedEvidenceDocuments } from '../../../src/change-requests/core/pipeline/in-flight/SelectedEvidenceDocuments.js';
import {
  gatherEvidence,
  type OverlapDetails,
} from '../../../src/dispatch/core/overlap-score/evidence.js';
import {
  collisionFloor,
  plannedDatabaseKeysOf,
} from '../../../src/dispatch/core/overlap-score/floor.js';
import { GitOverlapEvidence } from '../../../src/dispatch/infrastructure/git/GitOverlapEvidence.js';
import { dcr, dispatchFacts } from '../../_helpers/dispatch.js';

const SCHEMA = 'apps/api/prisma/schema.prisma';
const PAYMENT =
  'model Payment {\n id String @id\n amount Int\n @@map("payments")\n @@schema("ledger")\n}\n';

function row(symbol = 'Payment', databaseTarget?: DatabaseTarget) {
  return {
    name: 'A label is never a target',
    change: 'Adjust the amount.',
    citations: [{ path: SCHEMA, symbol, justification: 'This is the exact schema symbol.' }],
    ...(databaseTarget === undefined ? {} : { databaseTarget }),
  };
}
function design(changes: unknown[]) {
  return { payload: { dataModelChanges: changes } };
}

describe('planned database targets from the accepted design', () => {
  it('reads the doer delivery layout and the legacy layout through the same reader', () => {
    const legacy = design([row()]);
    const modern = deliveryLayoutOf(legacy, { side: 'doer' }).layout;
    const expected = [{ kind: 'citation', path: SCHEMA, symbol: 'Payment' }];
    expect(plannedDatabaseTargetsOf({ detailed: legacy, architect: null })).toEqual(expected);
    expect(plannedDatabaseTargetsOf({ detailed: modern, architect: null })).toEqual(expected);
  });

  it('uses the accepted detailed design in preference to an earlier high-level design', () => {
    expect(plannedDatabaseTargetsOf({ detailed: design([]), architect: design([row()]) })).toEqual(
      [],
    );
    expect(plannedDatabaseTargetsOf({ detailed: null, architect: design([row()]) })).toEqual([
      { kind: 'citation', path: SCHEMA, symbol: 'Payment' },
    ]);
  });

  it('does not invent a target from name/change prose, a path without a symbol, or an unsafe path', () => {
    expect(
      plannedDatabaseTargetsOf({
        detailed: design([
          { name: 'Payment', change: 'Change the Payment model in schema.prisma', citations: [] },
          { ...row(), citations: [{ path: SCHEMA, justification: 'No symbol' }] },
          { ...row(), citations: [{ path: '../schema.prisma', symbol: 'Payment' }] },
        ]),
        architect: null,
      }),
    ).toEqual([]);
  });

  it('renders an exact proposed database target for the reviewer, without changing old rows', () => {
    expect(
      renderChangeList([
        row('Payment', { kind: 'sql_table', schema: 'ledger', table: 'payments' }),
      ]),
    ).toContain('Database target: table `ledger.payments`');
    expect(renderChangeList([row()])).not.toContain('Database target');
  });
});

describe('the factual floor before either side has code', () => {
  it('resolves a candidate and window design to the same existing model, and the two meet in the collision floor', async () => {
    const plans = plannedDatabaseTargetsOf({ detailed: design([row()]), architect: null });
    const left = dcr(1, { started: true });
    const right = dcr(2, { started: true });
    for (const cr of [left, right]) {
      cr.plannedDatabaseTargets = plans;
      cr.overlapSources = { version: 'empty', brief: null, documents: [], accepted: [] };
      cr.overlapIdentity = {
        changeRequestId: cr.ref.id,
        designVersion: `design-${cr.ref.id}`,
        headSha: 'base',
        baseSha: 'base',
      };
    }
    const adapter = new GitOverlapEvidence(
      {
        treeEvidence: () => Promise.resolve({ diff: '', changes: [] }),
        pathChurn: () => Promise.resolve([]),
        readFilesAtSha: (_repo, _sha, paths) =>
          Promise.resolve(paths.map((path) => ({ path, content: PAYMENT }))),
      },
      new SelectedEvidenceDocuments({ revision: () => Promise.resolve(null) }),
    );
    const details = new Map<string, OverlapDetails>();
    for (const cr of [left, right]) {
      const detail = await adapter.of(cr, new Date());
      if (detail === null) throw new Error('Missing fixture evidence');
      details.set(cr.ref.id, detail);
    }
    const evidence = gatherEvidence(left, right, dispatchFacts(), details);
    if (evidence === null) throw new Error('Missing pair');
    expect(evidence.left.changes).toEqual([]);
    expect(evidence.right.changes).toEqual([]);
    expect(collisionFloor(evidence)).not.toBeNull();
  });

  it('explicit new model targets collide without source bytes, but distinct proposed models do not', () => {
    const keys = plannedDatabaseKeysOf(
      [{ kind: 'prisma_model', path: SCHEMA, model: 'NewPayment' }],
      new Map(),
    );
    const other = plannedDatabaseKeysOf(
      [{ kind: 'prisma_model', path: SCHEMA, model: 'NewInvoice' }],
      new Map(),
    );
    expect(keys).toEqual([`model:${SCHEMA}:NewPayment`]);
    expect(other.some((key) => keys.includes(key))).toBe(false);
    expect(
      collisionFloor({
        left: { changes: [], databaseKeys: keys },
        right: { changes: [], databaseKeys: keys },
      }),
    ).not.toBeNull();
    expect(
      collisionFloor({
        left: { changes: [], databaseKeys: keys },
        right: { changes: [], databaseKeys: other },
      }),
    ).toBeNull();
  });

  it('a planned mapped Prisma model meets a SQL table, with schema identity preserved', () => {
    const model = plannedDatabaseKeysOf(
      [{ kind: 'citation', path: SCHEMA, symbol: 'Payment.amount' }],
      new Map([[SCHEMA, PAYMENT]]),
    );
    const table = plannedDatabaseKeysOf(
      [{ kind: 'sql_table', schema: 'ledger', table: 'payments' }],
      new Map(),
    );
    const differentSchema = plannedDatabaseKeysOf(
      [{ kind: 'sql_table', schema: 'reporting', table: 'payments' }],
      new Map(),
    );
    expect(table.some((key) => model.includes(key))).toBe(true);
    expect(differentSchema.some((key) => model.includes(key))).toBe(false);
  });

  it('a citation to a field, enum or index never becomes a model/table by name alone', () => {
    const sql = 'CREATE INDEX ledger_payments_idx ON ledger.payments(id);';
    const targets = plannedDatabaseTargetsOf({
      detailed: design([
        row('amount'),
        row('PaymentStatus'),
        { ...row(), citations: [{ path: 'migration.sql', symbol: 'ledger_payments_idx' }] },
        { ...row(), citations: [{ path: 'migration.sql', symbol: 'payments' }] },
      ]),
      architect: null,
    });
    expect(
      plannedDatabaseKeysOf(
        targets,
        new Map([
          [SCHEMA, `${PAYMENT}\nenum PaymentStatus {\n PAID\n}\n`],
          ['migration.sql', sql],
        ]),
      ),
    ).toEqual([]);
  });

  it('schema-qualified SQL citations resolve only in their named schema', () => {
    const sources = new Map([
      ['migration.sql', 'ALTER TABLE ledger.payments ADD COLUMN paid BOOLEAN;'],
    ]);
    expect(
      plannedDatabaseKeysOf(
        [{ kind: 'citation', path: 'migration.sql', symbol: 'ledger.payments' }],
        sources,
      ),
    ).toEqual(['table:["ledger","payments"]']);
    expect(
      plannedDatabaseKeysOf(
        [{ kind: 'citation', path: 'migration.sql', symbol: 'reporting.payments' }],
        sources,
      ),
    ).toEqual([]);
  });
});
