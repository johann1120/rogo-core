import { describe, expect, it } from 'vitest';
import type { Grants } from '../../src/organization/core/ports/Grants.port.js';
import { decisionFor } from '../../src/organization/core/ports/Grants.port.js';
import type { GrantPlace, Place, Role } from '../../src/shared/core/domain/permission.js';

interface Fixture {
  grants: Grants;
  give: (role: Role, place: GrantPlace) => Promise<void> | void;
  revoke: () => Promise<void> | void;
  fail: () => void;
}

export function describeGrants(name: string, setup: () => Promise<Fixture> | Fixture) {
  const subject: Place = { clientId: 'a', customerId: 'b', productId: 'c', projectId: 'd' };
  const cases: [GrantPlace, Place][] = [
    [
      { kind: 'client', id: 'a' },
      { ...subject, clientId: 'other' },
    ],
    [
      { kind: 'customer', id: 'b' },
      { ...subject, customerId: 'other' },
    ],
    [
      { kind: 'product', id: 'c' },
      { ...subject, productId: 'other' },
    ],
    [
      { kind: 'project', id: 'd' },
      { ...subject, projectId: 'other' },
    ],
  ];
  describe(name, () => {
    it.each(cases)('applies %j only to its descendants', async (place, other) => {
      const { grants, give, revoke, fail } = await setup();
      await give('requester', place);
      const view = await grants.read('known');
      expect(view.placesWith('cr.answer')).toEqual([place]);
      expect(await decisionFor(view, 'cr.answer', subject)).toBe(200);
      expect(await decisionFor(view, 'work.manage', subject)).toBe(403);
      expect(await decisionFor(view, 'work.edit', other)).toBe(404);
      expect(await decisionFor(view, 'work.view', null)).toBe(404);
      expect(await decisionFor(view, 'rogo.view', 'everything')).toBe(403);
      expect(await decisionFor(await grants.read('unknown'), 'work.view', subject)).toBe(404);
      await revoke();
      expect(await decisionFor(await grants.read('known'), 'work.view', subject)).toBe(404);
      fail();
      await expect(grants.read('known')).rejects.toThrow();
    });
    it('never treats a missing subject as global access', async () => {
      const { grants, give } = await setup();
      await give('super_admin', { kind: 'everything' });
      const view = await grants.read('known');
      expect(await decisionFor(view, 'rogo.admin', 'everything')).toBe(200);
      expect(await decisionFor(view, 'work.view', null)).toBe(404);
    });
    it('never promotes a project role to its product', async () => {
      const { grants, give } = await setup();
      await give('viewer', { kind: 'customer', id: 'b' });
      await give('engineer', { kind: 'project', id: 'd' });
      const view = await grants.read('known');
      expect(await decisionFor(view, 'cr.process', subject)).toBe(200);
      expect(await decisionFor(view, 'cr.process', { customerId: 'b', productId: 'c' })).toBe(403);
      expect(await decisionFor(view, 'cr.process', 'anywhere')).toBe(200);
    });
  });
}
