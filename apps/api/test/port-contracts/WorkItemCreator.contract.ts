import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { registerWorkSignal } from '../../src/dispatch/core/ports/WorkSignal.port.js';
import { registerOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { FakeWorkSignal } from '../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { registerFunctionalAreaCatalog } from '../../src/work-tracking/core/work-items/ports/FunctionalAreaCatalog.port.js';
import { registerWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemCreatorService } from '../../src/work-tracking/core/work-items/work-item-creator.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  contractOrgDirectory,
  type WorkItemPortsHarness,
  workItemInput,
} from './WorkItemPorts.harness.js';

export function describeWorkItemCreatorContract(
  name: string,
  factory: () => Promise<WorkItemPortsHarness>,
): void {
  describe(`WorkItemCreator — ${name}`, () => {
    let harness: WorkItemPortsHarness;
    const orgs = contractOrgDirectory();
    let used: string[] = [];
    const creator = new WorkItemCreatorService();
    const actor = person('auth0|ada');
    const org = () => {
      const result = orgs.add();
      used.push(result.customerId);
      return result;
    };
    beforeAll(async () => {
      harness = await factory();
      registerWorkItemStore(harness.store);
      registerOrgDirectory(orgs.directory);
      registerWorkSignal(new FakeWorkSignal());
      registerFunctionalAreaCatalog({
        functionalAreas: () => Promise.resolve({ areas: [], withoutCodeMap: [] }),
      });
    });
    afterEach(async () => {
      await harness.reset(used);
      used = [];
    });
    afterAll(async () => {
      await harness.teardown?.();
    });
    it('returns the original create answer after a later edit and survives a lost reply/restart', async () => {
      const o = org();
      const input = workItemInput(o, 'request');
      const opId = randomUUID();
      const first = await creator.create(input, actor, opId, EVERYONE);
      const item = await harness.store.findById(o.customerId, first.id, EVERYONE);
      if (item === null) throw new Error('No created item');
      await harness.store.update(
        o.customerId,
        first.id,
        { ...input, title: 'Edited later' },
        item.updatedAt,
      );
      const restarted = new WorkItemCreatorService();
      expect(await restarted.create(input, actor, opId, EVERYONE)).toEqual(first);
      expect(await harness.store.findByIds(o.customerId, EVERYONE)).toHaveLength(1);
    });
    it('checks receipts before validation or org resolution, and refuses changed payloads or actors', async () => {
      const o = org();
      const input = workItemInput(o, 'request');
      const opId = randomUUID();
      const first = await creator.create(input, actor, opId, EVERYONE);
      registerOrgDirectory(contractOrgDirectory().directory);
      expect(await creator.create(input, actor, opId, EVERYONE)).toEqual(first);
      await expect(
        creator.create({ ...input, title: 'Different' }, actor, opId, EVERYONE),
      ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      await expect(
        creator.create(input, person('auth0|other'), opId, EVERYONE),
      ).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      registerOrgDirectory(orgs.directory);
    });
    it('deduplicates concurrent retry atomically, including a new service instance', async () => {
      const o = org();
      const input = workItemInput(o, 'request');
      const opId = randomUUID();
      const [one, two] = await Promise.all([
        creator.create(input, actor, opId, EVERYONE),
        new WorkItemCreatorService().create(input, actor, opId, EVERYONE),
      ]);
      expect(one).toEqual(two);
      expect(await harness.store.findByIds(o.customerId, EVERYONE)).toHaveLength(1);
      const next = await creator.create(input, actor, randomUUID(), EVERYONE);
      expect(next.number).toBe(one.number + 1);
    });
    it('does not receipt a refused create, so the same operation can succeed after its input is corrected', async () => {
      const o = org();
      const input = workItemInput(o, 'request');
      const opId = randomUUID();
      await expect(
        creator.create({ ...input, projectIds: [randomUUID()] }, actor, opId, EVERYONE),
      ).rejects.toHaveProperty('problems');
      expect(await harness.store.findByIds(o.customerId, EVERYONE)).toEqual([]);
      expect((await creator.create(input, actor, opId, EVERYONE)).number).toBe(1);
    });
    it('scopes operation ids to the customer', async () => {
      const o = org(),
        other = org();
      const opId = randomUUID();
      const one = await creator.create(workItemInput(o, 'request'), actor, opId, EVERYONE);
      const two = await creator.create(workItemInput(other, 'request'), actor, opId, EVERYONE);
      expect(one.id).not.toBe(two.id);
      expect(one.number).toBe(1);
      expect(two.number).toBe(1);
    });
  });
}
