// The `matchSection` baseline (_plans/model-step-tools/model-step-tools.md, step 0.3): what every
// section of the citation fixtures — the rendered designs, detailed designs, code reviews and
// phase plans the benches and specs keep under `test/fixtures/` — answers when cited by its own
// name and by its qualified chain, taken before 2.3 qualifies repeated headings. A name two
// sections share answers `ambiguous` here today; 2.3 changes the renderer (and, only if it must,
// `matchSection` with an explicit `preferred` input), and lists every answer it moves.
//
// Re-record: `pnpm exec vitest run --project default -u
// test/unit/shared/citation/match-section-baseline.spec.ts` (from apps/api).

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { matchSection, sectionsOf } from '../../../../src/shared/core/domain/citation/sections.js';
import type { Section, SectionMatch } from '../../../../src/shared/core/domain/citation/types.js';

const FIXTURES = path.resolve(import.meta.dirname, '../../../fixtures');
const CORPUS = [
  'review-bench',
  'review-bench-hld',
  'review-bench-code',
  'design-bench',
  'change-requests',
  'phase-plan',
];

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return filesUnder(full);
    return /\.(md|ya?ml)$/u.test(name) && name !== 'README.md' ? [full] : [];
  });
}

// One answer, as a citation's author is told it: the section's line, or how many it matched.
function answer(match: SectionMatch): string {
  if ('section' in match) return `line ${String(match.section.startLine)}`;
  if ('ambiguous' in match)
    return `ambiguous: ${match.ambiguous.map((s) => String(s.startLine)).join(', ')}`;
  return 'missing';
}

// Every answer of one file's sections: by its name, and by its chain where that differs.
function answersOf(sections: readonly Section[]): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const section of sections) {
    rows[`${String(section.startLine)} ${section.name}`] = answer(
      matchSection(section.name, sections),
    );
    if (section.qualified !== section.name)
      rows[`${String(section.startLine)} ${section.qualified}`] = answer(
        matchSection(section.qualified, sections),
      );
  }
  return rows;
}

describe('matchSection baseline (model-step-tools 0.3)', () => {
  it('pins every fixture section’s answer by name and by its chain', async () => {
    const answers: Record<string, Record<string, string>> = {};
    for (const root of CORPUS) {
      for (const file of filesUnder(path.join(FIXTURES, root)).toSorted((a, b) =>
        a.localeCompare(b),
      )) {
        const sections = sectionsOf(file, readFileSync(file, 'utf8'));
        if (sections.length === 0) continue;
        answers[path.relative(FIXTURES, file).split(path.sep).join('/')] = answersOf(sections);
      }
    }
    expect(Object.keys(answers).length).toBeGreaterThan(20);
    // The corpus holds the duplicate headings 2.3 is about, or this pins nothing it moves.
    expect(
      Object.values(answers).some((rows) =>
        Object.values(rows).some((row) => row.startsWith('ambiguous')),
      ),
    ).toBe(true);
    await expect(`${JSON.stringify(answers, null, 2)}\n`).toMatchFileSnapshot(
      '../../../fixtures/citation-baseline/match-section.json',
    );
  });
});
