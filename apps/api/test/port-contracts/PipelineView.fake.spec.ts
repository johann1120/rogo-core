// The PipelineView contract over the in-memory facts — the rows the fakes
// suite writes, read by FakePipelineFacts. The Prisma run is
// test/e2e/change-requests/pipeline-view.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';
import { afterAll } from 'vitest';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { FakePipelineFacts } from '../../src/change-requests/core/pipeline/in-flight/__fakes__/FakePipelineFacts.js';
import {
  registerCrControlInputs,
  resetCrControlInputs,
} from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import {
  registerCrEvidence,
  resetCrEvidence,
} from '../../src/change-requests/core/ports/CrEvidence.port.js';
import { CrStoreControlInputs } from '../../src/change-requests/core/state/cr-store-control-inputs.js';
import { CrStoreEvidence } from '../../src/change-requests/core/state/cr-store-evidence.js';
import {
  createFakeCrDocument,
  FakeCrStore,
  seedFakeCrEvidence,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { placeFixtureRecords } from '../_helpers/projected-cr-fixture.js';
import { projectPipelineWriter } from '../_helpers/projected-pipeline-writer.js';

// Where a fixture's run is against its stop: waiting at it, past it after a release, or before it.
function stopStateOf(input: { stoppedAt?: Date | null; releasedAt?: Date | null }) {
  if (input.stoppedAt != null) return 'arrived' as const;
  return input.releasedAt == null ? ('before' as const) : ('left' as const);
}

import { describePipelineViewContract } from './PipelineView.contract.js';

// What `activities.mode` says of each type the contract runs.
const MODES: [string, 'agent' | 'system'][] = [
  ['solution_architect', 'agent'],
  ['design_review_l2', 'agent'],
  ['developer', 'agent'],
  ['cr_reviewer', 'agent'],
  ['cr_closer', 'system'],
];

describePipelineViewContract('FakePipelineFacts', () => {
  const store = createInMemoryStore();
  const crStore = new FakeCrStore(store);
  registerCrEvidence(new CrStoreEvidence(() => crStore));
  registerCrControlInputs(new CrStoreControlInputs(() => crStore));
  for (const [activityType, mode] of MODES) {
    store.activities.set(activityType, {
      activityType,
      displayName: activityType,
      description: null,
      mode,
      role: 'agent',
      structuredContract: null,
      outputShape: 'document',
      contextRequirements: {},
      promptTemplatePath: null,
      sortOrder: 0,
      isActive: true,
      createdAt: new Date(0),
    });
  }
  const repositoryId = randomUUID();
  let crNumber = 0;
  const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };

  const harness: import('./PipelineView.contract.js').PipelineViewContractHarness = {
    facts: new FakePipelineFacts(store),
    repositoryId,
    write: {
      changeRequest: (input) => {
        crNumber += 1;
        const id = randomUUID();
        store.changeRequests.set(id, {
          id,
          repositoryId,
          crNumber,
          slug: `cr-${String(crNumber)}`,
          title: `CR ${String(crNumber)}`,
          description: null,
          status: input.status,
          kind: null,
          targetBranch: 'main',
          autoMerge: true,
          featureBranchName: null,
          worktreePath: null,
          prUrl: input.prUrl ?? null,
          briefSha: input.briefSha ?? null,
          baseSha: input.baseSha ?? null,
          stopAfter: input.stopAfter ?? null,
          stoppedAt: input.stoppedAt ?? null,
          releasedBy: input.releasedBy ?? null,
          releasedAt: input.releasedAt ?? null,
          createdBy: null,
          metadata: {
            areas: (input.areas ?? []).map((area, i) => ({
              area,
              role: i === 0 ? 'primary' : 'touched',
            })),
          },
          createdAt: input.createdAt,
          updatedAt: input.createdAt,
          revision: 0,
          startedAt: input.startedAt ?? null,
          completedAt: input.completedAt ?? null,
          pausedAt: input.pausedAt ?? null,
        });
        if (input.startedAt != null) {
          store.crDefinitions.set(id, { ...definition, hash: hashDefinitions(definition) });
        }
        // The stop as the CR store holds it (one-cr-store 7.6): set at the start, and where the run
        // is against it.
        createFakeCrDocument(store, id, { generation: 0, status: input.status });
        const doc = store.crDocuments.get(id);
        if (doc !== undefined && input.stopAfter != null) {
          store.crDocuments.set(id, {
            ...doc,
            view: {
              control: {
                stop: {
                  after: input.stopAfter,
                  state: stopStateOf(input),
                  stepIndex: null,
                  epoch: input.stoppedAt == null && input.releasedAt == null ? 0 : 1,
                  arrivedAt: input.stoppedAt?.toISOString() ?? null,
                  leftAt: null,
                  passedAt: null,
                },
              },
            },
          });
        }
        // The declared status transition times: one move per stamp.
        const moves: [Date | null | undefined, typeof input.status][] = [
          [input.startedAt, 'design'],
          [input.pausedAt, 'paused'],
          [input.completedAt, 'completed'],
        ];
        for (const [occurredAt, toStatus] of moves) {
          if (occurredAt == null) continue;
          store.crStateTransitions.push({
            crId: id,
            fromStatus: 'draft',
            toStatus,
            reason: null,
            occurredAt,
          });
        }
        return Promise.resolve(id);
      },
      record: (changeRequestId, input) => {
        const id = randomUUID();
        store.activityRecords.set(id, {
          id,
          changeRequestId,
          phaseId: input.phaseId ?? null,
          activityType: input.activityType,
          agentId: null,
          status: input.status,
          attemptNumber: 1,
          maxAttempts: 3,
          inputData: {
            activityType: input.activityType,
            changeRequestId,
            phaseId: input.phaseId ?? null,
            stepKey: input.stepKey,
            parameters: input.cycle === undefined ? {} : { cycle: input.cycle },
          },
          outputData: input.outputData ?? null,
          errorMessage: input.errorMessage ?? null,
          correlationId: 'corr-contract',
          deliveredSha: input.deliveredSha ?? null,
          lastProgressAt: input.lastProgressAt ?? null,
          startedAt: input.startedAt,
          completedAt: input.completedAt ?? null,
          createdAt: input.startedAt,
          updatedAt: input.startedAt,
        });
        return Promise.resolve(id);
      },
      phase: (changeRequestId, input) => {
        const id = randomUUID();
        store.implementationPhases.set(id, {
          id,
          changeRequestId,
          phaseNumber: input.number,
          phaseName: `Phase ${String(input.number)}`,
          status: 'in_progress',
          description: null,
          commitSha: input.committed === true ? 'c'.repeat(40) : null,
        });
        if (input.superseded === true) store.supersededPhases.add(id);
        if (input.files !== undefined) {
          store.phaseChanges.set(id, {
            phaseId: id,
            parentSha: 'a'.repeat(40),
            sha: 'b'.repeat(40),
            files: input.files.map((f) => ({ op: 'M' as const, additions: 1, deletions: 0, ...f })),
            diff: '',
            truncated: false,
            createdAt: new Date(),
          });
        }
        return Promise.resolve(id);
      },
      ticket: (changeRequestId, input) => {
        const id = randomUUID();
        const cr = store.changeRequests.get(changeRequestId);
        store.interactiveTickets.set(id, {
          id,
          changeRequestId,
          phaseId: null,
          activityType: input.activityType,
          activityRecordId: randomUUID(),
          kind: input.kind,
          status: 'pending',
          outcome: null,
          comments: null,
          crNumber: cr?.crNumber ?? 0,
          crSlug: cr?.slug ?? '',
          repositoryId,
          worktreePath: '/fake/wt',
          branch: 'feature/x',
          stepKey: null,
          promptSeed: null,
          priorComments: [],
          assigneeUserId: null,
          correlationId: 'corr-contract',
          createdAt: input.createdAt,
          resolvedAt: null,
          resolvedByUserId: null,
        });
        return Promise.resolve(id);
      },
      event: (changeRequestId, input) => {
        store.eventLog.push({
          id: randomUUID(),
          eventType: input.type,
          changeRequestId,
          correlationId: 'corr-contract',
          occurredAt: input.occurredAt,
          entityType: 'change_request',
          entityId: input.phaseId ?? changeRequestId,
          eventData: input.data,
          createdAt: input.occurredAt,
        });
        return Promise.resolve();
      },
      session: (recordId, input) => {
        const id = randomUUID();
        store.agentSessions.set(id, {
          id,
          activityRecordId: recordId,
          agentId: randomUUID(),
          status: input.ended ? 'completed' : 'active',
          tokensInput: 0,
          tokensOutput: 0,
          apiCostUsd: input.costUsd,
          model: null,
          errorMessage: null,
          metadata: {},
          startedAt: new Date(),
          endedAt: input.ended ? new Date() : null,
        });
        return Promise.resolve();
      },
    },
  };
  return Promise.resolve(
    projectPipelineWriter(harness, (crId, fixture) => {
      store.crDefinitions.set(crId, {
        ...fixture.definition,
        hash: hashDefinitions(fixture.definition),
      });
      // Its records placed where the fixture's state names them (one-cr-store 8.4).
      placeFixtureRecords(
        store,
        fixture.projection.state,
        [...store.activityRecords.values()].filter((record) => record.changeRequestId === crId),
      );
      store.crProjections.set(crId, fixture.projection);
      for (const [id, evidence] of fixture.evidence)
        seedFakeCrEvidence(store, crId, {
          ...evidence,
          id,
          generation: fixture.projection.generation,
          key: id,
          createdAt: fixture.projection.updatedAt,
        });
      return Promise.resolve();
    }),
  );
});

afterAll(() => {
  resetCrEvidence();
  resetCrControlInputs();
});
