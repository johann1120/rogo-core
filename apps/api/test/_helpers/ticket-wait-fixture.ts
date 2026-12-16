import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { installStoredCrFixture } from './projected-cr-fixture.js';

// A scenario explicitly declares that this ticket is the workflow's current human wait.
export function installTicketWaitFixture(store: InMemoryStore, ticket: InteractiveTicketRow): void {
  const prior = store.changeRequests.get(ticket.changeRequestId);
  const now = ticket.createdAt;
  store.changeRequests.set(ticket.changeRequestId, {
    id: ticket.changeRequestId,
    repositoryId: ticket.repositoryId,
    crNumber: ticket.crNumber,
    slug: ticket.crSlug,
    title: 'Waiting ticket fixture',
    description: null,
    kind: null,
    targetBranch: 'main',
    autoMerge: true,
    featureBranchName: ticket.branch,
    worktreePath: ticket.worktreePath,
    prUrl: null,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
    revision: 0,
    ...prior,
    status: 'blocked',
  });
  const definition = store.crDefinitions.get(ticket.changeRequestId) ?? {
    cr: buildDefaultDefinition('cr'),
    phase: buildDefaultDefinition('phase'),
  };
  const rows = ticket.phaseId === null ? definition.cr.steps : definition.phase.steps;
  if (
    !rows.some((row) =>
      row.kind === 'activity'
        ? row.activityType === ticket.activityType
        : row.kind === 'gate_cycle' &&
          row.config.validatorActivityTypes.includes(ticket.activityType),
    )
  ) {
    rows.push({
      id: 'fixture-human',
      stepIndex: rows.length,
      nextStepIndex: null,
      kind: 'activity',
      activityType: ticket.activityType,
      config: { statusOnEntry: 'design' },
    });
  }
  store.crDefinitions.set(ticket.changeRequestId, {
    ...definition,
    hash: hashDefinitions(definition),
  });
  installStoredCrFixture(store, ticket.changeRequestId);
}
