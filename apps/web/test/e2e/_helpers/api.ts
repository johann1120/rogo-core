// Thin fetch wrapper for talking to the live API from Playwright tests.
// AUTH_BYPASS=true is assumed; no token required. Throws on non-2xx so
// callers don't have to check status codes.

import { execFileSync } from 'node:child_process';

import { API_URL, PG_CONTAINER } from './stack';

export async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`);
  if (!res.ok) throw new Error(`GET ${path} → ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${path} → ${String(res.status)}: ${await res.text()}`);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH ${path} → ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

export async function apiDelete(path: string, body?: unknown): Promise<void> {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'DELETE',
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`DELETE ${path} → ${String(res.status)}: ${await res.text()}`);
  }
}

interface SqlResult {
  rows: Record<string, string>[];
}

// Side-effecting SQL (DELETE/UPDATE/etc). Returns nothing.
export function psqlExec(sql: string): void {
  execFileSync('docker', ['exec', PG_CONTAINER, 'psql', '-U', 'rogo', '-d', 'rogo', '-c', sql], {
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

// Run a query against Postgres directly (via docker exec). Used by waitFor
// helpers when polling the API is heavier than needed.
export function psqlQuery(sql: string): SqlResult {
  // -tA emits unaligned tuples-only output, easy to parse line-by-line.
  const out = execFileSync(
    'docker',
    ['exec', PG_CONTAINER, 'psql', '-U', 'rogo', '-d', 'rogo', '-tA', '-F', '|', '-c', sql],
    { encoding: 'utf8' },
  );
  const rows = out
    .split('\n')
    .filter((l) => l.length > 0)
    .map((line) => {
      const cols = line.split('|');
      // Caller knows their own column ordering — we just return them as
      // `_0`, `_1`, … so the caller can pick which they want.
      const row: Record<string, string> = {};
      for (const [i, v] of cols.entries()) row[`_${String(i)}`] = v;
      return row;
    });
  return { rows };
}
