// The IScopeContextResolver port CONTRACT: a change request's place in the org tree, every id
// paired with the NAME the tree gives it. A dashboard grouped by an id plots UUIDs, so the
// resolver returning both is the contract, not a convenience. Run once against the fake (in
// `pnpm check`, ScopeContextResolver.fake.spec.ts) and once against PrismaScopeContextResolver on
// the e2e database (in `check:all`,
// test/e2e/change-requests/scope-context-resolver.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ScopeContext } from '../../src/change-requests/core/domain/workflow.js';
import type { IScopeContextResolver } from '../../src/change-requests/core/ports/ScopeContextResolver.port.js';
import { ChangeRequestNotFoundError } from '../../src/shared/core/domain/errors.js';

export interface ScopeContextResolverContractHarness {
  port: IScopeContextResolver;
  // A change request in a repository of the adapter's tree, and that tree's ids and names as the
  // adapter's own storage holds them, read level by level.
  seedCr(): Promise<{ crId: string; expected: ScopeContext }>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

const LEVELS = ['repository', 'project', 'product', 'customer', 'client'] as const;

export function describeScopeContextResolverContract(
  name: string,
  factory: () => Promise<ScopeContextResolverContractHarness>,
): void {
  describe(`IScopeContextResolver contract — ${name}`, () => {
    let h: ScopeContextResolverContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it("walks the CR's tree: every level's id, paired with its name", async () => {
      const { crId, expected } = await h.seedCr();
      const ctx = await h.port.resolve(crId);
      expect(ctx).toEqual(expected);
      expect(ctx.changeRequestId).toBe(crId);
      for (const level of LEVELS) {
        const id = ctx[`${level}Id`];
        const named = ctx[`${level}Name`];
        expect(typeof named).toBe('string');
        expect(named).not.toBe('');
        expect(named).not.toBe(id);
      }
    });

    it('an unknown change request throws ChangeRequestNotFoundError', async () => {
      await expect(h.port.resolve(randomUUID())).rejects.toBeInstanceOf(ChangeRequestNotFoundError);
    });
  });
}
