// The pure redline (core/design-review/redline.ts) — the one piece of the
// review surface that has to be exactly right, because everything the
// reviewer decides is downstream of what it says moved.
//
// What these prove is the discipline the doc claims: a section nobody touched
// reports `changed: false` (so the surface may collapse it), an edited
// sentence reports word-level spans rather than a whole-paragraph replace, a
// dropped section survives as a `removed` card instead of vanishing, and a
// renamed heading reads as a removal plus an addition — because a comment
// anchored to the old heading MUST be re-read, not silently carried.

import { describe, expect, it } from 'vitest';

import type {
  ProseRedlineBlock,
  RedlineSection,
} from '../../../src/change-requests/core/design-review/redline.js';
import {
  normaliseAnchor,
  redlineDocuments,
} from '../../../src/change-requests/core/design-review/redline.js';

function sectionTitled(sections: readonly RedlineSection[], title: string): RedlineSection {
  const found = sections.find((section) => section.title === title);
  if (!found) throw new Error(`no section titled ${title}`);
  return found;
}

function proseSpans(section: RedlineSection): { op: string; text: string }[] {
  return section.blocks
    .filter((block): block is ProseRedlineBlock => block.kind === 'prose')
    .flatMap((block) => block.spans);
}

// Hoisted out of their tests: the lint gate wants helpers at module scope,
// and both of these are just a document template with one hole in it.
function interfaceDoc(call: string): string {
  return `## Interface\n\n\`\`\`ts\nexport function run(${call}): void;\n\`\`\`\n`;
}

function tradeTable(value: string): string {
  return `## Trade\n\n| option | cost |\n| --- | --- |\n| cache | ${value} |\n`;
}

const REV1 = {
  'design.md': [
    '## Context',
    '',
    'The old importer runs once a night.',
    '',
    '## Approach',
    '',
    'Poll the vendor every hour and cache the result.',
    '',
  ].join('\n'),
};

describe('design review redline', () => {
  it('revision 1 has nothing to diff against: every span is equal, nothing changed', () => {
    const sections = redlineDocuments(REV1, null);
    expect(sections.map((s) => s.title)).toEqual(['Context', 'Approach']);
    expect(sections.every((s) => !s.changed)).toBe(true);
    expect(sections.every((s) => s.status === 'unchanged')).toBe(true);
    expect(proseSpans(sectionTitled(sections, 'Context')).map((s) => s.op)).toEqual(['equal']);
  });

  it('a section nobody touched reports unchanged, so the surface can collapse it', () => {
    const rev2 = { ...REV1, 'design.md': REV1['design.md'].replace('every hour', 'every minute') };
    const sections = redlineDocuments(rev2, REV1);
    expect(sectionTitled(sections, 'Context').changed).toBe(false);
    expect(sectionTitled(sections, 'Context').status).toBe('unchanged');
    expect(sectionTitled(sections, 'Approach').changed).toBe(true);
    expect(sectionTitled(sections, 'Approach').status).toBe('modified');
  });

  it('an unchanged section still carries its prose, all spans equal', () => {
    const rev2 = { 'design.md': REV1['design.md'].replace('every hour', 'every minute') };
    const spans = proseSpans(sectionTitled(redlineDocuments(rev2, REV1), 'Context'));
    expect(spans).toEqual([{ op: 'equal', text: 'The old importer runs once a night.' }]);
  });

  it('a replaced word is a word-level delete plus insert, not a replaced paragraph', () => {
    const rev2 = { 'design.md': REV1['design.md'].replace('old importer', 'new importer') };
    const spans = proseSpans(sectionTitled(redlineDocuments(rev2, REV1), 'Context'));
    expect(spans).toEqual([
      { op: 'equal', text: 'The ' },
      { op: 'delete', text: 'old' },
      { op: 'insert', text: 'new' },
      { op: 'equal', text: ' importer runs once a night.' },
    ]);
  });

  it('an inserted word is one insert span between two equal spans', () => {
    const rev2 = { 'design.md': REV1['design.md'].replace('once a night', 'once a whole night') };
    const spans = proseSpans(sectionTitled(redlineDocuments(rev2, REV1), 'Context'));
    expect(spans.filter((s) => s.op === 'delete')).toEqual([]);
    expect(spans.filter((s) => s.op === 'insert')).toEqual([{ op: 'insert', text: 'whole ' }]);
    expect(spans.map((s) => s.text).join('')).toBe('The old importer runs once a whole night.');
  });

  it('a deleted word is one delete span, and the spans still rejoin to both texts', () => {
    const rev2 = { 'design.md': REV1['design.md'].replace('the vendor every hour', 'the vendor') };
    const spans = proseSpans(sectionTitled(redlineDocuments(rev2, REV1), 'Approach'));
    expect(spans.filter((s) => s.op === 'insert')).toEqual([]);
    expect(spans.filter((s) => s.op === 'delete')).toEqual([{ op: 'delete', text: 'every hour ' }]);
    const current = spans
      .filter((s) => s.op !== 'delete')
      .map((s) => s.text)
      .join('');
    expect(current).toBe('Poll the vendor and cache the result.');
  });

  it('a section the revision added reads as added, with every span an insert', () => {
    const rev2 = {
      'design.md': `${REV1['design.md']}\n## Rollout\n\nBehind a flag.\n`,
    };
    const sections = redlineDocuments(rev2, REV1);
    const added = sectionTitled(sections, 'Rollout');
    expect(added.status).toBe('added');
    expect(added.changed).toBe(true);
    expect(proseSpans(added)).toEqual([{ op: 'insert', text: 'Behind a flag.' }]);
  });

  it('a section the revision dropped survives as a removed card, spans all deletes', () => {
    const rev2 = { 'design.md': '## Context\n\nThe old importer runs once a night.\n' };
    const sections = redlineDocuments(rev2, REV1);
    expect(sections.map((s) => s.title)).toEqual(['Context', 'Approach']);
    const gone = sectionTitled(sections, 'Approach');
    expect(gone.status).toBe('removed');
    expect(gone.changed).toBe(true);
    expect(proseSpans(gone)).toEqual([
      { op: 'delete', text: 'Poll the vendor every hour and cache the result.' },
    ]);
  });

  it('a renamed heading reads as a removal plus an addition, never as an edit', () => {
    const rev2 = { 'design.md': REV1['design.md'].replace('## Approach', '## Chosen approach') };
    const sections = redlineDocuments(rev2, REV1);
    expect(sectionTitled(sections, 'Chosen approach').status).toBe('added');
    expect(sectionTitled(sections, 'Approach').status).toBe('removed');
    // Two distinct anchors — the old comment cannot silently follow the text.
    expect(sectionTitled(sections, 'Chosen approach').id).not.toBe(
      sectionTitled(sections, 'Approach').id,
    );
  });

  it('a whole document dropped between revisions reports every section removed', () => {
    const rev1 = { ...REV1, 'alternatives.md': '## Options\n\nDo nothing.\n' };
    const sections = redlineDocuments(REV1, rev1);
    const dropped = sections.filter((s) => s.doc === 'alternatives.md');
    expect(dropped).toHaveLength(1);
    expect(dropped.at(0)?.status).toBe('removed');
  });

  it('section ids are doc-slug#heading-slug and stable across revisions', () => {
    const first = sectionTitled(redlineDocuments(REV1, null), 'Approach');
    const second = sectionTitled(
      redlineDocuments({ 'design.md': REV1['design.md'].replace('hour', 'minute') }, REV1),
      'Approach',
    );
    expect(first.id).toBe('design#approach');
    expect(second.id).toBe(first.id);
    // The hash moves with the content — it is what a stale disposition is
    // checked against.
    expect(second.contentHash).not.toBe(first.contentHash);
  });

  it('a changed code fence is a whole-block flag, never word spans', () => {
    const sections = redlineDocuments(
      { 'design.md': interfaceDoc('id: string') },
      { 'design.md': interfaceDoc('id: number') },
    );
    const block = sectionTitled(sections, 'Interface').blocks.at(0);
    expect(block?.kind).toBe('code');
    expect(block).toMatchObject({
      lang: 'ts',
      changed: true,
      text: 'export function run(id: string): void;',
      prevText: 'export function run(id: number): void;',
    });
  });

  it('a mermaid fence is its own block kind so the surface can render the diagram', () => {
    const doc = '## Flow\n\n```mermaid\ngraph TD; A-->B;\n```\n';
    const block = sectionTitled(redlineDocuments({ 'design.md': doc }, null), 'Flow').blocks.at(0);
    expect(block).toMatchObject({ kind: 'mermaid', text: 'graph TD; A-->B;', changed: false });
  });

  it('a markdown table is one table block with a block-level changed flag', () => {
    const sections = redlineDocuments(
      { 'design.md': tradeTable('high') },
      { 'design.md': tradeTable('low') },
    );
    const block = sectionTitled(sections, 'Trade').blocks.at(0);
    expect(block?.kind).toBe('table');
    expect(block).toMatchObject({ changed: true });
  });

  it('a `## ` inside a code fence is a code sample, not a section boundary', () => {
    const doc = '## Notes\n\n```md\n## Not a heading\n```\n';
    const sections = redlineDocuments({ 'design.md': doc }, null);
    expect(sections.map((s) => s.title)).toEqual(['Notes']);
  });
});

// The redline reads headings and fences by the shared markdown rules
// (_plans/one-citation-reader-and-shared-helpers.md, 4.5): a fence is code to
// it as it is to the gate and the judge (D14), and only its section level is
// its own (D13).
describe('design review redline — the shared fence and heading rules', () => {
  it.each([
    ['a ~~~ fence', '~~~md\n## Not a heading\n~~~'],
    ['a fence indented 3 spaces', '   ```md\n## Not a heading\n   ```'],
    ['a ~~~ fence indented 3 spaces', '   ~~~md\n## Not a heading\n   ~~~'],
    ['a ~~~ fence a ``` line does not close', '~~~md\n```\n## Not a heading\n~~~'],
    ['a longer fence a shorter run does not close', '````md\n```\n## Not a heading\n````'],
  ])('a `## ` inside %s is no section, and the fence is one code block (D14)', (_label, fence) => {
    const doc = `## Notes\n\nBefore.\n\n${fence}\n\n## Next\n\nAfter.\n`;
    const sections = redlineDocuments({ 'design.md': doc }, null);
    expect(sections.map((s) => s.title)).toEqual(['Notes', 'Next']);
    const blocks = sectionTitled(sections, 'Notes').blocks;
    expect(blocks.map((block) => block.kind)).toEqual(['prose', 'code']);
    expect(blocks.at(1)).toMatchObject({ kind: 'code', lang: 'md' });
    expect((blocks.at(1) as { text: string }).text).toContain('## Not a heading');
  });

  it('a fence indented 4 spaces is indented text, not a fence: the `## ` after it is a section', () => {
    const doc = '## Notes\n\n    ```\n## Real\n\nText.\n';
    const sections = redlineDocuments({ 'design.md': doc }, null);
    expect(sections.map((s) => s.title)).toEqual(['Notes', 'Real']);
  });

  it('a ~~~mermaid fence is a diagram block', () => {
    const doc = '## Flow\n\n~~~mermaid\ngraph TD; A-->B;\n~~~\n';
    const block = sectionTitled(redlineDocuments({ 'design.md': doc }, null), 'Flow').blocks.at(0);
    expect(block).toMatchObject({ kind: 'mermaid', text: 'graph TD; A-->B;', changed: false });
  });

  it('a `### ` heading stays inside the `## ` section it sits under (D13: level 2 only)', () => {
    const doc = '## Approach\n\nLead.\n\n### Install\n\nRun it.\n\n## Components\n\nX.\n';
    const sections = redlineDocuments({ 'design.md': doc }, null);
    expect(sections.map((s) => s.title)).toEqual(['Approach', 'Components']);
    const ids = sections.map((section) => section.id);
    expect(normaliseAnchor('design.md#Install', ids)).toBe('design.md#Install');
  });

  it('a closing `#` run is no part of the title, and CRLF reads like LF', () => {
    const doc = '## Risk register ##\r\n\r\n| a | b |\r\n';
    const [section] = redlineDocuments({ 'risks.md': doc }, null);
    expect(section).toMatchObject({ id: 'risks#risk-register', title: 'Risk register' });
  });
});

describe('a comment anchor read through the citation reader', () => {
  const KNOWN = ['design#components', 'design#approach', 'risks#risk-register', 'design#unnamed'];

  it.each([
    ['design.md#Components', 'design#components'],
    ['`design.md#Components`', 'design#components'],
    ['_rogo/change-requests/CR-5-x/design/design.md#Components', 'design#components'],
    ['design#Components', 'design#components'],
    ['#Approach', 'design#approach'],
    ['Approach', 'design#approach'],
    ['Risk register', 'risks#risk-register'],
    ['"Risk register"', 'risks#risk-register'],
    ['risks.md#Risk register', 'risks#risk-register'],
    ['design.md#Риски', 'design#unnamed'],
  ])('%j lands on %j', (anchor, id) => {
    expect(normaliseAnchor(anchor, KNOWN)).toBe(id);
  });

  it.each([
    ['', 'an empty anchor'],
    ['design.md#', 'a file with an empty heading'],
    ['design.md', 'a file with no heading'],
    ['src/a.ts:12', 'a path and a line'],
    ['nope.md#Components', 'a document no section is in'],
  ])('%j (%s) names no section and comes back as sent', (anchor) => {
    expect(normaliseAnchor(anchor, KNOWN)).toBe(anchor);
  });

  it('section ids keep `slugify`: a non-Latin heading still renders as `unnamed` (stored ids)', () => {
    const [section] = redlineDocuments({ 'design.md': '## Риски\n\nТекст.\n' }, null);
    expect(section?.id).toBe('design#unnamed');
  });
});
