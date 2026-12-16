// The shared contract of IBrowserProvisioner (_plans/browser-provisioner-service.md 1.3), run
// against the fake and the Playwright adapter. Nothing is started: readiness is read, never run.

import { beforeEach, describe, expect, it } from 'vitest';
import type { IBrowserProvisioner } from '../../src/change-requests/core/ports/BrowserProvisioner.port.js';

export type WorktreeKind =
  | 'no_playwright' // the worktree has no Playwright
  | 'present' // its revision is in the root
  | 'absent' // its revision is not
  | 'unreadable'; // its pins cannot be read

export interface BrowserProvisionerHarness {
  provisioner: IBrowserProvisioner;
  root: string;
  revision: string;
  worktree: (kind: WorktreeKind) => Promise<string>;
}

export function browserProvisionerContract(
  name: string,
  factory: () => Promise<BrowserProvisionerHarness>,
): void {
  describe(`Browser provisioner — ${name}`, () => {
    let h: BrowserProvisionerHarness;
    beforeEach(async () => {
      h = await factory();
    });

    it('no Playwright: not_needed, no install, the root still on the env', async () => {
      const worktree = await h.worktree('no_playwright');
      expect(await h.provisioner.readiness(worktree)).toEqual({ state: 'not_needed' });
      const prepared = await h.provisioner.prepare(worktree);
      expect(prepared.install).toBeNull();
      expect(prepared.env).toEqual({ PLAYWRIGHT_BROWSERS_PATH: h.root });
    });

    it('present: ready at its revision, and prepare names no install', async () => {
      const worktree = await h.worktree('present');
      const readiness = await h.provisioner.readiness(worktree);
      expect(readiness).toMatchObject({ state: 'ready', root: h.root, revision: h.revision });
      const prepared = await h.provisioner.prepare(worktree);
      expect(prepared.install).toBeNull();
      expect(prepared.readiness.state).toBe('ready');
      expect(prepared.env).toEqual({ PLAYWRIGHT_BROWSERS_PATH: h.root });
    });

    it('absent: missing at its revision, with the worktree Playwright install command', async () => {
      const worktree = await h.worktree('absent');
      expect(await h.provisioner.readiness(worktree)).toMatchObject({
        state: 'missing',
        root: h.root,
        revision: h.revision,
      });
      const prepared = await h.provisioner.prepare(worktree);
      expect(prepared.install?.args.slice(-2)).toEqual(['install', 'chromium']);
      expect(prepared.env).toEqual({ PLAYWRIGHT_BROWSERS_PATH: h.root });
    });

    it('unreadable pins: missing with revision null, and the install still named', async () => {
      const worktree = await h.worktree('unreadable');
      expect(await h.provisioner.readiness(worktree)).toMatchObject({
        state: 'missing',
        revision: null,
      });
      expect((await h.provisioner.prepare(worktree)).install).not.toBeNull();
    });
  });
}
