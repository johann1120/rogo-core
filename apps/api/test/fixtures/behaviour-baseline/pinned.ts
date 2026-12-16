// The behaviour baseline's one compare-or-record helper (README.md): a value computed now against
// the committed file that pins it, or — under UPDATE_BEHAVIOUR_BASELINE=1 — written over it. Used
// by `test/unit/change-requests/behaviour-baseline.spec.ts` and the `legacy-*.spec.ts` beside it.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from this folder */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'vitest';

export const BASELINE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.resolve(BASELINE_DIR, '..');
export const UPDATE_BASELINE = process.env['UPDATE_BEHAVIOUR_BASELINE'] === '1';

/**
 * Compare `actual` with the committed `relPath` (under this folder), or record it under
 * UPDATE_BEHAVIOUR_BASELINE=1. JSON is compared by its value in key order — biome formats the
 * committed file, and its whitespace does not count; text is compared byte for byte.
 */
export function pinned(relPath: string, actual: string, kind: 'json' | 'text'): void {
  const file = path.join(BASELINE_DIR, relPath);
  if (UPDATE_BASELINE) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  expect(
    existsSync(file),
    `${relPath} is not recorded — UPDATE_BEHAVIOUR_BASELINE=1 records it (behaviour-baseline/README.md)`,
  ).toBe(true);
  const recorded = readFileSync(file, 'utf8');
  if (kind === 'json') {
    expect(JSON.stringify(JSON.parse(actual), null, 2), relPath).toBe(
      JSON.stringify(JSON.parse(recorded), null, 2),
    );
  } else {
    expect(actual, relPath).toBe(recorded);
  }
}

/** A value as a pinned JSON file holds it. */
export function pinnedJson(relPath: string, value: unknown): void {
  pinned(relPath, `${JSON.stringify(value, null, 2)}\n`, 'json');
}

/** A JSON fixture under `test/fixtures/`, parsed. */
export function readFixtureJson(relPath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, relPath), 'utf8')) as Record<
    string,
    unknown
  >;
}
