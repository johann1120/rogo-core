// model-step-tools 9.5 — the design triage's prompt stays small however wide its areas are. It
// used to carry the read scope inline: every file of the areas the intake classified, 315,596
// characters of CR-23's 372 KB prompt for a README note, because two areas cover everything. Its
// definition no longer declares `read_scope`; the files are asked for by area (`area_files`).
// Runs the REAL ContextGatherer and the real prompt sections over the fake worktree.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig } from '../../src/agent-execution/core/domain/agent.js';
import { activityTypeDefinition } from '../../src/change-requests/core/activities/activity-types.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { userMessageSections } from '../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const CONFIG: AgentConfig = {
  id: 'agent-stub',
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
};

// One area at the root that covers every file, as CR-23's `project-docs` and `shared` did.
const SHARED_POLICY = 'functionalArea: shared\nname: Shared\npurpose: Everything.\n';
const REQUEST = '# Fix a typo in the README\n\nThe README says "teh"; it should say "the".';
// As many files as CR-23's widest scope listed.
const FILES = 2000;
// The bound the user message is held to on a README-only change request: the read scope alone
// was ~150 characters a path, so 2,000 paths are ~300,000 — far past it.
const PROMPT_BOUND_CHARS = 30_000;

describe("design triage's prompt size (model-step-tools 9.5)", () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  // The user message of a README-only change request whose one area covers 2,000 files, the
  // triage declaring `requirements` (its registry's, or those plus the old `read_scope`).
  async function promptOf(extra: readonly Record<string, unknown>[] = []) {
    const triage = harness.store.activities.get('design_triage');
    const definition = activityTypeDefinition('design_triage');
    if (!triage || !definition) throw new Error('design_triage missing');
    harness.store.activities.set('design_triage', {
      ...triage,
      contextRequirements: [...definition.contextRequirements, ...extra] as unknown as Record<
        string,
        unknown
      >,
    });
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Fix a README typo', requirements: REQUEST },
      'tester',
    );
    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, cr.id));
    if (!wt) throw new Error('worktree missing');
    wt.files.set('_rogo/policy.yaml', SHARED_POLICY);
    wt.files.set('README.md', '# Sample\n\nThis is teh sample.\n');
    for (let i = 0; i < FILES; i += 1) {
      wt.files.set(`packages/module-${String(i % 40)}/src/file-${String(i)}.ts`, 'export {};\n');
    }
    (getPriorOutputReader() as FakePriorOutputReader).set(cr.id, 'request_intake', {
      shape: 'structured',
      payload: { areas: [{ area: 'shared', role: 'primary', reason: 'the README is shared' }] },
    });

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'design_triage',
      changeRequestId: cr.id,
      activityRecordId: 'record-triage',
      stepKey: 'design-triage/cycle-1',
      agentConfig: CONFIG,
    });

    return { ctx, sections: userMessageSections(ctx) };
  }

  it('a README-only change request on a 2,000-file area is prompted within the bound, with no inline read scope', async () => {
    expect(
      activityTypeDefinition('design_triage')?.contextRequirements.some(
        (req) => req.kind === 'read_scope',
      ),
    ).toBe(false);
    const { ctx, sections } = await promptOf();
    expect(ctx.files.readScope).toBeUndefined();
    expect(sections.map((s) => s.name)).not.toContain('read_scope');
    const size = sections.reduce((n, s) => n + s.text.length, 0);
    expect(size).toBeLessThan(PROMPT_BOUND_CHARS);
    // No path of the area is inlined: the model asks `area_files` for them.
    expect(sections.some((s) => s.text.includes('packages/module-0/src/file-0.ts'))).toBe(false);
  });

  it('the bound means something: the same change request with the old inline read scope is past it', async () => {
    const { sections } = await promptOf([{ kind: 'read_scope', prefix: '.' }]);
    const size = sections.reduce((n, s) => n + s.text.length, 0);
    expect(size).toBeGreaterThan(PROMPT_BOUND_CHARS);
  });
});
