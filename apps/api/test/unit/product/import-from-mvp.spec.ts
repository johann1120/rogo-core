import type { Client } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { checkMigration, database, runMove } from '../../../scripts/import-from-mvp.js';

const customer = '524cf409-6ed2-4bf5-b921-448814590c99';
const migration = {
  migration_name: '20261126140000_product_plan_format_version',
  checksum: '9c8bd446b91b385da0a5d6ff37c06c0ba8410a91ae00c8b68bd58e4812e5fa2b',
  finished_at: '2026-12-01',
};

describe('offline customer import', () => {
  it('accepts only the pinned migration and separate local databases', () => {
    checkMigration(migration);
    expect(() => {
      checkMigration({ ...migration, checksum: 'changed' });
    }).toThrow();
    expect(() => {
      checkMigration({ ...migration, finished_at: null });
    }).toThrow();
    expect(() => {
      checkMigration({ ...migration, migration_name: 'newer' });
    }).toThrow();
    for (const url of [
      'postgres://db.example:19303/rogo_move_target_x',
      'postgres://localhost:19303/rogo',
      'postgres://localhost:19303/rogo_move_source_x',
    ]) {
      expect(() => database(url, 'target')).toThrow();
    }
  });

  it.each(['interrupt', 'conflict', 'ambiguous'])('rolls back on %s', async (mode) => {
    const source = {
      query: vi.fn((sql: string) => {
        if (sql.includes('_prisma_migrations')) return { rows: [migration] };
        if (sql.includes('active_filings'))
          return { rows: [{ customers: 1, invalid: mode === 'ambiguous' ? 1 : 0 }] };
        return { rows: [{ data: '[]', count: 0 }] };
      }),
    };
    const target = {
      query: vi.fn((sql: string) => ({
        rowCount: mode === 'conflict' && sql.includes('mismatch') ? 1 : 0,
      })),
    };
    await expect(
      runMove(
        source as unknown as Client,
        target as unknown as Client,
        customer,
        'organization.clients',
      ),
    ).rejects.toThrow(
      new Map([
        ['interrupt', 'Interrupted'],
        ['conflict', 'Conflicting'],
        ['ambiguous', 'ambiguous'],
      ]).get(mode),
    );
    expect(target.query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(source.query).toHaveBeenLastCalledWith('ROLLBACK');
  });
});
