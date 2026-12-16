// The hermetic design-triage path (design-stage req §15): the Null agent's
// canned payload driven through the REAL contract — the same gate context
// assembly, gate, renderers and routing derivation a live run uses, with no
// LLM, no credentials and no worktree on disk.
//
// This is the guard that makes the canned payloads worth having. A payload
// that stopped satisfying its own gate, a renderer that stopped writing where
// the workflow expects, a routing field that stopped being hoisted — each
// fails here rather than in an e2e minutes later, or in production.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { NullAgent } from '../../src/agent-execution/infrastructure/agents/null-agent.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { resetStructuredContracts } from '../../src/change-requests/core/structured-contract/index.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const NULL_CONFIG: AgentConfig = {
  id: 'agent-null',
  name: 'null',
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
  // Seeded data in production; stated here for the same reason — the depth a
  // hermetic run exercises is never inferred.
  parameters: { nullScenario: 'full' },
};

async function gather(store: InMemoryStore): Promise<AgentContext> {
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Add subtract', requirements: '# reqs' },
    'tester',
  );
  // The executor creates the record before the agent runs; the engine
  // rehydrates the crash-proof draft from it, so it has to exist.
  store.activityRecords.set('record-triage', {
    id: 'record-triage',
    changeRequestId: cr.id,
    phaseId: null,
    activityType: 'design_triage',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-triage',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return await getContextGatherer().gather({
    correlationId: 'corr-triage',
    activityType: 'design_triage',
    changeRequestId: cr.id,
    activityRecordId: 'record-triage',
    stepKey: 'step-1/cycle-1',
    agentConfig: NULL_CONFIG,
  });
}

describe('design_triage — the hermetic Null path', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
    resetStructuredContracts();
    registerActivityContracts();
    const activity = harness.store.activities.get('design_triage');
    if (!activity) throw new Error('seed missing design_triage');
    harness.store.activities.set('design_triage', {
      ...activity,
      structuredContract: 'design_triage@1',
      outputShape: 'structured',
    });
  });

  afterEach(() => {
    resetStructuredContracts();
    resetAllPorts();
  });

  it('threads the registered contract onto the agent context', async () => {
    const context = await gather(harness.store);
    expect(context.structuredContract).toBe('design_triage@1');
  });

  it('produces a structured output with the depth hoisted to the top level', async () => {
    const result = await new NullAgent(NULL_CONFIG).execute(await gather(harness.store));
    expect(result.status).toBe('success');
    const out = result.outputData as Record<string, unknown>;
    expect(out['shape']).toBe('structured');
    expect(out['contractId']).toBe('design_triage@1');
    // Consumers match `out[whenField]` and nothing else — a nested depth
    // would make the design review's depth override a no-op.
    expect(out['depth']).toBe('full');
    // The skip route is gone: a design always runs.
    expect(out['route']).toBeUndefined();
  });

  it('renders the triage document where the workflow expects it, in code', async () => {
    const context = await gather(harness.store);
    const result = await new NullAgent(NULL_CONFIG).execute(context);
    // Two artifacts since doc-catalog Phase 3: the triage doc plus the
    // CR-wide `documents-profile.json` design triage commits as the writer.
    expect(result.artifacts).toHaveLength(2);
    const doc = result.artifacts[0];
    expect(doc?.relativePath).toBe(
      `_rogo/change-requests/CR-${String(context.changeRequestNumber)}-add-subtract/design/triage.md`,
    );
    expect(doc?.artifactType).toBe('design_triage_doc');
    expect(doc?.content).toContain('# Design triage — CR-');
    expect(doc?.content).toContain('**full** (confidence: high)');
    const profile = result.artifacts[1];
    expect(profile?.relativePath).toBe(
      `_rogo/change-requests/CR-${String(context.changeRequestNumber)}-add-subtract/documents-profile.json`,
    );
    expect(profile?.artifactType).toBe('documents_profile');
    expect(JSON.parse(profile?.content ?? '')).toMatchObject({ schemaVersion: 1 });
    // The rendered paths and the output's `documents` are the same list — the
    // workflow and the reader must never disagree about what was written.
    expect((result.outputData as Record<string, unknown>)['documents']).toEqual([
      doc?.relativePath,
      profile?.relativePath,
    ]);
  });

  it('hoists a `minimal` depth — the lightest design, never the absence of one', async () => {
    const config = { ...NULL_CONFIG, parameters: { nullScenario: 'minimal' } };
    const result = await new NullAgent(config).execute(await gather(harness.store));
    const out = result.outputData as Record<string, unknown>;
    expect(out['depth']).toBe('minimal');
    expect(out['route']).toBeUndefined();
  });

  it('refuses to run a structured activity with no scenario told', async () => {
    const config = { ...NULL_CONFIG, parameters: {} };
    await expect(new NullAgent(config).execute(await gather(harness.store))).rejects.toThrow(
      /nullScenario/,
    );
  });
});
