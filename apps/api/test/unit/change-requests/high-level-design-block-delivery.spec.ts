// The high-level design block reaches the prompts it is for, and only those
// (_plans/high-level-design/plan.md, Phase 3, step 3.4), read from the REAL `_docs/prompts`:
//
//   - the Epic intake's system prompt, hosted and headless, as `run.ts` assembles it: the block
//     once, after the kind section, read through `IntakePrompts.block` from the kind's `blocks`;
//   - the Epic rework's the same, after its rework section;
//   - the Request, Bug and Tech debt prompts: no block — their system prompt is the base and the
//     kind section, as before (the Phase 0 goldens of their whole text went in Phase 9 of
//     _plans/faster-check-gates.md; this is the pin now);
//   - the architect's resolved prompt: the block once, declared by its definition alone;
//   - `FileIntakePrompts.block` reads only a plain block name.
//
// The `continueAsEpic` message (the block after today's sentence) is pinned in
// `integration/high-level-design-epic-plan-baseline.int.spec.ts`.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import {
  ACTIVITY_TYPES,
  activityPromptBlocks,
  activityTypeDefinition,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { epicReworkKind } from '../../../src/change-requests/core/cr-intake/kinds/epic-rework.js';
import type { IntakeKindName } from '../../../src/change-requests/core/cr-intake/kinds/kind.js';
import { intakeKind } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import { FakeIntakeStore } from '../../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';
import {
  registerIntakeCheckouts,
  resetIntakeCheckouts,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeCheckouts.port.js';
import {
  registerIntakePrompts,
  resetIntakePrompts,
} from '../../../src/change-requests/core/cr-intake/ports/IntakePrompts.port.js';
import {
  registerIntakeStore,
  resetIntakeStore,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import {
  prepareIntakeRun,
  workItemDigest,
} from '../../../src/change-requests/core/cr-intake/run.js';
import {
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { FileIntakePrompts } from '../../../src/change-requests/infrastructure/agents/cr-intake/FileIntakePrompts.js';
import { PromptResolver } from '../../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { FakeChangeRequestGateway } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import {
  registerWorkItemChangeRequests,
  resetWorkItemChangeRequests,
  type WorkItemChangeRequests,
} from '../../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import {
  registerWorkItemReader,
  resetWorkItemReader,
  type WorkItemForIntake,
} from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { workItemOf } from '../../_helpers/cr-intake.js';
import { buildTestApp, resetAllPorts } from '../../integration/_setup.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const PROMPT_ROOT = path.join(REPO_ROOT, '_docs', 'prompts');
const BLOCK = 'high-level-design';
const BLOCK_TEXT = readFileSync(path.join(PROMPT_ROOT, '_blocks', `${BLOCK}.md`), 'utf8').trimEnd();

const MODES = ['hosted', 'headless'] as const;

function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

// ── the intake prompt, through run.ts ──────────────────────────────────────

describe('the intake system prompt run.ts assembles, on the real prompt files', () => {
  const prompts = new FileIntakePrompts(PROMPT_ROOT);
  let store: FakeIntakeStore;
  let workItem: WorkItemForIntake;

  beforeEach(() => {
    store = new FakeIntakeStore();
    registerIntakeStore(store);
    // No repository checked out: the code map's part of the prompt is not what this pins.
    registerIntakeCheckouts({
      prepare: () => Promise.resolve({ root: '/nonexistent/intake', dirs: [], files: [] }),
    } as unknown as Parameters<typeof registerIntakeCheckouts>[0]);
    registerWorkItemReader({
      detail: () => Promise.resolve(null),
      get: () => Promise.resolve(structuredClone(workItem)),
      similar: () => Promise.resolve([]),
      list: () => Promise.resolve([]),
      workAround: () => Promise.resolve({ comesAfter: [], comesBefore: [], openInProjects: [] }),
    });
    registerWorkItemChangeRequests({
      ofWorkItem: () => Promise.resolve([]),
      planOf: () => Promise.resolve(null),
    } as unknown as WorkItemChangeRequests);
    registerChangeRequestGateway(new FakeChangeRequestGateway());
    registerIntakePrompts(prompts);
  });

  afterEach(() => {
    resetIntakeStore();
    resetIntakeCheckouts();
    resetWorkItemReader();
    resetWorkItemChangeRequests();
    resetChangeRequestGateway();
    resetIntakePrompts();
  });

  async function systemOf(
    kind: IntakeKindName,
    mode: (typeof MODES)[number],
    purpose: 'shape' | 'rework' = 'shape',
  ): Promise<string> {
    workItem = workItemOf(kind, { attachments: [], functionalAreas: [] });
    const intake = await store.create({
      customerId: workItem.customerId,
      workItemId: workItem.id,
      workItemRef: workItem.displayNumber,
      kind,
      doneWhen: workItem.doneWhen,
      workItemVersion: new Date(workItem.updatedAt),
      workItemDigest: workItemDigest(workItem),
      pinned: {},
      mode: mode === 'hosted' ? 'auto_session' : 'headless',
      purpose,
      reason: purpose === 'rework' ? 'Refunds go back to the card.' : null,
      createdBy: null,
    });
    return (await prepareIntakeRun(intake, mode, null, '2026-10-11')).prompt.system;
  }

  for (const mode of MODES) {
    it(`an Epic, ${mode}: the block once, right after the Epic's section`, async () => {
      const system = await systemOf('epic', mode);
      const section = intakeKind('epic').promptSection(workItemOf('epic')).trimEnd();
      expect(occurrences(system, BLOCK_TEXT)).toBe(1);
      expect(system.endsWith(`${section}\n\n${BLOCK_TEXT}\n`)).toBe(true);
    });

    it(`an Epic rework, ${mode}: the block once, right after the rework's section`, async () => {
      const system = await systemOf('epic', mode, 'rework');
      const section = epicReworkKind.promptSection(workItemOf('epic')).trimEnd();
      expect(occurrences(system, BLOCK_TEXT)).toBe(1);
      expect(system.endsWith(`${section}\n\n${BLOCK_TEXT}\n`)).toBe(true);
    });

    for (const kind of ['request', 'bug', 'tech_debt'] as const) {
      it(`a ${kind}, ${mode}: no block, the base and its section as before`, async () => {
        const system = await systemOf(kind, mode);
        const base = await prompts.base(mode);
        const section = intakeKind(kind).promptSection(workItemOf(kind));
        expect(system).toBe(`${base.trimEnd()}\n\n${section.trimEnd()}\n`);
        expect(system).not.toContain('## The high-level design');
      });
    }
  }

  it('only the Epic and its rework declare the block', () => {
    expect(intakeKind('epic').blocks).toEqual([BLOCK]);
    expect(epicReworkKind.blocks).toEqual([BLOCK]);
    for (const kind of ['request', 'bug', 'tech_debt'] as const) {
      expect(intakeKind(kind).blocks).toEqual([]);
    }
  });
});

// ── FileIntakePrompts.block ────────────────────────────────────────────────

describe('FileIntakePrompts.block', () => {
  const prompts = new FileIntakePrompts(PROMPT_ROOT);

  it('reads `_blocks/<name>.md` under the prompt root, as it is', async () => {
    expect((await prompts.block(BLOCK)).trimEnd()).toBe(BLOCK_TEXT);
  });

  for (const name of ['', '../cr_intake', 'high-level-design.md', 'High-Level', 'a/b', 'a b']) {
    it(`refuses ${JSON.stringify(name)}: not a block name`, async () => {
      await expect(prompts.block(name)).rejects.toThrow(/is not a block name/);
    });
  }
});

// ── the architect's resolved prompt ────────────────────────────────────────

function architectContext(): AgentContext {
  const activityType = 'solution_architect';
  const worktreePath = '/nonexistent/high-level-design-block/worktree';
  return {
    correlationId: 'corr-1',
    activityType,
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 42,
    changeRequestTitle: 'Record a payment against an invoice',
    changeRequestSlug: 'record-a-payment-against-an-invoice',
    changeRequestBranch: 'feature/cr-42-record-a-payment-against-an-invoice',
    repositoryId: 'repo-1',
    repositoryName: 'ledgerly',
    worktreePath,
    crDocsDir: `${worktreePath}/_rogo/change-requests/CR-42-record-a-payment-against-an-invoice`,
    activityRole: 'designer',
    activityOutputShape: 'structured',
    structuredContract: activityTypeDefinition(activityType)?.structuredContract ?? null,
    stepKey: `default-cr-42--${activityType}/cycle-1`,
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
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

describe("the architect's resolved prompt", () => {
  beforeAll(() => {
    buildTestApp();
    registerActivityContracts();
  });
  afterAll(() => {
    resetAllPorts();
  });

  it('carries the block once', async () => {
    const text = await new PromptResolver(PROMPT_ROOT).resolve(
      'solution_architect',
      architectContext(),
    );
    expect(occurrences(text, BLOCK_TEXT)).toBe(1);
  });

  it('is the only activity that declares it; intake gets it through its port', () => {
    expect(
      ACTIVITY_TYPES.filter((def) => activityPromptBlocks(def.type).includes(`${BLOCK}.md`)).map(
        (def) => def.type,
      ),
    ).toEqual(['solution_architect']);
  });
});
