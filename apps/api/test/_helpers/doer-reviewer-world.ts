// A change request's levels run for real, with no model and no Temporal (the doer/reviewer
// circumstances matrix, _plans/design-review-rework/plan-review-on-the-shared-doer-reviewer-base.md
// 0.2): every level's doer and reviewer run through the REAL engine (`createEngine`) on its REAL
// contract, with the Null host's canned submission (`full` delivers, `dispute` sends back once on an
// owed obligation), its gate context built by the contract's own `buildGateContext` over a real
// temporary worktree and the prior outputs the real gatherer rule collects (`collectPriorOutputForRun`
// over the activity's declared `prior_output` directives, the explicit reviewed deliveries kept).
// What the engine writes is the record a later step reads — the final assembled record, not
// `toOutput` alone.
//
// Each run is delivered the same `_rogo` document, stamped with the stage its level declares
// (`stageOfActivity`): a checklist with one `[architect]` item, one `[design]` item and one untagged
// item, so every doer's obligation ledger is built by the ledger module's own factory
// (`obligationLedgerFor`, through the contract's `answersObligations`) — staged digests included,
// never written by hand.
//
// Every port it registers it resets on `close()`: the default unit project shares its imports
// between the files of one worker.

/* eslint-disable security/detect-non-literal-fs-filename -- a temporary worktree this helper creates */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import type { CompiledDocument, PlanFile, UpstreamRef } from '@rogo/api-schemas';

import { activityTypeDefinition } from '../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { contextRequirementsSchema } from '../../src/change-requests/core/domain/context-requirement-schema.js';
import {
  type DefinitionSnapshot,
  hashDefinitions,
} from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { CorrectionDelivery } from '../../src/change-requests/core/domain/design-correction.js';
import { stageOfActivity } from '../../src/change-requests/core/levels/levels.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerPlanFileStore,
  resetPlanFileStore,
} from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { deliveredTreePort } from '../../src/change-requests/core/review-protocol/delivered-tree.js';
import {
  collectPriorOutputForRun,
  runFactsOf,
} from '../../src/change-requests/core/review-protocol/engine-ports.js';
import type { FailedEntry } from '../../src/change-requests/core/review-protocol/failed-list.js';
import {
  type ContractScenario,
  createEngine,
  createFinalizeHost,
  createNullHost,
  getStructuredContract,
} from '../../src/change-requests/core/structured-contract/index.js';
import type { DocumentProfile } from '../../src/governance/core/document-driven-governance/profile.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../src/governance/core/ports/DocumentCatalog.port.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../src/organization/core/ports/RepositoryService.port.js';
import { FakeActivityRecordRepository } from '../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeAuditEmitter } from '../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeChangeRequestService } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCoChangeIndex } from '../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { FakeReviewFollowUps } from '../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';
import { specRunTools } from './run-tools.js';
import { TestStepComments } from './store-records.js';

export const WORLD_CR = 'cr-levels';

// The one document every run is delivered: an item per stage, and one on every stage's list.
export const LEVELS_DOCUMENT: CompiledDocument = {
  id: 'check.levels',
  title: 'Levels',
  description: 'One item per stage, and one every stage owes.',
  kind: 'checklist',
  status: 'active',
  concerns: ['process'],
  activities: {},
  excludeActivities: [],
  functionalAreas: [],
  paths: [],
  excludePaths: [],
  requestKinds: [],
  severity: 'blocking',
  evidence: 'none',
  delivery: 'inline',
  replaces: [],
  supersededBy: null,
  sourceFile: '_rogo/checklists/levels.md',
  body: [
    '## Items',
    '',
    '1. [architect] **Name the boundary.** The design names the boundary it draws.',
    '2. [design] **Name every file.** The detail names every file it changes.',
    '3. **Say what is logged.** The work says which lines it logs.',
  ].join('\n'),
  bodySections: [],
  statement: '',
  digest: '0123abcd',
};

/** The profile an activity is delivered: the document, stamped with its level's stage. */
export function profileOf(activityType: string, document = LEVELS_DOCUMENT): DocumentProfile {
  const stage = stageOfActivity(activityType);
  return {
    schemaVersion: 1,
    profileDigest: `profile-${activityType}`,
    warnings: [],
    truncated: [],
    rowsOwed: true,
    entries: [
      {
        ...document,
        matchedBy: [activityType],
        ...(stage !== undefined && { obligationStage: stage }),
      },
    ],
  } as unknown as DocumentProfile;
}

export interface RunOptions {
  // The run's step key (`<step id>--<activity>/cycle-<n>`, phase-prefixed in a phase).
  stepKey: string;
  scenario?: ContractScenario;
  cycle?: number;
  assuranceLevel?: number;
  phaseId?: string | null;
  planPhaseId?: string | null;
  stepParameters?: Record<string, unknown>;
  // The accepted deliveries the workflow captured for a reviewer (today: the plan review's).
  reviewedDeliveries?: CorrectionDelivery[];
  // The run's upstream by id (plan-review-on-the-shared-doer-reviewer-base 3.1): its ancestors'
  // accepted records and, for a reviewer, its producer's — persisted on the record as the executor
  // does, and read by id by every preparation of the run.
  upstream?: UpstreamRef[];
  reviewed?: UpstreamRef;
  failedList?: FailedEntry[];
  // Prior outputs the caller already holds (the executor's seeded ones); the gatherer adds the
  // declared ones beside them.
  priorOutputs?: Record<string, Record<string, unknown>>;
  // The documents the run is delivered; default `profileOf(activityType)`, null: none.
  documents?: DocumentProfile | null;
  // Extra keys on the run's own record input (a panel seat, an answered ask).
  inputData?: Record<string, unknown>;
  // A submission of the run's own (the committed file's host, `createFinalizeHost`) in place of
  // the Null host's canned one; the engine judges it exactly as any other.
  payload?: unknown;
}

export interface RunResult {
  id: string;
  record: ActivityRecordRow;
  delivered: boolean;
  message?: string;
  // What the run was handed as its prior outputs (after the gatherer rule).
  priorOutputs: Record<string, Record<string, unknown>>;
}

// What a run was told of the deliveries it is built on, as its record and its context carry it: the
// legacy exact-id input and its upstream by id.
function toldOf(
  options: RunOptions,
): Pick<RunOptions, 'reviewedDeliveries' | 'upstream' | 'reviewed'> {
  return {
    ...(options.reviewedDeliveries !== undefined && {
      reviewedDeliveries: options.reviewedDeliveries,
    }),
    ...(options.upstream !== undefined && { upstream: options.upstream }),
    ...(options.reviewed !== undefined && { reviewed: options.reviewed }),
  };
}

export class LevelWorld {
  readonly store: InMemoryStore = createInMemoryStore();
  readonly worktree: string;
  readonly reader: FakePriorOutputReader;
  // The plan file the plan store answers with.
  plan: PlanFile | null = null;
  // The repository's settings (its required verification scripts, which decide the spec manifest).
  settings: Record<string, unknown> = {};
  private n = 0;
  private clock = Date.parse('2026-11-01T08:00:00.000Z');

  private constructor() {
    registerActivityContracts();
    this.worktree = mkdtempSync(`${tmpdir()}/rogo-levels-`);
    writeFileSync(`${this.worktree}/README.md`, '# levels\n');
    this.store.changeRequests.set(WORLD_CR, {
      id: WORLD_CR,
      title: 'Levels',
      repositoryId: 'repo-levels',
    } as never);
    this.reader = new FakePriorOutputReader(this.store);
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    registerDocumentCatalog(new FakeDocumentCatalog());
    registerAssurancePinResolver(new FakeAssurancePinResolver(this.store));
    registerPriorOutputReader(this.reader);
    registerActivityRecordRepository(new FakeActivityRecordRepository(this.store));
    registerChangeRequestService(new FakeChangeRequestService(this.store));
    registerRepositoryService({
      findById: () => Promise.resolve({ id: 'repo-levels', settings: this.settings }),
    } as never);
    registerPlanFileStore({
      read: () => Promise.resolve(this.plan === null ? null : structuredClone(this.plan)),
      write: () => Promise.resolve(),
      update: () =>
        this.plan === null
          ? Promise.reject(new Error('the change request has no plan'))
          : Promise.resolve(this.plan),
    });
    this.freeze(this.definition());
  }

  static open(): LevelWorld {
    return new LevelWorld();
  }

  close(): void {
    resetDecisionMemory();
    resetCoChangeIndex();
    resetDocumentCatalog();
    resetAssurancePinResolver();
    resetPriorOutputReader();
    resetActivityRecordRepository();
    resetChangeRequestService();
    resetRepositoryService();
    resetPlanFileStore();
    rmSync(this.worktree, { recursive: true, force: true });
  }

  /** Today's default tables, as a change request freezes them at its start. */
  definition(): DefinitionSnapshot {
    return { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  }

  /** The frozen definition the change request reads back (`readDefinition`). */
  freeze(definition: DefinitionSnapshot): string {
    const hash = hashDefinitions(definition);
    this.store.crDefinitions.set(WORLD_CR, { ...definition, hash });
    return hash;
  }

  frozenHash(): string {
    const recorded = this.store.crDefinitions.get(WORLD_CR);
    if (recorded === undefined) throw new Error('the change request froze no definition');
    return recorded.hash;
  }

  record(id: string): ActivityRecordRow {
    const record = this.store.activityRecords.get(id);
    if (record === undefined) throw new Error(`no record ${id}`);
    return record;
  }

  /** A record put in by hand (an intake, a record a test makes foreign or failed). */
  put(row: Partial<ActivityRecordRow> & Pick<ActivityRecordRow, 'id' | 'activityType'>): string {
    const at = this.tick();
    this.store.activityRecords.set(row.id, {
      changeRequestId: WORLD_CR,
      phaseId: null,
      agentId: 'agent-1',
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {},
      outputData: null,
      errorMessage: null,
      correlationId: null,
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
      ...row,
    });
    return row.id;
  }

  /** The request's intake: R1 and R2, which every level's ids trace to. */
  intake(): string {
    return this.put({
      id: 'intake',
      activityType: 'request_intake',
      outputData: {
        shape: 'structured',
        submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }], areas: [] },
      },
    });
  }

  /** One run of `activityType` through the real engine, its record closed as the executor does. */
  async run(activityType: string, options: RunOptions): Promise<RunResult> {
    const definition = activityTypeDefinition(activityType);
    const contractId = definition?.structuredContract;
    if (definition === null || contractId === undefined)
      throw new Error(`${activityType} has no structured contract`);
    this.n += 1;
    const id = `rec-${String(this.n)}-${activityType}`;
    const at = this.tick();
    const cycle = options.cycle ?? 1;
    const stepParameters = {
      cycle,
      ...(options.assuranceLevel !== undefined && { assuranceLevel: options.assuranceLevel }),
      ...options.stepParameters,
    };
    this.store.activityRecords.set(id, {
      id,
      changeRequestId: WORLD_CR,
      phaseId: options.phaseId ?? null,
      activityType,
      agentId: 'agent-1',
      status: 'running',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {
        stepKey: options.stepKey,
        parameters: stepParameters,
        ...toldOf(options),
        ...(options.failedList !== undefined && { failedList: options.failedList }),
        ...options.inputData,
      },
      outputData: null,
      errorMessage: null,
      correlationId: null,
      startedAt: at,
      completedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    const priorOutputs: Record<string, Record<string, unknown>> = { ...options.priorOutputs };
    // The run's upstream read by id off its persisted record, as the gatherer reads it.
    const { upstreamReads } = await runFactsOf(WORLD_CR, id);
    for (const req of contextRequirementsSchema.parse(definition.contextRequirements)) {
      if (req.kind !== 'prior_output') continue;
      await collectPriorOutputForRun(priorOutputs, req, activityType, WORLD_CR, upstreamReads);
    }
    const engine = createEngine({
      ...specRunTools(),
      persister: new FakeArtifactPersister(this.store),
      comments: new TestStepComments(this.store),
      audit: new FakeAuditEmitter(),
      reviewProtocol: {
        history: new FakeActivityRecordRepository(this.store),
        followUps: new FakeReviewFollowUps(),
        definitionOf: () => Promise.resolve(this.definitionOfRecord()),
        // The real port (plan-review-on-the-shared-doer-reviewer-base 4.3): it reaches the git
        // service only for a reviewer of a delivered tree marked with the exclusion set — a row
        // that stamps one registers the git service it reads.
        deliveredTrees: deliveredTreePort(),
      },
    });
    const outcome = await engine.runActivity(
      { contract: getStructuredContract(contractId), activityRole: definition.role },
      options.payload === undefined
        ? createNullHost(options.scenario ?? 'full')
        : createFinalizeHost(options.payload),
      {
        activityRecordId: id,
        changeRequestId: WORLD_CR,
        phaseId: options.phaseId ?? null,
        planPhaseId: options.planPhaseId ?? null,
        activityType,
        crNumber: 1,
        crSlug: 'levels',
        crTitle: 'Levels',
        worktreePath: this.worktree,
        crDocsDir: `${this.worktree}/_rogo/change-requests/CR-1-levels`,
        stepKey: options.stepKey,
        priorOutputs,
        stepParameters,
        documents: options.documents === undefined ? profileOf(activityType) : options.documents,
        today: '2026-11-08',
        agentId: 'agent-1',
        ...toldOf(options),
      },
    );
    const written = this.record(id);
    this.store.activityRecords.set(id, {
      ...written,
      status: outcome.delivered ? 'success' : 'failed',
      completedAt: at,
      updatedAt: at,
    });
    return {
      id,
      record: this.record(id),
      delivered: outcome.delivered,
      ...(!outcome.delivered && { message: outcome.message }),
      priorOutputs,
    };
  }

  private definitionOfRecord(): DefinitionSnapshot {
    const recorded = this.store.crDefinitions.get(WORLD_CR);
    if (recorded === undefined) return this.definition();
    return { cr: recorded.cr, phase: recorded.phase };
  }

  private tick(): Date {
    this.clock += 60_000;
    return new Date(this.clock);
  }
}
