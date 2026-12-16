// The obligation ledger's foundation (design-review-convergence Phase 7, 7.1 / 7.2 / 7.11): the
// one item parser, the extractor per kind, levels, digests, the ledger's order, and what the
// document lint and `documents:lint --fix` make of an obligation list. Pure throughout.

/* eslint-disable security/detect-non-literal-fs-filename -- the path is the fixture folder's */

import { readFile } from 'node:fs/promises';

import type { CompiledDocument } from '@rogo/api-schemas';
import { obligationLedgerSchema, obligationSchema, splitObligation } from '@rogo/api-schemas';
import { splitLines } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';
import { compileDocumentIndexFromFiles } from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  itemNumbers,
  OBLIGATION_EXTRACTORS,
  obligationDigest,
  obligationsOf,
} from '../../../src/governance/core/obligation-ledger/extract.js';
import { numberBulletedItems } from '../../../src/governance/core/obligation-ledger/fix.js';
import { lintObligationItems } from '../../../src/governance/core/obligation-ledger/item-lint.js';
import {
  findSection,
  listItemsIn,
  sectionItems,
  sectionText,
} from '../../../src/governance/core/obligation-ledger/items.js';
import {
  ledgerDigestOf,
  obligationLedgerFor,
  sameLedger,
} from '../../../src/governance/core/obligation-ledger/ledger.js';
import { documentLevel, itemLevel } from '../../../src/governance/core/obligation-ledger/level.js';

function doc(overrides: Partial<CompiledDocument>): CompiledDocument {
  const base: CompiledDocument = {
    id: 'check.sample',
    title: 'A sample checklist',
    description: 'A test document.',
    kind: 'checklist',
    status: 'active',
    concerns: ['process'],
    activities: { designer: 'Walk every item.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/checklists/sample.md',
    body: '## Items\n\n1. One.\n2. Two.',
    bodySections: [],
    statement: '',
    digest: '0123abcd',
  };
  return { ...base, ...overrides };
}

const items = (body: string, heading = 'Items') => sectionItems(body, heading);
const numbersOf = (body: string): number[] => itemNumbers(items(body));
const lint = (body: string, overrides: Partial<CompiledDocument> = {}) =>
  lintObligationItems(doc({ body, ...overrides }));
// A source file's body: everything after the frontmatter fence.
const bodyOf = (text: string): string => text.split('---\n').slice(2).join('---\n').trim();

const titlesOf = (body: string, overrides: Partial<CompiledDocument> = {}) =>
  obligationsOf(doc({ body, ...overrides })).map((item) => [item.id, item.title]);

describe('item parser', () => {
  it('reads numbered items with their numbers, joining indented continuation lines', () => {
    const body = [
      '## Items',
      '',
      '1. **The five parts.** Which of the five this change touches,',
      '   and what each gains.',
      '2) **The id set.** Whether it changes.',
      '',
      '## Why',
      '',
      '1. Not an item: another section.',
    ].join('\n');
    expect(items(body).map((item) => [item.n, item.marker, item.text])).toEqual([
      [
        1,
        'numbered',
        '**The five parts.** Which of the five this change touches, and what each gains.',
      ],
      [2, 'numbered', '**The id set.** Whether it changes.'],
    ]);
  });

  it('reads bulleted items (- and *) with no number', () => {
    const body = '## Items\n\n- Tests: pass.\n  Every case named.\n* Types: agree.';
    expect(items(body).map((item) => [item.n, item.marker, item.text])).toEqual([
      [null, 'bulleted', 'Tests: pass. Every case named.'],
      [null, 'bulleted', 'Types: agree.'],
    ]);
  });

  it('folds nested list items into their parent and never lists them', () => {
    const body = [
      '## Items',
      '',
      '1. Parent one:',
      '   - nested a',
      '     continued',
      '   - nested b',
      '2. Parent two.',
    ].join('\n');
    const parsed = items(body);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.text).toBe('Parent one:\n  - nested a continued\n  - nested b');
    expect(parsed[1]?.text).toBe('Parent two.');
  });

  it('excludes fenced code: no item from a fence, fenced content out of the item text', () => {
    const body = [
      '## Items',
      '',
      '1. Use the logger:',
      '   ```ts',
      '   - not an item',
      '   ## not a heading',
      '   ```',
      '   and nothing else.',
      '',
      '```',
      '2. not an item either',
      '```',
      '',
      '2. Second.',
    ].join('\n');
    expect(items(body).map((item) => [item.n, item.text])).toEqual([
      [1, 'Use the logger: and nothing else.'],
      [2, 'Second.'],
    ]);
  });

  it('keeps `###` sub-sections inside the section and counts their items', () => {
    const body = [
      '## Conventions',
      '',
      '- Top one.',
      '',
      '### The launch profile',
      '',
      '- Under a sub-heading.',
      '',
      '### Testing',
      '',
      '- Also under one.',
      '',
      '## Why',
      '',
      '- Not this.',
    ].join('\n');
    expect(items(body, 'Conventions').map((item) => item.text)).toEqual([
      'Top one.',
      'Under a sub-heading.',
      'Also under one.',
    ]);
    expect(sectionText(body, 'Conventions')).toContain('### Testing');
  });

  it('ends an item at a blank line followed by unindented prose; a lazy continuation joins', () => {
    const body = [
      '## Items',
      '',
      '1. First',
      'lazily continued.',
      '',
      'A paragraph between lists.',
      '',
      '2. Second.',
    ].join('\n');
    expect(items(body).map((item) => item.text)).toEqual(['First lazily continued.', 'Second.']);
  });

  it('strips the tags after the marker, in order, but not a link', () => {
    const body = [
      '## Items',
      '',
      '1. [must] **Label.** Text.',
      '2. [explain]Tight.',
      '3. [a link](https://example.com) is text.',
      '4. [xyz] Unknown tag.',
      '5. [must] [in-code] Two tags.',
      '6. [in-code] [a link](https://example.com) after a tag.',
    ].join('\n');
    expect(items(body).map((item) => [item.tags, item.text])).toEqual([
      [['must'], '**Label.** Text.'],
      [['explain'], 'Tight.'],
      [[], '[a link](https://example.com) is text.'],
      [['xyz'], 'Unknown tag.'],
      [['must', 'in-code'], 'Two tags.'],
      [['in-code'], '[a link](https://example.com) after a tag.'],
    ]);
  });

  it('a heading inside a fence never ends the section', () => {
    const lines = splitLines('## Items\n\n```\n## Fake\n```\n\n1. Kept.\n\n## Why');
    const range = findSection(lines, 'Items');
    expect(range).toEqual({ start: 1, end: 8 });
    expect(listItemsIn(lines, range ?? undefined).map((item) => item.text)).toEqual(['Kept.']);
  });

  it('a section that is absent yields nothing', () => {
    expect(items('## Why\n\n1. x', 'Items')).toEqual([]);
    expect(sectionText('## Why\n\nx', 'Items')).toBe('');
  });
});

describe('item numbers', () => {
  it("keep the author's numbering, gaps included", () => {
    expect(numbersOf('## Items\n\n1. a\n3. b')).toEqual([1, 3]);
  });

  it('are positions for a bulleted, a mixed or a duplicate-numbered list', () => {
    expect(numbersOf('## Items\n\n- a\n- b\n- c')).toEqual([1, 2, 3]);
    expect(numbersOf('## Items\n\n1. a\n- b')).toEqual([1, 2]);
    expect(numbersOf('## Items\n\n1. a\n2. b\n2. c')).toEqual([1, 2, 3]);
  });
});

describe('extractors', () => {
  it('declare one extractor per document kind', () => {
    expect(Object.keys(OBLIGATION_EXTRACTORS).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'architecture',
      'checklist',
      'reference',
      'rule',
      'standard',
    ]);
  });

  it('rule: #1 is the Statement, its paragraphs rewrapped', () => {
    const rule = doc({
      id: 'rule.logger-only',
      kind: 'rule',
      modality: 'must',
      body: '## Statement\n\nAll runtime output goes through\nthe logger.\n\n## Why\n\nCapture.',
    });
    expect(obligationsOf(rule)).toEqual([
      {
        id: 'rule.logger-only#1',
        documentId: 'rule.logger-only',
        n: 1,
        text: 'All runtime output goes through the logger.',
        title: 'A sample checklist',
        documentTitle: 'A sample checklist',
        documentPath: '_rogo/checklists/sample.md',
        level: 'must',
        evidence: 'cite_file',
        digest: obligationDigest(
          'rule.logger-only#1',
          'must',
          'All runtime output goes through the logger.',
        ),
      },
    ]);
  });

  it('checklist: one per Items entry, ids from its own numbering', () => {
    const checklist = doc({
      body: '## Items\n\n1. **One.** a\n2. **Two.** b\n3. **Three.** c\n\n## Why\n\nBecause.',
    });
    expect(obligationsOf(checklist).map((item) => [item.id, item.text])).toEqual([
      ['check.sample#1', '**One.** a'],
      ['check.sample#2', '**Two.** b'],
      ['check.sample#3', '**Three.** c'],
    ]);
  });

  it('a reordered numbered list keeps every id with its item, listed in n order', () => {
    const reordered = doc({ body: '## Items\n\n2. Two.\n1. One.\n3. Three.' });
    expect(obligationsOf(reordered).map((item) => [item.id, item.text])).toEqual([
      ['check.sample#1', 'One.'],
      ['check.sample#2', 'Two.'],
      ['check.sample#3', 'Three.'],
    ]);
  });

  it('standard: one per Conventions entry; architecture: one per Constraints entry', () => {
    const standard = doc({
      id: 'std.naming',
      kind: 'standard',
      severity: 'advisory',
      body: '## Summary\n\nNames.\n\n## Conventions\n\n- Files: kebab-case.\n- Functions: verbs.',
    });
    const architecture = doc({
      id: 'arch.layering',
      kind: 'architecture',
      body: '## Summary\n\nLayers.\n\n## Constraints\n\n1. Only the store reads disk.\n2. Routes call the store.',
    });
    expect(obligationsOf(standard).map((item) => [item.id, item.level])).toEqual([
      ['std.naming#1', 'explain'],
      ['std.naming#2', 'explain'],
    ]);
    expect(obligationsOf(architecture).map((item) => [item.id, item.level])).toEqual([
      ['arch.layering#1', 'must'],
      ['arch.layering#2', 'must'],
    ]);
  });

  it('standard / architecture with no list: #1 is the binding statement (Summary + section)', () => {
    const standard = doc({
      id: 'std.prose',
      kind: 'standard',
      body: '## Summary\n\nWrite plainly.\n\n## Conventions\n\nShort sentences,\nactive voice.\n\n## Why\n\nx',
    });
    expect(obligationsOf(standard).map((item) => [item.id, item.text])).toEqual([
      ['std.prose#1', 'Write plainly.\n\nShort sentences, active voice.'],
    ]);
  });

  it('reference: no obligations, whatever its body lists', () => {
    expect(obligationsOf(doc({ kind: 'reference', body: '## Items\n\n1. a' }))).toEqual([]);
  });

  it('a document with no binding text owes nothing', () => {
    expect(obligationsOf(doc({ kind: 'rule', body: '## Why\n\nx' }))).toEqual([]);
    expect(obligationsOf(doc({ body: '## Why\n\nx' }))).toEqual([]);
  });
});

describe('titles', () => {
  it('an item with a sentence label is titled by the label', () => {
    expect(titlesOf("## Items\n\n1. **The order's one table.** It is stored once.")).toEqual([
      ['check.sample#1', "The order's one table"],
    ]);
  });

  it('an item with a mid-sentence label is titled by the label; its text is unchanged', () => {
    const [item] = obligationsOf(
      doc({ body: '## Items\n\n1. **Out of date** means: something landed after it.' }),
    );
    expect(item?.title).toBe('Out of date');
    expect(item?.text).toBe('**Out of date** means: something landed after it.');
  });

  it('a label with code is titled in plain text', () => {
    expect(
      titlesOf('## Items\n\n1. **Every start goes through `startLinked`**: the pane.'),
    ).toEqual([['check.sample#1', 'Every start goes through startLinked']]);
  });

  it('an item with no label is titled by its first sentence', () => {
    expect(titlesOf('## Items\n\n1. Read `readiness.ts` once. Then decide.')).toEqual([
      ['check.sample#1', 'Read readiness.ts once'],
    ]);
  });

  it('nested sub-bullets stay in the text and out of the title', () => {
    const [item] = obligationsOf(
      doc({ body: '## Items\n\n1. **Two lists.** Both kept.\n   - one\n   - two' }),
    );
    expect(item?.title).toBe('Two lists');
    expect(item?.text).toContain('\n  - one');
  });

  it("a rule is titled by its document's title", () => {
    expect(
      titlesOf('## Statement\n\nAll output goes through the logger.', { kind: 'rule' }),
    ).toEqual([['check.sample#1', 'A sample checklist']]);
  });

  it("an empty list's #1 is titled by its document's title", () => {
    expect(
      titlesOf('## Summary\n\nWrite plainly.\n\n## Conventions\n\nShort sentences.', {
        kind: 'standard',
        title: 'Plain prose',
      }),
    ).toEqual([['check.sample#1', 'Plain prose']]);
  });

  it("every obligation carries its document's title, outside the digest", () => {
    const items = obligationsOf(
      doc({ title: 'Queues', body: '## Items\n\n1. **One.** a\n2. **Two.** b' }),
    );
    expect(items.map((item) => item.documentTitle)).toEqual(['Queues', 'Queues']);
    expect(items[0]?.digest).toBe(obligationDigest('check.sample#1', 'must', '**One.** a'));
  });

  // conversation-windows-and-detail-level 5.2: the file the page opens is the compiled document's.
  it("every obligation carries its document's file, outside the digest", () => {
    const items = obligationsOf(
      doc({
        sourceFile: '_rogo/architecture/queues.md',
        kind: 'architecture',
        body: '## Constraints\n\n1. **One.** a\n2. **Two.** b',
      }),
    );
    expect(items.map((item) => item.documentPath)).toEqual([
      '_rogo/architecture/queues.md',
      '_rogo/architecture/queues.md',
    ]);
    const moved = obligationsOf(
      doc({
        sourceFile: '_rogo/architecture/moved/queues.md',
        kind: 'architecture',
        body: '## Constraints\n\n1. **One.** a\n2. **Two.** b',
      }),
    );
    expect(moved.map((item) => item.digest)).toEqual(items.map((item) => item.digest));
    expect(items[0]?.digest).toBe(obligationDigest('check.sample#1', 'must', '**One.** a'));
  });

  it('the title stays out of the digest', () => {
    const [item] = obligationsOf(doc({ body: '## Items\n\n1. **One.** a' }));
    expect(item?.digest).toBe(obligationDigest('check.sample#1', 'must', '**One.** a'));
  });

  it('a record stored without a title still parses', () => {
    const stored = {
      id: 'check.sample#1',
      documentId: 'check.sample',
      n: 1,
      text: 'One.',
      level: 'must',
      evidence: 'cite_file',
      digest: obligationDigest('check.sample#1', 'must', 'One.'),
    };
    expect(obligationSchema.parse(stored)).toEqual(stored);
  });

  // Refreshed from the rewritten document (obligation-readability 4.7): every item opens with a
  // sentence title, its lead stays short, and the specifics sit in sub-bullets.
  it('the baseline fixture of arch.work-chains-and-dispatcher reads by its titles', async () => {
    const source = await readFile(
      new URL(
        '../../fixtures/obligation-baseline/rogo-mvp/architecture/work-chains-and-dispatcher.md',
        import.meta.url,
      ),
      'utf8',
    );
    const items = obligationsOf(
      doc({ id: 'arch.work-chains-and-dispatcher', kind: 'architecture', body: bodyOf(source) }),
    );
    const byN = (n: number) => items.find((item) => item.n === n);
    expect(items).toHaveLength(21);
    expect(byN(2)?.title).toBe('Readiness is decided once');
    expect(byN(3)?.title).toBe('Every linked start goes through one path');
    expect(byN(5)?.title).toBe('A start writes down what it carries');
    expect(splitObligation(byN(5)?.text ?? '').body).toMatch(/^It is written on every attempt/u);
    for (const item of items) {
      expect(item.title).not.toMatch(/`|\*\*/u);
      expect(item.text).toMatch(/^\*\*[^*]+[.!?]\*\*/u);
    }
  });

  // The web's ledger spec renders this JSON (obligation-readability 2.6): it must stay the ledger
  // the compiler builds from the fixture today, or the web proves nothing about a real document.
  it('the saved work-chains ledger is the one the fixture compiles to', async () => {
    const fixtures = new URL('../../fixtures/obligation-baseline/', import.meta.url);
    const file = '_rogo/architecture/work-chains-and-dispatcher.md';
    const index = await compileDocumentIndexFromFiles([file], (rel) =>
      readFile(new URL(`rogo-mvp/${rel.slice('_rogo/'.length)}`, fixtures), 'utf8').catch(
        () => null,
      ),
    );
    expect(index.warnings).toEqual([]);
    const saved: unknown = JSON.parse(
      await readFile(new URL('work-chains-ledger.json', fixtures), 'utf8'),
    );
    expect(saved).toEqual(obligationLedgerFor(index.documents));
  });
});

describe('levels', () => {
  it('default by document: draft and info → guideline, blocking → must, advisory → explain', () => {
    expect(documentLevel(doc({ status: 'draft' }))).toBe('guideline');
    expect(documentLevel(doc({ severity: 'info' }))).toBe('guideline');
    expect(documentLevel(doc({ severity: 'blocking' }))).toBe('must');
    expect(documentLevel(doc({ severity: 'advisory' }))).toBe('explain');
  });

  it("a rule's should / should_not → explain, even when blocking; must stays must", () => {
    expect(documentLevel(doc({ kind: 'rule', modality: 'should' }))).toBe('explain');
    expect(documentLevel(doc({ kind: 'rule', modality: 'should_not' }))).toBe('explain');
    expect(documentLevel(doc({ kind: 'rule', modality: 'must' }))).toBe('must');
    // Modality is meaningful on a rule only.
    expect(documentLevel(doc({ kind: 'checklist', modality: 'should' }))).toBe('must');
  });

  it('an item tag overrides the default; an unknown tag does not; a draft is always guideline', () => {
    const active = doc({ severity: 'advisory' });
    expect(itemLevel(active, 'must')).toBe('must');
    expect(itemLevel(active, 'guideline')).toBe('guideline');
    expect(itemLevel(active, 'xyz')).toBe('explain');
    expect(itemLevel(active, null)).toBe('explain');
    expect(itemLevel(doc({ status: 'draft' }), 'must')).toBe('guideline');
  });

  it('tagged items carry their own level, untagged ones the document level', () => {
    const checklist = doc({
      severity: 'advisory',
      body: '## Items\n\n1. [must] Tests pass.\n2. Docs updated.\n3. [guideline] Nice names.',
    });
    expect(obligationsOf(checklist).map((item) => [item.n, item.level, item.text])).toEqual([
      [1, 'must', 'Tests pass.'],
      [2, 'explain', 'Docs updated.'],
      [3, 'guideline', 'Nice names.'],
    ]);
  });
});

describe('digests', () => {
  it('item digest is sha256(id|level|text), 8 hex, and moves with the level', () => {
    const a = obligationDigest('check.sample#1', 'must', 'One.');
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(obligationDigest('check.sample#1', 'must', 'One.')).toBe(a);
    expect(obligationDigest('check.sample#1', 'explain', 'One.')).not.toBe(a);
    expect(obligationDigest('check.sample#1', 'must', 'One!')).not.toBe(a);
  });

  it('is stable across a rewrap of an item, and changes when its words change', () => {
    const wrapped = obligationsOf(doc({ body: '## Items\n\n1. Tests pass\n   before merge.' }));
    const unwrapped = obligationsOf(doc({ body: '## Items\n\n1. Tests pass before merge.' }));
    const reworded = obligationsOf(doc({ body: '## Items\n\n1. Tests pass after merge.' }));
    expect(wrapped[0]?.digest).toBe(unwrapped[0]?.digest);
    expect(reworded[0]?.digest).not.toBe(unwrapped[0]?.digest);
  });

  it('ledger digest is sha256 of the ordered id:digest lines, 16 hex', () => {
    const ledger = obligationLedgerFor([doc({})]);
    expect(ledger.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(ledger.digest).toBe(ledgerDigestOf(ledger.obligations));
    expect(ledgerDigestOf(ledger.obligations.toReversed())).not.toBe(ledger.digest);
    expect(obligationLedgerSchema.parse(ledger)).toEqual(ledger);
  });
});

describe('obligationLedgerFor', () => {
  const rule = doc({
    id: 'rule.a',
    kind: 'rule',
    body: '## Statement\n\nA holds.',
  });
  const checklist = doc({ id: 'check.b', status: 'draft', body: '## Items\n\n2. Two.\n1. One.' });
  const reference = doc({ id: 'ref.c', kind: 'reference', severity: 'info', body: 'Background.' });
  const standard = doc({
    id: 'std.d',
    kind: 'standard',
    severity: 'info',
    body: '## Summary\n\nS.\n\n## Conventions\n\n- x\n- y',
  });

  it('lists every level, in profile order then n', () => {
    const ledger = obligationLedgerFor([checklist, rule, reference, standard]);
    expect(ledger.obligations.map((item) => [item.id, item.level])).toEqual([
      ['check.b#1', 'guideline'],
      ['check.b#2', 'guideline'],
      ['rule.a#1', 'must'],
      ['std.d#1', 'guideline'],
      ['std.d#2', 'guideline'],
    ]);
  });

  it('the same entries give the same ledger; a reordered profile does not', () => {
    const doer = obligationLedgerFor([rule, checklist]);
    const reviewer = obligationLedgerFor([rule, checklist]);
    expect(sameLedger(doer, reviewer)).toBe(true);
    expect(JSON.stringify(reviewer)).toBe(JSON.stringify(doer));
    expect(sameLedger(doer, obligationLedgerFor([checklist, rule]))).toBe(false);
  });

  it('sameLedger refuses a ledger whose digest is not true to its obligations', () => {
    const doer = obligationLedgerFor([rule, checklist]);
    const forged = { ...doer, obligations: doer.obligations.slice(1) };
    expect(sameLedger(doer, forged)).toBe(false);
    expect(sameLedger(forged, forged)).toBe(false);
  });

  it('an empty profile is an empty ledger with a digest', () => {
    const empty = obligationLedgerFor([]);
    expect(empty.obligations).toEqual([]);
    expect(empty.digest).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('item lint', () => {
  it('is clean on a numbered 1..k list with known tags and titled items', () => {
    expect(
      lint('## Items\n\n1. [must] **A holds.** a\n2. **B holds.** b\n3. [guideline] **C?** c'),
    ).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it('refuses a repeated number', () => {
    const result = lint('## Items\n\n1. **A.** a\n2. **B.** b\n2. **C.** c');
    expect(result.errors).toEqual([
      expect.stringContaining('item number(s) 2 used more than once'),
    ]);
  });

  it('refuses a gap, and a list that does not start at 1', () => {
    expect(lint('## Items\n\n1. **A.** a\n3. **B.** b').errors).toEqual([
      expect.stringContaining('gap — 2 missing'),
    ]);
    expect(lint('## Items\n\n2. **A.** a\n3. **B.** b').errors).toEqual([
      expect.stringContaining('gap — 1 missing'),
    ]);
    expect(lint('## Items\n\n0. **A.** a\n1. **B.** b').errors).toEqual([
      expect.stringContaining('numbered 0'),
    ]);
  });

  it('refuses numbered and bulleted items mixed in one section, across sub-headings too', () => {
    const result = lint('## Items\n\n- **A.** a\n\n### More\n\n1. **B.** b');
    expect(result.errors).toEqual([expect.stringContaining('numbered and bulleted items mixed')]);
  });

  it('refuses an unknown tag after the marker', () => {
    expect(lint('## Items\n\n1. [xyz] **A.** a').errors).toEqual([
      expect.stringContaining('unknown tag [xyz]'),
    ]);
    expect(lint('## Items\n\n1. [MUST] **A.** a').errors).toHaveLength(1);
  });

  it('warns on a bulleted list (fixable) and on numbers out of order', () => {
    expect(lint('## Items\n\n- **A.** a\n- **B.** b')).toEqual({
      errors: [],
      warnings: [expect.stringContaining('documents:lint --fix')],
    });
    expect(lint('## Items\n\n2. **A.** a\n1. **B.** b')).toEqual({
      errors: [],
      warnings: [expect.stringContaining('out of order')],
    });
  });

  it("reads each kind's own section, and nothing for a rule or a reference", () => {
    expect(
      lint('## Summary\n\ns\n\n## Conventions\n\n1. **A.** a\n1. **B.** b', {
        kind: 'standard',
      }).errors,
    ).toHaveLength(1);
    expect(
      lint('## Summary\n\ns\n\n## Constraints\n\n- **A.** a', { kind: 'architecture' }).warnings,
    ).toHaveLength(1);
    expect(lint('## Statement\n\n1. a\n1. b', { kind: 'rule' })).toEqual({
      errors: [],
      warnings: [],
    });
    expect(lint('## Items\n\n1. a\n1. b', { kind: 'reference' })).toEqual({
      errors: [],
      warnings: [],
    });
  });

  // obligation-readability 4.2 — every item opens with a title a person scans the list by.
  it('refuses an item with no sentence-form bold title, after its tags', () => {
    const result = lint(
      [
        '## Items',
        '',
        '1. [must] **A start is claimed once.** The pane and the Dashboard alike.',
        '2. Every route checks auth.',
        '3. **Out of date** means something landed on the default branch.',
        '4. **Retry identity**: the key that makes a second attempt the same write.',
        '5. [must] Text with **a bold claim.** later.',
        '6. [explain] **Does it retry?** Only once.',
      ].join('\n'),
    );
    expect(result.warnings).toEqual([]);
    expect(result.errors).toEqual([
      expect.stringContaining('item "Every route checks auth." has no title'),
      expect.stringContaining('item "**Out of date** means something'),
      expect.stringContaining('item "**Retry identity**: the key'),
      expect.stringContaining('item "Text with **a bold claim.** later." has no title'),
    ]);
  });

  it('checks the title in every list section kind, under sub-headings too', () => {
    expect(
      lint('## Summary\n\ns\n\n## Constraints\n\n1. **A.** a\n\n### More\n\n2. b', {
        kind: 'architecture',
      }).errors,
    ).toEqual([expect.stringContaining('item "b" has no title')]);
    expect(
      lint('## Summary\n\ns\n\n## Conventions\n\n1. `x` is y', { kind: 'standard' }).errors,
    ).toEqual([expect.stringContaining('has no title')]);
  });

  it('warns on a lead past 60 words; sub-bullets carry the specifics without counting', () => {
    const pool = Array.from({ length: 80 }, (_v, i) => `w${String(i)}`);
    const words = (n: number): string => pool.slice(0, n).join(' ');
    // The title's three words count: 3 + 57 = 60 is at the limit, 3 + 58 = 61 past it.
    const atLimit = lint(`## Items\n\n1. **Title is here.** ${words(57)}`);
    expect(atLimit).toEqual({ errors: [], warnings: [] });
    const long = lint(`## Items\n\n1. **Title is here.** ${words(58)}`);
    expect(long.errors).toEqual([]);
    expect(long.warnings).toEqual([expect.stringContaining('runs 61 words before any sub-bullet')]);
    // Continuation lines are part of the lead; folded sub-bullets are not.
    const continued = lint(`## Items\n\n1. **Title is here.** ${words(30)}\n   ${words(28)}`);
    expect(continued.warnings).toEqual([expect.stringContaining('runs 61 words')]);
    const split = lint(
      `## Items\n\n1. **Title is here.** ${words(10)}\n   - ${words(40)}\n   - ${words(40)}`,
    );
    expect(split).toEqual({ errors: [], warnings: [] });
    // A long lead stays long with sub-bullets under it.
    const longLead = lint(`## Items\n\n1. **Title is here.** ${words(70)}\n   - one fact`);
    expect(longLead.warnings).toEqual([expect.stringContaining('runs 73 words')]);
  });
});

describe('documents:lint --fix', () => {
  const source = [
    '---',
    'id: checklist.pr-review',
    'kind: checklist',
    '---',
    '',
    '## Items',
    '',
    '- [must] **Tests pass.** `npm test` passes; every behaviour change has a case naming it',
    '  in the `*.test.ts` beside the route.',
    '- **Types agree.**',
    '  - nested detail',
    '',
    '  ```sh',
    '  npm run typecheck',
    '  ```',
    '',
    '### More',
    '',
    '* **Scope is called out.**',
    '',
    '## Why',
    '',
    '- Not an item.',
    '',
  ].join('\n');

  it('numbers a bulleted list in place, keeping tags, continuations, nesting and fences', () => {
    expect(numberBulletedItems(source, 'checklist')).toBe(
      [
        '---',
        'id: checklist.pr-review',
        'kind: checklist',
        '---',
        '',
        '## Items',
        '',
        '1. [must] **Tests pass.** `npm test` passes; every behaviour change has a case naming it',
        '   in the `*.test.ts` beside the route.',
        '2. **Types agree.**',
        '   - nested detail',
        '',
        '   ```sh',
        '   npm run typecheck',
        '   ```',
        '',
        '### More',
        '',
        '3. **Scope is called out.**',
        '',
        '## Why',
        '',
        '- Not an item.',
        '',
      ].join('\n'),
    );
  });

  it('round trip: the ids, texts and levels are unchanged, and the lint is clean after', () => {
    const before = doc({ id: 'checklist.pr-review', body: bodyOf(source) });
    const fixed = numberBulletedItems(source, 'checklist') ?? '';
    const after = doc({ id: 'checklist.pr-review', body: bodyOf(fixed) });
    expect(obligationLedgerFor([after])).toEqual(obligationLedgerFor([before]));
    expect(lintObligationItems(before).warnings).toHaveLength(1);
    expect(lintObligationItems(after)).toEqual({ errors: [], warnings: [] });
    expect(numberBulletedItems(fixed, 'checklist')).toBeNull();
  });

  it('shifts continuations by two from item 10 on', () => {
    const many = [
      '## Constraints',
      '',
      ...Array.from({ length: 10 }, (_v, i) => `- c${String(i + 1)}\n  more`),
    ].join('\n');
    const fixed = numberBulletedItems(many, 'architecture') ?? '';
    expect(fixed.split('\n').slice(-2)).toEqual(['10. c10', '    more']);
    expect(
      obligationsOf(doc({ kind: 'architecture', body: fixed })).map((item) => item.text),
    ).toEqual(obligationsOf(doc({ kind: 'architecture', body: many })).map((item) => item.text));
  });

  it('leaves a numbered, a mixed or an item-less list, and a kind with no list, alone', () => {
    expect(numberBulletedItems('## Items\n\n1. a\n2. b', 'checklist')).toBeNull();
    expect(numberBulletedItems('## Items\n\n1. a\n- b', 'checklist')).toBeNull();
    expect(numberBulletedItems('## Items\n\nProse only.', 'checklist')).toBeNull();
    expect(numberBulletedItems('## Statement\n\n- a', 'rule')).toBeNull();
  });
});
