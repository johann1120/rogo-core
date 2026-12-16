// One answer to "is this a test file" (_plans/one-citation-reader-and-shared-helpers.md, 7.1), over
// every convention it reads — the spec patterns, a script under a test folder, Python, Go and Ruby —
// and the separate answer to "can a test's title be read out of it".

import { describe, expect, it } from 'vitest';

import { DEFAULT_SPEC_PATTERNS } from './spec-patterns.js';
import { hasTitleReader, isTestFile } from './test-files.js';

const isTest = (path: string): boolean => isTestFile(path, DEFAULT_SPEC_PATTERNS);

describe('isTestFile', () => {
  it.each([
    // The default spec patterns: `*.spec.*`, `*.test.*`, `*.e2e.*`, every script extension.
    'src/a.spec.ts',
    'src/a.spec.tsx',
    'src/a.spec.mts',
    'src/a.spec.cts',
    'src/a.spec.js',
    'src/a.spec.jsx',
    'src/a.spec.mjs',
    'src/a.spec.cjs',
    'src/a.test.ts',
    'web/a.test.tsx',
    'e2e/login.e2e.ts',
    'apps/api/test/e2e/flow.e2e.spec.ts',
    'apps/api/test/integration/store.int.spec.ts',
    // What a spec manifest names beside the e2e specs (scripts/e2e-stack.sh): sim and web unit.
    'apps/api/test/sim/redo-gate.sim.spec.ts',
    'apps/web/src/shared/components/ui/Pill.spec.tsx',
    'apps/web/app/settings/page.spec.tsx',
    'apps/web/test/test-kit/stub-api.spec.ts',
    'apps/web/src/layout/page-height.browser.spec.tsx',
    'a.spec.ts',
    // A script under a test folder.
    'test/helpers/run.ts',
    'apps/api/tests/unit/a.js',
    'src/__tests__/a.jsx',
    // Python, Go, Ruby.
    'app/foo_test.py',
    'tests/test_foo.py',
    'test_foo.py',
    'pkg/foo_test.go',
    'lib/foo_test.rb',
    'spec/models/foo_spec.rb',
  ])('%s is a test file', (path) => {
    expect(isTest(path)).toBe(true);
  });

  it.each([
    'src/a.ts',
    'src/a.spec.md',
    'src/testing.ts',
    'src/tests-helper/x.ts',
    'src/spec.ts',
    'test/fixtures/a.json',
    'app/foo.py',
    'app/tests_foo.py',
    'pkg/foo.go',
    'lib/testing.rb',
    'src/Foo.java',
    'README.md',
  ])('%s is not', (path) => {
    expect(isTest(path)).toBe(false);
  });

  it('reads the path as a repo path', () => {
    expect(isTest('./src/a.spec.ts')).toBe(true);
    expect(isTest(String.raw`src\a.spec.ts`)).toBe(true);
    expect(isTest('./test/helpers/run.ts')).toBe(true);
  });

  it("follows the repository's own spec patterns for JS/TS; the other conventions stand", () => {
    const patterns = ['apps/**/*.check.ts'];
    expect(isTestFile('apps/api/a.check.ts', patterns)).toBe(true);
    expect(isTestFile('lib/a.check.ts', patterns)).toBe(false);
    expect(isTestFile('src/a.spec.ts', patterns)).toBe(false);
    expect(isTestFile('test/helpers/run.ts', patterns)).toBe(true);
    expect(isTestFile('tests/test_foo.py', patterns)).toBe(true);
    expect(isTestFile('pkg/foo_test.go', patterns)).toBe(true);
  });
});

describe('hasTitleReader', () => {
  it('reads JS/TS only: a Python, Go or Ruby test is a test file with no title reader', () => {
    for (const path of ['src/a.spec.ts', 'e2e/login.e2e.ts', 'test/x.mjs', 'src/a.test.cjs']) {
      expect(isTest(path)).toBe(true);
      expect(hasTitleReader(path)).toBe(true);
    }
    for (const path of ['tests/test_foo.py', 'pkg/foo_test.go', 'spec/foo_spec.rb']) {
      expect(isTest(path)).toBe(true);
      expect(hasTitleReader(path)).toBe(false);
    }
  });
});
