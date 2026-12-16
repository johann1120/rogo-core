// What a worktree's sandbox has for checks (model-step-tools 6.4, `IVerificationRunner.environment`):
// read off the filesystem and the runner's PATH, nothing spawned. The node_modules platform is read
// off the folder names of the platform-specific packages an install placed (`@esbuild+darwin-arm64`
// under pnpm's store, `@esbuild/linux-x64`, `@biomejs/cli-linux-x64`): an install made on another
// machine — a worktree bind-mounted from the host into a Linux worker — names another platform.
/* eslint-disable security/detect-non-literal-fs-filename -- paths are under a server-issued worktree or on the runner's PATH */

import { constants } from 'node:fs';
import { access, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

import type { VerificationEnvironmentReport } from '../../core/ports/VerificationRunner.port.js';

// The executables a check may name, looked for on PATH.
const TOOLS = ['node', 'npm', 'pnpm', 'yarn', 'npx', 'git', 'bash', 'python3', 'docker'] as const;

// A platform tag in a package folder's name.
const PLATFORM_TAG =
  /(?:^|[+/@-])(darwin|linux|win32|freebsd|android)-(arm64|x64|ia32|arm)(?:$|[@-])/u;

// The most folder names read from one folder.
const MAX_ENTRIES = 5000;

export async function sandboxReport(
  worktreePath: string,
  facts: { managedVerification: boolean; env?: NodeJS.ProcessEnv },
): Promise<VerificationEnvironmentReport> {
  const env = facts.env ?? process.env;
  const own = `${process.platform}-${process.arch}`;
  const packageManager = await packageManagerOf(worktreePath);
  const modules = path.join(worktreePath, 'node_modules');
  const present = await isDir(modules);
  const installedFor = present ? await platformsOf(modules) : [];
  const tools = Object.fromEntries(
    await Promise.all(TOOLS.map(async (tool) => [tool, await onPath(tool, env)] as const)),
  );
  return {
    platform: own,
    node: process.version,
    packageManager,
    lockfile:
      packageManager === null
        ? false
        : await isFile(
            path.join(worktreePath, LOCKFILES.get(packageManager) ?? 'package-lock.json'),
          ),
    nodeModules: {
      present,
      installedFor,
      matches: installedFor.length === 0 ? null : installedFor.includes(own),
    },
    tools,
    services: {
      docker: (env['DOCKER_HOST'] ?? '') !== '' || (await exists('/var/run/docker.sock')),
      managedVerification: facts.managedVerification,
    },
  };
}

const LOCKFILES = new Map([
  ['pnpm', 'pnpm-lock.yaml'],
  ['yarn', 'yarn.lock'],
  ['npm', 'package-lock.json'],
]);

async function packageManagerOf(worktreePath: string): Promise<string | null> {
  if (!(await isFile(path.join(worktreePath, 'package.json')))) return null;
  if (await isFile(path.join(worktreePath, 'pnpm-lock.yaml'))) return 'pnpm';
  if (await isFile(path.join(worktreePath, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

// The platforms named by the package folders of pnpm's store and of each scope.
async function platformsOf(modules: string): Promise<string[]> {
  const names = [...(await entriesOf(path.join(modules, '.pnpm')))];
  for (const entry of await entriesOf(modules)) {
    if (!entry.startsWith('@')) {
      names.push(entry);
      continue;
    }
    for (const scoped of await entriesOf(path.join(modules, entry)))
      names.push(`${entry}/${scoped}`);
  }
  const found = new Set<string>();
  for (const name of names) {
    const match = PLATFORM_TAG.exec(name);
    if (match?.[1] !== undefined && match[2] !== undefined) found.add(`${match[1]}-${match[2]}`);
  }
  return [...found].toSorted((a, b) => a.localeCompare(b));
}

async function entriesOf(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries.slice(0, MAX_ENTRIES);
  } catch {
    // silent-catch-ok: a folder that is not there lists nothing
    return [];
  }
}

async function onPath(tool: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  for (const dir of (env['PATH'] ?? '').split(path.delimiter).filter(Boolean)) {
    try {
      await access(path.join(dir, tool), constants.X_OK);
      return true;
    } catch {
      // silent-catch-ok: not in this PATH entry; the next one is looked at
    }
  }
  return false;
}

// What a path is, or null when it is not there.
async function statOf(p: string): Promise<Awaited<ReturnType<typeof stat>> | null> {
  try {
    return await stat(p);
  } catch {
    // silent-catch-ok: a path that is not there is the answer
    return null;
  }
}

async function isDir(p: string): Promise<boolean> {
  const found = await statOf(p);
  return found?.isDirectory() === true;
}

async function isFile(p: string): Promise<boolean> {
  const found = await statOf(p);
  return found?.isFile() === true;
}

async function exists(p: string): Promise<boolean> {
  return (await statOf(p)) !== null;
}
