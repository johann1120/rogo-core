import type { CrProgressProjection } from '../../src/change-requests/core/ports/CrStateReader.port.js';
import {
  bugFieldsStore,
  epicFieldsStore,
  initiativeFieldsStore,
  requestFieldsStore,
  techDebtFieldsStore,
} from '../../src/work-tracking/infrastructure/data/prisma/work-items/kind-fields.js';
import { PrismaWorkItemStore } from '../../src/work-tracking/infrastructure/data/prisma/work-items/PrismaWorkItemStore.js';
import { workItemStoreClientStub } from './WorkItemStore.client-stub.js';
export function prismaClientStubWorkItemPortsHarness() {
  const { client, reset, failReceipt } = workItemStoreClientStub();
  return {
    store: new PrismaWorkItemStore(
      client,
      {
        initiative: initiativeFieldsStore,
        epic: epicFieldsStore,
        request: requestFieldsStore,
        bug: bugFieldsStore,
        tech_debt: techDebtFieldsStore,
      },
      () => Promise.resolve(new Map<string, CrProgressProjection>()),
    ),
    reset,
    failReceipt,
  };
}
