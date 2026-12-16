// IBrowserProvisioner over Playwright (_plans/browser-provisioner-service.md). The worktree's own
// Playwright decides the revisions — its `playwright-core/browsers.json` — and its own CLI installs
// them; this decides only the root every check shares (`browserRoot`). Reads the filesystem, runs
// nothing: the verification runner runs the install `prepare` names.
/* eslint-disable security/detect-non-literal-fs-filename -- paths are under a server-issued worktree or the configured browser root */

import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import type {
  BrowserPreparation,
  BrowserReadiness,
  IBrowserProvisioner,
} from '../../core/ports/BrowserProvisioner.port.js';

// The browsers the repository's checks launch: the web suite's browser project runs the headless
// shell, browser-smoke the full Chromium; `install chromium` installs both. Each is pinned at its
// own revision in `browsers.json`.
const BROWSERS = ['chromium', 'chromium-headless-shell'] as const;

// The one place the browser root is decided: the image's `PLAYWRIGHT_BROWSERS_PATH`
// (apps/api/Dockerfile, where the locked Chromium is baked), otherwise the data dir's own folder.
export function browserRoot(env: {
  PLAYWRIGHT_BROWSERS_PATH?: string | undefined;
  DATA_DIR: string;
}): string {
  return env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(env.DATA_DIR, 'verification-browsers');
}

export class PlaywrightBrowserProvisioner implements IBrowserProvisioner {
  constructor(private readonly root: string) {}

  async readiness(worktreePath: string): Promise<BrowserReadiness> {
    const cli = await playwrightCli(worktreePath);
    if (cli === null) return { state: 'not_needed' };
    const playwright = path.dirname(cli);
    const revisions = await revisionsOf(cli);
    const revision = revisions?.get('chromium') ?? null;
    if (revisions !== null && revision !== null && (await installed(this.root, revisions)))
      return { state: 'ready', root: this.root, playwright, revision };
    return { state: 'missing', root: this.root, playwright, revision };
  }

  async prepare(worktreePath: string): Promise<BrowserPreparation> {
    const cli = await playwrightCli(worktreePath);
    const readiness = await this.readiness(worktreePath);
    const env = { PLAYWRIGHT_BROWSERS_PATH: this.root };
    if (readiness.state !== 'missing' || cli === null) return { env, install: null, readiness };
    return {
      env,
      install: { file: process.execPath, args: [cli, 'install', 'chromium'] },
      readiness,
    };
  }
}

// The worktree's own Playwright CLI, or null when it has none. A missing local package must not
// resolve an unrelated ancestor checkout or the worker's installation; following the worktree's
// pnpm symlink is fine.
export async function playwrightCli(worktree: string): Promise<string | null> {
  const require = createRequire(path.join(worktree, 'package.json'));
  for (const name of ['@playwright/test/cli', 'playwright/cli']) {
    if (!(await exists(path.join(worktree, 'node_modules', name.replace(/\/cli$/, ''))))) continue;
    try {
      return require.resolve(name);
    } catch {
      // silent-catch-ok: the other supported worktree dependency is tried
    }
  }
  return null;
}

// Each browser's revision as the CLI's playwright-core pins it, or null when the pins cannot be
// read (readiness then says `missing`, and the install settles it).
async function revisionsOf(cli: string): Promise<Map<string, string> | null> {
  try {
    const require = createRequire(cli);
    const core = path.dirname(require.resolve('playwright-core/package.json'));
    const parsed: unknown = JSON.parse(await readFile(path.join(core, 'browsers.json'), 'utf8'));
    const list =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as { browsers?: unknown }).browsers
        : [];
    const revisions = new Map<string, string>();
    for (const entry of Array.isArray(list) ? list : []) {
      const { name, revision } = (entry ?? {}) as { name?: unknown; revision?: unknown };
      if (typeof name === 'string' && typeof revision === 'string') revisions.set(name, revision);
    }
    return BROWSERS.every((name) => revisions.has(name)) ? revisions : null;
  } catch {
    // silent-catch-ok: an unreadable pin is reported as missing, and the install settles it
    return null;
  }
}

async function installed(root: string, revisions: Map<string, string>): Promise<boolean> {
  for (const name of BROWSERS) {
    const folder = path.join(root, `${name.replaceAll('-', '_')}-${revisions.get(name) ?? ''}`);
    if (!(await exists(path.join(folder, 'INSTALLATION_COMPLETE')))) return false;
  }
  return true;
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    // silent-catch-ok: a path that is not there is the answer
    return false;
  }
}
