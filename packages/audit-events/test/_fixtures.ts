// The fixture walk shared by the compatibility spec and its negative test.
// `test/fixtures/v<N>/*.jsonl` holds one accepted pino line per event type
// (JSON Lines, exactly as on the wire — one event per non-empty line). A
// line may be added; it is never edited or deleted — the set is the
// cross-repo contract the admin's ingest spec consumes from the vendored
// tarball.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { parseAuditEvent } from '../src/index.js';

export interface FixtureLine {
  version: number;
  file: string;
  line: string;
}

export interface FixtureFailure {
  version: number;
  file: string;
  error: string;
}

export function listFixtureLines(root: string): FixtureLine[] {
  const out: FixtureLine[] = [];
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the fixture root is the caller's
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    const version = dir.isDirectory() ? /^v(\d+)$/.exec(dir.name)?.[1] : undefined;
    if (version === undefined) continue;
    const versionDir = path.join(root, dir.name);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a child of the fixture root
    const files = readdirSync(versionDir)
      .filter((name) => name.endsWith('.jsonl'))
      .toSorted((a, b) => a.localeCompare(b));
    for (const file of files) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixture paths come from the walk
      const lines = readFileSync(path.join(versionDir, file), 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '');
      for (const line of lines) out.push({ version: Number(version), file, line });
    }
  }
  return out;
}

// Every fixture line must parse, and parse AS its directory's version — a
// v1 line that only parses because a v2 parser is lenient is a broken
// contract, not a passing one.
export function checkFixtures(root: string): FixtureFailure[] {
  const failures: FixtureFailure[] = [];
  for (const fixture of listFixtureLines(root)) {
    const result = parseAuditEvent(fixture.line);
    if (!result.ok) {
      failures.push({ version: fixture.version, file: fixture.file, error: result.error });
    } else if (result.event.schemaVersion !== fixture.version) {
      failures.push({
        version: fixture.version,
        file: fixture.file,
        error: `parsed as schemaVersion ${result.event.schemaVersion}`,
      });
    }
  }
  return failures;
}
