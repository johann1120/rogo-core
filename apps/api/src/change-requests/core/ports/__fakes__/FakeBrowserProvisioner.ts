// IBrowserProvisioner in memory (_plans/browser-provisioner-service.md 1.3): what each worktree's
// Playwright needs is set by the test; `installed` is what an install put in the root. Held to the
// same shared contract as the Playwright adapter (test/port-contracts/BrowserProvisioner.contract.ts).

import type {
  BrowserPreparation,
  BrowserReadiness,
  IBrowserProvisioner,
} from '../BrowserProvisioner.port.js';

export interface FakeWorktreeBrowser {
  playwright: string;
  // null: the pins could not be read.
  revision: string | null;
}

export class FakeBrowserProvisioner implements IBrowserProvisioner {
  readonly worktrees = new Map<string, FakeWorktreeBrowser>();
  readonly installed = new Set<string>();
  readonly prepared: string[] = [];

  constructor(readonly root = '/fake/browsers') {}

  set(worktreePath: string, browser: FakeWorktreeBrowser | null): this {
    if (browser === null) this.worktrees.delete(worktreePath);
    else this.worktrees.set(worktreePath, browser);
    return this;
  }

  install(revision: string): this {
    this.installed.add(revision);
    return this;
  }

  readiness(worktreePath: string): Promise<BrowserReadiness> {
    const browser = this.worktrees.get(worktreePath);
    if (browser === undefined) return Promise.resolve({ state: 'not_needed' });
    const { playwright, revision } = browser;
    return Promise.resolve(
      revision !== null && this.installed.has(revision)
        ? { state: 'ready', root: this.root, playwright, revision }
        : { state: 'missing', root: this.root, playwright, revision },
    );
  }

  async prepare(worktreePath: string): Promise<BrowserPreparation> {
    this.prepared.push(worktreePath);
    const readiness = await this.readiness(worktreePath);
    const env = { PLAYWRIGHT_BROWSERS_PATH: this.root };
    if (readiness.state !== 'missing') return { env, install: null, readiness };
    return {
      env,
      install: { file: 'node', args: [`${readiness.playwright}/cli.js`, 'install', 'chromium'] },
      readiness,
    };
  }
}
