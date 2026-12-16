// C31 (plan-review-on-the-shared-doer-reviewer-base 2.5), finalize: a structured step resolved
// interactively is finished from its committed `result.json` — the BARE SUBMISSION. A committed
// file that holds the delivery instead (the record around a `payload`) is finished from the payload
// it carries, as a defensive measure: the same record comes out either way, and nothing of the
// pasted record (its `forWorkflow`, `delivered`, `identity`) is read as the submission.
//
// The set-up is `contract-finalize.spec.ts`'s: an interactively hosted design triage.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { nullDesignTriagePayload } from '../../../src/change-requests/core/activities/design-triage/null-payload.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  registerActivityCatalog,
  resetActivityCatalog,
} from '../../../src/change-requests/core/ports/ActivityCatalog.port.js';
import {
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import {
  ContractRejectedError,
  finalizeContractOutput,
} from '../../../src/change-requests/core/reconcile/contract-finalize.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeActivityCatalog } from '../../../src/shared/core/ports/__fakes__/FakeActivityCatalog.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const CR_ID = 'cr-1';
const RECORD_ID = 'record-1';

function ticket(over: Partial<InteractiveTicketRow> = {}): InteractiveTicketRow {
  return {
    id: 'ticket-1',
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'design_triage',
    activityRecordId: RECORD_ID,
    kind: 'auto_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 2,
    crSlug: 'add-license',
    repositoryId: 'repo-1',
    worktreePath: '/nonexistent/worktree',
    branch: 'feature/cr-1-fix',
    promptSeed: null,
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
    ...over,
  };
}

let store: InMemoryStore;
let persister: FakeArtifactPersister;
let priorOutputs: FakePriorOutputReader;
let git: FakeGitService;

// The record the session left behind: the accepted payload mirrored into the
// draft under `submitted`, and the notify step's placeholder shape still on it.
async function seedDraft(submitted?: unknown): Promise<void> {
  store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'design_triage',
    agentId: null,
    status: 'in_progress',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await persister.mergeOutputData(RECORD_ID, {
    shape: 'human_task',
    summary: 'Waiting on human verdict for design_triage',
    ...(submitted !== undefined && { submitted }),
  });
}

beforeEach(() => {
  resetStructuredContracts();
  registerActivityContracts();
  store = createInMemoryStore();
  persister = new FakeArtifactPersister(store);
  registerArtifactPersister(persister);
  registerActivityRecordRepository(new FakeActivityRecordRepository(store));
  registerStepCommentService(new TestStepComments(store));
  registerAuditEmitter(new FakeAuditEmitter());
  registerActivityCatalog(new FakeActivityCatalog(store));
  registerChangeRequestService(new FakeChangeRequestService(store));
  priorOutputs = new FakePriorOutputReader();
  registerPriorOutputReader(priorOutputs);
  registerDecisionMemory(new FakeDecisionMemory());
  registerDocumentCatalog(new FakeDocumentCatalog());
  git = new FakeGitService(store);
  registerGitService(git);

  store.activities.set('design_triage', {
    activityType: 'design_triage',
    displayName: 'Design triage',
    description: null,
    mode: 'interactive',
    role: 'design',
    outputShape: 'structured',
    contextRequirements: [
      { kind: 'prior_output', activity_type: 'request_intake' },
    ] as unknown as Record<string, unknown>,
    structuredContract: 'design_triage@1',
    promptTemplatePath: null,
    sortOrder: 1,
    isActive: true,
    createdAt: new Date(),
  });
  store.changeRequests.set(CR_ID, {
    id: CR_ID,
    title: 'Add license.md to root folder',
  } as never);
  // Nothing pinned — the derived rule decides the assurance level.
  registerAssurancePinResolver(new FakeAssurancePinResolver(store));
  // The intake the triage gate reads its requirement universe from.
  priorOutputs.set(CR_ID, 'request_intake', {
    submitted: { requirements: [{ id: 'R1' }], areas: [] },
  });
});

afterEach(() => {
  resetArtifactPersister();
  resetActivityRecordRepository();
  resetAssurancePinResolver();
  resetStepCommentService();
  resetAuditEmitter();
  resetActivityCatalog();
  resetChangeRequestService();
  resetPriorOutputReader();
  resetDecisionMemory();
  resetDocumentCatalog();
  resetGitService();
  resetStructuredContracts();
});

const TRIAGE = nullDesignTriagePayload('minimal');

// What a person might paste from the page instead of the submission: the level record.
const DELIVERY = {
  shape: 'structured',
  summary: 'design triage delivered',
  contractId: 'design_triage@1',
  identity: { contractId: 'design_triage@1', side: 'doer' },
  payload: TRIAGE,
  forWorkflow: { depth: 'full', assuranceLevel: 3 },
  delivered: { documents: ['elsewhere.md'] },
  documents: ['elsewhere.md'],
};

describe('finalizeContractOutput reads a committed result.json', () => {
  it('a bare payload is finished as the submission', async () => {
    await seedDraft(TRIAGE);

    const output = await finalizeContractOutput(ticket(), TRIAGE);

    expect(output?.shape).toBe('structured');
    expect(output?.payload).toMatchObject({ verdict: { depth: 'minimal' } });
    expect(output?.['depth']).toBe('minimal');
  });

  it('a delivery-shaped file is finished from the payload it carries — the same record', async () => {
    await seedDraft(TRIAGE);
    const bare = await finalizeContractOutput(ticket(), TRIAGE);
    await seedDraft(TRIAGE);

    const output = await finalizeContractOutput(ticket(), DELIVERY);

    expect(output).not.toBeNull();
    expect(output?.payload).toEqual(bare?.payload);
    // The routing is the contract's, from the payload — not the pasted record's `forWorkflow`.
    expect(output?.['depth']).toBe('minimal');
    expect(output?.payload).not.toHaveProperty('payload');
    expect(output?.payload).not.toHaveProperty('forWorkflow');
    expect(output?.payload).not.toHaveProperty('identity');
    expect(output?.documents).not.toContain('elsewhere.md');
    const persisted = await persister.readOutputData(RECORD_ID);
    expect(persisted?.['payload']).toEqual(bare?.payload);
  });

  it('a delivery whose payload fails its contract is still refused', async () => {
    await seedDraft(TRIAGE);
    await expect(
      finalizeContractOutput(ticket(), { ...DELIVERY, payload: { verdict: { depth: 'nope' } } }),
    ).rejects.toBeInstanceOf(ContractRejectedError);
  });
});
