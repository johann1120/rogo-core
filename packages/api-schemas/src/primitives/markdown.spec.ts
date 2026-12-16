// The markdown primitives' contracts (_plans/one-citation-reader-and-shared-helpers.md, 2.2):
// headings (levels, fences of ``` and ~~~, closing `#` runs, CRLF), the section a heading opens, and
// the frontmatter block.

import { describe, expect, it } from 'vitest';
import { lineWindow } from './lines.js';
import { closesFence, fenceOpening, headings, sectionRange, splitFrontmatter } from './markdown.js';

describe('headings', () => {
  it('has none in an empty text', () => {
    expect(headings('')).toEqual([]);
  });

  it('reads every level with its text and 1-based line', () => {
    const md = '# Title\n\n## A\ntext\n### B ###\n#### C#\n##### E\n###### F\n';
    expect(headings(md)).toEqual([
      { level: 1, text: 'Title', line: 1 },
      { level: 2, text: 'A', line: 3 },
      { level: 3, text: 'B', line: 5 },
      { level: 4, text: 'C#', line: 6 },
      { level: 5, text: 'E', line: 7 },
      { level: 6, text: 'F', line: 8 },
    ]);
  });

  it('keeps only the levels asked for', () => {
    const md = '# Title\n## A\n### B\n## C\n';
    expect(headings(md, { levels: [2] })).toEqual([
      { level: 2, text: 'A', line: 2 },
      { level: 2, text: 'C', line: 4 },
    ]);
    expect(headings(md, { levels: [2, 3, 4, 5, 6] }).map((heading) => heading.text)).toEqual([
      'A',
      'B',
      'C',
    ]);
  });

  it.each([
    ['#5 bolt', []],
    ['#hashtag', []],
    ['####### seven', []],
    ['    # four spaces is code', []],
    ['\t# a tab is not indentation', []],
    ['   # three spaces', [{ level: 1, text: 'three spaces', line: 1 }]],
    ['#', [{ level: 1, text: '', line: 1 }]],
    ['## ##', [{ level: 2, text: '', line: 1 }]],
    ['# #', [{ level: 1, text: '', line: 1 }]],
    ['## Install ##   ', [{ level: 2, text: 'Install', line: 1 }]],
    ['## Install#', [{ level: 2, text: 'Install#', line: 1 }]],
    ['## C# notes', [{ level: 2, text: 'C# notes', line: 1 }]],
    ['##\tTabbed', [{ level: 2, text: 'Tabbed', line: 1 }]],
    ['##   Spaced   out  ', [{ level: 2, text: 'Spaced   out', line: 1 }]],
    ['## Риски', [{ level: 2, text: 'Риски', line: 1 }]],
    ['## **Bold** `code`', [{ level: 2, text: '**Bold** `code`', line: 1 }]],
  ])('reads %j as %j', (md, expected) => {
    expect(headings(md)).toEqual(expected);
  });

  describe('fences', () => {
    it.each([
      ['a backtick fence', '```\n# not\n```\n# yes'],
      ['a tilde fence', '~~~\n# not\n~~~\n# yes'],
      ['a longer fence', '`````\n# not\n`````\n# yes'],
      ['a fence with an info string', '```ts\n# not\n```\n# yes'],
      ['an indented fence', '   ```\n# not\n   ```\n# yes'],
      ['a closing fence with trailing spaces', '```\n# not\n```   \n# yes'],
      ['a closing fence longer than the opening', '```\n# not\n`````\n# yes'],
    ])('skips the inside of %s', (_label, md) => {
      expect(headings(md).map((heading) => heading.text)).toEqual(['yes']);
    });

    it('closes only on the same character', () => {
      expect(headings('~~~\n# not\n```\n# still not\n~~~\n# yes')).toEqual([
        { level: 1, text: 'yes', line: 6 },
      ]);
      expect(headings('```\n# not\n~~~\n# still not\n```\n# yes')).toEqual([
        { level: 1, text: 'yes', line: 6 },
      ]);
    });

    it('closes only on a run at least as long as the opening', () => {
      expect(headings('````\n# not\n```\n# still not\n````\n# yes')).toEqual([
        { level: 1, text: 'yes', line: 6 },
      ]);
    });

    it('does not close on a fence line with text after it', () => {
      expect(headings('```\n# a\n``` x\n# b\n```\n# c')).toEqual([
        { level: 1, text: 'c', line: 6 },
      ]);
    });

    it('runs an unclosed fence to the end', () => {
      expect(headings('# before\n```\n# never closed\n## nor this')).toEqual([
        { level: 1, text: 'before', line: 1 },
      ]);
    });

    it('needs three characters, and no more than three spaces before them', () => {
      expect(headings('``\n# yes')).toEqual([{ level: 1, text: 'yes', line: 2 }]);
      expect(headings('    ```\n# yes')).toEqual([{ level: 1, text: 'yes', line: 2 }]);
    });

    it('reads a backtick line whose info string holds a backtick as no fence', () => {
      expect(headings('``` js `x`\n# yes')).toEqual([{ level: 1, text: 'yes', line: 2 }]);
      expect(headings('~~~ js `x`\n# not\n~~~\n# yes')).toEqual([
        { level: 1, text: 'yes', line: 4 },
      ]);
    });

    it('tracks fences whatever levels are asked for', () => {
      expect(headings('```\n## not\n```\n## yes', { levels: [2] })).toEqual([
        { level: 2, text: 'yes', line: 4 },
      ]);
    });
  });

  it('reads CRLF like LF', () => {
    expect(headings('# A\r\n\r\n## B ##\r\n```\r\n# not\r\n```\r\n### C\r\n')).toEqual([
      { level: 1, text: 'A', line: 1 },
      { level: 2, text: 'B', line: 3 },
      { level: 3, text: 'C', line: 7 },
    ]);
  });

  it('adds no line for a trailing newline', () => {
    expect(headings('# A\n')).toEqual([{ level: 1, text: 'A', line: 1 }]);
  });

  it('skips a frontmatter block, counting its lines', () => {
    const md = '---\n# a yaml comment\ntitle: x\n---\n# Real\n';
    expect(headings(md)).toEqual([{ level: 1, text: 'Real', line: 5 }]);
  });

  it('ignores a leading byte-order mark', () => {
    expect(headings('﻿# Title\n## A')).toEqual([
      { level: 1, text: 'Title', line: 1 },
      { level: 2, text: 'A', line: 2 },
    ]);
  });
});

describe('fenceOpening', () => {
  it.each([
    ['```', { char: '`', length: 3, info: '' }],
    ['~~~', { char: '~', length: 3, info: '' }],
    ['````', { char: '`', length: 4, info: '' }],
    ['```ts', { char: '`', length: 3, info: 'ts' }],
    ['```  mermaid  ', { char: '`', length: 3, info: 'mermaid' }],
    ['~~~ ts title=x', { char: '~', length: 3, info: 'ts title=x' }],
    ['   ```', { char: '`', length: 3, info: '' }],
    ['~~~ js `x`', { char: '~', length: 3, info: 'js `x`' }],
  ])('reads %j as %j', (line, expected) => {
    expect(fenceOpening(line)).toEqual(expected);
  });

  it.each([
    ['two characters', '``'],
    ['four spaces before it', '    ```'],
    ['a tab before it', '\t```'],
    ['a backtick in the info string', '``` js `x`'],
    ['prose', 'text ```'],
    ['an empty line', ''],
  ])('opens nothing on %s', (_label, line) => {
    expect(fenceOpening(line)).toBeNull();
  });
});

describe('closesFence', () => {
  const backticks = { char: '`', length: 3, info: 'ts' } as const;
  const longer = { char: '`', length: 4, info: '' } as const;
  const tildes = { char: '~', length: 3, info: '' } as const;

  it.each([
    ['its own run', '```', backticks],
    ['a longer run', '`````', backticks],
    ['up to 3 spaces before it', '   ```', backticks],
    ['spaces and tabs after it', '```  \t', backticks],
    ['tildes', '~~~', tildes],
  ])('closes on %s', (_label, line, fence) => {
    expect(closesFence(line, fence)).toBe(true);
  });

  it.each([
    ['the other character', '~~~', backticks],
    ['backticks for a tilde fence', '```', tildes],
    ['a shorter run', '```', longer],
    ['text after the run', '``` x', backticks],
    ['four spaces before it', '    ```', backticks],
    ['prose', 'code', backticks],
  ])('does not close on %s', (_label, line, fence) => {
    expect(closesFence(line, fence)).toBe(false);
  });
});

describe('sectionRange', () => {
  // 1 # Doc · 2 intro · 3 ## Install · 4 step · 5 ### Detail · 6 more · 7 ## Use · 8 run
  const md = '# Doc\nintro\n## Install\nstep\n### Detail\nmore\n## Use\nrun\n';

  it.each([
    ['Install', 3, 6],
    ['install', 3, 6],
    ['  INSTALL ', 3, 6],
    ['Detail', 5, 6],
    ['Use', 7, 8],
    ['Doc', 1, 8],
  ])('%j runs from line %d to line %d', (heading, start, end) => {
    expect(sectionRange(md, heading)).toMatchObject({ start, end });
  });

  it.each(['Missing', '', '###', '!!!'])('finds nothing for %j', (heading) => {
    expect(sectionRange(md, heading)).toBeNull();
  });

  it('matches only among the levels asked for', () => {
    expect(sectionRange(md, 'Doc', { levels: [2, 3, 4, 5, 6] })).toBeNull();
    expect(sectionRange(md, 'Install', { levels: [2, 3, 4, 5, 6] })).toMatchObject({
      start: 3,
      end: 6,
    });
  });

  it('ends at a higher heading even when that level is not matched', () => {
    const doc = '## A\nx\n# Top\ny';
    expect(sectionRange(doc, 'A', { levels: [2] })).toMatchObject({ start: 1, end: 2 });
  });

  it('names the heading it matched', () => {
    expect(sectionRange(md, 'install')?.heading).toEqual({
      level: 2,
      text: 'Install',
      line: 3,
    });
  });

  it('takes a heading headings() returned', () => {
    const detail = headings(md)[2];
    expect(detail?.text).toBe('Detail');
    expect(detail && sectionRange(md, detail)).toMatchObject({ start: 5, end: 6 });
    expect(sectionRange(md, { level: 2, text: 'Install', line: 4 })).toBeNull();
  });

  it('takes the first of two headings with one slug', () => {
    expect(sectionRange('## Notes\na\n## notes\nb', 'Notes')).toMatchObject({ start: 1, end: 2 });
  });

  it('matches non-ASCII headings by their Unicode slug', () => {
    const doc = '## Риски\nтекст\n## План\nшаги';
    expect(sectionRange(doc, 'риски')).toMatchObject({ start: 1, end: 2 });
    expect(sectionRange(doc, 'План')).toMatchObject({ start: 3, end: 4 });
  });

  it('does not end at a heading inside a fence', () => {
    expect(sectionRange('## A\n```\n## not\n```\nx\n## B', 'A')).toMatchObject({
      start: 1,
      end: 5,
    });
  });

  it('reads CRLF like LF', () => {
    const doc = '## A\r\nx\r\n## B\r\ny\r\n';
    expect(sectionRange(doc, 'A')).toMatchObject({ start: 1, end: 2 });
    expect(sectionRange(doc, 'B')).toMatchObject({ start: 3, end: 4 });
  });

  it('gives the section text through lineWindow', () => {
    const range = sectionRange(md, 'Install');
    expect(range && lineWindow(md, range.start, range.end)).toEqual([
      '## Install',
      'step',
      '### Detail',
      'more',
    ]);
  });
});

describe('splitFrontmatter', () => {
  it.each([
    ['', { frontmatter: null, body: '', bodyLine: 1 }],
    ['no frontmatter', { frontmatter: null, body: 'no frontmatter', bodyLine: 1 }],
    ['---\ntitle: x\n---\n# Body\n', { frontmatter: 'title: x', body: '# Body\n', bodyLine: 4 }],
    ['---\r\na: 1\r\n---\r\nbody', { frontmatter: 'a: 1', body: 'body', bodyLine: 4 }],
    ['---\na: 1\r\nb: 2\r\n---\r\n', { frontmatter: 'a: 1\r\nb: 2', body: '', bodyLine: 5 }],
    ['\n\n---\na: 1\n---\nb', { frontmatter: 'a: 1', body: 'b', bodyLine: 6 }],
    ['---\n---\nbody', { frontmatter: '', body: 'body', bodyLine: 3 }],
    ['---\na: 1\n---', { frontmatter: 'a: 1', body: '', bodyLine: 4 }],
    ['﻿---\na: 1\n---\nb', { frontmatter: 'a: 1', body: 'b', bodyLine: 4 }],
    ['--- \na\n---  \nb', { frontmatter: 'a', body: 'b', bodyLine: 4 }],
    [
      '---\na: 1\n---\nbody\n---\nmore',
      { frontmatter: 'a: 1', body: 'body\n---\nmore', bodyLine: 4 },
    ],
    ['---\nрiски: план\n---\nтекст', { frontmatter: 'рiски: план', body: 'текст', bodyLine: 4 }],
  ])('splits %j', (md, expected) => {
    expect(splitFrontmatter(md)).toEqual(expected);
  });

  it.each([
    ['an unclosed block', '---\na: 1\n'],
    ['text before the opening', 'x\n---\na\n---'],
    ['a longer rule as the opening', '----\na\n----'],
  ])('reads %s as no frontmatter', (_label, md) => {
    expect(splitFrontmatter(md)).toEqual({ frontmatter: null, body: md, bodyLine: 1 });
  });
});
