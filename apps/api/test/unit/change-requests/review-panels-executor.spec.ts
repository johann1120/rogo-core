// The executor runs a panel's member and its consolidator (_plans/review-panels.md 3.1-3.3, the
// executor's part of 3.7) — machinery a review no longer reaches (a review runs one reviewer,
// obligation-list-review-and-scoped-revision 5.2), kept dormant for a producer panel
// (`_plans/design-panel.md`) and driven here on a review type's records. On the REAL `ActivityExecutor` over a stub prisma and the
// in-memory port fakes (the pattern of review-panels-baseline.spec.ts), with the fake executor
// the integration suite runs beside it:
//
//   - a member runs the agent it is named, never the assignment, in its own folder
//     (`…--design_review_l2~m1/cycle-1`), and records and is told its seat;
//   - the consolidator runs the agent the panel was bound with, in the step's own folder, and is
//     handed each member's delivery from its record;
//   - a member and the consolidator are held to `agent`, so no family is excluded from a member;
//     the L3 family rule never stops a run — a single L3 reviewer of the producer's family and an
//     L3 panel with no member of another family both run, and their record carries the warning;
//     `same_agent` still fails the run;
//   - a member never trial-merges the base (the consolidator's run does), its attempts are counted
//     by its own step id (its look-only check copy went with review panels, 5.2);
//   - a run's delivery goes to Rogo's store and the worktree, never a commit or a push
//     (_plans/cr-lands-as-one-commit.md 1.1); a push it does make — a pending one before the step —
//     runs inside the worktree's delivery chain (a single run too: early-lint 4.10);
//   - a single run of a review carries no panel on its record (a review consolidator's disposition
//     went with the review contracts' consolidate mode, 5.2).

import type { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import { serialisedByWorktree } from '../../../src/change-requests/core/deliverables/produce.js';
import type { PanelExecution } from '../../../src/change-requests/core/domain/activity-panel.js';
import { checkIndependence } from '../../../src/change-requests/core/domain/independence.js';
import type { ExecuteActivityInput } from '../../../src/change-requests/core/domain/inputs.js';
import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import { getActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getCrFolderExport } from '../../../src/change-requests/core/ports/CrFolderExport.port.js';
import type { ActivityHost } from '../../../src/change-requests/core/structured-contract/index.js';
import { runContractActivity } from '../../../src/change-requests/infrastructure/agents/execution/contract-run.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { worktreeKey } from '../../../src/shared/core/ports/__fakes__/store.js';
import { getGitService, pushPendingRef } from '../../../src/shared/core/ports/GitService.port.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import { freezeIndependence } from '../../_helpers/independence-policy.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

vi.mock('../../../src/change-requests/core/domain/independence.js', async (original) => {
  const actual =
    await original<typeof import('../../../src/change-requests/core/domain/independence.js')>();
  return { ...actual, checkIndependence: vi.fn(actual.checkIndependence) };
});

// What the run logged at warn, and how deep in a worktree's delivery chain the code is.
const observed = vi.hoisted(() => ({
  warnings: [] as { fields: unknown; message: unknown }[],
  chainDepth: 0,
}));

// Every logger warns into `observed.warnings`; everything else is the real logger's.
vi.mock('../../../src/logger.js', async (original) => {
  const actual = await original<typeof import('../../../src/logger.js')>();
  return {
    ...actual,
    getLogger: () =>
      new Proxy(actual.getLogger(), {
        get: (target, property, receiver) =>
          property === 'warn'
            ? (fields: unknown, message?: unknown) => {
                observed.warnings.push({ fields, message });
              }
            : (Reflect.get(target, property, receiver) as unknown),
      }),
  };
});

// The executor's own use of the delivery chain, counted: `deliverStepFiles` keeps its internal
// one (a module's own calls are not the mock's).
vi.mock('../../../src/change-requests/core/deliverables/produce.js', async (original) => {
  const actual =
    await original<typeof import('../../../src/change-requests/core/deliverables/produce.js')>();
  return {
    ...actual,
    serialisedByWorktree: vi.fn(<T>(worktreePath: string, work: () => Promise<T>) =>
      actual.serialisedByWorktree(worktreePath, async () => {
        observed.chainDepth += 1;
        try {
          return await work();
        } finally {
          observed.chainDepth -= 1;
        }
      }),
    ),
  };
});

type Json = Record<string, unknown>;

const CREATED = new Date('2026-01-01T00:00:00.000Z');
const STEP = 'default-cr-3';

// Seeded agents (prisma/seed-agents.ts).
// The seed now holds one Anthropic headless agent (Opus ⇄ Sol, operator directive 2026-10-19), so
// the producer and the plain reviewer are test-only twins of it under their own ids: three distinct
// Anthropic agents, as the independence cases need, with the seeded agent's fields.
const SONNET = '00000000-0000-4000-8000-0000000000f1'; // anthropic, Sol link — the producer (twin)
const REVIEWER = '00000000-0000-4000-8000-0000000000f2'; // anthropic, no fallback link (twin)
const OPUS = '00000000-0000-4000-8000-000000000048'; // anthropic, Sol link
const SOL = '00000000-0000-4000-8000-000000000049'; // openai, Opus link
const TWIN_OF: ReadonlyMap<string, string> = new Map([
  [SONNET, OPUS],
  [REVIEWER, OPUS],
]);

function seededAgent(id: string): Agent {
  const found = SEED_AGENTS.find((s) => s.id === (TWIN_OF.get(id) ?? id));
  if (found === undefined) throw new Error(`no seeded agent ${id}`);
  // The reviewer runs on its own family alone, as the headless Claude reviewer it stands in for did:
  // a Sol link would let a `family` demand steer it off Anthropic instead of warning.
  const seed = { ...found, id, ...(id === REVIEWER && { subscriptionFallbacks: [] }) };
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

// What the agent was handed, what it does while it runs, and what it delivers.
const seen: {
  contexts: AgentContext[];
  during: ((context: AgentContext) => Promise<void>) | null;
  output: AgentResult['outputData'];
} = { contexts: [], during: null, output: null };

const APPROVED: AgentResult['outputData'] = { shape: 'auto_approved', summary: 's', reason: 'r' };

class Seeing extends BaseAgent {
  protected async doExecute(context: AgentContext): Promise<AgentResult> {
    seen.contexts.push(context);
    await seen.during?.(context);
    return { status: 'success', outputData: seen.output ?? APPROVED, artifacts: [] };
  }
}

interface Stub {
  // The rows the executor opened records with.
  opened: Json[];
  // Every record update, by record id.
  updates: { id: string; data: Json }[];
  // What a consolidator's `findMany({where: {id: {in}}})` finds.
  memberRows: Json[];
  // What any other `findMany` finds: the step's earlier records (attempt facts).
  earlier: Json[];
  // The producer's latest record (the store's `find` with `limit: 1`).
  producer: Json | null;
  // What a record's `findUnique` reads as its outputData: the engine's draft, where a run that
  // drives the engine keeps one.
  draftOf?: (recordId: string) => Json | null;
}

function stub(over: Partial<Stub> = {}): Stub {
  return { opened: [], updates: [], memberRows: [], earlier: [], producer: null, ...over };
}

function stubPrisma(s: Stub): PrismaClient {
  // Like Prisma, an insert answers with the row it wrote.
  const opened = (data: Json & { id: string }) => {
    s.opened.push(data);
    return Promise.resolve({ id: data.id, attemptNumber: 1, inputData: data['inputData'] });
  };
  return {
    activityRecord: {
      create: (args: { data: Json & { id: string } }) => opened(args.data),
      upsert: (args: { create: Json & { id: string } }) => opened(args.create),
      update: (args: { where: { id: string }; data: Json }) => {
        s.updates.push({ id: args.where.id, data: args.data });
        return Promise.resolve({ id: args.where.id, attemptNumber: 1 });
      },
      findUnique: (args: { where: { id: string } }) =>
        Promise.resolve({ outputData: s.draftOf?.(args.where.id) ?? null }),
      findMany: (args: { where?: { id?: { in?: string[] } }; take?: number }) => {
        if (args.take === 1) return Promise.resolve(s.producer === null ? [] : [s.producer]);
        const ids = args.where?.id?.in;
        return Promise.resolve(
          ids === undefined ? s.earlier : s.memberRows.filter((r) => ids.includes(String(r['id']))),
        );
      },
    },
  } as unknown as PrismaClient;
}

// A producer record naming who ran, as `producerFromRecord` reads it.
function producerRecord(agentId: string, family: string): Json {
  return {
    inputData: {
      execution: { agentId, mode: 'headless', harness: 'claude_code', family, link: 0 },
    },
  };
}

// A member's sealed record, as the consolidator's run reads it.
function memberRow(id: string, key: string, agentId: string, ranOnFamily: string): Json {
  return {
    id,
    agentId,
    inputData: {
      stepKey: `${STEP}--design_review_l2~${key}/cycle-1`,
      execution: { agentId, mode: 'headless', harness: 'codex', family: ranOnFamily, link: 1 },
      panel: { role: 'member', key },
    },
    outputData: { decision: 'approved', structuredVerdict: { verdict: 'approve', key } },
  };
}

const M1_RECORD = 'b0000000-0000-4000-8000-0000000000b1';
const M2_RECORD = 'b0000000-0000-4000-8000-0000000000b2';

function consolidator(
  agentId: string,
  level: 1 | 2 | 3,
  recordIds: string[] = [M1_RECORD, M2_RECORD],
): PanelExecution {
  return {
    role: 'consolidator',
    agentId,
    assignmentId: 'c0000000-0000-4000-8000-0000000000c1',
    level,
    memberRecordIds: recordIds,
    panelKeys: recordIds.map((_, i) => `m${String(i + 1)}`),
  };
}

// A design panel (mvp-rework 09): the design's records as `producerRecords` reads them — the
// cycle-1 consolidator naming its members, then the revise, a consolidator with no members.
function designRecord(id: string, minutes: number, inputData: Json): Json {
  return {
    id,
    status: 'success',
    createdAt: new Date(CREATED.getTime() + minutes * 60_000),
    trigger: { trigger: 'first' },
    inputData,
  };
}

function designExecution(agentId: string): Json {
  return { agentId, mode: 'headless', family: 'anthropic' };
}

function designPanelRecords(m2Agent: string): Json[] {
  return [
    designRecord('d-m1', 1, {
      panel: { role: 'member', key: 'm1' },
      execution: designExecution(OPUS),
    }),
    designRecord('d-m2', 2, {
      panel: { role: 'member', key: 'm2' },
      execution: designExecution(m2Agent),
    }),
    designRecord('d-c1', 3, {
      panel: { role: 'consolidator', memberRecordIds: ['d-m1', 'd-m2'], keys: ['m1', 'm2'] },
      execution: designExecution(OPUS),
    }),
    designRecord('d-c2', 4, {
      panel: { role: 'consolidator', memberRecordIds: [], keys: [] },
      execution: designExecution(OPUS),
    }),
  ];
}

let harness: TestHarness;

beforeEach(() => {
  harness = buildTestApp();
  seen.contexts = [];
  seen.during = null;
  seen.output = null;
  const nullAgent = harness.store.agents.get(TEST_IDS.nullAgentId);
  if (nullAgent === undefined) throw new Error('the harness seeds the Null agent');
  for (const id of [SONNET, REVIEWER, OPUS, SOL]) {
    harness.store.agents.set(id, { ...nullAgent, ...seededAgent(id), id });
  }
  // Every review type is assigned the seeded reviewer: a panel run that ran it would have
  // resolved its assignment.
  for (const [key, assignment] of harness.store.activityAgents) {
    if (/^(design|plan|code)_review_|^cr_reviewer$/.test(assignment.activityType)) {
      harness.store.activityAgents.set(key, { ...assignment, agentId: REVIEWER });
    }
  }
  const factory = getAgentFactory() as FakeAgentFactory;
  factory.registerCreator('headless:claude_code', (config) => new Seeing(config));
  factory.registerCreator('headless:codex', (config) => new Seeing(config));
  vi.mocked(checkIndependence).mockClear();
  vi.mocked(serialisedByWorktree).mockClear();
  observed.warnings = [];
  observed.chainDepth = 0;
});

afterEach(() => {
  resetAllPorts();
});

async function aCr() {
  return createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Add health probe', requirements: '# r\n' },
    'tester',
  );
}

// One run of the real executor; a failure is kept as its message.
async function run(s: Stub, input: ExecuteActivityInput): Promise<string> {
  try {
    await executorOver(new FakeEventPublisher(harness.store), stubPrisma(s)).execute(input);
    return 'ran';
  } catch (error) {
    return errorMessage(error);
  }
}

function base(crId: string, over: Partial<ExecuteActivityInput> = {}): ExecuteActivityInput {
  return {
    correlationId: 'corr_review-panels-executor',
    activityType: 'design_review_l2',
    changeRequestId: crId,
    stepId: STEP,
    cycle: 1,
    ...over,
  };
}

function inputDataOf(s: Stub): Json {
  return (s.opened.at(0)?.['inputData'] ?? {}) as Json;
}

// The `inputData.independence` the run wrote on its record, if any.
function independenceWritten(s: Stub): unknown {
  const write = s.updates.find(
    (u) => (u.data['inputData'] as Json | undefined)?.['independence'] !== undefined,
  );
  return (write?.data['inputData'] as Json | undefined)?.['independence'];
}

// The warn lines logged with this message.
function warned(message: string): Json[] {
  return observed.warnings.filter((w) => w.message === message).map((w) => w.fields as Json);
}

function eventData(type: string): Json[] {
  return harness.store.publishedEvents
    .filter((e: WorkflowEvent) => e.type === type)
    .map((e: WorkflowEvent) => e.data);
}

// develop moves on origin and conflicts with the CR, as the merge check would find it.
async function conflictingCr(): Promise<string> {
  const cr = await aCr();
  if (cr.worktreePath === null) throw new Error('no worktree');
  const git = getGitService() as FakeGitService;
  await git.writeFile(cr.worktreePath, 'src/picker.ts', 'export const picker = 1;\n');
  const { sha } = await git.commitAll(cr.worktreePath, 'the first commit');
  const tip = git.landOnOrigin(TEST_IDS.repositoryId, 'develop', 'fix(web): the picker');
  git.conflicted = [
    {
      path: 'src/picker.ts',
      kind: 'content',
      oursPath: null,
      theirsPath: null,
      base: 'export const picker = 0;\n',
      ours: 'export const picker = 1;\n',
      theirs: 'export const picker = 2;\n',
      marked: `<<<<<<< ${String(sha)}\n1\n=======\n2\n>>>>>>> ${tip}\n`,
    },
  ];
  return cr.id;
}

// An earlier record of the step, as the attempt facts read it.
function earlier(id: string, stepKey: string): Json {
  return { id, status: 'success', startedAt: CREATED, errorMessage: null, inputData: { stepKey } };
}

describe('a member run (3.2)', () => {
  it('runs the agent it is named in its own folder, and records and is told its seat', async () => {
    const cr = await aCr();
    const s = stub();
    harness.store.publishedEvents.length = 0;
    // A structured delivery, so it has step files to deliver.
    seen.output = {
      shape: 'structured',
      summary: 'approve',
      contractId: 'design_review@1',
      payload: { verdict: 'approve' },
      documents: [],
    };
    const outcome = await run(
      s,
      base(cr.id, { panel: { role: 'member', key: 'm1', agentId: SOL } }),
    );

    expect(outcome).toBe('ran');
    const opened = s.opened.at(0);
    // The named agent, not the assignment's reviewer.
    expect(opened?.['agentId']).toBe(SOL);
    expect(inputDataOf(s)).toMatchObject({
      stepKey: `${STEP}--design_review_l2~m1/cycle-1`,
      panel: { role: 'member', key: 'm1' },
      // What ran: the named agent's harness and model, on its main link.
      execution: {
        agentId: SOL,
        mode: 'headless',
        harness: 'codex',
        model: 'gpt-6.3-astra',
        effort: 'medium',
        family: 'openai',
        link: 0,
      },
    });
    const context = seen.contexts.at(0);
    expect(context?.stepKey).toBe(`${STEP}--design_review_l2~m1/cycle-1`);
    expect(context?.panel).toEqual({ role: 'member', key: 'm1' });
    // Its step files are delivered under its own folder — in the store and written into the
    // worktree — nothing under the step's, and nothing of the CR folder committed.
    const own = `/steps/${STEP}--design_review_l2~m1/cycle-1/`;
    expect(storedPaths(cr.id).some((p) => p.includes(own))).toBe(true);
    expect([...(worktreeOf(cr.id)?.files.keys() ?? [])].some((p) => p.includes(own))).toBe(true);
    expect(storedPaths(cr.id).some((p) => p.includes(`/steps/${STEP}--design_review_l2/`))).toBe(
      false,
    );
    expect(crFolderCommitted(cr.id)).toEqual([]);
    // Its events say which seat ran, and its start names its own step key and round.
    expect(eventData('cr.activity.started').at(0)).toMatchObject({
      agentId: SOL,
      stepKey: `${STEP}--design_review_l2~m1/cycle-1`,
      cycle: 1,
      panel: { role: 'member', key: 'm1' },
    });
    expect(eventData('cr.activity.completed').at(0)?.['panel']).toEqual({
      role: 'member',
      key: 'm1',
    });
  });

  it('a single run is told no seat and records none', async () => {
    const cr = await aCr();
    const s = stub();
    harness.store.publishedEvents.length = 0;
    expect(await run(s, base(cr.id))).toBe('ran');
    expect(s.opened.at(0)?.['agentId']).toBe(REVIEWER);
    // The record names the harness and model that ran the step.
    expect(inputDataOf(s)['execution']).toEqual({
      agentId: REVIEWER,
      mode: 'headless',
      harness: 'claude_code',
      model: 'claude-opus-5-5',
      effort: 'medium',
      family: 'anthropic',
      link: 0,
    });
    expect(Object.keys(inputDataOf(s))).not.toContain('panel');
    expect(inputDataOf(s)['stepKey']).toBe(`${STEP}--design_review_l2/cycle-1`);
    const context = seen.contexts.at(0);
    expect(context?.panel).toBeUndefined();
    const started = eventData('cr.activity.started').at(0);
    expect(Object.keys(started ?? {})).not.toContain('panel');
    // A single run's start names its step key and round too.
    expect(started).toMatchObject({ stepKey: `${STEP}--design_review_l2/cycle-1`, cycle: 1 });
  });

  it('counts its attempts by its own step id, apart from the other members and the consolidator', async () => {
    const cr = await aCr();
    const s = stub({
      earlier: [
        earlier('e0000000-0000-4000-8000-0000000000e1', `${STEP}--design_review_l2~m1/cycle-1`),
        earlier('e0000000-0000-4000-8000-0000000000e2', `${STEP}--design_review_l2~m2/cycle-1`),
        earlier('e0000000-0000-4000-8000-0000000000e3', `${STEP}--design_review_l2/cycle-1`),
      ],
    });
    harness.store.publishedEvents.length = 0;
    const outcome = await run(
      s,
      base(cr.id, { cycle: 2, panel: { role: 'member', key: 'm1', agentId: SOL } }),
    );
    expect(outcome).toBe('ran');
    expect(eventData('cr.activity.started').at(0)).toMatchObject({
      stepKey: `${STEP}--design_review_l2~m1/cycle-2`,
      cycle: 2,
    });
    const trigger = s.updates.find((u) => u.data['trigger'] !== undefined)?.data['trigger'];
    expect(trigger).toMatchObject({
      stepId: `${STEP}--design_review_l2~m1`,
      stepKey: `${STEP}--design_review_l2~m1/cycle-2`,
      attemptOfStep: 2,
      previousRecordId: 'e0000000-0000-4000-8000-0000000000e1',
    });
  });
});

describe('a consolidator run (3.1, 3.2)', () => {
  it("runs the bound agent in the step's folder and is handed each member's delivery", async () => {
    const cr = await aCr();
    const s = stub({
      memberRows: [
        memberRow(M1_RECORD, 'm1', REVIEWER, 'anthropic'),
        // A Sol member that ran on its Opus link.
        memberRow(M2_RECORD, 'm2', SOL, 'anthropic'),
      ],
    });
    harness.store.publishedEvents.length = 0;
    const outcome = await run(s, base(cr.id, { panel: consolidator(OPUS, 2) }));

    expect(outcome).toBe('ran');
    // The bound agent, never the assignment's reviewer.
    expect(s.opened.at(0)?.['agentId']).toBe(OPUS);
    expect(inputDataOf(s)).toMatchObject({
      stepKey: `${STEP}--design_review_l2/cycle-1`,
      panel: {
        role: 'consolidator',
        keys: ['m1', 'm2'],
        memberRecordIds: [M1_RECORD, M2_RECORD],
        assignmentId: 'c0000000-0000-4000-8000-0000000000c1',
        level: 2,
      },
    });
    const context = seen.contexts.at(0);
    expect(context?.stepKey).toBe(`${STEP}--design_review_l2/cycle-1`);
    const reviewer = harness.store.agents.get(REVIEWER);
    const sol = harness.store.agents.get(SOL);
    expect(context?.panel).toEqual({
      role: 'consolidator',
      members: [
        {
          key: 'm1',
          agentId: REVIEWER,
          agentName: reviewer?.name,
          family: 'anthropic',
          ranOnFamily: 'anthropic',
          recordId: M1_RECORD,
          stepKey: `${STEP}--design_review_l2~m1/cycle-1`,
          outputData: {
            decision: 'approved',
            structuredVerdict: { verdict: 'approve', key: 'm1' },
          },
        },
        {
          key: 'm2',
          agentId: SOL,
          agentName: sol?.name,
          family: 'openai',
          ranOnFamily: 'anthropic',
          recordId: M2_RECORD,
          stepKey: `${STEP}--design_review_l2~m2/cycle-1`,
          outputData: {
            decision: 'approved',
            structuredVerdict: { verdict: 'approve', key: 'm2' },
          },
        },
      ],
    });
    expect(eventData('cr.activity.started').at(0)).toMatchObject({
      agentId: OPUS,
      stepKey: `${STEP}--design_review_l2/cycle-1`,
      cycle: 1,
      panel: { role: 'consolidator' },
    });
  });

  it('fails the run when a member record is missing', async () => {
    const cr = await aCr();
    const s = stub({ memberRows: [memberRow(M1_RECORD, 'm1', REVIEWER, 'anthropic')] });
    const outcome = await run(s, base(cr.id, { panel: consolidator(OPUS, 2) }));
    expect(outcome).toBe(`panel: member m2's record ${M2_RECORD} not found`);
    expect(s.updates.some((u) => u.data['status'] === 'failed')).toBe(true);
    expect(seen.contexts).toEqual([]);
  });
});

describe('independence (3.3)', () => {
  const L3 = { producerActivityType: 'solution_architect' } as const;
  // The rule as it stood before it was a setting: these cases run under `family`, or `agent` where
  // they say so, at every level the run may read.
  const FAMILY = { 1: 'family', 2: 'family', 3: 'family' } as const;
  const AGENT = { 1: 'agent', 2: 'agent', 3: 'agent' } as const;

  it('a member at L3 under a producer of its own family runs, held to `agent`, nothing excluded', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const s = stub({ producer: producerRecord(SONNET, 'anthropic') });
    const outcome = await run(
      s,
      base(cr.id, {
        activityType: 'design_review_l3',
        independence: L3,
        // Opus has a Sol link: a `family` demand would have steered it off its own family.
        panel: { role: 'member', key: 'm1', agentId: OPUS },
      }),
    );
    expect(outcome).toBe('ran');
    expect(vi.mocked(checkIndependence).mock.calls.map(([requirement]) => requirement)).toEqual([
      'agent',
    ]);
    expect(seen.contexts.at(0)?.excludeFamilies).toBeUndefined();
    expect(independenceWritten(s)).toBeUndefined();
  });

  it('an L3 panel whose members are all the producer’s family runs, and its record carries the warning', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const s = stub({
      producer: producerRecord(SONNET, 'anthropic'),
      memberRows: [
        memberRow(M1_RECORD, 'm1', REVIEWER, 'anthropic'),
        memberRow(M2_RECORD, 'm2', OPUS, 'anthropic'),
      ],
    });
    const outcome = await run(
      s,
      base(cr.id, {
        activityType: 'design_review_l3',
        independence: L3,
        panel: consolidator(OPUS, 3),
      }),
    );
    expect(outcome).toBe('ran');
    expect(independenceWritten(s)).toEqual({
      requirement: 'family',
      verdict: 'same_family',
      producer: { agentId: SONNET, family: 'anthropic' },
    });
    // Merged onto what the record holds: its seat and execution stay.
    const written = s.updates.find((u) => u.data['inputData'] !== undefined)?.data['inputData'];
    expect(written).toMatchObject({
      panel: { role: 'consolidator', level: 3 },
      execution: { agentId: OPUS },
    });
    // Every seat held to `agent` against the producer, no family excluded from the consolidator.
    expect(seen.contexts.at(0)?.excludeFamilies).toBeUndefined();
    // And said in the log, naming the consolidator's run and the producer.
    const record = s.opened.at(0)?.['id'];
    expect(warned('executor.independence.same_family')).toEqual([
      {
        activityRecordId: record,
        requirement: 'family',
        verdict: 'same_family',
        validator: expect.objectContaining({ agentId: OPUS, family: 'anthropic' }) as unknown,
        producer: { agentId: SONNET, family: 'anthropic' },
      },
    ]);
  });

  it('an L3 panel with a member of another family runs with no warning', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const s = stub({
      producer: producerRecord(SONNET, 'anthropic'),
      memberRows: [
        memberRow(M1_RECORD, 'm1', REVIEWER, 'anthropic'),
        memberRow(M2_RECORD, 'm2', SOL, 'anthropic'),
      ],
    });
    const outcome = await run(
      s,
      base(cr.id, {
        activityType: 'design_review_l3',
        independence: L3,
        panel: consolidator(OPUS, 3),
      }),
    );
    expect(outcome).toBe('ran');
    expect(independenceWritten(s)).toBeUndefined();
  });

  it('a single L3 reviewer of the producer’s family runs, and its record carries the warning', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const s = stub({ producer: producerRecord(SONNET, 'anthropic') });
    const outcome = await run(
      s,
      base(cr.id, { activityType: 'design_review_l3', independence: L3 }),
    );
    expect(outcome).toBe('ran');
    expect(s.opened.at(0)?.['agentId']).toBe(REVIEWER);
    expect(independenceWritten(s)).toEqual({
      requirement: 'family',
      verdict: 'same_family',
      producer: { agentId: SONNET, family: 'anthropic' },
    });
    expect(s.updates.some((u) => u.data['status'] === 'failed')).toBe(false);
    expect(warned('executor.independence.same_family')).toEqual([
      {
        activityRecordId: s.opened.at(0)?.['id'],
        requirement: 'family',
        verdict: 'same_family',
        validator: expect.objectContaining({ agentId: REVIEWER, family: 'anthropic' }) as unknown,
        producer: { agentId: SONNET, family: 'anthropic' },
      },
    ]);
  });

  it('an L3 reviewer of another family logs no family warning', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const s = stub({ producer: producerRecord(SOL, 'openai') });
    const outcome = await run(
      s,
      base(cr.id, { activityType: 'design_review_l3', independence: L3 }),
    );
    expect(outcome).toBe('ran');
    expect(independenceWritten(s)).toBeUndefined();
    expect(warned('executor.independence.same_family')).toEqual([]);
  });

  it('`unknown_family` still fails a single L3 reviewer', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const reviewer = harness.store.agents.get(REVIEWER);
    if (reviewer === undefined) throw new Error('seeded above');
    // The assigned reviewer declares no family: the L3 rule cannot be judged.
    harness.store.agents.set(REVIEWER, { ...reviewer, family: null });
    const s = stub({ producer: producerRecord(SONNET, 'anthropic') });
    const outcome = await run(
      s,
      base(cr.id, { activityType: 'design_review_l3', independence: L3 }),
    );
    expect(outcome).toContain("Independence (family) not satisfied for 'design_review_l3'");
    expect(outcome).toContain('model family is not declared on one or both agents');
    expect(outcome).not.toContain('panel:');
    expect(s.updates.some((u) => u.data['status'] === 'failed')).toBe(true);
    expect(seen.contexts).toEqual([]);
    // A failure, not the family warning.
    expect(independenceWritten(s)).toBeUndefined();
    expect(warned('executor.independence.same_family')).toEqual([]);
  });

  it('`same_agent` still fails a single run', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, AGENT);
    const s = stub({ producer: producerRecord(REVIEWER, 'anthropic') });
    const outcome = await run(
      s,
      base(cr.id, {
        independence: { producerActivityType: 'solution_architect' },
      }),
    );
    expect(outcome).toContain("Independence (agent) not satisfied for 'design_review_l2'");
    expect(outcome).toContain('the same agent row cannot review its own work');
    expect(s.updates.some((u) => u.data['status'] === 'failed')).toBe(true);
    expect(seen.contexts).toEqual([]);
  });

  it('a single L2 reviewer that sat on the design panel in cycle 1 fails `same_agent` (09)', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, AGENT);
    // The design that ran last is the revise (OPUS, no members); the reviewer was its m2.
    const s = stub({
      producer: producerRecord(OPUS, 'anthropic'),
      earlier: designPanelRecords(REVIEWER),
    });
    const outcome = await run(
      s,
      base(cr.id, {
        independence: { producerActivityType: 'solution_architect' },
      }),
    );
    expect(outcome).toContain("Independence (agent) not satisfied for 'design_review_l2'");
    expect(outcome).toContain('sat on the solution_architect panel as m2');
    expect(seen.contexts).toEqual([]);
  });

  it('a single L2 reviewer no panel seat names runs (09)', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, AGENT);
    const s = stub({
      producer: producerRecord(OPUS, 'anthropic'),
      earlier: designPanelRecords(SOL),
    });
    await run(
      s,
      base(cr.id, {
        independence: { producerActivityType: 'solution_architect' },
      }),
    );
    expect(seen.contexts).toHaveLength(1);
  });

  it('`same_agent` fails a member that is the producer, at L3 as at L2', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const s = stub({ producer: producerRecord(SONNET, 'anthropic') });
    const outcome = await run(
      s,
      base(cr.id, {
        activityType: 'design_review_l3',
        independence: L3,
        panel: { role: 'member', key: 'm2', agentId: SONNET },
      }),
    );
    expect(outcome).toContain("Independence (agent) not satisfied for 'design_review_l3'");
    expect(outcome).toContain('the same agent row cannot review its own work');
    expect(s.updates.some((u) => u.data['status'] === 'failed')).toBe(true);
  });

  it('`unknown_family` still fails an L3 panel whose members declare no family', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const reviewer = harness.store.agents.get(REVIEWER);
    if (reviewer === undefined) throw new Error('seeded above');
    const NO_FAMILY_1 = 'd0000000-0000-4000-8000-0000000000d1';
    const NO_FAMILY_2 = 'd0000000-0000-4000-8000-0000000000d2';
    for (const id of [NO_FAMILY_1, NO_FAMILY_2]) {
      harness.store.agents.set(id, { ...reviewer, id, family: null });
    }
    const s = stub({
      producer: producerRecord(SONNET, 'anthropic'),
      memberRows: [
        memberRow(M1_RECORD, 'm1', NO_FAMILY_1, 'anthropic'),
        memberRow(M2_RECORD, 'm2', NO_FAMILY_2, 'anthropic'),
      ],
    });
    const outcome = await run(
      s,
      base(cr.id, {
        activityType: 'design_review_l3',
        independence: L3,
        panel: consolidator(OPUS, 3),
      }),
    );
    expect(outcome).toContain("Independence (family) not satisfied for 'design_review_l3': panel:");
    // Named by a member with no family, not the consolidator (whose family is declared).
    expect(outcome).toContain(
      "model family is not declared on one or both agents (validator 'unset', producer 'anthropic')",
    );
    expect(s.updates.some((u) => u.data['status'] === 'failed')).toBe(true);
  });

  it('`same_agent` fails the consolidator of a panel with the producer on it', async () => {
    const cr = await aCr();
    await freezeIndependence(cr.id, FAMILY);
    const sonnet = harness.store.agents.get(SONNET);
    const s = stub({
      producer: producerRecord(SONNET, 'anthropic'),
      memberRows: [
        memberRow(M1_RECORD, 'm1', SOL, 'openai'),
        memberRow(M2_RECORD, 'm2', SONNET, 'anthropic'),
      ],
    });
    const outcome = await run(
      s,
      base(cr.id, {
        activityType: 'design_review_l3',
        independence: L3,
        panel: consolidator(OPUS, 3),
      }),
    );
    expect(outcome).toContain("Independence (agent) not satisfied for 'design_review_l3': panel:");
    expect(outcome).toContain(`validator '${String(sonnet?.name)}'`);
    expect(s.updates.some((u) => u.data['status'] === 'failed')).toBe(true);
    expect(independenceWritten(s)).toBeUndefined();
  });
});

describe('a member has no side effects beyond its own (3.7)', () => {
  it('a member never trial-merges the base; the consolidator’s run does', async () => {
    const crId = await conflictingCr();
    const member = await run(
      stub(),
      base(crId, {
        activityType: 'cr_reviewer',
        panel: { role: 'member', key: 'm1', agentId: SOL },
      }),
    );
    expect(member).toBe('ran');
    const consolidated = await run(
      stub({
        memberRows: [
          memberRow(M1_RECORD, 'm1', SOL, 'openai'),
          memberRow(M2_RECORD, 'm2', REVIEWER, 'anthropic'),
        ],
      }),
      base(crId, { activityType: 'cr_reviewer', panel: consolidator(OPUS, 2) }),
    );
    expect(consolidated).toContain('Merge conflict with develop in src/picker.ts');
  });
});

// Each push, and whether it ran inside the worktree's delivery chain.
function watchPushes(): boolean[] {
  const inChain: boolean[] = [];
  const git = getGitService();
  const push = git.pushBranch.bind(git);
  vi.spyOn(git, 'pushBranch').mockImplementation((...args) => {
    inChain.push(observed.chainDepth > 0);
    return push(...args);
  });
  return inChain;
}

// The paths Rogo's store holds a document revision of for this change request.
function storedPaths(crId: string): string[] {
  return [...harness.store.producedDocumentRevisions.values()]
    .filter((row) => row.changeRequestId === crId)
    .map((row) => row.path);
}

function worktreeOf(crId: string) {
  return harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, crId));
}

// Every committed path under the CR folder: none, ever (cr-lands-as-one-commit 1.3).
function crFolderCommitted(crId: string): string[] {
  return [...(worktreeOf(crId)?.committedPaths ?? [])].filter((p) =>
    p.startsWith('_rogo/change-requests/'),
  );
}

// A push left pending on the CR's branch (push-failure-and-redo-recovery Phase 3): the next run
// pushes it before its step, inside the chain.
async function leavePending(crId: string): Promise<void> {
  const branch = harness.store.changeRequests.get(crId)?.featureBranchName;
  if (branch === null || branch === undefined) throw new Error('no branch');
  const head = worktreeOf(crId)?.headSha;
  if (head === null || head === undefined) throw new Error('no worktree head');
  await getGitService().keepRef(TEST_IDS.repositoryId, pushPendingRef(branch), head);
}

// A promise a test opens by hand: `open()` resolves it.
function gateOf(): { promise: Promise<true>; open: () => void } {
  const opener: { open: () => void } = { open: notYet };
  const promise = new Promise<true>((resolve) => {
    opener.open = () => {
      resolve(true);
    };
  });
  return {
    promise,
    open: () => {
      opener.open();
    },
  };
}

function notYet(): void {
  // The promise's executor replaces it before anyone can call it.
}

describe('every push runs in the worktree’s delivery chain (3.7; early-lint-and-lint-limits 4.10)', () => {
  // A structured delivery: step files to deliver, into the store and the worktree — no commit, so
  // no push of its own (_plans/cr-lands-as-one-commit.md 1.1).
  const DELIVERED: AgentResult['outputData'] = {
    shape: 'structured',
    summary: 'approve',
    contractId: 'design_review@1',
    payload: { verdict: 'approve' },
    documents: [],
  };

  it('a single run’s, a member’s and the consolidator’s push all run inside it', async () => {
    const cr = await aCr();
    if (cr.worktreePath === null) throw new Error('no worktree');
    seen.output = DELIVERED;
    const pushes = watchPushes();

    // A push left pending is sent before the step, inside the chain — a single run's too, since
    // the base run delivers beside the design steps. The delivery itself pushes nothing more.
    await leavePending(cr.id);
    expect(await run(stub(), base(cr.id, { cycle: 2 }))).toBe('ran');
    expect(pushes).toEqual([true]);
    expect(vi.mocked(serialisedByWorktree)).toHaveBeenCalledWith(
      cr.worktreePath,
      expect.any(Function),
    );

    await leavePending(cr.id);
    expect(
      await run(stub(), base(cr.id, { panel: { role: 'member', key: 'm1', agentId: SOL } })),
    ).toBe('ran');
    expect(pushes).toEqual([true, true]);

    const consolidated = await run(
      stub({
        memberRows: [
          memberRow(M1_RECORD, 'm1', SOL, 'openai'),
          memberRow(M2_RECORD, 'm2', REVIEWER, 'anthropic'),
        ],
      }),
      base(cr.id, { panel: consolidator(OPUS, 2) }),
    );
    expect(consolidated).toBe('ran');
    // Nothing pending, nothing committed: the consolidator's delivery pushes nothing.
    expect(pushes).toEqual([true, true]);
    expect(crFolderCommitted(cr.id)).toEqual([]);
    // Every call the executor made named this CR's worktree.
    for (const [path] of vi.mocked(serialisedByWorktree).mock.calls)
      expect(path).toBe(cr.worktreePath);
  });

  it('a delivery and another run’s push on one worktree never overlap', async () => {
    const cr = await aCr();
    if (cr.worktreePath === null) throw new Error('no worktree');
    seen.output = DELIVERED;
    await leavePending(cr.id);
    // The push holds the chain until released; the other run's delivery must wait behind it.
    const order: string[] = [];
    const { promise: held, open: release } = gateOf();
    const git = getGitService();
    const push = git.pushBranch.bind(git);
    let first = true;
    vi.spyOn(git, 'pushBranch').mockImplementation(async (...args) => {
      const mine = first;
      first = false;
      order.push(mine ? 'push-1:start' : 'push-2:start');
      if (mine) await held;
      order.push(mine ? 'push-1:end' : 'push-2:end');
      return push(...args);
    });
    const folder = getCrFolderExport();
    const delivery = folder.delivery.bind(folder);
    vi.spyOn(folder, 'delivery').mockImplementation(async (input) => {
      order.push('delivery');
      return delivery(input);
    });

    const one = run(stub(), base(cr.id, { cycle: 2 }));
    // Let the first run reach its push and hold the chain there.
    await vi.waitFor(() => {
      expect(order).toContain('push-1:start');
    });
    const two = run(stub(), base(cr.id, { cycle: 3 }));
    // While the push is held, neither run's delivery happens.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual(['push-1:start']);
    release();
    expect(await one).toBe('ran');
    expect(await two).toBe('ran');
    // One push — the pending one, sent once — then the two deliveries, neither pushing.
    expect(order).toEqual(['push-1:start', 'push-1:end', 'delivery', 'delivery']);
  });

  it('a panel run’s delivery commits nothing and pushes nothing', async () => {
    const cr = await aCr();
    seen.output = DELIVERED;
    const pushes = watchPushes();
    const commit = vi.spyOn(getGitService(), 'commitAll');
    const member = base(cr.id, { panel: { role: 'member', key: 'm1', agentId: SOL } });
    expect(await run(stub(), member)).toBe('ran');
    expect(await run(stub(), member)).toBe('ran');
    expect(commit).not.toHaveBeenCalled();
    expect(pushes).toEqual([]);
    expect(storedPaths(cr.id).some((p) => p.includes(`--design_review_l2~m1/cycle-1/`))).toBe(true);
    expect(crFolderCommitted(cr.id)).toEqual([]);
  });
});

// ── A consolidator's disposition, on the real executor (3.5) ─────────────────

// The design review the members delivered: m1 rejects on one must-fix, m2 approves.
const VERDICT_BASE = {
  revisionId: 1,
  conditions: [],
  mustAnswer: [],
  documentConformance: [],
  upstreamConformance: [],
};
const M1_VERDICT = {
  ...VERDICT_BASE,
  verdict: 'revise',
  comments: [
    {
      id: 'c1',
      doc: 'design/design.md',
      sectionId: 'retries',
      comment: ['The retry loop never ends.'],
      kind: 'must_fix',
    },
  ],
};
const M2_VERDICT = { ...VERDICT_BASE, verdict: 'approve', comments: [] };

function deliveredRow(id: string, key: string, agentId: string, verdict: Json): Json {
  return {
    id,
    agentId,
    inputData: {
      stepKey: `${STEP}--design_review_l2~${key}/cycle-1`,
      execution: { agentId, mode: 'headless', harness: 'claude_code', family: null, link: 0 },
      panel: { role: 'member', key },
    },
    outputData: {
      shape: 'structured',
      contractId: 'design_review@1',
      decision: verdict['verdict'] === 'revise' ? 'rejected' : 'approved',
      structuredVerdict: verdict,
    },
  };
}

const CONSOLIDATOR_RECORD = 'b0000000-0000-4000-8000-0000000000c0';

// What a host SDK hands the submit handler: the call with every key its tool does not advertise
// stripped, as review-panels-consolidator.spec.ts calls it.
const TOOL_CTX: SessionToolContext = {
  callId: 'call-1',
  emitEvent: () => {
    /* no viewer */
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner on a headless run')),
};

async function callAsHost(tool: SessionToolDefinition, call: Json): Promise<string> {
  try {
    await tool.handler(z.object(tool.inputSchema).parse(call), TOOL_CTX);
    return 'accepted';
  } catch (error) {
    return errorMessage(error);
  }
}

// A headless-like host: makes the given submit calls in one session, in order, and keeps what
// each was answered.
function scriptedHost(calls: readonly Json[], answers: string[]): ActivityHost {
  return {
    async obtainSubmission({ session, spec }) {
      const tool = session.sessionTools.tools.find((t) => t.name === spec.contract.submitTool);
      if (tool === undefined) throw new Error('no submit tool');
      for (const call of calls) answers.push(await callAsHost(tool, call));
      return { payload: session.state.submitted(), degraded: false };
    },
  };
}

// An agent that runs its contract through the one engine (`runContractActivity`, as every
// structured agent does) and, as its model, makes the given submit calls in one session.
class Consolidating extends BaseAgent {
  constructor(
    config: AgentConfig,
    private readonly host: ActivityHost,
  ) {
    super(config);
  }

  protected async doExecute(context: AgentContext): Promise<AgentResult> {
    seen.contexts.push(context);
    const outcome = await runContractActivity(context, this.host, this.config.id);
    if (!outcome.delivered) throw new Error(outcome.message);
    return { status: 'success', outputData: outcome.output, artifacts: outcome.artifacts };
  }
}

// A consolidator's disposition on its record (3.5) went with the review contracts' consolidate
// mode (obligation-list-review-and-scoped-revision 5.2): a review consolidator has nothing to
// merge by. What stays is that a single run carries no panel.
describe('a review run’s record (3.5)', () => {
  let cr: Awaited<ReturnType<typeof aCr>>;
  let s: Stub;

  beforeEach(async () => {
    // The review as the catalog has it: a reviewer on `design_review@1`.
    const activity = harness.store.activities.get('design_review_l2');
    if (activity === undefined) throw new Error('the harness seeds design_review_l2');
    harness.store.activities.set('design_review_l2', {
      ...activity,
      role: 'reviewer',
      outputShape: 'structured',
      structuredContract: 'design_review@1',
    });
    cr = await aCr();
    // The engine keeps its draft on the record (through the persister): the record the stub
    // prisma opens, mirrored where the persister reads and writes it.
    harness.store.activityRecords.set(CONSOLIDATOR_RECORD, {
      id: CONSOLIDATOR_RECORD,
      changeRequestId: cr.id,
      phaseId: null,
      activityType: 'design_review_l2',
      agentId: OPUS,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: 'corr_review-panels-executor',
      startedAt: CREATED,
      completedAt: null,
      createdAt: CREATED,
      updatedAt: CREATED,
    });
    s = stub({
      memberRows: [
        deliveredRow(M1_RECORD, 'm1', REVIEWER, M1_VERDICT),
        deliveredRow(M2_RECORD, 'm2', SOL, M2_VERDICT),
      ],
      draftOf: (id) => harness.store.activityRecords.get(id)?.outputData ?? null,
    });
  });

  // The `closeRecord` write: the agent's result on the record.
  function closed(): Json {
    const update = s.updates.find((u) => u.data['status'] === 'success');
    if (update === undefined) throw new Error('the record was never closed with a success');
    return update.data;
  }

  it('a single run of the same review carries no panel on its record', async () => {
    (getAgentFactory() as FakeAgentFactory).registerCreator(
      'headless:claude_code',
      (config) => new Consolidating(config, scriptedHost([{ ...M2_VERDICT, disposition: [] }], [])),
    );
    // A single run: the assignment's reviewer, no seat.
    expect(await run(s, base(cr.id, { recordId: CONSOLIDATOR_RECORD }))).toBe('ran');
    const output = closed()['outputData'] as Json;
    expect(output['decision']).toBe('approved');
    expect(Object.keys(output)).not.toContain('panel');
  });
});

describe('the fake executor the integration suite runs does the same (3.2)', () => {
  it('a member lands in its own folder with the named agent, the consolidator gets its members', async () => {
    const cr = await aCr();
    const member = await getActivityExecutor().execute(
      base(cr.id, { panel: { role: 'member', key: 'm1', agentId: SOL } }),
    );
    const memberRecord = harness.store.activityRecords.get(member.activityRecordId);
    expect(memberRecord?.agentId).toBe(SOL);
    expect(memberRecord?.inputData).toMatchObject({
      stepKey: `${STEP}--design_review_l2~m1/cycle-1`,
      panel: { role: 'member', key: 'm1' },
    });
    expect(seen.contexts.at(0)?.panel).toEqual({ role: 'member', key: 'm1' });

    const second = await getActivityExecutor().execute(
      base(cr.id, { panel: { role: 'member', key: 'm2', agentId: OPUS } }),
    );
    const consolidated = await getActivityExecutor().execute(
      base(cr.id, {
        panel: consolidator(REVIEWER, 2, [member.activityRecordId, second.activityRecordId]),
      }),
    );
    const record = harness.store.activityRecords.get(consolidated.activityRecordId);
    expect(record?.agentId).toBe(REVIEWER);
    expect(record?.inputData).toMatchObject({
      stepKey: `${STEP}--design_review_l2/cycle-1`,
      panel: { role: 'consolidator', keys: ['m1', 'm2'] },
    });
    const panel = seen.contexts.at(2)?.panel;
    expect(panel?.role).toBe('consolidator');
    expect(
      panel?.role === 'consolidator'
        ? panel.members.map((m) => [m.key, m.agentId, m.recordId, m.stepKey])
        : null,
    ).toEqual([
      ['m1', SOL, member.activityRecordId, `${STEP}--design_review_l2~m1/cycle-1`],
      ['m2', OPUS, second.activityRecordId, `${STEP}--design_review_l2~m2/cycle-1`],
    ]);
  });
});

describe('the base run executes like every activity (early-lint-and-lint-limits 4.2, 4.8)', () => {
  const BASE_RESULT: AgentResult['outputData'] = {
    shape: 'system_result',
    summary: 'base checks passed (install, lint, typecheck)',
  };

  it('opens its own record outside runs and rounds, delivers its report and pushes nothing', async () => {
    const cr = await aCr();
    if (cr.worktreePath === null) throw new Error('no worktree');
    seen.output = BASE_RESULT;
    const pushes = watchPushes();
    const commits = vi.spyOn(getGitService(), 'commitAll');
    const s = stub();
    expect(
      await run(s, {
        correlationId: 'corr_base-verification',
        activityType: 'base_verification',
        changeRequestId: cr.id,
        stepId: 'base_verification',
      }),
    ).toBe('ran');
    // Its own record, of its own type.
    expect(s.opened).toHaveLength(1);
    expect(s.opened[0]).toMatchObject({ activityType: 'base_verification' });
    // Outside runs and rounds, like the intake: no placement written.
    expect(s.opened[0]?.['roundId'] ?? null).toBeNull();
    // Its report is delivered into the store and the worktree: no commit, so no push.
    expect(storedPaths(cr.id).some((p) => p.includes('/steps/base_verification'))).toBe(true);
    expect(commits).not.toHaveBeenCalled();
    expect(pushes).toEqual([]);
    // The record closes as the handler left it.
    expect(s.updates.some((u) => u.data['status'] === 'success')).toBe(true);
  });
});
