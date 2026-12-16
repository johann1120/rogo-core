// A document's own `check:` at the submit gate (in-session-doer-validation 3.1, 3.3), on the
// fixture `_rogo` documents (`test/fixtures/document-checks/_rogo/`): `path_exists` and
// `glob_absent` against the work's files at submit, matched like a `.gitignore` line; an
// allowlisted script by the result handed to the gate for the work as it is now. Only where the
// work's code exists; a failed check refuses a row that holds, a passed one stamps it checked,
// and what cannot be checked is not checked — never passed, never a denial.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledDocument, DocumentConformance } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { compileDocumentIndex } from '../../../src/governance/core/document-driven-governance/compile.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import type { DocumentConformanceGateContext } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  documentConformanceFindings,
  documentConformanceReason,
  stampDocumentVerification,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import type { DocumentScriptResult } from '../../../src/governance/core/obligation-ledger/document-checks.js';
import {
  CHECK_MATCHES_SHOWN,
  CHECK_OUTPUT_MAX_CHARS,
  checkDocument,
  patternMatcher,
} from '../../../src/governance/core/obligation-ledger/document-checks.js';

const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/document-checks',
);

let byId: Map<string, CompiledDocument>;

beforeAll(async () => {
  const index = await compileDocumentIndex(FIXTURE);
  expect(index.warnings).toEqual([]);
  byId = new Map(index.documents.map((document) => [document.id, document]));
});

function doc(id: string): CompiledDocument {
  const document = byId.get(id);
  if (document === undefined) throw new Error(`fixture has no ${id}`);
  return document;
}

const CLEAN = new Set(['CHANGELOG.md', 'src/feature/queue.ts', 'src/feature/queue.spec.ts']);

describe('the fixture declares one check per runner', () => {
  it('compiles each check as written', () => {
    expect(doc('rule.no-merge-leftovers').check).toEqual({
      runner: 'glob_absent',
      pattern: '*.orig',
    });
    expect(doc('rule.changelog-kept').check).toEqual({
      runner: 'path_exists',
      pattern: '/CHANGELOG.md',
    });
    expect(doc('rule.docs-build').check).toEqual({
      runner: 'allowlisted_script',
      script: 'docs-build',
    });
  });
});

describe('patternMatcher — a .gitignore line over the work’s files', () => {
  it('no slash: any depth; a leading slash: the root; a trailing slash: a directory', () => {
    expect(patternMatcher('*.orig')('src/deep/a.ts.orig')).toBe(true);
    expect(patternMatcher('/CHANGELOG.md')('CHANGELOG.md')).toBe(true);
    expect(patternMatcher('/CHANGELOG.md')('docs/CHANGELOG.md')).toBe(false);
    expect(patternMatcher('tmp/')('src/tmp/cache/a.json')).toBe(true);
    expect(patternMatcher('tmp/')('src/tmp.ts')).toBe(false);
    expect(patternMatcher('src/**/*.snap')('src/a/b/c.snap')).toBe(true);
  });
});

describe('path_exists — some file of the work matches', () => {
  it('passes when one does, fails when none does', () => {
    const changelog = doc('rule.changelog-kept');
    expect(checkDocument(changelog, { codeExists: true, workFiles: CLEAN })).toEqual({
      outcome: 'passed',
    });
    expect(
      checkDocument(changelog, { codeExists: true, workFiles: new Set(['docs/CHANGELOG.md']) }),
    ).toEqual({
      outcome: 'failed',
      failure: { runner: 'path_exists', pattern: '/CHANGELOG.md' },
    });
  });
});

describe('glob_absent — no file of the work matches', () => {
  it('passes on a clean work; fails naming the matches, bounded', () => {
    const leftovers = doc('rule.no-merge-leftovers');
    expect(checkDocument(leftovers, { codeExists: true, workFiles: CLEAN })).toEqual({
      outcome: 'passed',
    });
    const dirty = new Set([
      ...CLEAN,
      ...Array.from({ length: 12 }, (_, index) => `src/f${String(index).padStart(2, '0')}.ts.orig`),
    ]);
    const result = checkDocument(leftovers, { codeExists: true, workFiles: dirty });
    expect(result).toMatchObject({
      outcome: 'failed',
      failure: { runner: 'glob_absent', pattern: '*.orig', matchCount: 12 },
    });
    if (result.outcome !== 'failed' || result.failure.runner !== 'glob_absent') return;
    expect(result.failure.matches).toHaveLength(CHECK_MATCHES_SHOWN);
    expect(result.failure.matches[0]).toBe('src/f00.ts.orig');
  });
});

describe('where a check is not checked', () => {
  it('before the code exists (design, plan) — whatever the work holds', () => {
    expect(
      checkDocument(doc('rule.no-merge-leftovers'), { workFiles: new Set(['a.orig']) }),
    ).toEqual({ outcome: 'not_checked', reason: 'before_code' });
  });

  it('without the work’s listing', () => {
    expect(checkDocument(doc('rule.changelog-kept'), { codeExists: true })).toEqual({
      outcome: 'not_checked',
      reason: 'not_listed',
    });
    expect(
      checkDocument(doc('rule.changelog-kept'), { codeExists: true, workFiles: null }),
    ).toEqual({ outcome: 'not_checked', reason: 'not_listed' });
  });

  it('a document without a check', () => {
    expect(
      checkDocument(doc('rule.feature-tested'), { codeExists: true, workFiles: CLEAN }),
    ).toEqual({ outcome: 'not_checked', reason: 'no_check' });
  });
});

function script(): CompiledDocument {
  return doc('rule.docs-build');
}

function handed(result: DocumentScriptResult): ReadonlyMap<string, DocumentScriptResult> {
  return new Map([['rule.docs-build', result]]);
}

function profileOf(...ids: string[]): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'p',
    warnings: [],
    entries: ids.map((id) => ({ ...doc(id), matchedBy: ['developer'] })),
  };
}

describe('allowlisted_script — by the result handed to the gate', () => {
  it('only a result of the named command passes or fails it', () => {
    expect(
      checkDocument(script(), {
        codeExists: true,
        documentScripts: handed({ script: 'docs-build', outcome: 'passed', exitCode: 0 }),
      }),
    ).toEqual({ outcome: 'passed' });
    const long = 'x'.repeat(CHECK_OUTPUT_MAX_CHARS + 500);
    const failed = checkDocument(script(), {
      codeExists: true,
      documentScripts: handed({
        script: 'docs-build',
        outcome: 'failed',
        command: 'pnpm docs:build',
        exitCode: 2,
        output: long,
      }),
    });
    expect(failed).toMatchObject({
      outcome: 'failed',
      failure: { runner: 'allowlisted_script', command: 'pnpm docs:build', exitCode: 2 },
    });
    if (failed.outcome !== 'failed' || failed.failure.runner !== 'allowlisted_script') return;
    // Its tail, the leading `…` counted inside the cap.
    expect(failed.failure.output.length).toBe(CHECK_OUTPUT_MAX_CHARS);
  });

  it('no result on this work, another script’s, or one not checked is not checked', () => {
    expect(checkDocument(script(), { codeExists: true })).toEqual({
      outcome: 'not_checked',
      reason: 'not_run',
    });
    expect(
      checkDocument(script(), {
        codeExists: true,
        documentScripts: handed({ script: 'lint-docs', outcome: 'failed' }),
      }),
    ).toEqual({ outcome: 'not_checked', reason: 'not_run' });
    expect(
      checkDocument(script(), {
        codeExists: true,
        documentScripts: handed({
          script: 'docs-build',
          outcome: 'not_checked',
          reason: 'timeout',
        }),
      }),
    ).toEqual({ outcome: 'not_checked', reason: 'script_not_checked', detail: 'timeout' });
  });
});

// ── through the conformance rule ────────────────────────────────────────────

function ctx(overrides: Partial<DocumentConformanceGateContext>): DocumentConformanceGateContext {
  return {
    profile: profileOf('rule.no-merge-leftovers', 'rule.changelog-kept'),
    pathExists: () => true,
    acceptedDecisionIds: [],
    ...overrides,
  };
}

describe('the conformance rule on a document’s check', () => {
  const rows: DocumentConformance[] = [
    { documentId: 'rule.no-merge-leftovers', status: 'holds' },
    { documentId: 'rule.changelog-kept', status: 'holds' },
  ];

  it('a failed check refuses the holds, naming the document, its obligation and the matches', () => {
    const work = new Set(['src/a.ts.orig']);
    expect(documentConformanceFindings(rows, ctx({ codeExists: true, workFiles: work }))).toEqual([
      {
        rule: 'document_check_failed',
        documents: [
          {
            documentId: 'rule.no-merge-leftovers',
            obligationIds: ['rule.no-merge-leftovers#1'],
            runner: 'glob_absent',
            pattern: '*.orig',
            matches: ['src/a.ts.orig'],
            matchCount: 1,
          },
          {
            documentId: 'rule.changelog-kept',
            obligationIds: ['rule.changelog-kept#1'],
            runner: 'path_exists',
            pattern: '/CHANGELOG.md',
          },
        ],
      },
    ]);
    const reason =
      documentConformanceReason(rows, ctx({ codeExists: true, workFiles: work })) ?? '';
    expect(reason).toContain(
      'rule.no-merge-leftovers (rule.no-merge-leftovers#1): its check asks that no file match `*.orig`, and 1 file of the work do: src/a.ts.orig.',
    );
    expect(reason).toContain('then re-submit');
  });

  it('a row that does not apply is not held to it; a passed check stamps the row checked', () => {
    const notApplicable: DocumentConformance[] = [
      { documentId: 'rule.no-merge-leftovers', status: 'not_applicable', reason: 'no merge' },
    ];
    expect(
      documentConformanceFindings(
        notApplicable,
        ctx({ codeExists: true, workFiles: new Set(['a.orig']) }),
      ).map((finding) => finding.rule),
    ).not.toContain('document_check_failed');
    const stamped = stampDocumentVerification(rows, ctx({ codeExists: true, workFiles: CLEAN }));
    expect(stamped.map((row) => row.verified)).toEqual(['checked', 'checked']);
    // Before the code: nothing is checked, nothing refused.
    expect(documentConformanceFindings(rows, ctx({ workFiles: new Set(['a.orig']) }))).toEqual([]);
    expect(
      stampDocumentVerification(rows, ctx({ workFiles: CLEAN })).map((row) => row.verified),
    ).toEqual(['not_checked', 'not_checked']);
  });
});
