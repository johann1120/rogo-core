// The phase rules' file predicates (_plans/mvp-rework/06-phase-rules.md, D3): what counts as a
// test and what counts as code a test is owed for. A test is the shared classifier's
// (`shared/core/domain/test-files.ts` `isTestFile`, one-citation-reader-and-shared-helpers 7.1);
// which of those files a title can be read out of is `hasTitleReader`'s — a separate answer, so a
// Python, Go or Ruby test counts as a test here and its named tests stay not checked by the ledger.

import { describe, expect, it } from 'vitest';

import { isPhaseCodeFile } from '../../../src/change-requests/core/activities/release-plan/phase-files.js';
import { DEFAULT_SPEC_PATTERNS } from '../../../src/shared/core/domain/spec-patterns.js';
import { hasTitleReader, isTestFile } from '../../../src/shared/core/domain/test-files.js';

describe('a phase test', () => {
  it.each([
    'src/a.spec.ts',
    'src/a.test.tsx',
    'web/a.spec.mjs',
    'e2e/login.e2e.ts',
    'test/helpers/run.ts',
    'pkg/foo_test.go',
    'app/foo_test.py',
    'tests/test_foo.py',
    'test_foo.py',
    'spec/models/foo_spec.rb',
    'lib/foo_test.rb',
  ])('%s is a phase test', (path) => {
    expect(isTestFile(path, DEFAULT_SPEC_PATTERNS)).toBe(true);
    expect(isPhaseCodeFile(path, DEFAULT_SPEC_PATTERNS)).toBe(false);
  });

  it.each([
    'src/foo.ts',
    'README.md',
    'app/foo.py',
    'pkg/foo.go',
    'lib/testing.rb',
  ])('%s is not', (path) => {
    expect(isTestFile(path, DEFAULT_SPEC_PATTERNS)).toBe(false);
  });

  it('is one classification; a title is read only where a title reader exists', () => {
    for (const path of ['src/a.spec.ts', 'test/x.js', '__tests__/y.tsx', 'e2e/login.e2e.ts']) {
      expect(isTestFile(path, DEFAULT_SPEC_PATTERNS)).toBe(true);
      expect(hasTitleReader(path)).toBe(true);
    }
    for (const path of ['pkg/foo_test.go', 'tests/test_foo.py', 'spec/foo_spec.rb']) {
      expect(isTestFile(path, DEFAULT_SPEC_PATTERNS)).toBe(true);
      expect(hasTitleReader(path)).toBe(false);
    }
  });

  it("follows the repository's own spec patterns", () => {
    const patterns = ['**/*.check.ts'];
    expect(isTestFile('src/a.check.ts', patterns)).toBe(true);
    expect(isPhaseCodeFile('src/a.check.ts', patterns)).toBe(false);
    expect(isTestFile('src/a.spec.ts', patterns)).toBe(false);
    expect(isPhaseCodeFile('src/a.spec.ts', patterns)).toBe(true);
  });
});

describe('isPhaseCodeFile', () => {
  it.each([
    'src/foo.ts',
    'src/Foo.tsx',
    'lib/a.mjs',
    'app/foo.py',
    'pkg/foo.go',
    'lib/foo.rb',
  ])('%s is code', (path) => {
    expect(isPhaseCodeFile(path, DEFAULT_SPEC_PATTERNS)).toBe(true);
  });

  it.each([
    'src/foo.spec.ts',
    'src/foo.e2e.ts',
    'pkg/foo_test.go',
    'vitest.config.ts',
    'apps/web/next.config.mjs',
    'src/types/foo.d.ts',
    'src/Foo.java',
    'README.md',
    'prisma/schema.prisma',
    'db/001.sql',
    'config/app.yaml',
  ])('%s is not', (path) => {
    expect(isPhaseCodeFile(path, DEFAULT_SPEC_PATTERNS)).toBe(false);
  });
});
