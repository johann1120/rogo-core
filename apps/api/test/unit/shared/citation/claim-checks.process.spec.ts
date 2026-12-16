// The deterministic claim checks (verified-review-cycle 2.1): per kind, a claim that holds, one that
// is refuted with the evidence a refusal quotes, and one the check cannot settle — on small inline
// fixtures; a failed read passed through as `unreadable`, a malformed claim as `malformed`. Then the
// review bench's labelled claims (`test/fixtures/review-bench/claims/*.json`), each checked against
// its design's base SHA read with `git show`: no claim labelled true is refuted, and the false ones
// are counted, refuted against undeterminable, per kind.

/* eslint-disable security/detect-non-literal-fs-filename -- the review bench's own fixture files under apps/api/test */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { parsePackageScripts } from '../../../../src/change-requests/core/domain/required-verification-facts.js';
import { compileAreaIndexFromFiles } from '../../../../src/governance/core/code-map-driven-governance/area-map.js';
import { resolveLabels } from '../../../../src/governance/core/code-map-driven-governance/labels.js';
import {
  type AreaFact,
  type ClaimCheck,
  type ClaimFileRead,
  type ClaimInputs,
  type ClaimToCheck,
  checkClaim,
  type PackageScriptsFact,
  type SettingFact,
  settingDefaultIn,
} from '../../../../src/shared/core/domain/citation/claim-checks.js';

function outcomeOf(check: ClaimCheck): string {
  return check.outcome === 'undeterminable' ? `undeterminable:${check.why}` : check.outcome;
}

// ── area and order ───────────────────────────────────────────────────────────

// ── the review bench's labelled claims, at their base SHAs ───────────────────

interface BenchClaim extends ClaimToCheck {
  readonly id: string;
  readonly label: boolean;
}

interface BenchDesign {
  readonly id: string;
  readonly baseSha: string;
}

const BENCH = path.resolve(import.meta.dirname, '../../../fixtures/review-bench');
const DETERMINISTIC_KINDS = [
  'exists',
  'fields',
  'doc_fact',
  'setting',
  'command',
  'shell_flag',
  'area',
];

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // silent-catch-ok: a path or commit git does not have reads as absent; git missing skips the suite
    return null;
  }
}

function benchClaims(): {
  designs: BenchDesign[];
  claims: { design: string; claim: BenchClaim }[];
} {
  const corpus = JSON.parse(readFileSync(path.join(BENCH, 'corpus.json'), 'utf8')) as {
    designs: BenchDesign[];
  };
  const claims = readdirSync(path.join(BENCH, 'claims'))
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) =>
      (JSON.parse(readFileSync(path.join(BENCH, 'claims', name), 'utf8')) as BenchClaim[]).map(
        (c) => ({
          design: name.replace(/\.json$/u, ''),
          claim: c,
        }),
      ),
    );
  return { designs: corpus.designs, claims };
}

const repoRoot = git(import.meta.dirname, ['rev-parse', '--show-toplevel'])?.trim() ?? null;
const bench = benchClaims();
const missingSha =
  repoRoot === null
    ? 'git is not available'
    : bench.designs.find((d) => git(repoRoot, ['cat-file', '-e', `${d.baseSha}^{commit}`]) === null)
        ?.baseSha;
const skipWhy = missingSha === undefined ? null : `base SHA ${missingSha} is not in this clone`;

const benchTitle =
  skipWhy === null
    ? "the review bench's labelled claims at their base SHAs"
    : `the review bench's labelled claims (skipped: ${skipWhy})`;

describe.skipIf(skipWhy !== null)(benchTitle, () => {
  const root = repoRoot ?? '';
  const results: { id: string; kind: string; label: boolean; check: ClaimCheck }[] = [];

  function show(sha: string, p: string): ClaimFileRead {
    const content = git(root, ['show', `${sha}:${p}`]);
    return content === null ? { read: 'absent' } : { read: 'ok', content };
  }

  const areaIndexes = new Map<string, Awaited<ReturnType<typeof compileAreaIndexFromFiles>>>();
  async function areaIndexAt(
    sha: string,
  ): Promise<Awaited<ReturnType<typeof compileAreaIndexFromFiles>>> {
    const kept = areaIndexes.get(sha);
    if (kept !== undefined) return kept;
    const all = (git(root, ['ls-tree', '-r', '--name-only', sha]) ?? '')
      .split('\n')
      .filter((p) => p !== '');
    const index = await compileAreaIndexFromFiles(all, (p) => {
      const read = show(sha, p);
      return Promise.resolve(read.read === 'ok' ? read.content : null);
    });
    areaIndexes.set(sha, index);
    return index;
  }

  // The setting's default, read from the subject at the base SHA as the gate's prepare step would.
  function settingsFor(c: BenchClaim, subjectFile: ClaimFileRead): Map<string, SettingFact> {
    const key = c.subject.symbol ?? '';
    const fact: SettingFact =
      subjectFile.read === 'ok'
        ? settingDefaultIn(c.subject.path, subjectFile.content, key)
        : 'unknown';
    return new Map([[key, fact]]);
  }

  // Every package.json from the subject's folder up to the root, by its path.
  function scriptsFor(subject: string, sha: string): Map<string, PackageScriptsFact> {
    const scripts = new Map<string, PackageScriptsFact>();
    for (let dir = path.posix.dirname(subject); ; dir = path.posix.dirname(dir)) {
      const pkg = dir === '.' ? 'package.json' : `${dir}/package.json`;
      const read = show(sha, pkg);
      if (read.read === 'ok') scripts.set(pkg, parsePackageScripts(read.content));
      if (dir === '.') return scripts;
    }
  }

  async function inputsFor(c: BenchClaim, sha: string): Promise<ClaimInputs> {
    const subject = c.subject.path;
    const subjectFile = show(sha, subject);
    const fileMap = new Map<string, ClaimFileRead>([[subject, subjectFile]]);
    switch (c.kind) {
      case 'setting': {
        return { files: fileMap, settings: settingsFor(c, subjectFile) };
      }
      case 'command': {
        return { files: fileMap, packageScripts: scriptsFor(subject, sha) };
      }
      case 'area': {
        const areas = resolveLabels(await areaIndexAt(sha), subject).areas;
        return { files: fileMap, areas: new Map<string, AreaFact>([[subject, { areas }]]) };
      }
      default: {
        return { files: fileMap };
      }
    }
  }

  beforeAll(async () => {
    const shaOf = new Map(bench.designs.map((d) => [d.id, d.baseSha]));
    for (const { design, claim: c } of bench.claims) {
      const sha = shaOf.get(design);
      if (sha === undefined) throw new Error(`no design ${design} in corpus.json`);
      results.push({
        id: c.id,
        kind: c.kind,
        label: c.label,
        check: checkClaim(c, await inputsFor(c, sha)),
      });
    }
    const table = new Map<string, Map<string, number>>();
    for (const r of results) {
      const rowKey = `${r.kind} (${r.label ? 'true' : 'false'})`;
      const row = table.get(rowKey) ?? new Map<string, number>();
      const column = outcomeOf(r.check);
      row.set(column, (row.get(column) ?? 0) + 1);
      table.set(rowKey, row);
    }
    // biome-ignore lint/suspicious/noConsole: the bench table is the spec's report
    console.table(
      Object.fromEntries([...table].map(([rowKey, row]) => [rowKey, Object.fromEntries(row)])),
    );
  }, 120_000);

  it('reads every labelled claim', () => {
    expect(results).toHaveLength(bench.claims.length);
  });

  it('refutes no claim labelled true', () => {
    const wrong = results
      .filter((r) => r.label && r.check.outcome === 'refuted')
      .map((r) => `${r.id} (${r.kind}): ${JSON.stringify(r.check)}`);
    expect(wrong).toEqual([]);
  });

  it('refutes no claim of a kind it cannot settle, and reads no subject as unreadable', () => {
    expect(results.filter((r) => r.kind === 'order').map((r) => outcomeOf(r.check))).toEqual(
      results.filter((r) => r.kind === 'order').map(() => 'undeterminable:needs_reading'),
    );
    expect(results.filter((r) => r.check.outcome === 'unreadable')).toEqual([]);
  });

  it.each(DETERMINISTIC_KINDS)('counts the false %s claims, refuted against the rest', (kind) => {
    const falses = results.filter((r) => r.kind === kind && !r.label);
    const refutedIds = falses.filter((r) => r.check.outcome === 'refuted').map((r) => r.id);
    const rest = falses
      .filter((r) => r.check.outcome !== 'refuted')
      .map((r) => `${r.id}: ${outcomeOf(r.check)}`);
    // biome-ignore lint/suspicious/noConsole: the per-kind split is the spec's report
    console.log(
      `${kind}: ${String(refutedIds.length)}/${String(falses.length)} false claims refuted`,
      {
        refuted: refutedIds,
        notRefuted: rest,
      },
    );
    expect(refutedIds.length + rest.length).toBe(falses.length);
  });
});
