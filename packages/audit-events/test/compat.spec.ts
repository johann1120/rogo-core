// The compatibility gate: every fixture of every version parses, today and
// after every schema change. A fixture may be added, never edited or deleted.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { AUDIT_EVENT_TYPES, SCHEMA_VERSION } from '../src/index.js';

import { checkFixtures, listFixtureLines } from './_fixtures.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');

// A throwaway fixture tree under a temp dir — the negative tests' input.
function writeFixtures(root: string, version: string, files: Record<string, string>): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a mkdtemp child
  mkdirSync(path.join(root, version));
  for (const [name, line] of Object.entries(files)) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a mkdtemp child
    writeFileSync(path.join(root, version, name), `${line}\n`);
  }
}

function firstV1Line(): string {
  const fixture = listFixtureLines(FIXTURES).find((entry) => entry.version === 1);
  if (fixture === undefined) throw new Error('no v1 fixture to copy');
  return fixture.line;
}

describe('fixture compatibility', () => {
  it('every fixture line of every version parses as its version', () => {
    expect(checkFixtures(FIXTURES)).toEqual([]);
  });

  it('the current version has at least one fixture per event type', () => {
    const files = listFixtureLines(FIXTURES)
      .filter((fixture) => fixture.version === SCHEMA_VERSION)
      .map((fixture) => fixture.file);
    for (const type of AUDIT_EVENT_TYPES) {
      expect(files, `missing fixture for ${type}`).toContain(`${type}.jsonl`);
    }
  });

  // 0.17.0 — an agent act by a person through a model, each `via` form, among the fixtures.
  it('holds an agent act by a person through a model in each via form', () => {
    const vias = listFixtureLines(FIXTURES).flatMap((fixture) => {
      const parsed = JSON.parse(fixture.line) as { payload?: { agent?: { via?: unknown } } };
      const via = parsed.payload?.agent?.via;
      return via === undefined ? [] : [via];
    });
    expect(vias).toContainEqual(expect.objectContaining({ conversationId: expect.any(String) }));
    expect(vias).toContainEqual({ editor: 'claude_code' });
  });

  // `session.interrupted` names what stopped the drive (`reason`, rogo-mvp
  // `_plans/cr-diagnosis-finds-the-cause.md` 1.5), among the fixtures beside lines without it.
  it('holds a session.interrupted line with a reason and one without', () => {
    const reasons = listFixtureLines(FIXTURES).flatMap((fixture) => {
      const parsed = JSON.parse(fixture.line) as { type?: string; payload?: { reason?: unknown } };
      return parsed.type === 'session.interrupted' ? [parsed.payload?.reason] : [];
    });
    expect(reasons).toContainEqual(expect.any(String));
    expect(reasons).toContain(undefined);
  });

  it('there is a fixture directory for every version up to the current one', () => {
    const versions = new Set(listFixtureLines(FIXTURES).map((fixture) => fixture.version));
    for (let version = 1; version <= SCHEMA_VERSION; version += 1) {
      expect(versions.has(version), `no fixtures for v${version}`).toBe(true);
    }
  });
});

describe('the fixture walk itself', () => {
  let tmp: string | undefined;
  afterEach(() => {
    if (tmp !== undefined) rmSync(tmp, { recursive: true, force: true });
  });

  it('reports a fixture that no longer parses, by file and reason', () => {
    tmp = mkdtempSync(path.join(tmpdir(), 'audit-fixtures-'));
    const good = firstV1Line();
    const broken = JSON.stringify({ ...JSON.parse(good), eventId: 'not-a-uuid' });
    writeFixtures(tmp, 'v1', { 'kept.jsonl': good, 'broken.jsonl': broken });

    expect(checkFixtures(tmp)).toEqual([
      { version: 1, file: 'broken.jsonl', error: expect.stringMatching(/eventId/) },
    ]);
  });

  it('reports a fixture filed under the wrong version', () => {
    tmp = mkdtempSync(path.join(tmpdir(), 'audit-fixtures-'));
    writeFixtures(tmp, 'v2', { 'misfiled.jsonl': firstV1Line() });

    expect(checkFixtures(tmp)).toEqual([
      { version: 2, file: 'misfiled.jsonl', error: 'parsed as schemaVersion 1' },
    ]);
  });
});
