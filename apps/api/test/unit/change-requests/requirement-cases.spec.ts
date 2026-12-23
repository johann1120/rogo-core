import { describe, expect, it } from 'vitest';

import { requirementSpecsCheck } from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';

const SPEC = 'src/kiosk.spec.ts';
const OTHER = 'src/pills.spec.ts';
const SHOWS = 'shows the screen';
const QUEUES = 'queues the offered pill before the busy transition';

interface Declared {
  tests: string[];
  suites: string[];
  generated: number;
}

function run(
  delivery: unknown,
  ctx: unknown,
): { findings: readonly unknown[]; items?: readonly unknown[] } {
  return requirementSpecsCheck.run(delivery as never, ctx as never);
}

function delivery(cases?: readonly string[], specs: readonly string[] = [SPEC]) {
  return {
    source: 'detailed_design',
    links: [{ requirementId: 'R1', specs, ...(cases === undefined ? {} : { cases }) }],
  };
}

function ctx(declared: Record<string, Declared | null>, over: Record<string, unknown> = {}) {
  const files = new Map(Object.entries(declared));
  return {
    lastPhase: true,
    pathExists: (relPath: string) => files.has(relPath),
    manifest: new Set(files.keys()),
    testDeclarations: (relPath: string) => files.get(relPath) ?? null,
    ...over,
  };
}

const titled = (...tests: string[]): Declared => ({ tests, suites: [], generated: 0 });

describe('code.requirement-specs, the cases a design names', () => {
  it('flags a named case that is in none of the requirement’s specs', () => {
    const result = run(delivery([SHOWS, QUEUES]), ctx({ [SPEC]: titled(SHOWS) }));
    expect(result.findings).toEqual([
      {
        rule: 'requirement_case_missing',
        source: 'detailed_design',
        missing: [{ requirementId: 'R1', case: QUEUES, specs: [SPEC] }],
      },
    ]);
    expect(result.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'flagged', codes: ['requirement_case_missing'] },
    ]);
  });

  it('is clear when every named case is a test title in one of the requirement’s specs', () => {
    const result = run(
      delivery([SHOWS, QUEUES], [SPEC, OTHER]),
      ctx({ [SPEC]: titled(SHOWS), [OTHER]: titled(QUEUES) }),
    );
    expect(result.findings).toEqual([]);
    expect(result.items).toEqual([{ kind: 'part', id: 'R1', outcome: 'clear' }]);
  });

  it('does not check a case in a spec with no title reader', () => {
    const result = run(delivery([SHOWS]), ctx({ [SPEC]: null }));
    expect(result.findings).toEqual([]);
    expect(result.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['case_titles_unread'] },
    ]);
  });

  it('does not check a case a parameterised title may carry', () => {
    const generated = { tests: [SHOWS], suites: [], generated: 1 };
    const result = run(delivery([SHOWS, QUEUES]), ctx({ [SPEC]: generated }));
    expect(result.findings).toEqual([]);
    expect(result.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['case_title_generated'] },
    ]);
    const named = run(delivery(['renders %s']), ctx({ [SPEC]: titled(SHOWS) }));
    expect(named.findings).toEqual([]);
    expect(named.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['case_title_generated'] },
    ]);
  });

  it('checks an entry with no cases as it does today', () => {
    for (const cases of [undefined, []]) {
      const result = run(delivery(cases), ctx({ [SPEC]: titled() }));
      expect(result.findings).toEqual([]);
      expect(result.items).toEqual([{ kind: 'part', id: 'R1', outcome: 'clear' }]);
    }
    const offManifest = run(delivery(), ctx({ [SPEC]: titled() }, { manifest: new Set() }));
    expect(offManifest.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
    ]);
  });

  it('names a missing spec before its cases, and says nothing before the last phase', () => {
    const absent = run(delivery([SHOWS]), ctx({}));
    expect(absent.findings).toMatchObject([{ rule: 'requirement_spec_missing' }]);
    const early = run(delivery([QUEUES]), ctx({ [SPEC]: titled(SHOWS) }, { lastPhase: false }));
    expect(early.findings).toEqual([]);
    const last = run(delivery([QUEUES]), ctx({ [SPEC]: titled(SHOWS) }));
    expect(last.findings).toMatchObject([{ rule: 'requirement_case_missing' }]);
  });
});
