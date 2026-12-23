import { contractForRun } from '../../../src/change-requests/core/structured-contract/index.js';
import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';

// The revise-input baseline (_plans/obligation-list-review-and-scoped-revision.md, step 0.2).
// Taken before any of the plan's changes, so each later phase can tell the diffs it meant from
// the ones it did not: a phase lists its intended diffs here before it starts (0.3), and any
// other change is a bug. Update a snapshot only on purpose, with the reason written in the phase
// that does it.
//
// Phase 3's intended diff (3.1): the doer's revise prompt gains a `revise_brief` section after
// `failed_list` — its previous work (the base record and digest the engine holds its envelope to,
// its documents), the failed entry ids, the parts in bounds and how to submit edits; a doer that
// cannot apply edits yet (the developer) is told to resubmit whole. Nothing else moves.
//
// It pins, after a review round that failed, what the doer is handed on its revise turn and what
// the round-2 reviewer owes of the obligation lists — in three cases:
//
//   (i)   an agent reviewer disputes one obligation and sends the design back (design gate, L2);
//   (ii)  the verification fails, so the reviewer is skipped (code gate in a phase, L2);
//   (iii) a person sends the design back (design gate, L2, the reviewer a person): a one-click
//         send-back with a comment, and a structured verdict from the review surface.
//
// Each case drives the real `runGateCycle` with a scripted execute function, and snapshots:
//
//   calls     every execute input the gate passed, in order — the producer's revise call among
//             them, with its `priorComments`;
//   events    what the gate published (the `cr.gate.cycle.iterated` payload carries
//             `accumulated`);
//   result    the gate's step result;
//   verdicts  what each review round answered, as the gate received it: an agent's stored
//             output (its contract's real `outputOf`), a person's verdict (`mapVerdict`, with the
//             structured verdict's hoisted routing when it came from the review surface);
//   revise    the revise turn as the activity side receives it: the record row the real
//             `ActivityExecutor` opens for it (stub prisma, `inputData` whole), the params it hands
//             the context gatherer (`priorComments` → the context's `reviewComments`), and the
//             prior outputs the doer's own activity definition collects (`collectPriorOutput`,
//             the code both gatherers run) — the doer's previous work is not among them today;
//   owed      per reviewer run, the obligations the reviewer owes, built by its real contract's
//             `buildGateContext` over the prior outputs its definition collects at that moment
//             (the producer's latest output, as `latestOutput` returns it; `reads` names each
//             record by its summary, so a round-2 reviewer is seen reading the revision): `shown` is
//             `owedAttestations` (the list its prompt renders), `refusedIfUnattested` is what the
//             obligation-ledger rule's `missingRule` demands of a submission that attests nothing
//             (null: it demands nothing — a person owes no attestation of every obligation).
//
// The reviewer is delivered no document profile here (`documentProfile` absent: every document's
// obligations are owed — the narrowing by delivered documents is not what this plan changes).
//   prompt    (inside `revise`) the doer's revise-turn user message, section by section, as the
//             real `ContextGatherer` builds its context and `userMessageSections` renders it: the
//             gatherer is handed exactly the params the executor handed its own, its activity row is
//             the doer's real definition (contract, role, context requirements), and its ports are
//             the harness's fakes over the gate's records as the executor and the reconciler write
//             them (`store.activityRecords`: the opening delivery, each verdict — a person's through
//             the real `recordVerdictOnActivity` — and the revise run's own in-progress row). The
//             cycle brief, the review threads, the Review Comments section and a redo's
//             instructions come from those records. The worktree is the fake git's, which holds no
//             file: the gate history (step folders on disk, pinned by
//             gate-history-builder.baseline.spec.ts), documents and the code map render empty.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import type { CompiledDocument, DocumentConformance, UpstreamConformance } from '@rogo/api-schemas';
import { designReviewVerdictSchema, flatLegacyView } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/contract.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { contextRequirementsSchema } from '../../../src/change-requests/core/domain/context-requirement-schema.js';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type {
  ExecuteActivityInput,
  GatherContextParams,
} from '../../../src/change-requests/core/domain/inputs.js';
import { collectPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getArtifactPersister } from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getContextGatherer } from '../../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getPhaseService } from '../../../src/change-requests/core/ports/PhaseService.port.js';
import { getPriorOutputReader } from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { hoistedRouting } from '../../../src/change-requests/core/reconcile/contract-finalize.js';
import { recordVerdictOnActivity } from '../../../src/change-requests/core/reconcile/project-verdict.js';
import { priorOutputDirectivesAt } from '../../../src/change-requests/core/review-protocol/roster.js';
import type {
  GateContextInput,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { outputOf } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { ContextGatherer } from '../../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import {
  formatFailures,
  formatPasses,
} from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import { mapVerdict } from '../../../src/change-requests/infrastructure/temporal/workflows/human-resolver.js';
import type { HumanStepResolver } from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import type { HumanVerdictMessage } from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';
import { env } from '../../../src/env.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import { owedAttestations } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { stampDocumentVerification } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { obligationLedgerRule } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

type Json = Record<string, unknown>;

const CREATED = new Date('2026-01-01T00:00:00.000Z');
const CORRELATION = 'corr_revise-input-baseline';
const RECORD_ID = 'a0000000-0000-4000-8000-0000000000b2';
// A worktree that does not exist: the gate context's snapshot predicate is null (not checked).
const NO_WORKTREE = '/nonexistent/revise-input-baseline/worktree';

// The seeded headless producer the revise turn runs on (prisma/seed-agents.ts).
const PRODUCER_AGENT = '00000000-0000-4000-8000-000000000048'; // headless-claude-sonnet-5-5

function seededAgent(id: string): Agent {
  const seed = SEED_AGENTS.find((s) => s.id === id);
  if (seed === undefined) throw new Error(`no seeded agent ${id}`);
  const entry = SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null;
  return mapAgent({
    id: seed.id,
    description: seed.description,
    type: seed.type,
    family: seed.family,
    ...seedAgentFields(seed),
    modelEntryId: seed.modelEntryId,
    modelEntry: entry,
    configuration: seed.configuration,
    isActive: true,
    createdAt: CREATED,
    updatedAt: CREATED,
  });
}

// Every Date becomes a marker and every named id its label, so the snapshot holds what the code
// decided and none of what the clock or the fake store's counters did.
function normalised(value: unknown, labels: ReadonlyMap<string, string>): unknown {
  if (value instanceof Date) return '<date>';
  if (typeof value === 'string') {
    let out = value;
    for (const [id, label] of labels) out = out.replaceAll(id, label);
    return out;
  }
  if (Array.isArray(value)) return value.map((item) => normalised(item, labels));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalised(item, labels)]),
    );
  }
  return value;
}

// ── The documents and the lists the doers answer ──────────────────────────────

function doc(overrides: Partial<CompiledDocument>): CompiledDocument {
  return {
    id: 'check.sample',
    title: 'A sample document',
    description: 'A test document.',
    kind: 'checklist',
    status: 'active',
    concerns: ['process'],
    activities: { designer: 'Walk every item.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/checklists/sample.md',
    body: '## Items\n\n1. One.',
    bodySections: [],
    statement: '',
    digest: '0123abcd',
    ...overrides,
  };
}

// The design's documents: a blocking checklist the designer answers in its own work (two musts;
// a reviewer of code owes neither), a blocking rule (one must) and an advisory standard (two
// explains and a guideline, which is listed and never owed).
const DESIGN_CHECKLIST = doc({
  id: 'check.design-review',
  answeredInWork: true,
  body: '## Items\n\n1. The rollback order is stated.\n2. The retry bound is named.',
});
const LOGGER_RULE = doc({
  id: 'rule.logger',
  kind: 'rule',
  modality: 'must',
  body: '## Statement\n\nRuntime output goes through the logger.',
});
const NAMING_STANDARD = doc({
  id: 'std.naming',
  kind: 'standard',
  severity: 'advisory',
  evidence: 'none',
  body: '## Summary\n\nNames.\n\n## Conventions\n\n1. Kebab files.\n2. Verb functions.\n3. [guideline] Short names.',
});
// The developer's own: the logger rule and a blocking test checklist (two musts).
const TEST_CHECKLIST = doc({
  id: 'check.tests',
  activities: { coder: 'Walk every item.' },
  body: '## Items\n\n1. A test covers the retry bound.\n2. The test names the bound it checks.',
});

function profileOf(activityType: string, entries: CompiledDocument[]): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: `profile-${activityType}`,
    warnings: [],
    entries: entries.map((entry) => ({ ...entry, matchedBy: [activityType] })),
  };
}

const DESIGN_PROFILE = profileOf('solution_architect', [
  DESIGN_CHECKLIST,
  LOGGER_RULE,
  NAMING_STANDARD,
]);
const DEVELOPER_PROFILE = profileOf('developer', [LOGGER_RULE, TEST_CHECKLIST]);

// The doer's answers, stamped as its contract stamps them, with the list it answered.
function answered(profile: DocumentProfile, rows: DocumentConformance[]): Json {
  return {
    documentConformance: stampDocumentVerification(rows, {
      profile,
      pathExists: null,
      acceptedDecisionIds: [],
    }),
    obligationLedger: obligationLedgerFor(profile.entries),
  };
}

const DESIGN_ANSWERS: DocumentConformance[] = [
  {
    documentId: 'check.design-review',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: 'design/design.md#rollback' },
      { n: 2, status: 'holds', locator: 'design/design.md#retry-bound' },
    ],
  },
  {
    documentId: 'rule.logger',
    status: 'holds',
    locator: 'src/logger.ts',
    items: [{ n: 1, status: 'holds', locator: 'src/logger.ts' }],
  },
  {
    documentId: 'std.naming',
    status: 'holds',
    items: [
      { n: 1, status: 'holds' },
      { n: 2, status: 'not_followed', reason: 'the stored name is kept' },
    ],
  },
];

const DEVELOPER_ANSWERS: DocumentConformance[] = [
  {
    documentId: 'rule.logger',
    status: 'holds',
    locator: 'src/retry.ts',
    items: [{ n: 1, status: 'holds', locator: 'src/retry.ts' }],
  },
  {
    documentId: 'check.tests',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: 'test/retry.spec.ts' },
      { n: 2, status: 'holds', locator: 'test/retry.spec.ts' },
    ],
  },
];

// ── The outputs, as their records store them ──────────────────────────────────

function succeeded(outputData: Json): StepExecutionResult {
  return { status: 'success', activityRecordIds: [], outputData };
}

// The design triage at step 1 — every CR gate's level source — at L2.
const TRIAGE: Json = {
  shape: 'structured',
  contractId: 'design_triage@1',
  payload: {
    rigor: { readings: [{ area: 'reporting', rigor: null }], judgedWithoutDeclaredClass: true },
    requiredAnalyses: [],
    risks: [],
    decisions: [],
  },
  documents: [],
  depth: 'minimal',
  assuranceLevel: 2,
};

// The design, at a revision: a stored `solution_design@1` payload — the CR-3 fixture's cut down
// to minimal depth, its first three alternatives and first decision (untagged), and no risk,
// analysis, interface or data-model change — with this spec's answers. A payload its contract's stored schema reads, so the gate's fold sees the delivery.
const FIXTURE_DESIGN = (
  JSON.parse(
    readFileSync(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../fixtures/prior-outputs/cr-3/solution_architect.json',
      ),
      'utf8',
    ),
  ) as { payload: Json }
).payload;

function design(revision: number): Json {
  const alternatives = FIXTURE_DESIGN['alternatives'] as unknown[];
  const decisions = FIXTURE_DESIGN['decisions'] as Json[];
  return {
    shape: 'structured',
    summary: `Design revision ${String(revision)}: bound the payment retry`,
    contractId: 'solution_design@1',
    payload: {
      ...FIXTURE_DESIGN,
      depth: 'minimal',
      alternatives: alternatives.slice(0, 3),
      decisions: decisions.slice(0, 1).map((decision) => ({ ...decision, tags: [] })),
      risks: [],
      analyses: {},
      interfaceChanges: [],
      dataModelChanges: [],
      documentConformance: DESIGN_ANSWERS,
    },
    documents: [],
    depth: 'minimal',
    oneWayDoor: false,
    ...answered(DESIGN_PROFILE, DESIGN_ANSWERS),
  };
}

// The developer's delivery, at a revision: a stored `developer@1` payload.
function delivery(revision: number): Json {
  const fileChanges = [
    {
      filePath: 'src/retry.ts',
      operation: 'modify',
      isTest: false,
      summary: ['The retry stops after three attempts.'],
    },
    {
      filePath: 'test/retry.spec.ts',
      operation: revision === 1 ? 'create' : 'modify',
      isTest: true,
      summary: ['A test holds the retry to its bound.'],
    },
  ];
  return {
    shape: 'structured',
    summary: `Delivery ${String(revision)}: bound the payment retry`,
    contractId: 'developer@1',
    payload: {
      summary: ['The payment retry is bounded at three attempts.'],
      fileChanges,
      documentConformance: DEVELOPER_ANSWERS,
    },
    documents: [],
    fileChanges,
    ...answered(DEVELOPER_PROFILE, DEVELOPER_ANSWERS),
  };
}

// What `local_verification` records for its checks (`verifyHandler`'s success shape).
function verification(ok: boolean): Json {
  const checks = [
    { name: 'typecheck', command: 'pnpm typecheck', exitCode: 0, ok: true, outputTail: '' },
    {
      name: 'test',
      command: 'pnpm test',
      exitCode: ok ? 0 : 1,
      ok,
      outputTail: ok ? '' : 'FAIL test/retry.spec.ts > stops after the bound\nexpected 3, got 4',
    },
  ];
  return {
    shape: 'system_result',
    summary: ok ? 'verification passed' : 'verification failed',
    decision: ok ? 'approved' : 'rejected',
    comments: ok ? formatPasses(checks) : formatFailures(checks),
    packageManager: 'pnpm',
    checks,
  };
}

const APPROVED: Json = { decision: 'approved', payload: { verdict: 'approve' } };

// An agent's confirm of each owed design obligation, and a dispute of `check.design-review#1`.
const ROUND_1_ATTESTATIONS: UpstreamConformance[] = [
  {
    documentId: 'check.design-review',
    obligationId: 'check.design-review#1',
    activityType: 'solution_architect',
    assessment: 'disputed',
    reason: 'The Rollback section lists the steps but not their order.',
  },
  {
    documentId: 'check.design-review',
    obligationId: 'check.design-review#2',
    activityType: 'solution_architect',
    assessment: 'confirmed',
    reason: 'The Retry bound section names three attempts.',
    locator: 'design/design.md#retry-bound',
  },
  {
    documentId: 'rule.logger',
    obligationId: 'rule.logger#1',
    activityType: 'solution_architect',
    assessment: 'confirmed',
    reason: 'The retry logs through the shared logger.',
    locator: 'src/logger.ts',
  },
  {
    documentId: 'std.naming',
    obligationId: 'std.naming#1',
    activityType: 'solution_architect',
    assessment: 'confirmed',
    reason: 'The new file is kebab-case.',
  },
  {
    documentId: 'std.naming',
    obligationId: 'std.naming#2',
    activityType: 'solution_architect',
    assessment: 'confirmed',
    reason: 'Keeping the stored name is the accepted reason.',
  },
];

// ── The harness ───────────────────────────────────────────────────────────────

class Done extends BaseAgent {
  protected doExecute(): Promise<AgentResult> {
    return Promise.resolve({
      status: 'success',
      outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
      artifacts: [],
    });
  }
}

interface StubWrites {
  opened: Json[];
}

function row(id: string) {
  return Promise.resolve({ id, attemptNumber: 1 });
}

// The executor's own writes; no producer record to read back.
function stubPrisma(writes: StubWrites): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: Json & { id: string } }) => {
        writes.opened.push(args.data);
        return row(args.data.id);
      },
      upsert: (args: { where: { id: string }; create: Json }) => {
        writes.opened.push(args.create);
        return row(args.where.id);
      },
      update: ({ where }: { where: { id: string } }) => row(where.id),
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: () => Promise.resolve([]),
      findFirst: () => Promise.resolve(null),
    },
  } as unknown as PrismaClient;
}

let harness: TestHarness;
// The minute each record of the gate is written at, counted per test.
let clock = 0;

beforeEach(() => {
  harness = buildTestApp();
  clock = 0;
  const nullAgent = harness.store.agents.get(TEST_IDS.nullAgentId);
  if (nullAgent === undefined) throw new Error('the harness seeds the Null agent');
  harness.store.agents.set(PRODUCER_AGENT, {
    ...nullAgent,
    ...seededAgent(PRODUCER_AGENT),
    id: PRODUCER_AGENT,
  });
  // The doers' revise turns run on the seeded headless producer.
  for (const [key, assignment] of harness.store.activityAgents) {
    if (
      assignment.activityType === 'solution_architect' ||
      assignment.activityType === 'developer'
    ) {
      harness.store.activityAgents.set(key, { ...assignment, agentId: PRODUCER_AGENT });
    }
  }
  (getAgentFactory() as FakeAgentFactory).registerCreator(
    'headless:claude_code',
    (config) => new Done(config),
  );
});

afterEach(() => {
  resetAllPorts();
  vi.restoreAllMocks();
});

function reader(): FakePriorOutputReader {
  return getPriorOutputReader() as FakePriorOutputReader;
}

const GATE_START = Date.parse('2026-10-15T10:00:00.000Z');
const RESOLVED_AT = new Date('2026-10-15T12:00:00.000Z');

// One record of the gate as the executor writes it (`inputData.stepKey`, the output it closed
// with), in the order the gate ran — what the gatherer's protocol fold reads back.
function putRecord(row: {
  id: string;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  stepKey: string;
  status: string;
  outputData: Json | null;
}): void {
  clock += 1;
  const at = new Date(GATE_START + clock * 60_000);
  const record: ActivityRecordRow = {
    id: row.id,
    changeRequestId: row.changeRequestId,
    phaseId: row.phaseId,
    activityType: row.activityType,
    agentId: null,
    status: row.status,
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey: row.stepKey },
    outputData: row.outputData,
    errorMessage: null,
    correlationId: CORRELATION,
    startedAt: at,
    completedAt: row.status === 'in_progress' || row.status === 'waiting' ? null : at,
    createdAt: at,
    updatedAt: at,
  };
  harness.store.activityRecords.set(row.id, record);
}

// The step key the executor gives a gate run: `[phase-<n>--]<stepId>--<type>/cycle-<n>`.
function stepKeyOf(input: ExecuteActivityFnInput): string {
  const phase = input.phaseId === undefined ? '' : 'phase-1--';
  return `${phase}${input.stepId ?? ''}--${input.activityType}/cycle-${String(input.cycle ?? 1)}`;
}

// The doer's revise-turn user message: the real gatherer over the params the executor handed its
// own, with the doer's activity row as its real definition declares it, rendered section by
// section by `userMessageSections`.
async function revisePrompt(params: GatherContextParams): Promise<Json[]> {
  const definition = activityTypeDefinition(params.activityType);
  const row = harness.store.activities.get(params.activityType);
  if (definition === null || row === undefined) {
    throw new Error(`no activity ${params.activityType}`);
  }
  harness.store.activities.set(params.activityType, {
    ...row,
    mode: definition.mode,
    role: definition.role,
    outputShape: definition.outputShape,
    structuredContract: definition.structuredContract ?? null,
    contextRequirements: definition.contextRequirements as unknown as Record<string, unknown>,
  });
  try {
    const context = await new ContextGatherer().gather(params);
    return userMessageSections(context).map((section) => ({
      name: section.name,
      text: section.text,
    }));
  } finally {
    harness.store.activities.set(params.activityType, row);
  }
}

// The prior outputs an activity's own definition collects now — the `prior_output` directives
// of its real context requirements, through `collectPriorOutput`, the code both gatherers run.
async function priorOutputsOf(
  activityType: string,
  changeRequestId: string,
): Promise<Record<string, Record<string, unknown>>> {
  const definition = activityTypeDefinition(activityType);
  if (definition === null) throw new Error(`no activity type ${activityType}`);
  const out: Record<string, Record<string, unknown>> = {};
  for (const directive of contextRequirementsSchema.parse(definition.contextRequirements)) {
    if (directive.kind !== 'prior_output') continue;
    // A directive on a side of the activity's gate reads the default tables' gate.
    for (const named of priorOutputDirectivesAt(directive, activityType))
      await collectPriorOutput(out, named, activityType, changeRequestId);
  }
  return out;
}

function gateInput(
  changeRequestId: string,
  phaseId: string | null,
  priorOutputs: Record<string, Record<string, unknown>>,
  stepParameters: Json,
  submittedBy: 'agent' | 'person',
): GateContextInput {
  return {
    worktreePath: NO_WORKTREE,
    crDocsDir: `${NO_WORKTREE}/_rogo/change-requests/CR-1`,
    activityRecordId: RECORD_ID,
    changeRequestId,
    phaseId,
    planPhaseId: null,
    persister: getArtifactPersister(),
    priorOutputs,
    stepParameters,
    ...(submittedBy === 'person' && { submittedBy }),
  };
}

// What a reviewer owes of the lists, from its real contract's gate context.
async function owedBy<TPayload, TGateCtx>(
  contract: StructuredContract<TPayload, TGateCtx>,
  input: GateContextInput,
): Promise<Json> {
  const capability = contract.attestsObligations;
  if (capability === undefined) throw new Error(`${contract.id} attests nothing`);
  const context = capability.contextOf(await contract.buildGateContext(input));
  const missing = obligationLedgerRule({
    context,
    reviewer: {
      attestations: [],
      findings: [],
      verdict: capability.verdictPolicy.approving[0] ?? 'approve',
      policy: capability.verdictPolicy,
    },
  }).find((finding) => finding.rule === 'attestation_missing');
  return {
    reads: Object.fromEntries(
      Object.entries(input.priorOutputs).map(([key, output]) => [key, output['summary'] ?? null]),
    ),
    shown: owedAttestations(context.attestation),
    refusedIfUnattested:
      missing?.rule === 'attestation_missing'
        ? {
            owed: missing.owed.map((item) => `${item.activityType} ${item.id}`),
            rows: missing.rows,
          }
        : null,
  };
}

// The revise turn through the real executor: the row it opens and what it hands the gatherer.
async function executorRun(
  input: ExecuteActivityFnInput,
): Promise<{ json: Json; params: GatherContextParams | undefined }> {
  const writes: StubWrites = { opened: [] };
  const gather = vi.spyOn(getContextGatherer(), 'gather');
  let outcome = 'ran';
  try {
    await executorOver(new FakeEventPublisher(harness.store), stubPrisma(writes)).execute({
      ...input,
      recordId: RECORD_ID,
      attempt: 1,
      workflowId: `cr-${input.changeRequestId}`,
    } satisfies ExecuteActivityInput);
  } catch (error) {
    outcome = errorMessage(error);
  }
  const opened = writes.opened.at(0);
  if (opened !== undefined) {
    expect(opened['deploySha']).toBe(env.DEPLOY_SHA);
    expect(opened['taskQueue']).toBe(env.TEMPORAL_TASK_QUEUE);
  }
  // The agent's configuration is the assignment's, pinned by the profile catalog specs.
  const gathered = gather.mock.calls.map(([params]) =>
    Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'agentConfig')),
  );
  const params = gather.mock.calls.at(0)?.[0];
  gather.mockRestore();
  return {
    json: {
      outcome,
      opened:
        opened === undefined
          ? null
          : { ...opened, deploySha: '<deploySha>', taskQueue: '<taskQueue>' },
      gathered,
    },
    params,
  };
}

// A person's verdict as the reconciler delivers it: the signal, and — for a verdict from the
// review surface — the finalized contract output it persisted on the record first.
type PersonVerdict = () => Promise<{ message: HumanVerdictMessage; stored?: Json }>;

interface Scenario {
  changeRequestId: string;
  phaseId: string | null;
  gate: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;
  stepResults: [number, StepExecutionResult][];
  inheritedAssurance?: Json;
  producer: string;
  // The producer's output on each revise turn, in order.
  revisions: Json[];
  // Each validator type's answer per call, in order; the last one repeats.
  validators: Record<string, (input: ExecuteActivityFnInput) => Promise<AgentResult>>;
  reviewer: string;
  reviewerContract: StructuredContract<never, never>;
  reviewerIs: 'agent' | 'person';
  // A person's verdicts, one per wait, in order; the last one repeats.
  person?: PersonVerdict[];
}

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

async function drive(s: Scenario): Promise<Json> {
  const calls: ExecuteActivityFnInput[] = [];
  const events: Json[] = [];
  const revise: Json[] = [];
  const owed: Json[] = [];
  const verdicts: Json[] = [];
  // The record of each person's announced review, by activity type.
  const waiting = new Map<string, string>();
  const exec = async (input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
    const n = calls.filter((c) => c.activityType === input.activityType).length;
    calls.push(input);
    const activityRecordId = `${input.activityType}-${String(n + 1)}`;
    if (input.activityType === s.producer) {
      const run = await executorRun(input);
      if (run.params === undefined) throw new Error('the executor gathered no context');
      // The revise run's own row, open while its context is gathered.
      putRecord({
        id: run.params.activityRecordId,
        changeRequestId: s.changeRequestId,
        phaseId: s.phaseId,
        activityType: s.producer,
        stepKey: run.params.stepKey,
        status: 'in_progress',
        outputData: null,
      });
      revise.push({
        cycle: input.cycle,
        priorOutputs: await priorOutputsOf(s.producer, s.changeRequestId),
        executor: run.json,
        prompt: await revisePrompt(run.params),
      });
      const output = s.revisions.at(Math.min(n, s.revisions.length - 1)) ?? {};
      reader().set(s.changeRequestId, s.producer, output);
      const opened = harness.store.activityRecords.get(run.params.activityRecordId);
      if (opened !== undefined) {
        opened.status = 'success';
        opened.outputData = output;
      }
      return {
        activityRecordId,
        result: {
          status: 'success',
          outputData: output as AgentResult['outputData'],
          artifacts: [],
        },
      };
    }
    if (input.activityType === s.reviewer) {
      owed.push({
        cycle: input.cycle,
        ...(await owedBy(
          s.reviewerContract,
          gateInput(
            s.changeRequestId,
            s.phaseId,
            await priorOutputsOf(s.reviewer, s.changeRequestId),
            { ...input.parameters, ...(input.cycle !== undefined && { cycle: input.cycle }) },
            s.reviewerIs,
          ),
        )),
      });
    }
    const answer = new Map(Object.entries(s.validators)).get(input.activityType);
    const result: AgentResult =
      answer === undefined
        ? { status: 'success', outputData: APPROVED as AgentResult['outputData'], artifacts: [] }
        : await answer(input);
    putRecord({
      id: activityRecordId,
      changeRequestId: s.changeRequestId,
      phaseId: s.phaseId,
      activityType: input.activityType,
      stepKey: stepKeyOf(input),
      status: result.status,
      outputData: result.outputData as unknown as Json | null,
    });
    if (result.status === 'waiting') waiting.set(input.activityType, activityRecordId);
    if (result.status !== 'waiting') {
      verdicts.push({
        by: 'agent',
        activityType: input.activityType,
        cycle: input.cycle,
        status: result.status,
        // As the legacy readers see it: the flat view of the record (doer-reviewer 2.6), so the
        // baseline pins the verdict's content, not the layout it is stored in.
        outputData:
          result.outputData === null ? null : flatLegacyView(result.outputData as unknown as Json),
      });
    }
    return { activityRecordId, result };
  };
  const script = s.person;
  let waits = 0;
  const human: HumanStepResolver =
    script === undefined
      ? NO_HUMAN
      : {
          awaitVerdict: async (activityType) => {
            const next = script.at(Math.min(waits, script.length - 1));
            waits += 1;
            if (next === undefined) throw new Error('no verdict scripted');
            const { message, stored } = await next();
            // What the reconciler writes on the announced record before it signals.
            const recordId = waiting.get(activityType);
            if (recordId !== undefined) {
              if (stored !== undefined) {
                await getArtifactPersister().mergeOutputData(recordId, stored);
              }
              await recordVerdictOnActivity({
                activityRecordId: recordId,
                ticketId: `ticket-${activityType}`,
                activityType,
                outcome: message.outcome,
                comments: message.comments ?? null,
                resolvedAt: RESOLVED_AT,
                resolvedByUserId: null,
                keepShape: stored !== undefined,
              });
              const record = harness.store.activityRecords.get(recordId);
              if (record !== undefined) record.status = 'success';
            }
            const verdict = mapVerdict(message);
            // The signalled routing as the legacy readers see it (its flat view): since
            // doer-reviewer 2.6 a level record's parts ride nested, read by the same readers.
            verdicts.push({
              by: 'person',
              activityType,
              ...verdict,
              outputData: verdict.outputData === null ? null : flatLegacyView(verdict.outputData),
            });
            return verdict;
          },
          clearVerdicts: () => {
            // the scripted verdicts are consumed in order
          },
        };
  const state = {
    correlationId: CORRELATION,
    changeRequestId: s.changeRequestId,
    currentPhaseId: s.phaseId,
    cyclesUsedByStep: new Map<number, number>(),
    ...(s.inheritedAssurance !== undefined && { inheritedAssurance: s.inheritedAssurance }),
    stepResults: new Map(s.stepResults),
  };
  const result = await runGateCycle(
    state,
    s.gate,
    exec,
    (event) => {
      events.push({ type: event.type, data: event.data });
      return Promise.resolve();
    },
    human,
    () => true,
  );
  const labels = new Map([
    [s.changeRequestId, '<crId>'],
    [TEST_IDS.repositoryId, '<repoId>'],
  ]);
  if (s.phaseId !== null) labels.set(s.phaseId, '<phaseId>');
  return normalised({ calls, events, result, verdicts, revise, owed }, labels) as Json;
}

function gateOf(
  kind: 'cr' | 'phase',
  producer: string,
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  const gate = buildDefaultDefinition(kind).steps.find(
    (s) => s.kind === 'gate_cycle' && s.config.producerActivityType === producer,
  );
  if (gate?.kind !== 'gate_cycle') throw new Error(`the ${kind} table has no gate on ${producer}`);
  return gate;
}

async function aCr(): Promise<string> {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Bound the payment retry',
      requirements: '# r\n',
    },
    'tester',
  );
  const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  await getChangeRequestService().recordDefinition(cr.id, {
    ...definition,
    hash: hashDefinitions(definition),
  });
  return cr.id;
}

// A record delivered before the gate, and its prior output.
function delivered(
  changeRequestId: string,
  phaseId: string | null,
  activityType: string,
  stepKey: string,
  output: Json,
): void {
  reader().set(changeRequestId, activityType, output);
  putRecord({
    id: `${activityType}-before`,
    changeRequestId,
    phaseId,
    activityType,
    stepKey,
    status: 'success',
    outputData: output,
  });
}

// A CR whose design gate starts on the triage and the first design, both on record.
async function designCr(): Promise<string> {
  const changeRequestId = await aCr();
  delivered(changeRequestId, null, 'design_triage', 'default-cr-1--design_triage/cycle-1', TRIAGE);
  delivered(
    changeRequestId,
    null,
    'solution_architect',
    'default-cr-2--solution_architect/cycle-1',
    design(1),
  );
  return changeRequestId;
}

// A design reviewer's verdict as its contract stores it: `outputOf` over the gate context the
// reviewer was judged in.
async function designVerdict(
  changeRequestId: string,
  input: ExecuteActivityFnInput,
  raw: Json,
  submittedBy: 'agent' | 'person',
  findingReviewId?: string,
): Promise<Json> {
  const ctx = await designReviewContract.buildGateContext(
    gateInput(
      changeRequestId,
      null,
      await priorOutputsOf(input.activityType, changeRequestId),
      { ...input.parameters, ...(input.cycle !== undefined && { cycle: input.cycle }) },
      submittedBy,
    ),
  );
  return outputOf(
    designReviewContract,
    findingReviewId === undefined
      ? designReviewVerdictSchema.parse(raw)
      : ((
          await contractForRun(
            designReviewContract.id,
            changeRequestId,
            () => Promise.resolve(null),
            { findingProtocol: 2 },
          )
        ).schema.parse(raw) as ReturnType<typeof designReviewVerdictSchema.parse>),
    ctx,
    undefined,
    findingReviewId === undefined
      ? undefined
      : {
          findingReviewId,
          activityType: input.activityType,
          deliveryRecordIds: { solution_architect: 'solution_architect-before' },
        },
  );
}

// The announce of a person's review: the executor came back `waiting` on its slot.
function waitingOn(input: ExecuteActivityFnInput): AgentResult {
  return {
    status: 'waiting',
    waiting: {
      ticketId: `ticket-${input.activityType}`,
      slot: {
        changeRequestId: input.changeRequestId,
        phaseId: input.phaseId ?? null,
        activityType: input.activityType,
        stepKey: `gate/cycle-${String(input.cycle ?? 1)}`,
      },
    },
    outputData: {
      shape: 'human_task',
      summary: `Waiting on human verdict for ${input.activityType}`,
      ticketId: `ticket-${input.activityType}`,
      waitingFor: input.activityType,
      prompt: null,
    },
    artifacts: [],
  };
}

// A person's one-click approval.
const APPROVES: PersonVerdict = () =>
  Promise.resolve({
    message: { activityType: 'design_review_l2', phaseId: null, outcome: 'approved' },
  });

// ── (i) an agent reviewer disputes an obligation and sends the design back ────

describe('(i) an agent reviewer disputes an obligation and sends back', () => {
  it('hands off two distinct acceptance tests on one obligation through the real adapter and prompt', async () => {
    const changeRequestId = await designCr();
    const common = {
      doc: 'design/design.md',
      sectionId: 'design/design.md#rollback',
      kind: 'must_fix',
      obligationId: 'check.design-review#1',
      target: 'rollback',
      files: ['design/design.md', 'design/rollback.md'],
      relevance: {
        basis: 'obligation',
        source: 'check.design-review#1',
        path: 'rollback',
        failure: 'order and check omitted',
        impact: 'unsafe rollback',
        evidence: ['design/design.md#rollback'],
      },
    };
    let reviews = 0;
    const out = await drive({
      changeRequestId,
      phaseId: null,
      gate: gateOf('cr', 'solution_architect'),
      stepResults: [
        [1, succeeded(TRIAGE)],
        [2, succeeded(design(1))],
      ],
      producer: 'solution_architect',
      revisions: [design(2)],
      validators: {
        design_review_l2: async (input) => {
          const outputData =
            ++reviews === 1
              ? await designVerdict(
                  changeRequestId,
                  input,
                  {
                    verdict: 'revise',
                    revisionId: 1,
                    upstreamConformance: ROUND_1_ATTESTATIONS,
                    comments: [
                      {
                        ...common,
                        id: 'a',
                        comment: ['Order is absent.'],
                        toHold: 'State drain before flip.',
                      },
                      {
                        ...common,
                        id: 'b',
                        comment: ['Verification is absent.'],
                        toHold: 'Verify before switching.',
                      },
                      {
                        ...common,
                        id: 'c',
                        kind: 'suggestion',
                        outOfScope: true,
                        comment: ['Record a follow-up.'],
                      },
                    ],
                  },
                  'agent',
                  'design_review_l2-1',
                )
              : APPROVED;
          return {
            status: 'success',
            outputData: outputData as AgentResult['outputData'],
            artifacts: [],
          };
        },
      },
      reviewer: 'design_review_l2',
      reviewerContract: designReviewContract as unknown as StructuredContract<never, never>,
      reviewerIs: 'agent',
    });
    const calls = out['calls'] as ExecuteActivityFnInput[];
    const repair = calls.find((call) => call.activityType === 'solution_architect');
    expect(repair?.failedList).toMatchObject([
      {
        files: ['design/design.md', 'design/rollback.md'],
        origin: { id: 'finding:design_review_l2-1:a' },
        toHold: 'State drain before flip.',
      },
      { origin: { id: 'finding:design_review_l2-1:b' }, toHold: 'Verify before switching.' },
    ]);
    const prompt = JSON.stringify(out['revise']);
    expect(prompt).toContain('State drain before flip.');
    expect(prompt).toContain('Verify before switching.');
  });
  it('design gate at L2: design_review_l2 disputes check.design-review#1 in cycle 1, approves in cycle 2', async () => {
    const changeRequestId = await designCr();
    let reviews = 0;
    const out = await drive({
      changeRequestId,
      phaseId: null,
      gate: gateOf('cr', 'solution_architect'),
      stepResults: [
        [1, succeeded(TRIAGE)],
        [2, succeeded(design(1))],
      ],
      producer: 'solution_architect',
      revisions: [design(2)],
      validators: {
        design_review_l2: async (input) => {
          reviews += 1;
          const outputData =
            reviews === 1
              ? await designVerdict(
                  changeRequestId,
                  input,
                  {
                    verdict: 'revise',
                    revisionId: 1,
                    comments: [
                      {
                        id: 'c1',
                        doc: 'design/design.md',
                        sectionId: 'design/design.md#rollback',
                        comment: ['The rollback order is not stated.'],
                        kind: 'must_fix',
                        obligationId: 'check.design-review#1',
                        toHold:
                          'The Rollback section lists its steps in order: drain, flip, verify.',
                      },
                    ],
                    upstreamConformance: ROUND_1_ATTESTATIONS,
                  },
                  'agent',
                )
              : APPROVED;
          return {
            status: 'success',
            outputData: outputData as AgentResult['outputData'],
            artifacts: [],
          };
        },
      },
      reviewer: 'design_review_l2',
      reviewerContract: designReviewContract as unknown as StructuredContract<never, never>,
      reviewerIs: 'agent',
    });
    expect(out).toMatchSnapshot();
  });
});

// ── (ii) the verification fails ───────────────────────────────────────────────

describe('(ii) the verification fails', () => {
  it('code gate at L2 in a phase: local_verification fails cycle 1 (the reviewer is skipped), passes cycle 2', async () => {
    const changeRequestId = await aCr();
    const phase = await getPhaseService().create({
      changeRequestId,
      phaseNumber: 1,
      phaseName: 'the phase',
      description: 'the phase',
    });
    delivered(
      changeRequestId,
      null,
      'solution_architect',
      'default-cr-2--solution_architect/cycle-1',
      design(2),
    );
    delivered(
      changeRequestId,
      phase.id,
      'developer',
      'phase-1--default-phase-1--developer/cycle-1',
      delivery(1),
    );
    let verifications = 0;
    const out = await drive({
      changeRequestId,
      phaseId: phase.id,
      gate: gateOf('phase', 'developer'),
      stepResults: [[1, succeeded(delivery(1))]],
      inheritedAssurance: { assuranceLevel: 2, assuranceLevelPinned: false },
      producer: 'developer',
      revisions: [delivery(2)],
      validators: {
        local_verification: () => {
          verifications += 1;
          return Promise.resolve({
            status: 'success',
            outputData: verification(verifications > 1) as AgentResult['outputData'],
            artifacts: [],
          });
        },
      },
      reviewer: 'code_review_l2',
      reviewerContract: codeReviewContract as unknown as StructuredContract<never, never>,
      reviewerIs: 'agent',
    });
    expect(out).toMatchSnapshot();
  });
});

// ── (iii) a person sends the design back ──────────────────────────────────────

describe('(iii) a person sends the work back', () => {
  it('design gate at L2, the reviewer a person: a one-click send-back with a comment, then an approval', async () => {
    const changeRequestId = await designCr();
    const out = await drive({
      changeRequestId,
      phaseId: null,
      gate: gateOf('cr', 'solution_architect'),
      stepResults: [
        [1, succeeded(TRIAGE)],
        [2, succeeded(design(1))],
      ],
      producer: 'solution_architect',
      revisions: [design(2)],
      validators: { design_review_l2: (input) => Promise.resolve(waitingOn(input)) },
      reviewer: 'design_review_l2',
      reviewerContract: designReviewContract as unknown as StructuredContract<never, never>,
      reviewerIs: 'person',
      person: [
        () =>
          Promise.resolve({
            message: {
              activityType: 'design_review_l2',
              phaseId: null,
              outcome: 'rejected',
              comments: 'State the rollback order.\nName who is paged when the bound is hit.',
            },
          }),
        APPROVES,
      ],
    });
    expect(out).toMatchSnapshot();
  });

  it('design gate at L2, the reviewer a person: a structured verdict from the review surface, then an approval', async () => {
    const changeRequestId = await designCr();
    const sendBack: PersonVerdict = async () => {
      const output = await designVerdict(
        changeRequestId,
        {
          correlationId: CORRELATION,
          activityType: 'design_review_l2',
          changeRequestId,
          cycle: 1,
          parameters: { assuranceLevel: 2 },
        },
        {
          verdict: 'revise',
          revisionId: 1,
          comments: [
            {
              id: 'c1',
              doc: 'design/design.md',
              sectionId: 'design/design.md#rollback',
              comment: ['The rollback order is not stated.'],
              kind: 'must_fix',
              obligationId: 'check.design-review#1',
              toHold: 'The Rollback section lists its steps in order.',
            },
            {
              id: 'c2',
              doc: 'design/design.md',
              sectionId: 'design/design.md#alerting',
              comment: ['Nobody is paged when the bound is hit.'],
              kind: 'must_fix',
            },
          ],
        },
        'person',
      );
      const routing = hoistedRouting(output as Parameters<typeof hoistedRouting>[0]);
      const hoisted = routing['comments'];
      return {
        message: {
          activityType: 'design_review_l2',
          phaseId: null,
          outcome: 'rejected',
          ...(typeof hoisted === 'string' && { comments: hoisted }),
          routing,
        },
        stored: output,
      };
    };
    const out = await drive({
      changeRequestId,
      phaseId: null,
      gate: gateOf('cr', 'solution_architect'),
      stepResults: [
        [1, succeeded(TRIAGE)],
        [2, succeeded(design(1))],
      ],
      producer: 'solution_architect',
      revisions: [design(2)],
      validators: { design_review_l2: (input) => Promise.resolve(waitingOn(input)) },
      reviewer: 'design_review_l2',
      reviewerContract: designReviewContract as unknown as StructuredContract<never, never>,
      reviewerIs: 'person',
      person: [sendBack, APPROVES],
    });
    expect(out).toMatchSnapshot();
  });
});
