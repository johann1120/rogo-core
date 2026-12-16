// The session anchor's end-reason CHECK against `SESSION_END_REASONS`
// (_plans/cr-diagnosis-finds-the-cause.md 1b.1). `budget_continuation` joined the end reasons
// without the CHECK, so Postgres refused every budget-continuation save and the step failed as a
// lost lease (CR-12, prod, 2026-10-27). This reads the CHECK from the last migration that
// (re)defines `hosted_sessions_end_reason_known` and fails when its list and the domain's differ,
// so a new end reason cannot ship without its migration. No database: the migrations under
// `prisma/migrations/` are what every database is built from (`prisma migrate deploy`).

/* eslint-disable security/detect-non-literal-fs-filename -- the migrations folder under apps/api */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { SESSION_END_REASONS } from '../../../src/agent-execution/core/domain/session-anchor.js';

const MIGRATIONS = fileURLToPath(new URL('../../../prisma/migrations/', import.meta.url));
const CONSTRAINT = 'hosted_sessions_end_reason_known';

const byText = (a: string, b: string): number => a.localeCompare(b);

// The `ADD CONSTRAINT "<name>" CHECK (…);` statement of a migration, or null.
function checkOf(sql: string, name: string): string | null {
  const at = sql.indexOf(`ADD CONSTRAINT "${name}"`);
  if (at === -1) return null;
  const end = sql.indexOf(';', at);
  return end === -1 ? sql.slice(at) : sql.slice(at, end);
}

// The literals of `end_reason IN ('a', 'b', …)` in a CHECK as a migration writes it.
function endReasonsOfCheck(definition: string): string[] {
  const list = /end_reason\s+IN\s*\(([^)]*)\)/i.exec(definition)?.[1] ?? '';
  return [...list.matchAll(/'([^']*)'/g)].map((match) => match[1] ?? '');
}

// The CHECK as the last migration (by its timestamped folder) to add it defines it.
function lastCheck(): { migration: string; definition: string } {
  const folders = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted(byText);
  let found: { migration: string; definition: string } | null = null;
  for (const folder of folders) {
    let sql: string;
    try {
      sql = readFileSync(path.join(MIGRATIONS, folder, 'migration.sql'), 'utf8');
    } catch {
      continue;
    }
    const definition = checkOf(sql, CONSTRAINT);
    if (definition !== null) found = { migration: folder, definition };
  }
  if (found === null) throw new Error(`no migration adds ${CONSTRAINT}`);
  return found;
}

describe('hosted_sessions_end_reason_known', () => {
  it('reads the literals of a CHECK as a migration writes it', () => {
    const sql = `ALTER TABLE "agent_execution"."hosted_sessions" DROP CONSTRAINT "${CONSTRAINT}";
ALTER TABLE "agent_execution"."hosted_sessions" ADD CONSTRAINT "${CONSTRAINT}"
  CHECK (end_reason IS NULL OR end_reason IN
    ('idle', 'asked'));
-- a later statement
ALTER TABLE "x" ADD CONSTRAINT "other" CHECK (kind IN ('nope'));`;
    const definition = checkOf(sql, CONSTRAINT);
    expect(definition).not.toBeNull();
    expect(endReasonsOfCheck(definition ?? '')).toEqual(['idle', 'asked']);
    expect(checkOf(sql, 'missing')).toBeNull();
  });

  it('lists every SessionEndReason, and nothing else', () => {
    const { migration, definition } = lastCheck();
    expect(definition, migration).toMatch(/end_reason IS NULL/);
    expect(endReasonsOfCheck(definition).toSorted(byText), migration).toEqual(
      [...SESSION_END_REASONS].toSorted(byText),
    );
  });
});
