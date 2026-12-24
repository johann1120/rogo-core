// design-review-convergence 8.8 — the answer to "ready for review?" is a RESUBMISSION, so the turn
// is only safe if, for every contract that takes it, a second accepted submit replaces the first:
// the session's draft, what it persists, and so what the engine judges and stores
// (`session.state.submitted()`, `engine.ts`). Checked per contract through its own submit tool,
// composed exactly as a run composes it — the generic gate, the contract's handler, the
// projection. A refused resubmission leaves the accepted one in place: the turn advises, the gate
// decides.
//
// And the field itself: `readyCheck` is optional on every doer and reviewer payload, so a payload
// stored before it parses, and a bad one is refused by the schema like any other field.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import {
  getArtifactPersister,
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import type {
  ContractScenario,
  GateContextInput,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  composeContractSession,
  listStructuredContracts,
  readyForReviewSide,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';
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
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const RECORD = 'record-1';
const WORKTREE = '/nonexistent/worktree';
const CR_DOCS = `${WORKTREE}/_rogo/change-requests/CR-1-x`;

let contracts: StructuredContract[];
let store: ReturnType<typeof createInMemoryStore>;

beforeEach(() => {
  resetStructuredContracts();
  registerActivityContracts();
  registerDecisionMemory(new FakeDecisionMemory());
  registerDocumentCatalog(new FakeDocumentCatalog());
  registerCoChangeIndex(new FakeCoChangeIndex());
  store = createInMemoryStore();
  store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'ready-for-review',
    agentId: null,
    status: 'running',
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
  store.changeRequests.set('cr-1', { id: 'cr-1', title: 'CR' } as never);
  registerArtifactPersister(new FakeArtifactPersister(store));
  registerAssurancePinResolver(new FakeAssurancePinResolver(store));
  contracts = listStructuredContracts();
});

afterEach(() => {
  resetArtifactPersister();
  resetAssurancePinResolver();
  resetCoChangeIndex();
  resetDecisionMemory();
  resetDocumentCatalog();
  resetStructuredContracts();
});

// The hermetic upstream the conformance suite runs behind (`contract-conformance.spec.ts`): an
// intake with R1/R2, then the design triage's and the design's own canned outputs.
async function hermetic(scenario: ContractScenario): Promise<GateContextInput> {
  const base: GateContextInput = {
    worktreePath: WORKTREE,
    crDocsDir: CR_DOCS,
    changeRequestId: 'cr-1',
    activityRecordId: RECORD,
    persister: getArtifactPersister(),
    priorOutputs: {
      request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }], areas: [] } },
    },
    phaseId: null,
    planPhaseId: null,
    stepParameters: { designWasSkipped: false },
  };
  const withTriage = await upstreamFor('design_triage', scenario, base);
  const withDesign = await upstreamFor('solution_architect', scenario, withTriage);
  return await upstreamFor('detailed_design', scenario, withDesign);
}

async function upstreamFor(
  activityType: string,
  scenario: ContractScenario,
  base: GateContextInput,
): Promise<GateContextInput> {
  const contract = contracts.find((c) => c.activityType === activityType);
  if (contract?.scenarios.includes(scenario) !== true) return base;
  const gateCtx = await contract.buildGateContext(base);
  const output = contract.toOutput(contract.nullPayload(scenario, gateCtx), gateCtx);
  return {
    ...base,
    priorOutputs: { ...base.priorOutputs, [activityType]: unwrapPriorOutput(output) },
  };
}

// Every contract the turn is asked on, by its capabilities.
function readyContracts(): StructuredContract[] {
  return contracts.filter(
    (contract) => readyForReviewSide(contract) !== null || contract.selfReview !== undefined,
  );
}

const TOOL_CTX = { callId: 'call-1', emitEvent: (): void => undefined } as never;

const READY_CHECK = [
  { ref: 'checklists.side-effects#1', outcome: 'confirmed', proof: 'src/retry.ts:14 — MAX = 3' },
  { ref: 'T1', outcome: 'changed', proof: 'Moved the cap into the runner' },
];

async function prepared(contract: StructuredContract) {
  const scenario = contract.scenarios[0];
  if (scenario === undefined) throw new Error(`${contract.id}: no scenario`);
  const gateContext = await contract.buildGateContext(await hermetic(scenario));
  const canned = contract.nullPayload(scenario, gateContext) as Record<string, unknown>;
  const session = composeContractSession({
    contract,
    activityRecordId: RECORD,
    worktreePath: WORKTREE,
    crDocsDir: CR_DOCS,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    priorOutputs: {},
    gateContext,
    persister: getArtifactPersister(),
    renderContext: {
      crNumber: 1,
      crSlug: 'x',
      crTitle: 'CR',
      degraded: false,
      today: '2026-10-15',
    },
  });
  const submit = session.sessionTools.tools.find((tool) => tool.name === contract.submitTool);
  if (submit === undefined) throw new Error(`${contract.id}: no submit tool`);
  const call = (payload: Record<string, unknown>) =>
    submit.handler(structuredClone(payload), TOOL_CTX);
  return { canned, call, state: session.state };
}

function persistedSubmission(): unknown {
  const output = store.activityRecords.get(RECORD)?.outputData as Record<string, unknown> | null;
  return output?.['submitted'];
}

describe('a resubmission replaces the accepted one — every contract the turn is asked on', () => {
  // mvp-rework 07 (design split) adds the detailed design, a doer, and its review.
  it('covers the nine doer and reviewer contracts', () => {
    expect(readyContracts().length).toBe(9);
  });

  it.each([
    'solution_architect',
    'detailed_design',
    'release_planner',
    'developer',
    'design_review_l2',
    'detailed_design_review_l2',
    'plan_review_l2',
    'code_review_l2',
    'cr_reviewer',
  ])('%s', async (activityType) => {
    const contract = readyContracts().find(
      (c) => c.activityType === activityType || c.alsoServes?.includes(activityType) === true,
    );
    if (contract === undefined) throw new Error(`no ready contract serves ${activityType}`);
    const { canned, call, state } = await prepared(contract);

    await call(canned);
    expect(state.submitted(), `${contract.id} first`).toBeDefined();
    expect((state.submitted() as Record<string, unknown>)['readyCheck']).toBeUndefined();

    // The ready turn's answer: the same payload with `readyCheck`.
    await call({ ...canned, readyCheck: READY_CHECK });
    const replaced = state.submitted() as Record<string, unknown>;
    expect(replaced['readyCheck'], contract.id).toStrictEqual(READY_CHECK);
    expect(
      (persistedSubmission() as Record<string, unknown>)['readyCheck'],
      contract.id,
    ).toStrictEqual(READY_CHECK);

    // A refused resubmission changes nothing: the accepted one stands.
    await expect(
      call({ ...canned, readyCheck: [{ ref: 'T1', outcome: 'maybe', proof: 'x' }] }),
    ).rejects.toThrow();
    expect((state.submitted() as Record<string, unknown>)['readyCheck'], contract.id).toStrictEqual(
      READY_CHECK,
    );
  });
});

describe('`readyCheck` on the stored payloads', () => {
  it('a payload stored before it parses; one with it parses; a bad one is refused', async () => {
    for (const contract of readyContracts()) {
      const scenario = contract.scenarios[0];
      if (scenario === undefined) continue;
      const gateCtx = await contract.buildGateContext(await hermetic(scenario));
      const stored = structuredClone(contract.nullPayload(scenario, gateCtx)) as Record<
        string,
        unknown
      >;
      delete stored['readyCheck'];
      for (const schema of [contract.schema, contract.storedSchema ?? contract.schema]) {
        expect(schema.safeParse(stored).success, `${contract.id} without`).toBe(true);
        const withIt = schema.safeParse({ ...stored, readyCheck: READY_CHECK });
        expect(withIt.success, `${contract.id} with`).toBe(true);
        expect((withIt.data as Record<string, unknown> | undefined)?.['readyCheck']).toStrictEqual(
          READY_CHECK,
        );
        expect(
          schema.safeParse({ ...stored, readyCheck: [{ ref: 'T1', outcome: 'maybe', proof: 'p' }] })
            .success,
          `${contract.id} bad outcome`,
        ).toBe(false);
      }
    }
  });
});
