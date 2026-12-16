/* eslint-disable security/detect-non-literal-fs-filename -- temp folders this spec creates */
// The obligation ledger's gate on the citation reader (_plans/one-citation-reader-and-shared-helpers.md,
// 4.1, 4.2, 4.4): each Inventory disagreement the gate side closes, as the gate now answers it.
// The reader's own answer to the same inputs is `test/unit/shared/citation/d-rows.spec.ts`; this is
// the conformance and attestation rules saying the same thing — `documentConformanceFindings` and
// `attestationFindings` over what the gate holds (the files the submit writes, the bytes read at
// submit, the worktree's listing), and `judgedGateContext` where the answer depends on what the
// gate reads.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { DocumentConformance, Obligation, UpstreamConformance } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { SubmitGateContract } from '../../../src/change-requests/core/structured-contract/index.js';
import { judgedGateContext } from '../../../src/change-requests/core/structured-contract/index.js';
import { MAX_CITED_FILES } from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type { AttestationGateContext } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { attestationFindings } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import type { CitableFile } from '../../../src/governance/core/obligation-ledger/citable.js';
import type {
  DocumentConformanceFinding,
  DocumentConformanceGateContext,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  documentConformanceFindings,
  renderDocumentConformanceFinding,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import type { LedgerGateFields } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  ledgerContextOf,
  obligationLedgerRule,
} from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { Listing, SourceEntry } from '../../../src/shared/core/domain/citation/index.js';

// ── the tree the gate holds ──────────────────────────────────────────────────

const DISK: Readonly<Record<string, string>> = {
  'README.md': '# Readme\n\n## Install\n\nRun it.\n',
  'src/a.ts': 'export function handle(input: string): string {\n  return input.trim();\n}\n\n',
  'src/feature/index.ts': 'export const feature = 1;\n',
  'docs/arch.md': '# Architecture\n\n## Layers\n\nThree layers.\n',
  'docs/x.md': '# X\r\n\r\n## Install\r\n\r\nRun it.\r\n',
  'docs/ru.md': '# Документ\n\n## Сроки\n\nДва дня.\n\n## Риски\n\nНет.\n',
  'docs/twice.md': '# Twice\n\n## Notes\n\nOne.\n\n## Other\n\n### Notes\n\nTwo.\n',
  'lines.txt': 'a\nb\n',
};

// The worktree's typed listing, as `snapshotWorktree` takes it at submit.
function listingOf(files: Iterable<string>): Listing {
  const entries = new Map<string, 'file' | 'directory'>();
  for (const file of files) {
    entries.set(file, 'file');
    const segments = file.split('/');
    for (let length = 1; length < segments.length; length += 1) {
      entries.set(segments.slice(0, length).join('/'), 'directory');
    }
  }
  return { entries, unwalked: new Set() };
}

const LISTING = listingOf(Object.keys(DISK));
// Every file on disk, read at submit.
const READ = new Map<string, SourceEntry>(
  Object.entries(DISK).map(([file, content]) => [file, { kind: 'file', content }]),
);

const DOCS = '_rogo/change-requests/CR-9-gate';
const DESIGN = `${DOCS}/design/design.md`;
const DESIGN_CONTENT = [
  '# Design — CR-9',
  '',
  '## Approach',
  '',
  'Write once.',
  '',
  '### Side effects',
  '',
  'Writes the invoice.',
  '',
  '## Сроки',
  '',
  'Два дня.',
  '',
].join('\n');
const PLAN = `${DOCS}/plan.yaml`;
const PLAN_CONTENT = [
  'phases:',
  '  - id: P1',
  '    title: First',
  '    steps:',
  '      - id: S5',
  '        what: The step.',
  '',
].join('\n');

// ── one document, one obligation ─────────────────────────────────────────────

const DOC = 'rule.cited';

function entry(): DocumentProfileEntry {
  return {
    id: DOC,
    title: 'A cited rule',
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: [],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/${DOC}.md`,
    body: '## Statement\n\nThe thing holds.',
    bodySections: [],
    statement: 'The thing holds.',
    digest: documentDigest(DOC, 'The thing holds.', 'blocking', 'must'),
    matchedBy: ['solution_architect'],
  };
}

const PROFILE: DocumentProfile = {
  schemaVersion: 1,
  profileDigest: 'abcd1234abcd1234',
  warnings: [],
  entries: [entry()],
};

function obligation(over: Partial<Obligation> = {}): Obligation {
  return {
    id: `${DOC}#1`,
    documentId: DOC,
    n: 1,
    text: 'The thing holds.',
    level: 'must',
    evidence: 'cite_file',
    digest: '00000000',
    ...over,
  };
}

function gateContext(
  over: Partial<DocumentConformanceGateContext> = {},
  one: Obligation = obligation(),
): DocumentConformanceGateContext {
  return {
    profile: PROFILE,
    ledger: { digest: '0000000000000000', obligations: [one] },
    pathExists: (relPath) => LISTING.entries.has(relPath),
    listing: LISTING,
    contents: READ,
    acceptedDecisionIds: [],
    ...over,
  };
}

function answer(locator: string): DocumentConformance[] {
  return [{ documentId: DOC, status: 'holds', items: [{ n: 1, status: 'holds', locator }] }];
}

// The gate's findings on one citation.
function findingsOf(
  locator: string,
  over: Partial<DocumentConformanceGateContext> = {},
  one?: Obligation,
): DocumentConformanceFinding[] {
  return documentConformanceFindings(answer(locator), gateContext(over, one));
}

function rulesOf(
  locator: string,
  over: Partial<DocumentConformanceGateContext> = {},
  one?: Obligation,
): string[] {
  return findingsOf(locator, over, one).map((finding) => finding.rule);
}

const WRITTEN: CitableFile[] = [
  { path: DESIGN, content: DESIGN_CONTENT },
  { path: PLAN, content: PLAN_CONTENT },
];

// ── the doer's citations ─────────────────────────────────────────────────────

describe('D1 — a plan step is cited by its id path; the bare step id is not a section', () => {
  it('reads `plan.yaml#P1.S5` off the plan file the submit renders, and refuses `#S5`', () => {
    const written = { written: WRITTEN };
    expect(rulesOf(`${PLAN}#P1.S5`, written)).toEqual([]);
    expect(rulesOf(`${PLAN}#P1`, written)).toEqual([]);
    expect(rulesOf(`${PLAN}#S5`, written)).toEqual(['citation_section_missing']);
  });

  it('a plan whose render failed names its ids, never a bare one (4.4)', () => {
    const fallback = { written: [{ path: PLAN, sections: ['P1', 'P1.S5'] }] };
    expect(rulesOf(`${PLAN}#P1.S5`, fallback)).toEqual([]);
    expect(rulesOf(`${PLAN}#S5`, fallback)).toEqual(['citation_section_missing']);
  });
});

describe('D2a, D2b, D3, D12 — a section of a file on disk is read off its bytes', () => {
  it('D2a: a section the file on disk does not have is refused, naming the ones it has', () => {
    expect(rulesOf('docs/arch.md#Layers')).toEqual([]);
    expect(findingsOf('docs/arch.md#Missing')).toEqual([
      {
        rule: 'citation_section_missing',
        items: [{ id: `${DOC}#1`, locator: 'docs/arch.md#Missing', sections: ['Layers'] }],
      },
    ]);
  });

  it('D2b: a CRLF file reads its headings like any other', () => {
    expect(rulesOf('docs/x.md#Install')).toEqual([]);
    expect(rulesOf('docs/x.md#Missing')).toEqual(['citation_section_missing']);
  });

  it('D3: the `#` title names the document, not a section of it — on disk and in the work', () => {
    expect(rulesOf('docs/arch.md#Architecture')).toEqual(['citation_section_missing']);
    expect(rulesOf(`${DESIGN}#Design — CR-9`, { written: WRITTEN })).toEqual([
      'citation_section_missing',
    ]);
    expect(rulesOf(`${DESIGN}#Side effects`, { written: WRITTEN })).toEqual([]);
  });

  it('D12: a non-Latin heading matches itself only, not every non-Latin heading', () => {
    expect(rulesOf('docs/ru.md#Риски')).toEqual([]);
    expect(rulesOf(`${DESIGN}#Сроки`, { written: WRITTEN })).toEqual([]);
    expect(rulesOf(`${DESIGN}#Риски`, { written: WRITTEN })).toEqual(['citation_section_missing']);
  });

  it('a heading two sections share is refused, each named with its line (decision 3)', () => {
    const [finding] = findingsOf('docs/twice.md#Notes');
    expect(finding).toEqual({
      rule: 'citation_section_missing',
      items: [
        {
          id: `${DOC}#1`,
          locator: 'docs/twice.md#Notes',
          sections: ['Notes', 'Notes'],
          ambiguous: [
            { name: 'Notes', line: 3 },
            { name: 'Notes', line: 9 },
          ],
        },
      ],
    });
    expect(finding === undefined ? '' : renderDocumentConformanceFinding(finding)).toContain(
      '"Notes" at line 3, "Notes" at line 9',
    );
    // The chain names one of them.
    expect(rulesOf('docs/twice.md#Other > Notes')).toEqual([]);
  });

  it('a section the gate holds no bytes for is not checked', () => {
    expect(rulesOf('docs/arch.md#Missing', { contents: new Map() })).toEqual([]);
  });
});

describe('D4, D19 — a line is one the file has, by the one line splitter', () => {
  it('D4: `path:3` on "a\\nb\\n" is past the end — a trailing newline starts no line', () => {
    expect(findingsOf('lines.txt:3')).toEqual([
      {
        rule: 'citation_line_out_of_range',
        items: [{ id: `${DOC}#1`, locator: 'lines.txt:3', line: 3, lineCount: 2 }],
      },
    ]);
    expect(rulesOf('lines.txt:2')).toEqual([]);
  });

  it('D19: `path:L12` and `path#L12` are lines, checked as `path:12` is', () => {
    expect(rulesOf('src/a.ts:L12')).toEqual(['citation_line_out_of_range']);
    expect(rulesOf('src/a.ts#L12')).toEqual(['citation_line_out_of_range']);
    expect(rulesOf('src/a.ts:L2')).toEqual([]);
    expect(rulesOf('src/a.ts#L2')).toEqual([]);
  });
});

describe('D5, D7–D9 — the path is the reader’s, whatever follows it or however it is spelled', () => {
  it('D5: a dash’s text after a `cite_file` path is a hint, never part of the path', () => {
    expect(rulesOf('src/a.ts — the handler')).toEqual([]);
  });

  it('D7, D8: `\\` separators and a doubled `/` name the same file', () => {
    expect(rulesOf(String.raw`src\a.ts`)).toEqual([]);
    expect(rulesOf(String.raw`src\a.ts:2`)).toEqual([]);
    expect(rulesOf('src//a.ts')).toEqual([]);
  });

  it('D9: a directory with a trailing `/` is there', () => {
    expect(rulesOf('src/')).toEqual([]);
    expect(rulesOf('src/feature/')).toEqual([]);
  });

  it('a path that is not there, or outside the repo, is still the doer’s miss', () => {
    expect(rulesOf('src/gone.ts')).toEqual(['obligation_citation_missing']);
    expect(rulesOf('/etc/passwd')).toEqual(['obligation_citation_missing']);
    expect(rulesOf('../outside.ts')).toEqual(['obligation_citation_missing']);
  });
});

describe('D20 — a section or an in-range line of the written work cites the work', () => {
  const inWork = obligation({ answeredInWork: true });

  it('a line of the design cites it; a line past its end, or a file it does not write, does not', () => {
    const written = { written: WRITTEN };
    expect(rulesOf(`${DESIGN}:5`, written, inWork)).toEqual([]);
    expect(rulesOf(`${DESIGN}#Approach`, written, inWork)).toEqual([]);
    expect(rulesOf(`${DESIGN}:400`, written, inWork)).toEqual([
      'obligation_not_cited_in_work',
      'citation_line_out_of_range',
    ]);
    expect(rulesOf(DESIGN, written, inWork)).toEqual(['obligation_not_cited_in_work']);
    expect(rulesOf('src/a.ts:2', written, inWork)).toEqual(['obligation_not_cited_in_work']);
  });

  it('the work it may cite is listed with the sections read off it', () => {
    const [finding] = findingsOf('src/a.ts:2', { written: WRITTEN }, inWork);
    expect(finding).toMatchObject({
      rule: 'obligation_not_cited_in_work',
      work: [
        { path: DESIGN, sections: ['Approach', 'Approach > Side effects', 'Сроки'] },
        { path: PLAN, sections: ['P1', 'P1.S5'] },
      ],
    });
  });
});

// ── the reviewer's citations (4.2) ───────────────────────────────────────────

// A reviewer confirming a producer's `cite_file` answer, both citing `locator`.
function attestation(locator: string): {
  rows: UpstreamConformance[];
  ctx: AttestationGateContext;
} {
  return {
    rows: [
      {
        documentId: DOC,
        activityType: 'solution_architect',
        assessment: 'confirmed',
        reason: 'it is there',
        locator,
      },
    ],
    ctx: {
      producers: [
        {
          activityType: 'solution_architect',
          rows: [
            {
              documentId: DOC,
              status: 'holds',
              locator,
              severity: 'blocking',
              evidence: 'cite_file',
            },
          ],
        },
      ],
      pathExists: (relPath) => LISTING.entries.has(relPath),
    },
  };
}

describe('D18 — attestation reads every path one way', () => {
  it('a producer cite spelled `src\\a.ts` is not stale where `src/a.ts` is there', () => {
    const { rows, ctx } = attestation(String.raw`src\a.ts`);
    expect(attestationFindings(rows, ctx, true)).toEqual([]);
  });

  it('a producer cite that is gone is stale, however it is spelled', () => {
    for (const locator of ['src/gone.ts', String.raw`src\gone.ts`, './src/gone.ts:3']) {
      const { rows, ctx } = attestation(locator);
      expect(attestationFindings(rows, ctx, true).map((finding) => finding.rule)).toEqual([
        'attestation_stale_locator',
      ]);
    }
  });

  it('the listing taken at submit answers before the snapshot predicate', () => {
    const { rows, ctx } = attestation('src/new.ts');
    expect(attestationFindings(rows, ctx, true).map((finding) => finding.rule)).toEqual([
      'attestation_stale_locator',
    ]);
    expect(attestationFindings(rows, { ...ctx, listing: listingOf(['src/new.ts']) }, true)).toEqual(
      [],
    );
  });
});

// ── what the gate reads at submit (decision 6, D6) ───────────────────────────

describe('judgedGateContext — the gate reads what its lookups need', () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'rogo-citation-gate-'));
    await mkdir(path.join(root, 'src'));
    await mkdir(path.join(root, 'many'));
    await writeFile(path.join(root, 'src', 'helper.ts'), 'export const one = 1;\n');
    await writeFile(path.join(root, 'docs.md'), '# Docs\n\n## Layers\n\nThree.\n');
    for (let index = 1; index <= MAX_CITED_FILES + 1; index += 1) {
      await writeFile(path.join(root, 'many', `f${String(index).padStart(2, '0')}.txt`), 'one\n');
    }
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const schema = z.object({ rows: z.array(z.unknown()) });
  type Payload = z.infer<typeof schema>;
  const doer: SubmitGateContract<Payload, LedgerGateFields> = {
    id: 'citation_gate_doer@1',
    submitTool: 'submit_citation_gate_doer',
    schema,
    gate: () => null,
    answersObligations: {
      answersOf: (payload) => payload.rows as DocumentConformance[],
      contextOf: ledgerContextOf,
    },
  };

  // The run's context: the snapshot taken before the run had none of these files.
  const before: LedgerGateFields = {
    documents: {
      profile: PROFILE,
      ledger: { digest: '0000000000000000', obligations: [obligation()] },
      pathExists: () => false,
      acceptedDecisionIds: [],
    },
  };

  async function judgedRules(locators: string[]): Promise<string[]> {
    const rows: DocumentConformance[] = [
      {
        documentId: DOC,
        status: 'holds',
        items: [
          {
            n: 1,
            status: 'holds',
            locator: locators[0] ?? '',
            ...(locators.length > 1 && { locators: locators.slice(1, 5) }),
          },
        ],
      },
    ];
    const judged = await judgedGateContext(doer, { rows }, before, root);
    return obligationLedgerRule({
      context: ledgerContextOf(judged),
      doer: { rows },
    }).map((finding) => finding.rule);
  }

  it('D6: a file the run created resolves, though the snapshot taken before the run predates it', async () => {
    expect(await judgedRules(['src/helper.ts'])).toEqual([]);
    expect(await judgedRules(['src/helper.ts:1'])).toEqual([]);
    expect(await judgedRules(['src/missing.ts'])).toEqual(['obligation_citation_missing']);
  });

  it('D2a: a section of a file on disk is read at submit and checked', async () => {
    expect(await judgedRules(['docs.md#Layers'])).toEqual([]);
    expect(await judgedRules(['docs.md#Missing'])).toEqual(['citation_section_missing']);
  });

  it('decision 6: a citation past the read cap is read too, and checked', async () => {
    const rows: DocumentConformance[] = Array.from({ length: MAX_CITED_FILES + 1 }, (_, index) => ({
      documentId: DOC,
      status: 'holds',
      items: [
        {
          n: 1,
          status: 'holds',
          locator: `many/f${String(index + 1).padStart(2, '0')}.txt:${index === MAX_CITED_FILES ? '5' : '1'}`,
        },
      ],
    }));
    const judged = await judgedGateContext(doer, { rows }, before, root);
    const findings = obligationLedgerRule({
      context: ledgerContextOf(judged),
      doer: { rows },
    });
    const last = `many/f${String(MAX_CITED_FILES + 1).padStart(2, '0')}.txt`;
    expect(findings).toContainEqual(
      expect.objectContaining({
        rule: 'citation_line_out_of_range',
        items: [expect.objectContaining({ locator: `${last}:5`, lineCount: 1 })],
      }),
    );
    expect(judged.documents?.contents?.get(last)).toEqual({ kind: 'file', content: 'one\n' });
  });
});
