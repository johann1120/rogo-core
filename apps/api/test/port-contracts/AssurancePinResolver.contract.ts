// The IAssurancePinResolver port CONTRACT: the operator's level pin (review-levels Phase 2,
// §"Escape hatch"). One escape hatch, two scopes, most specific wins — change request, then its
// repository, then nothing — the same precedence as `activity_agents`. A stored value outside
// {1, 2, 3} degrades to unpinned at its scope and the walk goes on, so the derived rule decides:
// never a fourth level, never a failed gate. Run once against the fake (in `pnpm check`,
// AssurancePinResolver.fake.spec.ts) and once against PrismaAssurancePinResolver on the e2e
// database (in `check:all`, test/e2e/change-requests/assurance-pin-resolver.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { IAssurancePinResolver } from '../../src/change-requests/core/ports/AssurancePinResolver.port.js';

export interface AssurancePinResolverContractHarness {
  port: IAssurancePinResolver;
  // A change request in a repository of its own, each scope's pin stored as given — an
  // out-of-range number included, as a stray row would hold it.
  seed(pins: { cr: number | null; repository: number | null }): Promise<string>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

export function describeAssurancePinResolverContract(
  name: string,
  factory: () => Promise<AssurancePinResolverContractHarness>,
): void {
  describe(`IAssurancePinResolver contract — ${name}`, () => {
    let h: AssurancePinResolverContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('is null when nothing is pinned', async () => {
      const crId = await h.seed({ cr: null, repository: null });
      await expect(h.port.resolve(crId)).resolves.toBeNull();
    });

    it('takes the repository pin when the CR has none', async () => {
      const crId = await h.seed({ cr: null, repository: 3 });
      await expect(h.port.resolve(crId)).resolves.toBe(3);
    });

    it('lets the CR pin beat its repository', async () => {
      const crId = await h.seed({ cr: 1, repository: 3 });
      await expect(h.port.resolve(crId)).resolves.toBe(1);
    });

    it('treats an out-of-range value as unpinned and keeps walking', async () => {
      const crId = await h.seed({ cr: 7, repository: 2 });
      await expect(h.port.resolve(crId)).resolves.toBe(2);
    });

    it('is null when every stored pin is out of range', async () => {
      const crId = await h.seed({ cr: 0, repository: 4 });
      await expect(h.port.resolve(crId)).resolves.toBeNull();
    });

    it('fails loud on a change request that does not exist', async () => {
      await expect(h.port.resolve(randomUUID())).rejects.toThrow(/not found/);
    });
  });
}
