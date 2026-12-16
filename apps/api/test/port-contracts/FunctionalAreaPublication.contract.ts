import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  FunctionalAreaDefinition,
  IFunctionalAreaPublication,
} from '../../src/governance/core/ports/FunctionalAreaPublication.port.js';
export interface FunctionalAreaPublicationHarness {
  publisher: IFunctionalAreaPublication;
  repositoryId: string;
  read(): Promise<readonly FunctionalAreaDefinition[]>;
  failNext(): void;
}
export function describeFunctionalAreaPublication(
  name: string,
  factory: () => FunctionalAreaPublicationHarness,
) {
  describe(`IFunctionalAreaPublication — ${name}`, () => {
    const definition = {
      id: 'payments',
      name: 'Payments',
      purpose: 'Charge and reconcile payments.',
      parent: null,
    };
    it('publishes the canonical definition, replays it and refuses conflicting creation', async () => {
      const h = factory(),
        input = {
          repositoryId: h.repositoryId,
          opId: randomUUID(),
          by: 'person:a',
          kind: 'create' as const,
          definition,
        };
      const first = await h.publisher.publish(input);
      expect(first.status).toBe('published');
      expect(await h.read()).toEqual([definition]);
      expect(await h.publisher.publish(input)).toEqual(first);
      await expect(
        h.publisher.publish({ ...input, definition: { ...definition, name: 'Different' } }),
      ).rejects.toThrow();
      expect(await h.read()).toEqual([definition]);
    });
    it('amends labels and moves a child to root without dropping other definitions', async () => {
      const h = factory(),
        input = {
          repositoryId: h.repositoryId,
          opId: randomUUID(),
          by: 'person:a',
          kind: 'create' as const,
          definition,
        };
      await h.publisher.publish(input);
      await h.publisher.publish({
        ...input,
        opId: randomUUID(),
        definition: {
          id: 'cards',
          name: 'Cards',
          purpose: 'Card payment handling.',
          parent: 'payments',
        },
      });
      await h.publisher.publish({
        ...input,
        opId: randomUUID(),
        kind: 'amend',
        definition: {
          id: 'cards',
          name: 'Card processing',
          purpose: 'Card payment handling.',
          parent: null,
        },
      });
      expect(await h.read()).toEqual(
        expect.arrayContaining([
          definition,
          { id: 'cards', name: 'Card processing', purpose: 'Card payment handling.', parent: null },
        ]),
      );
      expect(await h.read()).toHaveLength(2);
    });
    it('keeps unsuccessful publication from looking like a successful repository definition', async () => {
      const h = factory();
      h.failNext();
      await expect(
        h.publisher.publish({
          repositoryId: h.repositoryId,
          opId: randomUUID(),
          by: 'person:a',
          kind: 'create',
          definition,
        }),
      ).rejects.toThrow();
      expect(await h.read()).toEqual([]);
    });
    it('refuses invalid ids and unknown parents without writing the map', async () => {
      const h = factory(),
        input = {
          repositoryId: h.repositoryId,
          opId: randomUUID(),
          by: 'person:a',
          kind: 'create' as const,
          definition,
        };
      await expect(
        h.publisher.publish({ ...input, definition: { ...definition, id: 'NOT VALID' } }),
      ).rejects.toThrow();
      await expect(
        h.publisher.publish({ ...input, definition: { ...definition, parent: 'missing' } }),
      ).rejects.toThrow();
      expect(await h.read()).toEqual([]);
    });
  });
}
