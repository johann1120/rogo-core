// G4 — golden-trace eval harness (deterministic core). A golden fixture is a
// recorded SDK message stream + the resolved-prompt context + the expected
// output shape/metrics. Replaying it through the SAME fold + parse the
// production runner uses — with NO model and NO SDK package — turns "a prompt
// edit / parser change silently degraded the agent" into a red assertion.
// The LLM-as-judge grader (scripts/eval-golden.ts) layers on top of this, on
// Claude Code and the operator's subscription (its own lane).

import {
  crBranch,
  crDocsDirRel,
  stepKey,
} from '../../../../change-requests/core/deliverables/index.js';
import type { ActivityOutputShape } from '../../../../change-requests/core/domain/activity-output.js';
import { parseByRole } from '../../../../change-requests/infrastructure/agents/execution/output-parsers.js';
import type { AgentContext, AgentStatus } from '../../../core/domain/agent.js';
import { agentConfigFromProfile } from '../../../core/domain/mapAgentToConfig.js';
import { GOLDEN_EVAL_PROFILE } from '../../../core/domain/profile-catalog.js';
import type { RunParams, RunResult } from '../../../core/ports/HeadlessAgentRunner.port.js';
import { foldSdkMessages, type SdkMessage } from '../harnesses/claude-code/ClaudeAgentSdkRunner.js';

// The subset of AgentContext parseByRole reads, with everything else defaulted.
export interface GoldenContext {
  activityRole: string;
  activityOutputShape: string;
  changeRequestNumber?: number;
  changeRequestSlug?: string;
  worktreePath?: string;
  crDocsDir?: string;
}

export interface GoldenExpectation {
  status: AgentStatus;
  shape: ActivityOutputShape;
  stopReason: RunResult['stopReason'];
  minTurns?: number;
  maxTurns?: number;
  // Tool names that MUST appear across the run.
  requiredTools?: string[];
}

export interface GoldenFixture {
  name: string;
  params: RunParams;
  context: GoldenContext;
  messages: SdkMessage[];
  expect: GoldenExpectation;
  // G4 LLM-judge lane (scripts/eval-golden.ts) scores the replayed output text
  // against this rubric. Ignored by the deterministic lane.
  rubric?: string;
}

export interface GoldenEvalResult {
  name: string;
  passed: boolean;
  failures: string[];
  // Captured behavioural signals — fed to the LLM grader + the drift baseline.
  finalText: string;
  status: string;
  shape: string;
  stopReason: string;
  numTurns: number;
  toolNames: string[];
  tokensInput: number;
  tokensOutput: number;
}

const SILENT = {
  warn: () => {
    /* no-op */
  },
};

function buildContext(c: GoldenContext): AgentContext {
  const worktreePath = c.worktreePath ?? '/data/wt/cr-1';
  return {
    correlationId: 'golden',
    activityType: 'golden',
    activityRecordId: 'golden',
    changeRequestId: 'golden',
    changeRequestNumber: c.changeRequestNumber ?? 1,
    changeRequestTitle: 'golden',
    changeRequestSlug: c.changeRequestSlug ?? 'golden',
    changeRequestBranch: crBranch(c.changeRequestNumber ?? 1, c.changeRequestSlug ?? 'golden'),
    repositoryId: 'golden',
    repositoryName: 'golden',
    structuredContract: null,
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    worktreePath,
    crDocsDir: c.crDocsDir ?? `${worktreePath}/${crDocsDirRel(1, 'golden')}`,
    stepKey: stepKey('golden', 1),
    activityRole: c.activityRole,
    activityOutputShape: c.activityOutputShape,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile(GOLDEN_EVAL_PROFILE, {
      id: 'golden',
      name: 'golden',
      type: 'model',
    }),
  };
}

export function runGoldenFixture(fx: GoldenFixture): GoldenEvalResult {
  const acc = foldSdkMessages(fx.messages, fx.params, SILENT);
  const parsed = parseByRole(buildContext(fx.context), acc.finalText);
  const toolNames = acc.turns.flatMap((t) => t.toolCalls.map((c) => c.name));

  const failures: string[] = [];
  const got = parsed.outputData.shape;
  if (parsed.status !== fx.expect.status) {
    failures.push(`status: expected ${fx.expect.status}, got ${parsed.status}`);
  }
  if (got !== fx.expect.shape) {
    failures.push(`shape: expected ${fx.expect.shape}, got ${got}`);
  }
  if (acc.stopReason !== fx.expect.stopReason) {
    failures.push(`stopReason: expected ${fx.expect.stopReason}, got ${acc.stopReason}`);
  }
  if (fx.expect.minTurns !== undefined && acc.numTurns < fx.expect.minTurns) {
    failures.push(`numTurns ${String(acc.numTurns)} < min ${String(fx.expect.minTurns)}`);
  }
  if (fx.expect.maxTurns !== undefined && acc.numTurns > fx.expect.maxTurns) {
    failures.push(`numTurns ${String(acc.numTurns)} > max ${String(fx.expect.maxTurns)}`);
  }
  for (const tool of fx.expect.requiredTools ?? []) {
    if (!toolNames.includes(tool)) failures.push(`required tool not used: ${tool}`);
  }

  return {
    name: fx.name,
    passed: failures.length === 0,
    failures,
    finalText: acc.finalText,
    status: parsed.status,
    shape: got,
    stopReason: acc.stopReason,
    numTurns: acc.numTurns,
    toolNames,
    tokensInput: acc.usage.inputTokens,
    tokensOutput: acc.usage.outputTokens,
  };
}
