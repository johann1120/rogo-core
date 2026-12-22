import { describe, expect, it } from 'vitest';

import type {
  VerificationCheck,
  VerificationEvidence,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  checkResultsOf,
  formatFailures,
  testFileOf,
} from '../../../src/change-requests/core/verification/check-failures.js';
import { formatPasses } from '../../../src/change-requests/infrastructure/agents/system/verify.js';

const BASE = 'd734e29'.padEnd(40, '0');
const TEST = 'src/SimulatorScreen.test.tsx > simulator > shows the screen';
const failed = (evidence?: VerificationEvidence): VerificationCheck => ({
  name: 'check',
  command: 'npm run check',
  ok: false,
  exitCode: 1,
  outputTail: ` FAIL  ${TEST}`,
  failingTests: [TEST],
  ...(evidence !== undefined && { evidence }),
});
const again = failed();

describe('what a failed check’s report says of its attribution', () => {
  it('the developer’s failed text names the change, the base or the missing evidence under the command', () => {
    const candidate = formatFailures([
      failed({ repeat: again, base: { state: 'passed', baseSha: BASE, source: 'run' } }),
    ]);
    expect(candidate.split('\n').slice(0, 2)).toEqual([
      '$ npm run check (exit 1)',
      `Attributed to this change: npm run check failed twice on this tree and passes on the base d734e29${'0'.repeat(5)}: ${TEST}`,
    ]);
    expect(
      formatFailures([
        failed({
          repeat: again,
          base: { state: 'red', baseSha: BASE, source: 'recorded', failingTests: [TEST] },
        }),
      ]),
    ).toContain('Attributed to the base: npm run check also fails on the base d734e29');
    expect(
      formatFailures([
        failed({ repeat: again, base: { state: 'unavailable', reason: 'the disk is full' } }),
      ]),
    ).toContain(
      'Attribution unknown: npm run check failed; attribution is not proved: the base could not be checked: the disk is full',
    );
  });

  it('a check with no evidence reads as it did before', () => {
    expect(formatFailures([failed()])).toBe(`$ npm run check (exit 1)\n FAIL  ${TEST}`);
    expect(checkResultsOf({ packageManager: 'npm', checks: [failed()] }).commands[0]).toEqual({
      name: 'check',
      command: 'npm run check',
      status: 'failed',
      exitCode: 1,
      output: ` FAIL  ${TEST}`,
      failingTests: [TEST],
    });
  });

  it('a lockfile mismatch is named the change’s without any evidence', () => {
    expect(
      formatFailures([
        {
          name: 'install',
          command: 'pnpm install',
          ok: false,
          exitCode: 1,
          outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE',
        },
      ]),
    ).toContain(
      'Attributed to this change: pnpm install found an inconsistent manifest and lockfile',
    );
  });

  it('the run as data carries each command’s attribution, what the base said and a first failure that passed again', () => {
    const results = checkResultsOf({
      packageManager: 'npm',
      checks: [
        failed({ repeat: again, base: { state: 'passed', baseSha: BASE, source: 'run' } }),
        {
          name: 'lint',
          command: 'npm run lint',
          ok: true,
          exitCode: 0,
          outputTail: '',
          flaky: { exitCode: 1, failingTests: [TEST] },
        },
      ],
    });
    expect(results.outcome).toBe('failed');
    expect(results.commands[0]).toMatchObject({
      status: 'failed',
      attribution: 'candidate',
      onBase: 'passed',
    });
    expect(results.commands[0]?.attributionReason).toContain('passes on the base');
    expect(results.commands[1]).toEqual({
      name: 'lint',
      command: 'npm run lint',
      status: 'passed',
      exitCode: 0,
      flaky: { exitCode: 1, failingTests: [TEST] },
    });
  });

  it('a passed report names a check that failed once and passed on its second run', () => {
    expect(
      formatPasses([
        {
          name: 'check',
          command: 'npm run check',
          ok: true,
          exitCode: 0,
          outputTail: '',
          flaky: { exitCode: 1, failingTests: [TEST] },
        },
      ]),
    ).toBe(
      '$ npm run check (exit 0)\n\n' +
        `Failed once (exit 1), then passed on this same tree: npm run check: ${TEST}. The second run is the result reported.`,
    );
  });
});

describe('the file a failing test’s name starts with', () => {
  it.each([
    ['src/a.test.tsx > suite > name', 'src/a.test.tsx'],
    ['|unit| apps/api/test/x.spec.ts > does', 'apps/api/test/x.spec.ts'],
    ['src/__tests__/b.test.js', 'src/__tests__/b.test.js'],
    ['test/c.spec.mts > a > b', 'test/c.spec.mts'],
    ['suite > name', null],
    ['adds two numbers', null],
    ['', null],
  ])('%s → %s', (name, file) => {
    expect(testFileOf(name)).toBe(file);
  });
});
