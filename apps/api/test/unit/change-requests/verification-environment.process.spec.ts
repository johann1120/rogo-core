/* eslint-disable security/detect-non-literal-fs-filename -- Test-owned temporary git repositories. */
// Verification environment evidence from the real runner on real temporary repositories. The
// pure rules over a run's checks are verification-environment.spec.ts, in the gate.
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { verifyHandler } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { VerificationBaseline } from '../../../src/change-requests/infrastructure/git/verification-environment.js';
import { verificationProcess } from '../../../src/change-requests/infrastructure/git/verification-process.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';

let root: string;
let baseCommit: string;
const MISSING = 'rogo-verification-fixture-executable-does-not-exist';
const packageJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'module',
    workspaces: ['packages/*'],
    scripts: { lint: 'node lint.mjs' },
    ...over,
  });
async function put(relative: string, content: string): Promise<void> {
  const target = path.join(root, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}
async function baseline(): Promise<void> {
  const git = simpleGit(root);
  await git.add('.');
  await git.commit('verification fixture base');
  baseCommit = await git.revparse('HEAD');
}
function runner() {
  return new ChildProcessVerificationRunner(undefined, undefined, () =>
    Promise.resolve(baseCommit),
  );
}
async function verify(commands: string[]) {
  return runner().verify(root, { install: false, commands, changeRequestId: 'fixture-cr' });
}
async function handled(commands: string[]) {
  registerRepositoryService({
    findById: () => Promise.resolve({ settings: { verification: { install: false, commands } } }),
  } as never);
  return verifyHandler(
    {
      repositoryId: 'fixture-repo',
      changeRequestId: 'fixture-cr',
      worktreePath: root,
    } as AgentContext,
    runner(),
  );
}
async function workspaceFixture(
  consumer = "import { value } from '@fixture/shared'; console.log(value);",
): Promise<void> {
  await put(
    'packages/shared/package.json',
    JSON.stringify({ name: '@fixture/shared', type: 'module', exports: './dist/index.mjs' }),
  );
  await put('check.mjs', consumer);
  await mkdir(path.join(root, 'node_modules/@fixture'), { recursive: true });
  await symlink(
    path.join(root, 'packages/shared'),
    path.join(root, 'node_modules/@fixture/shared'),
    'dir',
  );
  await baseline();
}
const checkCommand = () => `${process.execPath} check.mjs`;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-env-evidence-'));
  const git = simpleGit(root);
  await git.init();
  await git.addConfig('user.email', 'fixture@example.test');
  await git.addConfig('user.name', 'Fixture');
  await put('.gitignore', 'node_modules/\n');
  await put('package.json', packageJson());
  await put('lint.mjs', "console.error('a real lint error'); process.exit(1);");
  await baseline();
});
afterEach(async () => {
  resetRepositoryService();
  await rm(root, { recursive: true, force: true });
});

describe('verification environment evidence from the real runner to the handler', () => {
  it('retains the actual spawn error code and message', async () => {
    const result = await verificationProcess(MISSING, [], {
      cwd: root,
      env: { PATH: process.env['PATH'] },
      timeoutMs: 1000,
    });
    expect(result.spawnError).toMatchObject({
      code: 'ENOENT',
      message: expect.stringContaining(MISSING),
    });
    expect(result.exitCode).not.toBe(0);
  });
  it('parks an unchanged configured executable that actually fails to spawn, with base provenance', async () => {
    const result = await verify([MISSING]);
    expect(result.checks[0]).toMatchObject({
      ok: false,
      spawnError: { code: 'ENOENT' },
      environmentEvidence: { kind: 'missing_executable', baseCommit },
    });
    expect(result.checks[0]?.outputTail).toContain(MISSING);
    const output = await handled([MISSING]);
    expect(output.status).toBe('blocked');
    expect(output.outputData).toMatchObject({ environmentFailure: true });
  });
  it('retains an unspawnable edited command without claiming immutable baseline evidence', async () => {
    await put('package.json', packageJson({ scripts: { lint: MISSING } }));
    const result = await handled([MISSING]);
    expect(result.status).toBe('blocked');
    expect(result.outputData).toMatchObject({
      verification: { outcome: 'unavailable', findings: [{ kind: 'not_run' }] },
    });
    expect(result.outputData).not.toHaveProperty('decision');
  });
  it('does not classify a mistyped script as an environment failure', async () => {
    const result = await runner().verify(root, { scripts: ['lnt'], install: false, baseCommit });
    expect(result.checks[0]).toMatchObject({
      ok: false,
      notRun: expect.stringContaining('no "lnt" script'),
    });
    expect(result.checks[0]).not.toHaveProperty('environmentFailure');
  });
  it('refuses environment classification when the base is unknown', async () => {
    const result = await new ChildProcessVerificationRunner().verify(root, {
      commands: [MISSING],
      install: false,
    });
    expect(result.checks[0]).toMatchObject({ ok: false, spawnError: { code: 'ENOENT' } });
    expect(result.checks[0]).not.toHaveProperty('environmentFailure');
  });
  it('recognizes a missing workspace export already imported at the base', async () => {
    await workspaceFixture();
    const output = await handled([checkCommand()]);
    expect(output.status).toBe('blocked');
    expect(output.outputData).toMatchObject({
      environmentFailure: true,
      checks: [
        expect.objectContaining({
          environmentEvidence: {
            kind: 'workspace_export',
            baseCommit,
            paths: ['packages/shared/dist/index.mjs'],
          },
        }),
      ],
    });
  });
  it('rejects a new throw when a pre-existing missing workspace import is dormant', async () => {
    const dormant = "if (process.env.LOAD_WORKSPACE === '1') await import('@fixture/shared');";
    await workspaceFixture(`${dormant}\nconsole.log('base succeeds');`);
    expect((await verify([checkCommand()])).checks[0]).toMatchObject({ ok: true });
    await put('check.mjs', `${dormant}\nthrow new Error('real work failure');`);
    const result = await verify([checkCommand()]);
    expect(result.checks[0]).toMatchObject({ ok: false });
    expect(result.checks[0]?.outputTail).toContain('Error: real work failure');
    expect(result.checks[0]).not.toHaveProperty('environmentFailure');
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('rejects another reported failure beside an actual pre-existing missing runtime export', async () => {
    await workspaceFixture("await import('@fixture/shared');");
    await put(
      'check.mjs',
      "console.error('Error: real work failure'); await import('@fixture/shared');",
    );
    const result = await verify([checkCommand()]);
    expect(result.checks[0]?.outputTail).toContain('ERR_MODULE_NOT_FOUND');
    expect(result.checks[0]?.outputTail).toContain('Error: real work failure');
    expect(result.checks[0]).not.toHaveProperty('environmentFailure');
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('rejects an actual missing package that does not match the base-proven workspace target', async () => {
    await workspaceFixture(
      "if (false) await import('@fixture/shared'); await import('@fixture/unrelated');",
    );
    const result = await verify([checkCommand()]);
    expect(result.checks[0]?.outputTail).toContain("Cannot find package '@fixture/unrelated'");
    expect(result.checks[0]).not.toHaveProperty('environmentFailure');
  });
  it('does not use a diagnostic from a different workspace installation with the same package name', async () => {
    await workspaceFixture();
    await mkdir(path.join(root, 'unrelated/shared'), { recursive: true });
    await put(
      'unrelated/shared/package.json',
      JSON.stringify({ name: '@fixture/shared', type: 'module', exports: './dist/index.mjs' }),
    );
    await rm(path.join(root, 'node_modules/@fixture/shared'));
    await symlink(
      path.join(root, 'unrelated/shared'),
      path.join(root, 'node_modules/@fixture/shared'),
      'dir',
    );
    const result = await verify([checkCommand()]);
    expect(result.checks[0]?.outputTail).toContain('ERR_MODULE_NOT_FOUND');
    expect(result.checks[0]).not.toHaveProperty('environmentFailure');
  });
  it('rejects a workspace export path the change broke', async () => {
    await workspaceFixture();
    await put(
      'packages/shared/package.json',
      JSON.stringify({ name: '@fixture/shared', type: 'module', exports: './dist/typo.mjs' }),
    );
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('rejects a workspace import the change added', async () => {
    await workspaceFixture("console.log('base had no workspace import');");
    await put('check.mjs', "import { value } from '@fixture/shared'; console.log(value);");
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('rejects a mistyped import introduced by the change', async () => {
    await workspaceFixture();
    await put('check.mjs', "import { value } from '@fixture/shared/missing'; console.log(value);");
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('does not confuse comments or ordinary strings with imports', async () => {
    await workspaceFixture(
      "// import x from '@fixture/shared';\nconst prose = \"import x from '@fixture/shared'\"; throw new Error(prose);",
    );
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('parks the environmental failure and retains the real lint error with unknown attribution', async () => {
    await workspaceFixture();
    const output = await handled([checkCommand(), `${process.execPath} lint.mjs`]);
    expect(output.status).toBe('blocked');
    expect(output.parkOutcome).toEqual({ kind: 'failure', reason: 'environment' });
    expect(output.outputData).toMatchObject({
      environmentFailure: true,
      checks: [
        expect.objectContaining({
          ok: false,
          environmentEvidence: expect.objectContaining({ baseCommit }),
        }),
        expect.objectContaining({
          ok: false,
          outputTail: expect.stringContaining('a real lint error'),
        }),
      ],
      verification: {
        outcome: 'mixed',
        findings: [
          { kind: 'baseline', action: 'environment_recovery' },
          { kind: 'unknown', action: 'diagnose' },
        ],
      },
    });
    expect(output.outputData).not.toHaveProperty('decision');
  });
  it('does not treat an eval expression as a file that imports a workspace package', async () => {
    await workspaceFixture();
    expect((await handled([`${process.execPath} -p check.mjs`])).outputData).toMatchObject({
      decision: 'rejected',
    });
  });
  it('does not classify a package excluded from the workspace declaration', async () => {
    await put('package.json', packageJson({ workspaces: ['packages/*', '!packages/shared'] }));
    await workspaceFixture();
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('binds a TypeScript check to its actual configured source set', async () => {
    await put('check.ts', "import { value } from '@fixture/shared'; console.log(value);");
    await put(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['check.ts'],
      }),
    );
    await workspaceFixture();
    expect((await handled(['tsc --noEmit'])).outputData).toMatchObject({
      environmentFailure: true,
    });
  });
  it('uses the declared types condition for a TypeScript check, keeping real type errors as rejections', async () => {
    await put(
      'check.ts',
      "import { value } from '@fixture/shared'; const changed: number = 'wrong'; console.log(value, changed);",
    );
    await put(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['check.ts'],
      }),
    );
    await workspaceFixture();
    await put(
      'packages/shared/package.json',
      JSON.stringify({
        name: '@fixture/shared',
        type: 'module',
        exports: { types: './dist/index.d.ts', import: './dist/index.mjs' },
      }),
    );
    await put('packages/shared/dist/index.d.ts', 'export declare const value: number;');
    await baseline();
    expect((await handled(['tsc --noEmit'])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('does not classify a target the change deleted from the base', async () => {
    await workspaceFixture();
    await put('packages/shared/dist/index.mjs', 'export const value = 1;');
    await baseline();
    await rm(path.join(root, 'packages/shared/dist/index.mjs'));
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
});

async function typecheckFixture() {
  await put('check.ts', "import { value } from '@fixture/shared'; console.log(value);");
  await put(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['check.ts'],
    }),
  );
  await workspaceFixture();
}

describe('complete module edges and mixed diagnostics stay code failures', () => {
  it('rejects a new literal dynamic import beside an old missing workspace export', async () => {
    await workspaceFixture();
    await put(
      'check.mjs',
      "import { value } from '@fixture/shared'; console.log(value); await import('@fixture/new-typo');",
    );
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('rejects a new literal require beside an old missing workspace export', async () => {
    await workspaceFixture();
    await put(
      'check.mjs',
      "import { value } from '@fixture/shared'; console.log(value); require('@fixture/new-typo');",
    );
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it.each([
    "const dependency = '@fixture/shared'; await import(dependency);",
    "const dependency = '@fixture/shared'; require(dependency);",
    "const dependency = '@fixture/shared'; require.resolve(dependency);",
  ])('rejects opaque module expressions: %s', async (edge) => {
    await workspaceFixture();
    await put('check.mjs', `import { value } from '@fixture/shared'; console.log(value); ${edge}`);
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('recognizes an unchanged literal dynamic workspace import', async () => {
    await workspaceFixture(
      "const { value } = await import('@fixture/shared'); console.log(value);",
    );
    expect((await handled([checkCommand()])).outputData).toMatchObject({
      environmentFailure: true,
    });
  });
  it('does not mistake require in an ESM file for a proven loader failure', async () => {
    await workspaceFixture("const { value } = require('@fixture/shared'); console.log(value);");
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('does not classify a runtime failure from an unused type-only import', async () => {
    await put(
      'check.ts',
      "import type { Value } from '@fixture/shared'; throw new Error('real failure');",
    );
    await workspaceFixture();
    expect((await handled([`${process.execPath} check.ts`])).outputData).toMatchObject({
      decision: 'rejected',
    });
  });
  it('rejects syntax diagnostics before inferring any missing export failure', async () => {
    await workspaceFixture();
    await put('check.mjs', "import { value } from '@fixture/shared'; const broken = ;");
    expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
  });

  it.each([
    "type Added = import('@fixture/new-typo').Value;",
    "import Added = require('@fixture/new-typo');",
    'type Added = import(dependency).Value;',
  ])('rejects new import-type or import-equals edges: %s', async (edge) => {
    await typecheckFixture();
    await put('check.ts', `import { value } from '@fixture/shared'; console.log(value); ${edge}`);
    expect((await handled(['tsc --noEmit'])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('rejects mixed TS2322 and missing-export errors from the same tsc invocation', async () => {
    await typecheckFixture();
    await put(
      'check.ts',
      "import { value } from '@fixture/shared'; const broken: number = 'wrong'; console.log(value, broken);",
    );
    const result = await handled(['tsc --noEmit']);
    expect(result.outputData).toMatchObject({ decision: 'rejected' });
    expect(JSON.stringify(result.outputData)).toContain('TS2322');
  });
  it('proves custom-named configuration extends were unchanged at the base', async () => {
    await typecheckFixture();
    await put('compiler-options.json', JSON.stringify({ compilerOptions: { strict: false } }));
    await put(
      'tsconfig.json',
      JSON.stringify({
        extends: './compiler-options.json',
        compilerOptions: {
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          noEmit: true,
          skipLibCheck: true,
        },
        include: ['check.ts'],
      }),
    );
    await baseline();
    expect((await handled(['tsc --noEmit'])).outputData).toMatchObject({
      environmentFailure: true,
    });
    await put('compiler-options.json', JSON.stringify({ compilerOptions: { strict: true } }));
    expect((await handled(['tsc --noEmit'])).outputData).toMatchObject({ decision: 'rejected' });
  });
  it('rejects unknown compiler versions instead of applying another compiler API', async () => {
    await typecheckFixture();
    await mkdir(path.join(root, 'bin'), { recursive: true });
    const file = path.join(root, 'bin/tsc');
    await writeFile(
      file,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Version 0.0.0"; exit 0; fi\necho "unknown compiler error"; exit 1\n',
      { mode: 0o755 },
    );
    expect((await handled([`${file} --noEmit`])).outputData).toMatchObject({
      decision: 'rejected',
    });
  });
});

it('ignores named type-only imports as runtime dependency proof', async () => {
  await put(
    'check.ts',
    "import { type Value } from '@fixture/shared'; throw new Error('real failure');",
  );
  await workspaceFixture();
  expect((await handled([`${process.execPath} check.ts`])).outputData).toMatchObject({
    decision: 'rejected',
  });
});
it('recognizes a pre-existing literal CommonJS require with the require export condition', async () => {
  await put(
    'packages/shared/package.json',
    JSON.stringify({
      name: '@fixture/shared',
      exports: { require: './dist/index.cjs', import: './dist/index.mjs' },
    }),
  );
  await put('check.cjs', "const { value } = require('@fixture/shared'); console.log(value);");
  await mkdir(path.join(root, 'node_modules/@fixture'), { recursive: true });
  await symlink(
    path.join(root, 'packages/shared'),
    path.join(root, 'node_modules/@fixture/shared'),
    'dir',
  );
  await baseline();
  expect((await handled([`${process.execPath} check.cjs`])).outputData).toMatchObject({
    environmentFailure: true,
  });
});
it('refuses arbitrary require properties as module-loader evidence', async () => {
  await workspaceFixture();
  await put('check.cjs', "require.notALoader('@fixture/shared');");
  await baseline();
  expect((await handled([`${process.execPath} check.cjs`])).outputData).toMatchObject({
    decision: 'rejected',
  });
});

it('rejects a different same-version compiler wrapper without trusting its claimed version', async () => {
  await put('check.ts', "import { value } from '@fixture/shared'; console.log(value);");
  await put(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['check.ts'],
    }),
  );
  await workspaceFixture();
  await mkdir(path.join(root, 'bin'), { recursive: true });
  const file = path.join(root, 'bin/tsc');
  await writeFile(
    file,
    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Version 5.9.3"; exit 0; fi\necho "an unknown wrapper failure"; exit 1\n',
    { mode: 0o755 },
  );
  expect((await handled([`${file} --noEmit`])).outputData).toMatchObject({ decision: 'rejected' });
});

it('follows unchanged local module edges, then rejects an import added inside that graph', async () => {
  await workspaceFixture("import './wrapper.mjs';");
  await put('wrapper.mjs', "export { value } from '@fixture/shared';");
  await baseline();
  expect((await handled([checkCommand()])).outputData).toMatchObject({ environmentFailure: true });
  await put(
    'wrapper.mjs',
    "export { value } from '@fixture/shared'; await import('@fixture/typo');",
  );
  expect((await handled([checkCommand()])).outputData).toMatchObject({ decision: 'rejected' });
});

it('keeps a timeout inconclusive even when the static graph contains a pre-existing missing export', async () => {
  await workspaceFixture(
    "await new Promise((resolve) => setTimeout(resolve, 5000)); await import('@fixture/shared');",
  );
  const result = await runner().verify(root, {
    changeRequestId: 'fixture-cr',
    install: false,
    commands: [checkCommand()],
    limits: { installMs: 75, lintMs: 75, commandMs: 75, requiredScriptMs: 75 },
  });
  expect(result.checks[0]).toMatchObject({ ok: false, timedOut: true });
  expect(result.checks[0]).not.toHaveProperty('environmentFailure');
});

it.each([
  ['--build'],
  ['--watch'],
  ['@compiler-args.txt'],
])('does not reinterpret an opaque compiler command: %j', async (...args) => {
  await typecheckFixture();
  const base = await VerificationBaseline.read(root, baseCommit, { PATH: process.env['PATH'] });
  expect(base).not.toBeNull();
  expect(await base?.workspaceFailure({ file: 'tsc', args })).toBeNull();
});

it('does not substitute single-project diagnostics for a compiler project-reference build', async () => {
  await typecheckFixture();
  await put(
    'tsconfig.json',
    JSON.stringify({ include: ['check.ts'], references: [{ path: './other' }] }),
  );
  await put(
    'other/tsconfig.json',
    JSON.stringify({ compilerOptions: { composite: true }, include: [] }),
  );
  await baseline();
  const base = await VerificationBaseline.read(root, baseCommit, { PATH: process.env['PATH'] });
  expect(base).not.toBeNull();
  expect(await base?.workspaceFailure({ file: 'tsc', args: ['--noEmit'] })).toBeNull();
});

it('refuses an oversized unchanged root manifest before classifying a spawn failure', async () => {
  await put('package.json', packageJson({ notes: 'x'.repeat(1024 * 1024) }));
  await baseline();
  expect(
    await VerificationBaseline.read(root, baseCommit, { PATH: process.env['PATH'] }),
  ).toBeNull();
});

it('refuses an oversized unchanged workspace declaration', async () => {
  await workspaceFixture();
  await put('pnpm-workspace.yaml', `packages: [packages/*]\n#${'x'.repeat(1024 * 1024)}`);
  await baseline();
  expect(
    await VerificationBaseline.read(root, baseCommit, { PATH: process.env['PATH'] }),
  ).toBeNull();
});

it.each([
  'package.json',
  'pnpm-workspace.yaml',
])('refuses an unchanged %s symlink whose target is outside the owned checkout', async (file) => {
  await workspaceFixture();
  const content =
    file === 'package.json'
      ? packageJson({ description: 'foreign symlink provenance fixture' })
      : 'packages: [packages/*]\n';
  await put(file, content);
  await baseline();
  const outside = await mkdtemp(path.join(tmpdir(), 'rogo-foreign-verification-manifest-'));
  try {
    const target = path.join(outside, file);
    await writeFile(target, content);
    await rm(path.join(root, file));
    await symlink(target, path.join(root, file));
    expect(
      await VerificationBaseline.read(root, baseCommit, { PATH: process.env['PATH'] }),
    ).toBeNull();
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});
