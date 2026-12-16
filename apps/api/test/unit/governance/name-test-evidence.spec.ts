// `name_test` evidence (in-session-doer-validation 1.5): a `path — name` locator, or a bare name
// searched in the test files under the document's `paths`, names a test declaration (`it(` /
// `test(`, any members) of exactly that title. A `describe(` names a suite and never counts; a
// `.each` table, a template substitution or an expression is a title the code cannot read, and is
// not checked. A test that is not there is refused only where the work's code exists (Q3: the
// developer, a code review); at design and plan it is not written yet, and not checked.

import type { DocumentConformance, UpstreamConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type { AttestationGateContext } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  attestationContextFor,
  attestationFindings,
  renderAttestationFinding,
  stampAttestationVerification,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import type { DocumentConformanceGateContext } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  documentConformanceFindings,
  documentConformanceReason,
  stampDocumentVerification,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import type { EvidenceContents } from '../../../src/governance/core/obligation-ledger/evidence-checks.js';
import {
  checkNamedTest,
  TEST_TITLES_SHOWN,
  testDeclarationsOf,
  testFilesIn,
} from '../../../src/governance/core/obligation-ledger/evidence-checks.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import type { SourceEntry } from '../../../src/shared/core/domain/citation/index.js';
import { DEFAULT_SPEC_PATTERNS } from '../../../src/shared/core/domain/spec-patterns.js';
import { isTestFile } from '../../../src/shared/core/domain/test-files.js';

const SPEC = [
  "import { describe, it, test } from 'vitest';",
  '',
  "describe('the queue', () => {",
  "  it('keeps the order', () => {});",
  '  it.only("drops a duplicate", () => {});',
  String.raw`  test.concurrent.skip('retries \'twice\'', async () => {});`,
  '  it(`waits for the lease`, () => {});',
  "  describe('when empty', () => {",
  "    test('returns nothing', () => {});",
  '  });',
  '});',
  '',
].join('\n');

const TABLE_SPEC = [
  "describe('the parser', () => {",
  "  it.each([['a'], ['b']])('parses %s', (value) => {});",
  "  it('reads a header', () => {});",
  '});',
  '',
].join('\n');

const QUEUE = 'src/feature/queue.spec.ts';
const PARSER = 'src/feature/parser.test.ts';

function ctxOf(overrides: Partial<EvidenceContents> = {}): EvidenceContents {
  return {
    contents: new Map([
      [QUEUE, SPEC],
      [PARSER, TABLE_SPEC],
    ]),
    ...overrides,
  };
}

// The locator is read by the citation reader (`parseLocator`, one-citation-reader-and-shared-
// helpers 4.1): the gate's answer, case by case, where the old `parseNamedTest` split it.
describe('the gate reads a `name_test` locator as the citation reader does', () => {
  const scoped = ctxOf({
    codeExists: true,
    workFiles: new Set([QUEUE, PARSER]),
    documentScopes: new Map([
      ['check.tested', { paths: ['src/feature/'], excludePaths: [PARSER] }],
    ]),
  });
  const named = (locator: string) => checkNamedTest(locator, scoped, 'check.tested');
  const missing = (locator: string) => {
    const check = named(locator);
    return check.outcome === 'failed' && check.failure.kind === 'test_missing'
      ? { name: check.failure.name, path: check.failure.path }
      : check;
  };

  it('`path — name` at any dash separator; a `:line` on the path names the file', () => {
    expect(named(`${QUEUE} — keeps the order`)).toEqual({ outcome: 'passed' });
    expect(named(`./${QUEUE}:12 – "keeps the order"`)).toEqual({ outcome: 'passed' });
    // D2g: an em dash with no spaces separates.
    expect(named(`${QUEUE}—keeps the order`)).toEqual({ outcome: 'passed' });
    expect(named(`${QUEUE} -- keeps the order`)).toEqual({ outcome: 'passed' });
    expect(missing(`${QUEUE} - keeps - the order`)).toEqual({
      name: 'keeps - the order',
      path: QUEUE,
    });
  });

  it('a bare name stays whole — a dash in it, quotes around it, a suite chain', () => {
    expect(named('keeps the order')).toEqual({ outcome: 'passed' });
    expect(named('`keeps the order`')).toEqual({ outcome: 'passed' });
    // D2h: a quoted name, and an `outer > title` one.
    expect(named('"keeps the order"')).toEqual({ outcome: 'passed' });
    expect(named('the queue > keeps the order')).toEqual({ outcome: 'passed' });
    expect(missing('rejects — when sent twice')).toEqual({
      name: 'rejects — when sent twice',
      path: null,
    });
    expect(named('   ')).toEqual({ outcome: 'not_checked', reason: 'kind_unchecked' });
  });
});

describe('testDeclarationsOf — what a file declares', () => {
  it('tests with any members; describe names a suite, not a test', () => {
    expect(testDeclarationsOf(SPEC)).toEqual({
      tests: [
        'keeps the order',
        'drops a duplicate',
        "retries 'twice'",
        'waits for the lease',
        'returns nothing',
      ],
      suites: ['the queue', 'when empty'],
      generated: 0,
    });
  });

  it('a .each table, a template substitution and an expression are generated titles', () => {
    const source = [
      "it.each([1, 2])('adds %i', () => {});",
      `test(\`adds \${String(1)}\`, () => {});`,
      "it('adds ' + name, () => {});",
      'it(TITLE, () => {});',
      "test.for([1])('adds %i', () => {});",
      "it('stays', () => {});",
    ].join('\n');
    expect(testDeclarationsOf(source)).toEqual({ tests: ['stays'], suites: [], generated: 5 });
  });

  it('a name that is not called, or a member call of something else, declares nothing', () => {
    const source =
      "import { test } from 'vitest';\nconst ok = /x/.test('y');\nexpect(test).toBeDefined();";
    expect(testDeclarationsOf(source)).toEqual({ tests: [], suites: [], generated: 0 });
  });
});

describe('checkNamedTest', () => {
  it('a match: the named file declares a test of exactly that title (whitespace aside)', () => {
    expect(checkNamedTest(`${QUEUE} — keeps the order`, ctxOf())).toEqual({ outcome: 'passed' });
    expect(checkNamedTest(`${QUEUE} — keeps   the order`, ctxOf())).toEqual({
      outcome: 'passed',
    });
    // A suite path to it, every suite one the file declares.
    expect(checkNamedTest(`${QUEUE} — the queue > when empty > returns nothing`, ctxOf())).toEqual({
      outcome: 'passed',
    });
  });

  it('a suite-only name is no test: not written yet before the code, refused once it exists', () => {
    expect(checkNamedTest(`${QUEUE} — the queue`, ctxOf())).toEqual({
      outcome: 'not_checked',
      reason: 'test_not_written',
    });
    const refused = checkNamedTest(`${QUEUE} — the queue`, ctxOf({ codeExists: true }));
    expect(refused).toMatchObject({
      outcome: 'failed',
      failure: {
        kind: 'test_missing',
        name: 'the queue',
        path: QUEUE,
        fileAbsent: false,
        titleCount: 5,
      },
    });
  });

  it('a parameterised title is not checked — named with %s, or in a file with a table', () => {
    expect(checkNamedTest(`${PARSER} — parses %s`, ctxOf({ codeExists: true }))).toEqual({
      outcome: 'not_checked',
      reason: 'title_generated',
    });
    // `parses a` may be a row of the table: the code cannot tell, so it does not refuse.
    expect(checkNamedTest(`${PARSER} — parses a`, ctxOf({ codeExists: true }))).toEqual({
      outcome: 'not_checked',
      reason: 'title_generated',
    });
    expect(checkNamedTest(`${PARSER} — reads a header`, ctxOf({ codeExists: true }))).toEqual({
      outcome: 'passed',
    });
  });

  it('missing at design is not checked; missing at the code stage is refused', () => {
    const design = checkNamedTest(`${QUEUE} — rejects an empty payload`, ctxOf());
    expect(design).toEqual({ outcome: 'not_checked', reason: 'test_not_written' });
    const code = checkNamedTest(`${QUEUE} — rejects an empty payload`, ctxOf({ codeExists: true }));
    expect(code.outcome).toBe('failed');
  });

  // The file's existence is the citation reader's (`lookup`): its read at submit, or the
  // worktree's listing — the work's file list names where a bare name is searched, not what exists.
  it('a named file that is not in the work: refused at the code stage, read absent or unlisted', () => {
    const work = new Set([QUEUE, PARSER]);
    const gone = 'src/feature/gone.spec.ts';
    expect(
      checkNamedTest(`${gone} — keeps the order`, {
        ...ctxOf({ codeExists: true }),
        contents: new Map<string, SourceEntry | string>([
          [QUEUE, SPEC],
          [gone, { kind: 'unread', why: 'absent' }],
        ]),
        workFiles: work,
      }),
    ).toMatchObject({ outcome: 'failed', failure: { fileAbsent: true, path: gone } });
    expect(
      checkNamedTest(`${gone} — keeps the order`, {
        ...ctxOf({ codeExists: true }),
        listing: { entries: new Map([[QUEUE, 'file']]), unwalked: new Set() },
      }),
    ).toMatchObject({ outcome: 'failed', failure: { fileAbsent: true, path: gone } });
    // No listing: an unread file is not evidence it is gone.
    expect(
      checkNamedTest(`${gone} — keeps the order`, {
        ...ctxOf({ codeExists: true }),
        workFiles: work,
      }),
    ).toEqual({ outcome: 'not_checked', reason: 'not_listed' });
    // A read that failed is not checked either.
    expect(
      checkNamedTest(`${QUEUE} — keeps the order`, {
        contents: new Map([[QUEUE, null]]),
        codeExists: true,
        workFiles: work,
      }),
    ).toEqual({ outcome: 'not_checked', reason: 'read_failed' });
  });

  it('a bare name is searched in the test files under the document’s paths', () => {
    const work = new Set([QUEUE, 'src/feature/queue.ts', 'src/other/x.spec.ts']);
    const scoped = {
      ...ctxOf({ codeExists: true }),
      workFiles: work,
      documentScopes: new Map([['rule.feature-tested', { paths: ['src/feature'] }]]),
    };
    expect(checkNamedTest('drops a duplicate', scoped, 'rule.feature-tested')).toEqual({
      outcome: 'passed',
    });
    expect(checkNamedTest('drops a triplicate', scoped, 'rule.feature-tested')).toMatchObject({
      outcome: 'failed',
      failure: { path: null, searched: [QUEUE], searchedCount: 1 },
    });
    // Nowhere to search: no listing, a document without paths, no test file under them.
    expect(checkNamedTest('drops a duplicate', ctxOf({ codeExists: true }), 'rule.x')).toEqual({
      outcome: 'not_checked',
      reason: 'not_listed',
    });
    expect(
      checkNamedTest(
        'drops a duplicate',
        { ...scoped, documentScopes: new Map([['rule.x', { paths: [] }]]) },
        'rule.x',
      ),
    ).toEqual({ outcome: 'not_checked', reason: 'no_test_files' });
    expect(
      checkNamedTest(
        'drops a duplicate',
        {
          ...scoped,
          documentScopes: new Map([
            ['rule.x', { paths: ['src/other'], excludePaths: ['src/other'] }],
          ]),
        },
        'rule.x',
      ),
    ).toEqual({ outcome: 'not_checked', reason: 'no_test_files' });
  });

  it('what a test file is, and which are under a document’s paths', () => {
    const patterns = DEFAULT_SPEC_PATTERNS;
    expect(isTestFile('src/a.spec.ts', patterns)).toBe(true);
    expect(isTestFile('src/a.test.mjs', patterns)).toBe(true);
    expect(isTestFile('test/unit/a.ts', patterns)).toBe(true);
    expect(isTestFile('src/__tests__/a.jsx', patterns)).toBe(true);
    expect(isTestFile('src/a.ts', patterns)).toBe(false);
    expect(isTestFile('test/fixtures/a.json', patterns)).toBe(false);
    expect(
      testFilesIn({ paths: ['./src/feature/'] }, [
        'src/feature/b.spec.ts',
        'src/featured/c.spec.ts',
      ]),
    ).toEqual(['src/feature/b.spec.ts']);
    // One classification (7.1): an `*.e2e.*` script and a Python, Go or Ruby test are searched too.
    expect(
      testFilesIn({ paths: ['e2e', 'app'] }, [
        'e2e/login.e2e.ts',
        'app/foo_test.go',
        'app/test_foo.py',
        'app/foo_spec.rb',
        'app/foo.py',
      ]),
    ).toEqual(['app/foo_spec.rb', 'app/foo_test.go', 'app/test_foo.py', 'e2e/login.e2e.ts']);
  });

  it('the titles a refusal re-emits are bounded', () => {
    const many = Array.from({ length: 30 }, (_, index) => `it('case ${String(index)}', () => {});`);
    const check = checkNamedTest('src/many.spec.ts — case 99', {
      contents: new Map([['src/many.spec.ts', many.join('\n')]]),
      codeExists: true,
    });
    expect(check).toMatchObject({ outcome: 'failed', failure: { titleCount: 30 } });
    if (check.outcome !== 'failed' || check.failure.kind !== 'test_missing') throw new Error('x');
    expect(check.failure.titles).toHaveLength(TEST_TITLES_SHOWN);
  });
});

// ── the doer's gate ──────────────────────────────────────────────────────────

function entry(overrides: Partial<DocumentProfileEntry>): DocumentProfileEntry {
  const id = overrides.id ?? 'rule.feature-tested';
  return {
    id,
    title: 'A feature change names its test',
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['testing'],
    activities: { coder: 'Name the test.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: ['src/feature'],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'name_test',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: '## Statement\n\nA change names its test.',
    bodySections: [],
    statement: 'A change names its test.',
    digest: documentDigest(id, 'A change names its test.', 'blocking', 'must'),
    matchedBy: ['developer'],
    ...overrides,
  };
}

function profileOf(...entries: DocumentProfileEntry[]): DocumentProfile {
  return { schemaVersion: 1, profileDigest: 'p', warnings: [], entries };
}

const TESTED = entry({});

function gateCtx(
  overrides: Partial<DocumentConformanceGateContext> = {},
): DocumentConformanceGateContext {
  return {
    profile: profileOf(TESTED),
    pathExists: () => true,
    acceptedDecisionIds: [],
    contents: new Map([[QUEUE, SPEC]]),
    ...overrides,
  };
}

const row = (locator: string): DocumentConformance => ({
  documentId: 'rule.feature-tested',
  status: 'holds',
  locator,
});

describe('the conformance rule on a named test', () => {
  it('at the code stage a missing test refuses the holds, naming the obligation and the tests there', () => {
    const findings = documentConformanceFindings(
      [row(`${QUEUE} — rejects an empty payload`)],
      gateCtx({ codeExists: true, workFiles: new Set([QUEUE]) }),
    );
    expect(findings).toEqual([
      expect.objectContaining({
        rule: 'name_test_missing',
        items: [
          expect.objectContaining({
            id: 'rule.feature-tested#1',
            name: 'rejects an empty payload',
            path: QUEUE,
          }),
        ],
      }),
    ]);
    const reason =
      documentConformanceReason(
        [row(`${QUEUE} — rejects an empty payload`)],
        gateCtx({ codeExists: true }),
      ) ?? '';
    expect(reason).toContain('rule.feature-tested#1 names the test "rejects an empty payload"');
    expect(reason).toContain('"keeps the order", "drops a duplicate"');
    expect(reason).toContain('then re-submit');
  });

  it('at design and plan the same answer is accepted, not checked', () => {
    const answered = [row(`${QUEUE} — rejects an empty payload`)];
    expect(documentConformanceFindings(answered, gateCtx())).toEqual([]);
    expect(stampDocumentVerification(answered, gateCtx())[0]?.verified).toBe('not_checked');
  });

  it('a found test stamps the answer checked; a bare name is searched in the document’s paths', () => {
    const found = [row('keeps the order')];
    const ctx = gateCtx({ codeExists: true, workFiles: new Set([QUEUE, 'src/feature/queue.ts']) });
    expect(documentConformanceFindings(found, ctx)).toEqual([]);
    expect(stampDocumentVerification(found, ctx)[0]?.verified).toBe('checked');
  });
});

// ── a test in a language with no title reader (one-citation-reader 7.1) ─────

// A Python, Go and Ruby test file is a test file (`isTestFile`), and the title reader reads JS/TS
// only (`hasTitleReader`): a test it names is not checked — never refused for a title the code
// cannot read, with the code there or not.
const PYTHON = 'src/feature/test_orders.py';
const GO = 'src/feature/orders_test.go';
const RUBY = 'src/feature/orders_spec.rb';
const OTHER_LANGUAGE_TESTS = new Map([
  [PYTHON, 'def test_rejects_an_empty_order():\n    assert reject([]) is None\n'],
  [GO, 'func TestRejectsAnEmptyOrder(t *testing.T) {\n}\n'],
  [RUBY, "describe Orders do\n  it 'rejects an empty order' do\n  end\nend\n"],
]);

// The code stage's gate, holding the JS/TS spec and the other-language tests' bytes.
function otherLanguageCtx(overrides: Partial<EvidenceContents> = {}): EvidenceContents {
  return {
    contents: new Map<string, SourceEntry | string>([[QUEUE, SPEC], ...OTHER_LANGUAGE_TESTS]),
    codeExists: true,
    ...overrides,
  };
}

// The same, searching a bare name in `files` under `src/feature`.
function scopedOtherLanguageCtx(files: readonly string[]): EvidenceContents {
  return otherLanguageCtx({
    workFiles: new Set(files),
    documentScopes: new Map([['rule.x', { paths: ['src/feature'] }]]),
  });
}

describe('a named test in a Python, Go or Ruby file is not checked', () => {
  const ctx = otherLanguageCtx;

  it.each([
    [PYTHON, 'test_rejects_an_empty_order'],
    [PYTHON, 'test_never_written'],
    [GO, 'TestRejectsAnEmptyOrder'],
    [RUBY, 'Orders rejects an empty order'],
  ])('%s — %s: not_checked, not test_missing', (path, name) => {
    expect(checkNamedTest(`${path} — ${name}`, ctx())).toEqual({
      outcome: 'not_checked',
      reason: 'no_title_reader',
    });
    expect(checkNamedTest(`${path} — ${name}`, ctx({ codeExists: false }))).toEqual({
      outcome: 'not_checked',
      reason: 'no_title_reader',
    });
  });

  it('a test file that is not there is still the doer’s; a file that is no test declares none', () => {
    const gone = 'src/feature/test_gone.py';
    expect(
      checkNamedTest(`${gone} — test_x`, {
        ...ctx(),
        contents: new Map<string, SourceEntry | string>([
          [gone, { kind: 'unread', why: 'absent' }],
        ]),
      }),
    ).toMatchObject({ outcome: 'failed', failure: { kind: 'test_missing', fileAbsent: true } });
    expect(
      checkNamedTest('src/feature/orders.py — test_x', {
        ...ctx(),
        contents: new Map([['src/feature/orders.py', 'def place(): pass\n']]),
      }),
    ).toMatchObject({ outcome: 'failed', failure: { kind: 'test_missing', fileAbsent: false } });
  });

  it('a bare name found in no JS/TS test, with a test of another language in scope', () => {
    const scoped = scopedOtherLanguageCtx;
    // Only Python, Go and Ruby tests in scope: none can be read.
    expect(
      checkNamedTest('test_rejects_an_empty_order', scoped([PYTHON, GO, RUBY]), 'rule.x'),
    ).toEqual({ outcome: 'not_checked', reason: 'no_title_reader' });
    // A JS/TS test beside them: a name it declares passes; one it does not is not checked.
    const mixed = scoped([QUEUE, PYTHON]);
    expect(checkNamedTest('keeps the order', mixed, 'rule.x')).toEqual({ outcome: 'passed' });
    expect(checkNamedTest('test_rejects_an_empty_order', mixed, 'rule.x')).toEqual({
      outcome: 'not_checked',
      reason: 'no_title_reader',
    });
    // JS/TS tests alone: still refused where the code exists.
    expect(checkNamedTest('test_rejects_an_empty_order', scoped([QUEUE]), 'rule.x')).toMatchObject({
      outcome: 'failed',
      failure: { kind: 'test_missing', searched: [QUEUE] },
    });
  });

  it('the conformance rule accepts the holds at the code stage, not checked', () => {
    const answered = [row(`${PYTHON} — test_rejects_an_empty_order`)];
    const ctxAt = gateCtx({
      codeExists: true,
      contents: new Map<string, SourceEntry | string>(OTHER_LANGUAGE_TESTS),
    });
    expect(documentConformanceFindings(answered, ctxAt)).toEqual([]);
    expect(stampDocumentVerification(answered, ctxAt)[0]?.verified).toBe('not_checked');
  });
});

// ── the reviewer's gate (code review) ───────────────────────────────────────

function confirm(locator: string): UpstreamConformance {
  return {
    documentId: 'rule.feature-tested',
    obligationId: 'rule.feature-tested#1',
    activityType: 'developer',
    assessment: 'confirmed',
    reason: 'The test covers it.',
    locator,
  };
}

describe('the attestation rule on a named test', () => {
  const ledger = obligationLedgerFor([TESTED]);
  const producerRow = {
    documentId: 'rule.feature-tested',
    status: 'holds' as const,
    locator: `${QUEUE} — keeps the order`,
    severity: 'blocking',
    evidence: 'name_test',
  };
  const base: AttestationGateContext = {
    ...attestationContextFor(
      {
        developer: {
          documentConformance: [producerRow],
          obligationLedger: ledger,
        },
      },
      profileOf(TESTED),
      () => true,
    ),
    contents: new Map([[QUEUE, SPEC]]),
  };

  it('carries each delivered document’s scope, for a bare name', () => {
    expect(base.documentScopes?.get('rule.feature-tested')).toEqual({
      paths: ['src/feature'],
      excludePaths: [],
    });
  });

  it('where the code exists, a confirm naming a test that is not there is refused', () => {
    const findings = attestationFindings(
      [confirm(`${QUEUE} — keeps the queue`)],
      { ...base, codeExists: true },
      true,
      true,
    );
    const missing = findings.find((finding) => finding.rule === 'attestation_locator_test_missing');
    expect(missing).toBeDefined();
    if (missing === undefined) return;
    expect(renderAttestationFinding(missing)).toContain(
      'developer:rule.feature-tested#1 names the test "keeps the queue"',
    );
  });

  it('before the code, the same confirm is not refused; a found test is checked either way', () => {
    expect(
      attestationFindings([confirm(`${QUEUE} — keeps the queue`)], base, true, true).map(
        (finding) => finding.rule,
      ),
    ).not.toContain('attestation_locator_test_missing');
    expect(
      stampAttestationVerification([confirm(`${QUEUE} — keeps the order`)], {
        ...base,
        codeExists: true,
      })[0]?.verified,
    ).toBe('checked');
    expect(
      stampAttestationVerification([confirm(`${QUEUE} — keeps the queue`)], base)[0]?.verified,
    ).toBe('not_checked');
  });
});
