// The Playwright adapter against the shared contract, on temp folders shaped like a pnpm worktree
// and a browser root. Also: each browser is checked at its own revision.
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import {
  browserRoot,
  PlaywrightBrowserProvisioner,
} from '../../src/change-requests/infrastructure/git/PlaywrightBrowserProvisioner.js';
import { browserProvisionerContract, type WorktreeKind } from './BrowserProvisioner.contract.js';

const CHROMIUM = '1200';
const SHELL = '1201';
const temps: string[] = [];

afterAll(async () => {
  await Promise.all(temps.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function temp(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'rogo-browser-prov-')));
  temps.push(dir);
  return dir;
}

async function json(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value));
}

async function worktreeWith(dir: string, pins: string | null): Promise<string> {
  const worktree = path.join(dir, 'worktree');
  await json(path.join(worktree, 'package.json'), { name: 'fixture' });
  const test = path.join(worktree, 'node_modules/@playwright/test');
  await json(path.join(test, 'package.json'), {
    name: '@playwright/test',
    exports: { './cli': './cli.js' },
  });
  await writeFile(path.join(test, 'cli.js'), '');
  // pnpm nests playwright-core under the package; a plain node_modules lookup finds it too.
  const core = path.join(worktree, 'node_modules/playwright-core');
  await json(path.join(core, 'package.json'), { name: 'playwright-core' });
  if (pins !== null) await writeFile(path.join(core, 'browsers.json'), pins);
  return worktree;
}

const PINS = JSON.stringify({
  browsers: [
    { name: 'chromium', revision: CHROMIUM },
    { name: 'chromium-headless-shell', revision: SHELL },
    { name: 'firefox', revision: '9' },
  ],
});

async function bake(root: string, folders: string[]): Promise<void> {
  for (const folder of folders) {
    await mkdir(path.join(root, folder), { recursive: true });
    await writeFile(path.join(root, folder, 'INSTALLATION_COMPLETE'), '');
  }
}

browserProvisionerContract('PlaywrightBrowserProvisioner', async () => {
  const root = path.join(await temp(), 'browsers');
  await bake(root, [`chromium-${CHROMIUM}`, `chromium_headless_shell-${SHELL}`]);
  return {
    provisioner: new PlaywrightBrowserProvisioner(root),
    root,
    revision: CHROMIUM,
    worktree: async (kind: WorktreeKind) => {
      const dir = await temp();
      if (kind === 'no_playwright') {
        await json(path.join(dir, 'worktree/package.json'), { name: 'fixture' });
        return path.join(dir, 'worktree');
      }
      if (kind === 'unreadable') return worktreeWith(dir, '{not json');
      if (kind === 'present') return worktreeWith(dir, PINS);
      // absent: pins one revision past what the root holds
      return worktreeWith(
        dir,
        JSON.stringify({
          browsers: [
            { name: 'chromium', revision: CHROMIUM },
            { name: 'chromium-headless-shell', revision: '1999' },
          ],
        }),
      );
    },
  };
});

describe('PlaywrightBrowserProvisioner — revisions', () => {
  it('checks the headless shell at its own revision, not chromium’s', async () => {
    const root = path.join(await temp(), 'browsers');
    // Both folders at chromium's revision: the shell's own one is missing.
    await bake(root, [`chromium-${CHROMIUM}`, `chromium_headless_shell-${CHROMIUM}`]);
    const worktree = await worktreeWith(await temp(), PINS);
    expect((await new PlaywrightBrowserProvisioner(root).readiness(worktree)).state).toBe(
      'missing',
    );
  });

  it('names the worktree’s own CLI as the install', async () => {
    const root = path.join(await temp(), 'browsers');
    const worktree = await worktreeWith(await temp(), PINS);
    const prepared = await new PlaywrightBrowserProvisioner(root).prepare(worktree);
    expect(prepared.install).toEqual({
      file: process.execPath,
      args: [path.join(worktree, 'node_modules/@playwright/test/cli.js'), 'install', 'chromium'],
    });
  });
});

describe('browserRoot', () => {
  it('is PLAYWRIGHT_BROWSERS_PATH when set, else the data dir folder', () => {
    expect(browserRoot({ PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright', DATA_DIR: '/data' })).toBe(
      '/ms-playwright',
    );
    expect(browserRoot({ DATA_DIR: '/data' })).toBe('/data/verification-browsers');
  });
});
