// C31 (plan-review-on-the-shared-doer-reviewer-base 2.5), the scribe: `deliverHumanVerdict` commits
// a structured step's `result.json` as the BARE SUBMISSION — from a payload a structured route hands
// in, or from the session's accepted draft — and a delivery-shaped payload handed in is unwrapped
// to its `payload` first, so the commit never holds the delivery. Read back as git holds it.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { nullDesignTriagePayload } from '../../../src/change-requests/core/activities/design-triage/null-payload.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { RESULT_JSON, stepFileRel } from '../../../src/change-requests/core/deliverables/index.js';
import { CrDocumentRetention } from '../../../src/change-requests/core/deliverables/retention.js';
import { deliverHumanVerdict } from '../../../src/change-requests/core/human-loop/deliver-verdict.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerCrDocumentRetention,
  resetCrDocumentRetention,
} from '../../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import {
  registerCrFolderExport,
  resetCrFolderExport,
} from '../../../src/change-requests/core/ports/CrFolderExport.port.js';
import {
  registerCrStateReader,
  resetCrStateReader,
} from '../../../src/change-requests/core/ports/CrStateReader.port.js';
import {
  getProducedDocumentRepository,
  registerProducedDocumentRepository,
  resetProducedDocumentRepository,
} from '../../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  registerWorkspace,
  resetWorkspace,
} from '../../../src/change-requests/core/ports/Workspace.port.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { FakeWorkspace } from '../../../src/shared/core/ports/__fakes__/FakeWorkspace.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { folderExportOver } from '../../_helpers/folder-export.js';

const RECORD_ID = 'record-1';
const WORKTREE = '/nonexistent/worktree';
const TRIAGE = nullDesignTriagePayload('minimal') as unknown as Record<string, unknown>;
const DELIVERY = {
  shape: 'structured',
  summary: 'design triage delivered',
  contractId: 'design_triage@1',
  identity: { contractId: 'design_triage@1', side: 'doer' },
  payload: TRIAGE,
  forWorkflow: { depth: 'minimal' },
  delivered: { documents: [] },
  documents: [],
};

function ticket(): InteractiveTicketRow {
  return {
    id: 'ticket-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'design_triage',
    activityRecordId: RECORD_ID,
    kind: 'user_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 2,
    crSlug: 'add-license',
    repositoryId: 'repo-1',
    worktreePath: WORKTREE,
    branch: 'feature/cr-1-fix',
    promptSeed: null,
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
}

let store: InMemoryStore;
let git: FakeGitService;

beforeAll(() => {
  resetStructuredContracts();
  registerActivityContracts();
});

beforeEach(() => {
  store = createInMemoryStore();
  git = new FakeGitService(store);
  registerGitService(git);
  registerWorkspace(new FakeWorkspace(git));
  registerArtifactPersister(new FakeArtifactPersister(store));
  const documents = new FakeProducedDocumentRepository(store);
  registerProducedDocumentRepository(documents);
  registerCrDocumentRetention(
    new CrDocumentRetention({
      git,
      documents,
      changeRequests: { findById: () => Promise.resolve(null) },
    }),
  );
  // The step's files go out from the store (one-cr-store 9.1).
  registerCrFolderExport(
    folderExportOver({ memory: store, documents, workspace: new FakeWorkspace(git), git })(),
  );
  registerCrStateReader({
    read: () =>
      Promise.resolve({
        state: {} as never,
        generation: 1,
        seq: 1,
        updatedAt: new Date(0).toISOString(),
      }),
    readMany: () => Promise.resolve([]),
  });
});

afterEach(() => {
  resetGitService();
  resetWorkspace();
  resetArtifactPersister();
  resetProducedDocumentRepository();
  resetCrDocumentRetention();
  resetCrFolderExport();
  resetCrStateReader();
});

// The step's `result.json` as the store holds it, parsed — and the worktree's copy the same bytes.
// Never a commit (_plans/cr-lands-as-one-commit.md 1.1).
async function deliveredResult(): Promise<unknown> {
  const t = ticket();
  const path = stepFileRel(t.crNumber, t.crSlug, t.stepKey ?? '', RESULT_JSON);
  const content = (await getProducedDocumentRepository().latest(t.changeRequestId, path))?.content;
  expect(content).toBeDefined();
  expect(await git.readCommittedFile(WORKTREE, path)).toBeNull();
  return JSON.parse(content ?? '');
}

describe('deliverHumanVerdict delivers the bare submission', () => {
  it('a bare payload handed in is delivered as it is', async () => {
    await deliverHumanVerdict(ticket(), { outcome: 'completed', payload: TRIAGE }, 'alice');
    expect(await deliveredResult()).toEqual(TRIAGE);
  });

  it('a delivery-shaped payload handed in is delivered as the payload it carries', async () => {
    await deliverHumanVerdict(ticket(), { outcome: 'completed', payload: DELIVERY }, 'alice');
    const written = await deliveredResult();
    expect(written).toEqual(TRIAGE);
    expect(written).not.toHaveProperty('forWorkflow');
    expect(written).not.toHaveProperty('payload');
  });

  it.each([
    false,
    true,
  ])('the accepted draft is delivered bare; unreadable completion refuses (invalid=%s)', async (invalid) => {
    store.activityRecords.set(RECORD_ID, {
      id: RECORD_ID,
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'design_triage',
      agentId: null,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: {
        shape: 'structured_draft',
        submitted: TRIAGE,
        ...(invalid ? { completion: { handoff: {} } } : {}),
      },
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: new Date(),
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    if (invalid) {
      await expect(deliverHumanVerdict(ticket(), { outcome: 'completed' }, null)).rejects.toThrow(
        'The saved completion assessment is unreadable',
      );
      expect(
        await git.readCommittedFile(
          WORKTREE,
          stepFileRel(2, 'add-license', 'step-1/cycle-1', RESULT_JSON),
        ),
      ).toBeNull();
    } else {
      await deliverHumanVerdict(ticket(), { outcome: 'completed' }, null);
      expect(await deliveredResult()).toEqual(TRIAGE);
    }
  });
});
