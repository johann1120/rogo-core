import { describe, expect, it } from 'vitest';
import {
  collisionFloor,
  plannedDatabaseKeysOf,
} from '../../../src/dispatch/core/overlap-score/floor.js';
import type { PathBlobChange } from '../../../src/shared/core/ports/GitService.port.js';

const schema = (model: string, table = model) =>
  `model ${model} {\n id String @id\n amount Int\n @@map("${table}")\n @@schema("ledger")\n}\n`;
const change = (path: string, before: string | null, after: string | null): PathBlobChange => ({
  path,
  before,
  after,
});
const floor = (left: readonly PathBlobChange[], right: readonly PathBlobChange[]) =>
  collisionFloor({ left: { changes: left }, right: { changes: right } });

describe('resource floor preservation corpus', () => {
  it('compares the mapped table across different Prisma paths and model names', () => {
    expect(
      floor(
        [change('one/schema.prisma', null, schema('Payment', 'payments'))],
        [change('two/schema.prisma', null, schema('Invoice', 'payments'))],
      ),
    ).toBe('Both change the same table:["ledger","payments"].');
  });
  it('retains both old and new table identities when a Prisma mapping changes', () => {
    expect(
      floor(
        [change('schema.prisma', schema('Payment', 'payments'), schema('Payment', 'paid'))],
        [change('change.sql', null, 'ALTER TABLE ledger.payments ADD COLUMN settled BOOLEAN;')],
      ),
    ).toBe('Both change the same table:["ledger","payments"].');
  });
  it('does not floor separate model appends', () => {
    expect(
      floor(
        [change('schema.prisma', '', schema('Payment'))],
        [change('schema.prisma', '', schema('Invoice'))],
      ),
    ).toBeNull();
  });
  it('counts removed SQL statements and preserves quoted schema identity', () => {
    expect(
      floor(
        [change('old.sql', 'ALTER TABLE "Ledger"."payments" ADD COLUMN settled BOOLEAN;', '')],
        [change('new.sql', null, 'CREATE INDEX paid_idx ON "Ledger"."payments"(id);')],
      ),
    ).toBe('Both change the same table:["Ledger","payments"].');
  });
  it('normalizes unquoted SQL names and distinguishes targets from references', () => {
    expect(
      floor(
        [change('one.sql', null, 'ALTER TABLE PAYMENTS ADD COLUMN settled BOOLEAN;')],
        [change('two.sql', null, 'UPDATE payments SET settled=true;')],
      ),
    ).toBe('Both change the same table:["public","payments"].');
    expect(
      floor(
        [change('one.sql', null, 'CREATE TABLE refunds(payment INT REFERENCES payments(id));')],
        [change('two.sql', null, 'CREATE TABLE receipts(payment INT REFERENCES payments(id));')],
      ),
    ).toBeNull();
  });
  it('retains the workflow floor before any shared database resource reason', () => {
    const bump = change('version.ts', 'WORKFLOW_VERSION = 4', 'WORKFLOW_VERSION = 5');
    const table = change('change.sql', null, 'ALTER TABLE payments ADD COLUMN settled BOOLEAN;');
    expect(floor([table, bump], [table, bump])).toBe('Both change requests bump WORKFLOW_VERSION.');
  });
  it('preserves input path order when more than one database identity is shared', () => {
    const sql = change('first.sql', null, 'ALTER TABLE receipts ADD COLUMN paid BOOLEAN;');
    const prisma = change('schema.prisma', null, schema('Payment'));
    expect(floor([sql, prisma], [prisma, sql])).toBe(
      'Both change the same table:["public","receipts"].',
    );
  });
  it('leaves incomplete Prisma and unsupported formats without a factual floor', () => {
    const incomplete = change('schema.prisma', null, 'model Payment {\n id String @id\n');
    const unsupported = change('schema.graphql', null, 'type Payment { id: ID! }');
    expect(floor([incomplete], [incomplete])).toBeNull();
    expect(floor([unsupported], [unsupported])).toBeNull();
  });
  it('keeps unresolved legacy citations empty while exact proposed models remain known', () => {
    expect(
      plannedDatabaseKeysOf(
        [{ kind: 'citation', path: 'schema.prisma', symbol: 'Payment' }],
        new Map(),
      ),
    ).toEqual([]);
    expect(
      plannedDatabaseKeysOf(
        [{ kind: 'prisma_model', path: 'schema.prisma', model: 'Payment' }],
        new Map(),
      ),
    ).toEqual(['model:schema.prisma:Payment']);
  });
  it('corrects the captured legacy false floor: an unclosed SQL comment is unknown', () => {
    const malformed = change(
      'malformed.sql',
      null,
      '/* ALTER TABLE payments ADD COLUMN settled BOOLEAN;',
    );
    expect(floor([malformed], [malformed])).toBeNull();
  });
});
