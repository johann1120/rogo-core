import { ComposedTicketWork } from '../../src/infrastructure/ticket-work.js';
import type { ISystemStore } from '../../src/organization/core/identity/ports/SystemStore.port.js';
import type { IOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { FakeTicketBoards } from '../../src/product/core/ports/__fakes__/FakeTicketBoards.js';
import { FakeTicketPreviews } from '../../src/product/core/ports/__fakes__/FakeTicketPreviews.js';
import { FakeTicketTriageFailures } from '../../src/product/core/ports/__fakes__/FakeTicketTriageFailures.js';
import { FakeTicketTriageJudge } from '../../src/product/core/ports/__fakes__/FakeTicketTriageJudge.js';
import { FakeTicketTriageStore } from '../../src/product/core/ports/__fakes__/FakeTicketTriageStore.js';
import { FakeTicketWorkLinks } from '../../src/product/core/ports/__fakes__/FakeTicketWorkLinks.js';
import { InMemoryTicketBoardConnections } from '../../src/product/core/ports/__fakes__/InMemoryTicketBoardConnections.js';
import {
  registerTicketBoardAdmin,
  resetTicketBoardAdmin,
} from '../../src/product/core/ports/TicketBoardAdmin.port.js';
import {
  registerTicketBoardConnections,
  resetTicketBoardConnections,
} from '../../src/product/core/ports/TicketBoardConnections.port.js';
import {
  registerTicketBoardControls,
  resetTicketBoardControls,
} from '../../src/product/core/ports/TicketBoardControls.port.js';
import {
  registerTicketBoards,
  resetTicketBoards,
} from '../../src/product/core/ports/TicketBoards.port.js';
import {
  registerTicketTriageJudge,
  resetTicketTriageJudge,
} from '../../src/product/core/ports/TicketTriageJudge.port.js';
import {
  registerTicketTriageStore,
  resetTicketTriageStore,
} from '../../src/product/core/ports/TicketTriageStore.port.js';
import {
  registerTicketWork,
  resetTicketWork,
} from '../../src/product/core/ports/TicketWork.port.js';
import { TicketBoardAdminService } from '../../src/product/core/tickets/TicketBoardAdminService.js';
import { TicketStatusMirror } from '../../src/product/core/tickets/TicketStatusMirror.js';
import { TicketTriagePreview } from '../../src/product/core/tickets/TicketTriagePreview.js';
import {
  registerTicketProposalFacts,
  resetTicketProposalFacts,
  TicketProposalFacts,
} from '../../src/product/core/tickets/ticket-proposal-facts.js';
import { SecretBox } from '../../src/shared/core/domain/secrets.js';
import { FakeSweepCursors } from '../../src/shared/core/ports/__fakes__/FakeSweepCursors.js';
import { FakeSweepLeases } from '../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';

export const TEST_CONNECTOR_KEY = 'the connector key of the specs';

export function testTicketBoards(org: IOrgDirectory, systems: ISystemStore) {
  const secrets = new SecretBox(TEST_CONNECTOR_KEY);
  const boards = new FakeTicketBoards();
  registerTicketBoards(boards);
  const connections = new InMemoryTicketBoardConnections();
  registerTicketBoardConnections(connections);
  const work = new ComposedTicketWork({
    systemOf: async (systemId) => (await systems.byIds([systemId]))[0] ?? null,
    workItemLink: (displayNumber) => `http://web.test/work-items?item=${displayNumber}`,
  });
  registerTicketWork(work);
  const triage = new FakeTicketTriageStore();
  registerTicketTriageStore(triage);
  const judge = new FakeTicketTriageJudge();
  registerTicketTriageJudge(judge);
  const failures = new FakeTicketTriageFailures();
  registerTicketBoardAdmin(
    new TicketBoardAdminService({
      connections,
      boards,
      secrets,
      scope: { directory: org, work },
      failures,
    }),
  );
  const leases = new FakeSweepLeases();
  const previews = new FakeTicketPreviews();
  const links = new FakeTicketWorkLinks();
  registerTicketProposalFacts(
    new TicketProposalFacts({
      links: () => links,
      triage: () => triage,
      connections: () => connections,
    }),
  );
  const common = {
    connections,
    boards,
    work,
    scope: { directory: org, work },
    links,
    maxNewItemsPerDay: () => Promise.resolve(10),
  };
  const events: unknown[] = [];
  const mirror = new TicketStatusMirror({
    ...common,
    cursors: new FakeSweepCursors(),
    report: (connectionId, workItemId, reason) => {
      events.push({ connectionId, workItemId, reason });
    },
  });
  registerTicketBoardControls(
    new TicketTriagePreview(
      {
        ...common,
        mirror,
        judge,
        store: triage,
        failures,
        summaryMaxLength: () => Promise.resolve(80),
        reminderDays: () => Promise.resolve(3),
        maxAttempts: () => Promise.resolve(3),
        waitAfterEditMinutes: () => Promise.resolve(0),
        log: (entry) => {
          events.push(entry);
        },
      },
      mirror,
      previews,
      leases,
    ),
  );
  return {
    secrets,
    boards,
    connections,
    work,
    triage,
    judge,
    leases,
    links,
    previews,
    events,
    failures,
  };
}

export function resetTestTicketBoards(): void {
  resetTicketBoardControls();
  resetTicketBoards();
  resetTicketBoardConnections();
  resetTicketWork();
  resetTicketTriageStore();
  resetTicketTriageJudge();
  resetTicketBoardAdmin();
  resetTicketProposalFacts();
}
