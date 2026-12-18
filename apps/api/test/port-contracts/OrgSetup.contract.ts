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
