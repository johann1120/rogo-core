// The phase_planner system handler (pipeline-efficiency #3): plan.yaml's slice
// for the running phase in, `phase-plan.md` out as an artifact at the CR docs
// root, the step's `result.md` saying `completed`. No model, no prompt.
//
// Another phase picked by its row number, the delivered `result.md`, a row the plan has no entry
// for and the system agent running it through the executor are held by
// test/integration/phase-plan-system.int.spec.ts.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { planFileSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { CATALOG_AGENT_IDS } from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import type { AgentConfig, AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { crPhasePlanRel } from '../../../src/change-requests/core/deliverables/index.js';
import { phasePlanHandler } from '../../../src/change-requests/infrastructure/agents/system/phase-plan.js';
import { FakePlanFileStore } from '../../../src/shared/core/ports/__fakes__/FakePlanFileStore.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/phase-plan',
);
const SLUG = 'record-payments-against-invoices-cr-test-2026-09-25t17-17-26-094';
const WORKTREE = '/wt';
const CR_DOCS_DIR = `${WORKTREE}/_rogo/change-requests/CR-3-${SLUG}`;

// CR-3's server-core `delivers`, as the phase row carries them.
const SERVER_CORE_DELIVERS = [
  'An optional payments list on the Invoice record, in both type mirrors, plus a single invoiceBalance() helper feeding the detail read, the guard, the flip and the dashboard',
  'POST /api/invoices/:id/payments behind requireAuth: 404, 400 (amount, paidAt, note) and 409-draft validation, an integer-cents guard, the auto-paid flip and a 201 in the full read shape',
  'GET /api/invoices/:id returns payments and balance while the list projection carries no payments',
  'addPayment() as the sole writer of payments, one persist per call, with rollback on a failed persist',
  'Dashboard outstanding summed from balances over the same sent and overdue set',
  "Named Supertest cases beside the route for R4's four scenarios, the 401 and 404 cases and the must-fix and decision cases",
].join('; ');

const config: AgentConfig = {
  id: CATALOG_AGENT_IDS.system,
  name: 'system',
  type: 'system',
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

function ctx(phaseNumber: number | null, description = SERVER_CORE_DELIVERS): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'phase_planner',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-3',
    changeRequestNumber: 3,
    changeRequestTitle: 'Record payments against invoices',
    changeRequestSlug: SLUG,
    changeRequestBranch: `feature/cr-3-${SLUG}`,
    repositoryId: 'repo-1',
    repositoryName: 'rogo-mvp-test',
    worktreePath: WORKTREE,
    crDocsDir: CR_DOCS_DIR,
    activityRole: 'planner',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: `phase-${String(phaseNumber ?? 0)}--default-phase-0--phase_planner/cycle-1`,
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase:
      phaseNumber === null
        ? null
        : {
            phaseId: `phase-row-${String(phaseNumber)}`,
            phaseNumber,
            totalPhases: 3,
            description,
            files: [],
            steps: [],
          },
    areas: null,
    agentConfig: config,
  };
}

async function storeWithCr3Plan(): Promise<FakePlanFileStore> {
  const plans = new FakePlanFileStore(() => ({ write: () => Promise.resolve() }));
  const plan = planFileSchema.parse(
    parseYaml(readFileSync(path.join(FIXTURES, 'cr-3-plan.yaml'), 'utf8')),
  );
  await plans.write(WORKTREE, CR_DOCS_DIR, plan, 'cr-3');
  return plans;
}

describe('phasePlanHandler', () => {
  it('renders the phase slice as phase-plan.md at the CR docs root — the golden', async () => {
    const result = await phasePlanHandler(ctx(1), await storeWithCr3Plan());

    expect(result.status).toBe('success');
    const documentPath = crPhasePlanRel(3, SLUG);
    // Where `phase_plan_doc` reads it — never the worktree root.
    expect(documentPath).toBe(`_rogo/change-requests/CR-3-${SLUG}/phase-plan.md`);
    expect(result.outputData).toEqual({
      shape: 'document',
      documentPath,
      summary: 'Phase 1 of 3 (server-core): 10 steps, rendered from plan.yaml',
    });
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0]?.relativePath).toBe(documentPath);
    expect(result.artifacts[0]?.content).toBe(
      readFileSync(path.join(FIXTURES, 'cr-3-phase-1.phase-plan.md'), 'utf8'),
    );
    // No model ran, so there is no session to price.
    expect(result.session).toBeUndefined();
  });

  describe('fails the step, with the reason, when there is nothing to render', () => {
    it('outside a phase', async () => {
      const result = await phasePlanHandler(ctx(null), await storeWithCr3Plan());
      expect(result).toMatchObject({ status: 'failed', artifacts: [] });
      expect(result.errorMessage).toMatch(/outside a phase workflow/);
    });

    it('with no plan.yaml', async () => {
      const result = await phasePlanHandler(ctx(1), new FakePlanFileStore());
      expect(result.status).toBe('failed');
      expect(result.errorMessage).toBe(
        `phase_planner: _rogo/change-requests/CR-3-${SLUG}/plan.yaml is missing or does not parse, so there is no plan to lay out phase 1 from`,
      );
    });

    it('with a plan.yaml that does not parse', async () => {
      const plans = new FakePlanFileStore();
      plans.seedInvalid(CR_DOCS_DIR);
      const result = await phasePlanHandler(ctx(1), plans);
      expect(result.status).toBe('failed');
      expect(result.errorMessage).toMatch(/is missing or does not parse/);
    });
  });
});
