import { randomUUID } from 'node:crypto';
import { workItemInputSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { RequestReads } from '../../src/work-tracking/core/ports/RequestReads.port.js';
import type { IWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';

interface Fixture {
  reads: RequestReads;
  store: Pick<IWorkItemStore, 'create'>;
}

export function describeRequestReads(name: string, setup: () => Fixture) {
  describe(`RequestReads — ${name}`, () => {
    it('returns bug fields only for a bug on each read and only in scope', async () => {
      const { reads, store } = setup();
      const scope = { customerId: randomUUID(), projectIds: [randomUUID()], me: null };
      const common = {
        customerId: scope.customerId,
        projectIds: scope.projectIds,
        clientId: randomUUID(),
        title: 'Export',
        description: 'Export data',
      };
      const fields = { expected: 'The file downloads.', severity: 'high' };
      const bug = await store.create(
        workItemInputSchema.parse({ ...common, kind: 'bug', status: 'done', ...fields }),
        null,
      );
      const plain = await store.create(
        workItemInputSchema.parse({ ...common, kind: 'request' }),
        null,
      );
      const rows = await reads.current(scope, new Date(0), EVERYONE);
      expect(rows.find((row) => row.id === bug.id)).toMatchObject(fields);
      const detail = await reads.one(scope, bug.id, EVERYONE);
      expect(detail).toMatchObject(fields);
      for (const request of [
        await reads.one(scope, plain.id, EVERYONE),
        rows.find((row) => row.id === plain.id),
      ]) {
        expect(request).toMatchObject({ kind: 'request' });
        expect(request).not.toHaveProperty('expected');
        expect(request).not.toHaveProperty('severity');
      }
      const before = {
        completedAt: new Date(bug.updatedAt.getTime() + 1).toISOString(),
        id: randomUUID(),
      };
      expect(await reads.completedBefore(scope, before, 1, EVERYONE)).toMatchObject([fields]);
      expect(await reads.one({ ...scope, projectIds: [] }, bug.id, EVERYONE)).toBeNull();
      expect(await reads.one({ ...scope, customerId: randomUUID() }, bug.id, EVERYONE)).toBeNull();
    });
  });
}
