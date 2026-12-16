// Grafana's read-only role's login (_plans/cr-retro/run-audit-service.md, 4.1): nothing without a
// password, never the password in the statement, and never a failure out of it.

import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { ensureGrafanaLogin, scramVerifier } from '../../../scripts/grafana-role.js';

describe('grafana-role', () => {
  it('makes a SCRAM-SHA-256 verifier Postgres stores as it is', () => {
    const salt = Buffer.from('0123456789abcdef');
    const verifier = scramVerifier('pencil', salt);
    const [scheme, params, keys] = verifier.split('$');
    expect(scheme).toBe('SCRAM-SHA-256');
    expect(params).toBe(`4096:${salt.toString('base64')}`);
    const salted = pbkdf2Sync('pencil', salt, 4096, 32, 'sha256');
    const stored = createHash('sha256')
      .update(createHmac('sha256', salted).update('Client Key').digest())
      .digest('base64');
    const server = createHmac('sha256', salted).update('Server Key').digest('base64');
    expect(keys).toBe(`${stored}:${server}`);
    // A fresh salt each time.
    expect(scramVerifier('pencil')).not.toBe(scramVerifier('pencil'));
  });

  it('does nothing without a password', async () => {
    const statements: string[] = [];
    const outcome = await ensureGrafanaLogin({
      password: undefined,
      execute: (sql) => {
        statements.push(sql);
        return Promise.resolve();
      },
      log: () => {
        /* silent */
      },
    });
    expect(outcome).toBe('skipped');
    expect(statements).toEqual([]);
  });

  it('gives the role its login, the password never in the statement', async () => {
    const statements: string[] = [];
    const outcome = await ensureGrafanaLogin({
      password: 'hunter2-secret',
      execute: (sql) => {
        statements.push(sql);
        return Promise.resolve();
      },
      log: () => {
        /* silent */
      },
    });
    expect(outcome).toBe('set');
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(
      /^ALTER ROLE "grafana_rogo_ro" WITH LOGIN PASSWORD 'SCRAM-SHA-256\$4096:[^']+'$/,
    );
    expect(statements[0]).not.toContain('hunter2');
  });

  it('logs a failure and carries on', async () => {
    const lines: string[] = [];
    const outcome = await ensureGrafanaLogin({
      password: 'x',
      execute: () => Promise.reject(new Error('role "grafana_rogo_ro" does not exist')),
      log: (line) => lines.push(line),
    });
    expect(outcome).toBe('failed');
    expect(lines.join('\n')).toMatch(/carrying on: role "grafana_rogo_ro" does not exist/);
  });
});
