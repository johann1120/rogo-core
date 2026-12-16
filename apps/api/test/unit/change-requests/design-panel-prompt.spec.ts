// What a design panel's consolidator is shown (_plans/mvp-rework/09-design-panel.md, Implement 4):
// the real `PromptResolver` over the repository's `_docs/prompts` for the two design types, and
// the user message their consolidator reads.
//
//   - a consolidator with members: the single designer's prompt with its contract's lead block
//     in front (`panel-consolidate-design.md`, `panel-consolidate-detailed-design.md`), its
//     `{submitTool}` filled — the block pinned by snapshot, the ask paragraph (05) in it;
//   - the disposition worded neutrally, for the rule the mode owes (`'every'`): the members'
//     section says every item of every member, the advertised `disposition` points at it, and
//     neither speaks of verdicts or blockers alone;
//   - a consolidator revising alone (no members, design-panel row 11) is a single doer: the single
//     prompt byte for byte, no members section, no consolidation and no `disposition` field;
//   - a member is a single doer too: the single prompt and the single message; a consolidator's
//     message is the single one plus the members' outputs, right after the prior outputs (moved
//     here from review-panels-consolidator-prompt.spec.ts, _plans/review-panels.md 3.4, when no
//     review could be a panel any more).
// The single designers' prompts are pinned byte for byte elsewhere
// (`high-level-design-contract-baseline.spec.ts`); this spec pins only what a panel adds.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as z4mini from 'zod/v4-mini';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import { submitDesignSchema } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import type {
  PanelMemberDelivery,
  PanelRunContext,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  composeContractSession,
  consolidationOf,
  outputSchemaSection,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { PromptResolver } from '../../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { detailedDesignOutput } from '../../_helpers/detailed-design-record.js';
import { buildTestApp, resetAllPorts } from '../../integration/_setup.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const PROMPT_ROOT = path.join(REPO_ROOT, '_docs', 'prompts');

// ── members: real outputs, as a member record holds them ────────────────────

function delivery(
  type: string,
  key: string,
  outputData: Record<string, unknown>,
): PanelMemberDelivery {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: `Designer ${key}`,
    family: key === 'm1' ? 'anthropic' : 'openai',
    ranOnFamily: null,
    recordId: `record-${key}`,
    stepKey: `default-cr-42--${type}~${key}/cycle-1`,
    outputData,
  };
}

// A minimal design's output without a gate context: the stored payload and what a reader keys.
function highLevelOutput(): Record<string, unknown> {
  return {
    shape: 'structured',
    contractId: solutionDesignContract.id,
    payload: submitDesignSchema.parse(nullDesignPayload('minimal', ['R1', 'R2'])),
    documents: [],
  };
}

function membersOf(type: string): PanelMemberDelivery[] {
  if (type === 'solution_architect') {
    return [delivery(type, 'm1', highLevelOutput()), delivery(type, 'm2', highLevelOutput())];
  }
  return [
    delivery(
      type,
      'm1',
      detailedDesignOutput({ files: [{ path: 'src/payments/record.ts', status: 'new' }] }),
    ),
    delivery(
      type,
      'm2',
      detailedDesignOutput({
        files: [{ path: 'src/invoices/pay.ts', status: 'new' }],
        otherArtifacts: [{ kind: 'migration', name: 'add_payments' }],
      }),
    ),
  ];
}

function contextFor(
  type: string,
  panel: PanelRunContext | null,
  priorOutputs: Record<string, Record<string, unknown>> = {},
): AgentContext {
  const worktreePath = '/nonexistent/design-panel-prompt/worktree';
  return {
    correlationId: 'corr-1',
    activityType: type,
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
    structuredContract: activityTypeDefinition(type)?.structuredContract ?? null,
    stepKey: `default-cr-42--${type}/cycle-1`,
    priorOutputs,
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    ...(panel !== null && { panel }),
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

// Exactly what the MCP SDK publishes in `tools/list` for a raw shape.
function published(shape: z.ZodRawShape): { properties?: Record<string, unknown> } {
  return z4mini.toJSONSchema(z.object(shape), { target: 'draft-7', io: 'input' });
}

// The submit tool a run is handed, composed as the engine composes it.
function submitToolOf(contract: StructuredContract, panel: PanelRunContext) {
  const consolidation = consolidationOf(contract, panel);
  const session = composeContractSession({
    contract,
    activityRecordId: 'ar-1',
    worktreePath: '/work/tree',
    crDocsDir: '/work/tree/_rogo/change-requests/CR-42-x',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    priorOutputs: {},
    gateContext: {},
    persister: new FakeArtifactPersister(createInMemoryStore()),
    renderContext: { crNumber: 42, crSlug: 'x', crTitle: 'X', degraded: false, today: '' },
    ...(consolidation !== undefined && { consolidation }),
  });
  const tool = session.sessionTools.tools.find((t) => t.name === contract.submitTool);
  if (tool === undefined) throw new Error('no submit tool');
  return { tool, consolidation };
}

beforeAll(() => {
  buildTestApp();
  registerActivityContracts();
});
afterAll(() => {
  resetAllPorts();
});

// A prior output on the message, so the members' section has a neighbour to follow.
const PRIOR = { design_triage: { shape: 'structured', summary: 'The triage.' } };

const CASES = [
  {
    type: 'solution_architect',
    contract: solutionDesignContract as unknown as StructuredContract,
    block: 'panel-consolidate-design.md',
  },
  {
    type: 'detailed_design',
    contract: detailedDesignContract as unknown as StructuredContract,
    block: 'panel-consolidate-detailed-design.md',
  },
] as const;

describe.each(CASES)('the $type consolidator', ({ type, contract, block }) => {
  const withMembers = (): PanelRunContext => ({ role: 'consolidator', members: membersOf(type) });
  const alone: PanelRunContext = { role: 'consolidator', members: [] };
  const submitWire = `mcp__${contract.serverName}__${contract.submitTool}`;

  it("reads the single designer's prompt with its contract's lead block in front", async () => {
    expect(contract.consolidate?.leadBlock).toBe(block);
    const resolver = new PromptResolver(PROMPT_ROOT);
    const single = await resolver.resolve(type, contextFor(type, null));
    const consolidator = await resolver.resolve(type, contextFor(type, withMembers()));
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the repository's own prompt root.
    const lead = readFileSync(path.join(PROMPT_ROOT, '_blocks', block), 'utf8').replaceAll(
      '{submitTool}',
      submitWire,
    );
    expect(consolidator).toBe(`${lead}\n\n${single}`);
    expect(consolidator).not.toContain('{submitTool}');
    expect(single).not.toContain("You are this step's consolidator");
    // The lead block, pinned: what a panel adds to the designer's prompt.
    expect(consolidator.slice(0, consolidator.length - single.length)).toMatchSnapshot();
  });

  it('tells it to ask the person what only a person can settle, when it has the tool (05)', async () => {
    const consolidator = await new PromptResolver(PROMPT_ROOT).resolve(
      type,
      contextFor(type, withMembers()),
    );
    expect(consolidator).toContain('**Ask what only a person can settle.**');
    expect(consolidator).toContain('this run offers you `ask_person`');
    expect(consolidator).toContain('the\n  members do not run again');
  });

  it('words the disposition for the rule its mode owes: every item, no verdicts', () => {
    expect(contract.consolidate?.owes).toBe('every');
    const sections = userMessageSections(contextFor(type, withMembers()));
    const members = sections.find((s) => s.name === 'panel_members')?.text ?? '';
    const header = members.slice(0, members.indexOf('### m1'));
    expect(header).toContain('Your disposition owes an entry for every item of every member.');
    expect(header).not.toMatch(/verdict|blocker/i);
    expect(header).toMatchSnapshot();
    const schema = outputSchemaSection(contract, 'tool', { disposition: true });
    expect(schema).toContain("every item your panel rule owes, as the panel members' section");
    expect(schema).not.toContain('every blocker');
  });

  it('advertises `disposition` beside the payload when it has members to merge', () => {
    const { tool, consolidation } = submitToolOf(contract, withMembers());
    expect(consolidation?.members.map((m) => m.key)).toEqual(['m1', 'm2']);
    expect(Object.keys(published(tool.inputSchema).properties ?? {})).toContain('disposition');
  });

  it("a member reads the single designer's prompt, byte for byte", async () => {
    const resolver = new PromptResolver(PROMPT_ROOT);
    expect(await resolver.resolve(type, contextFor(type, { role: 'member', key: 'm1' }))).toBe(
      await resolver.resolve(type, contextFor(type, null)),
    );
  });

  it("carries the members' outputs right after the prior outputs, rendered by the contract", () => {
    const sections = userMessageSections(contextFor(type, withMembers(), PRIOR));
    const names = sections.map((s) => s.name);
    expect(names).toContain('prior_output');
    expect(names.indexOf('panel_members')).toBe(names.indexOf('prior_output') + 1);
    const text = sections.find((s) => s.name === 'panel_members')?.text ?? '';
    expect(
      text.startsWith("## The panel members' outputs\n\n2 panel members did this same step"),
    ).toBe(true);
    // The contract's mode renders each member, by its key.
    expect(text).toContain('### m1');
    expect(text).toContain('### m2');
  });

  it("is the single run's message plus that one section; a member's has none", () => {
    const single = userMessageSections(contextFor(type, null, PRIOR));
    const member = userMessageSections(contextFor(type, { role: 'member', key: 'm1' }, PRIOR));
    const consolidator = userMessageSections(contextFor(type, withMembers(), PRIOR));
    expect(single.map((s) => s.name)).not.toContain('panel_members');
    expect(member).toEqual(single);
    expect(consolidator.filter((s) => s.name !== 'panel_members')).toEqual(single);
  });

  describe('revising alone (no members)', () => {
    it("reads the single designer's prompt, byte for byte", async () => {
      const resolver = new PromptResolver(PROMPT_ROOT);
      expect(await resolver.resolve(type, contextFor(type, alone))).toBe(
        await resolver.resolve(type, contextFor(type, null)),
      );
    });

    it('has no members section', () => {
      expect(userMessageSections(contextFor(type, alone)).map((s) => s.name)).not.toContain(
        'panel_members',
      );
    });

    it('owes no disposition: no consolidation, no `disposition` field', () => {
      const { tool, consolidation } = submitToolOf(contract, alone);
      expect(consolidation).toBeUndefined();
      expect(Object.keys(published(tool.inputSchema).properties ?? {})).not.toContain(
        'disposition',
      );
    });
  });
});
