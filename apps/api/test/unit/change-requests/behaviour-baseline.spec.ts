// The behaviour baseline (_plans/design-review-rework/verified-review-cycle.md, step 0.0): what
// every doer and reviewer is shown, taken before the plan changes anything. Per activity, two
// committed files under `test/fixtures/behaviour-baseline/`:
//
//   submit-tools/<type>.json  every session tool the run is handed, composed as the engine
//                             composes it (`composeContractSession`), each with its description
//                             and its input schema exactly as the MCP SDK publishes it in
//                             `tools/list` (zod-mini's `toJSONSchema`, draft-7, input side) — the
//                             submit tool first; for a doer with a revise variant (`forSettings`
//                             with `{ revise: true }`), the revise run's tools beside them
//   prompts/<type>.md         the rendered prompt for one fixed input: the system prompt
//                             (`PromptResolver` over `_docs/prompts`), the output schema section
//                             appended to it (`outputSchemaSection`, tool mode — and file mode,
//                             what a person or a `user_session` author is shown; the revise
//                             variant's beside it), and the user message (`buildUserMessage`)
//
// The fixed input is CR-3 on the rig (`prior-outputs/cr-3`, the stored records the develop
// database held), each activity handed the prior outputs it declares that CR-3 recorded, plus a
// `detailed_design` record built by the real contract's `toOutput` from CR-14's recorded cycle-1
// delivery (`cr-14/detailed_design.cycle-1.result.json`; CR-3 predates the design split). The
// documents an activity declares are resolved by the real resolver over the rig's compiled
// `_rogo/` (`obligation-baseline/rogo-mvp-test`), as the gatherer resolves them. The phase
// activities run CR-3's first planned phase. What the gatherer reads off a worktree — the code
// map, the history, the gate history, the functional area list — is not part of this input.
//
// The rule (the plan's "Phases"): every phase re-checks this baseline. For an activity that does
// not adopt claims it stays byte for byte; for detailed design (and its reviewers), every
// difference is listed in the phase that makes it, and intended.
//
// Re-record: `UPDATE_BEHAVIOUR_BASELINE=1 pnpm exec vitest run --project default
// test/unit/change-requests/behaviour-baseline.spec.ts` (from apps/api), then
// `pnpm exec biome format --write test/fixtures/behaviour-baseline` — and list every file that
// moved in the phase that moved it. `test/fixtures/behaviour-baseline/README.md` says the same.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { savedCompletionOf } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as z4mini from 'zod/v4-mini';

import type { AgentContext, PhaseContext } from '../../../src/agent-execution/core/domain/agent.js';
import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  ACTIVITY_TYPES,
  type ActivityTypeDefinition,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { contextRequirementsSchema } from '../../../src/change-requests/core/domain/context-requirement-schema.js';
import { activityOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { verificationLimitsOf } from '../../../src/change-requests/core/domain/verification-policy.js';
import { priorOutputDirectivesAt } from '../../../src/change-requests/core/review-protocol/roster.js';
import {
  composeContractSession,
  contractAnswersObligations,
  contractAttestsCode,
  contractAttestsObligations,
  contractForRun,
  getStructuredContract,
  listStructuredContracts,
  outputSchemaSection,
  type StructuredContract,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { withRunTools } from '../../../src/change-requests/core/structured-contract/run-tools.js';
import { buildUserMessage } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { PromptResolver } from '../../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { compileDocumentIndexFromFiles } from '../../../src/governance/core/document-driven-governance/compile.js';
import { resolveDocumentsForActivity } from '../../../src/governance/core/document-driven-governance/resolve.js';
import {
  blockingClaimsOf,
  producerLedgersOf,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { registerDocumentCatalog } from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import { RECHECK_SCOPE } from '../../../src/platform/core/domain/settings/review-and-ship.js';
import { sha256 } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { completionHandoffFor } from '../../_helpers/completion-handoff.js';
import { recordedFinalReviewDefinition } from '../../_helpers/final-review-gate.js';
import { specRunTools, UNREAD_RUN_READS } from '../../_helpers/run-tools.js';
import {
  recorded as cr14Recorded,
  detailPrior,
  storedDetail,
} from '../../fixtures/behaviour-baseline/cr-14.js';
import {
  doerReviewerAuditOf,
  doerReviewerBenchOf,
  doerReviewerHoistsOf,
  doerReviewerTimingOf,
  doerReviewerWorkflowReadsOf,
} from '../../fixtures/behaviour-baseline/doer-reviewer/pins.js';
import {
  capturedCrs,
  everyCapturedRecord,
} from '../../fixtures/behaviour-baseline/doer-reviewer/records.js';
import {
  BASELINE_DIR,
  FIXTURES_DIR,
  pinned,
  pinnedJson,
  readFixtureJson,
  UPDATE_BASELINE,
} from '../../fixtures/behaviour-baseline/pinned.js';
import { buildTestApp, resetAllPorts } from '../../integration/_setup.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const PROMPT_ROOT = path.join(REPO_ROOT, '_docs', 'prompts');

// Every doer and reviewer this baseline pins: the live activity types whose structured contract
// is a change request's (`registerActivityContracts`). Written out, so an activity added or
// retired moves this list on purpose. The feature contracts (`cr_intake@1`, `merge_resolution@1`,
// `run_question@1`) are no doer or reviewer of a gate and are not here.
const PINNED_ACTIVITIES = [
  'design_triage',
  'solution_architect',
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  'detailed_design',
  'detailed_design_review_l1',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
  'test_determination',
  'planning_triage',
  'release_planner',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'developer',
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
  'cr_reviewer',
];

// ── the fixed input ─────────────────────────────────────────────────────────

type Outputs = Record<string, Record<string, unknown>>;

const CR3_RECORDED = [
  'request_intake',
  'design_triage',
  'solution_architect',
  'planning_triage',
  'release_planner',
];

// Every record an activity may be handed, as the gatherer hands it.
function recordedOutputs(): Outputs {
  const outputs: Outputs = Object.fromEntries(
    CR3_RECORDED.map((type) => [type, readFixtureJson(`prior-outputs/cr-3/${type}.json`)]),
  );
  outputs['detailed_design'] = detailPrior(
    storedDetail(cr14Recorded('detailed_design.cycle-1')),
    null,
  );
  return outputs;
}

function requirementsOf(def: ActivityTypeDefinition) {
  return contextRequirementsSchema.parse(def.contextRequirements);
}

// A directive on a side of the activity's gate (`of`) names the default tables' gate's doers.
function priorOutputsFor(def: ActivityTypeDefinition, recorded: Outputs): Outputs {
  const declared = requirementsOf(def).flatMap((req) =>
    req.kind === 'prior_output'
      ? priorOutputDirectivesAt(req, def.type).map((named) => named.activity_type)
      : [],
  );
  const byType = new Map(Object.entries(recorded));
  return Object.fromEntries(
    declared.flatMap((type) => {
      const output = byType.get(type);
      return output === undefined ? [] : [[type, output]];
    }),
  );
}

// CR-3's first planned phase, as the gatherer hands a phase step.
function phaseOf(recorded: Outputs): PhaseContext {
  const plan = recorded['release_planner']?.['payload'] as {
    phases: {
      id: string;
      title?: string;
      goal?: string;
      files: { path: string }[];
      steps: {
        id: string;
        title: string;
        does: string[];
        files: string[];
        doneMeans: string[];
        after: string[];
      }[];
    }[];
  };
  const first = plan.phases[0];
  if (first === undefined) throw new Error('CR-3 plan has no phase');
  return {
    phaseId: 'phase-row-1',
    phaseNumber: 1,
    totalPhases: plan.phases.length,
    description: first.goal ?? first.title ?? first.id,
    files: first.files.map((file) => file.path),
    steps: first.steps.map((step) => ({
      id: step.id,
      title: step.title,
      does: step.does,
      files: step.files,
      doneMeans: step.doneMeans,
      after: step.after,
      status: 'pending',
    })),
  };
}

const WORKTREE = '/nonexistent/behaviour-baseline/worktree';
const CR_SLUG = 'record-payments';

function levelOf(type: string): number | null {
  const match = /_l(\d)$/u.exec(type);
  return match?.[1] === undefined ? null : Number(match[1]);
}

// The final reviewer runs only on a definition frozen while the merge gate still named it.
const FINAL_REVIEW_RUN = {
  definition: recordedFinalReviewDefinition(),
  stepKey: 'default-cr-9--cr_reviewer/cycle-1',
};

async function contextFor(def: ActivityTypeDefinition, recorded: Outputs): Promise<AgentContext> {
  const requirements = requirementsOf(def);
  const has = (kind: string) => requirements.some((req) => req.kind === kind);
  const inPhase = has('source_files_in_phase');
  const priorOutputs = priorOutputsFor(def, recorded);
  const contractId = def.structuredContract ?? null;
  const upstreamRead = {
    levelDoers: new Set(Object.keys(priorOutputs)),
    deliveries: new Map(
      Object.entries(priorOutputs).map(([source, output]) => [
        source,
        { recordId: `baseline-${source}`, output },
      ]),
    ),
  };
  const documents = has('documents')
    ? await resolveDocumentsForActivity({
        source: { allPaths: [], read: () => Promise.resolve(null) },
        worktreePath: WORKTREE,
        activityType: def.type,
        mode: 'resolve',
        areas: null,
        producerClaims: blockingClaimsOf(priorOutputs),
        producerLedgers: producerLedgersOf(priorOutputs),
        attestsUpstream: contractAttestsObligations(contractId),
        attestsCode: contractAttestsCode(contractId),
        filesConformance: contractAnswersObligations(contractId),
      })
    : null;
  const level = levelOf(def.type);
  return {
    correlationId: 'corr-1',
    activityType: def.type,
    activityRecordId: 'record-1',
    changeRequestId: 'cr-3',
    changeRequestNumber: 3,
    changeRequestTitle: 'Record payments against invoices',
    changeRequestSlug: CR_SLUG,
    changeRequestBranch: `feature/cr-3-${CR_SLUG}`,
    repositoryId: 'repo-1',
    repositoryName: 'rogo-mvp-test',
    worktreePath: WORKTREE,
    crDocsDir: `${WORKTREE}/_rogo/change-requests/CR-3-${CR_SLUG}`,
    activityRole: def.role,
    activityOutputShape: def.outputShape,
    structuredContract: contractId,
    stepKey: inPhase
      ? `phase-1--default-phase-1--${def.type}/cycle-1`
      : `default-cr-3--${def.type}/cycle-1`,
    ...(def.type === 'cr_reviewer' ? FINAL_REVIEW_RUN : {}),
    priorOutputs,
    ...(def.type === 'developer' ? { upstreamRead } : {}),
    stepParameters: level === null ? {} : { assuranceLevel: level },
    decisionMemory: [],
    documents,
    files: {
      requirements: has('requirements_doc') ? 'present' : null,
      design: has('design_doc') ? 'present' : null,
      plan: has('plan_doc') ? 'present' : null,
      phasePlan: has('phase_plan_doc') ? 'present' : null,
    },
    reviewComments: [],
    history: '',
    phase: inPhase ? phaseOf(recorded) : null,
    areas: null,
    agentConfig: {
      id: 'agent-1',
      name: 'stub',
      type: 'null',
      mode: null,
      harness: 'none',
      effort: null,
      model: null,
      modelEntryId: null,
      fallbackEntryIds: [],
      maxTurns: null,
      maxBudgetUsd: null,
      taskBudgetTokens: null,
      permissionMode: null,
      authMode: null,
      contextWindow: null,
      parameters: {},
    },
  };
}

// ── what the model is shown ─────────────────────────────────────────────────

// Exactly what the MCP SDK publishes in `tools/list` for a raw shape.
function published(shape: z.ZodRawShape): unknown {
  return z4mini.toJSONSchema(z.object(shape), { target: 'draft-7', io: 'input' });
}

// The run's reads of its work as the engine hands them to its run tools (model-step-tools Phase 4):
// here, reads that refuse when called — the baseline lists the tools, it calls none.
function readsOf(factory: typeof UNREAD_RUN_READS) {
  const reads = factory({
    changeRequestId: 'cr-3',
    activityRecordId: 'record-1',
    activityType: 'baseline',
    worktreePath: WORKTREE,
    phaseId: null,
    gateContext: {},
  });
  return {
    git: reads.git,
    readWorking: reads.git.readWorking,
    listWorking: () => Promise.reject(new Error('the baseline lists no files')),
    resolveScope: reads.resolveScope,
    changes: reads.changes,
    restoreFile: reads.restoreFile,
    editFiles: reads.editFiles,
    crRecord: reads.crPart,
    specPatterns: reads.specPatterns,
    verificationFacts: reads.verificationFacts,
    doneMeansFacts: reads.doneMeansFacts,
    phaseSteps: reads.phaseSteps,
    checks: reads.checks,
    ...(reads.experiments !== undefined && { experiments: reads.experiments }),
    phaseChanges: reads.phaseChanges,
    phaseFileDiff: reads.phaseFileDiff,
    seams: reads.seams,
    requirementTrace: reads.requirementTrace,
    documents: { owed: null, pinned: reads.pinnedDocuments },
    obligations: { answers: null, attestation: null },
    codeMap: { repositories: [], crAreas: () => Promise.resolve(null) },
    decisions: {
      store: reads.decisions,
      crAreas: () => Promise.resolve(null),
      areaIndex: () => Promise.reject(new Error('the baseline reads no code map')),
    },
  };
}

// The session tools a run of this contract is handed, composed as the engine composes them.
function toolsOf(contract: StructuredContract, phase: boolean): SessionToolDefinition[] {
  const session = composeContractSession({
    contract,
    activityRecordId: 'record-1',
    worktreePath: WORKTREE,
    crDocsDir: `${WORKTREE}/_rogo/change-requests/CR-3-${CR_SLUG}`,
    changeRequestId: 'cr-3',
    phaseId: phase ? 'phase-row-1' : null,
    planPhaseId: phase ? 'P1' : null,
    priorOutputs: {},
    gateContext: {},
    persister: new FakeArtifactPersister(createInMemoryStore()),
    renderContext: { crNumber: 3, crSlug: CR_SLUG, crTitle: 'X', degraded: false, today: '' },
  });
  // The run tools it names (model-step-tools 1.1), bound as the engine binds them.
  const tools = withRunTools(session, contract, specRunTools().runTools, {
    owner: activityOwner('record-1', 'cr-3'),
    activityType: contract.activityType,
    changeRequestId: 'cr-3',
    activityRecordId: 'record-1',
    worktreePath: WORKTREE,
    crDocsDir: `${WORKTREE}/_rogo/change-requests/CR-3-${CR_SLUG}`,
    verificationLimits: verificationLimitsOf(),
    checkSubmission: () => Promise.resolve(null),
    previewDocument: () => Promise.resolve(null),
    checkClaims: () => Promise.resolve(null),
    answerReadiness: () => Promise.resolve(null),
    // The step-specific facts (model-step-tools Phase 9): bound, never called by the baseline.
    ...contract.stepFacts?.({}),
    findingParts: () => ({ bound: false, why: 'the baseline reviews no delivery' }),
    areaFiles: () => Promise.reject(new Error('the baseline lists no files')),
    ...readsOf(UNREAD_RUN_READS),
    responseLimit: { serializedResultChars: 50_000 },
    ...(phase && { phaseId: 'phase-row-1', planPhaseId: 'P1' }),
  }).sessionTools.tools;
  return [
    ...tools.filter((tool) => tool.name === contract.submitTool),
    ...tools.filter((tool) => tool.name !== contract.submitTool),
  ];
}

function toolsDocument(contract: StructuredContract, phase: boolean) {
  return {
    serverName: contract.serverName,
    submitTool: toolWireName(contract.serverName, contract.submitTool),
    tools: toolsOf(contract, phase).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: published(tool.inputSchema),
    })),
  };
}

// The contract a revise run of this doer takes; null when it takes the registered one. Read with
// `review-and-ship.recheckScope` frozen at `all`: the re-check scope is a reviewer's and changes no
// tool or prompt, so its `failed` variant — the default since verified-review-cycle 5.6 — is no
// revise variant.
async function reviseVariant(contract: StructuredContract): Promise<StructuredContract | null> {
  if (contract.forSettings === undefined) return null;
  const frozen = { [RECHECK_SCOPE.key]: 'all' };
  const built = await contractForRun(contract.id, 'cr-3', () => Promise.resolve(frozen), {
    revise: true,
  });
  return built === contract ? null : built;
}

// ── the spec ────────────────────────────────────────────────────────────────

let recorded: Outputs;

beforeAll(async () => {
  const { store } = buildTestApp();
  const like = store.activities.get('planning_triage');
  if (like === undefined) throw new Error('the harness lost planning_triage');
  store.activities.set('test_determination', {
    ...like,
    activityType: 'test_determination',
    displayName: 'test determination',
    promptTemplatePath: '_docs/prompts/test_determination.md',
  });
  registerActivityContracts();
  const root = path.join(FIXTURES_DIR, 'obligation-baseline', 'rogo-mvp-test');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md'))
    .map((file) => `_rogo/${file.split(path.sep).join('/')}`)
    .toSorted((a, b) => a.localeCompare(b));
  const index = await compileDocumentIndexFromFiles(files, (file) =>
    Promise.resolve(readFileSync(path.join(root, file.slice('_rogo/'.length)), 'utf8')),
  );
  registerDocumentCatalog({ compile: () => Promise.resolve(index) });
  recorded = recordedOutputs();
});

afterAll(() => {
  resetAllPorts();
});

function pinnedDefinitions(): ActivityTypeDefinition[] {
  const registered = new Set(listStructuredContracts().map((contract) => contract.id));
  return ACTIVITY_TYPES.filter(
    (def) =>
      def.live &&
      def.mode === 'agent' &&
      def.structuredContract !== undefined &&
      registered.has(def.structuredContract),
  );
}

describe('behaviour baseline: the activities it pins', () => {
  it('every live doer and reviewer with a change request contract, and no other', () => {
    registerActivityContracts();
    expect(pinnedDefinitions().map((def) => def.type)).toEqual(PINNED_ACTIVITIES);
  });

  it('records a file of each kind per activity, and none for anything else', () => {
    if (UPDATE_BASELINE) return;
    for (const dir of ['submit-tools', 'prompts']) {
      const ext = dir === 'prompts' ? '.md' : '.json';
      const names = readdirSync(path.join(BASELINE_DIR, dir))
        .map((file) => file.slice(0, -ext.length))
        .toSorted((a, b) => a.localeCompare(b));
      expect(names, dir).toEqual(PINNED_ACTIVITIES.toSorted((a, b) => a.localeCompare(b)));
    }
  });
});

describe('behaviour baseline: the submit tool as advertised', () => {
  for (const type of PINNED_ACTIVITIES) {
    it(type, async () => {
      const def = ACTIVITY_TYPES.find((candidate) => candidate.type === type);
      if (def?.structuredContract === undefined) throw new Error(`no contract for ${type}`);
      const contract = getStructuredContract(def.structuredContract);
      const phase = def.stage === 'implementation';
      const revise = await reviseVariant(contract);
      pinnedJson(`submit-tools/${type}.json`, {
        activityType: type,
        contractId: contract.id,
        run: toolsDocument(contract, phase),
        ...(revise !== null && { reviseRun: toolsDocument(revise, phase) }),
      });
    });
  }
});

describe('behaviour baseline: the rendered prompt for a fixed input', () => {
  for (const type of PINNED_ACTIVITIES) {
    it(type, async () => {
      const def = ACTIVITY_TYPES.find((candidate) => candidate.type === type);
      if (def?.structuredContract === undefined) throw new Error(`no contract for ${type}`);
      const contract = getStructuredContract(def.structuredContract);
      const context = await contextFor(def, recorded);
      const system = await new PromptResolver(PROMPT_ROOT).resolve(type, context);
      const revise = await reviseVariant(contract);
      const sections = [
        `<!-- behaviour baseline (verified-review-cycle 0.0): ${type}, ${contract.id}. Recorded by behaviour-baseline.spec.ts; re-record with UPDATE_BEHAVIOUR_BASELINE=1 (README.md). -->`,
        '======== system prompt ========',
        system,
        '======== output schema (appended to the system prompt) ========',
        outputSchemaSection(contract),
        '======== output schema, file mode (a person or user_session result.json) ========',
        outputSchemaSection(contract, 'file'),
        ...(revise === null
          ? []
          : [
              '======== output schema on a revise ========',
              outputSchemaSection(revise),
              '======== output schema on a revise, file mode ========',
              outputSchemaSection(revise, 'file'),
            ]),
        '======== user message ========',
        buildUserMessage(context),
      ];
      expect(system).not.toMatch(/\{(crNumber|crTitle|repositoryName|submitTool)\}/);
      pinned(`prompts/${type}.md`, `${sections.join('\n\n')}\n`, 'text');
    });
  }
});

// The same runs on a definition whose test determination step selects the tests
// (test-determination 3.1): the prompt and the schema a run is shown there, beside the ones above,
// which every definition frozen before the step keeps byte for byte.
const TESTS_DECIDED_LATER = [
  'detailed_design',
  'detailed_design_review_l1',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
  'release_planner',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'developer',
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
];

const frozenRecheck = () => Promise.resolve({ [RECHECK_SCOPE.key]: 'all' });

describe('behaviour baseline: the rendered prompt where the tests are decided after the design', () => {
  for (const type of TESTS_DECIDED_LATER) {
    it(type, async () => {
      const def = ACTIVITY_TYPES.find((candidate) => candidate.type === type);
      if (def?.structuredContract === undefined) throw new Error(`no contract for ${type}`);
      const run = { testSelection: 'test_determination' };
      const contract = await contractForRun(def.structuredContract, 'cr-3', frozenRecheck, run);
      const revise = await contractForRun(def.structuredContract, 'cr-3', frozenRecheck, {
        ...run,
        revise: true,
      });
      const context = { ...(await contextFor(def, recorded)), ...run };
      const system = await new PromptResolver(PROMPT_ROOT).resolve(type, context);
      const legacy = await new PromptResolver(PROMPT_ROOT).resolve(
        type,
        await contextFor(def, recorded),
      );
      const sections = [
        `<!-- behaviour baseline (test-determination 3.1): ${type}, ${contract.id}, the tests decided by test_determination. Recorded by behaviour-baseline.spec.ts; re-record with UPDATE_BEHAVIOUR_BASELINE=1 (README.md). -->`,
        '======== system prompt ========',
        system,
        '======== output schema (appended to the system prompt) ========',
        outputSchemaSection(contract),
        ...(revise === contract
          ? []
          : ['======== output schema on a revise ========', outputSchemaSection(revise)]),
      ];
      expect(system).not.toBe(legacy);
      for (const text of [system, legacy]) expect(text).not.toContain('<!-- tests:');
      for (const text of [system, legacy]) expect(text).not.toContain('<!-- /tests -->');
      expect(system).not.toContain('`cases`');
      pinned(`prompts-tests-decided/${type}.md`, `${sections.join('\n\n')}\n`, 'text');
    });
  }
});

// Captured before bounded-developer-prompts changes rendering. Large synthetic completion
// metadata exercises the inputs the old CR-3 corpus lacks. Hashes pin the entire rendered bytes
// without committing megabytes of generated evidence or a customer record. These consumers do
// not opt into Developer's projection: neither their saved completion nor their prior/panel
// inputs may change. Re-record only this describe when initially capturing these new fixtures.
describe('behaviour baseline: completion-bearing non-Developer prompts', () => {
  const consumers = [
    'solution_architect',
    'release_planner',
    'plan_review_l1',
    'code_review_l1',
    'detailed_design',
  ];
  for (const type of consumers) {
    it(type, async () => {
      const def = ACTIVITY_TYPES.find((candidate) => candidate.type === type);
      if (def?.structuredContract === undefined) throw new Error(`no contract for ${type}`);
      const context = await contextFor(def, recorded);
      const originalAssessment = completionHandoffFor('baseline-producer', {}).assessment;
      const assessment = {
        ...originalAssessment,
        evidence: Array.from({ length: 342 }, (_, index) => ({
          ...originalAssessment.evidence?.[0],
          conditionId: `verification:baseline-${String(index)}`,
          reason: `completion-evidence-${String(index)}:${'synthetic proof '.repeat(110)}`,
        })),
      };
      const completion = {
        assessments: [assessment],
        current: assessment.inputDigest,
        sourceAssessments: [{ source: 'verification', inputDigest: assessment.inputDigest }],
      };
      const synthetic = {
        shape: 'structured',
        contractId: 'detailed_design@1',
        identity: { side: 'doer' },
        decision: 'approved',
        payload: { summary: ['SYNTHETIC_PANEL_SUMMARY'], files: [], otherArtifacts: [] },
        completion,
      };
      const view = savedCompletionOf(synthetic);
      expect(view.state).toBe('saved');
      context.priorOutputs = Object.fromEntries(
        Object.entries(context.priorOutputs).map(([source, output]) => [
          source,
          { ...output, completion },
        ]),
      );
      context.savedCompletion = [{ label: 'Producer record baseline-producer', view }];
      if (type === 'detailed_design') {
        context.panel = {
          role: 'consolidator',
          members: [
            {
              key: 'baseline-member',
              agentId: 'baseline-agent',
              agentName: 'Synthetic member',
              family: 'claude',
              ranOnFamily: 'claude',
              recordId: 'baseline-member-record',
              stepKey: 'baseline-member-step',
              outputData: synthetic,
            },
          ],
        };
      }
      const contract = getStructuredContract(def.structuredContract);
      const system = await new PromptResolver(PROMPT_ROOT).resolve(type, context);
      const user = buildUserMessage(context);
      expect(user).toContain('completion-evidence-341:');
      expect(user).toContain('Completion blocked for finishing this attempt.');
      if (type === 'detailed_design') expect(user).toContain('SYNTHETIC_PANEL_SUMMARY');
      const text = [system, outputSchemaSection(contract), user].join('\n\n');
      pinnedJson(`completion-prompts/${type}.json`, {
        utf8Bytes: Buffer.byteLength(text, 'utf8'),
        sha256: sha256(text),
      });
    });
  }
});

// ── the doer/reviewer records (plan-review-on-the-shared-doer-reviewer-base, 0.4) ─────────────
//
// Real records of every level and side, captured from the copy of prod
// (`behaviour-baseline/doer-reviewer/records/`, `scripts/capture-doer-reviewer-baseline.ts`), and
// what today's readers answer over them, pinned under `doer-reviewer/pinned/`: the workflow's
// reads (`projectStepOutput`, `hoistOutput` through the gate's write, `toldAssuranceLevel` and the
// hoisted assurance), `cr:timing`'s per-activity rows, the run audit's ledger, reads and checks,
// and the bench measurers. The review protocol, the failed list and convergence are pinned in
// `stored-review-records-baseline.spec.ts`; the code reviews in `code-review-stored-legacy.spec.ts`;
// the web readers beside them in `apps/web`. Every phase of the plan re-checks them: a moved file
// is listed in the phase that moves it.

// Every level and side prod held a record of when the records were captured, written out: a level
// added to prod, or one captured that was not before, moves this list on purpose. Prod holds no
// `detailed_design_review_l1` record (no CR ran its detailed design at L1), and no doer record
// carries recorded `checks` (`recorded-checks.ts`): no advisory check has flagged one yet.
const CAPTURED_LEVELS = [
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
  'cr_reviewer',
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  'design_triage',
  'detailed_design',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
  'developer',
  'local_verification',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'release_planner',
  'request_intake',
  'solution_architect',
];

describe('doer/reviewer baseline (0.4): the captured records', () => {
  it('holds a record of every level and side prod holds', () => {
    const types = new Set(everyCapturedRecord().map(({ record }) => record.activityType));
    expect([...types].toSorted((a, b) => a.localeCompare(b))).toEqual(CAPTURED_LEVELS);
  });

  it('holds CR-16 whole, a panel consolidator, members, deliveredTree and the final review', () => {
    const cr16 = capturedCrs().find((cr) => cr.crNumber === 16);
    // Both of its runs: the first (redone from design triage), and the second through the
    // detailed design's ask and its L3 review to the release plan.
    expect(cr16?.records.map((record) => record.name)).toEqual([
      'request_intake.c1',
      'design_triage.r1-c1',
      'solution_architect.r1-c1-m1',
      'solution_architect.r1-c1-m2-failed',
      'solution_architect.r1-c1-m2',
      'solution_architect.r1-c1-consolidator',
      'design_review_l3.r1-c1',
      'design_triage.r2-c1',
      'solution_architect.r2-c1-m2',
      'solution_architect.r2-c1-m1',
      'solution_architect.r2-c1-consolidator',
      'design_review_l3.r2-c1',
      'detailed_design.r2-c1-m2',
      'detailed_design.r2-c1-m1',
      'detailed_design.r2-c1-consolidator-asked',
      'detailed_design.r2-c1-consolidator',
      'detailed_design_review_l3.r2-c1',
      'release_planner.r2-c1',
    ]);
    const all = everyCapturedRecord().map(({ record }) => record);
    expect(all.filter((r) => r.seatKey === 'consolidator').length).toBeGreaterThan(0);
    expect(all.filter((r) => r.outputData?.['deliveredTree'] !== undefined).length).toBeGreaterThan(
      0,
    );
    expect(all.some((r) => r.activityType === 'cr_reviewer')).toBe(true);
    const doers = new Set([
      'solution_architect',
      'detailed_design',
      'release_planner',
      'developer',
    ]);
    expect(
      all.filter((r) => doers.has(r.activityType) && r.outputData?.['checks'] !== undefined),
    ).toEqual([]);
  });
});

describe('doer/reviewer baseline (0.4): what the workflow reads of a record', () => {
  for (const cr of capturedCrs()) {
    it(`cr-${String(cr.crNumber)}`, async () => {
      pinnedJson(`doer-reviewer/pinned/workflow/cr-${String(cr.crNumber)}.json`, {
        records: doerReviewerWorkflowReadsOf(cr),
        hoists: await doerReviewerHoistsOf(cr),
      });
    });
  }
});

describe("doer/reviewer baseline (0.4): cr:timing's per-activity rows", () => {
  for (const cr of capturedCrs()) {
    it(`cr-${String(cr.crNumber)}`, () => {
      pinnedJson(
        `doer-reviewer/pinned/timing/cr-${String(cr.crNumber)}.json`,
        doerReviewerTimingOf(cr),
      );
    });
  }
});

describe('doer/reviewer baseline (0.4): the run audit', () => {
  for (const cr of capturedCrs()) {
    it(`cr-${String(cr.crNumber)}`, () => {
      pinnedJson(
        `doer-reviewer/pinned/run-audit/cr-${String(cr.crNumber)}.json`,
        doerReviewerAuditOf(cr),
      );
    });
  }
});

describe('doer/reviewer baseline (0.4): the bench measurers', () => {
  for (const cr of capturedCrs()) {
    it(`cr-${String(cr.crNumber)}`, () => {
      pinnedJson(
        `doer-reviewer/pinned/bench/cr-${String(cr.crNumber)}.json`,
        doerReviewerBenchOf(cr),
      );
    });
  }
});
