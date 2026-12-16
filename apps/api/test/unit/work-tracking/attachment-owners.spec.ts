import { randomUUID } from 'node:crypto';
import { attachmentOwnerKindSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { AttachmentOwnerRegistry } from '../../../src/work-tracking/core/ports/AttachmentOwners.port.js';

describe('AttachmentOwners registry', () => {
  it('resolves every registered owner kind through its owner domain and leaves unknown owners absent', async () => {
    const owners = new AttachmentOwnerRegistry(),
      id = randomUUID(),
      customerId = randomUUID();
    for (const kind of attachmentOwnerKindSchema.options)
      owners.register(kind, (ownerId) => Promise.resolve(ownerId === id ? customerId : null));
    for (const kind of attachmentOwnerKindSchema.options) {
      expect(await owners.customerOf({ kind, id })).toBe(customerId);
      expect(await owners.customerOf({ kind, id: randomUUID() })).toBeNull();
    }
    expect(await new AttachmentOwnerRegistry().customerOf({ kind: 'feature', id })).toBeNull();
    expect(() => owners.register('feature', () => Promise.resolve(customerId))).toThrow(
      'already registered',
    );
  });
});
