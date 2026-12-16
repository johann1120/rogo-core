import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { IOrgWrites } from '../../src/organization/core/ports/OrgWrites.port.js';

export interface OrgWritesHarness {
  port: IOrgWrites;
  customerId: string;
  productId: string;
  otherProductId: string;
  teardown?(): Promise<void>;
}
export function describeOrgWritesContract(
  name: string,
  factory: () => OrgWritesHarness | Promise<OrgWritesHarness>,
) {
  describe(`OrgWrites — ${name}`, () => {
    it('replays creates and renames before stale checks and refuses payload reuse', async () => {
      const h = await factory();
      try {
        const input = {
          customerId: h.customerId,
          productId: h.productId,
          name: 'Pipeline',
          opId: randomUUID(),
        };
        const [created, retry] = await Promise.all([
          h.port.createProject(input),
          h.port.createProject(input),
        ]);
        expect(retry).toEqual(created);
        const rename = {
          customerId: h.customerId,
          projectId: created.id,
          name: 'Nexus',
          baseVersion: 1,
          opId: randomUUID(),
        };
        const renamed = await h.port.renameProject(rename);
        expect(renamed.version).toBe(2);
        expect(await h.port.createProject(input)).toEqual(created);
        expect(await h.port.renameProject(rename)).toEqual(renamed);
        await expect(h.port.createProject({ ...input, name: 'Different' })).rejects.toMatchObject({
          code: 'OP_MISMATCH',
        });
        await expect(h.port.renameProject({ ...rename, name: 'Different' })).rejects.toMatchObject({
          code: 'OP_MISMATCH',
        });
        await expect(h.port.renameProject({ ...rename, opId: randomUUID() })).rejects.toMatchObject(
          { code: 'STALE' },
        );
      } finally {
        await h.teardown?.();
      }
    });
    it('refuses duplicate names within a product and another customer’s product/project', async () => {
      const h = await factory();
      try {
        const input = {
          customerId: h.customerId,
          productId: h.productId,
          name: 'Pipeline',
          opId: randomUUID(),
        };
        const created = await h.port.createProject(input);
        await expect(h.port.createProject({ ...input, opId: randomUUID() })).rejects.toMatchObject({
          code: 'NAME_TAKEN',
        });
        const second = await h.port.createProject({ ...input, name: 'Second', opId: randomUUID() });
        await expect(
          h.port.renameProject({
            customerId: h.customerId,
            projectId: second.id,
            name: 'Pipeline',
            baseVersion: 1,
            opId: randomUUID(),
          }),
        ).rejects.toMatchObject({ code: 'NAME_TAKEN' });
        await expect(
          h.port.createProject({ ...input, productId: h.otherProductId, opId: randomUUID() }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(
          h.port.renameProject({
            customerId: randomUUID(),
            projectId: created.id,
            name: 'Stolen',
            baseVersion: 1,
            opId: randomUUID(),
          }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      } finally {
        await h.teardown?.();
      }
    });
  });
}
