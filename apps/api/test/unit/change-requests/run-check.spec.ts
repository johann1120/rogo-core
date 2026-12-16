// `run_check` runs the repository's own scripts through its own package
// manager, and puts back whatever a check writes (_plans/pipeline-efficiency.md
// #10). On CR-3 it ran `pnpm typecheck` in an npm repository and pnpm left
// `pnpm-lock.yaml` and `pnpm-workspace.yaml` in the worktree. Real temporary
// git repositories and the real runner: the package manager a lockfile names,
// a script the repo lacks, a check that writes, and a file a check names reaching the script as
// its own argument (model-step-tools 6.1), are the scenarios.

/* eslint-disable security/detect-non-literal-fs-filename -- temp repos the test itself creates */

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { CHECK_KINDS } from '../../../src/change-requests/core/verification/check-requests.js';
import { closeRunChecks } from '../../../src/change-requests/core/verification/check-runs.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { checksOn, stubCheckSources } from '../../_helpers/run-tools.js';

let root: string;
let n = 0;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-run-check-'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

afterEach(() => {
  closeRunChecks(`run-check-${String(n)}`);
  n++;
});

// A repository with `files` committed on main.
async function repo(files: Record<string, string>): Promise<string> {
  const dir = path.join(root, `repo-${String(n)}`);
  await mkdir(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) await put(dir, rel, content);
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.name', 'test');
  await git.addConfig('user.email', 'test@example.com');
  await git.add('.');
  await git.commit('init');
  return dir;
}

async function put(dir: string, rel: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), content);
}

function pkg(scripts: Record<string, string>): string {
  return `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, scripts }, null, 2)}\n`;
}

// The first command's result, flattened as the old tool answered it.
async function runCheck(
  dir: string,
  check: string,
  extra: { files?: string[] } = {},
): Promise<Record<string, unknown>> {
  const checks = checksOn(
    new ChildProcessVerificationRunner(),
    { worktreePath: dir, changeRequestId: 'cr-1', activityRecordId: `run-check-${String(n)}` },
    {
      sources: stubCheckSources({
        pathKind: async (rel) =>
          (await stat(path.join(dir, rel)).catch(() => null))?.isFile() === true ? 'file' : null,
      }),
    },
  );
  const answer = (await checks.run({ check: check as never, ...extra }, 60_000)) as unknown as {
    state: string;
    results?: { commands: Record<string, unknown>[]; worktreeWrites?: string[] };
    writesNote?: string;
  };
  const first = answer.results?.commands[0] ?? {};
  return {
    check,
    state: answer.state,
    command: first['command'],
    status: first['status'],
    exitCode: first['exitCode'],
    output: first['output'],
    reason: first['reason'],
    ...(answer.results?.worktreeWrites !== undefined && {
      worktreeWrites: answer.results.worktreeWrites,
    }),
    ...(answer.writesNote !== undefined && { note: answer.writesNote }),
  };
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}

const say = (text: string): string => `node -e "console.log('${text}')"`;

describe("run_check — the repository's scripts, through its package manager", () => {
  it('offers the check kinds, and no diff: git’s own tools answer that', () => {
    expect(CHECK_KINDS).toEqual([
      'completion',
      'typecheck',
      'prepare',
      'lint',
      'test',
      'spec',
      'stage',
    ]);
  });

  it('an npm repository runs `npm run <script>`, and pnpm never touches it', async () => {
    const dir = await repo({
      'package.json': pkg({ typecheck: say('typecheck-ran') }),
      'package-lock.json': '{"lockfileVersion":3}\n',
    });
    const result = await runCheck(dir, 'typecheck');
    expect(result).toMatchObject({
      check: 'typecheck',
      command: 'npm run typecheck',
      state: 'passed',
      status: 'passed',
    });
    expect(await exists(path.join(dir, 'pnpm-lock.yaml'))).toBe(false);
    expect(await exists(path.join(dir, 'pnpm-workspace.yaml'))).toBe(false);
    expect(result).not.toHaveProperty('worktreeWrites');
  });

  it('typecheck answers to a `type-check` script', async () => {
    const dir = await repo({ 'package.json': pkg({ 'type-check': say('dash-ran') }) });
    const result = await runCheck(dir, 'typecheck');
    expect(result).toMatchObject({ command: 'npm run type-check', status: 'passed' });
  });

  it('a failing script is a result, not an error', async () => {
    const dir = await repo({ 'package.json': pkg({ test: 'node -e "process.exit(3)"' }) });
    const result = await runCheck(dir, 'test');
    expect(result).toMatchObject({ command: 'npm run test', status: 'failed', exitCode: 3 });
  });

  it('a pnpm lockfile picks pnpm; a script the repo lacks runs nothing and says so', async () => {
    const dir = await repo({
      'package.json': pkg({ test: say('x') }),
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    });
    expect(await runCheck(dir, 'lint')).toMatchObject({
      check: 'lint',
      command: 'pnpm run lint',
      status: 'not_run',
      reason: 'not run: package.json has no "lint" script',
    });
    expect(await runCheck(dir, 'typecheck')).toMatchObject({
      command: 'pnpm run typecheck',
      status: 'not_run',
      reason: 'not run: package.json has no "typecheck" script (nor "type-check")',
    });
  });

  it('a spec file reaches the script as its own argument, never through a shell', async () => {
    const dir = await repo({
      'package.json': pkg({ test: 'node scripts/args.js' }),
      'package-lock.json': '{"lockfileVersion":3}\n',
      'scripts/args.js': `process.exit(JSON.stringify(process.argv.slice(2)) === '["src/a b.spec.ts"]' ? 0 : 1);\n`,
      'src/a b.spec.ts': 'export {};\n',
    });
    const result = await runCheck(dir, 'spec', { files: ['src/a b.spec.ts'] });
    expect(result).toMatchObject({ command: 'npm run test -- src/a b.spec.ts', status: 'passed' });
  });
});

// A test script that writes everything a check can: new files at the root
// (CR-3's pnpm files) and in a new folder, a committed file changed, the
// developer's uncommitted change changed again, and the developer's new file
// deleted.
const MESSY = String.raw`
const fs = require('node:fs');
fs.writeFileSync('pnpm-lock.yaml', 'lockfileVersion: 9\n');
fs.writeFileSync('pnpm-workspace.yaml', 'packages: []\n');
fs.mkdirSync('coverage/raw', { recursive: true });
fs.writeFileSync('coverage/raw/out.json', '{}');
fs.writeFileSync('src/a.ts', 'export const a = "clobbered";\n');
fs.appendFileSync('src/b.ts', '// appended by the test run\n');
fs.rmSync('src/new.ts');
fs.rmSync('src/fresh', { recursive: true });
console.log('suite green');
`;

describe('run_check — a check that writes is undone and named', () => {
  it('puts the worktree back exactly as the developer left it', async () => {
    const dir = await repo({
      'package.json': pkg({ test: 'node scripts/messy.js' }),
      'package-lock.json': '{"lockfileVersion":3}\n',
      'scripts/messy.js': MESSY,
      'src/a.ts': 'export const a = 1;\n',
      'src/b.ts': 'export const b = 1;\n',
    });
    // The developer's uncommitted work: a changed file and a new one.
    await put(dir, 'src/b.ts', 'export const b = 2;\n');
    await put(dir, 'src/new.ts', 'export const fresh = true;\n');
    await put(dir, 'src/fresh/deep.ts', 'export const deep = true;\n');
    const statusBefore = await simpleGit(dir).raw([
      'status',
      '--porcelain',
      '--untracked-files=all',
    ]);

    const result = await runCheck(dir, 'test');

    expect(result).toMatchObject({ command: 'npm run test', status: 'passed' });
    expect(result['worktreeWrites']).toEqual([
      'coverage/raw/out.json (created, put back)',
      'pnpm-lock.yaml (created, put back)',
      'pnpm-workspace.yaml (created, put back)',
      'src/a.ts (modified, put back)',
      'src/b.ts (modified, put back)',
      'src/fresh/deep.ts (deleted, put back)',
      'src/new.ts (deleted, put back)',
    ]);
    expect(String(result['note'])).toContain(
      "none of these files is part of the developer's change",
    );

    expect(await simpleGit(dir).raw(['status', '--porcelain', '--untracked-files=all'])).toBe(
      statusBefore,
    );
    expect(await readFile(path.join(dir, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(await readFile(path.join(dir, 'src/b.ts'), 'utf8')).toBe('export const b = 2;\n');
    expect(await readFile(path.join(dir, 'src/new.ts'), 'utf8')).toBe(
      'export const fresh = true;\n',
    );
    expect(await readFile(path.join(dir, 'src/fresh/deep.ts'), 'utf8')).toBe(
      'export const deep = true;\n',
    );
    expect(await exists(path.join(dir, 'coverage'))).toBe(false);
  });

  it("files git ignores are not the worktree's change and are left alone", async () => {
    const dir = await repo({
      '.gitignore': 'dist/\n',
      'package.json': pkg({
        lint: `node -e "require('node:fs').mkdirSync('dist',{recursive:true});require('node:fs').writeFileSync('dist/x.js','1')"`,
      }),
    });
    const result = await runCheck(dir, 'lint');
    expect(result).toMatchObject({ status: 'passed' });
    expect(result).not.toHaveProperty('worktreeWrites');
    expect(await exists(path.join(dir, 'dist/x.js'))).toBe(true);
  });
});
