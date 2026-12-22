import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IGitService } from '../../src/shared/core/ports/GitService.port.js';

export interface GitBaseCheckoutHarness {
  git: Pick<IGitService, 'openBaseCheckout' | 'removeBaseCheckout' | 'removeWorktree'>;
  repoId: string;
  crId: string;
  branch: string;
  worktreePath: string;
  baseSha: string;
  laterSha: string;
  unknownSha: string;
  present(checkoutPath: string): Promise<boolean>;
  close(): Promise<void>;
}

export function gitBaseCheckoutContract(
  name: string,
  create: () => Promise<GitBaseCheckoutHarness>,
): void {
  describe(`a change request’s base checkout — ${name}`, () => {
    let h: GitBaseCheckoutHarness;
    beforeEach(async () => {
      h = await create();
    });
    afterEach(async () => {
      await h.close();
    });

    it('opens a checkout of the commit beside the worktree, never the worktree itself', async () => {
      const checkout = await h.git.openBaseCheckout(h.repoId, h.crId, h.baseSha);
      expect(checkout.sha).toBe(h.baseSha);
      expect(checkout.path).not.toBe(h.worktreePath);
      expect(checkout.path.startsWith(`${h.worktreePath}.`)).toBe(true);
      expect(await h.present(checkout.path)).toBe(true);
    });

    it('opened again for the same change request, it is replaced at the new commit', async () => {
      const first = await h.git.openBaseCheckout(h.repoId, h.crId, h.baseSha);
      const second = await h.git.openBaseCheckout(h.repoId, h.crId, h.laterSha);
      expect(second.path).toBe(first.path);
      expect(second.sha).toBe(h.laterSha);
      expect(await h.present(second.path)).toBe(true);
    });

    it('removal takes it away, and is idempotent', async () => {
      await h.git.removeBaseCheckout(h.repoId, h.crId);
      const checkout = await h.git.openBaseCheckout(h.repoId, h.crId, h.baseSha);
      await h.git.removeBaseCheckout(h.repoId, h.crId);
      expect(await h.present(checkout.path)).toBe(false);
      await h.git.removeBaseCheckout(h.repoId, h.crId);
      expect(await h.present(checkout.path)).toBe(false);
    });

    it('removing the worktree sweeps a checkout left open', async () => {
      const checkout = await h.git.openBaseCheckout(h.repoId, h.crId, h.baseSha);
      await h.git.removeWorktree(h.repoId, h.crId, h.branch);
      expect(await h.present(checkout.path)).toBe(false);
    });

    it('refuses a commit it does not have, leaving nothing behind', async () => {
      const opened = await h.git.openBaseCheckout(h.repoId, h.crId, h.baseSha);
      await expect(h.git.openBaseCheckout(h.repoId, h.crId, h.unknownSha)).rejects.toThrow();
      expect(await h.present(opened.path)).toBe(false);
    });
  });
}
