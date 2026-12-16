// The checks a step asks Rogo to run (model-step-tools 6.1, 6.3, 6.4): a request resolved in code
// to what the runner runs — a file checked before it becomes one argv element, never a command
// string — the run's result as data, the sandbox, and whether a red is the base's.

import { describe, expect, it } from 'vitest';
import { ToolCallRefusedError } from '../../../../src/agent-execution/core/ports/session-tools.js';
import { resolveVerificationCommands } from '../../../../src/change-requests/core/domain/verification-policy.js';
import type { BrowserReadiness } from '../../../../src/change-requests/core/ports/BrowserProvisioner.port.js';
import {
  baseChecksOf,
  checkEnvironmentOf,
} from '../../../../src/change-requests/core/verification/check-environment.js';
import {
  checkResultsOf,
  failingTestsOf,
  formatFailures,
} from '../../../../src/change-requests/core/verification/check-failures.js';
import {
  type CheckRequest,
  checkFilePath,
  gateStagesOf,
  resolveCheckRequest,
} from '../../../../src/change-requests/core/verification/check-requests.js';
import { checkCallWaitMs } from '../../../../src/change-requests/core/verification/check-runs.js';
import { stubCheckSources } from '../../../_helpers/run-tools.js';

const FILES = new Set(['src/a.ts', 'src/a.spec.ts', '--x', 'src/b.spec.ts']);
const DIRS = new Set(['apps/api']);

const MANIFESTS = new Map([
  [
    'package.json',
    JSON.stringify({ scripts: { pretypecheck: 'tsc -b', typecheck: 'tsc', test: 'vitest' } }),
  ],
  ['apps/api/package.json', JSON.stringify({ scripts: { 'type-check': 'tsc' } })],
]);

function kindOf(rel: string): 'file' | 'dir' | null {
  if (FILES.has(rel)) return 'file';
  return DIRS.has(rel) ? 'dir' : null;
}

const sources = stubCheckSources({
  pathKind: (rel) => Promise.resolve(kindOf(rel)),
  readWorking: (rel) => Promise.resolve(MANIFESTS.get(rel) ?? null),
  gateStages: () =>
    Promise.resolve(
      new Map([
        ['lint', 'scripts/lint.sh'],
        ['test:api', 'pnpm --filter @rogo/api test'],
      ]),
    ),
});

async function resolve(request: CheckRequest, over = sources) {
  return await resolveCheckRequest(request, over);
}

describe('run_check — a file is checked before it reaches the runner', () => {
  it.each([
    ['a command after a `;`', 'src/a.ts; rm -rf /'],
    ['a command substitution', '$(touch pwned)'],
    ['a backtick', '`id`'],
    ['an option', '--x'],
    ['a parent folder', '../outside.ts'],
    ['a parent folder inside the path', 'src/../../etc/passwd'],
    ['an absolute path', '/etc/passwd'],
    ['a pipe', 'src/a.ts | cat'],
    ['a file that is not there', 'src/missing.ts'],
  ])('refuses %s', async (_label, raw) => {
    await expect(checkFilePath(raw, sources.pathKind)).rejects.toBeInstanceOf(ToolCallRefusedError);
    await expect(resolve({ check: 'lint', files: [raw] })).rejects.toBeInstanceOf(
      ToolCallRefusedError,
    );
  });

  it('normalises a path and passes each file as its own argument', async () => {
    expect(await checkFilePath('./src//a.ts', sources.pathKind)).toBe('src/a.ts');
    const lint = await resolve({ check: 'lint', files: ['./src/a.ts', 'src/a.ts'] });
    expect(lint.options.invocations).toEqual([
      { name: 'lint', script: 'lint', args: ['src/a.ts'] },
    ]);
    // As argv: one element per file, after `--` for npm; never one string.
    const npm = resolveVerificationCommands('npm', lint.options, { lint: 'eslint .' });
    expect(npm.commands).toEqual([
      { name: 'lint', file: 'npm', args: ['run', 'lint', '--', 'src/a.ts'] },
    ]);
    const pnpm = resolveVerificationCommands('pnpm', lint.options, { lint: 'eslint .' });
    expect(pnpm.commands[0]?.args).toEqual(['run', 'lint', 'src/a.ts']);
  });

  it('a spec must be one the repository’s spec patterns admit', async () => {
    await expect(resolve({ check: 'spec', files: ['src/a.ts'] })).rejects.toThrow(
      /src\/a\.ts is not a spec by this repository's spec patterns \(\*\*\/\*\.spec\.ts\)/,
    );
    await expect(resolve({ check: 'spec' })).rejects.toThrow(/spec files you name/);
    const spec = await resolve({ check: 'spec', files: ['src/a.spec.ts', 'src/b.spec.ts'] });
    expect(spec).toMatchObject({
      label: 'spec src/a.spec.ts src/b.spec.ts',
      full: false,
      options: {
        install: false,
        invocations: [{ name: 'spec', script: 'test', args: ['src/a.spec.ts', 'src/b.spec.ts'] }],
      },
    });
  });

  it('the verification setting’s file command runs the files, the files after it as argv', async () => {
    const configured = stubCheckSources({
      ...sources,
      settings: () =>
        Promise.resolve({ verification: { fileCommands: { spec: 'pnpm exec vitest run' } } }),
    });
    const spec = await resolve({ check: 'spec', files: ['src/a.spec.ts'] }, configured);
    expect(resolveVerificationCommands('pnpm', spec.options, {}).commands).toEqual([
      { name: 'spec', file: 'pnpm', args: ['exec', 'vitest', 'run', 'src/a.spec.ts'] },
    ]);
  });

  it('`files` is refused on a check that takes none', async () => {
    await expect(resolve({ check: 'test', files: ['src/a.ts'] })).rejects.toThrow(
      /`files` is for `lint` and `spec`/,
    );
  });
});

describe('run_check — the kinds', () => {
  it('typecheck runs the preparation first; one package by its folder, with its own script', async () => {
    const whole = await resolve({ check: 'typecheck' });
    expect(whole.options.invocations).toEqual([
      { name: 'prepare', script: 'pretypecheck' },
      { name: 'typecheck', script: 'typecheck' },
    ]);
    const one = await resolve({ check: 'typecheck', package: 'apps/api' });
    expect(one.label).toBe('typecheck apps/api');
    expect(one.options.invocations?.at(-1)).toEqual({
      name: 'typecheck',
      script: 'type-check',
      dir: 'apps/api',
    });
    expect(
      resolveVerificationCommands(
        'pnpm',
        { invocations: [one.options.invocations?.at(-1) ?? { name: 'x' }] },
        {},
      ).commands[0],
    ).toEqual({
      name: 'typecheck',
      file: 'pnpm',
      args: ['--dir', 'apps/api', 'run', 'type-check'],
    });
    await expect(resolve({ check: 'typecheck', package: '../other' })).rejects.toThrow(
      /not a package folder/,
    );
    await expect(resolve({ check: 'typecheck', package: 'apps/web' })).rejects.toThrow(
      /not a folder/,
    );
  });

  it('prepare: the setting’s commands, else the pretypecheck script, else refused', async () => {
    const configured = stubCheckSources({
      ...sources,
      settings: () => Promise.resolve({ verification: { prepare: ['pnpm db:generate'] } }),
    });
    expect((await resolve({ check: 'prepare' }, configured)).options.invocations).toEqual([
      { name: 'prepare', command: 'pnpm db:generate' },
    ]);
    expect((await resolve({ check: 'prepare' })).options.invocations).toEqual([
      { name: 'prepare', script: 'pretypecheck' },
    ]);
    await expect(resolve({ check: 'prepare' }, stubCheckSources())).rejects.toThrow(
      /names no preparation/,
    );
  });

  it('stage: a gate stage by name, read from the base; an unknown one lists the stages', async () => {
    expect((await resolve({ check: 'stage', stage: 'lint' })).options.invocations).toEqual([
      { name: 'lint', command: 'scripts/lint.sh' },
    ]);
    await expect(resolve({ check: 'stage', stage: 'deploy' })).rejects.toThrow(
      '"deploy" is not a gate stage: one of lint, test:api.',
    );
    await expect(resolve({ check: 'stage', stage: 'lint' }, stubCheckSources())).rejects.toThrow(
      /no gate stages/,
    );
    expect(gateStagesOf('{"stages":{"a":{"run":"x y"},"b":{}}}')).toEqual(new Map([['a', 'x y']]));
    expect(gateStagesOf('not json')).toBeNull();
  });

  it('completion: the submit’s own profile, the one kind kept for reuse', async () => {
    const configured = stubCheckSources({
      settings: () => Promise.resolve({ verification: { commands: ['pnpm lint'] } }),
    });
    const completion = await resolve({ check: 'completion' }, configured);
    expect(completion).toMatchObject({ full: true, options: { commands: ['pnpm lint'] } });
    expect(completion.options).not.toHaveProperty('install');
  });

  it('an unknown kind lists the kinds', async () => {
    await expect(resolve({ check: 'diff' as never })).rejects.toThrow(
      '"diff" is not a check: one of completion, typecheck, prepare, lint, test, spec, stage.',
    );
  });

  it('one call waits under the host’s own bound on a tool call', () => {
    expect(checkCallWaitMs()).toBe(45_000);
    expect(checkCallWaitMs(60_000)).toBe(45_000);
    expect(checkCallWaitMs(30_000)).toBe(20_000);
  });
});

describe('check_results — the run as data', () => {
  it('each command by what happened to it, escapes stripped and failing tests named', () => {
    const results = checkResultsOf({
      packageManager: 'pnpm',
      checks: [
        { name: 'lint', command: 'pnpm run lint', exitCode: 0, ok: true, outputTail: 'ok' },
        {
          name: 'test',
          command: 'pnpm run test',
          exitCode: 1,
          ok: false,
          outputTail:
            '\u001B[31m FAIL  src/a.spec.ts > adds\u001B[39m\n × subtracts\nnot ok 3 - divides',
        },
        {
          name: 'e2e',
          command: 'pnpm run e2e',
          exitCode: -1,
          ok: false,
          outputTail: '',
          timedOut: true,
        },
        {
          name: 'docs',
          command: 'pnpm run docs',
          exitCode: -1,
          ok: false,
          outputTail: 'not run',
          notRun: 'not run: package.json has no "docs" script',
        },
        {
          name: 'install',
          command: 'pnpm install',
          exitCode: 1,
          ok: false,
          outputTail: 'E401',
          environmentFailure: 'the install could not authenticate',
        },
      ],
    });
    expect(results.failing).toEqual(['test']);
    expect(results.timedOut).toEqual(['e2e']);
    expect(results.notRun).toEqual(['docs']);
    expect(results.environment).toEqual(['install']);
    const test = results.commands.find((command) => command.name === 'test');
    expect(test).toMatchObject({
      status: 'failed',
      exitCode: 1,
      failingTests: ['src/a.spec.ts > adds', 'subtracts', 'divides'],
    });
    expect(test?.output).not.toContain('\u001B');
    expect(results.commands.find((command) => command.name === 'e2e')).toMatchObject({
      status: 'timed_out',
      exitCode: null,
    });
    expect(failingTestsOf('  1) a mocha test\n')).toEqual(['a mocha test']);
  });

  it('local_verification’s failure text has its escapes stripped too', () => {
    expect(
      formatFailures([
        {
          name: 'lint',
          command: 'pnpm run lint',
          exitCode: 1,
          ok: false,
          outputTail: '\u001B[1mbad\u001B[0m',
        },
      ]),
    ).toBe('$ pnpm run lint (exit 1)\nbad');
  });
});

describe('base_checks — whether a red is the base’s', () => {
  const fact = {
    baseSha: 'b'.repeat(40),
    outcome: 'red' as const,
    red: [{ name: 'lint', command: 'pnpm run lint', exitCode: 1, output: 'base lint' }],
    reason: null,
    ran: ['lint', 'typecheck'],
    durationMs: 10,
    at: '2026-11-14T10:00:00.000Z',
    checks: [
      { name: 'lint', state: 'failed' as const, reason: 'x' },
      { name: 'typecheck', state: 'passed' as const, reason: null },
    ],
  };
  const last = {
    check: 'completion',
    result: {
      packageManager: 'pnpm',
      checks: [
        { name: 'lint', command: 'pnpm run lint', exitCode: 1, ok: false, outputTail: 'x' },
        {
          name: 'typecheck',
          command: 'pnpm run typecheck',
          exitCode: 2,
          ok: false,
          outputTail: 'y',
        },
        { name: 'test', command: 'pnpm run test', exitCode: 1, ok: false, outputTail: 'z' },
      ],
    },
  };

  it('names each failing command red on the base, passed there, or never checked there', () => {
    const answer = baseChecksOf(fact, fact.baseSha, last);
    expect(answer).toMatchObject({ state: 'red', red: fact.red });
    expect(answer.lastRun?.failing.map((entry) => [entry.name, entry.onBase])).toEqual([
      ['lint', 'red'],
      ['typecheck', 'passed'],
      ['test', 'not_checked'],
    ]);
  });

  it('a fact for another base is not this base’s', () => {
    expect(baseChecksOf(fact, 'c'.repeat(40), last)).toMatchObject({
      state: 'other_base',
      recordedFor: fact.baseSha,
      red: [],
    });
    expect(baseChecksOf(undefined, null)).toMatchObject({ state: 'not_run' });
  });
});

// _plans/browser-provisioner-service.md 3.1: the browser as the provisioner reads it.
const sandboxWith = (browser: BrowserReadiness) => () =>
  Promise.resolve({
    platform: 'linux-x64',
    node: 'v24.0.0',
    packageManager: 'pnpm',
    lockfile: true,
    nodeModules: { present: true, installedFor: ['linux-x64'], matches: true },
    tools: { pnpm: true },
    services: { docker: true, managedVerification: true },
    browser,
  });

describe('check_environment — what the sandbox has', () => {
  it('reports node_modules installed for another platform, and what the repository offers', async () => {
    const env = await checkEnvironmentOf({
      report: () =>
        Promise.resolve({
          platform: 'linux-x64',
          node: 'v24.0.0',
          packageManager: 'pnpm',
          lockfile: true,
          nodeModules: { present: true, installedFor: ['darwin-arm64'], matches: false },
          tools: { pnpm: true, docker: false },
          services: { docker: false, managedVerification: true },
        }),
      sources,
      callWaitMs: 45_000,
    });
    expect(env.offered).toMatchObject({
      stages: ['lint', 'test:api'],
      prepare: 'pretypecheck script',
    });
    expect(env.limits.callWaitMs).toBe(45_000);
    expect(env.notes.join('\n')).toMatch(
      /installed for darwin-arm64, not this sandbox's linux-x64/,
    );
    expect(env.notes.join('\n')).toMatch(/No Docker here/);
    expect(
      (await checkEnvironmentOf({ report: undefined, sources, callWaitMs: 1 })).sandbox,
    ).toBeNull();
  });

  it('reports a missing browser as Rogo’s environment, with its revision and root', async () => {
    const env = await checkEnvironmentOf({
      report: sandboxWith({
        state: 'missing',
        root: '/ms-playwright',
        playwright: '/w/node_modules/@playwright/test',
        revision: '1200',
      }),
      sources,
      callWaitMs: 1,
    });
    expect(env.sandbox?.browser).toMatchObject({ state: 'missing', revision: '1200' });
    const notes = env.notes.join('\n');
    expect(notes).toMatch(/revision 1200\) is not in \/ms-playwright yet: Rogo installs it/);
    expect(notes).toMatch(/never a task to ask a person for/);
  });

  it('a ready or unneeded browser adds no note', async () => {
    for (const browser of [
      { state: 'not_needed' },
      { state: 'ready', root: '/ms-playwright', playwright: '/w', revision: '1200' },
    ] as const) {
      const env = await checkEnvironmentOf({
        report: sandboxWith(browser),
        sources,
        callWaitMs: 1,
      });
      expect(env.sandbox?.browser?.state).toBe(browser.state);
      expect(env.notes.join('\n')).not.toMatch(/Playwright browser/);
    }
  });
});
