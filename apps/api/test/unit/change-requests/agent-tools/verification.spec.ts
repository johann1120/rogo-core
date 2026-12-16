// The verification tools (model-step-tools 5.7, 5.8): `spec_files` finds a source's specs under the
// repository's spec patterns with their test titles; `verification_facts` says what runs at the
// submit, in local verification and outside the developer, from the policy and the runner alone.

import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import type { SessionToolContext } from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import { verificationFactsOf } from '../../../../src/change-requests/core/verification/verification-facts.js';
import {
  specFilesTool,
  verificationFactsTool,
} from '../../../../src/change-requests/features/agent-tools/verification.js';
import {
  DEFAULT_SPEC_PATTERNS,
  specStemOf,
  specsForSource,
} from '../../../../src/shared/core/domain/spec-patterns.js';

const CTX = {} as SessionToolContext;

const FILES = new Map<string, string>([
  ['src/billing/invoice.ts', 'export const x = 1;\n'],
  [
    'src/billing/invoice.spec.ts',
    "describe('invoice', () => {\n  it('raises one', () => {});\n});\n",
  ],
  ['test/integration/invoice.int.spec.ts', "it('is stored', () => {});\n"],
  ['src/billing/other.spec.ts', "it('other', () => {});\n"],
]);

describe('specsForSource', () => {
  it('a source: specs sharing its stem, beside it first', () => {
    expect(specsForSource('src/billing/invoice.ts', FILES.keys(), DEFAULT_SPEC_PATTERNS)).toEqual([
      'src/billing/invoice.spec.ts',
      'test/integration/invoice.int.spec.ts',
    ]);
    expect(specStemOf('a/b.process.spec.ts')).toBe('b');
  });

  it('a spec is its own; a spec the patterns do not call one is not found', () => {
    expect(
      specsForSource('src/billing/invoice.spec.ts', FILES.keys(), DEFAULT_SPEC_PATTERNS),
    ).toEqual(['src/billing/invoice.spec.ts']);
    expect(specsForSource('src/billing/invoice.ts', FILES.keys(), ['test/**/*.spec.ts'])).toEqual([
      'test/integration/invoice.int.spec.ts',
    ]);
  });
});

describe('spec_files', () => {
  it('lists each spec with its test titles and lines', async () => {
    const answer = (await bindEntry(specFilesTool, {
      specPatterns: () => Promise.resolve(DEFAULT_SPEC_PATTERNS),
      listWorking: () => Promise.resolve([...FILES.keys()]),
      readWorking: (path: string) => Promise.resolve(FILES.get(path) ?? null),
      responseLimit: responseLimitOf(20_000),
    }).handler({ path: 'src/billing/invoice.ts' }, CTX)) as Record<string, unknown>;
    expect(answer).toMatchObject({
      path: 'src/billing/invoice.ts',
      isSpec: false,
      specs: [
        {
          path: 'src/billing/invoice.spec.ts',
          tests: [{ title: 'raises one', line: 2 }],
          suites: [expect.objectContaining({ title: 'invoice' })],
        },
        { path: 'test/integration/invoice.int.spec.ts', tests: [{ title: 'is stored', line: 1 }] },
      ],
    });
  });
});

describe('verification_facts', () => {
  const SETTINGS = {
    verification: {
      scripts: { 'browser-smoke': { command: 'pnpm e2e:smoke' } },
      requiredScripts: ['browser-smoke'],
    },
  };

  it('the submit’s commands, the required scripts, and what runs outside the developer', async () => {
    const asked: unknown[] = [];
    const facts = await verificationFactsOf({
      settings: () => Promise.resolve(SETTINGS),
      quickCommands: (options) => {
        asked.push(options.excludeCommands);
        return Promise.resolve({
          packageManager: 'pnpm',
          commands: ['pnpm run lint', 'pnpm run test'],
        });
      },
      requiredFacts: () =>
        Promise.resolve([
          { name: 'browser-smoke', command: 'pnpm e2e:smoke', aliases: ['e2e:smoke'] },
        ]),
    });
    // The submit's completion check excludes the required script: it runs on a managed lease.
    expect(asked).toEqual([['pnpm e2e:smoke']]);
    expect(facts.atSubmit).toEqual({
      packageManager: 'pnpm',
      commands: ['pnpm run lint', 'pnpm run test'],
      skipped: null,
    });
    expect(facts.inLocalVerification.requiredScripts).toEqual([
      { name: 'browser-smoke', command: 'pnpm e2e:smoke', aliases: ['e2e:smoke'] },
    ]);
    expect(facts.outsideDeveloper).toEqual(expect.arrayContaining(['e2e:smoke', 'check:all']));
    expect(facts.error).toBeUndefined();
  });

  it('a run the runner would skip says so; the tool pages the answer', async () => {
    const answer = (await bindEntry(verificationFactsTool, {
      verificationFacts: () =>
        verificationFactsOf({
          settings: () => Promise.resolve({}),
          quickCommands: () => Promise.resolve(null),
          requiredFacts: () => Promise.resolve([]),
        }),
      responseLimit: responseLimitOf(20_000),
    }).handler({}, CTX)) as { atSubmit: { skipped: string | null }; outsideDeveloper: string[] };
    expect(answer.atSubmit.skipped).toMatch(/no repository check would run/u);
    expect(answer.outsideDeveloper).toEqual(['check:all']);
  });
});
