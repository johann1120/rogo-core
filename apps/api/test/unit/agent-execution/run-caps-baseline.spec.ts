// Phase 0 baseline of _plans/agent-run-caps-as-settings.md (item 0.1): the caps every caller
// hands its runner TODAY, before the turn caps become settings, pinned with exact values —
//
//   - a headless CR step on every seeded headless agent, no override: the RunParams the runner
//     receives (`maxTurns`, the host's `softMaxTurns`, `maxBudgetUsd`, `taskBudgetTokens`);
//   - a subscription fallback link, Opus → Sol and back: the link's `maxTurns`, the gate's scaled
//     `softMaxTurns` and the budget fields it drops;
//   - the ACP runner cancelling at `maxTurns` tool calls;
//   - the fixed-purpose runs (the intake draft, the golden eval) and the judges (obligation, ask),
//     and a feature's headless run;
//   - each hosted-session caller's `maxTurns` and `maxBudgetUsd`;
//   - `budgetRefusal` on a metered and an unmetered agent;
//   - `activity_records.caps` for a change request with no override.
//
// Every number is a literal in `TODAY` below. ONLY `TODAY.turns` may change, and only in the
// phase named beside each value, with the reason edited in (plan 0.2):
//
//   - headless Claude `maxTurns` 100 → 1000 and `softMaxTurns` 90 → 900 (Phase 2.1);
//   - ACP `maxTurns` 300 → 1000 — headless steps, the judges, fallback links (2.1–2.3) — and
//     with it the softMaxTurns the host derives from it (floor(cap × 0.9): 270 → 900);
//   - hosted-session `maxTurns` 100 / 40 / none → 1000 (2.4);
//   - `activity_records.caps.maxTurns`, the effective value (2.5).
//
// Everything in `TODAY.held` — every `maxBudgetUsd`, `taskBudgetTokens`, `budgetRefusal` answer,
// fixed-purpose cap and dropped budget field — stays byte-for-byte through every phase. A phase
// that needs one of those to change stops and says why.
//
// Phases 1–4 have landed. What moved, every value in `TODAY.turns`, and why:
//
//   - the general-purpose profiles' turn-cap literals are gone (1.x); a headless or auto_session
//     profile's `maxTurns: null` now means "from the setting", and the code defaults are
//     `harnesses.headless.maxTurns` (Claude, model turns) and `harnesses.headless.maxToolCalls`
//     (ACP, tool calls), both 1000 — so every headless step, fallback link (both directions),
//     feature run, judge and judge link runs on 1000 (2.1–2.3), and the host's nudge, the
//     unchanged floor(cap × 0.9), on 900; the ACP runner cancels at the 1000th tool call;
//   - every general hosted session reads `sessions.maxTurns` (1000): 100 and 40 → 1000 (2.4), and
//     StepInChat / RunCopyChat, which were handed none, are handed it too (2.4 added the cap);
//   - `activity_records.caps` carries the effective `maxTurns` (1000) and the setting it came
//     from in a new key, `maxTurnsSetting` (2.5).
//
// The wiring the hosted cases gained — `FakeSettings` in the describes that build no test app —
// is there because those callers now read the settings (the target chat's existing settle covers
// its awaited read); no expected value moved for it. Nothing in `TODAY.held` changed.
//
// Each caller is driven through its real code down to a recording runner or session host. Where
// a value never reaches a runner, the seam it is pinned at is named on its case.

import type { PrismaClient } from '@prisma/client';
import type { PersonAskItem } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import pino from 'pino';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import { accessOr } from '../../../src/agent-execution/core/conversations/access.js';
import { ConversationService } from '../../../src/agent-execution/core/conversations/ConversationService.js';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../../src/agent-execution/core/domain/agent.js';
import { budgetRefusal } from '../../../src/agent-execution/core/domain/agent-budget.js';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  agentConfigFromProfile,
  mapAgentToConfig,
} from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import { FakeConversationWorkspaces } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationWorkspaces.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type { IConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import type { ConversationView } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import {
  registerConversationWorkspaces,
  resetConversationWorkspaces,
} from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunParams,
  type RunResult,
  registerHeadlessRunner,
  registerHeadlessRunnerOverride,
  resetHeadlessRunners,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { HostedSessionRow } from '../../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { AgentSessionService } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { HostedSessions } from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { createInteractiveHost } from '../../../src/agent-execution/infrastructure/agents/sessions/interactive-host.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import {
  registerActivityHeartbeat,
  resetActivityHeartbeat,
} from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import type { AskJudgeRequest } from '../../../src/change-requests/core/ports/AskJudge.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import { headlessRunConversationId } from '../../../src/change-requests/core/step-in/headless-run.js';
import { RunCopyChat } from '../../../src/change-requests/core/step-in/RunCopyChat.js';
import { StepInChat } from '../../../src/change-requests/core/step-in/StepInChat.js';
import type {
  ObtainInput,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  DraftState,
  registerStructuredContract,
  resetStructuredContracts,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import { draftFromAttachment } from '../../../src/change-requests/features/intake/draft-from-attachment.js';
import { AgentFeatureHeadlessRuns } from '../../../src/change-requests/infrastructure/agents/execution/feature-headless-runs.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import { resetSubscriptionMetrics } from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import { SubscriptionAskJudge } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionAskJudge.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { RunConversations } from '../../../src/run-insights/core/run-analysis/conversations/RunConversations.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { InMemoryConversationStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryConversationStore.js';
import type { RunCheckouts } from '../../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { person } from '../../../src/shared/core/domain/actor.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakePromptResolver } from '../../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';
import { createInMemoryStore, fakeUuid } from '../../../src/shared/core/ports/__fakes__/store.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { AttachmentsService } from '../../../src/work-tracking/core/attachments/attachments.js';
import { FakeAttachmentStore } from '../../../src/work-tracking/core/attachments/ports/__fakes__/FakeAttachmentStore.js';
import { FakeArchiveReader } from '../../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import { getAttachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';
import {
  type ChatTarget,
  registerChatTarget,
  resetChatTargets,
} from '../../../src/work-tracking/core/ports/ChatTargets.port.js';
import { FakeChatFolders } from '../../../src/work-tracking/core/target-chat/ports/__fakes__/FakeChatFolders.js';
import { FakeTargetChatStore } from '../../../src/work-tracking/core/target-chat/ports/__fakes__/FakeTargetChatStore.js';
import { buildTargetChatPurpose } from '../../../src/work-tracking/core/target-chat/purpose.js';
import { TargetChatService } from '../../../src/work-tracking/core/target-chat/TargetChatService.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { assignAskAgent } from '../../_helpers/ask-agent.js';
import { crAskService, crStart } from '../../_helpers/ask-cr.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { RecordingSessionHost } from '../../_helpers/cr-intake-harness.js';
import { executorOver } from '../../_helpers/executor-over.js';
import {
  resetRunConversationsOnBase,
  runConversationsOnBase,
} from '../../_helpers/run-conversation-base.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { sessionEvent } from '../../_helpers/session-events.js';
import { withSessionTestGrants } from '../../_helpers/session-grants.js';
import { TestStepComments, TestStepIns } from '../../_helpers/store-records.js';
import { installTicketWaitFixture } from '../../_helpers/ticket-wait-fixture.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

// ── The profiles, as data ───────────────────────────────────────────────────

const OPUS = 'headless-claude-opus-5-6';
const SOL = 'headless-codex-gpt-6-3-astra';
const HOSTED_OPUS = 'auto-session-claude-opus-5-6';
const HOSTED_SONNET_MEDIUM = 'auto-session-claude-sonnet-5-5-medium';

// ── TODAY: the baseline ─────────────────────────────────────────────────────

const TODAY = {
  // ── The turn caps. A phase may change these, and only these (header). ──
  turns: {
    // A headless CR step, no override (Phase 2.1).
    headlessStep: {
      // Was 100 / 90 (HEADLESS_CLAUDE_MAX_TURNS); 2.1: harnesses.headless.maxTurns (1000), nudge 0.9×.
      [OPUS]: { maxTurns: 1000, softMaxTurns: 900 },
      // Was 300 / 270 (HEADLESS_CODEX_MAX_TOOL_CALLS); 2.1: harnesses.headless.maxToolCalls (1000).
      [SOL]: { maxTurns: 1000, softMaxTurns: 900 },
    },
    // A fallback link: its own profile's cap, and the main's nudge scaled to it (Phase 2.2).
    fallbackLink: {
      // Was 300 / 270; 2.2: the Sol link reads harnesses.headless.maxToolCalls (1000).
      opusToSol: { maxTurns: 1000, softMaxTurns: 900 },
      // Was 100 / 90; 2.2: the Opus link reads harnesses.headless.maxTurns (1000).
      solToOpus: { maxTurns: 1000, softMaxTurns: 900 },
    },
    // The tool call at which the ACP runner cancels a Sol step (Phase 2.1). Was 300; 2.1: the
    // step's cap is harnesses.headless.maxToolCalls (1000).
    acpCancelsAtToolCall: 1000,
    // A feature's headless run, the seeded agents (Phase 2.3). Was 100 / 90 / 300 (Opus) and
    // 300 / 270 / 100 (Sol); 2.3: the run and its link take the launch-resolved settings (1000).
    featureRun: {
      [OPUS]: { maxTurns: 1000, softMaxTurns: 900, linkMaxTurns: 1000 },
      [SOL]: { maxTurns: 1000, softMaxTurns: 900, linkMaxTurns: 1000 },
    },
    // The judges (Phase 2.3): the ask judge on the seeded Sol row. Was 300 and 100 (its Opus
    // link); 2.3: it resolves the caps at launch, so Sol reads harnesses.headless.maxToolCalls and
    // the Opus link harnesses.headless.maxTurns (1000 each). The obligation judge, pinned here
    // too, is retired (verified-review-cycle 11.4).
    askJudge: { maxTurns: 1000, linkMaxTurns: 1000 },
    // Each hosted-session caller's `maxTurns` on the agent it opens with (Phase 2.4). Every one
    // now reads sessions.maxTurns (1000).
    hosted: {
      agentSession: 1000, // was 100 (the profile's literal)
      intake: 1000, // was 100
      crAssist: 1000, // was 100
      targetChat: 1000, // was 100
      targetChatSonnetMedium: 1000, // was 40 (the medium profile's literal; its $2 ceiling holds)
      runConversation: 1000, // was 100
      stepInChat: 1000, // was none handed; 2.4 added a cap from sessions.maxTurns
      runCopy: 1000, // was none handed; 2.4 added a cap from sessions.maxTurns
    },
    // `activity_records.caps.maxTurns`, no override (Phase 2.5). Was 100 / 300; 2.5: the record
    // keeps the effective cap, 1000 on both, and names its setting in `maxTurnsSetting`.
    activityRecord: { [OPUS]: 1000, [SOL]: 1000 },
    // `activity_records.caps.maxTurnsSetting` — new in 2.5: the setting the cap came from, by
    // the harness's unit (model turns for Claude, tool calls for ACP).
    activityRecordSetting: {
      [OPUS]: 'harnesses.headless.maxTurns',
      [SOL]: 'harnesses.headless.maxToolCalls',
    },
  },
  // ── Held byte-for-byte through every phase. ──
  held: {
    // The budgets a headless CR step is handed: none on either seeded agent (absent from the
    // params). Headless Claude runs with no USD cap (plan, "Decided").
    headlessStep: {
      [OPUS]: { maxBudgetUsd: undefined, taskBudgetTokens: undefined },
      [SOL]: { maxBudgetUsd: undefined, taskBudgetTokens: undefined },
    },
    // What a fallback link drops from the main's params (its budgets and its model-entry chain),
    // the budgets it carries of its own profile (none), and the effort it runs at (the seed's).
    fallbackLinkDrops: ['maxBudgetUsd', 'taskBudgetTokens', 'fallbackEntryIds'],
    fallbackLinkBudgets: { maxBudgetUsd: undefined, taskBudgetTokens: undefined },
    fallbackLinkEffort: 'medium',
    // The fixed-purpose caps, on their own profiles.
    intakeDraftMaxTurns: 1,
    goldenEvalMaxTurns: 20,
    // The judges and feature runs carry no budget.
    judgeBudgets: { maxBudgetUsd: undefined, taskBudgetTokens: undefined },
    // Each hosted-session caller's `maxBudgetUsd` (null: none handed to the runner).
    hostedBudgetUsd: {
      agentSession: 10,
      intake: 10,
      crAssist: 10,
      targetChat: 10,
      targetChatSonnetMedium: 2,
      runConversation: 10,
      stepInChat: null,
      runCopy: null,
    },
    // `budgetRefusal`, word for word.
    budgetRefusal: {
      meteredWithCeiling: null,
      unmeteredWithCeiling:
        'its provider is free (it takes no key), so nothing is billed for maxBudgetUsd (5) to stop.',
      claudeNoEntryWithCeiling: null,
      dshNoEntryWithCeiling: "harness 'dsh' reports no USD cost, so maxBudgetUsd must be null.",
      noCeiling: null,
      zeroCeiling: 'maxBudgetUsd must be more than 0.',
    },
    // `activity_records.caps`' budget columns, no override.
    activityRecord: {
      [OPUS]: { maxBudgetUsd: null, taskBudgetTokens: null, budget: null },
      [SOL]: { maxBudgetUsd: null, taskBudgetTokens: null, budget: null },
    },
  },
} as const;

// A baseline row by its key (a profile id, a caller): read through a Map, never an index.
function row<T>(table: Readonly<Record<string, T>>, key: string): T {
  const found = new Map(Object.entries(table)).get(key);
  if (found === undefined) throw new Error(`no baseline row '${key}'`);
  return found;
}

// ── Shared fixtures ─────────────────────────────────────────────────────────

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;
const CREATED = new Date('2026-01-01T00:00:00.000Z');

// A seeded agent row as the database holds it, read the way `PrismaAgentService` reads it.
function seededAgent(id: string): Agent {
  const seed = SEED_AGENTS.find((s) => s.id === id);
  if (seed === undefined) throw new Error(`no seeded agent ${id}`);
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

// The seeded agent of each headless profile.
const SEEDED_ON = {
  [OPUS]: CATALOG_AGENT_IDS.claudeChain,
  [SOL]: CATALOG_AGENT_IDS.gptChain,
} as const;
type HeadlessProfile = keyof typeof SEEDED_ON;
const HEADLESS_PROFILES = [OPUS, SOL] as const;

const configOf = (profile: HeadlessProfile): AgentConfig =>
  mapAgentToConfig(seededAgent(row(SEEDED_ON, profile)));

withSessionTestGrants();

describe('the seeded agents this baseline covers', () => {
  it('the seeded headless agents are the Opus 5.6 ⇄ GPT-6.3 Astra pair', () => {
    // A new seeded headless agent needs its own row in `TODAY`.
    const headless = SEED_AGENTS.filter((seed) => seedAgentFields(seed).mode === 'headless');
    expect(headless.map((seed) => [seed.id, seed.profile])).toEqual([
      [CATALOG_AGENT_IDS.claudeChain, OPUS],
      [CATALOG_AGENT_IDS.gptChain, SOL],
    ]);
  });

  it('the seeded hosted agent is Opus 5.6 in a session Rogo hosts', () => {
    const hosted = SEED_AGENTS.filter((seed) => seedAgentFields(seed).mode === 'auto_session');
    expect(hosted.map((seed) => [seed.id, seed.profile])).toEqual([
      [CATALOG_AGENT_IDS.runConversation, HOSTED_OPUS],
    ]);
  });
});

// ── A headless CR step ──────────────────────────────────────────────────────

// A minimal structured contract: one submit tool, nothing beyond zod.
const verdictSchema = z.object({ verdict: z.enum(['ok', 'changes']) });
type Verdict = z.infer<typeof verdictSchema>;
const CONTRACT_ID = 'run_caps_baseline@1';
const SERVER = 'rogo_run_caps_baseline';
const SUBMIT = 'submit_run_caps_baseline';

function contract(): StructuredContract<Verdict, Record<string, never>> {
  return {
    id: CONTRACT_ID,
    activityType: 'caps_review',
    serverName: SERVER,
    submitTool: SUBMIT,
    schema: verdictSchema,
    buildTools: (input) => {
      const state = new DraftState<Verdict>(CONTRACT_ID);
      return {
        sessionTools: {
          serverName: SERVER,
          tools: [
            buildSubmitTool({
              contract: { schema: verdictSchema, submitTool: SUBMIT },
              description: 'Submit the verdict. THIS CALL is the deliverable.',
              inputSchemaShape: verdictSchema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: () => Promise.resolve({}),
    gate: () => null,
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'ok' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: `Verdict: ${payload.verdict}`,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
    }),
    allowedTools: [toolWireName(SERVER, SUBMIT), 'Read'],
    disallowedTools: ['Write', 'Edit'],
  };
}

// The context a step of a change request with no override is handed: the registry's defaults
// as its caps (execute-activity-caps.spec.ts proves the executor hands exactly these).
function stepContext(config: AgentConfig, overrides: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'caps_review',
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 5,
    changeRequestTitle: 'Pin the caps',
    changeRequestSlug: 'pin-the-caps',
    changeRequestBranch: 'feature/cr-5-pin-the-caps',
    repositoryId: 'repo-1',
    repositoryName: 'sample-repo',
    worktreePath: '/data/worktrees/cr-5',
    crDocsDir: '/data/worktrees/cr-5/_rogo/change-requests/CR-5-pin-the-caps',
    activityRole: 'reviewer',
    activityOutputShape: 'document',
    structuredContract: CONTRACT_ID,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: config,
    caps: defaultHeadlessRunCaps(),
    ...overrides,
  };
}

// The prose path: a document producer with no structured contract.
function proseContext(config: AgentConfig): AgentContext {
  return stepContext(config, {
    activityType: 'prose_planner_fixture',
    activityRole: 'planner',
    structuredContract: null,
  });
}

// A runner that submits a valid verdict at once (structured path) or answers prose (prose path),
// recording what it was handed.
function submittingRunner(): FakeClaudeCodeRunner {
  const runner = new FakeClaudeCodeRunner();
  runner.setHandler(async (params, run) => {
    if (params.sessionTools !== undefined) await run.invokeTool(SUBMIT, { verdict: 'ok' });
    return { finalText: '# Plan\n\nDone.\n' };
  });
  return runner;
}

async function stepParamsOf(config: AgentConfig, ctx: AgentContext): Promise<RunParams> {
  const runner = submittingRunner();
  const result = await new ClaudeCodeHeadlessAgent(
    config,
    new FakePromptResolver(),
    runner,
  ).execute(ctx);
  expect(result.status).toBe('success');
  expect(runner.calls).toHaveLength(1);
  const params = runner.calls[0];
  if (params === undefined) throw new Error('the runner was never called');
  return params;
}

function stepPorts(): void {
  const store = createInMemoryStore();
  store.activityRecords.set('record-1', {
    id: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'caps_review',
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
  registerArtifactPersister(new FakeArtifactPersister(store));
  registerStepCommentService(new TestStepComments(store));
  registerAuditEmitter(new FakeAuditEmitter());
  registerSessionTracker(new FakeSessionTracker(store));
  registerActivityHeartbeat(new FakeActivityHeartbeat());
  registerStructuredContract(contract());
}

function resetStepPorts(): void {
  resetArtifactPersister();
  resetStepCommentService();
  resetAuditEmitter();
  resetSessionTracker();
  resetActivityHeartbeat();
  resetStructuredContracts();
}

describe('a headless CR step on each seeded headless agent, no override', () => {
  beforeEach(stepPorts);
  afterEach(resetStepPorts);

  it.each(
    HEADLESS_PROFILES,
  )('%s, structured path: the turn cap, the host’s nudge and no budget', async (profile) => {
    const config = configOf(profile);
    const params = await stepParamsOf(config, stepContext(config));

    expect(params.maxTurns).toBe(row(TODAY.turns.headlessStep, profile).maxTurns);
    // headless-host.ts: floor(maxTurns × harnesses.headless.softTurnCapShare).
    expect(params.softMaxTurns).toBe(row(TODAY.turns.headlessStep, profile).softMaxTurns);
    expect(params.maxBudgetUsd).toBe(row(TODAY.held.headlessStep, profile).maxBudgetUsd);
    expect(params.taskBudgetTokens).toBe(row(TODAY.held.headlessStep, profile).taskBudgetTokens);
    expect(params).not.toHaveProperty('maxBudgetUsd');
    expect(params).not.toHaveProperty('taskBudgetTokens');
  });

  it.each(
    HEADLESS_PROFILES,
  )('%s, prose path: the same turn cap, no nudge and no budget', async (profile) => {
    const config = configOf(profile);
    const params = await stepParamsOf(config, proseContext(config));

    expect(params.maxTurns).toBe(row(TODAY.turns.headlessStep, profile).maxTurns);
    // Only the headless host sets the nudge; the prose path runs without one.
    expect(params).not.toHaveProperty('softMaxTurns');
    expect(params).not.toHaveProperty('maxBudgetUsd');
    expect(params).not.toHaveProperty('taskBudgetTokens');
  });

  it.each([
    [OPUS, SOL, 'opusToSol'],
    [SOL, OPUS, 'solToOpus'],
  ] as const)('%s: its fallback link to %s carries the cap of the link’s own unit and no budget', async (profile, linkProfile, which) => {
    const config = configOf(profile);
    const params = await stepParamsOf(config, stepContext(config));

    const links = params.subscription?.links ?? [];
    expect(links.map((link) => [link.index, link.profile, link.maxTurns])).toEqual([
      [1, linkProfile, row(TODAY.turns.fallbackLink, which).maxTurns],
    ]);
    expect(links[0]?.maxBudgetUsd).toBe(TODAY.held.fallbackLinkBudgets.maxBudgetUsd);
    expect(links[0]?.taskBudgetTokens).toBe(TODAY.held.fallbackLinkBudgets.taskBudgetTokens);
  });
});

// ── A subscription fallback link, through the gate ──────────────────────────

const NOW = new Date('2026-10-27T05:00:00.000Z');
const RESET = new Date('2026-10-27T07:40:00.000Z');

function runResultOf(model: string): RunResult {
  return { ...noRun(), sessionId: `s-${model}`, model, finalText: 'done' };
}

function exhausted(model: string): HeadlessRunError {
  return new HeadlessRunError(new Error("You've hit your limit"), runResultOf(model), {
    errorClass: 'exhausted',
    resetsAt: RESET,
  });
}

describe('a subscription fallback link (Opus → Sol and back), through SubscriptionGate', () => {
  beforeEach(() => {
    stepPorts();
    for (const harness of ['claude_code', 'codex'] as const) {
      registerSubscriptionLogin(harness, { hasLogin: () => Promise.resolve(true) });
    }
  });
  afterEach(() => {
    resetStepPorts();
    resetSubscriptionLogins();
    resetSubscriptionMetrics();
  });

  // The params the seeded agent's step hands its runner (above), run through the gate with the
  // main's plan used up, so the step moves to its one link. The run is made a writing one (a
  // developer step's tools) so the Codex link, which cannot hold a look-only run without a copy
  // of the worktree, is not passed over; the caps are the step's own.
  it.each([
    [OPUS, 'opusToSol', 'claude_code', 'codex'],
    [SOL, 'solToOpus', 'codex', 'claude_code'],
  ] as const)('%s main, used up: the link (%s) runs on its own cap, the nudge scaled to it, the budgets dropped', async (profile, which, mainHarness, linkHarness) => {
    const config = configOf(profile);
    const stepParams = await stepParamsOf(config, stepContext(config));
    const links = stepParams.subscription?.links ?? [];

    const store = new FakeSubscriptionStore();
    await store.ensure(['claude_code', 'codex']);
    const seen = new Map<string, RunParams>();
    const runnerOf = (harness: 'claude_code' | 'codex'): IHeadlessAgentRunner => ({
      run: (p) => {
        seen.set(harness, p);
        return harness === mainHarness
          ? Promise.reject(exhausted(p.model))
          : Promise.resolve(runResultOf(p.model));
      },
    });
    const gate = new SubscriptionGate({
      harness: mainHarness,
      runner: runnerOf(mainHarness),
      runners: () => new Map([[linkHarness, runnerOf(linkHarness)]]),
      store: () => store,
      logger: { info: noop, warn: noop },
      beat: noop,
      now: () => NOW,
      slotWaitMs: 0,
    });

    await gate.run({
      ...stepParams,
      tools: DEVELOPER_TOOLS,
      disallowedTools: [],
      // The main's own chain fields, so the link is seen dropping them.
      maxBudgetUsd: 7,
      taskBudgetTokens: 123_000,
      fallbackEntryIds: ['e-1'],
      subscription: { holder: 'record-1', links },
    });

    const main = seen.get(mainHarness);
    expect(main?.maxTurns).toBe(row(TODAY.turns.headlessStep, profile).maxTurns);
    expect(main?.softMaxTurns).toBe(row(TODAY.turns.headlessStep, profile).softMaxTurns);
    const link = seen.get(linkHarness);
    if (link === undefined) throw new Error('the step never moved to its link');
    expect(link.maxTurns).toBe(row(TODAY.turns.fallbackLink, which).maxTurns);
    // SubscriptionGate.linksOf: floor(link.maxTurns × main.softMaxTurns / main.maxTurns).
    expect(link.softMaxTurns).toBe(row(TODAY.turns.fallbackLink, which).softMaxTurns);
    // The link keeps its own effort (the seed's), not the main's.
    expect(link.effort).toBe(TODAY.held.fallbackLinkEffort);
    for (const field of TODAY.held.fallbackLinkDrops) expect(link).not.toHaveProperty(field);
  });
});

// ── The ACP runner cancels at maxTurns tool calls ───────────────────────────

const fakeProfile: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: () => [],
  toolNames: new Map(),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
};

describe('the ACP runner on the seeded Sol agent', () => {
  let host: SessionToolHttpHost;
  beforeAll(async () => {
    host = new SessionToolHttpHost(silentLogger);
    await host.start();
  });
  afterAll(async () => {
    await host.close();
  });
  beforeEach(stepPorts);
  afterEach(resetStepPorts);

  it('a prose step is cancelled at its maxTurns-th tool call, and the step fails on the cap', async () => {
    const cap = TODAY.turns.acpCancelsAtToolCall;
    // Twenty more tool calls than the cap, then a wait the cancel cuts short.
    const script: FakeScript = [
      [
        ...Array.from({ length: cap + 20 }, () => ({ kind: 'toolCall' as const, title: 'Read' })),
        { kind: 'wait', ms: 5000 },
        { kind: 'text', text: 'never said' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ];
    const fake = createFakeAcpAgent({ script });
    const acp = new AcpHeadlessRunner(
      {
        profile: fakeProfile,
        ownsModelAccess: true,
        routes: {
          route: () => Promise.reject(new Error('a route-less run asked for a route')),
          entryById: () => Promise.resolve(null),
        },
        host,
        dataDir: '/data',
        spawn: () => fake.spawn(),
      },
      silentLogger,
    );
    const runs: RunResult[] = [];
    const handed: RunParams[] = [];
    const runner: IHeadlessAgentRunner = {
      run: async (params) => {
        handed.push(params);
        const result = await acp.run(params);
        runs.push(result);
        return result;
      },
    };
    const config = configOf(SOL);

    const result = await new ClaudeCodeHeadlessAgent(
      config,
      new FakePromptResolver(),
      runner,
    ).execute(proseContext(config));

    expect(handed.map((p) => p.maxTurns)).toEqual([cap]);
    expect(result.status).toBe('failed');
    expect(result.errorMessage).toBe('The run hit maxTurns before finishing');
    expect(runs.map((run) => run.stopReason)).toEqual(['max_turns']);
    expect(runs[0]?.numTurns).toBe(cap);
    expect((runs[0]?.turns ?? []).flatMap((turn) => turn.toolCalls)).toHaveLength(cap);
  });
});

// ── The fixed-purpose runs, the judges and a feature's run ──────────────────

const ASK_ITEMS: PersonAskItem[] = [
  {
    kind: 'question',
    id: 'q1',
    question: 'Which retry policy?',
    why: 'None given.',
    affects: ['design.retries'],
    context: 'The brief names none.',
    options: [
      { id: 'a', label: 'Exponential', detail: '', recommended: true, reason: 'Safer' },
      { id: 'b', label: 'Fixed', detail: '' },
    ],
  },
];

// What the engine hands a feature run's host: a contract with no completion checks and a session
// that never received a submit.
const NOTHING: unknown = void 0;
const FEATURE_OBTAIN = {
  spec: {
    contract: {
      serverName: 'cr_intake',
      submitTool: 'submit_intake',
      completionChecks: [],
      ioCompletionChecks: [],
    },
    activityRole: 'analyst',
  },
  context: { activityType: 'cr-intake' },
  gateContext: {},
  outputSchema: '## Output schema',
  session: {
    sessionTools: { serverName: 'cr_intake', tools: [] },
    tools: [],
    allowedTools: [],
    disallowedTools: [],
    state: { submitted: () => NOTHING, rejections: () => [] },
  },
} as unknown as ObtainInput;

// A runner that keeps what it is handed and answers `finalText`.
function recordingRunner(finalText = 'nothing'): {
  runner: IHeadlessAgentRunner;
  seen: RunParams[];
} {
  const seen: RunParams[] = [];
  return {
    seen,
    runner: {
      run: (params) => {
        seen.push(params);
        return Promise.resolve({ ...noRun(), finalText });
      },
    },
  };
}

describe('the fixed-purpose runs', () => {
  beforeEach(() => {
    assignAskAgent(buildTestApp().store);
  });
  afterEach(() => {
    resetHeadlessRunners();
    resetAllPorts();
  });

  it('the intake draft (draftFromAttachment) runs on the ask agent at a fixed cap of 1, with no budget', async () => {
    const { runner, seen } = recordingRunner('Export crashes on an order with no id.');
    registerHeadlessRunnerOverride(runner);
    const file = await getAttachments().upload(person('ada@example.com'), {
      customerId: TEST_IDS.customerId,
      filename: 'error.log',
      contentType: 'text/plain',
      content: Buffer.from('TypeError at export.ts:44'),
    });

    await draftFromAttachment({
      customerId: TEST_IDS.customerId,
      attachmentId: file.id,
      draft: true,
    });

    expect(seen.map((p) => p.maxTurns)).toEqual([TODAY.held.intakeDraftMaxTurns]);
    expect(seen[0]).not.toHaveProperty('maxBudgetUsd');
    expect(seen[0]).not.toHaveProperty('taskBudgetTokens');
  });

  // Seam: the golden eval replays a recorded fixture through the runner's fold; no runner is
  // handed a cap. Its context's agent config is built from this profile (`golden-eval.ts`,
  // `buildContext`, not exported), so the profile's config is what is pinned.
  it('the golden eval’s agent config carries its profile’s fixed cap of 20, with no budget', () => {
    const config = agentConfigFromProfile('headless-dsh-qwen3-8-golden-eval', {
      id: 'golden',
      name: 'golden',
      type: 'model',
    });
    expect(config.maxTurns).toBe(TODAY.held.goldenEvalMaxTurns);
    expect(config.maxBudgetUsd).toBeNull();
    expect(config.taskBudgetTokens).toBeNull();
  });
});

describe('the judges', () => {
  let frozen: FakeFrozenSettings;
  beforeEach(() => {
    frozen = new FakeFrozenSettings();
    registerFrozenSettings(frozen);
    registerSettings(new FakeSettings());
  });
  afterEach(() => {
    resetHeadlessRunners();
    resetFrozenSettings();
    resetSettings();
  });

  it('the ask judge on the seeded Sol agent: its cap, its Opus link’s cap, no budget', async () => {
    const { runner, seen } = recordingRunner(
      JSON.stringify({ verdicts: [{ itemId: 'q1', reason: 'A real choice.', verdict: 'ask' }] }),
    );
    const judge = new SubscriptionAskJudge({
      agentOf: () => Promise.resolve(seededAgent(CATALOG_AGENT_IDS.gptChain)),
      runner: () => runner,
      logger: { info: noop, warn: noop },
      slotWaitMs: 0,
    });
    const asked: AskJudgeRequest = {
      changeRequestId: 'cr-1',
      repositoryId: 'repo-1',
      activityType: 'solution_architect',
      stepKey: 'design--solution_architect/cycle-1',
      items: ASK_ITEMS,
      deadlineMs: 5000,
    };

    await judge.judge(asked);

    expect(seen.map((p) => p.maxTurns)).toEqual([TODAY.turns.askJudge.maxTurns]);
    expect(seen[0]).not.toHaveProperty('maxBudgetUsd');
    expect(seen[0]).not.toHaveProperty('taskBudgetTokens');
    expect(seen[0]?.subscription?.links?.map((link) => [link.profile, link.maxTurns])).toEqual([
      [OPUS, TODAY.turns.askJudge.linkMaxTurns],
    ]);
  });
});

describe('a feature’s headless run (AgentFeatureHeadlessRuns) on each seeded headless agent', () => {
  let h: TestHarness;
  beforeEach(() => {
    h = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    resetHeadlessRunners();
  });

  it.each(
    HEADLESS_PROFILES,
  )('%s: the cap, the host’s nudge, its link and no budget', async (profile) => {
    const agent = seededAgent(row(SEEDED_ON, profile));
    h.store.agents.set(agent.id, agent);
    const seen: RunParams[] = [];
    registerHeadlessRunner(agent.harness, {
      run: (params) => {
        seen.push(params);
        return Promise.reject(new Error('stop here'));
      },
    });
    const run = await new AgentFeatureHeadlessRuns(pino({ level: 'silent' })).open({
      owner: featureOwner('cr-intake', '00000000-0000-4000-8000-0000000000aa', TEST_IDS.customerId),
      agentId: agent.id,
      workspace: { cwd: '/data/worktrees/cr-intake/i1', readOnlyDirs: [] },
      systemPrompt: 'system',
      prompt: 'prompt',
      correlationId: 'corr_intake',
    });

    await expect(run.host.obtainSubmission(FEATURE_OBTAIN)).rejects.toThrow('stop here');

    expect(seen).toHaveLength(1);
    expect(seen[0]?.maxTurns).toBe(row(TODAY.turns.featureRun, profile).maxTurns);
    expect(seen[0]?.softMaxTurns).toBe(row(TODAY.turns.featureRun, profile).softMaxTurns);
    expect(seen[0]).not.toHaveProperty('maxBudgetUsd');
    expect(seen[0]).not.toHaveProperty('taskBudgetTokens');
    expect(seen[0]?.subscription?.links?.map((link) => link.maxTurns)).toEqual([
      row(TODAY.turns.featureRun, profile).linkMaxTurns,
    ]);
  });
});

// ── The hosted-session callers ──────────────────────────────────────────────

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const ADA = 'auth0|ada';
const HOSTED_AGENT = CATALOG_AGENT_IDS.runConversation;
// An agent on the target chat's own default profile (`profile-catalog.ts`): not seeded.
const SONNET_MEDIUM_AGENT = '00000000-0000-4000-8000-000000000101';

function agentOnProfile(id: string, profileId: string): Agent {
  return mapAgent({
    id,
    description: profileId,
    type: 'model',
    family: 'anthropic',
    ...seedAgentFields({
      id,
      type: 'model',
      family: 'anthropic',
      description: profileId,
      profile: profileId,
      modelEntryId: null,
      configuration: { parameters: {} },
    }),
    modelEntryId: null,
    modelEntry: null,
    configuration: { parameters: {} },
    isActive: true,
    createdAt: CREATED,
    updatedAt: CREATED,
  });
}

const HOSTED_AGENTS = new Map<string, Agent>([
  [HOSTED_AGENT, seededAgent(HOSTED_AGENT)],
  [SONNET_MEDIUM_AGENT, agentOnProfile(SONNET_MEDIUM_AGENT, HOSTED_SONNET_MEDIUM)],
  [CATALOG_AGENT_IDS.claudeChain, seededAgent(CATALOG_AGENT_IDS.claudeChain)],
]);
const hostedAgentOf = (id: string): Promise<Agent | null> =>
  Promise.resolve(HOSTED_AGENTS.get(id) ?? null);

// A message's session opens in the background (02, A4): let it.
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe('AgentSessionService (a CR step’s hosted session) on the seeded hosted agent', () => {
  let harness: TestHarness;
  let runner: FakeAgentSessionRunner;
  beforeEach(() => {
    harness = buildTestApp();
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
  });
  afterEach(() => {
    resetAllPorts();
    resetAgentSessionRunner();
  });

  // Seam: what the session runner is handed, through `startForTicket` and the real HostedSessions.
  it('opens the session with sessions.maxTurns and the agent’s maxBudgetUsd', async () => {
    const now = new Date('2026-10-27T00:00:00.000Z');
    harness.store.agents.set(HOSTED_AGENT, seededAgent(HOSTED_AGENT));
    harness.store.activityAgents.set('aa-hosted', {
      id: 'aa-hosted',
      activityType: 'solution_architect',
      agentId: HOSTED_AGENT,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      assuranceLevel: null,
      source: 'operator',
      clientId: null,
      customerId: null,
      repositoryId: TEST_IDS.repositoryId,
      changeRequestId: null,
      panelMemberIds: [],
      createdAt: now,
      updatedAt: now,
    });
    harness.store.changeRequests.set('cr-1', {
      id: 'cr-1',
      title: 'demo',
      crNumber: 7,
      slug: 'demo',
      featureBranchName: 'feature/cr-7-demo',
    } as never);
    const ticket: InteractiveTicketRow = {
      id: 'ticket-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'solution_architect',
      activityRecordId: 'record-1',
      kind: 'auto_session',
      status: 'pending',
      outcome: null,
      comments: null,
      crNumber: 7,
      crSlug: 'demo',
      repositoryId: TEST_IDS.repositoryId,
      worktreePath: '/data/rogo/repos/repo-x/worktrees/cr-cr-1',
      branch: 'feature/cr-7-demo',
      promptSeed: 'You are the solution architect.\n\n---\n\nDesign the thing.',
      priorComments: [],
      stepKey: 'step-1/cycle-1',
      assigneeUserId: null,
      correlationId: 'corr-1',
      createdAt: now,
      resolvedAt: null,
      resolvedByUserId: null,
    };
    harness.store.interactiveTickets.set(ticket.id, ticket);
    installTicketWaitFixture(harness.store, ticket);
    runner.setScript([sessionEvent.started('sdk-1')]);
    const service = new AgentSessionService(
      getLogger(),
      10,
      0,
      createInteractiveHost(),
      new HostedSessions(getLogger(), 10, 0, new InMemoryHostedSessionStore()),
    );

    await service.startForTicket('ticket-1');

    expect(runner.opened).toHaveLength(1);
    expect(runner.opened[0]?.maxTurns).toBe(TODAY.turns.hosted.agentSession);
    expect(runner.opened[0]?.maxBudgetUsd).toBe(TODAY.held.hostedBudgetUsd.agentSession);
  });
});

describe('IntakeService (a hosted intake) on the seeded hosted agent', () => {
  let h: TestHarness;
  beforeEach(() => {
    h = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  // Seam: what the session host is handed (the integration harness's RecordingSessionHost),
  // through `POST /api/dev/cr-intake/intakes` with the intake on the seeded hosted agent.
  it('opens the session with sessions.maxTurns and the agent’s maxBudgetUsd', async () => {
    h.store.agents.set(HOSTED_AGENT, seededAgent(HOSTED_AGENT));
    const item = await request(h.app)
      .post('/api/work-items')
      .send({
        clientId: TEST_IDS.clientId,
        customerId: TEST_IDS.customerId,
        kind: 'request',
        title: 'Show the VAT number on invoices',
        description: "Every invoice shows the customer's VAT number.",
        acceptanceCriteria: 'The invoice shows the VAT number',
        projectIds: [TEST_IDS.projectId],
      });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    const started = await request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .send({
        customerId: TEST_IDS.customerId,
        workItemId: (item.body.data as { id: string }).id,
        assignments: [
          { activityType: 'cr_intake', agentId: HOSTED_AGENT },
          { activityType: 'design_triage', agentId: TEST_IDS.nullAgentId },
        ],
      });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const key = `cr-intake:${(started.body.data as { id: string }).id}`;

    const open = h.intake.sessions.lastOpen(key);
    expect(open.agentId).toBe(HOSTED_AGENT);
    expect(open.params.maxTurns).toBe(TODAY.turns.hosted.intake);
    expect(open.maxBudgetUsd).toBe(TODAY.held.hostedBudgetUsd.intake);
  });
});

describe('AskService, the cr start (a CR’s assistant) on the seeded hosted agent', () => {
  // 2.4: the open reads sessions.maxTurns.
  beforeEach(() => {
    registerSettings(new FakeSettings());
  });
  afterEach(() => {
    resetConversationWorkspaces();
    resetSettings();
  });

  // Seam: what the session host is handed (RecordingSessionHost), through `open`.
  it('opens the session with sessions.maxTurns and the agent’s maxBudgetUsd', async () => {
    const host = new RecordingSessionHost();
    const workspaces = new FakeConversationWorkspaces();
    registerConversationWorkspaces(workspaces);
    const store = new FakeConversationStore();
    const service = crAskService({
      store: () => store,
      host: () => host,
      access: () =>
        ({ canOpen: () => Promise.resolve({ ok: true }) }) as unknown as IConversationAccess,
      customerOf: () => Promise.resolve(CUSTOMER),
      subjectOf: () => Promise.resolve({ number: 7, title: 'Assist me' }),
      crOf: () =>
        Promise.resolve({
          repositoryId: '00000000-0000-4000-8000-0000000000e1',
          featureBranchName: 'rogo/cr-7',
          targetBranch: 'develop',
        }),
      customerOfRepository: () => Promise.resolve(CUSTOMER),
      agentFor: () => Promise.resolve(HOSTED_AGENT),
      agentOf: hostedAgentOf,
      folderOf: (id) => Promise.resolve(`/data/cr-assist/${id}`),
      logger: pino({ level: 'silent' }),
      newId: () => 'conv-1',
    });

    await service.open(crStart('00000000-0000-4000-8000-0000000000a1'), ADA);

    const open = host.lastOpen('assist:conv-1');
    expect(open.agentId).toBe(HOSTED_AGENT);
    expect(open.params.maxTurns).toBe(TODAY.turns.hosted.crAssist);
    expect(open.maxBudgetUsd).toBe(TODAY.held.hostedBudgetUsd.crAssist);
  });
});

// A target of its own: a note with a title and a summary.
const noteTarget: ChatTarget<{ noteId: string }, { title: string; summary: string }> = {
  type: 'note',
  activityType: 'target_chat',
  allowedActivities: ['target_chat'],
  refSchema: z.object({ noteId: z.string().min(1) }),
  stateSchema: z.object({ title: z.string(), summary: z.string() }),
  customerOf: () => Promise.resolve(CUSTOMER),
  describe: (ctx) =>
    Promise.resolve({ title: `the note ${ctx.ref.noteId}`, context: 'A note has two fields.' }),
  proposalSchema: () => z.strictObject({ title: z.string().optional() }),
  seen: (state, fields) =>
    Object.fromEntries(Object.entries(state).filter(([key]) => fields.includes(key))),
  tools: () => [],
};

describe('TargetChatService (a target chat)', () => {
  let host: RecordingSessionHost;
  let agentId: string;
  let service: TargetChatService;

  beforeEach(() => {
    // 2.4: the session's open reads sessions.maxTurns.
    registerSettings(new FakeSettings());
    registerChatTarget(noteTarget);
    const store = new FakeTargetChatStore();
    host = new RecordingSessionHost();
    const clock = new Date();
    let ids = 0;
    // Target chat is a purpose of the base conversation (02, A4): a message goes through the base
    // over the same host and the same rows.
    const base = new ConversationService({
      host: () => host,
      log: () => new FakeAgentSessionLog(createInMemoryStore()),
      store: () => store.asConversationStore(),
      logger: pino({ level: 'silent' }),
      now: () => clock,
    });
    service = new TargetChatService({
      store,
      host: () => host,
      attachments: () =>
        new AttachmentsService({
          store: new FakeAttachmentStore(),
          archives: new FakeArchiveReader(),
          retentionHours: 24,
        }),
      folders: new FakeChatFolders(),
      agentFor: () => Promise.resolve(agentId),
      agentOf: hostedAgentOf,
      idleMinutes: 30,
      logger: pino({ level: 'silent' }),
      now: () => clock,
      newId: () => {
        ids += 1;
        return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`;
      },
      holder: 'this-process',
      conversations: () => base,
      access: accessOr(() => base),
    });
    registerConversationPurpose(buildTargetChatPurpose(service, () => host));
  });
  afterEach(() => {
    resetChatTargets();
    resetConversationPurposes();
    resetSettings();
  });

  // Seam: what the session host is handed (RecordingSessionHost), through `open` and the first
  // message's `tell`.
  it.each([
    ['the seeded hosted agent', HOSTED_AGENT, 'targetChat'],
    [`an agent on ${HOSTED_SONNET_MEDIUM}`, SONNET_MEDIUM_AGENT, 'targetChatSonnetMedium'],
  ] as const)('on %s: sessions.maxTurns and the agent’s maxBudgetUsd', async (_on, id, which) => {
    agentId = id;
    const state = { title: 'Login loops', summary: 'After SSO.' };
    const { conversation } = await service.open(ADA, {
      type: 'note',
      ref: { noteId: 'n1' },
      state,
    });
    await service.tell(ADA, conversation.id, { text: 'Draft the summary', state });
    await settle();

    const open = host.lastOpen(conversation.sessionKey);
    expect(open.agentId).toBe(id);
    expect(open.params.maxTurns).toBe(row(TODAY.turns.hosted, which));
    expect(open.maxBudgetUsd).toBe(row(TODAY.held.hostedBudgetUsd, which));
  });
});

describe('RunConversations (a conversation about runs) on the seeded hosted agent', () => {
  // 2.4: the open reads sessions.maxTurns.
  beforeEach(() => {
    registerSettings(new FakeSettings());
  });
  afterEach(() => {
    resetRunConversationsOnBase();
    resetSettings();
  });

  // Seam: what the session host is handed (RecordingSessionHost), through `open`.
  it('opens the session with sessions.maxTurns and the agent’s maxBudgetUsd', async () => {
    const host = new RecordingSessionHost();
    const records = new InMemoryRunRecordStore();
    const analyses = new InMemoryAnalysisStore();
    const { recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    const checkouts: RunCheckouts = {
      prepare: (id) => Promise.resolve({ root: `/data/worktrees/run-analysis/${id}`, dirs: [] }),
      release: () => Promise.resolve(),
      lookOnlyCopy: () => {
        throw new Error('a hosted conversation takes no copy');
      },
      files: () => Promise.resolve(null),
      diff: () => Promise.resolve(''),
      sweep: () => Promise.resolve([]),
    };
    const rows = new FakeConversationStore();
    const conversations = runConversationsOnBase(
      { host, rows },
      (base) =>
        new RunConversations({
          base,
          conversations: new InMemoryConversationStore(),
          rows: () => rows,
          analyses,
          host: () => host,
          reads: () => ({
            reader: records,
            catalog: records,
            findings: analyses,
            analyses,
            checkouts,
            files: () => Promise.resolve(null),
          }),
          checkouts,
          agentFor: () => Promise.resolve(HOSTED_AGENT),
          agentOf: hostedAgentOf,
          readBudget: 100_000,
          logger: pino({ level: 'silent' }),
        }),
    );

    const conversation = await conversations.open(
      {
        records: [
          {
            recordId,
            changeRequestId: 'cr',
            customerId: CUSTOMER,
            repositoryId: null,
            kind: 'final',
            crStatus: 'completed',
            createdAt: new Date(0),
          },
        ],
      },
      { kind: 'person', sub: ADA, customerId: CUSTOMER },
    );

    const open = host.lastOpen(conversation.sessionKey);
    expect(open.agentId).toBe(HOSTED_AGENT);
    expect(open.params.maxTurns).toBe(TODAY.turns.hosted.runConversation);
    expect(open.maxBudgetUsd).toBe(TODAY.held.hostedBudgetUsd.runConversation);
  });
});

// The anchor a stopped headless run on the seeded Opus agent left: what both run chats open on.
const RUN_KEY = 'step:0c0c0c0c-0000-4000-8000-000000000007:design--solution_architect:1';
function runAnchor(): HostedSessionRow {
  return {
    key: RUN_KEY,
    ownerFeature: null,
    ownerId: null,
    status: 'parked',
    providerSessionId: 'prov-run',
    costUsd: null,
    lastResultSubtype: null,
    maxBudgetUsd: null,
    tuple: {
      agentId: CATALOG_AGENT_IDS.claudeChain,
      harness: 'claude_code',
      model: 'claude-opus-5-6',
      cwd: '/data/worktrees/cr-7',
      lookOnly: false,
    },
    changeRequestId: null,
    seat: null,
    activityRecordId: null,
    driver: null,
    endReason: null,
    baseline: null,
    leaseEpoch: null,
  };
}

describe('the run chats on a headless run of the seeded Opus agent', () => {
  // 2.4: both chats now read sessions.maxTurns at the customer.
  beforeEach(() => {
    registerSettings(new FakeSettings());
  });
  afterEach(() => {
    resetSettings();
  });
  // Seam: what the session host is handed (RecordingSessionHost), through `StepInChat.open`.
  it('StepInChat: the chat is handed sessions.maxTurns, and the run agent’s maxBudgetUsd', async () => {
    const host = new RecordingSessionHost();
    const chat = new StepInChat({
      host: () => host,
      conversations: () => new FakeConversationStore(),
      anchors: () => ({ get: () => Promise.resolve(runAnchor()) }),
      log: () => new FakeAgentSessionLog(createInMemoryStore()),
      stepIns: () => new TestStepIns(),
      agentOf: hostedAgentOf,
      logger: silentLogger,
    });
    const conversationId = headlessRunConversationId(RUN_KEY) ?? 'conv-run';
    const view: ConversationView = {
      id: conversationId,
      purpose: 'headless_run',
      type: 'activity_record',
      ref: {},
      customerId: CUSTOMER,
      openedBy: ADA,
      state: 'open',
      sessionKey: RUN_KEY,
      live: false,
    };

    await chat.open(view, 'What are you doing?');

    const open = host.lastOpen(RUN_KEY);
    expect(open.agentId).toBe(CATALOG_AGENT_IDS.claudeChain);
    expect(open.params.maxTurns).toBe(TODAY.turns.hosted.stepInChat);
    expect(open.maxBudgetUsd).toBe(TODAY.held.hostedBudgetUsd.stepInChat);
  });

  // Seam: what the session host is handed (RecordingSessionHost), through `RunCopyChat.start`.
  it('RunCopyChat: the copy is handed sessions.maxTurns, and the run agent’s maxBudgetUsd', async () => {
    const host = new RecordingSessionHost();
    const copy = new RunCopyChat({
      host: () => host,
      conversations: () => new FakeConversationStore(),
      anchors: () => ({ get: () => Promise.resolve(runAnchor()) }),
      agentOf: hostedAgentOf,
      newId: () => 'conv-copy',
      logger: silentLogger,
    });

    await copy.start({
      stepInId: 'step-in-1',
      changeRequestId: '0c0c0c0c-0000-4000-8000-000000000007',
      activityRecordId: 'rec-1',
      runKey: RUN_KEY,
      by: ADA,
    });

    const open = host.lastOpen('run-copy:conv-copy');
    expect(open.agentId).toBe(CATALOG_AGENT_IDS.claudeChain);
    expect(open.params.maxTurns).toBe(TODAY.turns.hosted.runCopy);
    expect(open.maxBudgetUsd).toBe(TODAY.held.hostedBudgetUsd.runCopy);
  });
});

// ── budgetRefusal ───────────────────────────────────────────────────────────

describe('budgetRefusal on a metered and an unmetered agent', () => {
  it('a ceiling on a metered (keyed) entry is allowed; on a free one it is refused', () => {
    expect(
      budgetRefusal({ modelEntryId: 'e-1', metered: true, harness: 'dsh', maxBudgetUsd: 5 }),
    ).toBe(TODAY.held.budgetRefusal.meteredWithCeiling);
    expect(
      budgetRefusal({ modelEntryId: 'e-1', metered: false, harness: 'dsh', maxBudgetUsd: 5 }),
    ).toBe(TODAY.held.budgetRefusal.unmeteredWithCeiling);
  });

  it('with no entry: the harness decides — Claude Code takes a ceiling, dsh does not', () => {
    expect(
      budgetRefusal({
        modelEntryId: null,
        metered: false,
        harness: 'claude_code',
        maxBudgetUsd: 10,
      }),
    ).toBe(TODAY.held.budgetRefusal.claudeNoEntryWithCeiling);
    expect(
      budgetRefusal({ modelEntryId: null, metered: false, harness: 'dsh', maxBudgetUsd: 5 }),
    ).toBe(TODAY.held.budgetRefusal.dshNoEntryWithCeiling);
  });

  it('no ceiling is always allowed; a ceiling of nothing never is', () => {
    expect(
      budgetRefusal({ modelEntryId: 'e-1', metered: false, harness: 'dsh', maxBudgetUsd: null }),
    ).toBe(TODAY.held.budgetRefusal.noCeiling);
    expect(
      budgetRefusal({ modelEntryId: 'e-1', metered: true, harness: 'dsh', maxBudgetUsd: 0 }),
    ).toBe(TODAY.held.budgetRefusal.zeroCeiling);
  });
});

// ── activity_records.caps ───────────────────────────────────────────────────

// The smallest Prisma surface the executor needs to reach the agent, keeping every `caps` it
// writes. The row it creates is mirrored into the in-memory store.
const recordRow = (id: string): { id: string; attemptNumber: number } => ({ id, attemptNumber: 1 });

function recordingPrisma(harness: TestHarness, written: unknown[]): PrismaClient {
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
      update: (args: { where: { id: string }; data: { caps?: unknown } }) => {
        if (args.data.caps !== undefined) written.push(args.data.caps);
        return Promise.resolve(recordRow(args.where.id));
      },
    },
  } as unknown as PrismaClient;
}

describe('activity_records.caps for a change request with no override', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  // The seeded solution_architect step, on the seeded agent through a repository assignment; the
  // agent stops the attempt, and the failure path writes the caps it ran under.
  it.each(HEADLESS_PROFILES)('%s: the caps the attempt ran under', async (profile) => {
    const agent = seededAgent(row(SEEDED_ON, profile));
    const now = new Date();
    harness.store.agents.set(agent.id, agent);
    harness.store.activityAgents.set('aa-caps', {
      id: 'aa-caps',
      activityType: 'solution_architect',
      agentId: agent.id,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      assuranceLevel: null,
      source: 'operator',
      clientId: null,
      customerId: null,
      repositoryId: TEST_IDS.repositoryId,
      changeRequestId: null,
      panelMemberIds: [],
      createdAt: now,
      updatedAt: now,
    });
    const cr = await createCrWithBranch(
      {
        repositoryId: TEST_IDS.repositoryId,
        title: 'Pin the caps',
        requirements: '# Pin the caps\n',
      },
      'tester',
    );
    let ran: AgentConfig | undefined;
    (getAgentFactory() as FakeAgentFactory).registerCreator(
      `headless:${agent.harness}`,
      (config) => {
        ran = config;
        return {
          execute: (): Promise<AgentResult> => Promise.reject(new Error('stop here')),
        };
      },
    );
    const written: unknown[] = [];
    const executor = executorOver(
      new FakeEventPublisher(harness.store),
      recordingPrisma(harness, written),
    );

    await expect(
      executor.execute(
        {
          correlationId: `corr_${fakeUuid()}`,
          activityType: 'solution_architect',
          changeRequestId: cr.id,
        },
        {},
      ),
    ).rejects.toThrow('stop here');

    expect(ran?.id).toBe(agent.id);
    expect(written).toStrictEqual([
      {
        maxTurns: row(TODAY.turns.activityRecord, profile),
        // 2.5: the key the effective cap came from.
        maxTurnsSetting: row(TODAY.turns.activityRecordSetting, profile),
        ...row(TODAY.held.activityRecord, profile),
      },
    ]);
  });
});
