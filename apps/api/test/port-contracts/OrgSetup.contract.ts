import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { IOrgSetup } from '../../src/organization/core/ports/OrgSetup.port.js';

export function describeOrgSetupContract(name: string, factory: () => IOrgSetup) {
  describe(`OrgSetup — ${name}`, () => {
    it('creates each level once and answers the same node again', async () => {
      const port = factory();
      const [client, again] = await Promise.all([
        port.ensureClient({ name: 'Soltech' }),
        port.ensureClient({ name: 'Soltech' }),
      ]);
      expect([client.created, again.created].toSorted((a, b) => Number(a) - Number(b))).toEqual([
        false,
        true,
      ]);
      expect(again.id).toBe(client.id);
      const customer = await port.ensureCustomer({ clientId: client.id, name: 'NCR' });
      expect(customer.created).toBe(true);
      expect(await port.ensureCustomer({ clientId: client.id, name: 'NCR' })).toEqual({
        ...customer,
        created: false,
      });
      const product = await port.ensureProduct({ customerId: customer.id, name: 'Nexus' });
      expect(product.created).toBe(true);
      expect((await port.ensureProduct({ customerId: customer.id, name: 'Nexus' })).id).toBe(
        product.id,
      );
      const other = await port.ensureClient({ name: 'Other' });
      expect((await port.ensureCustomer({ clientId: other.id, name: 'NCR' })).id).not.toBe(
        customer.id,
      );
    });
    it('edits a level, keeps what is left out, and refuses a name its sibling has', async () => {
      const port = factory();
      const client = await port.ensureClient({ name: 'Soltech' });
      const customer = await port.ensureCustomer({ clientId: client.id, name: 'NCR' });
      await port.ensureCustomer({ clientId: client.id, name: 'Taken' });
      const at = { level: 'customer', id: customer.id } as const;
      await port.edit({ ...at, description: 'Kiosks' });
      expect(await port.edit({ ...at, name: 'NCR Voyix', isActive: false })).toEqual({
        id: customer.id,
        name: 'NCR Voyix',
        description: 'Kiosks',
        isActive: false,
      });
      expect(await port.edit({ ...at, name: 'NCR Voyix' })).toMatchObject({ isActive: false });
      await expect(port.edit({ ...at, name: 'Taken' })).rejects.toMatchObject({
        code: 'NAME_TAKEN',
      });
      await expect(
        port.edit({ level: 'product', id: randomUUID(), name: 'x' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
    it('deletes a level with what the preview counted, and only that', async () => {
      const port = factory();
      const client = await port.ensureClient({ name: 'Soltech' });
      const customer = await port.ensureCustomer({ clientId: client.id, name: 'NCR' });
      const product = await port.ensureProduct({ customerId: customer.id, name: 'Nexus' });
      const shown = await port.previewDelete('client', client.id);
      expect(shown).toEqual({
        name: 'Soltech',
        goesWith: {
          customers: 1,
          products: 1,
          projects: 0,
          repositories: 0,
          changeRequests: 0,
          activityAgents: 0,
          sites: 0,
          grants: 0,
        },
      });
      await port.ensureProduct({ customerId: customer.id, name: 'Later' });
      const at = { level: 'client', id: client.id } as const;
      await expect(port.remove({ ...at, ...shown })).rejects.toMatchObject({ code: 'STALE' });
      await port.remove({
        level: 'product',
        id: product.id,
        ...(await port.previewDelete('product', product.id)),
      });
      await expect(port.previewDelete('product', product.id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await port.remove({ ...at, ...(await port.previewDelete('client', client.id)) });
      await expect(port.previewDelete('client', client.id)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
    it('refuses a missing parent', async () => {
      const port = factory();
      await expect(
        port.ensureCustomer({ clientId: randomUUID(), name: 'NCR' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        port.ensureProduct({ customerId: randomUUID(), name: 'Nexus' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });
}
