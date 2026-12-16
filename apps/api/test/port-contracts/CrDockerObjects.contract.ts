// The CrDockerObjects port CONTRACT (box-disk-maintenance 5.8): what every
// adapter must do with labelled Docker objects — list exactly the objects
// carrying every label asked for, with all their labels and a creation time;
// remove one; remove it again without complaint. Run against the fake in
// `pnpm check` (CrDockerObjects.fake.spec.ts) and against the docker CLI on a
// real daemon in `check:all`
// (test/e2e/change-requests/cr-docker-objects.contract.e2e.spec.ts), on a set
// of objects the run creates under a label unique to it and removes after.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  CR_DOCKER_KINDS,
  type CrDockerKind,
  type CrDockerObjects,
} from '../../src/change-requests/core/ports/CrDockerObjects.port.js';

const byText = (x: string, y: string): number => x.localeCompare(y);

export interface CrDockerObjectsContractHarness {
  port: CrDockerObjects;
  // Creates one object of `kind` carrying `labels`; its id as the port
  // addresses it (a volume's name).
  create(kind: CrDockerKind, labels: Record<string, string>): Promise<string>;
  // Whether the object still exists, asked around the port.
  exists(kind: CrDockerKind, id: string): Promise<boolean>;
  // Removes whatever the run left, whatever the port did.
  teardown?(): Promise<void>;
}

export function describeCrDockerObjectsContract(
  name: string,
  factory: () => Promise<CrDockerObjectsContractHarness>,
  options: { skip?: boolean } = {},
): void {
  describe.skipIf(options.skip === true)(`CrDockerObjects contract — ${name}`, () => {
    let h: CrDockerObjectsContractHarness;
    // One label value per run: nothing outside this run can carry it.
    const run = `contract-${randomUUID()}`;
    const stack = `rogo-contract-${run.slice(-8)}`;
    const crA = randomUUID();
    const crB = randomUUID();
    const ids = new Map<string, string>();
    const at = (kind: CrDockerKind, which: string): string => {
      const id = ids.get(`${kind}:${which}`);
      if (id === undefined) throw new Error(`no ${kind} ${which}`);
      return id;
    };

    beforeAll(async () => {
      h = await factory();
      for (const kind of CR_DOCKER_KINDS) {
        const base = { 'rogo.contract-run': run };
        ids.set(
          `${kind}:a`,
          await h.create(kind, { ...base, 'rogo.stack': stack, 'rogo.cr-id': crA, 'rogo.cr': '7' }),
        );
        ids.set(
          `${kind}:b`,
          await h.create(kind, { ...base, 'rogo.stack': stack, 'rogo.cr-id': crB }),
        );
        ids.set(
          `${kind}:other-stack`,
          await h.create(kind, { ...base, 'rogo.stack': `${stack}-other`, 'rogo.cr-id': crA }),
        );
        ids.set(`${kind}:unlabelled`, await h.create(kind, { ...base }));
      }
    }, 300_000);

    afterAll(async () => {
      await h.teardown?.();
    }, 300_000);

    it.each(
      CR_DOCKER_KINDS,
    )('%s: lists exactly what carries every label asked for', async (kind) => {
      const one = await h.port.list(kind, { 'rogo.stack': stack, 'rogo.cr-id': crA });
      expect(one.map((o) => o.id)).toEqual([at(kind, 'a')]);
      const stackWide = await h.port.list(kind, { 'rogo.stack': stack });
      expect(stackWide.map((o) => o.id).toSorted(byText)).toEqual(
        [at(kind, 'a'), at(kind, 'b')].toSorted(byText),
      );
      expect(await h.port.list(kind, { 'rogo.stack': stack, 'rogo.cr-id': randomUUID() })).toEqual(
        [],
      );
    });

    // A creation time when Docker gives one (an image built `FROM scratch` alone has none).
    it.each(
      CR_DOCKER_KINDS,
    )('%s: carries every label it has, its kind and its creation time', async (kind) => {
      const [object] = await h.port.list(kind, { 'rogo.stack': stack, 'rogo.cr-id': crA });
      expect(object).toMatchObject({
        kind,
        id: at(kind, 'a'),
        labels: {
          'rogo.contract-run': run,
          'rogo.stack': stack,
          'rogo.cr-id': crA,
          'rogo.cr': '7',
        },
      });
      expect(object?.name).toEqual(expect.any(String));
      const createdAt = object?.createdAt ?? null;
      if (kind !== 'image') expect(createdAt).toBeInstanceOf(Date);
      if (createdAt !== null) expect(Number.isNaN(createdAt.getTime())).toBe(false);
    });

    it('answers that a daemon is there', async () => {
      expect(await h.port.available()).toBe(true);
    });

    // Containers before the rest: the port's caller removes in that order.
    it.each(CR_DOCKER_KINDS)('%s: removes one, and a second removal is no error', async (kind) => {
      const [object] = await h.port.list(kind, { 'rogo.stack': stack, 'rogo.cr-id': crA });
      if (object === undefined) throw new Error('nothing listed');
      await h.port.remove(object);
      expect(await h.exists(kind, object.id)).toBe(false);
      await expect(h.port.remove(object)).resolves.toBeUndefined();
      // The others are untouched.
      expect(await h.exists(kind, at(kind, 'b'))).toBe(true);
      expect(await h.exists(kind, at(kind, 'other-stack'))).toBe(true);
      expect(await h.exists(kind, at(kind, 'unlabelled'))).toBe(true);
    });
  });
}
