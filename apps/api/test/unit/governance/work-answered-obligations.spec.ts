// in-session-doer-validation Phase 2 — an obligation answered by the work cites the work. A
// document marked `answeredInWork: true` (Q1) marks its obligations, except an item tagged
// `[in-code]`; the mark reaches a designer's and a planner's list only (`profileForActivity`),
// enters the digest only when set, and a `holds` on a marked obligation cites a file the submit
// writes (`written`, from `citablePaths`), by its section where it is a rendered document.

import type { DocumentConformance } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import { lintDocuments } from '../../../src/governance/core/document-driven-governance/lint.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import { profileForActivity } from '../../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../../src/governance/core/document-driven-governance/render.js';
import type { DocumentCrFacts } from '../../../src/governance/core/document-driven-governance/select.js';
import type { CitableFile } from '../../../src/governance/core/obligation-ledger/citable.js';
import type { DocumentConformanceGateContext } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  documentConformanceFindings,
  documentConformanceReason,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  obligationDigest,
  obligationsOf,
} from '../../../src/governance/core/obligation-ledger/extract.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';

const ITEMS = [
  '## Items',
  '',
  '1. **Cost.** Whether runs report a USD figure.',
  '2. [in-code] **Pin.** The runtime pin is the one in the lockfile.',
  '3. [explain] **Alerts.** Which alert covers a failure.',
].join('\n');

function checklist(overrides: Partial<DocumentProfileEntry> = {}): DocumentProfileEntry {
  const id = overrides.id ?? 'check.harness-change';
  return {
    id,
    title: 'Every harness change says what it costs',
    description: 'A test checklist.',
    kind: 'checklist',
    status: 'active',
    concerns: ['architecture'],
    activities: { designer: 'Answer each item in the design.', coder: 'Implement it.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    answeredInWork: true,
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/checklists/${id}.md`,
    body: `${ITEMS}\n\n## Why\n\nBecause.`,
    bodySections: [{ heading: 'Items', content: ITEMS }],
    statement: ITEMS,
    digest: documentDigest(id, ITEMS, 'blocking', ''),
    matchedBy: ['solution_architect', 'developer'],
    ...overrides,
  };
}

// The same document with no `answeredInWork` field at all.
function withoutMark(doc: DocumentProfileEntry): DocumentProfileEntry {
  const copy = { ...doc };
  delete copy.answeredInWork;
  return copy;
}

function profile(entries: DocumentProfileEntry[]): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'abcd1234abcd1234',
    warnings: [],
    entries,
  };
}

const DESIGN = '_rogo/change-requests/CR-7-x/design/design.md';
const DESIGN_FILE: CitableFile = {
  path: DESIGN,
  sections: ['Approach', 'Harness impact'],
  content: '# CR-7\n\n## Approach\n\nText.\n\n## Harness impact\n\n1. Not priced: NULL cost.\n',
};

function ctx(
  overrides: Partial<DocumentConformanceGateContext> = {},
): DocumentConformanceGateContext {
  return {
    profile: profile([checklist()]),
    pathExists: (p) => p === 'src/write.ts',
    contents: new Map([['src/write.ts', 'export const usdMetered = false;\n']]),
    written: [DESIGN_FILE],
    acceptedDecisionIds: [],
    ...overrides,
  };
}

// The checklist answered: #1 by the given locator, #2 (in-code) by existing code, #3 by the design.
function rows(first: string): DocumentConformance[] {
  return [
    {
      documentId: 'check.harness-change',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: first },
        { n: 2, status: 'holds', locator: 'src/write.ts' },
        { n: 3, status: 'holds', locator: `${DESIGN}#Harness impact` },
      ],
    },
  ];
}

const rulesOf = (found: { rule: string }[]): string[] => found.map((finding) => finding.rule);

describe('extraction — the field, the [in-code] tag and the digest', () => {
  it('marks every item of a work-answered document but an [in-code] one', () => {
    const obligations = obligationsOf(checklist());
    expect(obligations.map((o) => [o.id, o.answeredInWork])).toEqual([
      ['check.harness-change#1', true],
      ['check.harness-change#2', undefined],
      ['check.harness-change#3', true],
    ]);
    expect(obligations.map((o) => o.level)).toEqual(['must', 'must', 'explain']);
    expect('answeredInWork' in (obligations[1] ?? {})).toBe(false);
  });

  it('enters the digest only when set: an [in-code] item and an unmarked document keep theirs', () => {
    const [one, two] = obligationsOf(checklist());
    const text1 = '**Cost.** Whether runs report a USD figure.';
    expect(one?.digest).toBe(obligationDigest('check.harness-change#1', 'must', text1, true));
    expect(one?.digest).not.toBe(obligationDigest('check.harness-change#1', 'must', text1));
    expect(two?.digest).toBe(
      obligationDigest(
        'check.harness-change#2',
        'must',
        '**Pin.** The runtime pin is the one in the lockfile.',
      ),
    );
    const unmarked = withoutMark(checklist());
    const plain = obligationsOf(unmarked);
    expect(plain.every((o) => !('answeredInWork' in o))).toBe(true);
    expect(plain.map((o) => o.digest)).toEqual([
      obligationDigest('check.harness-change#1', 'must', text1),
      two?.digest,
      obligationDigest(
        'check.harness-change#3',
        'explain',
        '**Alerts.** Which alert covers a failure.',
      ),
    ]);
    expect(obligationsOf({ ...unmarked, answeredInWork: false })).toEqual(plain);
  });

  it('marks a rule answered in the work as its #1', () => {
    const rule = checklist({
      id: 'rule.say-it',
      kind: 'rule',
      modality: 'must',
      body: '## Statement\n\nThe design names the state dir.\n\n## Why\n\nBecause.',
    });
    expect(obligationsOf(rule).map((o) => [o.id, o.answeredInWork])).toEqual([
      ['rule.say-it#1', true],
    ]);
  });
});

describe('profileForActivity — the designer and the planner only', () => {
  const cr: DocumentCrFacts = { areas: null, changedPaths: null, requestKind: null, rigor: null };
  const superset = profile([
    checklist({
      activities: { designer: 'Answer it.', planner: 'Carry it.', coder: 'Implement it.' },
    }),
  ]);
  const sliceFor = (type: string, role: string) =>
    profileForActivity(superset, { type, role, concerns: [] }, cr);

  it('keeps the mark for a designer and a planner, drops it for the coder', () => {
    expect(sliceFor('solution_architect', 'designer').entries[0]?.answeredInWork).toBe(true);
    expect(sliceFor('release_planner', 'planner').entries[0]?.answeredInWork).toBe(true);
    const coder = sliceFor('developer', 'coder');
    expect(coder.entries[0]?.id).toBe('check.harness-change');
    expect(coder.entries[0] && 'answeredInWork' in coder.entries[0]).toBe(false);
  });

  it("gives the coder's list the digests of a document without the field", () => {
    const unmarked = withoutMark(checklist());
    const coder = sliceFor('developer', 'coder');
    expect(obligationLedgerFor(coder.entries)).toEqual(obligationLedgerFor([unmarked]));
    expect(obligationLedgerFor(sliceFor('solution_architect', 'designer').entries).digest).not.toBe(
      obligationLedgerFor([unmarked]).digest,
    );
  });
});

describe('conformance — a work-answered holds cites the work', () => {
  it('refuses one citing an existing code line, naming the obligation and the sections', () => {
    const found = documentConformanceFindings(rows('src/write.ts:1'), ctx());
    expect(found).toEqual([
      {
        rule: 'obligation_not_cited_in_work',
        items: [
          {
            id: 'check.harness-change#1',
            level: 'must',
            text: '**Cost.** Whether runs report a USD figure.',
            locator: 'src/write.ts:1',
          },
        ],
        work: [{ path: DESIGN, sections: ['Approach', 'Harness impact'] }],
      },
    ]);
    const reason = documentConformanceReason(rows('src/write.ts:1'), ctx()) ?? '';
    expect(reason).toContain('check.harness-change#1 [must] **Cost.**');
    expect(reason).toContain('cites "src/write.ts:1"');
    expect(reason).toContain(`${DESIGN} — sections: Approach, Harness impact`);
    expect(reason).toContain('then re-submit');
  });

  it('passes one citing the section of the design that answers it', () => {
    expect(documentConformanceFindings(rows(`${DESIGN}#Harness impact`), ctx())).toEqual([]);
  });

  it('refuses one citing a section the design does not render', () => {
    expect(rulesOf(documentConformanceFindings(rows(`${DESIGN}#Cost`), ctx()))).toEqual([
      'citation_section_missing',
    ]);
  });

  it('refuses one citing the rendered document without a section', () => {
    expect(rulesOf(documentConformanceFindings(rows(DESIGN), ctx()))).toEqual([
      'obligation_not_cited_in_work',
    ]);
  });

  it('passes a quote of a line of the design', () => {
    const quoted = ctx({
      profile: profile([checklist({ evidence: 'quote_line' })]),
      contents: new Map([['src/write.ts', 'export const usdMetered = false;\n']]),
    });
    const answers = rows(`${DESIGN}:9 — 1. Not priced: NULL cost.`).map((row) => ({
      ...row,
      items: row.items?.map((item) =>
        item.n === 1 ? item : { ...item, locator: `${DESIGN}:9 — 1. Not priced: NULL cost.` },
      ),
    }));
    expect(documentConformanceFindings(answers, quoted)).toEqual([]);
  });

  it('cites a plan step on a planner: a plan.yaml anchor passes, existing code does not', () => {
    const plan: CitableFile = {
      path: '_rogo/change-requests/CR-7-x/plan.yaml',
      sections: ['P1', 'P1.S1', 'S1'],
    };
    const planned = ctx({ written: [plan] });
    const planRows = (first: string) =>
      rows(first).map((row) => ({
        ...row,
        items: row.items?.map((item) =>
          item.n === 3 ? { ...item, locator: `${plan.path}#P1` } : item,
        ),
      }));
    expect(documentConformanceFindings(planRows(`${plan.path}#P1.S1`), planned)).toEqual([]);
    expect(rulesOf(documentConformanceFindings(planRows('src/write.ts'), planned))).toEqual([
      'obligation_not_cited_in_work',
    ]);
  });

  it('is not checked when the submit renders no citable work — said, never a refusal', () => {
    // Every answer cites existing code: with no work to cite, none of them is refused.
    const code = rows('src/write.ts:1').map((row) => ({
      ...row,
      items: row.items?.map((item) => ({ ...item, locator: 'src/write.ts:1' })),
    }));
    const warn = vi.fn();
    expect(documentConformanceFindings(code, ctx({ written: [], warn }))).toEqual([]);
    const noWork = ctx();
    delete noWork.written;
    expect(documentConformanceFindings(code, noWork)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'check.harness-change#1, check.harness-change#3 answered in the work not checked',
      ),
    );
  });

  it('an [in-code] item and an unmarked document cite existing code as today', () => {
    // #2 is [in-code] and cites src/write.ts in every case above; an unmarked document's
    // items may all cite it.
    const unmarked = withoutMark(checklist());
    const all = rows('src/write.ts:1').map((row) => ({
      ...row,
      items: row.items?.map((item) => ({ ...item, locator: 'src/write.ts:1' })),
    }));
    expect(documentConformanceFindings(all, ctx({ profile: profile([unmarked]) }))).toEqual([]);
    expect(rulesOf(documentConformanceFindings(all, ctx()))).toEqual([
      'obligation_not_cited_in_work',
    ]);
    const [finding] = documentConformanceFindings(all, ctx());
    expect(
      finding?.rule === 'obligation_not_cited_in_work' && finding.items.map((item) => item.id),
    ).toEqual(['check.harness-change#1', 'check.harness-change#3']);
  });

  it("a developer citing its own changed file passes: the coder's slice has no mark", () => {
    const cr: DocumentCrFacts = { areas: null, changedPaths: null, requestKind: null, rigor: null };
    const coder = profileForActivity(
      profile([checklist()]),
      { type: 'developer', role: 'coder', concerns: [] },
      cr,
    );
    const answers: DocumentConformance[] = [
      {
        documentId: 'check.harness-change',
        status: 'holds',
        items: [1, 2, 3].map((n) => ({ n, status: 'holds' as const, locator: 'src/changed.ts' })),
      },
    ];
    expect(
      documentConformanceFindings(
        answers,
        ctx({ profile: coder, written: [{ path: 'src/changed.ts' }] }),
      ),
    ).toEqual([]);
  });
});

describe("the doer's prompt shows which items are answered in the work", () => {
  it('marks the line and adds the instruction only where the list has a marked item', () => {
    const marked =
      renderDocumentsSection(profile([checklist()]), 'solution_architect', 'designer') ?? '';
    expect(marked).toContain(
      '- `check.harness-change#1` [must · evidence cite_file · answered in the work] **Cost.**',
    );
    expect(marked).toContain('- `check.harness-change#2` [must · evidence cite_file] **Pin.**');
    expect(marked).toContain(
      'An obligation marked `answered in the work` is answered by what this submission writes',
    );

    const unmarked = withoutMark(checklist());
    const plain = renderDocumentsSection(profile([unmarked]), 'developer', 'coder') ?? '';
    expect(plain).not.toContain('answered in the work');
  });
});

describe('the lint knows the field and the tag', () => {
  const vocab = {
    concerns: new Set(['architecture']),
    functionalAreas: new Set<string>(),
    expandActivityKey: (key: string): string[] | null =>
      new Map([
        ['designer', ['solution_architect']],
        ['planner', ['release_planner']],
        ['coder', ['developer']],
      ]).get(key) ?? null,
    pathExists: () => true,
  };
  // Scoped, so the only warnings are the ones under test.
  const lint = (doc: DocumentProfileEntry) =>
    lintDocuments({ documents: [{ ...doc, paths: ['src'] }], warnings: [] }, vocab);

  it('accepts [in-code] on a work-answered document, and a level beside it', () => {
    const body = '## Items\n\n1. [must] [in-code] **A.** a\n2. **B.** b';
    const result = lint(checklist({ body }));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('warns on [in-code] where the document is not answered in the work', () => {
    const unmarked = withoutMark(checklist());
    const result = lint({ ...unmarked, body: '## Items\n\n1. [in-code] **A.** a' });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringContaining('is tagged [in-code], but the document is not'),
    ]);
  });

  it('refuses two level tags and an unknown tag', () => {
    const result = lint(
      checklist({ body: '## Items\n\n1. [must] [explain] **A.** a\n2. [xyz] **B.** b' }),
    );
    expect(result.errors).toEqual([
      expect.stringContaining('carries 2 level tags ([must] [explain])'),
      expect.stringContaining('unknown tag [xyz]'),
    ]);
  });

  it('warns on the field where it changes nothing', () => {
    expect(lint(checklist({ activities: { coder: 'Implement it.' } })).warnings).toEqual([
      expect.stringContaining('no activities key reaches the designer or the planner'),
    ]);
    expect(lint(checklist({ evidence: 'name_test' })).warnings).toEqual([
      expect.stringContaining('answeredInWork with evidence "name_test"'),
    ]);
    expect(lint(checklist({ kind: 'reference', body: 'Background.' })).warnings).toEqual([
      expect.stringContaining('answeredInWork on kind "reference"'),
    ]);
  });
});
