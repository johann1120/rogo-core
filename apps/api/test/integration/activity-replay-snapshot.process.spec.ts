import { execFile } from 'node:child_process';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { simpleGit } from 'simple-git';
import { expect, it } from 'vitest';
import { buildCoreSnapshot, captureCoreSnapshot } from '../../scripts/activity-bench/snapshot.js';

const prompt = '_docs/prompts/_blocks/first.md';
const code = 'apps/api/src/runner.mjs';
const added = '_docs/prompts/_blocks/second.md';
const run = promisify(execFile);

async function fixture(
  fs: typeof disk,
  exercise: (
    source: string,
    root: string,
    put: (name: string, text: string) => Promise<void>,
    files: typeof disk,
  ) => Promise<void>,
) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'activity-core-'));
  const source = path.join(root, 'source');
  try {
    const put = async (name: string, text: string) => {
      const target = path.join(source, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, text);
    };
    await put('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n');
    await put('package.json', '{"name":"core-fixture","private":true}');
    await put(
      'apps/api/package.json',
      JSON.stringify({
        name: '@rogo/api',
        dependencies: { '@rogo/shared': 'workspace:*' },
        scripts: {
          'db:generate': "node -e \"require('fs').writeFileSync('client.txt','generated')\"",
        },
      }),
    );
    await put(
      'packages/shared/package.json',
      JSON.stringify({
        name: '@rogo/shared',
        version: '1.0.0',
        scripts: { build: "node -e \"require('fs').copyFileSync('value.txt','built.txt')\"" },
      }),
    );
    await put('packages/shared/value.txt', 'original');
    const harness = 'harness-runtimes/example';
    await put(`${harness}/package.json`, '{"name":"example","private":true}');
    await put(`${harness}/pnpm-workspace.yaml`, 'packages: []\n');
    await put(`${harness}/install.sh`, 'echo installed > installed.txt\n');
    await run('pnpm', ['install', '--lockfile-only', '--offline', '--ignore-scripts'], {
      cwd: path.join(source, harness),
    });
    await put(prompt, 'first');
    await put(
      code,
      "import {readFileSync} from 'node:fs';process.stdout.write('A'+readFileSync('_docs/prompts/_blocks/first.md','utf8'));",
    );
    await run('pnpm', ['install', '--lockfile-only', '--offline', '--ignore-scripts'], {
      cwd: source,
    });
    const git = simpleGit(source);
    await git.init(['-b', 'feature']);
    await git.addConfig('user.name', 'Fixture');
    await git.addConfig('user.email', 'fixture@example.test');
    await git.add('.');
    await git.commit('base');
    await exercise(source, root, put, fs);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function output(cwd: string) {
  const { stdout } = await run(process.execPath, [code], { cwd });
  return stdout;
}

it('freezes Core edits per experiment and builds fresh dependencies from the frozen tree', async () => {
  await fixture(disk, async (source, root, put) => {
    const original = await captureCoreSnapshot(path.join(root, 'original'), source);
    await put(prompt, 'other');
    await put('packages/shared/value.txt', 'staged');
    await simpleGit(source).add('packages/shared/value.txt');
    await put('.env', 'SECRET=1');
    await put('apps/api/src/.env', 'TOKEN=1');
    await put('packages/shared/dist/stale.txt', 'stale');
    await put('apps/api/node_modules/stale.txt', 'stale');
    await put('activity-replay/private.txt', 'private');
    const edited = await captureCoreSnapshot(path.join(root, 'edited'), source);
    expect(edited.digest).not.toBe(original.digest);
    expect(edited.head).toBe(original.head);
    expect(edited.branch).toBe('feature');
    expect(edited.changedPaths).toEqual([prompt, 'packages/shared/value.txt']);
    await put(added, 'next');
    await put(
      code,
      "import {readFileSync} from 'node:fs';process.stdout.write('B'+readFileSync('_docs/prompts/_blocks/second.md','utf8'));",
    );
    await simpleGit(source).rm(['-f', prompt]);
    const last = await captureCoreSnapshot(path.join(root, 'last'), source);
    expect(last.head).toBe(original.head);
    expect(last.digest).not.toBe(edited.digest);
    expect(last.changedPaths).toEqual([prompt, added, code, 'packages/shared/value.txt']);
    expect(await output(original.root)).toBe('Afirst');
    expect(await output(edited.root)).toBe('Aother');
    expect(await output(last.root)).toBe('Bnext');
    await buildCoreSnapshot(last, undefined, ['example']);
    await checkFiles(disk, last.root);
  });
});

async function checkFiles(fs: typeof disk, root: string) {
  for (const file of [
    prompt,
    '.env',
    'apps/api/src/.env',
    'packages/shared/dist/stale.txt',
    'apps/api/node_modules/stale.txt',
    'activity-replay/private.txt',
  ]) {
    await expect(fs.access(path.join(root, file))).rejects.toMatchObject({ code: 'ENOENT' });
  }
  expect(await fs.readFile(path.join(root, 'harness-runtimes/example/installed.txt'), 'utf8')).toBe(
    'installed\n',
  );
  expect(await fs.readFile(path.join(root, 'packages/shared/built.txt'), 'utf8')).toBe('staged');
  expect(await fs.readFile(path.join(root, 'apps/api/client.txt'), 'utf8')).toBe('generated');
}

it('rejects changes made while copying, removes partial trees and refuses symlinks', async () => {
  await fixture(disk, async (source, root, put, fs) => {
    const target = path.join(root, 'copy');
    await expect(
      captureCoreSnapshot(target, source, {
        ...fs,
        writeFile: async (file, bytes, options) => {
          await fs.writeFile(file, bytes, options);
          if (typeof file === 'string' && file.endsWith(prompt)) await put(prompt, 'after');
        },
      }),
    ).rejects.toThrow('Core changed');
    await put(added, `ghp_${'x'.repeat(32)}`);
    await expect(captureCoreSnapshot(target, source)).rejects.toThrow('credential');
    await fs.unlink(path.join(source, added));
    await fs.symlink(path.join(source, 'package.json'), path.join(source, added));
    await expect(captureCoreSnapshot(target, source)).rejects.toThrow('linked Core input');
  });
});
