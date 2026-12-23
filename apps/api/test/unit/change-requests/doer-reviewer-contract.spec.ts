// The doer/reviewer contract suite (plan-review-on-the-shared-doer-reviewer-base 0.1): ONE generic
// suite, run for every level `LEVELS` declares — the Liskov proof that reviewer code works on any
// level's `DoerDelivery` and every doer honours the one contract. A level added to `LEVELS` is
// covered here without editing this file.
//
// Every record is the real one: each level's doer and each of its reviewers (L1, L2, L3) run
// through the real engine (`createEngine` + the null host, the hermetic all-Null pipeline the
// conformance suite runs), on their real contracts, their gate history read by the real review
// protocol (`protocolRunState`), in their real step keys from the default definitions. Nothing of
// a contract is faked; only the ports below the engine are (an in-memory store).
//
// The cases describe the TARGET contract (the plan's "The contract"). Each was written as an
// expected failure (`it.fails`) naming the phase that turns it green, and that phase made it a
// normal `it`; since Phase 4 every case holds. Each case asserts what held before it turned green
// first, so a case that fails fails for the behaviour it names, never for its setup — and the
// world's own runs are checked by a normal `it` per level ("every run delivers").
//
// The part names are the plan's: `DoerDelivery` — `identity`, `upstream`, `payload`,
// `obligations`, `documentConformance`, `claims`, `checks`, `delivered`, `forWorkflow`, `run`;
// `ReviewerVerdict` — `identity`, `reviewed`, `payload`, `decision`, `findings`, …,
// `failedList`, `forWorkflow`, `run`. An `upstream` entry is `{ level, recordId }`; a verdict's
// `reviewed` names the delivery's `recordId`. Where the plan names a part but not its fields
// (`identity`), the case reads the part's values, not a guessed field name.

/* eslint-disable security/detect-non-literal-fs-filename -- temp worktrees this suite creates */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import type { UpstreamRef } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  activityStepId,
  phaseStepId,
} from '../../../src/change-requests/core/deliverables/layout.js';
import { completionBindingOf } from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { COMPLETION_SOURCES } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { readDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import type { LevelDefinition } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { reviewersOf } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { recordedChecksCompletion } from '../../../src/change-requests/core/doer-reviewer/recorded-check-completion.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { DefinitionSnapshot } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { DELIVERY_TREE_EXCLUSION } from '../../../src/change-requests/core/domain/delivery-only-paths.js';
import type { CorrectionDelivery } from '../../../src/change-requests/core/domain/design-correction.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { STEP_OUTPUT_FIELDS } from '../../../src/change-requests/core/domain/step-output-projection.js';
import {
  CHECKS,
  CHECKS_THE_ENGINE_RUNS,
  type CheckId,
} from '../../../src/change-requests/core/levels/checks.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import {
  registerPlanFileStore,
  resetPlanFileStore,
} from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { DeliveredTreePort } from '../../../src/change-requests/core/review-protocol/delivered-tree.js';
import { materializeDesignDelivery } from '../../../src/change-requests/core/review-protocol/exact-design-delivery.js';
import { protocolRunState } from '../../../src/change-requests/core/review-protocol/history.js';
import {
  type ActivityHost,
  createEngine,
  createNullHost,
  type EngineOutcome,
  type EngineRunContext,
  getStructuredContract,
  listStructuredContracts,
  resetStructuredContracts,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { FakePlanFileStore } from '../../../src/shared/core/ports/__fakes__/FakePlanFileStore.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { finalReviewCrDefinition } from '../../_helpers/final-review-gate.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestStepComments } from '../../_helpers/store-records.js';

type Json = Record<string, unknown>;

// ── the plan's parts ──────────────────────────────────────────────────────────

// The parts the framework always writes on a doer's delivery (the plan's "Written by": framework,
// engine, executor, the level's contract through the writer). `obligations`, `documentConformance`,
// `claims` and `checks` are the obligation step's and the gate's: an absent one reads as empty.
const FRAMEWORK_DOER_PARTS = ['identity', 'upstream', 'payload', 'delivered', 'forWorkflow', 'run'];

// Keys that are framework values outside their part today: `documents` belongs in `delivered`,
// `degraded` in `run` (plan 2.1, the engine's `documents`, `degraded`); every routing fact the
// workflow projects (`STEP_OUTPUT_FIELDS`) in `forWorkflow` (plan 2.3, 2.4).
const LOOSE_DOER_KEYS: ReadonlySet<string> = new Set([
  'documents',
  'degraded',
  ...STEP_OUTPUT_FIELDS,
]);

// A verdict's copy of its own payload, which goes away (plan "The contract": `structuredVerdict`),
// and `degraded`, which is the `run` part's.
const LOOSE_VERDICT_KEYS: ReadonlySet<string> = new Set(['structuredVerdict', 'degraded']);

// ── the world: every level's doer and reviewers through the real engine ───────

const CR_ID = 'cr-1';
// The CR table as a change request froze it while the merge gate still ran the final review: the
// levels' rows are today's, and the final review's contract is still held for those in flight.
const DEFINITION: DefinitionSnapshot = {
  cr: finalReviewCrDefinition(),
  phase: buildDefaultDefinition('phase'),
};

// The step key each activity runs under in the default definitions, cycle 1: an activity row's
// `<stepId>--<type>`, a gate validator's `<gateStepId>--<type>`, the phase table's in phase 1. And
// the `cr/<stepId>` an accepted delivery reference names its opening step by.
interface Placement {
  stepKey: string;
  openingRef: string | null;
}

type DefinitionStep = DefinitionSnapshot['cr']['steps'][number];

// Every validator a gate row names at any assurance level, then its fixed ones; none for a row
// that is no gate.
function gateValidators(step: DefinitionStep): string[] {
  if (step.kind !== 'gate_cycle') return [];
  const byLevel = step.config.validatorsByLevel;
  return [
    ...(byLevel?.[1] ?? []),
    ...(byLevel?.[2] ?? []),
    ...(byLevel?.[3] ?? []),
    ...step.config.validatorActivityTypes,
  ];
}

function placements(): ReadonlyMap<string, Placement> {
  const out = new Map<string, Placement>();
  const place = (type: string, stepId: string, openingRef: string | null) => {
    if (!out.has(type))
      out.set(type, { stepKey: `${activityStepId(stepId, type)}/cycle-1`, openingRef });
  };
  for (const step of DEFINITION.cr.steps) {
    if (step.kind === 'activity') place(step.activityType, step.id, `cr/${step.id}`);
    for (const validator of gateValidators(step)) place(validator, step.id, null);
  }
  for (const step of DEFINITION.phase.steps) {
    const stepId = phaseStepId(1, step.id);
    if (step.kind === 'activity') place(step.activityType, stepId, null);
    for (const validator of gateValidators(step)) place(validator, stepId, null);
  }
  return out;
}

const PLACEMENTS = placements();

// The intake runs before the change request's table: a step of its own, outside every gate.
function placementOf(activityType: string): Placement {
  return (
    PLACEMENTS.get(activityType) ?? {
      stepKey: `${activityStepId('intake', activityType)}/cycle-1`,
      openingRef: null,
    }
  );
}

// The activities the all-Null pipeline runs, in table order, up to the last level's reviewers:
// every structured activity row before a level's doer (the triages, the intake before them), each
// level's doer, and at a level's gate every reviewer the level declares — at every assurance level.
function pipeline(contracts: readonly StructuredContract[]): string[] {
  const structured = (type: string) => contracts.some((c) => c.activityType === type);
  const order: string[] = ['request_intake'];
  const walk = (steps: readonly DefinitionStep[]) => {
    for (const step of steps) {
      if (step.kind === 'child_workflow') walk(DEFINITION.phase.steps);
      if (step.kind === 'activity' && structured(step.activityType)) order.push(step.activityType);
      if (step.kind !== 'gate_cycle') continue;
      const level = LEVELS.find((entry) => entry.doer === step.config.producerActivityType);
      const validators = new Set(gateValidators(step));
      // The level's own gate: the final-review gate's producer is the developer too, but its
      // validators are no level's reviewers.
      if (level !== undefined && reviewersOf(level).some((type) => validators.has(type)))
        order.push(...reviewersOf(level));
    }
  };
  walk(DEFINITION.cr.steps);
  const last = Math.max(
    ...LEVELS.flatMap((level) => reviewersOf(level).map((r) => order.indexOf(r))),
  );
  return order.slice(0, last + 1);
}

function contractFor(activityType: string): StructuredContract {
  const id = activityTypeDefinition(activityType)?.structuredContract;
  if (id === undefined) throw new Error(`${activityType} has no contract`);
  return getStructuredContract(id);
}

// One run: its record, what the host submitted, what the engine answered, and how often each spied
// check's registered function ran during it.
interface Run {
  recordId: string;
  activityType: string;
  stepKey: string;
  submitted: unknown;
  outcome: EngineOutcome;
  checkRuns: Readonly<Record<string, number>>;
}

interface RunOptions {
  // The legacy exact-id activity input (`reviewedDeliveries`): the input that carried the ids of
  // the deliveries a run is built on before Phase 3, which Phase 3 converts into upstream ids.
  reviewedDeliveries?: CorrectionDelivery[];
  // The run's upstream by id (Phase 3, `ExecuteActivityInput.upstream`): its ancestors' accepted
  // records, persisted on the record as the executor does.
  upstream?: UpstreamRef[];
  // A reviewer's: the delivery it is dispatched on, by id (Phase 3, `ExecuteActivityInput.reviewed`),
  // persisted on the record as the executor does — what the workflow hands it at dispatch.
  reviewed?: UpstreamRef;
  // The registered checks whose `run` is counted during this run.
  countChecks?: readonly CheckId[];
  // Where the run is placed, over its default step (the final review's world, 5.5): the phase its
  // record is of, and its step key.
  phaseId?: string;
  stepKey?: string;
  // The prior outputs it is handed, in place of the world's own (what the gatherer hands the final
  // review: its directives' keys, each phase's under its phase-scoped key).
  priorOutputs?: Record<string, Json>;
  completionInput?: EngineRunContext['completionInput'];
  completionPolicy?: EngineRunContext['completionPolicy'];
  generation?: number;
  // A change after the engine captures dispatch identity, just before the host submits.
  beforeSubmit?: () => void;
}

class World {
  readonly store: InMemoryStore = createInMemoryStore();
  readonly persister = new FakeArtifactPersister(this.store);
  readonly runs: Run[] = [];
  readonly worktree: string;
  private readonly priorOutputs: Record<string, Json> = {};
  private tick = 0;
  private readonly engine;

  // `trees`: the review protocol's tree port (the final review's world takes its dispatch
  // snapshot through it); absent: none, as every other world.
  constructor(trees?: DeliveredTreePort) {
    this.engine = createEngine({
      ...specRunTools(),
      persister: this.persister,
      comments: new TestStepComments(this.store),
      audit: new FakeAuditEmitter(),
      reviewProtocol: {
        history: new FakeActivityRecordRepository(this.store),
        definitionOf: () => Promise.resolve(DEFINITION),
        ...(trees !== undefined && { deliveredTrees: trees }),
      },
    });
    this.worktree = mkdtempSync(`${tmpdir()}/rogo-doer-reviewer-contract-`);
    writeFileSync(`${this.worktree}/README.md`, '# fixture\n');
    this.store.changeRequests.set(CR_ID, { id: CR_ID, title: 'CR' } as never);
  }

  private at(): Date {
    this.tick += 1;
    return new Date(Date.UTC(2026, 10, 8, 9, 0, this.tick));
  }

  /** The record a dispatch opens: running, in its step, nothing delivered yet. */
  dispatch(activityType: string, options: RunOptions = {}): string {
    const id = `${activityType}#${String(this.store.activityRecords.size + 1)}`;
    const at = this.at();
    this.store.activityRecords.set(id, {
      id,
      changeRequestId: CR_ID,
      phaseId: options.phaseId ?? null,
      activityType,
      agentId: null,
      status: 'running',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {
        stepKey: options.stepKey ?? placementOf(activityType).stepKey,
        ...(options.reviewedDeliveries !== undefined && {
          reviewedDeliveries: options.reviewedDeliveries,
        }),
        ...(options.upstream !== undefined && { upstream: options.upstream }),
        ...(options.reviewed !== undefined && { reviewed: options.reviewed }),
        ...(options.completionInput !== undefined && { completionInput: options.completionInput }),
        ...(options.completionPolicy !== undefined && {
          completionPolicy: options.completionPolicy,
        }),
        ...(options.generation !== undefined && { completionGeneration: options.generation }),
      },
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-contract',
      startedAt: at,
      completedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    return id;
  }

  /** The dispatched record's run through the engine, closed `success` when it delivered. */
  async execute(recordId: string, options: RunOptions = {}): Promise<Run> {
    const record = this.record(recordId);
    const { activityType } = record;
    // The contracts read the record and the change request through the process's ports: this
    // world's store.
    registerArtifactPersister(this.persister);
    registerAssurancePinResolver(new FakeAssurancePinResolver(this.store));
    const placed = record.inputData?.['stepKey'];
    const stepKey = typeof placed === 'string' ? placed : placementOf(activityType).stepKey;
    const contract = contractFor(activityType);
    const role = activityTypeDefinition(activityType)?.role;
    if (role === undefined) throw new Error(`${activityType}: no activity definition`);
    const inner = createNullHost('full');
    let submitted: unknown;
    const host: ActivityHost = {
      ...inner,
      obtainSubmission: async (input) => {
        const submission = await inner.obtainSubmission(input);
        submitted = submission.payload;
        options.beforeSubmit?.();
        return submission;
      },
    };
    const context: EngineRunContext = {
      activityRecordId: recordId,
      changeRequestId: CR_ID,
      phaseId: record.phaseId,
      // The developer and its code review run in the plan's first phase.
      planPhaseId: stepKey.startsWith('phase-') ? 'P1' : null,
      activityType,
      crNumber: 1,
      crSlug: 'cr',
      crTitle: 'CR',
      worktreePath: this.worktree,
      crDocsDir: `${this.worktree}/_rogo/change-requests/CR-1-cr`,
      stepKey,
      priorOutputs: options.priorOutputs ?? { ...this.priorOutputs },
      stepParameters: { designWasSkipped: false, cycle: 1 },
      documents: null,
      today: '2026-11-08',
      agentId: 'agent-null',
      ...(options.reviewedDeliveries !== undefined && {
        reviewedDeliveries: options.reviewedDeliveries,
      }),
      ...(options.upstream !== undefined && { upstream: options.upstream }),
      ...(options.completionInput !== undefined && { completionInput: options.completionInput }),
      ...(options.completionPolicy !== undefined && { completionPolicy: options.completionPolicy }),
      ...(options.generation !== undefined && { generation: options.generation }),
    };
    const counted = (options.countChecks ?? []).map(
      // eslint-disable-next-line security/detect-object-injection -- a CheckId, a literal key of CHECKS
      (id) => [id, vi.spyOn(CHECKS[id] as { run: (...args: never[]) => unknown }, 'run')] as const,
    );
    let outcome: EngineOutcome;
    try {
      outcome = await this.engine.runActivity({ contract, activityRole: role }, host, context);
    } catch (error) {
      outcome = {
        delivered: false,
        reason: 'no_submit',
        message: `threw: ${error instanceof Error ? error.message : String(error)}`,
        diagnostics: '',
      };
    }
    const checkRuns = Object.fromEntries(
      counted.map(([id, spy]) => [id, spy.mock.calls.length] as const),
    );
    for (const [, spy] of counted) spy.mockRestore();
    if (outcome.delivered) {
      const at = this.at();
      this.store.activityRecords.set(recordId, {
        ...this.record(recordId),
        status: 'success',
        completedAt: at,
        updatedAt: at,
      });
      // eslint-disable-next-line security/detect-object-injection -- a registered activity type
      this.priorOutputs[activityType] = unwrapPriorOutput(outcome.output);
    }
    const run: Run = { recordId, activityType, stepKey, submitted, outcome, checkRuns };
    this.runs.push(run);
    return run;
  }

  async run(activityType: string, options: RunOptions = {}): Promise<Run> {
    return await this.execute(this.dispatch(activityType, options), options);
  }

  /** Every activity of the pipeline up to `until` (excluded), in order. */
  async runUpTo(until: string, options: (activityType: string) => RunOptions = () => ({})) {
    for (const activityType of pipeline(listStructuredContracts())) {
      if (activityType === until) return;
      await this.run(activityType, options(activityType));
    }
  }

  record(id: string): ActivityRecordRow {
    const record = this.store.activityRecords.get(id);
    if (record === undefined) throw new Error(`no record ${id}`);
    return record;
  }

  /** The prior outputs of `types` the world holds, as a run of the pipeline was handed them. */
  priorOutputsOf(types: readonly string[]): Record<string, Json> {
    return Object.fromEntries(
      Object.entries(this.priorOutputs).filter(([type]) => types.includes(type)),
    );
  }

  /** The record's saved output — the delivery as every reader reads it. */
  saved(run: Run): Json {
    return this.record(run.recordId).outputData ?? {};
  }

  /** The last run of `activityType`. */
  last(activityType: string): Run {
    const run = this.runs.findLast((candidate) => candidate.activityType === activityType);
    if (run === undefined) throw new Error(`${activityType} did not run`);
    return run;
  }

  /** The repo paths the engine wrote for a run's record. */
  written(run: Run): string[] {
    return this.persister.writtenArtifacts
      .filter((call) => call.activityRecordId === run.recordId)
      .map((call) => call.artifact.relativePath);
  }

  /** The accepted delivery reference of `activityType`'s last delivery, materialised as today. */
  acceptedRef(activityType: string): CorrectionDelivery {
    const run = this.last(activityType);
    const ref = placementOf(activityType).openingRef;
    if (ref === null) throw new Error(`${activityType} opens no CR-scope step`);
    return materializeDesignDelivery(
      { stepKey: ref, activityType, recordId: run.recordId },
      {
        changeRequestId: CR_ID,
        definition: DEFINITION,
        records: [...this.store.activityRecords.values()],
      },
    );
  }

  cleanup(): void {
    rmSync(this.worktree, { recursive: true, force: true });
  }
}

const worlds: World[] = [];

function newWorld(trees?: DeliveredTreePort): World {
  const world = new World(trees);
  worlds.push(world);
  return world;
}

// The level's ancestors that ran on this change request: its parent chain (full depth — every
// declared level runs, so `parentWhenSkipped` is not taken), nearest first.
function ancestorsOf(level: LevelDefinition): LevelDefinition[] {
  const out: LevelDefinition[] = [];
  let parent = level.parent;
  while (parent !== null) {
    const found = LEVELS.find((entry) => entry.id === parent);
    if (found === undefined) throw new Error(`level ${level.id}: no parent ${parent}`);
    out.push(found);
    parent = found.parent;
  }
  return out;
}

function isObject(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function part(record: Json, name: string): Json {
  // eslint-disable-next-line security/detect-object-injection -- a part name of the plan's contract
  const value = record[name];
  return isObject(value) ? value : {};
}

// The checks a level's doer gate runs: its declared checks but the two the engine runs for every
// submission by capability (`CHECKS_THE_ENGINE_RUNS` — the obligation ledger and the claims), which
// a reviewer's run runs on its OWN submission, not on its doer's.
function gateChecksOf(level: LevelDefinition): CheckId[] {
  return level.checks.filter(
    (id): id is CheckId =>
      id in CHECKS && !(CHECKS_THE_ENGINE_RUNS as readonly string[]).includes(id),
  );
}

function byText(a: unknown, b: unknown): number {
  return String(a).localeCompare(String(b));
}

function byLevel(a: { level: string }, b: { level: string }): number {
  return a.level.localeCompare(b.level);
}

// A payload as its contract's stored schema reads it — what every reader of a record reads.
function readPayload(run: Run, payload: unknown): unknown {
  const lookup = protocolContractLookup(contractFor(run.activityType).id);
  if (lookup === null) throw new Error(`${run.activityType}: its contract declares no protocol`);
  return lookup.readPayload(payload);
}

// ── setup ─────────────────────────────────────────────────────────────────────

// The main world: the whole all-Null pipeline, every level's doer and every reviewer of it, each
// reviewer's run counting how often its doer level's checks' registered functions ran.
let main: World;

beforeAll(async () => {
  resetStructuredContracts();
  registerActivityContracts();
  registerDecisionMemory(new FakeDecisionMemory());
  registerDocumentCatalog(new FakeDocumentCatalog());
  registerCoChangeIndex(new FakeCoChangeIndex());
  registerPriorOutputReader(new FakePriorOutputReader());
  registerPlanFileStore(new FakePlanFileStore());
  main = newWorld();
  for (const activityType of pipeline(listStructuredContracts())) {
    const level = LEVELS.find((entry) => reviewersOf(entry).includes(activityType));
    await main.run(activityType, {
      ...(level !== undefined && { countChecks: gateChecksOf(level) }),
    });
  }
});

afterAll(() => {
  for (const world of worlds) world.cleanup();
  resetArtifactPersister();
  resetAssurancePinResolver();
  resetCoChangeIndex();
  resetDecisionMemory();
  resetDocumentCatalog();
  resetPlanFileStore();
  resetPriorOutputReader();
  resetStructuredContracts();
});

it('covers every declared level, its doer and every reviewer it declares', () => {
  const ran = main.runs.map((run) => run.activityType);
  for (const level of LEVELS) {
    expect(ran, level.id).toContain(level.doer);
    for (const reviewer of reviewersOf(level)) expect(ran, level.id).toContain(reviewer);
  }
});

// ── the suite, once per level ─────────────────────────────────────────────────

describe.each(LEVELS.map((level) => [level.id, level] as const))('level %s', (_id, level) => {
  const reviewers = reviewersOf(level);
  const doer = () => main.last(level.doer);
  const ancestors = ancestorsOf(level);

  // The worlds the upstream and stale cases run in, each its own store: the doer given its
  // ancestors as the legacy input (`reviewedDeliveries`) and as the upstream input (`upstream`).
  const upstream = { world: undefined as World | undefined, run: undefined as Run | undefined };
  const byId = { world: undefined as World | undefined, run: undefined as Run | undefined };
  const stale = new Map<string, { world: World; judged: Run; current: Run; verdict: Run }>();

  beforeAll(async () => {
    // Upstream: the pipeline up to the doer, then the doer given its ancestors' accepted ids.
    const world = newWorld();
    await world.runUpTo(level.doer);
    const refs = ancestors.map((ancestor) => world.acceptedRef(ancestor.doer));
    upstream.world = world;
    upstream.run = await world.run(
      level.doer,
      refs.length === 0 ? {} : { reviewedDeliveries: refs },
    );
    // By id: the same pipeline, the doer told its ancestors' accepted records, root first.
    const told = newWorld();
    await told.runUpTo(level.doer);
    byId.world = told;
    byId.run = await told.run(level.doer, {
      upstream: ancestors
        .map((ancestor) => ({ level: ancestor.id, recordId: told.last(ancestor.doer).recordId }))
        .toReversed(),
    });

    // Stale: per reviewer, the doer delivers A, the reviewer is dispatched on A, the doer delivers
    // B (its step run again), and only then does the reviewer submit. Dispatched as the workflow
    // dispatches a reviewer (3.1): handed its doer level's ancestors and the delivery it reviews,
    // A, by id.
    for (const reviewer of reviewers) {
      const at = newWorld();
      await at.runUpTo(level.doer);
      const judged = await at.run(level.doer);
      const dispatched = at.dispatch(reviewer, {
        upstream: ancestors
          .map((ancestor) => ({ level: ancestor.id, recordId: at.last(ancestor.doer).recordId }))
          .toReversed(),
        reviewed: { level: level.id, recordId: judged.recordId },
      });
      const current = await at.run(level.doer);
      const verdict = await at.execute(dispatched);
      stale.set(reviewer, { world: at, judged, current, verdict });
    }
  });

  it('every run of its worlds delivers (the suite’s own setup)', () => {
    const runs = [
      ...main.runs,
      ...(upstream.world?.runs ?? []),
      ...(byId.world?.runs ?? []),
      ...[...stale.values()].flatMap((entry) =>
        entry.world.runs.filter((r) => r !== entry.verdict),
      ),
    ];
    const failed = runs.flatMap((run) =>
      run.outcome.delivered ? [] : [`${run.activityType}: ${run.outcome.message}`],
    );
    expect(failed).toEqual([]);
    expect(runs.map((run) => run.activityType)).toContain(level.doer);
    // The stale verdicts are the case's: refused or not, a run that threw is the suite's own error.
    const threw = [...stale.values()].flatMap(({ verdict }) =>
      !verdict.outcome.delivered && verdict.outcome.message.startsWith('threw:')
        ? [`${verdict.activityType}: ${verdict.outcome.message}`]
        : [],
    );
    expect(threw).toEqual([]);
  });

  // ── writer → reader round trip ──────────────────────────────────────────────

  it("round trip: the doer's assembled record reads back with every part — its identity, its payload as submitted, its documents in `delivered`, its routing facts in `forWorkflow`", () => {
    const run = doer();
    const record = main.saved(run);
    // Holds today: the payload reads back as the submission, through its stored schema.
    expect(readPayload(run, record['payload'])).toEqual(readPayload(run, run.submitted));
    // Since Phase 2: every part under its own name; no framework value loose.
    for (const name of FRAMEWORK_DOER_PARTS) expect(record, `part ${name}`).toHaveProperty(name);
    expect(Object.values(part(record, 'identity'))).toEqual(
      expect.arrayContaining([run.recordId, level.id, level.doer, run.stepKey]),
    );
    expect(part(record, 'delivered')['documents']).toEqual(main.written(run));
    expect(Array.isArray(record['upstream'])).toBe(true);
    expect(Object.keys(record).filter((key) => LOOSE_DOER_KEYS.has(key))).toEqual([]);
  });

  describe.each(reviewers)('reviewer %s', (reviewer) => {
    const verdict = () => main.last(reviewer);

    it("round trip: the reviewer's assembled verdict reads back with its identity and its payload, no copy of it beside", () => {
      const run = verdict();
      const record = main.saved(run);
      // Holds today: the payload reads back as the submission, and the verdict is decided.
      expect(readPayload(run, record['payload'])).toEqual(readPayload(run, run.submitted));
      expect(record).toHaveProperty('decision');
      // Since Phase 2: the identity names the record; no copy of the payload beside it.
      expect(record, 'part identity').toHaveProperty('identity');
      expect(Object.values(part(record, 'identity'))).toEqual(
        expect.arrayContaining([run.recordId, level.id, reviewer, run.stepKey]),
      );
      expect(Object.keys(record).filter((key) => LOOSE_VERDICT_KEYS.has(key))).toEqual([]);
    });

    // ── a reviewer built from the delivery alone ─────────────────────────────

    it('is built from its doer’s delivery alone: the delivery names its record, its producer, its payload and its documents — what the gate history gives it today', () => {
      const run = verdict();
      // Holds today: the reviewer's view of its doer, read from the gate's history and the gate
      // position (`protocolRunState` → `reviewedDeliveryOf`).
      const state = protocolRunState({
        definition: DEFINITION,
        changeRequestId: CR_ID,
        stepKey: run.stepKey,
        activityType: reviewer,
        activityRecordId: run.recordId,
        side: 'reviewer',
        submittedBy: 'agent',
        records: [...main.store.activityRecords.values()],
        lookup: protocolContractLookup,
      });
      const fromHistory = state.gate.reviewed;
      expect(fromHistory?.recordId).toBe(doer().recordId);
      expect(fromHistory?.adapter.side).toBe('doer');
      // Since Phase 2: the delivery itself says whose it is — the record id and the producer in
      // its identity, the documents in `delivered`.
      const delivery = main.saved(doer());
      const identity = Object.values(part(delivery, 'identity'));
      const fromDelivery = {
        recordId: identity.includes(doer().recordId) ? doer().recordId : undefined,
        activityType: identity.includes(level.doer) ? level.doer : undefined,
        payload: protocolContractLookup(String(delivery['contractId']))?.readPayload(
          delivery['payload'],
        ),
        documents: part(delivery, 'delivered')['documents'] ?? [],
      };
      expect(fromDelivery).toEqual({
        recordId: fromHistory?.recordId,
        activityType: fromHistory?.activityType,
        payload: fromHistory?.payload,
        documents: fromHistory?.documents ?? [],
      });
    });

    // ── checks read, not recomputed ──────────────────────────────────────────

    // Since Phase 4: code review reads the developer's saved `code.requirement-specs` result
    // (`code-review/contract.ts`, `savedRequirementSpecsOf`); no reviewer runs its doer's checks.
    it("re-runs none of its doer's gate checks (the registered functions): it reads the saved result", () => {
      const runs = verdict().checkRuns;
      expect(Object.keys(runs).toSorted(byText)).toEqual(gateChecksOf(level).toSorted(byText));
      expect(Object.entries(runs).filter(([, count]) => count > 0)).toEqual([]);
    });

    // ── a stale `reviewed` refused ───────────────────────────────────────────

    it('its verdict names the delivery it judged (`reviewed`)', () => {
      const record = main.saved(verdict());
      expect(record).toHaveProperty('reviewed.recordId', doer().recordId);
    });

    it('a verdict on a delivery other than the one under review is refused as stale, naming both', () => {
      const entry = stale.get(reviewer);
      if (entry === undefined) throw new Error(`no stale world for ${reviewer}`);
      // Holds today: the reviewer was dispatched on A, and B was delivered after it.
      const dispatchedAt = entry.world.record(entry.verdict.recordId).createdAt.getTime();
      expect(entry.world.record(entry.judged.recordId).completedAt?.getTime()).toBeLessThan(
        dispatchedAt,
      );
      expect(entry.world.record(entry.current.recordId).completedAt?.getTime()).toBeGreaterThan(
        dispatchedAt,
      );
      // Red today: the verdict is accepted.
      const outcome = entry.verdict.outcome;
      expect(outcome.delivered).toBe(false);
      expect(outcome.delivered ? '' : outcome.message).toContain(entry.judged.recordId);
      expect(outcome.delivered ? '' : outcome.message).toContain(entry.current.recordId);
    });
  });

  it('writes the declared completion source through its actual modern engine contract', async () => {
    if (level.completion === undefined)
      throw new Error(`Missing completion declaration for ${level.id}`);
    const world = newWorld();
    await world.runUpTo(level.doer);
    const run = await world.run(level.doer, {
      upstream: ancestors.map((ancestor) => ({
        level: ancestor.id,
        recordId: world.last(ancestor.doer).recordId,
      })),
      completionInput: { level: level.id, aggregate: false },
      completionPolicy: level.completion,
      generation: 0,
    });
    expect(run.outcome.delivered, run.outcome.delivered ? '' : run.outcome.message).toBe(true);
    const saved = readDoerDelivery(world.saved(run));
    const pointer = saved.completion?.sourceAssessments?.find(
      (entry) => entry.source === 'obligation',
    );
    expect(pointer).toBeDefined();
    const receipt = saved.completion?.assessments.find(
      (entry) => entry.inputDigest === pointer?.inputDigest,
    );
    expect(receipt).toMatchObject({
      transition: 'record_submission',
      binding: { generation: 0, conditionSetRevision: level.completion.revision },
    });
    expect(
      receipt?.conditions?.every((condition) => condition.owner.recordId === run.recordId),
    ).toBe(true);
    for (const condition of receipt?.conditions ?? []) {
      const source = COMPLETION_SOURCES.find((entry) => entry.source === condition.source.kind);
      expect(source?.transitions).toContain(receipt?.transition);
      expect(source?.proof).toContain(condition.proof);
    }
  });

  it('adapts its actual saved checks through the same declared completion source without rerunning domain checks', () => {
    const run = doer();
    const delivery = readDoerDelivery(main.saved(run));
    const declarations = level.checks.map((id) => {
      const declared = new Map(Object.entries(CHECKS)).get(id);
      if (declared === undefined) throw new Error(`Missing declared check ${id}`);
      return declared;
    });
    const assessment = recordedChecksCompletion({
      checks: declarations,
      recorded: delivery.checks,
      binding: completionBindingOf({
        generation: 0,
        conditionSetRevision: level.completion?.revision ?? null,
        deliveries: [{ level: level.id, recordId: run.recordId }],
        deliveryDigests: [
          { recordId: run.recordId, digest: delivery.delivered.payloadDigest ?? 'unreadable' },
        ],
      }),
      transition: 'approve_delivery',
      targetAttempt: `${level.id}-completion-review`,
      level: level.id,
      recordId: run.recordId,
    });
    expect(assessment.eligible).toBe(true);
    expect(new Set(assessment.conditions?.map((condition) => condition.source.id))).toEqual(
      new Set(
        declarations
          .filter((check) => check.completion?.adapter !== 'requirement_proof')
          .map((check) => check.id),
      ),
    );
    for (const condition of assessment.conditions ?? []) {
      const declaration = declarations.find((check) => check.id === condition.source.id);
      expect(condition.owner).toMatchObject({ level: level.id, recordId: run.recordId });
      expect(condition.enforcement).toBe(
        declaration?.mode === 'blocking' ? 'mandatory' : 'advisory',
      );
    }
    expect(delivery.checks).toEqual(readDoerDelivery(main.saved(run)).checks);
  });

  // ── `upstream` equals the ids given ─────────────────────────────────────────

  // A level with no ancestor (the architect) records `[]`, which is all it was given; a level with
  // ancestors records their ids (Phase 3) — told them as the upstream input, or as the legacy input
  // the activity side converts.
  for (const [input, told] of [
    ['the legacy `reviewedDeliveries` input', upstream],
    ['the `upstream` input', byId],
  ] as const)
    it(`records \`upstream\`: the \`{ level, recordId }\` of every ancestor delivery it was given, by id — ${input}`, () => {
      const world = told.world;
      const run = told.run;
      if (world === undefined || run === undefined) throw new Error('no upstream world');
      const given = ancestors.map((ancestor) => ({
        level: ancestor.id,
        recordId: world.last(ancestor.doer).recordId,
      }));
      // The run delivered, given the ids of the deliveries it is built on.
      expect(run.outcome.delivered).toBe(true);
      // The delivery records each of them.
      const recorded = world.saved(run)['upstream'];
      expect(
        Array.isArray(recorded)
          ? [...(recorded as { level: string }[])].toSorted(byLevel)
          : recorded,
      ).toEqual(given.toSorted(byLevel));
    });

  // ── checks read, not recomputed ─────────────────────────────────────────────

  // Since Phase 4: every declared check — the gate's own, blocking and advisory, and the engine's
  // two — is recorded in full, its items and its findings, a clear result included.
  it('keeps every check its level declares, in full — clear ones included — so its reviewer reads them and never re-derives one', () => {
    const record = main.saved(doer());
    const saved = Array.isArray(record['checks']) ? (record['checks'] as unknown[]) : [];
    const entries = saved.filter(isObject);
    expect(entries.map((entry) => entry['checkId']).toSorted(byText)).toEqual(
      [...level.checks].toSorted(byText),
    );
    for (const entry of entries) {
      expect(Array.isArray(entry['items']), String(entry['checkId'])).toBe(true);
      expect(Array.isArray(entry['findings']), String(entry['checkId'])).toBe(true);
    }
  });
});

// ── the final review: its own case (5.5) ──────────────────────────────────────

// A phase's developer run's step key, phase by phase.
function phaseKey(phase: number): string {
  return `${activityStepId(phaseStepId(phase, 'work'), 'developer')}/cycle-1`;
}

// The final review is no reviewer of one doer delivery, and in no level's `reviewers`: it judges
// every phase's developer delivery as one aggregate (`review-protocol/aggregate-review.ts`) — each
// by its exact id, attested phase by phase — and from its second round the developer's fix at
// change-request scope, the delivery under review, over the whole CR's tree. Its world: the
// pipeline up to the developer, the developer in two phases, the final review handed what the
// workflow hands it (`workflows/upstream.ts`), the CR-scope fix, the second round.
describe('the final review (`cr_reviewer`), on its aggregate adapter', () => {
  const FINAL_GATE = DEFINITION.cr.steps.find(
    (step) =>
      step.kind === 'gate_cycle' && step.config.validatorActivityTypes.includes('cr_reviewer'),
  );
  if (FINAL_GATE === undefined) throw new Error('the frozen table has no final review');
  const developer = LEVELS.find((level) => level.id === 'developer');
  if (developer === undefined) throw new Error('no developer level');
  const TREE = 'whole-cr-tree';
  const trees: DeliveredTreePort = {
    exclusionOf: () => Promise.resolve([]),
    underReview: () => Promise.resolve({ tree: TREE, exclusion: DELIVERY_TREE_EXCLUSION }),
  };
  const finalKey = (type: string, cycle: number) =>
    `${activityStepId(FINAL_GATE.id, type)}/cycle-${String(cycle)}`;
  const ref = (recordId: string) => ({ level: developer.id, recordId });

  const at = {
    world: undefined as World | undefined,
    phases: [] as Run[],
    ancestors: [] as UpstreamRef[],
    round1: undefined as Run | undefined,
    untold: undefined as Run | undefined,
    fix: undefined as Run | undefined,
    round2: undefined as Run | undefined,
    stale: undefined as { verdict: Run; fix: Run } | undefined,
    // The prior output keys each first round's gate context was built over — the lists it attests.
    shown: new Map<string, string[]>(),
  };
  // What the gatherer hands it (`cr-reviewer/definition.ts`): the triage, the designs and the
  // plan by type, every phase's developer delivery under its own key.
  const phaseOutputs = (world: World, phases: readonly Run[]) => ({
    ...world.priorOutputsOf([
      'request_intake',
      'design_triage',
      'solution_architect',
      'detailed_design',
      'release_planner',
    ]),
    ...Object.fromEntries(
      phases.map((run, index) => [
        `developer@phase-${String(index + 1)}`,
        unwrapPriorOutput(world.saved(run)),
      ]),
    ),
  });

  beforeAll(async () => {
    const world = newWorld(trees);
    await world.runUpTo(developer.doer);
    at.ancestors = ancestorsOf(developer)
      .map((ancestor) => ({ level: ancestor.id, recordId: world.last(ancestor.doer).recordId }))
      .toReversed();
    for (const phase of [1, 2])
      at.phases.push(
        await world.run(developer.doer, {
          phaseId: `phase-${String(phase)}`,
          stepKey: phaseKey(phase),
          upstream: at.ancestors,
        }),
      );
    const handed = phaseOutputs(world, at.phases);
    const phaseRefs = at.phases.map((run) => ref(run.recordId));
    const contract = contractFor('cr_reviewer');
    const build = vi.spyOn(contract, 'buildGateContext');
    try {
      // Round 1: no CR-scope delivery yet.
      at.round1 = await world.run('cr_reviewer', {
        stepKey: finalKey('cr_reviewer', 1),
        upstream: [...at.ancestors, ...phaseRefs],
        priorOutputs: handed,
      });
      // The same round as a run told nothing (an unpatched history): it attests the same lists.
      at.untold = await world.run('cr_reviewer', {
        stepKey: finalKey('cr_reviewer', 1),
        priorOutputs: handed,
      });
      for (const [run, call] of [at.round1, at.untold].map(
        (entry, index) => [entry, build.mock.calls.at(index)] as const,
      ))
        at.shown.set(run.recordId, Object.keys(call?.[0].priorOutputs ?? {}).toSorted(byText));
    } finally {
      build.mockRestore();
    }
    // The CR-scope fix, then round 2 handed it too.
    at.fix = await world.run(developer.doer, {
      stepKey: finalKey(developer.doer, 2),
      upstream: at.ancestors,
    });
    at.round2 = await world.run('cr_reviewer', {
      stepKey: finalKey('cr_reviewer', 2),
      upstream: [...at.ancestors, ...phaseRefs, ref(at.fix.recordId)],
      priorOutputs: handed,
    });
    at.world = world;

    // Stale: a first round dispatched on the phase deliveries alone, a CR-scope fix delivered
    // before its verdict.
    const late = newWorld(trees);
    await late.runUpTo(developer.doer);
    const lateAncestors = ancestorsOf(developer)
      .map((ancestor) => ({ level: ancestor.id, recordId: late.last(ancestor.doer).recordId }))
      .toReversed();
    const latePhases = [
      await late.run(developer.doer, {
        phaseId: 'phase-1',
        stepKey: phaseKey(1),
        upstream: lateAncestors,
      }),
    ];
    const dispatched = late.dispatch('cr_reviewer', {
      stepKey: finalKey('cr_reviewer', 1),
      upstream: [...lateAncestors, ...latePhases.map((run) => ref(run.recordId))],
    });
    const fix = await late.run(developer.doer, {
      stepKey: finalKey(developer.doer, 2),
      upstream: lateAncestors,
    });
    const verdict = await late.execute(dispatched, {
      priorOutputs: phaseOutputs(late, latePhases),
    });
    at.stale = { verdict, fix };
  });

  const ran = (run: Run | undefined): Run => {
    if (run === undefined) throw new Error('the final review’s world did not run');
    return run;
  };

  it('is no reviewer of the developer’s level: its adapter declares the level it aggregates', () => {
    expect(reviewersOf(developer)).not.toContain('cr_reviewer');
    const adapter = contractFor('cr_reviewer').reviewProtocol;
    expect(adapter?.side === 'reviewer' ? adapter.aggregates : undefined).toBe(developer.id);
  });

  it('every run of its world delivers', () => {
    const runs = [...(at.world?.runs ?? []), ...at.phases];
    expect(
      runs.flatMap((run) =>
        run.outcome.delivered ? [] : [`${run.activityType}: ${run.outcome.message}`],
      ),
    ).toEqual([]);
  });

  it('first round: its verdict names every phase delivery by id and the whole CR’s tree — no CR-scope delivery yet', () => {
    const world = at.world;
    if (world === undefined) throw new Error('no world');
    const reviewed = part(world.saved(ran(at.round1)), 'reviewed');
    expect(reviewed).toEqual({
      recordId: null,
      delivered: null,
      upstream: [...at.ancestors, ...at.phases.map((run) => ref(run.recordId))],
      tree: TREE,
    });
  });

  it('a later round: the CR-scope fix is the delivery under review, named beside every phase delivery', () => {
    const world = at.world;
    if (world === undefined) throw new Error('no world');
    const fix = ran(at.fix);
    const reviewed = part(world.saved(ran(at.round2)), 'reviewed');
    expect(reviewed['recordId']).toBe(fix.recordId);
    expect(reviewed['upstream']).toEqual([
      ...at.ancestors,
      ...at.phases.map((run) => ref(run.recordId)),
      ref(fix.recordId),
    ]);
    expect(reviewed['tree']).toBe(TREE);
  });

  it('its per-phase attestations stay: the same, phase by phase, whether it was handed its upstream or not', () => {
    const world = at.world;
    if (world === undefined) throw new Error('no world');
    const attested = (run: Run) => part(world.saved(run), 'attestations');
    expect(attested(ran(at.round1))).toEqual(attested(ran(at.untold)));
    // The lists it is shown: each phase's under its own key, the designs and the plan — the same
    // keys handed by id as by recency, and no developer list beside the phases'.
    const told = at.shown.get(ran(at.round1).recordId);
    expect(told).toEqual(at.shown.get(ran(at.untold).recordId));
    expect(told).toEqual(expect.arrayContaining(['developer@phase-1', 'developer@phase-2']));
    expect(told).not.toContain('developer');
  });

  it('a first round whose CR-scope fix arrived after its dispatch is refused as stale, naming the fix', () => {
    const stale = at.stale;
    if (stale === undefined) throw new Error('no stale world');
    expect(stale.fix.outcome.delivered).toBe(true);
    const outcome = stale.verdict.outcome;
    expect(outcome.delivered).toBe(false);
    expect(outcome.delivered ? '' : outcome.message).toContain('stale review');
    expect(outcome.delivered ? '' : outcome.message).toContain(stale.fix.recordId);
  });

  it.each([
    { name: 'modern changed tree', modern: true, changed: true, stale: true },
    { name: 'modern unchanged tree', modern: true, changed: false, stale: false },
    { name: 'legacy changed tree', modern: false, changed: true, stale: false },
  ])('checks the resulting whole tree at final submit: $name', async ({
    modern,
    changed,
    stale,
  }) => {
    let tree = TREE;
    const underReview = vi.fn(() => Promise.resolve({ tree, exclusion: DELIVERY_TREE_EXCLUSION }));
    const world = newWorld({ exclusionOf: () => Promise.resolve([]), underReview });
    await world.runUpTo(developer.doer);
    const ancestors = ancestorsOf(developer)
      .map((ancestor) => ({ level: ancestor.id, recordId: world.last(ancestor.doer).recordId }))
      .toReversed();
    const phase = await world.run(developer.doer, {
      phaseId: 'phase-1',
      stepKey: phaseKey(1),
      upstream: ancestors,
    });
    expect(phase.outcome.delivered).toBe(true);
    underReview.mockClear();
    const verdict = await world.run('cr_reviewer', {
      stepKey: finalKey('cr_reviewer', 1),
      upstream: [...ancestors, ref(phase.recordId)],
      priorOutputs: phaseOutputs(world, [phase]),
      ...(modern && { completionInput: { level: developer.id, aggregate: true } }),
      beforeSubmit: () => {
        if (changed) tree = 'tree-after-dispatch';
      },
    });
    expect(verdict.submitted).toMatchObject({ decision: 'approved' });
    if (stale) {
      expect(verdict.outcome).toMatchObject({ delivered: false, reason: 'stale_review' });
      expect(verdict.outcome.delivered ? '' : verdict.outcome.message).toContain('tree');
      expect(world.saved(verdict)).toEqual({});
    } else {
      expect(verdict.outcome).toMatchObject({ delivered: true });
      expect(part(world.saved(verdict), 'reviewed')).toMatchObject({ recordId: null, tree: TREE });
    }
    expect(underReview).toHaveBeenCalledTimes(modern ? 2 : 1);
  });
});
