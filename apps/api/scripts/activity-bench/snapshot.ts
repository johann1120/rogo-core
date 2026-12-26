import { execFile } from 'node:child_process';
import { constants, promises as disk } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { spawnDetached } from '../../src/run-insights/infrastructure/bench/CliBenchRunner.js';
import { ProcBenchProcesses } from '../../src/run-insights/infrastructure/bench/processes.js';
import { canonicalJson, sha256 } from '../../src/shared/core/domain/content-digest.js';
import { scrubSecrets, scrubSecretsInString } from '../../src/shared/core/domain/secret-scrub.js';
import { processGitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';

export interface CoreSnapshot {
  root: string;
  head: string;
  branch: string | null;
  digest: string;
  changedPaths: string[];
  runtime: { node: string; pnpm: string; platform: string; arch: string };
}

const rootFiles = new Set([
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  '.nvmrc',
  'scripts/harness-runtimes.sh',
  'apps/api/package.json',
  'apps/api/prisma.config.ts',
  'apps/api/tsconfig.json',
  'apps/api/Dockerfile',
]);

function executionInput(file: string) {
  if (rootFiles.has(file)) return true;
  if (file.endsWith('.spec.ts')) return false;
  if (
    !/^(?:apps\/api\/(?:src|prisma|scripts)|_docs\/prompts|packages|harness-runtimes|patches)\//.test(
      file,
    )
  )
    return false;
  if (
    file
      .split('/')
      .some(
        (part) =>
          !part || part.startsWith('.') || ['node_modules', 'dist', 'build', 'out'].includes(part),
      )
  )
    return false;
  if (/^harness-runtimes\/[^/]+\/(?:bin|profiles|sessions|sessions-rogo|storages)\//.test(file))
    return false;
  return !/(?:\.(?:pem|key|p12|pfx|tsbuildinfo|log|tmp)|(?:^|\/)(?:credentials|secrets)\.(?:json|yaml))$/i.test(
    file,
  );
}

async function git(cwd: string, ...args: string[]) {
  const { stdout } = await processGitExecution.execFile(
    ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args],
    {
      cwd,
      env: {
        PATH: process.env['PATH'],
        GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_LAZY_FETCH: '1',
        GIT_ALLOW_PROTOCOL: '',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    },
  );
  return stdout;
}

async function inventory(cwd: string) {
  const lines = async (...args: string[]) => {
    const list = await git(cwd, ...args);
    return list.split('\0').filter((file) => executionInput(file));
  };
  const revision = await git(cwd, 'rev-parse', 'HEAD');
  const head = revision.trim();
  const name = await git(cwd, 'branch', '--show-current');
  const branch = name.trim() || null;
  const untracked = await lines('ls-files', '--others', '--exclude-standard', '-z');
  const changed = await lines('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', head);
  const deleted = new Set(await lines('ls-files', '--deleted', '-z'));
  const cached = await lines('ls-files', '--cached', '-z');
  const tracked = cached.filter((file) => !deleted.has(file));
  const paths = (names: string[]) =>
    [...new Set([...names, ...untracked])].toSorted((a, b) =>
      Buffer.compare(Buffer.from(a), Buffer.from(b)),
    );
  const files = paths(tracked);
  const changedPaths = paths(changed);
  return { head, branch, files, changedPaths };
}

type SnapshotFiles = Pick<typeof disk, 'realpath' | 'open' | 'mkdir' | 'writeFile' | 'rm'>;
async function readInput(fs: SnapshotFiles, cwd: string, file: string) {
  const source = path.join(cwd, file);
  if ((await fs.realpath(source)) !== source) throw new Error(`Refused linked Core input: ${file}`);
  const handle = await fs.open(
    source,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`Expected a regular Core file: ${file}`);
    return { content: await handle.readFile(), mode: (stat.mode & 0o111) === 0 ? 0o600 : 0o700 };
  } finally {
    await handle.close();
  }
}

async function fingerprint(fs: SnapshotFiles, cwd: string, files: string[], destination?: string) {
  const entries = [];
  for (const file of files) {
    const { content, mode } = await readInput(fs, cwd, file);
    entries.push([file, mode, sha256(content)]);
    if (destination) {
      const text = content.toString('utf8');
      if (scrubSecretsInString(text) !== text)
        throw new Error(`Refused possible credential in Core input: ${file}`);
      const target = path.join(destination, file);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, content, { flag: 'wx', mode });
    }
  }
  return sha256(canonicalJson(entries));
}

export async function captureCoreSnapshot(
  destination: string,
  checkout = import.meta.dirname,
  fs: SnapshotFiles = disk,
): Promise<CoreSnapshot> {
  const directory = await git(checkout, 'rev-parse', '--show-toplevel');
  const cwd = await fs.realpath(directory.trim());
  const before = await inventory(cwd);
  if (!before.files.includes('apps/api/package.json') || !before.files.includes('pnpm-lock.yaml'))
    throw new Error('Expected a Core checkout with a frozen workspace lockfile');
  await fs.mkdir(destination, { mode: 0o700 });
  try {
    const root = await fs.realpath(destination);
    const digest = await fingerprint(fs, cwd, before.files, root);
    const { stdout } = await promisify(execFile)('pnpm', ['--version'], {
      cwd: root,
      env: { PATH: process.env['PATH'], HOME: process.env['HOME'] },
    });
    const pnpm = stdout.trim();
    if (
      digest !== (await fingerprint(fs, cwd, before.files)) ||
      canonicalJson(before) !== canonicalJson(await inventory(cwd))
    ) {
      throw new Error('Core changed during snapshot capture');
    }
    const { head, branch, changedPaths } = before;
    return {
      root,
      head,
      branch,
      digest,
      changedPaths,
      runtime: { node: process.version, pnpm, platform: process.platform, arch: process.arch },
    };
  } catch (error) {
    await fs.rm(destination, { recursive: true, force: true });
    throw error;
  }
}

function buildStep(cwd: string, argv: string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const child = spawnDetached({
      cwd,
      command: 'pnpm',
      argv,
      env: {
        PATH: process.env['PATH'],
        HOME: process.env['HOME'],
        CI: 'true',
        HUSKY: '0',
        PRISMA_HIDE_UPDATE_MESSAGE: '1',
      },
    });
    const cancel = () => {
      if (child.pid !== undefined) new ProcBenchProcesses().signalGroup(child.pid, 'SIGKILL');
    };
    signal?.addEventListener('abort', cancel, { once: true });
    let tail = '';
    child.onOutput((text) => {
      tail = (tail + text).slice(-3000);
    });
    child.onExit((code) => {
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) reject(new Error('Core build cancelled'));
      else if (code === 0) resolve();
      else reject(new Error(`Core build failed at pnpm ${argv.join(' ')}: ${scrubSecrets(tail)}`));
    });
  });
}

export async function buildCoreSnapshot(
  snapshot: CoreSnapshot,
  signal?: AbortSignal,
  harnesses: readonly string[] = [],
  fs: Pick<typeof disk, 'readdir'> = disk,
): Promise<void> {
  await buildStep(
    snapshot.root,
    [
      'install',
      '--offline',
      '--frozen-lockfile',
      '--filter',
      '@rogo/api...',
      '--package-import-method=copy',
    ],
    signal,
  );
  await buildStep(snapshot.root, ['--filter', '@rogo/api^...', 'build'], signal);
  await buildStep(snapshot.root, ['--filter', '@rogo/api', 'db:generate'], signal);
  for (const harness of new Set(harnesses)) {
    if (!/^[a-z0-9_-]+$/.test(harness)) throw new Error('Invalid harness runtime name');
    const cwd = path.join(snapshot.root, 'harness-runtimes', harness);
    const files = await fs.readdir(cwd);
    if (
      !['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'].every((file) =>
        files.includes(file),
      )
    )
      throw new Error(`Missing frozen harness inputs for ${harness}`);
    await buildStep(
      cwd,
      ['install', '--offline', '--frozen-lockfile', '--package-import-method=copy'],
      signal,
    );
    if (files.includes('install.sh')) await buildStep(cwd, ['exec', 'bash', 'install.sh'], signal);
  }
}
