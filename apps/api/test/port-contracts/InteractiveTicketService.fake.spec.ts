// The IInteractiveTicketService contract against the in-memory fake — part
// of `pnpm check`. Its Prisma twin is
// test/e2e/agent-execution/interactive-ticket-service.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import { FakeCrChangeNotifier } from '../../src/shared/core/ports/__fakes__/FakeCrChangeNotifier.js';
import { FakeInteractiveTicketService } from '../../src/shared/core/ports/__fakes__/FakeInteractiveTicketService.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { contextFor, describePortContract } from './InteractiveTicketService.contract.js';

describePortContract('FakeInteractiveTicketService', () => {
  const store = createInMemoryStore();
  // Every ticket write bumps the CR's revision through this port (the seeded
  // CRs are not in the store, so the bump resolves null — the write still
  // goes through, which is the point).
  registerCrChangeNotifier(new FakeCrChangeNotifier(store));
  let crNumber = 0;
  return Promise.resolve({
    port: new FakeInteractiveTicketService(store),
    seedCr: () => {
      crNumber += 1;
      const changeRequestId = randomUUID();
      return Promise.resolve({ changeRequestId, context: contextFor(changeRequestId, crNumber) });
    },
    seedRecord: (cr, status) => {
      const id = randomUUID();
      const now = new Date();
      store.activityRecords.set(id, {
        id,
        changeRequestId: cr.changeRequestId,
        phaseId: null,
        activityType: cr.context.activityType,
        agentId: null,
        status,
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: null,
        outputData: null,
        errorMessage: null,
        correlationId: null,
        startedAt: now,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      return Promise.resolve(id);
    },
    recordOf: (id) => {
      const r = store.activityRecords.get(id);
      return Promise.resolve(r ? { status: r.status, errorMessage: r.errorMessage } : null);
    },
    reset: () => {
      store.interactiveTickets.clear();
      store.activityRecords.clear();
      return Promise.resolve();
    },
    teardown: () => {
      resetCrChangeNotifier();
      return Promise.resolve();
    },
  });
});
