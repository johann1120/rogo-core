// Sections read from content (_plans/one-citation-reader-and-shared-helpers.md, 3.3): markdown
// headings of levels 2–6 outside fences (the `#` title is not a section), CRLF read like LF; YAML
// id paths with the mapping's lines (`P1`, `P1.S5`; a bare `S5` is not one); one match rule by
// `sectionSlug`, so `Риски` is a word and two sections with one slug are ambiguous, each named
// with its line; `Outer > Inner` names a nested heading.

import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';

import {
  matchName,
  matchSection,
  qualifyRepeatedHeadings,
  sectionNamesOf,
  sectionsOf,
} from '../../../../src/shared/core/domain/citation/sections.js';

const DESIGN = [
  '# Design: retry the outbox', // 1
  '', // 2
  '## Context', // 3
  'Why.', // 4
  '', // 5
  '## Approach', // 6
  '', // 7
  '### Side effects', // 8
  'None.', // 9
  '', // 10
  '```md', // 11
  '## Not a heading', // 12
  '```', // 13
  '', // 14
  '#### Deep', // 15
  'deep text', // 16
  '', // 17
  '## Risks ##', // 18
  'Some.', // 19
].join('\n');

// Name and lines of each section, as compared.
function spans(path: string, content: string): [string, string, number, number, number][] {
  return sectionsOf(path, content).map((section) => [
    section.name,
    section.qualified,
    section.level,
    section.startLine,
    section.endLine,
  ]);
}

describe('sectionsOf — markdown', () => {
  it('levels 2–6 outside fences, the `#` title left out, each with its range and chain', () => {
    expect(spans('docs/design.md', DESIGN)).toEqual([
      ['Context', 'Context', 2, 3, 5],
      ['Approach', 'Approach', 2, 6, 17],
      ['Side effects', 'Approach > Side effects', 3, 8, 17],
      ['Deep', 'Approach > Side effects > Deep', 4, 15, 17],
      ['Risks', 'Risks', 2, 18, 19],
    ]);
  });

  it('a `~~~` fence is closed only by `~~~`', () => {
    const md = ['## A', '~~~', '```', '## Inside', '~~~', '## B'].join('\n');
    expect(spans('x.md', md).map(([name]) => name)).toEqual(['A', 'B']);
  });

  it('CRLF reads like LF, and a trailing newline adds no line', () => {
    const md = '# T\r\n\r\n## Install\r\nnpm i\r\n\r\n## Use\r\nrun\r\n';
    expect(spans('docs/x.md', md)).toEqual([
      ['Install', 'Install', 2, 3, 5],
      ['Use', 'Use', 2, 6, 7],
    ]);
  });

  it('a `#` title between sections ends the chain above it', () => {
    const md = ['### Early', '# Part two', '#### Later'].join('\n');
    expect(spans('x.md', md)).toEqual([
      ['Early', 'Early', 3, 1, 1],
      ['Later', 'Later', 4, 3, 3],
    ]);
  });

  it('a heading with no text names no section', () => {
    expect(spans('x.md', '## \n## A')).toEqual([['A', 'A', 2, 2, 2]]);
  });

  it('frontmatter is not read for headings, and line numbers still count it', () => {
    const md = ['---', '# a yaml comment', '---', '## Real'].join('\n');
    expect(spans('x.markdown', md)).toEqual([['Real', 'Real', 2, 4, 4]]);
  });

  it('two headings of one text keep their own ranges', () => {
    const md = ['## Notes', 'a', '## Other', '## Notes', 'b'].join('\n');
    expect(spans('x.mdx', md)).toEqual([
      ['Notes', 'Notes', 2, 1, 2],
      ['Other', 'Other', 2, 3, 3],
      ['Notes', 'Notes', 2, 4, 5],
    ]);
  });

  it('the extension decides, in any case; code and plain text have no sections', () => {
    expect(spans('README.MD', '## A')).toEqual([['A', 'A', 2, 1, 1]]);
    expect(sectionsOf('src/a.ts', '## A')).toEqual([]);
    expect(sectionsOf('notes.txt', '## A')).toEqual([]);
    expect(sectionsOf('Makefile', '## A')).toEqual([]);
  });
});

// A rendered plan file, as `release-plan/renderers.ts` writes it.
const PLAN = stringify({
  version: 1,
  cr: 'CR-12',
  status: 'planned',
  phases: [
    {
      id: 'P1',
      title: 'One',
      steps: [
        { id: 'S1', title: 'a', files: ['x.ts'] },
        { id: 'S5', title: 'b', does: 'multi\nline', files: ['y.ts', 'z.ts'] },
      ],
    },
    { id: 'P2', title: 'Two', steps: [{ id: 'S1', title: 'c' }] },
  ],
});

describe('sectionsOf — YAML', () => {
  it('every mapping in a sequence with an `id` is a section, named by its id path, with its lines', () => {
    // line 4 `phases:`, 5 `- id: P1`, 8 `- id: S1`, 12 `- id: S5` (to 19), 20 `- id: P2` (to 24)
    expect(spans('docs/plan.yaml', PLAN)).toEqual([
      ['P1', 'P1', 1, 5, 19],
      ['P1.S1', 'P1.S1', 2, 8, 11],
      ['P1.S5', 'P1.S5', 2, 12, 19],
      ['P2', 'P2', 1, 20, 24],
      ['P2.S1', 'P2.S1', 2, 23, 24],
    ]);
  });

  it('a bare step id is not a section: `S5` names nothing, `P1.S5` its step', () => {
    const sections = sectionsOf('docs/plan.yml', PLAN);
    expect(matchSection('S5', sections)).toEqual({
      missing: ['P1', 'P1.S1', 'P1.S5', 'P2', 'P2.S1'],
    });
    expect(matchSection('P1.S5', sections)).toMatchObject({
      section: { name: 'P1.S5', startLine: 12, endLine: 19 },
    });
    expect(matchSection('p1.s5', sections)).toMatchObject({ section: { name: 'P1.S5' } });
  });

  it('CRLF, a top-level sequence, a number id; a mapping not in a sequence is not a section', () => {
    const yaml =
      'id: root\r\nphases:\r\n  - id: 7\r\n    steps:\r\n      - id: S5\r\n        t: x\r\n';
    expect(spans('p.yaml', yaml)).toEqual([
      ['7', '7', 1, 3, 6],
      ['7.S5', '7.S5', 2, 5, 6],
    ]);
    expect(spans('p.yaml', '- id: A')).toEqual([['A', 'A', 1, 1, 1]]);
  });

  it('an empty, a null or a mapping `id` is no id; its children keep their parent’s path', () => {
    const yaml = ['- id: ""', '  steps:', '    - id: S1', '- id:', '- id: { a: 1 }'].join('\n');
    expect(spans('p.yaml', yaml)).toEqual([['S1', 'S1', 1, 3, 3]]);
  });

  it('a parse error is not thrown: what the parser recovered is read', () => {
    expect(spans('p.yaml', 'phases:\n  - id: P1\n    x: [1\n')).toEqual([['P1', 'P1', 1, 2, 3]]);
    expect(() => sectionsOf('p.yaml', ':\n- [\n{')).not.toThrow();
  });
});

describe('matchSection', () => {
  const sections = sectionsOf('docs/design.md', DESIGN);

  it('matches by `sectionSlug`: case, spacing and punctuation never decide', () => {
    expect(matchSection('side effects', sections)).toMatchObject({
      section: { name: 'Side effects' },
    });
    expect(matchSection('side-effects', sections)).toMatchObject({
      section: { name: 'Side effects' },
    });
    expect(matchSection('  Side   Effects! ', sections)).toMatchObject({
      section: { name: 'Side effects', startLine: 8 },
    });
  });

  it('the `#` title is not a section (D3), and a miss lists every qualified name', () => {
    expect(matchSection('Design: retry the outbox', sections)).toEqual({
      missing: [
        'Context',
        'Approach',
        'Approach > Side effects',
        'Approach > Side effects > Deep',
        'Risks',
      ],
    });
  });

  it('`Риски` is a word (D12): it matches its own heading, not any non-Latin one', () => {
    const md = ['## Риски', 'a', '## Решения', 'b'].join('\n');
    const russian = sectionsOf('docs/x.md', md);
    expect(matchSection('Риски', russian)).toMatchObject({
      section: { name: 'Риски', startLine: 1 },
    });
    expect(matchSection('риски', russian)).toMatchObject({ section: { name: 'Риски' } });
    expect(matchSection('Решения', russian)).toMatchObject({
      section: { name: 'Решения', startLine: 3 },
    });
    expect(matchSection('Ответы', russian)).toEqual({ missing: ['Риски', 'Решения'] });
  });

  it('two sections with one slug are ambiguous, each named with its line', () => {
    const md = ['## Approach', '### Notes', 'a', '## Risks', '### notes!', 'b'].join('\n');
    const match = matchSection('Notes', sectionsOf('docs/x.md', md));
    expect(match).toHaveProperty('ambiguous');
    const ambiguous = 'ambiguous' in match ? match.ambiguous : [];
    expect(ambiguous.map((section) => [section.qualified, section.startLine])).toEqual([
      ['Approach > Notes', 2],
      ['Risks > notes!', 5],
    ]);
  });

  it('`Outer > Inner` names the nested heading, by its chain’s end, each part by slug', () => {
    const md = ['## Approach', '### Notes', 'a', '## Risks', '### Notes', 'b'].join('\n');
    const nested = sectionsOf('docs/x.md', md);
    expect(matchSection('Risks > Notes', nested)).toMatchObject({
      section: { qualified: 'Risks > Notes', startLine: 5 },
    });
    expect(matchSection('approach > notes', nested)).toMatchObject({ section: { startLine: 2 } });
    expect(matchSection('Approach > Side effects > Deep', sections)).toMatchObject({
      section: { name: 'Deep' },
    });
    expect(matchSection('Side effects > Deep', sections)).toMatchObject({
      section: { name: 'Deep' },
    });
    expect(matchSection('Context > Deep', sections)).toHaveProperty('missing');
    // A dangling separator is punctuation to the slug: the heading itself.
    expect(matchSection('Approach >', sections)).toMatchObject({ section: { name: 'Approach' } });
  });

  it('a heading whose own text holds ` > ` is matched whole', () => {
    const md = ['## Input > output', 'x'].join('\n');
    expect(matchSection('Input > output', sectionsOf('x.md', md))).toMatchObject({
      section: { name: 'Input > output' },
    });
  });

  it('an empty or punctuation-only name matches nothing', () => {
    expect(matchSection('', sections)).toHaveProperty('missing');
    expect(matchSection('—', sections)).toHaveProperty('missing');
    expect(matchSection('x', [])).toEqual({ missing: [] });
  });
});

describe('matchName', () => {
  it('one rule over plain names: by slug, one, none or several', () => {
    const names = ['P1', 'P1.S5', 'Side effects'];
    expect(matchName('p1.s5', names)).toEqual({ name: 'P1.S5' });
    expect(matchName('side-effects', names)).toEqual({ name: 'Side effects' });
    expect(matchName('S5', names)).toEqual({ missing: names });
    expect(matchName('', names)).toEqual({ missing: names });
    expect(matchName('Notes', ['Notes', 'notes'])).toEqual({ ambiguous: ['Notes', 'notes'] });
    expect(matchName('P1', ['P1', 'P1'])).toEqual({ ambiguous: ['P1', 'P1'] });
  });
});

describe('sectionNamesOf', () => {
  it('a written file’s sections come from its content; without content, from what it declares', () => {
    expect(
      sectionNamesOf({ path: 'docs/design.md', content: DESIGN, sections: ['Ignored'] }),
    ).toEqual([
      'Context',
      'Approach',
      'Approach > Side effects',
      'Approach > Side effects > Deep',
      'Risks',
    ]);
    expect(sectionNamesOf({ path: 'docs/plan.yaml', sections: ['P1', 'P1.S5'] })).toEqual([
      'P1',
      'P1.S5',
    ]);
    expect(sectionNamesOf({ path: 'src/change.ts' })).toEqual([]);
  });
});

// model-step-tools 2.3: the renderer qualifies a narrative heading that repeats a rendered section.
describe('qualifyRepeatedHeadings', () => {
  const DOC = [
    '# Design',
    '',
    '## Approach',
    '',
    '### Functional areas',
    '',
    'The narrative’s own words.',
    '',
    '```md',
    '### Functional areas',
    '```',
    '',
    '### Harness impact',
    '',
    '## Functional areas',
    '',
    '- billing',
  ].join('\n');

  it('renames a narrative heading that repeats a `##` section, leaving fences and others alone', () => {
    const qualified = qualifyRepeatedHeadings(DOC);
    expect(qualified.split('\n')[4]).toBe('### Approach — Functional areas');
    expect(qualified.split('\n')[9]).toBe('### Functional areas');
    expect(qualified).toContain('### Harness impact');
    expect(qualified).toContain('## Functional areas');
  });

  it('so each name cites one section: the rendered one, and the narrative’s by its qualified name', () => {
    const sections = sectionsOf('design.md', qualifyRepeatedHeadings(DOC));
    expect(matchSection('Functional areas', sections)).toMatchObject({
      section: { level: 2, startLine: 15 },
    });
    expect(matchSection('Approach — Functional areas', sections)).toMatchObject({
      section: { level: 3, startLine: 5 },
    });
    expect('ambiguous' in matchSection('Functional areas', sectionsOf('design.md', DOC))).toBe(
      true,
    );
  });

  it('returns a document with no clash as it is', () => {
    expect(qualifyRepeatedHeadings('## A\n\n### B\n')).toBe('## A\n\n### B\n');
  });
});
