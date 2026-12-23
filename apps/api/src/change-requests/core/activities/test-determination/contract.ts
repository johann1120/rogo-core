import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { testDeclarationsOf } from '../../../../shared/core/domain/citation/test-titles.js';
import { hasTitleReader } from '../../../../shared/core/domain/test-files.js';
import { stepOutputContract } from '../../doer-reviewer/contract.js';
import { writeStepOutput } from '../../doer-reviewer/delivery.js';
import type {
  GateContextInput,
  PriorOutputs,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  designDerivedIds,
  intakeRequirementIds,
  priorPayload,
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
} from '../../structured-contract/index.js';
import type { SubmitReader } from '../../structured-contract/worktree-read.js';
import { MAX_CITED_FILES, readCited } from '../../structured-contract/worktree-read.js';
import { pathExistsIn, snapshotWorktree } from '../../structured-contract/worktree-snapshot.js';
import { specPath } from '../requirement-spec-links.js';
import type { SpecDeclarations } from './checks/decision.js';
import { testDeterminationConsolidateMode } from './consolidate.js';
import { decisionLinksOf, decisionSpecEditsOf, isSpecCase, readTestDecision } from './decision.js';
import {
  type TestDeterminationComponent,
  type TestDeterminationGateContext,
  testDeterminationGateFindings,
  testDeterminationGateReason,
} from './gate.js';
import { nullTestDeterminationPayload } from './null-payload.js';
import { renderTestDecisionDocs } from './renderers.js';
import { type SubmitTestDeterminationInput, submitTestDeterminationSchema } from './schema.js';
import {
  buildTestDeterminationTools,
  SUBMIT_TEST_DETERMINATION,
  TEST_DETERMINATION_CONTRACT_ID,
  TEST_DETERMINATION_SERVER,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(TEST_DETERMINATION_SERVER, SUBMIT_TEST_DETERMINATION);

const STEP_OUTPUT = stepOutputContract({
  contractId: TEST_DETERMINATION_CONTRACT_ID,
  payloadSchema: submitTestDeterminationSchema,
});

export const TEST_DETERMINATION_ACTIVITY = 'test_determination';

const UNREAD: SpecDeclarations = { state: 'unread' };

export const testDeterminationContract: StructuredContract<
  SubmitTestDeterminationInput,
  TestDeterminationGateContext
> = {
  id: TEST_DETERMINATION_CONTRACT_ID,
  activityType: TEST_DETERMINATION_ACTIVITY,
  consolidate: testDeterminationConsolidateMode,
  serverName: TEST_DETERMINATION_SERVER,
  submitTool: SUBMIT_TEST_DETERMINATION,
  schema: submitTestDeterminationSchema,
  buildTools: buildTestDeterminationTools,
  buildGateContext,
  prepareGate,
  gate: testDeterminationGateReason,
  gateFindings: testDeterminationGateFindings,
  render: renderDocs,
  scenarios: ['full'],
  nullPayload: (_scenario, ctx) => nullTestDeterminationPayload(ctx),
  toOutput,
  allowedTools: [SUBMIT_WIRE, 'Read', 'Grep', 'Glob'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  stepTools: ['check_submission', 'read_file', 'cr_record', 'document', 'spec_files'],
  verification: {
    verificationOf: (payload) => decisionLinksOf(payload),
    verificationNames: 'the test decision names',
  },
};

async function buildGateContext(input: GateContextInput): Promise<TestDeterminationGateContext> {
  const listing = await snapshotWorktree(input.worktreePath);
  const components = componentsOf(input.priorOutputs);
  return {
    requirementIds: requiredIdsOf(input.priorOutputs, components),
    knownRequirementIds: [
      ...intakeRequirementIds(input.priorOutputs),
      ...designDerivedIds(input.priorOutputs),
    ],
    components,
    pathExists: pathExistsIn(listing),
    declarationsOf: () => UNREAD,
    worktreeRoot: input.worktreePath,
    previous: readTestDecision(priorPayload(input.priorOutputs, TEST_DETERMINATION_ACTIVITY)),
  };
}

function requiredIdsOf(
  priorOutputs: PriorOutputs,
  components: readonly TestDeterminationComponent[],
): string[] | null {
  if (
    priorOutputs['solution_architect'] === undefined ||
    priorOutputs['detailed_design'] === undefined
  )
    return null;
  return [...new Set(components.flatMap((component) => component.satisfies))];
}

function componentsOf(priorOutputs: PriorOutputs): TestDeterminationComponent[] {
  const components = priorPayload<{ components: unknown[] }>(
    priorOutputs,
    'solution_architect',
  ).components;
  return (components ?? []).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const key: unknown = Reflect.get(entry, 'key');
    const satisfies: unknown = Reflect.get(entry, 'satisfies');
    if (typeof key !== 'string' || key === '') return [];
    return [
      {
        key,
        satisfies: Array.isArray(satisfies)
          ? satisfies.filter((id): id is string => typeof id === 'string')
          : [],
      },
    ];
  });
}

async function prepareGate(
  payload: SubmitTestDeterminationInput,
  ctx: TestDeterminationGateContext,
  reader?: SubmitReader,
): Promise<TestDeterminationGateContext> {
  const specs = [
    ...new Set(
      payload.cases.filter((entry) => isSpecCase(entry)).map((entry) => specPath(entry.spec)),
    ),
  ];
  const readable = specs.filter((spec) => hasTitleReader(spec)).slice(0, MAX_CITED_FILES);
  const reads = (await readCited(readable, ctx.worktreeRoot, reader)) ?? [];
  const declared = new Map<string, SpecDeclarations>(
    reads.map((read) => [
      read.path,
      read.content === null
        ? UNREAD
        : { state: 'read', declared: testDeclarationsOf(read.content) },
    ]),
  );
  return {
    ...ctx,
    declarationsOf: (relPath) =>
      hasTitleReader(relPath) ? (declared.get(relPath) ?? UNREAD) : { state: 'no_reader' },
  };
}

function renderDocs(payload: SubmitTestDeterminationInput, ctx: RenderContext): AgentArtifact[] {
  return renderTestDecisionDocs({
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
  });
}

function toOutput(payload: SubmitTestDeterminationInput): StructuredOutput {
  const edits = decisionSpecEditsOf(payload);
  const added = payload.cases.filter((entry) => entry.action === 'add').length;
  const strengthened = payload.cases.filter((entry) => entry.action === 'strengthen').length;
  return writeStepOutput(STEP_OUTPUT, {
    shape: 'structured',
    summary: `Test decision: ${String(added)} new test(s), ${String(strengthened)} strengthened, ${String(payload.cases.length - added - strengthened)} already shown`,
    contractId: TEST_DETERMINATION_CONTRACT_ID,
    payload,
    documents: [],
    specEdits: edits.map((edit) => ({ path: edit.path, status: edit.status })),
  });
}
