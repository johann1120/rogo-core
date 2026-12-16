// A design gate's revise, hermetic (obligation-list-review-and-scoped-revision 3.2): the canned
// full design delivered and reviewed in cycle 1, the review's failed list on the cycle-2 run's
// own record — what the engine reads a revise base from. Shared by the revise specs.

/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs these specs create */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../../src/change-requests/core/activities/solution-design/tools.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type {
  EngineRunContext,
  GateContextInput,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  contractForRun,
  createEngine,
  getStructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { FakeReviewFollowUps } from '../../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestStepComments } from '../../_helpers/store-records.js';

export const CR = 'cr-revise';
export const BASE = 'record-design-1';
export const REVIEW = 'record-review-1';
export const RUN = 'record-design-2';
export const BASE_STEP = 'default-cr-2--solution_architect/cycle-1';
export const REVIEW_STEP = 'default-cr-3--design_review_l2/cycle-1';
export const RUN_STEP = 'default-cr-3--solution_architect/cycle-2';

// The review disputed one obligation, anchored on the design's Goals section: the revise may
// change `goals` without a reason.
export const FAILED: FailedEntry[] = [
  {
    source: 'reviewer',
    reviewer: 'design_review_l2',
    producer: 'solution_architect',
    obligationId: 'rule.entry-point-named#1',
    ledgerDigest: null,
    deliveryRecordId: BASE,
    reason: 'The goals do not name the entry point.',
    toHold: 'Name the entry point in the goals.',
    anchor: 'design#goals',
    findingId: 'c1',
  },
];
export const FAILED_ID = 'reviewer:solution_architect:rule.entry-point-named#1';

export interface ReviseWorld {
  store: InMemoryStore;
  worktree: string;
  priorOutputs: Record<string, Record<string, unknown>>;
  // The base delivery's stored payload, and its digest.
  base: Record<string, unknown>;
  digest: string;
  cleanup(): void;
}

let at = Date.parse('2026-10-17T08:00:00.000Z');

function row(
  id: string,
  activityType: string,
  inputData: Record<string, unknown>,
  outputData: Record<string, unknown> | null,
  status: string,
): ActivityRecordRow {
  at += 60_000;
  return {
    id,
    changeRequestId: CR,
    phaseId: null,
    activityType,
    agentId: 'agent-1',
    status,
    attemptNumber: 1,
    maxAttempts: 3,
    inputData,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: new Date(at),
    completedAt: status === 'success' ? new Date(at) : null,
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
}

// The hermetic upstream a design runs behind: an intake that recorded R1/R2, and the design
// triage's own canned full-depth verdict.
async function hermeticPriorOutputs(
  store: InMemoryStore,
  worktree: string,
): Promise<Record<string, Record<string, unknown>>> {
  const priorOutputs: Record<string, Record<string, unknown>> = {
    request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }], areas: [] } },
  };
  const triage = getStructuredContract('design_triage@1');
  store.activityRecords.set(
    'record-triage',
    row('record-triage', 'design_triage', {}, null, 'success'),
  );
  const triageCtx = await triage.buildGateContext(
    gateInput(store, worktree, 'record-triage', priorOutputs),
  );
  priorOutputs['design_triage'] = unwrapPriorOutput(
    triage.toOutput(triage.nullPayload('full', triageCtx), triageCtx),
  );
  return priorOutputs;
}

function gateInput(
  store: InMemoryStore,
  worktree: string,
  activityRecordId: string,
  priorOutputs: Record<string, Record<string, unknown>>,
): GateContextInput {
  return {
    worktreePath: worktree,
    crDocsDir: `${worktree}/_rogo/change-requests/CR-1-cr`,
    changeRequestId: CR,
    activityRecordId,
    persister: new FakeArtifactPersister(store),
    priorOutputs,
    phaseId: null,
    planPhaseId: null,
    stepParameters: { cycle: 1 },
  };
}

/** A worktree, the upstream, the cycle-1 design delivered, its review, and the cycle-2 run. */
export async function reviseWorld(
  options: { failedList?: FailedEntry[]; narrative?: string } = {},
): Promise<ReviseWorld> {
  registerActivityContracts();
  const store = createInMemoryStore();
  store.changeRequests.set(CR, { id: CR, title: 'CR', repositoryId: 'repo-1' } as never);
  registerAssurancePinResolver(new FakeAssurancePinResolver(store));
  registerDocumentCatalog(new FakeDocumentCatalog());
  const worktree = mkdtempSync(`${tmpdir()}/rogo-revise-`);
  writeFileSync(`${worktree}/README.md`, '# fixture\n');
  const priorOutputs = await hermeticPriorOutputs(store, worktree);
  const design = getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID);
  store.activityRecords.set(
    BASE,
    row(BASE, 'solution_architect', { stepKey: BASE_STEP }, null, 'running'),
  );
  const ctx = await design.buildGateContext(gateInput(store, worktree, BASE, priorOutputs));
  const canned = design.nullPayload('full', ctx) as Record<string, unknown>;
  const submitted =
    options.narrative === undefined
      ? canned
      : {
          ...canned,
          approach: { ...(canned['approach'] as object), narrative: options.narrative },
        };
  // As a delivery stores it: parsed with the stored schema (its defaults filled), then `toOutput`.
  const parsed = (design.storedSchema ?? design.schema).parse(submitted);
  const output = design.toOutput(parsed, ctx);
  const base = output.payload;
  store.activityRecords.set(
    BASE,
    row(
      BASE,
      'solution_architect',
      { stepKey: BASE_STEP },
      { ...output, documents: [] },
      'success',
    ),
  );
  store.activityRecords.set(
    REVIEW,
    row(
      REVIEW,
      'design_review_l2',
      { stepKey: REVIEW_STEP },
      {
        contractId: 'design_review@1',
        decision: 'rejected',
        payload: { verdict: 'revise', revisionId: 1, comments: [] },
      },
      'success',
    ),
  );
  store.activityRecords.set(
    RUN,
    row(
      RUN,
      'solution_architect',
      { stepKey: RUN_STEP, failedList: options.failedList ?? FAILED },
      null,
      'running',
    ),
  );
  return {
    store,
    worktree,
    priorOutputs,
    base,
    digest: payloadDigest(base),
    cleanup: () => {
      resetAssurancePinResolver();
      resetDocumentCatalog();
      rmSync(worktree, { recursive: true, force: true });
    },
  };
}

/** The cycle-2 run's engine context. */
export function runContext(
  world: ReviseWorld,
  over: Partial<EngineRunContext> = {},
): EngineRunContext {
  return {
    activityRecordId: RUN,
    changeRequestId: CR,
    phaseId: null,
    planPhaseId: null,
    activityType: 'solution_architect',
    crNumber: 1,
    crSlug: 'cr',
    crTitle: 'CR',
    worktreePath: world.worktree,
    crDocsDir: `${world.worktree}/_rogo/change-requests/CR-1-cr`,
    stepKey: RUN_STEP,
    priorOutputs: world.priorOutputs,
    stepParameters: { cycle: 2 },
    documents: null,
    today: '2026-10-17',
    agentId: 'agent-1',
    ...over,
  };
}

/** The engine over the world's store, with the review protocol's history wired. */
export function reviseEngine(world: ReviseWorld) {
  return createEngine({
    ...specRunTools(),
    persister: new FakeArtifactPersister(world.store),
    comments: new TestStepComments(world.store),
    audit: new FakeAuditEmitter(),
    reviewProtocol: {
      history: new FakeActivityRecordRepository(world.store),
      followUps: new FakeReviewFollowUps(),
    },
  });
}

/** The design contract as a revise run takes it. */
export async function reviseDesignContract(): Promise<StructuredContract> {
  return await contractForRun(SOLUTION_DESIGN_CONTRACT_ID, CR, () => Promise.resolve(null), {
    revise: true,
  });
}

/** The world's base reference, as an envelope names it. */
export function baseRef(world: ReviseWorld): { recordId: string; digest: string } {
  return { recordId: BASE, digest: world.digest };
}
