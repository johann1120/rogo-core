// The interactive half of "same contract, both hosts".
//
// A structured activity resolved from a session used to leave a record with
// `shape: 'human_verdict'` and the accepted payload stranded under `submitted`
// — no `payload`, no rendered documents, and no hoisted routing. Every
// downstream consumer reads one of those three, so an interactively-hosted
// design triage was invisible to the panels, to `unwrapPriorOutput`, and to
// `runBranch`. These specs pin the finalize step that closes it.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { nullDesignTriagePayload } from '../../../src/change-requests/core/activities/design-triage/null-payload.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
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
  hoistedRouting,
} from '../../../src/change-requests/core/reconcile/contract-finalize.js';
import { DELIVERED_TREE_KEY } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import {
  getStructuredContract,
  registerStructuredContract,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';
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

describe('finalizeContractOutput', () => {
  it('turns a committed payload into the SAME record the headless path writes', async () => {
    await seedDraft(nullDesignTriagePayload('minimal'));

    const output = await finalizeContractOutput(ticket(), nullDesignTriagePayload('minimal'));

    expect(output).not.toBeNull();
    expect(output?.shape).toBe('structured');
    expect(output?.contractId).toBe('design_triage@1');
    // The payload — the thing every design-stage panel reads, and the thing
    // that used to be stranded under `submitted`.
    expect(output?.payload).toMatchObject({ verdict: { depth: 'minimal' } });

    const persisted = await persister.readOutputData(RECORD_ID);
    expect(persisted?.['shape']).toBe('structured');
    expect(persisted?.['payload']).toBeDefined();
  });

  it('hoists the depth to the top level, where consumers can see it', async () => {
    await seedDraft(nullDesignTriagePayload('minimal'));

    const output = await finalizeContractOutput(ticket(), nullDesignTriagePayload('minimal'));

    expect(output?.['depth']).toBe('minimal');
    // `hoistedRouting` is what rides the signal — persistence trivia must not.
    const routing = hoistedRouting(output as never);
    expect(routing).toHaveProperty('depth');
    expect(routing).not.toHaveProperty('payload');
    expect(routing).not.toHaveProperty('shape');
    expect(routing).not.toHaveProperty('documents');
  });

  it('renders the contract documents and stamps only what was written', async () => {
    await seedDraft(nullDesignTriagePayload('minimal'));

    const output = await finalizeContractOutput(ticket(), nullDesignTriagePayload('minimal'));

    expect(persister.writtenArtifacts.length).toBeGreaterThan(0);
    expect(output?.documents).toEqual(
      persister.writtenArtifacts.map((a) => a.artifact.relativePath),
    );
  });

  it('is readable as a prior output — the design step needs the hoisted depth', async () => {
    await seedDraft(nullDesignTriagePayload('minimal'));

    const output = await finalizeContractOutput(ticket(), nullDesignTriagePayload('minimal'));
    const unwrapped = unwrapPriorOutput(output as never);

    expect(unwrapped['depth']).toBe('minimal');
    expect(unwrapped['payload']).toBeDefined();
    expect(unwrapped['shape']).toBeUndefined();
  });

  it('returns null when no payload was committed — no half-record', async () => {
    await seedDraft();

    expect(await finalizeContractOutput(ticket(), null)).toBeNull();
    expect(persister.writtenArtifacts).toHaveLength(0);
  });

  it('returns null for a legacy prose activity', async () => {
    store.activities.set('cr_closer', {
      ...store.activities.get('design_triage'),
      activityType: 'cr_closer',
      structuredContract: null,
    } as never);
    await seedDraft(nullDesignTriagePayload('minimal'));

    expect(
      await finalizeContractOutput(
        ticket({ activityType: 'cr_closer' }),
        nullDesignTriagePayload('minimal'),
      ),
    ).toBeNull();
  });

  // design-review-convergence 7.5: a person's committed verdict reaches the gate marked as a
  // person's, so the obligation ledger's verdict and blocking-finding rules leave it alone.
  it("judges the committed payload as a person's submission", async () => {
    const real = getStructuredContract('design_triage@1');
    const seen: (string | undefined)[] = [];
    resetStructuredContracts();
    registerStructuredContract({
      ...real,
      buildGateContext: (input) => {
        seen.push(input.submittedBy);
        return real.buildGateContext(input);
      },
    });
    await seedDraft(nullDesignTriagePayload('minimal'));

    const output = await finalizeContractOutput(ticket(), nullDesignTriagePayload('minimal'));

    expect(output).not.toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['person']));
  });

  it('refuses a payload that no longer satisfies its own schema — an invalid deliverable', async () => {
    await seedDraft({ verdict: { depth: 'banana' } });

    await expect(
      finalizeContractOutput(ticket(), { verdict: { depth: 'banana' } }),
    ).rejects.toThrow(ContractRejectedError);
    expect(persister.writtenArtifacts).toHaveLength(0);
  });
});

// obligation-list-review-and-scoped-revision 3.5 — a worktree-writing doer that delivers through
// finalize (a person's or a `user_session` `result.json`, a hosted session's submit) gets the tree
// it delivered stamped on its record, as the headless executor stamps its own: a revise of that
// delivery is diffed against the tree, not against the self-reported file list.
// The triage contract as a worktree-writing doer: the one capability the stamp keys on.
function writingTheWorktree(): void {
  const real = getStructuredContract('design_triage@1');
  resetStructuredContracts();
  registerStructuredContract({ ...real, writesWorktree: true });
}

describe('finalizeContractOutput — the delivered tree', () => {
  const PIN = `refs/rogo/delivered/${CR_ID}/${RECORD_ID}`;

  it('stamps the tree a worktree-writing doer delivered, pinned under its record', async () => {
    writingTheWorktree();
    await git.writeFile(ticket().worktreePath, 'src/a.ts', 'export const a = 1;\n');
    await seedDraft(nullDesignTriagePayload('minimal'));

    const output = await finalizeContractOutput(ticket(), nullDesignTriagePayload('minimal'));

    const tree = git.deliveredTreeRefs.get(PIN);
    expect(tree).toBeDefined();
    const persisted = await persister.readOutputData(RECORD_ID);
    expect(persisted).toHaveProperty(DELIVERED_TREE_KEY, tree);
    // The stored output keeps its shape — the stamp sits beside it.
    expect(persisted?.['shape']).toBe('structured');
    // Never hoisted: everything on the returned output rides the signal as routing.
    expect(output).not.toBeNull();
    expect(hoistedRouting(output as never)).not.toHaveProperty(DELIVERED_TREE_KEY);
  });

  it('stamps nothing for a contract that does not write the worktree', async () => {
    await seedDraft(nullDesignTriagePayload('minimal'));

    await finalizeContractOutput(ticket(), nullDesignTriagePayload('minimal'));

    expect(git.deliveredTreeRefs.size).toBe(0);
    expect(await persister.readOutputData(RECORD_ID)).not.toHaveProperty(DELIVERED_TREE_KEY);
  });

  it('stamps nothing for a payload its contract refuses', async () => {
    writingTheWorktree();
    await seedDraft({ verdict: { depth: 'banana' } });

    await expect(
      finalizeContractOutput(ticket(), { verdict: { depth: 'banana' } }),
    ).rejects.toThrow(ContractRejectedError);
    expect(git.deliveredTreeRefs.size).toBe(0);
  });

  it('delivers without the stamp when the snapshot fails', async () => {
    writingTheWorktree();
    git.snapshotDeliveredTree = () => Promise.reject(new Error('no tree'));
    await seedDraft(nullDesignTriagePayload('minimal'));

    const output = await finalizeContractOutput(ticket(), nullDesignTriagePayload('minimal'));

    expect(output?.shape).toBe('structured');
    const persisted = await persister.readOutputData(RECORD_ID);
    expect(persisted?.['shape']).toBe('structured');
    expect(persisted).not.toHaveProperty(DELIVERED_TREE_KEY);
  });
});
