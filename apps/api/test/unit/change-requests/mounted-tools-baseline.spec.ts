import { findingContract } from '../../../src/models/core/repository-questions/contract.js';
// The mounted-tools baseline (_plans/model-step-tools/model-step-tools.md, step 0.2): what every
// structured run is handed to call, taken before the plan moves a tool. Beside the behaviour
// baseline (`behaviour-baseline.spec.ts`: each doer's and reviewer's rendered prompt and its
// submit tools with their schemas, `test/fixtures/behaviour-baseline/prompts|submit-tools`) and
// the intake prompts (`intake-prompt-baseline.spec.ts`), this file pins, for every registered
// change-request contract (its revise variant too) and every feature contract (intake, run
// analysis, merge resolution), the names the run can call: its hosted tool server's tools, and
// the built-in surface (`builtInTools(allowedTools)`) and denylist the harness is handed.
//
// The rule (the plan's "Phases"): from Phase 1 on every phase's `pnpm check` runs this; an entry
// changes only in the step that says it changes it, and that step names it.
//
// 1.1 moved `run_check` from the code reviews' and the CR reviewer's own servers (`hosted`) to the
// run tool table (`run`); their wire names leave `allowedTools` for the engine to add.
//
// Re-record: `pnpm exec vitest run --project default -u
// test/unit/change-requests/mounted-tools-baseline.spec.ts` (from apps/api).

import { afterEach, describe, expect, it } from 'vitest';
import { ACTIVITY_TYPES } from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { mergeResolutionContract } from '../../../src/change-requests/core/pipeline/base-conflict/index.js';
import { builtInTools } from '../../../src/change-requests/core/structured-contract/build-config.js';
import type {
  FeatureContract,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { analysisContractOf } from '../../../src/run-insights/core/run-analysis/kinds/contract.js';
import { runQuestionKind } from '../../../src/run-insights/core/run-analysis/kinds/run-question.js';
import {
  registerRunAnalysisReads,
  resetRunAnalysisReads,
} from '../../../src/run-insights/core/run-analysis/model/reads.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

interface Mounted {
  serves: string[];
  server: string;
  hosted: string[];
  // The run tools it names (model-step-tools 1.1), bound by the engine from the run tool table.
  run: string[];
  builtIn: string[];
  disallowed: string[];
}

function surfaceOf(
  contract: Pick<
    StructuredContract,
    'activityType' | 'alsoServes' | 'allowedTools' | 'disallowedTools' | 'serverName' | 'stepTools'
  >,
  hosted: string[],
): Mounted {
  return {
    serves: [contract.activityType, ...(contract.alsoServes ?? [])],
    server: contract.serverName,
    hosted,
    run: [...(contract.stepTools ?? [])],
    builtIn: builtInTools(contract.allowedTools),
    disallowed: [...contract.disallowedTools],
  };
}

function crHosted(contract: StructuredContract): string[] {
  return contract
    .buildTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {},
    })
    .sessionTools.tools.map((tool) => tool.name);
}

function featureHosted(contract: FeatureContract): string[] {
  return contract
    .buildTools({
      owner: featureOwner(contract.activityType, 'run-1', 'customer-1'),
      workspace: { cwd: '/nonexistent/workspace', readOnlyDirs: [] },
      mergeDraft: () => Promise.resolve(),
      priorOutputs: {},
      // What a run analysis is told (its kind refuses to build without it); the others read none.
      stepParameters: {
        asker: { kind: 'person', id: 'person-1' },
        recordIds: [],
        question: 'Why?',
      },
    })
    .sessionTools.tools.map((tool) => tool.name);
}

describe('mounted-tools baseline (model-step-tools 0.2)', () => {
  afterEach(() => {
    resetRunAnalysisReads();
  });

  it('pins every structured run’s callable tools', async () => {
    registerActivityContracts();
    const records = new InMemoryRunRecordStore();
    const analyses = new InMemoryAnalysisStore();
    registerRunAnalysisReads({
      reader: records,
      catalog: records,
      findings: analyses,
      analyses,
      checkouts: { checkout: () => Promise.resolve(null) } as never,
      files: () => Promise.resolve(null),
    });
    const mounted: Record<string, Mounted> = {};
    for (const contract of listStructuredContracts().toSorted((a, b) => a.id.localeCompare(b.id))) {
      mounted[contract.id] = surfaceOf(contract, crHosted(contract));
      const revise = contract.forSettings?.(null, { revise: true });
      if (revise?.revise !== undefined)
        mounted[`${contract.id} (revise)`] = surfaceOf(revise, crHosted(revise));
    }
    const features = [
      crIntakeContract,
      analysisContractOf(runQuestionKind),
      findingContract(() => false),
      mergeResolutionContract,
    ] as unknown as FeatureContract[];
    for (const contract of features)
      mounted[contract.id] = surfaceOf(contract, featureHosted(contract));
    expect(Object.keys(mounted).length).toBeGreaterThan(15);
    // Every model-run activity's contract declares its run tools, `[]` for none (1.1).
    const declared = new Map(
      [...listStructuredContracts(), ...features].map((contract) => [contract.id, contract]),
    );
    for (const definition of ACTIVITY_TYPES) {
      if (definition.structuredContract === undefined) continue;
      const contract = declared.get(definition.structuredContract);
      expect(contract, `${definition.type}: ${definition.structuredContract}`).toBeDefined();
      expect(Array.isArray(contract?.stepTools), `${definition.type} declares stepTools`).toBe(
        true,
      );
    }
    await expect(`${JSON.stringify(mounted, null, 2)}\n`).toMatchFileSnapshot(
      '../../fixtures/behaviour-baseline/mounted-tools.json',
    );
  });
});
