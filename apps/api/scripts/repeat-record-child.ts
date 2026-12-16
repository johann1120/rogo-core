// One execution of `repeat:test --record` (_plans/design-review-rework/verified-review-cycle.md,
// 0.4), in a process of its own: `repeatability.ts` starts it with DATABASE_URL on a scratch
// database cloned from the rewound one, REDIS_URL on a logical database of its own and Temporal
// away from any copied run, and the CR's worktree already sitting in the git sandbox at the round's
// head.
//
//   tsx scripts/repeat-record-child.ts <spec.json>
//
// It wires the real infrastructure and runs the activity through the real executor, exactly as the
// workflow would — with one seam: the agent factory is wrapped, so the context the executor
// gathered is fingerprinted the moment it reaches the agent. A dry run stops there, before any
// model is called. A real run is refused there when its agent is a stand-in (Null, a replay, a
// script) or its input hash is not the expected one, and otherwise goes on to the real agent.
// The result is written to the spec's `resultPath`; stdout is the run's own log.

/* eslint-disable security/detect-non-literal-fs-filename -- spec and result paths come from the parent */

import { readFileSync, writeFileSync } from 'node:fs';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { AgentConfig, AgentContext } from '../src/agent-execution/core/domain/agent.js';
import { getActivityAssignmentService } from '../src/agent-execution/core/ports/ActivityAssignmentService.port.js';
import {
  getAgentFactory,
  registerAgentFactory,
} from '../src/agent-execution/core/ports/AgentFactory.port.js';
import type { ExecuteActivityInput } from '../src/change-requests/core/domain/inputs.js';
import { getActivityExecutor } from '../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getPromptResolver } from '../src/change-requests/core/ports/PromptResolver.port.js';
import {
  SECTION_SEPARATOR,
  userMessageSections,
} from '../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import {
  type InfrastructureHandles,
  wireInfrastructurePorts,
} from '../src/infrastructure/wiring.js';
import { sha256 } from '../src/shared/core/domain/content-digest.js';
import { getGitService } from '../src/shared/core/ports/GitService.port.js';
import {
  contextDigestOf,
  digestOf,
  fingerprintOf,
  type InputFingerprint,
  inputDigestOf,
  inputRefusal,
  type PromptBytesRecord,
  type RunAgent,
  standInReason,
} from './repeat-record.js';
import { worktreeFacts } from './repeat-record-sandbox.js';

export interface ChildSpec {
  mode: 'dry' | 'run';
  input: ExecuteActivityInput;
  repositoryId: string;
  // The recorded agent, pinned at change-request scope before the run.
  agentId: string;
  // Where the sandbox put the CR worktree; the run must resolve to it.
  worktree: string;
  // The measurement's sandbox folder, left out of the context's digest.
  sandboxRoot: string;
  // A real run's expected input; null for a dry run (it establishes it).
  expected: InputFingerprint | null;
  resultPath: string;
}

export interface ChildSession {
  harness: string | null;
  model: string | null;
  status: string;
  promptHash: string | null;
  promptBytes: PromptBytesRecord | null;
}

export interface ChildResult {
  // `stopped`: a dry run reached the agent and stopped there; `ran`: a real run went through the
  // agent; `refused`: a real run was refused before its agent; `failed`: anything else.
  outcome: 'stopped' | 'ran' | 'refused' | 'failed';
  seconds: number;
  error?: string;
  refusal?: string;
  // Why the agent is no model's answer, whatever the mode (a dry run reports it, a real run refuses).
  standIn?: string | null;
  fingerprint?: InputFingerprint;
  // The context component per top-level key, so a moved `context` names the key that moved.
  contextKeys?: Record<string, string>;
  rebuilt?: { promptHash: string; templateSha: string; promptBytes: PromptBytesRecord };
  agent?: RunAgent & { id: string; name: string; effort: string | null };
  worktreeHead?: string;
  record?: {
    inputData: unknown;
    caps: unknown;
    headAtStart: string | null;
    status: string;
    errorMessage: string | null;
    outputData: unknown;
  } | null;
  sessions?: ChildSession[];
  resultStatus?: string;
  outputData?: unknown;
}

interface Captured {
  fingerprint?: InputFingerprint;
  contextKeys?: Record<string, string>;
  rebuilt?: ChildResult['rebuilt'];
  agent?: ChildResult['agent'];
  standIn?: string | null;
  refusal?: string;
  stopped?: boolean;
}

class StopBeforeModel extends Error {
  override readonly name = 'StopBeforeModel';
}

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

// The parts of one execution's input the context does not carry: the worktree it reads, the CR's
// state projection and frozen facts, and the executor input itself.
async function baseComponents(
  handles: InfrastructureHandles,
  spec: ChildSpec,
): Promise<{ components: Record<string, string>; worktreeHead: string }> {
  const facts = await worktreeFacts(spec.worktree);
  if (facts.status !== '')
    throw new Error(`the sandbox worktree is not clean before the run:\n${facts.status}`);
  const [cr] = await handles.prisma.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT title, slug, cr_number, kind, assurance_level_pin, requirements, base_sha, metadata,
            settings_snapshot, definition_hash, feature_branch_name, target_branch,
            (SELECT d.doc->>'currentRunId' FROM change_requests.cr d WHERE d.cr_id = c.id) AS current_run_id
       FROM change_requests.change_requests c WHERE c.id = $1::uuid`,
    spec.input.changeRequestId,
  );
  const [state] = await handles.prisma.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT (doc->'progress'->'state'->>'generation')::int AS generation,
            (doc->'progress'->'state'->>'seq')::int AS seq, doc->'progress'->'state' AS state
       FROM change_requests.cr WHERE cr_id = $1::uuid AND doc ? 'progress'`,
    spec.input.changeRequestId,
  );
  return {
    components: {
      worktree: digestOf(facts),
      changeRequest: digestOf(cr ?? null),
      crState: digestOf(state ?? null),
      input: inputDigestOf(spec.input),
    },
    worktreeHead: facts.head,
  };
}

async function fingerprintRun(
  config: AgentConfig,
  context: AgentContext,
  base: Record<string, string>,
  sandboxRoot: string,
): Promise<Pick<Captured, 'fingerprint' | 'contextKeys' | 'rebuilt'>> {
  const system = await getPromptResolver().resolveWithMeta(context.activityType, context);
  const sections = userMessageSections(context);
  const message = sections.map((s) => s.text).join(SECTION_SEPARATOR);
  const bySection = new Map<string, number>();
  for (const s of sections) bySection.set(s.name, (bySection.get(s.name) ?? 0) + bytes(s.text));
  return {
    fingerprint: fingerprintOf({
      ...base,
      systemPrompt: sha256(system.text),
      userMessage: sha256(message),
      context: contextDigestOf(context as unknown as Record<string, unknown>, sandboxRoot),
      agent: digestOf(config),
    }),
    contextKeys: Object.fromEntries(
      Object.entries(context as unknown as Record<string, unknown>).map(([key, value]) => [
        key,
        contextDigestOf({ [key]: value }, sandboxRoot),
      ]),
    ),
    rebuilt: {
      promptHash: system.promptHash,
      templateSha: system.templateSha,
      promptBytes: {
        userMessage: bytes(message),
        systemPrompt: bytes(system.text),
        sections: Object.fromEntries(bySection),
      },
    },
  };
}

// The agent factory, wrapped: every agent the executor creates is fingerprinted, checked and —
// on a dry run — stopped before it calls a model.
function wrapAgentFactory(spec: ChildSpec, base: Record<string, string>, captured: Captured): void {
  const real = getAgentFactory();
  registerAgentFactory({
    registerCreator: (key, creator) => {
      real.registerCreator(key, creator);
    },
    createAgent: (config) => {
      const agent = real.createAgent(config);
      return {
        execute: async (context) => {
          Object.assign(captured, await fingerprintRun(config, context, base, spec.sandboxRoot));
          captured.agent = {
            id: config.id,
            name: config.name,
            harness: config.harness,
            mode: config.mode,
            model: config.model,
            effort: config.effort,
          };
          captured.standIn = standInReason(config, process.env);
          if (spec.mode === 'dry') {
            captured.stopped = true;
            throw new StopBeforeModel('dry run: stopped before the model');
          }
          if (captured.standIn !== null) {
            captured.refusal = captured.standIn;
            throw new StopBeforeModel(`refused: ${captured.standIn}`);
          }
          const moved =
            spec.expected === null || captured.fingerprint === undefined
              ? 'no expected input hash was handed to a real run'
              : inputRefusal(spec.expected, captured.fingerprint);
          if (moved !== null) {
            captured.refusal = moved;
            throw new StopBeforeModel(`refused: ${moved}`);
          }
          return agent.execute(context);
        },
      };
    },
  });
}

async function afterRun(
  handles: InfrastructureHandles,
  recordId: string,
): Promise<Pick<ChildResult, 'record' | 'sessions'>> {
  const [record] = await handles.prisma.$queryRawUnsafe<
    {
      input_data: unknown;
      caps: unknown;
      head_at_start: string | null;
      status: string;
      error_message: string | null;
      output_data: unknown;
    }[]
  >(
    `SELECT input_data, caps, head_at_start, status, error_message, output_data
       FROM change_requests.activity_records WHERE id = $1::uuid`,
    recordId,
  );
  const sessions = await handles.prisma.$queryRawUnsafe<
    {
      harness: string | null;
      model: string | null;
      status: string;
      prompt_hash: string | null;
      prompt_bytes: unknown;
    }[]
  >(
    `SELECT harness, model, status, prompt_hash, metadata->'promptBytes' AS prompt_bytes
       FROM agent_execution.agent_sessions WHERE activity_record_id = $1::uuid ORDER BY started_at`,
    recordId,
  );
  return {
    record:
      record === undefined
        ? null
        : {
            inputData: record.input_data,
            caps: record.caps,
            headAtStart: record.head_at_start,
            status: record.status,
            errorMessage: record.error_message,
            outputData: record.output_data,
          },
    sessions: sessions.map((s) => ({
      harness: s.harness,
      model: s.model,
      status: s.status,
      promptHash: s.prompt_hash,
      promptBytes: s.prompt_bytes ?? null,
    })),
  };
}

function outcomeOf(captured: Captured, error: string | undefined): ChildResult['outcome'] {
  if (captured.stopped === true) return 'stopped';
  if (captured.refusal !== undefined) return 'refused';
  return error === undefined && captured.fingerprint !== undefined ? 'ran' : 'failed';
}

async function runChild(spec: ChildSpec, handles: InfrastructureHandles): Promise<ChildResult> {
  const started = Date.now();
  const seconds = (): number => Math.round((Date.now() - started) / 1000);
  const resolved = await getGitService().resolveWorktreePath(
    spec.repositoryId,
    spec.input.changeRequestId,
  );
  if (resolved !== spec.worktree)
    throw new Error(`the CR resolves to worktree ${resolved}, not the sandbox's ${spec.worktree}`);
  await getActivityAssignmentService().upsert({
    activityType: spec.input.activityType,
    agentId: spec.agentId,
    scopeLevel: 'change_request',
    scopeId: spec.input.changeRequestId,
  });
  const base = await baseComponents(handles, spec);
  const captured: Captured = {};
  wrapAgentFactory(spec, base.components, captured);

  let resultStatus: string | undefined;
  let outputData: unknown;
  let error: string | undefined;
  try {
    const { result } = await getActivityExecutor().execute(spec.input);
    resultStatus = result.status;
    outputData = result.outputData;
  } catch (error_) {
    error = errorMessage(error_);
  }
  const recordId = spec.input.recordId ?? '';
  const after = await afterRun(handles, recordId);
  const outcome = outcomeOf(captured, error);
  return {
    outcome,
    seconds: seconds(),
    ...(error !== undefined && outcome === 'failed' && { error }),
    ...(captured.refusal !== undefined && { refusal: captured.refusal }),
    ...(captured.standIn !== undefined && { standIn: captured.standIn }),
    ...(captured.fingerprint !== undefined && { fingerprint: captured.fingerprint }),
    ...(captured.contextKeys !== undefined && { contextKeys: captured.contextKeys }),
    ...(captured.rebuilt !== undefined && { rebuilt: captured.rebuilt }),
    ...(captured.agent !== undefined && { agent: captured.agent }),
    worktreeHead: base.worktreeHead,
    ...after,
    ...(resultStatus !== undefined && { resultStatus }),
    ...(outputData !== undefined && { outputData }),
  };
}

async function shutdown(handles: InfrastructureHandles | undefined): Promise<void> {
  if (handles === undefined) return;
  const steps: (() => unknown)[] = [
    () => handles.stopEventDelivery(),
    () => handles.database.close(),
    () => {
      handles.redisClient.disconnect();
    },
    () => handles.temporalConnection.close(),
    // The loopback host for ACP session tools listens from wiring on; left open, it keeps the
    // process alive after the result is written.
    () => handles.sessionToolHost.close(),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch {
      // shutting down — the result is already written
    }
  }
}

async function main(): Promise<void> {
  const specPath = process.argv.slice(2).find((arg) => arg !== '--');
  if (specPath === undefined) {
    console.error('usage: tsx scripts/repeat-record-child.ts <spec.json>');
    process.exit(2);
  }
  const spec = JSON.parse(readFileSync(specPath, 'utf8')) as ChildSpec;
  let handles: InfrastructureHandles | undefined;
  let result: ChildResult;
  try {
    handles = await wireInfrastructurePorts();
    result = await runChild(spec, handles);
  } catch (error) {
    result = { outcome: 'failed', seconds: 0, error: errorMessage(error) };
  }
  writeFileSync(spec.resultPath, JSON.stringify(result, null, 2), 'utf8');
  await shutdown(handles);
  process.exit(0);
}

// Imported by nothing but its own run; guarded like the other scripts a spec might load.
if (process.argv[1]?.endsWith('repeat-record-child.ts') === true) await main();
