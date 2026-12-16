// _plans/settings-registry/step-execution-limits.md 3.1 / 3.5 — the executor
// reads the change request's frozen headless run caps where it builds the
// attempt's context. How the caps on the context become the RunParams the
// harness is handed is headless-run-caps.spec.ts's.
//
// A change request with no snapshot, and one whose snapshot predates these
// settings (CR-5's holds only the planning caps), run with the registry defaults:
// a 5-minute soft-deadline margin, 14 refused submits, 5 follow-ups per check
// and 2 upstream retries. An override recorded at start is what the run gets.
//
// The turn cap (_plans/agent-run-caps-as-settings.md 2.1, 2.5): a repository's
// `harnesses.headless.maxTurns` / `maxToolCalls` frozen at start reaches the
// context, a snapshot predating the keys reads 1000, and the attempt's
// `activity_records.caps` keeps the effective cap with the key it came from.

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import type {
  AgentContext,
  AgentResult,
  HeadlessRunCaps,
} from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  effectiveMaxTurns,
  maxTurnsSettingOf,
} from '../../../src/agent-execution/core/domain/run-caps.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import type { FrozenSettings } from '../../../src/platform/core/domain/settings/frozen.js';
import {
  ACP_MAX_UPSTREAM_RETRIES,
  HEADLESS_MAX_FOLLOW_UPS,
  HEADLESS_MAX_REJECTED_SUBMITS,
  HEADLESS_MAX_TOOL_CALLS,
  HEADLESS_MAX_TURNS,
  HEADLESS_SOFT_DEADLINE_MARGIN_MS,
} from '../../../src/platform/core/domain/settings/harnesses.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { fakeUuid } from '../../../src/shared/core/ports/__fakes__/store.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const DEFAULTS: HeadlessRunCaps = {
  softDeadlineMarginMs: 300_000,
  maxRejectedSubmits: 14,
  maxFollowUps: 5,
  maxUpstreamRetries: 2,
  softTurnCapShare: 0.9,
  claimVerifierTurnsPerClaim: 25,
  claimVerifierMsPerClaim: 180_000,
  claimVerifierAttempts: 2,
  maxContinuations: 2,
  completionIoTimeoutMs: 300_000,
  repoChecksTimeoutMs: 7_200_000,
  documentScriptsTimeoutMs: 900_000,
  maxTurns: 1000,
  maxToolCalls: 1000,
  verificationLintTimeoutMs: 3_000_000,
  verificationCommandTimeoutMs: 300_000,
  requiredVerificationTimeoutMs: 1_200_000,
  verificationReserveMs: 600_000,
};

// CR-5's snapshot: taken before the caps were settings, so it holds none of them.
const WITHOUT_THE_KEYS: FrozenSettings = { 'planning.step.maxDoesEntries': 12 };

const OVERRIDES: FrozenSettings = {
  [HEADLESS_SOFT_DEADLINE_MARGIN_MS.key]: 600_000,
  [HEADLESS_MAX_REJECTED_SUBMITS.key]: 2,
  [HEADLESS_MAX_FOLLOW_UPS.key]: 1,
  [ACP_MAX_UPSTREAM_RETRIES.key]: 4,
};

const recordRow = (id: string): { id: string; attemptNumber: number } => ({ id, attemptNumber: 1 });

// The smallest Prisma surface the executor needs to reach the agent. The row
// it creates is mirrored into the in-memory store, where the structured
// path's artifact persister keeps the run's draft; every update's data is kept
// in `updates` when a spec passes one.
function stubPrisma(harness: TestHarness, updates?: Record<string, unknown>[]): PrismaClient {
  const mirror = (data: { id: string; changeRequestId: string; activityType: string }) => {
    const now = new Date();
    harness.store.activityRecords.set(data.id, {
      id: data.id,
      changeRequestId: data.changeRequestId,
      phaseId: null,
      activityType: data.activityType,
      agentId: null,
      status: 'running',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: 'corr',
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    return Promise.resolve(recordRow(data.id));
  };
  return {
    activityRecord: {
      create: ({ data }: { data: { id: string; changeRequestId: string; activityType: string } }) =>
        mirror(data),
      upsert: ({
        create,
      }: {
        create: { id: string; changeRequestId: string; activityType: string };
      }) => mirror(create),
      update: (args: { where: { id: string }; data: Record<string, unknown> }) => {
        updates?.push(args.data);
        return Promise.resolve(recordRow(args.where.id));
      },
    },
  } as unknown as PrismaClient;
}

async function seedCr(snapshot: FrozenSettings | null, harness: TestHarness): Promise<string> {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Tighten caps',
      requirements: '# Tighten caps\n',
    },
    'tester',
  );
  if (snapshot !== null) await harness.frozenSettings.record(cr.id, snapshot);
  return cr.id;
}

// Runs the seeded solution_architect step with `agent` standing in for its
// (Null) agent; the agent stops the attempt once it has what the spec needs.
async function executeWith(
  harness: TestHarness,
  changeRequestId: string,
  agent: (ctx: AgentContext) => Promise<AgentResult>,
  deadlineAt?: number,
  updates?: Record<string, unknown>[],
): Promise<void> {
  const factory = getAgentFactory() as FakeAgentFactory;
  factory.registerCreator('null', () => ({ execute: agent }));
  factory.registerCreator('headless:claude_code', () => ({ execute: agent }));
  const executor = executorOver(
    new FakeEventPublisher(harness.store),
    stubPrisma(harness, updates),
  );
  await expect(
    executor.execute(
      {
        correlationId: `corr_${fakeUuid()}`,
        activityType: 'solution_architect',
        changeRequestId,
      },
      deadlineAt === undefined ? {} : { deadlineAt },
    ),
  ).rejects.toThrow('stop here');
}

// The context the executor hands its agent.
async function contextFor(
  harness: TestHarness,
  snapshot: FrozenSettings | null,
  deadlineAt?: number,
) {
  const id = await seedCr(snapshot, harness);
  let seen: AgentContext | undefined;
  await executeWith(
    harness,
    id,
    (ctx) => {
      seen = ctx;
      return Promise.reject(new Error('stop here'));
    },
    deadlineAt,
  );
  if (seen === undefined) throw new Error('the agent never ran');
  return seen;
}

describe('ActivityExecutor — the headless run caps on AgentContext', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a change request with no snapshot: the defaults', async () => {
    const ctx = await contextFor(harness, null);
    expect(ctx.caps).toStrictEqual(DEFAULTS);
  });

  it('a snapshot without the keys (CR-5): the defaults', async () => {
    const ctx = await contextFor(harness, WITHOUT_THE_KEYS);
    expect(ctx.caps).toStrictEqual(DEFAULTS);
  });

  it('a snapshot with overrides: the values it froze', async () => {
    const ctx = await contextFor(harness, OVERRIDES);
    expect(ctx.caps).toStrictEqual({
      ...DEFAULTS,
      softDeadlineMarginMs: 600_000,
      maxRejectedSubmits: 2,
      maxFollowUps: 1,
      maxUpstreamRetries: 4,
    });
  });

  it('a stored value the declaration no longer accepts: that cap’s default', async () => {
    const ctx = await contextFor(harness, {
      [HEADLESS_MAX_REJECTED_SUBMITS.key]: 0,
      [HEADLESS_MAX_FOLLOW_UPS.key]: 1,
    });
    expect(ctx.caps).toStrictEqual({ ...DEFAULTS, maxFollowUps: 1 });
  });

  // What the caps are measured against: the attempt's deadline, handed in by the activity
  // wrapper, reaches the agent as it was given. What the agent makes of it (the runner's
  // soft deadline) is headless-run-caps.spec.ts's.
  it('hands the agent the attempt deadline it was given', async () => {
    const deadlineAt = Date.now() + 60 * 60_000;
    const ctx = await contextFor(harness, null, deadlineAt);
    expect(ctx.deadlineAt).toBe(deadlineAt);
  });
});

// ── The turn cap (_plans/agent-run-caps-as-settings.md 2.1, 2.5) ────────────

const CREATED = new Date('2026-10-19T00:00:00.000Z');
const STEP_ACTIVITY = 'solution_architect';

// The seeded Claude Code chain agent (headless, claude_code), as its row reads: with no turn cap,
// which no row carries (3.2).
function claudeAgent(): Agent {
  const seed = SEED_AGENTS.find((s) => s.id === CATALOG_AGENT_IDS.claudeChain);
  if (seed === undefined) throw new Error('no seeded Claude chain agent');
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

// Assigns the step to `agent`, as an assignment in force would.
function assign(harness: TestHarness, agent: Agent): void {
  harness.store.agents.set(agent.id, agent);
  for (const [key, assignment] of harness.store.activityAgents) {
    if (assignment.activityType === STEP_ACTIVITY) {
      harness.store.activityAgents.set(key, { ...assignment, agentId: agent.id });
    }
  }
}

// The snapshot a change request on the test repository freezes at start, with
// these repository-scoped overrides in force.
async function frozenAtStart(
  harness: TestHarness,
  overrides: readonly (readonly [{ key: string }, number])[],
): Promise<FrozenSettings> {
  const at = { level: 'repository' as const, id: TEST_IDS.repositoryId };
  for (const [setting, value] of overrides) await harness.settings.override(setting.key, value, at);
  return harness.settings.snapshot(at);
}

// The context the agent got and the caps its failed attempt's record was closed with.
async function attemptOf(harness: TestHarness, snapshot: FrozenSettings | null) {
  const id = await seedCr(snapshot, harness);
  const updates: Record<string, unknown>[] = [];
  let seen: AgentContext | undefined;
  await executeWith(
    harness,
    id,
    (ctx) => {
      seen = ctx;
      return Promise.reject(new Error('stop here'));
    },
    undefined,
    updates,
  );
  if (seen === undefined) throw new Error('the agent never ran');
  const failed = updates.find((data) => data['status'] === 'failed');
  if (failed === undefined) throw new Error('the record was never closed failed');
  return { ctx: seen, caps: failed['caps'] as Record<string, unknown> };
}

describe('ActivityExecutor — the turn cap, from the frozen settings', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a repository-scoped override frozen at start: both units reach the context', async () => {
    const snapshot = await frozenAtStart(harness, [
      [HEADLESS_MAX_TURNS, 7],
      [HEADLESS_MAX_TOOL_CALLS, 40],
    ]);
    const ctx = await contextFor(harness, snapshot);
    expect(ctx.caps).toStrictEqual({ ...DEFAULTS, maxTurns: 7, maxToolCalls: 40 });
  });

  it('a snapshot predating the keys (CR-5): 1000 in each unit', async () => {
    const ctx = await contextFor(harness, WITHOUT_THE_KEYS);
    expect(ctx.caps?.maxTurns).toBe(1000);
    expect(ctx.caps?.maxToolCalls).toBe(1000);
  });

  it('a headless Claude agent with no cap of its own: the record keeps the frozen cap and its key', async () => {
    assign(harness, claudeAgent());
    const snapshot = await frozenAtStart(harness, [
      [HEADLESS_MAX_TURNS, 7],
      [HEADLESS_MAX_TOOL_CALLS, 40],
    ]);
    const { ctx, caps } = await attemptOf(harness, snapshot);
    expect(ctx.caps?.maxTurns).toBe(7);
    // Claude Code counts model turns: the tool-call setting is not its.
    expect(caps).toMatchObject({ maxTurns: 7, maxTurnsSetting: HEADLESS_MAX_TURNS.key });
  });

  it('a headless Claude agent on a snapshot predating the keys: the record keeps 1000', async () => {
    assign(harness, claudeAgent());
    const { caps } = await attemptOf(harness, WITHOUT_THE_KEYS);
    expect(caps).toMatchObject({ maxTurns: 1000, maxTurnsSetting: 'harnesses.headless.maxTurns' });
  });

  // The executor maps the step's agent row (`agentConfigForAssignment`), which is never
  // fixed-purpose; the fixed caps are reached only through `agentConfigFromProfile`. What the record
  // keeps for such a config is what these two compute from it, against the caps frozen at start.
  it('a fixed-purpose profile: its own cap over the frozen setting, with no setting named', async () => {
    const snapshot = await frozenAtStart(harness, [
      [HEADLESS_MAX_TURNS, 7],
      [HEADLESS_MAX_TOOL_CALLS, 7],
    ]);
    const ctx = await contextFor(harness, snapshot);
    const config = agentConfigFromProfile('headless-dsh-qwen3-8-intake-draft', {
      id: 'intake-draft',
      name: 'intake-draft',
      type: 'model',
    });
    expect(effectiveMaxTurns(config, ctx.caps)).toBe(1);
    expect(maxTurnsSettingOf(config)).toBeNull();
  });
});
