// Document-catalog lint — the schema doc's hard rules as errors, softer
// authoring findings as warnings, a former functional-area id as an advisory. Pure: vocabulary, activity expansion and
// path existence are injected.

import type { CompiledDocument, DocumentIndex } from '@rogo/api-schemas';
import { BASIC_PRINCIPLE_TITLES } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  type DocumentLintVocabulary,
  lintDocuments,
} from '../../../src/governance/core/document-driven-governance/lint.js';
import { PLATFORM_CONCERNS } from '../../../src/governance/core/document-driven-governance/vocabulary.js';
import { numberBulletedItems } from '../../../src/governance/core/obligation-ledger/fix.js';

const LIVE: Record<string, string> = {
  solution_architect: 'designer',
  developer: 'coder',
  code_review_l1: 'reviewer',
};

function vocab(overrides: Partial<DocumentLintVocabulary> = {}): DocumentLintVocabulary {
  return {
    concerns: new Set(PLATFORM_CONCERNS),
    functionalAreas: new Set(['engine']),
    expandActivityKey: (key) => {
      if (key in LIVE) return [key];
      if (key === 'closer') return []; // recognized role, zero live members here
      if (Object.values(LIVE).includes(key)) {
        return Object.entries(LIVE)
          .filter(([, role]) => role === key)
          .map(([type]) => type);
      }
      return null;
    },
    pathExists: (relPath) => relPath === 'src/index.ts',
    ...overrides,
  };
}

function doc(overrides: Partial<CompiledDocument>): CompiledDocument {
  const base: CompiledDocument = {
    id: 'rule.logger-only',
    title: 'Runtime output goes through the logger',
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['logging'],
    activities: { coder: 'Use the logger.' },
    excludeActivities: [],
    functionalAreas: [],
    // Scoped, so the clean baseline does not trip the unscoped-blocking
    // warning (pipeline-efficiency #12b); that rule has its own tests below.
    paths: ['src'],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/rules/rule.logger-only.md',
    body: '## Statement\n\nAll output goes through the logger.\n\n## Why\n\nCapture.',
    bodySections: [
      { heading: 'Statement', content: 'All output goes through the logger.' },
      { heading: 'Why', content: 'Capture.' },
    ],
    statement: 'All output goes through the logger.',
    digest: documentDigest(
      'rule.logger-only',
      'All output goes through the logger.',
      'blocking',
      'must',
    ),
  };
  return { ...base, ...overrides };
}

function index(documents: CompiledDocument[], warnings: string[] = []): DocumentIndex {
  return { documents, warnings };
}

// A checklist whose Items section is `body`.
const checklist = (body: string): CompiledDocument =>
  doc({
    kind: 'checklist',
    modality: undefined,
    body,
    bodySections: [{ heading: 'Items', content: body }],
  });

describe('lintDocuments', () => {
  it('a clean document produces no findings', () => {
    expect(lintDocuments(index([doc({})]), vocab())).toEqual({
      errors: [],
      warnings: [],
      advisories: [],
    });
  });

  it('compile warnings are promoted to lint errors', () => {
    const result = lintDocuments(index([], ['_rogo/broken.md: invalid YAML — x']), vocab());
    expect(result.errors).toEqual(['_rogo/broken.md: invalid YAML — x']);
  });

  it('unknown concern and unknown functional area are errors', () => {
    const result = lintDocuments(
      index([doc({ concerns: ['logging', 'made-up'], functionalAreas: ['engine', 'nope'] })]),
      vocab(),
    );
    expect(result.errors).toEqual([
      expect.stringContaining('unknown concern "made-up"'),
      expect.stringContaining('unknown functional area "nope"'),
    ]);
  });

  // functional-area-hierarchy 2.4: the vocabulary is the central list's ids plus `formerly`.
  describe('former functional-area ids', () => {
    const renamed = vocab({
      functionalAreas: new Set(['engine', 'running-a-change', 'keeping-it-moving', 'audit-facts']),
      formerFunctionalAreas: new Map([
        ['old-engine', ['running-a-change']],
        // a split: the old id resolves to both halves
        ['keeping-a-change-moving', ['running-a-change', 'keeping-it-moving']],
      ]),
    });

    it('a former id resolves: an advisory naming the current id, never an error', () => {
      const result = lintDocuments(index([doc({ functionalAreas: ['old-engine'] })]), renamed);
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.advisories).toEqual([
        '_rogo/rules/rule.logger-only.md: functional area "old-engine" is a former id — it resolves, but use the current id "running-a-change"',
      ]);
    });

    it('a split former id names every current id', () => {
      const result = lintDocuments(
        index([doc({ functionalAreas: ['keeping-a-change-moving'] })]),
        renamed,
      );
      expect(result.errors).toEqual([]);
      expect(result.advisories).toEqual([
        expect.stringContaining('use the current ids "running-a-change" and "keeping-it-moving"'),
      ]);
    });

    it('an id that is neither current nor former stays an error (a retired one)', () => {
      const result = lintDocuments(
        index([doc({ functionalAreas: ['evidence-plane', 'audit-facts'] })]),
        renamed,
      );
      expect(result.errors).toEqual([
        '_rogo/rules/rule.logger-only.md: unknown functional area "evidence-plane"',
      ]);
      expect(result.advisories).toEqual([]);
    });

    it('a current id wins over a former one of the same name', () => {
      const result = lintDocuments(
        index([doc({ functionalAreas: ['engine'] })]),
        vocab({ formerFunctionalAreas: new Map([['engine', ['running-a-change']]]) }),
      );
      expect(result).toEqual({ errors: [], warnings: [], advisories: [] });
    });

    it('with no former ids given, an unknown id is an error as before', () => {
      const result = lintDocuments(index([doc({ functionalAreas: ['old-engine'] })]), vocab());
      expect(result.errors).toEqual([
        expect.stringContaining('unknown functional area "old-engine"'),
      ]);
      expect(result.advisories).toEqual([]);
    });
  });

  it('an unrecognized activities key is an error, in excludeActivities too', () => {
    const result = lintDocuments(
      index([doc({ activities: { ghost_activity: 'x' }, excludeActivities: ['other_ghost'] })]),
      vocab(),
    );
    expect(result.errors).toEqual([
      expect.stringContaining('"ghost_activity" is neither a live activity type nor a role'),
      expect.stringContaining('"other_ghost" is neither a live activity type nor a role'),
    ]);
  });

  it('a recognized key expanding to zero live activities is an error', () => {
    const result = lintDocuments(index([doc({ activities: { closer: 'x' } })]), vocab());
    expect(result.errors).toEqual([
      expect.stringContaining('activities key "closer" expands to zero live activities'),
    ]);
  });

  it('blocking + delivery reference is an error — if it binds, it is in the prompt', () => {
    const result = lintDocuments(index([doc({ delivery: 'reference' })]), vocab());
    expect(result.errors).toEqual([
      expect.stringContaining('severity "blocking" with delivery "reference"'),
    ]);
  });

  it('a missing required section for the kind is an error', () => {
    const result = lintDocuments(
      index([
        doc({
          bodySections: [{ heading: 'Statement', content: 'x' }],
          statement: 'x',
          digest: documentDigest('rule.logger-only', 'x', 'blocking', 'must'),
        }),
      ]),
      vocab(),
    );
    expect(result.errors).toEqual([expect.stringContaining('requires a `## Why` section')]);
  });

  it('a modal verb inside a rule Statement is an error — modality is a field', () => {
    const result = lintDocuments(
      index([doc({ statement: 'Output must go through the logger.' })]),
      vocab(),
    );
    expect(result.errors).toEqual([expect.stringContaining('modal verb "must"')]);
  });

  it('an RFC-2119 keyword in a reference document is an error', () => {
    const result = lintDocuments(
      index([
        doc({
          kind: 'reference',
          severity: 'info',
          modality: undefined,
          body: 'You MUST read this.',
          bodySections: [],
          statement: '',
        }),
      ]),
      vocab(),
    );
    expect(result.errors).toEqual([expect.stringContaining('RFC-2119 keyword in a reference')]);
  });

  it('dangling replaces and supersededBy are errors; resolvable ones are not', () => {
    const other = doc({ id: 'rule.old', sourceFile: '_rogo/rules/rule.old.md' });
    const clean = lintDocuments(index([doc({ replaces: ['rule.old'] }), other]), vocab());
    expect(clean.errors).toEqual([]);

    const dangling = lintDocuments(
      index([
        doc({ replaces: ['rule.gone'], supersededBy: 'rule.also-gone', status: 'superseded' }),
      ]),
      vocab(),
    );
    expect(dangling.errors).toEqual([
      expect.stringContaining('replaces "rule.gone"'),
      expect.stringContaining('supersededBy "rule.also-gone"'),
    ]);
  });

  it('a missing example anchor is an error; an existing one passes', () => {
    const result = lintDocuments(
      index([doc({ examples: { good: ['src/index.ts'], bad: ['src/gone.ts'] } })]),
      vocab(),
    );
    expect(result.errors).toEqual([
      expect.stringContaining('example "src/gone.ts" does not exist'),
    ]);
  });

  it('a check block missing its required field is an error', () => {
    const result = lintDocuments(
      index([
        doc({ id: 'rule.a', check: { runner: 'allowlisted_script' } }),
        doc({ id: 'rule.b', sourceFile: 'b.md', check: { runner: 'path_exists' } }),
      ]),
      vocab(),
    );
    expect(result.errors).toEqual([
      expect.stringContaining('"allowlisted_script" requires check.script'),
      expect.stringContaining('"path_exists" requires check.pattern'),
    ]);
  });

  it('softer findings are warnings: modality on a non-rule, blocking without evidence', () => {
    const result = lintDocuments(
      index([
        doc({
          kind: 'checklist',
          modality: 'must',
          evidence: 'none',
          body: '## Items\n\n1. **One holds.** one',
          bodySections: [{ heading: 'Items', content: '1. **One holds.** one' }],
          statement: '1. **One holds.** one',
        }),
      ]),
      vocab(),
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringContaining('modality is meaningful only on kind "rule"'),
      expect.stringContaining('blocking with evidence "none"'),
    ]);
  });

  // design-review-convergence 7.1 / 7.11 — the obligation list, through the shared item parser.
  describe('obligation lists', () => {
    it('duplicates, gaps, mixed markers and unknown tags are errors', () => {
      const result = lintDocuments(
        index([
          checklist('## Items\n\n1. **A.** a\n2. **B.** b\n2. **C.** c'),
          checklist('## Items\n\n1. **A.** a\n3. **B.** b'),
          checklist('## Items\n\n1. **A.** a\n- **B.** b'),
          checklist('## Items\n\n1. [xyz] **A.** a'),
        ]),
        vocab(),
      );
      expect(result.errors).toEqual([
        expect.stringContaining('used more than once'),
        expect.stringContaining('gap — 2 missing'),
        expect.stringContaining('numbered and bulleted items mixed'),
        expect.stringContaining('unknown tag [xyz]'),
      ]);
    });

    it('a bulleted list is a fixable warning; a numbered one with level tags is clean', () => {
      const bulleted = lintDocuments(
        index([checklist('## Items\n\n- **A.** a\n- **B.** b')]),
        vocab(),
      );
      expect(bulleted.errors).toEqual([]);
      expect(bulleted.warnings).toEqual([expect.stringContaining('documents:lint --fix')]);
      const clean = lintDocuments(
        index([
          checklist(
            '## Items\n\n1. [must] **A holds.** a\n2. [explain] **B holds.** b\n3. [guideline] **C!** c',
          ),
        ]),
        vocab(),
      );
      expect(clean).toEqual({ errors: [], warnings: [], advisories: [] });
    });

    // obligation-readability 4.2 — an item opens with the title the obligations list shows.
    it('an item without a sentence-form bold title is an error; --fix does not invent one', () => {
      const result = lintDocuments(
        index([
          checklist(
            [
              '## Items',
              '',
              '1. [must] **A start is claimed once.** The pane and the Dashboard alike.',
              '   - `startLinked` in `start.ts`.',
              '2. [must] Every route checks auth.',
              '3. **Readiness is decided once**, in one place.',
            ].join('\n'),
          ),
        ]),
        vocab(),
      );
      expect(result.errors).toEqual([
        expect.stringContaining(
          '_rogo/rules/rule.logger-only.md: `## Items`: item "Every route checks auth." has no title',
        ),
        expect.stringContaining('item "**Readiness is decided once**, in one place." has no title'),
      ]);
      expect(result.warnings).toEqual([]);
      // `--fix` numbers an untitled bulleted list and writes no title into it.
      expect(numberBulletedItems('## Items\n\n- Every route checks auth.', 'checklist')).toBe(
        '## Items\n\n1. Every route checks auth.',
      );
    });

    it('a lead past 60 words before any sub-bullet is a warning, never an error', () => {
      const long = Array.from({ length: 60 }, () => 'word').join(' ');
      const result = lintDocuments(
        index([checklist(`## Items\n\n1. **Every start is claimed once.** ${long}`)]),
        vocab(),
      );
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([
        expect.stringContaining('runs 65 words before any sub-bullet'),
      ]);
      const split = lintDocuments(
        index([
          checklist(
            `## Items\n\n1. **Every start is claimed once.** One claim.\n   - ${long}\n   - ${long}`,
          ),
        ]),
        vocab(),
      );
      expect(split).toEqual({ errors: [], warnings: [], advisories: [] });
    });
  });

  // pipeline-efficiency #12b — an unscoped blocking document owes a row from
  // every step it reaches and none may answer not_applicable.
  describe('blocking with no scope', () => {
    const UNSCOPED = 'blocking with no scope';

    it('warns — never errors — on a blocking document scoped by nothing', () => {
      const result = lintDocuments(index([doc({ paths: [] })]), vocab());
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([
        expect.stringContaining(`_rogo/rules/rule.logger-only.md: ${UNSCOPED}`),
      ]);
    });

    it('any one axis is a scope: paths, functional areas or request kinds', () => {
      for (const scoped of [
        { paths: ['src'] },
        { paths: [], functionalAreas: ['engine'] },
        { paths: [], requestKinds: ['feature' as const] },
      ]) {
        const result = lintDocuments(index([doc(scoped)]), vocab());
        expect(result.warnings.filter((w) => w.includes(UNSCOPED))).toEqual([]);
      }
    });

    it('excludePaths and minRigor alone are not a scope', () => {
      const result = lintDocuments(
        index([doc({ paths: [], excludePaths: ['src/legacy'], minRigor: 'full' })]),
        vocab(),
      );
      expect(result.warnings).toEqual([expect.stringContaining(UNSCOPED)]);
    });

    it('says nothing about an advisory or info document, or one never delivered', () => {
      for (const quiet of [
        { severity: 'advisory' as const },
        { severity: 'info' as const },
        { status: 'deprecated' as const },
        { status: 'superseded' as const, supersededBy: 'rule.logger-only' },
      ]) {
        const result = lintDocuments(index([doc({ paths: [], ...quiet })]), vocab());
        expect(result.warnings.filter((w) => w.includes(UNSCOPED))).toEqual([]);
      }
    });

    it('flags a draft: it binds nothing yet, but it will once it is made active', () => {
      const result = lintDocuments(index([doc({ paths: [], status: 'draft' })]), vocab());
      expect(result.warnings).toEqual([expect.stringContaining(UNSCOPED)]);
    });
  });
});

// The base set (architecture-base-documents 1.2): `BASE_SLOTS`' document slots each claimed by a
// delivered document, its `_docs` explanations present, each claim well formed.
describe('the base set', () => {
  const DOCS = [
    'overview.md',
    'structure.md',
    'quality-goals.md',
    'principles.md',
    'crosscutting.md',
    'glossary.md',
  ].map((file) => `_docs/architecture/${file}`);
  const EXPLAINED = '_docs/architecture/structure.md';
  const present = new Set(['src/index.ts', ...DOCS]);
  const onDisk = (relPath: string): boolean => present.has(relPath);
  const without = (relPath: string): boolean =>
    onDisk(relPath) && relPath !== '_docs/architecture/glossary.md';

  const based = (id: string, base: string, over: Partial<CompiledDocument> = {}) =>
    doc({ id, base, explainedIn: EXPLAINED, sourceFile: `_rogo/${id}.md`, ...over });
  const complete = (): CompiledDocument[] => [
    based('arch.structure', 'structure'),
    based('arch.quality-goals', 'quality-goals'),
    // A slot filled by an id that is not the default one.
    based('std.solid-in-run-services', 'design-principles', {
      statement: BASIC_PRINCIPLE_TITLES.map((t, i) => `${String(i + 11)}. **${t}**`).join('\n'),
    }),
    based('arch.storage', 'crosscutting/data'),
    based('std.telemetry', 'crosscutting/errors-and-logging'),
    based('rule.log-through-getlogger', 'crosscutting/errors-and-logging'),
    based('rule.default-deny', 'crosscutting/security'),
    // Constraints need no explanation.
    based('arch.constraints', 'constraints', { explainedIn: undefined }),
  ];
  const required = { level: 'required', docsRoot: '_docs/architecture' } as const;
  const warn = { level: 'warn', docsRoot: '_docs/architecture' } as const;

  it('a complete set lints clean under required', () => {
    const result = lintDocuments(index(complete()), vocab({ pathExists: onDisk }), required);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('design principles missing a basic principle are a warning naming it, at either level', () => {
    const docs = complete().map((d) =>
      d.base === 'design-principles'
        ? { ...d, statement: d.statement.replace('**Inputs are checked at the edge.**', '') }
        : d,
    );
    const finding =
      '_rogo/std.solid-in-run-services.md: the design principles lack "Inputs are checked at the edge." — add them as the SOLID baseline\'s next items (rogo-documents step 2)';
    for (const level of [warn, required]) {
      const result = lintDocuments(index(docs), vocab({ pathExists: onDisk }), level);
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([finding]);
    }
  });

  it('a missing slot is a warning under warn and an error under required', () => {
    const docs = complete().filter((d) => d.base !== 'constraints');
    const finding =
      'base set: no document fills "constraints" — give its _rogo document `base: constraints`';
    expect(lintDocuments(index(docs), vocab({ pathExists: onDisk }), warn)).toMatchObject({
      errors: [],
      warnings: [finding],
    });
    expect(lintDocuments(index(docs), vocab({ pathExists: onDisk }), required).errors).toEqual([
      finding,
    ]);
  });

  it('a missing cross-cutting concern is named by its concern', () => {
    const docs = complete().filter((d) => d.base !== 'crosscutting/security');
    expect(lintDocuments(index(docs), vocab({ pathExists: onDisk }), required).errors).toEqual([
      'base set: no document fills "crosscutting/security" — give its _rogo document `base: crosscutting/security`',
    ]);
  });

  it('a slot filled only by a deprecated document is missing, and the claim is an error', () => {
    const docs = complete().map((d) =>
      d.base === 'structure' ? { ...d, status: 'deprecated' as const } : d,
    );
    const result = lintDocuments(index(docs), vocab({ pathExists: onDisk }), required);
    expect(result.errors).toEqual([
      '_rogo/arch.structure.md: base "structure" on a deprecated document — a base slot is filled by a document that is delivered',
      'base set: no document fills "structure" — give its _rogo document `base: structure`',
    ]);
  });

  it('a superseded base document is an error too', () => {
    const docs = [...complete(), based('arch.old', 'quality-goals', { status: 'superseded' })];
    const errors = lintDocuments(index(docs), vocab({ pathExists: onDisk }), required).errors;
    expect(errors).toContain(
      '_rogo/arch.old.md: base "quality-goals" on a superseded document — a base slot is filled by a document that is delivered',
    );
  });

  it('a single-owner slot claimed twice is an error', () => {
    const docs = [...complete(), based('arch.structure-two', 'structure')];
    expect(lintDocuments(index(docs), vocab({ pathExists: onDisk }), required).errors).toEqual([
      'base "structure" is claimed by 2 documents (arch.structure, arch.structure-two); it allows 1',
    ]);
  });

  it('a cross-cutting concern takes three owners, not four', () => {
    const extra = ['rule.a', 'rule.b', 'rule.c'].map((id) => based(id, 'crosscutting/security'));
    const errors = lintDocuments(
      index([...complete(), ...extra]),
      vocab({ pathExists: onDisk }),
      required,
    ).errors;
    expect(errors).toEqual([
      'base "crosscutting/security" is claimed by 4 documents (rule.default-deny, rule.a, rule.b, rule.c); it allows 3',
    ]);
    const three = extra.slice(0, 2);
    expect(
      lintDocuments(index([...complete(), ...three]), vocab({ pathExists: onDisk }), required)
        .errors,
    ).toEqual([]);
  });

  it('a base document missing the explainedIn its slot requires is an error', () => {
    const docs = complete().map((d) =>
      d.base === 'structure' ? { ...d, explainedIn: undefined } : d,
    );
    expect(lintDocuments(index(docs), vocab({ pathExists: onDisk }), required).errors).toEqual([
      '_rogo/arch.structure.md: base "structure" requires explainedIn — the explanation its rules are extracted from',
    ]);
  });

  it('a dead explainedIn is an error on any document, base or not', () => {
    const docs = [...complete(), doc({ id: 'ref.old', explainedIn: '_docs/gone.md' })];
    expect(lintDocuments(index(docs), vocab({ pathExists: onDisk }), required).errors).toEqual([
      '_rogo/rules/rule.logger-only.md: explainedIn "_docs/gone.md" does not exist in the repository',
    ]);
  });

  it('a missing _docs base file is held at the repo level', () => {
    const finding =
      'base set: "_docs/architecture/glossary.md" (the glossary explanation) does not exist';
    expect(lintDocuments(index(complete()), vocab({ pathExists: without }), warn).warnings).toEqual(
      [finding],
    );
    expect(
      lintDocuments(index(complete()), vocab({ pathExists: without }), required).errors,
    ).toEqual([finding]);
  });

  it('looks for the _docs files under a custom docs root', () => {
    const custom = new Set([
      'src/index.ts',
      ...DOCS.map((file) => file.replace('_docs/architecture', 'docs/arch')),
    ]);
    const result = lintDocuments(
      index(complete()),
      vocab({ pathExists: (relPath) => custom.has(relPath) || relPath === EXPLAINED }),
      { level: 'required', docsRoot: 'docs/arch/' },
    );
    expect(result.errors).toEqual([]);
  });

  it('without base-set settings only each claim is checked, never the repo', () => {
    expect(lintDocuments(index([doc({})]), vocab())).toEqual({
      errors: [],
      warnings: [],
      advisories: [],
    });
    const twice = [based('arch.a', 'structure'), based('arch.b', 'structure')];
    expect(lintDocuments(index(twice), vocab({ pathExists: onDisk })).errors).toEqual([
      'base "structure" is claimed by 2 documents (arch.a, arch.b); it allows 1',
    ]);
  });

  it('never looks for the explanation-only slots or the decisions store as documents', () => {
    const errors = lintDocuments(index([]), vocab({ pathExists: onDisk }), required).errors;
    expect(errors.some((error) => /"(overview|glossary|decisions)"/.test(error))).toBe(false);
  });
});

// model-step-tools 2.4: an instruction's locator into a rendered design document names a section
// the renderer writes, or one the same instruction asks the author to write.
describe('locators into rendered documents', () => {
  const rendered = vocab({
    renderedSectionsOf: (path) =>
      path === 'design/design.md' ? ['Functional areas', 'Coverage'] : null,
  });

  it('refuses a section the renderer does not write, naming the ones it does', () => {
    const result = lintDocuments(
      index([doc({ activities: { coder: 'Cite the design (design/design.md#Requirements).' } })]),
      rendered,
    );
    expect(result.errors).toEqual([
      '_rogo/rules/rule.logger-only.md: design/design.md#Requirements names a section design/design.md does not render; it renders: Functional areas, Coverage',
    ]);
  });

  it('accepts a rendered section followed by more words, and one the instruction asks for', () => {
    const result = lintDocuments(
      index([
        doc({
          activities: {
            coder:
              'Cite design/design.md#Functional areas in the CR docs folder. Answer in a `### Side effects` section, citing design/design.md#Side effects.',
          },
        }),
      ]),
      rendered,
    );
    expect(result.errors).toEqual([]);
  });

  it('leaves a document it does not render, and a lint with no renderer list, alone', () => {
    const text = { coder: 'Cite plan/notes.md#Anything and design/design.md#Requirements.' };
    expect(lintDocuments(index([doc({ activities: text })]), vocab()).errors).toEqual([]);
  });
});
