import { describe, expect, it } from 'vitest';
import { FakeGrants } from '../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { decisionFor, onRogoViewer, Viewer } from '../../../src/shared/core/domain/access-scope.js';

const A = 'customer-a';
const B = 'customer-b';

async function personWith(role: 'viewer' | 'engineer' | 'super_admin', where: string | object) {
  const grants = new FakeGrants().grant('ada', role, where as never);
  return Viewer.person('ada', await grants.read('ada'));
}

describe('Viewer', () => {
  it('a person held to places is restricted to them, per permission', async () => {
    const viewer = await personWith('viewer', { kind: 'project', id: 'p1' });
    expect(viewer.kind).toBe('person');
    expect(viewer.sub).toBe('ada');
    expect(viewer.restrictedTo()).toEqual([{ kind: 'project', id: 'p1' }]);
    expect(viewer.restrictedTo('cr.view')).toEqual([{ kind: 'project', id: 'p1' }]);
    expect(viewer.restrictedTo('work.edit')).toEqual([]);
    expect(viewer.isRestricted()).toBe(true);
    expect(viewer.isAdmin()).toBe(false);
    expect(await viewer.can('work.view', { customerId: A, projectId: 'p1' })).toBe(true);
    expect(await viewer.can('work.view', { customerId: A, projectId: 'p2' })).toBe(false);
    expect(await viewer.can('work.edit', { customerId: A, projectId: 'p1' })).toBe(false);
  });

  it('a person with a customer grant is still restricted; with none sees nothing', async () => {
    const customer = await personWith('engineer', A);
    expect(customer.restrictedTo()).toEqual([{ kind: 'customer', id: A }]);
    expect(customer.isRestricted()).toBe(true);
    expect(await customer.can('work.view', { customerId: A })).toBe(true);
    expect(await customer.can('work.view', { customerId: B })).toBe(false);
    const nobody = Viewer.person('cy', await new FakeGrants().read('cy'));
    expect(nobody.restrictedTo()).toEqual([]);
    expect(nobody.isRestricted()).toBe(true);
    expect(await nobody.can('work.view', { customerId: A })).toBe(false);
  });

  it('a person holding everything has no query scope and is an admin only with rogo.admin', async () => {
    const admin = await personWith('super_admin', '*');
    expect(admin.restrictedTo()).toBeUndefined();
    expect(admin.isRestricted()).toBe(false);
    expect(admin.isAdmin()).toBe(true);
    const engineer = await personWith('engineer', '*');
    expect(engineer.restrictedTo()).toBeUndefined();
    expect(engineer.isRestricted()).toBe(false);
    expect(engineer.isAdmin()).toBe(false);
  });

  it('a system is scoped to its customer and never restricted within it', async () => {
    const system = Viewer.system(A);
    expect(system.kind).toBe('system');
    expect(system.sub).toBeNull();
    expect(system.restrictedTo()).toEqual([{ kind: 'customer', id: A }]);
    expect(system.restrictedTo('cr.process')).toEqual([{ kind: 'customer', id: A }]);
    expect(system.isRestricted()).toBe(false);
    expect(system.isAdmin()).toBe(false);
    expect(await system.can('work.view', { customerId: A })).toBe(true);
    expect(await system.can('work.view', { customerId: B })).toBe(false);
    expect(await system.can('rogo.admin', 'everything')).toBe(false);
  });

  it('an operations system and Rogo itself see everything; Rogo carries its reason', async () => {
    for (const viewer of [Viewer.system(null), Viewer.rogo('the ticket sweep')]) {
      expect(viewer.restrictedTo()).toBeUndefined();
      expect(viewer.isRestricted()).toBe(false);
      expect(viewer.isAdmin()).toBe(true);
      expect(await viewer.can('work.view', { customerId: B })).toBe(true);
      expect(await viewer.can('rogo.admin', 'everything')).toBe(true);
    }
    expect(Viewer.rogo('the ticket sweep').reason).toBe('the ticket sweep');
    expect(Viewer.rogo('the ticket sweep').kind).toBe('rogo');
  });

  it('Rogo’s reason is reported once per run, on its first use', async () => {
    const said: string[] = [];
    let run = 'cr-1';
    onRogoViewer({
      run: () => run,
      report: (reason) => {
        said.push(`${run}: ${reason}`);
      },
    });
    try {
      const sweep = Viewer.rogo('the ticket sweep');
      expect(said).toEqual([]);
      sweep.restrictedTo();
      await sweep.can('work.view', { customerId: A });
      Viewer.rogo('the ticket sweep').placesWith('cr.view');
      Viewer.rogo('intake').restrictedTo();
      run = 'cr-2';
      sweep.restrictedTo();
      Viewer.system(null).restrictedTo();
      (await personWith('viewer', A)).restrictedTo();
      expect(said).toEqual(['cr-1: the ticket sweep', 'cr-1: intake', 'cr-2: the ticket sweep']);
    } finally {
      onRogoViewer();
    }
  });

  it('is the view a decision reads', async () => {
    const viewer = await personWith('viewer', { kind: 'project', id: 'p1' });
    expect(await decisionFor(viewer, 'cr.view', { customerId: A, projectId: 'p1' })).toBe(200);
    expect(await decisionFor(viewer, 'cr.process', { customerId: A, projectId: 'p1' })).toBe(403);
    expect(await decisionFor(viewer, 'cr.view', { customerId: A, projectId: 'p2' })).toBe(404);
    expect(await decisionFor(viewer, 'cr.view', null)).toBe(404);
    expect(await decisionFor(Viewer.system(A), 'cr.view', { customerId: B })).toBe(404);
  });
});
