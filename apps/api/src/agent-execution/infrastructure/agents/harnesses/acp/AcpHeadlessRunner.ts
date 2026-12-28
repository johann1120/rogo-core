import type { TurnEndSnapshot } from '../../../../core/ports/HeadlessAgentRunner.port.js';

// The one headless runner for every ACP harness (design §5, H5; plan B3 §4):
// the same session, with an auto-answering permission policy and no owner.
//
// Headless policy: a built-in tool the run allows (`allowedTools`, or
// everything when unset) is allowed once; anything else is rejected — the
// agent tells the model the operator rejected it. `maxTurns` counts
// `tool_call` updates and cancels at the cap, reported as `max_turns` (B1
// check 8b). An owner ask rejects correctively (`headlessOwnerAnswerRejector`).
//
// A run is one prompt, plus a follow-up on the SAME session each time the
// caller's `onTurnEnd` says the run is not finished (headless-completion-
// checks), up to `maxFollowUps`, and at most one more each when
// `softDeadlineAt` passes or `softMaxTurns` is reached mid-prompt. Every prompt gets its own captured turn; caps count
// across all of them.
//
// A run with a `decisionContext` tells the shadow tool-call guard each Bash,
// Write or Edit call after it is folded (jev pilots 6.2,
// core/decide/agent-loop/tool-guard.ts). The guard only records: the
// permission policy, the caps and the follow-ups are untouched, and nothing it
// does — slow, failing or saturated — reaches the run.
//
// A prompt whose model call failed upstream (`LaunchProfile.upstreamError`) is
// re-prompted on the same session, at most `maxUpstreamRetries` times
// (the registry default when the run names none) and never after a submit
// was accepted (pipeline-efficiency #5). A run that still
// dies throws `HeadlessRunError`, carrying what it had done — its turns and
// the model requests the harness recorded — so a failed step is not also an
// unmeasured one.

import { errorMessage, rpcErrorText } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import {
  type GuardedCall,
  type ToolCallGuard,
  toolCallGuardFor,
} from '../../../../../change-requests/core/decide/agent-loop/tool-guard.js';
import { ActivityCancelledError } from '../../../../../change-requests/core/domain/cancellation.js';
import { isSubmitCall } from '../../../../../change-requests/core/domain/submit-evidence.js';
import {
  type ErrorClass,
  FAILOVER_CLASSES,
  ProviderUnavailableError,
} from '../../../../../models/core/domain/providers/errors.js';
import { modelRefOf } from '../../../../../models/core/domain/providers/provider.js';
import type { ModelRoute } from '../../../../../models/core/domain/providers/route.js';
import { ProviderRouteError } from '../../../../../models/core/domain/providers/route.js';
import type { UsageSnapshot } from '../../../../../models/core/domain/subscriptions/subscription.js';
import type { IModelRequestPricer } from '../../../../../models/core/ports/ModelRequestPricer.port.js';
import type { IProviderProbe } from '../../../../../models/core/ports/ProviderProbe.port.js';
import type { IProviderRegistry } from '../../../../../models/core/ports/ProviderRegistry.port.js';
import { ACP_MAX_UPSTREAM_RETRIES } from '../../../../../platform/core/domain/settings/harnesses.js';
import { withRunContext } from '../../../../../run-context.js';
import { DomainError } from '../../../../../shared/core/domain/errors.js';
import {
  toolCategoryFor,
  toolLabelFor,
} from '../../../../core/agent-sessions/session-event-envelope.js';
import type {
  CapturedToolCall,
  CapturedTurn,
  ModelRequest,
  ShellObservation,
  TokenUsage,
  TranscriptEntry,
} from '../../../../core/domain/agent.js';
import type { HarnessId } from '../../../../core/domain/execution-profile.js';
import type { SessionBaseline } from '../../../../core/domain/session-anchor.js';
import {
  KEEPS_NO_TRANSCRIPT,
  type TranscriptRead,
} from '../../../../core/domain/session-transcript.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  ResumeRefusedError,
  type RunFailure,
  type RunParams,
  type RunResult,
  type TranscriptRun,
  withHostStop,
} from '../../../../core/ports/HeadlessAgentRunner.port.js';
import { withRunPartial } from '../../../../core/ports/run-partial.js';
import { headlessOwnerAnswerRejector } from '../../../../core/ports/session-tools.js';
import { inputBytesOf, logSubmit, logToolEnded, runFrameOf } from '../run-lines.js';
import {
  AcpClient,
  type AcpSpawn,
  leashedAcpSpawn,
  type PermissionRequest,
  type PermissionResponse,
  type SessionNotification,
} from './AcpClient.js';
import {
  assertAnswers,
  launchRunFor,
  rawInputOf,
  selectOption,
  sessionToolsFor,
} from './AcpSession.js';
import { foldUpdate } from './fold.js';
import {
  defaultShellCall,
  type LaunchProfile,
  promptWithInstructions,
  type RecordedSession,
  type ReportedToolCall,
} from './launch-profile.js';
import { PromptInputTooLargeError } from './prompt-input.js';
import type { HostedTools, SessionToolHttpHost } from './SessionToolHttpHost.js';

export interface AcpHeadlessConfig {
  readonly profile: LaunchProfile;
  // The harness owns its model access: its declaration says `modelApis: []`
  // (`ownsModelAccess`, core/domain/execution-profile.ts) — it reaches its
  // vendor itself on its own login. Such a run resolves no route, probes no
  // provider and has no entry chain to fail over along; the harness is handed
  // `route: null` (subscription-fallback D3). The composition root reads it off
  // the declaration; absent means routed.
  readonly ownsModelAccess?: boolean;
  // Where a run's model is routed: the provider registry
  // (`IProviderRegistry`), read when the run starts.
  readonly routes: Pick<IProviderRegistry, 'route' | 'entryById'>;
  // Whether the route's provider answers, asked before the spawn (D11).
  // Optional: without it the harness finds out for itself.
  readonly probe?: Pick<IProviderProbe, 'probe'>;
  // Prices each request as it lands, for the live budget (D9, Phase 4c).
  // Optional: without it `maxBudgetUsd` is not watched while a run goes.
  readonly pricer?: () => Pick<IModelRequestPricer, 'price'> | null;
  // How often the live budget reads the harness's record; 10 s by default.
  readonly budgetPollMs?: number;
  // How long the live budget may go without a good read of the spend before a limited run is
  // stopped as unenforceable; 60 s by default (run-logging 3.5). The specs' seam.
  readonly budgetUnreadableMs?: number;
  // The preset version a route's entry is designated at (D8, plan 3.3): a
  // provider cannot pin one, so the run records which it started under.
  // Optional: without it no version is recorded.
  readonly presetVersion?: (route: ModelRoute) => Promise<string | null>;
  readonly host: SessionToolHttpHost;
  readonly dataDir: string;
  readonly spawn?: AcpSpawn;
}

interface Accumulator {
  usage: TokenUsage;
  costUsd: number | null;
  toolCalls: number;
  transcript: TranscriptEntry[];
  // One per prompt; the last is the one being filled.
  turns: CapturedTurn[];
  // A look-only run (`RunParams.lookOnly`): each of its turns says so, for the turn audit.
  lookOnly: boolean;
  // The calls the permission policy denied, by id: each captured call says so.
  denied: Set<string>;
  pending: Map<string, CapturedToolCall>;
  // toolCallId → when its `tool.started` went to the run's thread (`RunParams.onEvent`).
  toolStartedAt: Map<string, number>;
  // The CURRENT prompt's text, reset at every prompt.
  finalText: string;
  // The assistant message still being streamed: its transcript entry, which the next text chunk
  // extends. A streaming agent (codex-acp) sends one `agent_message_chunk` per delta, dsh one per
  // message; a tool call or a new prompt closes it. Without the join `finalText` held only the
  // last delta, and the obligation judge's JSON answer never parsed (01's by-hand run, step 9).
  openText: TranscriptEntry | null;
  capped: boolean;
  // Consecutive refused submits. Reset by an accepted one, because a run that
  // repairs its payload is working, not looping.
  rejectedSubmits: number;
  carriedRefusalsPending: number;
  // Every submit the run made, and every one refused, for the run's end line.
  submits: number;
  refusedSubmits: number;
  // Which ceiling Rogo itself cancelled on, so `stopReasonOf` can say which.
  cappedOn: 'max_turns' | 'rejected_submits' | 'budget' | 'gate_defect' | null;
  // The live budget's running total, in USD, and the requests it has priced
  // (by their index in the session) — D9, Phase 4c.
  liveCostUsd: number;
  priced: Set<number>;
  // Whether the gate accepted a submit. After one the deliverable exists, and
  // a failed model call is the run's problem, not the step's — nothing is
  // re-prompted past it.
  submitAccepted: boolean;
  // Prompts re-sent because the model call failed upstream.
  upstreamRetries: number;
  // A person stepped in and Rogo cancelled the prompt at a boundary (04-join-any-session).
  steppedIn: boolean;
  // A RESUMED drive's baseline: what the harness's record held before this drive's first prompt
  // (01-session-resume, Decision 4). Its requests are history — never priced live, never
  // recorded again — and its usage is taken off the record's total. Null on a fresh drive.
  baseline: SessionBaseline | null;
}

// The harness process the run is talking to, and the route it was started on
// (`run`): replaced together when the run fails over (D7).
interface Live {
  client: AcpClient;
  route: ModelRoute | undefined;
  // Every route this run was started on, by `<provider>/<served name>` — what
  // a recorded request names — so each request can say which entry it was
  // sent for (D7).
  readonly routes: Map<string, ModelRoute>;
  // The preset version each of those routes started under, by the same key,
  // read beside the spawn and awaited only when the result is built (D8).
  readonly versions: Map<string, Promise<string | null>>;
}

function keyOf(route: ModelRoute): string {
  return `${route.providerId}/${route.servedName}`;
}

async function presetVersionsOf(live: Live): Promise<Map<string, string | null>> {
  const read = await Promise.all(
    [...live.versions].map(async ([key, version]) => [key, await version] as const),
  );
  return new Map(read);
}

// A limited run whose spend cannot be read is stopped after this many failed reads in a row, or
// this long without a good one (run-logging 3.5).
const BUDGET_UNREADABLE_READS = 3;
const BUDGET_UNREADABLE_MS = 60_000;

// What a prompt is, on its `harness.run.prompt` line.
type PromptKind = 'initial' | 'follow_up' | 'nudge' | 'note' | 'retry' | 'failover';

function promptKindOf(next: { followUp: boolean; turnEnd: boolean }): PromptKind {
  if (next.turnEnd) return 'follow_up';
  return next.followUp ? 'nudge' : 'note';
}

// What the run's end line says it did, however it ended.
interface RunEnded {
  stopReason: string;
  costUsd: number | null;
  followUps: number | null;
  usage: TokenUsage | null;
  requests: number | null;
}

// What the model is told on the first prompt after a failover: the session is
// the same one, resumed on another model of the same family, so the task and
// everything it already did stand.
const FAILOVER_PROMPT =
  'The model call before this one failed on its provider, and this session has moved to ' +
  'another model of the same family. Your task and the work so far are unchanged — the ' +
  'files you changed are still changed. Carry on from where you were.';

// The run's first prompt: the caller's, with the activity's instructions at its
// head for a harness that takes them nowhere else (`instructionsInPrompt`) — not on a resumed
// drive, whose session already holds them (01-session-resume).
function firstPrompt(params: RunParams, profile: LaunchProfile): string {
  return promptWithInstructions(
    profile,
    params.prompt,
    params.systemPromptAppend,
    params.resume !== undefined,
  );
}

// The prompt that resumes a session whose last model call failed. It names the
// failure so the model does not read the silence as its own turn ending.
function upstreamRetryPrompt(error: unknown): string {
  const reason = errorMessage(error);
  return (
    `Your last model call failed upstream, and nothing from it was received: ${reason}\n\n` +
    'Continue from where you left off: redo the step that failed, then carry on with the task.'
  );
}

// `PromptResponse.usage` — unstable in the ACP schema, so optional on every
// agent and absent on every cancelled turn (there is no final response to
// carry it). `usageFor` decides what stands in for it.
type ReportedUsage =
  | {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      cachedReadTokens?: number | null;
    }
  | null
  | undefined;

export class AcpHeadlessRunner implements IHeadlessAgentRunner {
  constructor(
    private readonly config: AcpHeadlessConfig,
    private readonly logger: Logger,
  ) {}

  // The run in its own frame (run-logging 3.2): its harness and who it is on every line written
  // while it goes — the runner's, the client's and every callee's — from the logger's mixin.
  run(params: RunParams): Promise<RunResult> {
    return withRunContext(runFrameOf(params, this.config.profile.id), () =>
      this.runInFrame(params),
    );
  }

  private async runInFrame(params: RunParams): Promise<RunResult> {
    const { profile } = this.config;
    const started = Date.now();
    const startedAt = new Date().toISOString();
    const acc: Accumulator = {
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      costUsd: params.authMode === 'none' ? 0 : null,
      toolCalls: 0,
      lookOnly: params.lookOnly === 'checked',
      denied: new Set(),
      transcript: [],
      turns: [],
      pending: new Map(),
      toolStartedAt: new Map(),
      finalText: '',
      openText: null,
      capped: false,
      rejectedSubmits: 0,
      carriedRefusalsPending: 0,
      submits: 0,
      refusedSubmits: 0,
      cappedOn: null,
      liveCostUsd: 0,
      priced: new Set(),
      submitAccepted: false,
      upstreamRetries: 0,
      steppedIn: false,
      baseline: null,
    };
    // What the run's narrative lines carry beyond the frame's ids (failure-logging-and-diagnosis
    // 4.2): the model, the attempt, the purpose.
    const runLog = runLogFields(params);
    // The run's one end line, written by the `finally` whatever ended it.
    let ended: RunEnded = {
      stopReason: 'error',
      costUsd: null,
      followUps: null,
      usage: null,
      requests: null,
    };
    const allowed = params.allowedTools === undefined ? null : new Set(params.allowedTools);
    const disallowed = new Set(params.disallowedTools);
    // The harness process, and the route it was started on. Both change when
    // the run fails over to the next entry of its chain (D7): dsh pins its
    // provider and model per process, so a new process is the only way to
    // switch, and everything below reaches the current one through here.
    // Under a session lease, each harness process of the drive — a failover's too — runs under
    // its own leash on the same lease (01-session-resume, Decision 1). A spec's own spawner (the
    // in-process fake's streams) is used as it is.
    const spawn: AcpSpawn | undefined =
      this.config.spawn ?? (params.leash === undefined ? undefined : leashedAcpSpawn(params.leash));
    const live: Live = {
      client: new AcpClient(profile, this.logger, spawn, params.correlationId),
      route: undefined,
      routes: new Map(),
      versions: new Map(),
    };
    let sessionId: string | undefined;
    let hosted: HostedTools | undefined;
    // The provider the run's model goes through, once resolved — named on the
    // run's result and on the line a dead run logs.
    let route: ModelRoute | undefined;
    const life = { exited: false };

    const policy = (request: PermissionRequest): Promise<PermissionResponse> => {
      const harnessName =
        request.toolCall.name ?? request.toolCall.title ?? request.toolCall.toolCallId;
      const name = profile.toolNames.get(harnessName) ?? harnessName;
      const allow = !disallowed.has(name) && (allowed === null || allowed.has(name));
      this.logger.info({ tool: name, allow }, 'acp.headless.permission');
      if (!allow) {
        acc.denied.add(request.toolCall.toolCallId);
        const asked = acc.pending.get(request.toolCall.toolCallId);
        if (asked !== undefined) asked.denied = true;
      }
      return Promise.resolve(selectOption(request, allow ? 'allow' : 'deny'));
    };

    // Armed once the session exists; the tool-call count reaches it through
    // `onUpdate`, the clock through its own timer.
    let nudges: Nudges | undefined;
    // A person stepping in: asked after every update, once the session exists.
    let stepInBoundary: (() => void) | undefined;
    // Stops the live budget's reads; set once the session exists.
    let budget: (() => void) | undefined;
    // The shadow tool-call guard (jev pilots 6.2): none without a decision
    // context. Told each tool call once it is folded, after the fact; nothing
    // it does reaches the run.
    const guard = toolCallGuardFor(params.decisionContext, {
      worktree: params.cwd,
      ...(params.additionalDirectories !== undefined && {
        readDirectories: params.additionalDirectories,
      }),
      ...(params.correlationId !== undefined && { correlationId: params.correlationId }),
    });
    const onUpdate = (notification: SessionNotification): void => {
      foldInto(
        acc,
        params,
        notification,
        (on) => {
          if (sessionId !== undefined) {
            logCapReached(this.logger, { ...runLog, sessionId }, on, acc, params);
            acc.capped = true;
            acc.cappedOn ??= on;
            void live.client.cancel(sessionId);
          }
        },
        () => {
          nudges?.fire('turn_budget');
        },
        { logger: this.logger, fields: { sessionId: sessionId ?? null } },
        profile,
      );
      if (guard !== null) {
        guardToolCall(guard, notification, acc, profile.toolNames, {
          logger: this.logger,
          fields: { sessionId: sessionId ?? null },
        });
      }
      stepInBoundary?.();
    };

    if (params.signal?.aborted) throw new ActivityCancelledError();
    const onAbort = (): void => {
      this.logger.info(
        { ...runLog, sessionId: sessionId ?? null, inPrompt: nudges?.inPrompt ?? false },
        'harness.run.cancel_requested',
      );
      if (sessionId !== undefined) void live.client.cancel(sessionId);
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    // Idempotent, and called on the happy path BEFORE the result is built:
    // `session/close` is what makes a harness flush its own session log, and
    // that log is where a run's real token counts and its model requests live
    // (`recordedSession`). The `finally` repeats it for every path that never
    // got there.
    let settled = false;
    // A process Rogo itself is closing: its exit is expected (the end of the run, a failover).
    let closing = false;
    const settle = async (): Promise<void> => {
      if (settled) return;
      settled = true;
      params.signal?.removeEventListener('abort', onAbort);
      if (hosted !== undefined) this.config.host.unregister(hosted);
      await (life.exited ? live.client.dispose() : live.client.close(sessionId));
    };

    // One start line and one end line per run (failure-logging-and-diagnosis 4.2).
    this.logger.info(runStartFields(params, runLog), 'harness.run.start');
    try {
      live.client.validatePromptInput(firstPrompt(params, profile));
      const { chain, first } = await this.startingRoute(params);
      if (first !== null) {
        route = first;
        live.route = first;
        live.routes.set(keyOf(first), first);
        this.readPresetVersion(live, first);
      }
      const callbacks = {
        onPermission: policy,
        onUpdate,
        onExit: (code: number | null, signal: NodeJS.Signals | null, stderrTail: string) => {
          life.exited = true;
          const midPrompt = nudges?.inPrompt ?? false;
          const fields = {
            ...runLog,
            sessionId: sessionId ?? null,
            code,
            signal,
            midPrompt,
            stderrTail,
          };
          this.logger[exitLevel(settled || closing, code, midPrompt)](
            fields,
            'harness.process.exited',
          );
        },
      };
      // Registered before the spawn: a harness that mounts Rogo's servers from
      // its own configuration (`mcpInConfig`) is told it at launch.
      hosted = this.hostTools(
        params,
        () => {
          acc.carriedRefusalsPending += 1;
        },
        (error) => {
          acc.capped = true;
          acc.cappedOn = 'gate_defect';
          this.logger.warn({ ...runLog, item: error.item }, 'harness.run.gate_defect');
          if (sessionId !== undefined) void live.client.cancel(sessionId);
        },
      );
      const run = launchRunFor(
        { ...params, permissionMode: params.permissionMode ?? 'default' },
        first,
        mountsOf(hosted),
      );
      await live.client.start(run, callbacks);
      const openSession = await this.openSession(live.client, params, hosted, acc, run, (id) => {
        sessionId = id;
      });
      this.logger.info(
        {
          ...runLog,
          sessionId: openSession,
          resumed: params.resume !== undefined,
          forked: params.forkSession === true,
          provider: route?.providerId ?? null,
          servedModel: route?.servedName ?? null,
          lookOnly: params.lookOnly === 'checked',
        },
        'harness.run.session_opened',
      );
      params.onProgress?.({ kind: 'init', turn: 0 });
      const sink = { logger: this.logger, fields: { ...runLog, sessionId: openSession } };
      const armed = armNudges(live, openSession, acc, params, sink);
      nudges = armed;
      stepInBoundary = armStepIn(live, openSession, acc, params, nudges, sink);
      budget = this.armBudget(live, openSession, acc, params);
      // Fail over to the next entry of the chain that answers (D7): close this
      // process — which flushes its session log — start the harness on that
      // entry, and resume the same session there. The counts in `acc`, the
      // nudges and the deadline are the run's, not the process's: they carry.
      const failOver = async (error: unknown): Promise<boolean> => {
        const from = live.route;
        if (from === undefined || !this.failsOver(error, acc, params, chain, from)) return false;
        const next = await this.nextAnswering(chain, from);
        if (next === null) return false;
        closing = true;
        await live.client.close(openSession).finally(() => {
          closing = false;
        });
        const client = new AcpClient(profile, this.logger, spawn, params.correlationId);
        const swapped = launchRunFor(
          { ...params, permissionMode: params.permissionMode ?? 'default' },
          next,
          mountsOf(hosted),
        );
        await client.start(swapped, callbacks);
        life.exited = false;
        const resumed = await client.resumeSession(openSession, params.cwd, mountsOf(hosted));
        await client.applyConfigOptions(resumed, swapped);
        live.client = client;
        live.route = next;
        live.routes.set(keyOf(next), next);
        this.readPresetVersion(live, next);
        route = next;
        this.logger.warn(
          {
            sessionId: openSession,
            from: `${from.providerId}/${from.servedName}`,
            to: `${next.providerId}/${next.servedName}`,
            errorClass: this.classOf(error),
          },
          'harness.run.failover',
        );
        return true;
      };
      // The prompts in the session's frame: every line from here on names it.
      const { response, reported, followUps } = await withRunContext(
        { sessionId: openSession },
        () => this.prompts(live, openSession, acc, params, startedAt, armed, failOver, sink),
      ).finally(() => {
        nudges?.disarm();
        budget?.();
      });
      params.onProgress?.({ kind: 'result', turn: acc.toolCalls });
      // A turn that ended because the caller stopped the run says so (`hostStop`, one-citation-
      // reader 1.4): on the result and on `harness.run.end`.
      const stopReason = withHostStop(
        this.stopReasonOf(response.stopReason, acc, openSession),
        params,
      );
      await settle();
      const result = await this.resultOf(acc, params, {
        sessionId: openSession,
        provider: route?.providerId ?? null,
        live,
        started,
        stopReason,
        reported,
        followUps,
      });
      ended = {
        stopReason,
        costUsd: result.totalCostUsd,
        followUps,
        usage: result.usage,
        requests: result.requests?.length ?? 0,
      };
      return result;
    } catch (error) {
      // What the run did before it stopped, read the same way a finished run's is — after the
      // close that flushes the harness's own record. Before a session there is nothing to
      // measure: no partial, never a zero.
      const partialOf = async (strict: boolean): Promise<RunResult | null> => {
        if (sessionId === undefined) return null;
        const read = async (): Promise<RunResult> => {
          await settle();
          return this.resultOf(acc, params, {
            sessionId: sessionId ?? '',
            provider: route?.providerId ?? null,
            live,
            started,
            stopReason: 'error',
            reported: undefined,
            followUps: 0,
          });
        };
        if (strict) return read();
        // A cancel or a refusal stays what it is: an unreadable record costs the numbers only.
        return read().catch((readError: unknown) => {
          this.logger.warn(
            { ...runLog, err: readError, sessionId: sessionId ?? null },
            'harness.run.partial_unreadable',
          );
          return null;
        });
      };
      // A cancelled or interrupted drive, and a refused one, keep their error's class — the
      // cancel is what Temporal and the session's driver read — with what they spent attached
      // (01-session-resume, Decision 4: an interrupted drive files its own spend).
      if (params.signal?.aborted) {
        ended = { ...ended, stopReason: 'cancelled', costUsd: acc.costUsd };
        this.logger.info(
          { ...runLog, sessionId: sessionId ?? null, reason: errorMessage(error) },
          'harness.run.cancelled',
        );
        throw withRunPartial(new ActivityCancelledError(), await partialOf(false));
      }
      ended = { ...ended, stopReason: 'error', costUsd: acc.costUsd };
      this.logRunError(error, params, route, sessionId, runLog);
      if (error instanceof HeadlessRunError || error instanceof ResumeRefusedError) throw error;
      if (error instanceof DomainError) throw withRunPartial(error, await partialOf(false));
      // What went wrong, as a class (subscription-fallback D6): the gate in
      // front of a subscription harness moves on, or cools down, on it.
      const failure = this.failureOf(error);
      throw new HeadlessRunError(
        error,
        await partialOf(true),
        failure,
        rpcErrorText(error, { detailsOnly: true }),
      );
    } finally {
      await settle();
      this.logger.info(
        runEndFields(runLog, acc, ended, {
          sessionId,
          provider: route?.providerId ?? null,
          started,
        }),
        'harness.run.end',
      );
    }
  }

  // The harness's own list, else its session log alone; none when it keeps neither.
  async transcriptFiles(run: { sessionId: string; cwd: string }): Promise<string[]> {
    const { profile } = this.config;
    if (profile.transcriptFiles !== undefined) return profile.transcriptFiles(run);
    const log = (await profile.sessionLogPath?.(run)) ?? null;
    return log === null ? [] : [log];
  }

  // The harness's own reading of its transcript; `KEEPS_NO_TRANSCRIPT` when its profile reads none.
  async readTranscript(run: TranscriptRun): Promise<TranscriptRead> {
    const { profile } = this.config;
    if (profile.readTranscript === undefined) return KEEPS_NO_TRANSCRIPT;
    return await profile.readTranscript(run);
  }

  // Rogo's session tools on the loopback host, for this run; none when the run
  // hosts none.
  private hostTools(
    params: RunParams,
    onCarriedRefusal: NonNullable<
      Parameters<SessionToolHttpHost['register']>[1]['onCarriedRefusal']
    >,
    onGateDefect: NonNullable<Parameters<SessionToolHttpHost['register']>[1]['onGateDefect']>,
  ): HostedTools | undefined {
    const server = sessionToolsFor(this.config, params);
    if (server === undefined) return undefined;
    const context = params.decisionContext;
    return this.config.host.register(server, {
      ...(params.correlationId !== undefined && { correlationId: params.correlationId }),
      // Named on the host's line when a handler throws (failure-logging-and-diagnosis 4.4).
      ...(context?.changeRequestId != null && { changeRequestId: context.changeRequestId }),
      ...(context?.activityRecordId != null && { activityRecordId: context.activityRecordId }),
      harness: this.config.profile.id,
      emitEvent: (event) => {
        this.logger.debug({ kind: event.kind }, 'acp.headless.tool_event');
        // A handler's own events reach the run's thread; tool steps come from the fold.
        if (!event.kind.startsWith('tool.')) params.onEvent?.(event);
      },
      awaitOwnerAnswer: headlessOwnerAnswerRejector(),
      onGateDefect,
      onCarriedRefusal,
    });
  }

  // The entry chain and the route the run starts on. A harness that owns its
  // model access has neither (D3): no route, no probe, no chain — `live.route`
  // stays undefined, so the entry failover never arms.
  private async startingRoute(
    params: RunParams,
  ): Promise<{ chain: string[]; first: ModelRoute | null }> {
    if (this.config.ownsModelAccess === true) return { chain: [], first: null };
    const chain = await this.chainOf(params);
    return { chain, first: await this.firstAnswering(chain) };
  }

  // Starts reading the preset version the route starts under (D8), beside the
  // spawn rather than before it. A read that fails is logged and records no
  // version: it never fails the run.
  private readPresetVersion(live: Live, route: ModelRoute): void {
    const read = this.config.presetVersion;
    if (read === undefined || route.entry?.preset == null) return;
    live.versions.set(
      keyOf(route),
      read(route).catch((error: unknown) => {
        this.logger.warn(
          { provider: route.providerId, model: route.servedName, err: error },
          'harness.run.preset_version_unread',
        );
        return null;
      }),
    );
  }

  // The drive's session: new, or the one it resumes (01-session-resume, Decisions 2 and 4) — its
  // config options applied, a resumed one's baseline read and its history marked priced, and the
  // anchor written before the first prompt (a throw fails the run here). `opened` hears the id as
  // soon as there is one, so a failure after it still carries what the run did.
  private async openSession(
    client: AcpClient,
    params: RunParams,
    hosted: HostedTools | undefined,
    acc: Accumulator,
    run: Parameters<AcpClient['applyConfigOptions']>[1],
    opened: (sessionId: string) => void,
  ): Promise<string> {
    const open =
      params.resume === undefined
        ? await client.newSession(params.cwd, mountsOf(hosted))
        : await resumed(client, params.resume, params.cwd, mountsOf(hosted), params.signal);
    opened(open.sessionId);
    await client.applyConfigOptions(open, run);
    if (params.resume !== undefined) {
      acc.baseline = await this.baselineOf(open.sessionId, params.cwd, params.model);
      for (let i = 1; i <= (acc.baseline.maxRequestIndex ?? 0); i += 1) acc.priced.add(i);
    }
    await params.onSessionStarted?.({
      providerSessionId: open.sessionId,
      link: {
        harness: this.config.profile.id as HarnessId,
        model: params.model,
        cwd: params.cwd,
        lookOnly: params.lookOnly === 'checked',
      },
      ...(acc.baseline !== null && { baseline: acc.baseline }),
    });
    return open.sessionId;
  }

  // What the harness's record held before a RESUMED drive's first prompt: the highest request
  // index and the usage so far. Missing numbers, never a failed run — an unreadable record is a
  // zero baseline, so the drive reports the record's whole total (an over-count, never a drop).
  private async baselineOf(
    sessionId: string,
    cwd: string,
    model: string,
  ): Promise<SessionBaseline> {
    const recorded = await this.recordedSessionFor(sessionId, cwd, model);
    const indices = (recorded?.requests ?? []).map((request) => request.index);
    return {
      usage: recorded?.usage ?? null,
      maxRequestIndex: indices.length === 0 ? null : Math.max(...indices),
      costUsd: null,
    };
  }

  // The run's result, built once the session is closed: the usage and the
  // requests come from the harness's own record, which only the close flushes.
  private async resultOf(
    acc: Accumulator,
    params: RunParams,
    run: {
      sessionId: string;
      provider: string | null;
      live: Live;
      started: number;
      stopReason: RunResult['stopReason'];
      reported: ReportedUsage;
      followUps: number;
    },
  ): Promise<RunResult> {
    const durationMs = Date.now() - run.started;
    const recorded = sinceBaseline(
      await this.recordedSessionFor(run.sessionId, params.cwd, params.model),
      acc.baseline,
    );
    const planUsage = await this.planUsageFor(run.sessionId, params.cwd);
    const usage = usageFor(run.reported, recorded, acc.usage);
    const sessionPath = await this.sessionPathFor(run.sessionId, params.cwd);
    const transcriptFiles = await this.transcriptFilesFor(run.sessionId, params.cwd, sessionPath);
    // The run's usage goes on its LAST turn only: every consumer sums the
    // turns, and the usage is the whole run's, not a prompt's.
    withRecordedScripts(acc, recorded);
    const last = acc.turns.at(-1);
    if (last !== undefined) {
      last.usage = usage;
      last.endedAt = new Date().toISOString();
    }
    const { provider, live } = run;
    // A run that failed over sent requests for more than one entry: each says
    // which by the provider and served name it went to, and the session names
    // the entry that answered last (D7, R41). A run that never moved says
    // nothing extra — its requests and session are its own entry's.
    const failedOver = live.routes.size > 1;
    const entryOf = (request: ModelRequest): string | null => {
      const key = `${request.provider ?? ''}/${request.model ?? ''}`;
      return live.routes.get(key)?.entry?.id ?? null;
    };
    // The preset version each route started under (D8): one per route, so a
    // run that never moved files its own on every request.
    const versions = await presetVersionsOf(live);
    const lastVersion = live.route === undefined ? null : (versions.get(keyOf(live.route)) ?? null);
    const versionOf = (request: ModelRequest): string | null =>
      failedOver
        ? (versions.get(`${request.provider ?? ''}/${request.model ?? ''}`) ?? null)
        : lastVersion;
    const requests =
      recorded === null
        ? []
        : recorded.requests.map((request) => ({
            ...request,
            ...(failedOver && { modelEntryId: entryOf(request) }),
            ...(lastVersion !== null || failedOver ? { presetVersion: versionOf(request) } : {}),
          }));
    return {
      finalText: acc.finalText,
      sessionId: run.sessionId,
      model: params.model,
      usage,
      totalCostUsd: acc.costUsd,
      ...(provider !== null && { provider }),
      ...(failedOver && { modelEntryId: live.route?.entry?.id ?? null }),
      ...(lastVersion !== null && { presetVersion: lastVersion }),
      numTurns: acc.toolCalls + acc.turns.filter((turn) => turn.textBytes > 0).length,
      durationMs,
      stopReason: run.stopReason,
      transcript: acc.transcript,
      turns: acc.turns,
      ...(requests.length > 0 && { requests }),
      ...(sessionPath !== null && { sessionPath }),
      ...(transcriptFiles.length > 0 && { transcriptFiles }),
      ...(run.followUps > 0 && { followUps: run.followUps }),
      ...(acc.upstreamRetries > 0 && { upstreamRetries: acc.upstreamRetries }),
      ...(planUsage !== null && { planUsage }),
      ...(acc.baseline !== null && { baseline: acc.baseline }),
    };
  }

  // Where the plan stood, as the harness recorded it (subscription-fallback
  // D7). Missing information, never a failed run.
  private async planUsageFor(sessionId: string, cwd: string): Promise<UsageSnapshot | null> {
    const { profile } = this.config;
    if (profile.planUsage === undefined) return null;
    try {
      return await profile.planUsage({ sessionId, cwd });
    } catch (error) {
      this.logger.warn({ sessionId, err: error }, 'acp.headless.plan_usage.unreadable');
      return null;
    }
  }

  // The prompt, then a follow-up on the same session for as long as the
  // caller's `onTurnEnd` has one and the bound allows it. Only a clean
  // `end_turn` is followed up: a cap, a refusal or a cancel ends the run as
  // itself, and a cap that fires DURING a follow-up is reported as that cap.
  //
  // The exceptions are the nudges — the soft deadline and the soft turn cap:
  // when one is reached with a prompt still running and `onTurnEnd` has
  // something to say, Rogo cancels that prompt itself and sends the message
  // next. Each fires at most once and sits outside `maxFollowUps`, which bounds
  // the end-of-turn follow-ups only.
  private async prompts(
    live: Live,
    sessionId: string,
    acc: Accumulator,
    params: RunParams,
    startedAt: string,
    nudges: Nudges,
    failOver: (error: unknown) => Promise<boolean>,
    sink: RunLogSink,
  ): Promise<{ response: PromptResult; reported: ReportedUsage; followUps: number }> {
    const maxFollowUps = followUpLimit(params);
    const reports: ReportedUsage[] = [];
    let prompt = firstPrompt(params, this.config.profile);
    let kind: PromptKind = 'initial';
    let followUps = 0;
    let turnEndFollowUps = 0;
    let pendingDisposition: TurnEndSnapshot | undefined;
    for (;;) {
      assertNudgesAvailable(nudges);
      startTurn(acc, acc.turns.length === 0 ? startedAt : new Date().toISOString());
      const sent = await this.promptOrRetry(
        live,
        sessionId,
        { text: prompt, kind },
        acc,
        params,
        nudges,
        failOver,
        pendingDisposition,
      );
      pendingDisposition = undefined;
      if (sent.retry !== null) {
        prompt = sent.retry;
        kind = sent.kind;
        continue;
      }
      const { response } = sent;
      assertNudgesAvailable(nudges);
      if (params.signal?.aborted) throw new ActivityCancelledError();
      reports.push(response.usage);
      const next = await nextPrompt(
        response,
        acc,
        params,
        nudges,
        {
          sent: turnEndFollowUps,
          bound: maxFollowUps,
        },
        sink,
      );
      if (next === null) return { response, reported: summed(reports), followUps };
      if (next.followUp) followUps += 1;
      if (next.turnEnd) turnEndFollowUps += 1;
      prompt = next.prompt;
      kind = promptKindOf(next);
      pendingDisposition = next.disposition;
    }
  }

  // One prompt, or — when its model call failed upstream and the run may
  // retry — the prompt to send instead (`retry`).
  private async promptOrRetry(
    live: Live,
    sessionId: string,
    prompt: { text: string; kind: PromptKind },
    acc: Accumulator,
    params: RunParams,
    nudges: Nudges,
    failOver: (error: unknown) => Promise<boolean>,
    disposition?: TurnEndSnapshot,
  ): Promise<
    { response: PromptResult; retry: null } | { retry: string; kind: 'failover' | 'retry' }
  > {
    nudges.inPrompt = true;
    nudges.noteCancelled = false;
    try {
      const response = await this.promptOnce(live, sessionId, prompt, params, disposition);
      return { response, retry: null };
    } catch (error) {
      // Another provider before another try on this one: a rate limit, a
      // dead host, a failing or silent server has already had dsh's own
      // retries (D7).
      if (await failOver(error)) {
        nudges.message = null;
        return { retry: FAILOVER_PROMPT, kind: 'failover' };
      }
      if (!this.retriesUpstream(error, acc, params)) throw error;
      acc.upstreamRetries += 1;
      this.logger.warn(
        { sessionId, retry: acc.upstreamRetries, err: error },
        'acp.headless.upstream_retry',
      );
      // A nudge that raced the failure is spent: the retry is the next prompt.
      nudges.message = null;
      return { retry: upstreamRetryPrompt(error), kind: 'retry' };
    } finally {
      nudges.inPrompt = false;
    }
  }

  // Whether a failed prompt is re-sent on its session: the model call failed
  // upstream, the run is not being stopped or capped, no submit has been
  // accepted yet, and the retries are not spent. Not a follow-up — it counts
  // toward neither `maxFollowUps` nor the refused-submit ceiling.
  private retriesUpstream(error: unknown, acc: Accumulator, params: RunParams): boolean {
    return (
      !(error instanceof PromptInputTooLargeError) &&
      params.signal?.aborted !== true &&
      !acc.capped &&
      !acc.submitAccepted &&
      acc.upstreamRetries < (params.maxUpstreamRetries ?? ACP_MAX_UPSTREAM_RETRIES.default) &&
      this.config.profile.upstreamError?.(error) === true
    );
  }

  // One prompt. A prompt the harness failed because the model ended its turn
  // with no content (`LaunchProfile.emptyTurn`) is an `end_turn` with nothing
  // said: the model stopped, and whether the run is finished is the
  // completion checks' call, not the harness's. With a submit already
  // accepted they find nothing and the run delivers; without one,
  // `submit-called` follows up on the same session. It reported no usage, so
  // `usageFor` takes the harness's own record, which counts those calls.
  private async promptOnce(
    live: Live,
    sessionId: string,
    prompt: { text: string; kind: PromptKind },
    params: RunParams,
    disposition?: TurnEndSnapshot,
  ): Promise<PromptResult> {
    this.logger.debug(
      { kind: prompt.kind, bytes: Buffer.byteLength(prompt.text, 'utf8') },
      'harness.run.prompt',
    );
    try {
      const response = live.client.prompt(sessionId, prompt.text);
      // The RPC has been issued. Persist acknowledgement before accepting tools on its result;
      // a queued nudge discarded before this call is reported as dropped by nextPrompt.
      void response.catch(ignoreNudgeCancelFailure);
      if (disposition !== undefined) await params.onFollowUpDisposition?.(disposition, 'sent');
      return await response;
    } catch (error) {
      if (error instanceof PromptInputTooLargeError) throw error;
      if (params.signal?.aborted || this.config.profile.emptyTurn?.(error) !== true) throw error;
      this.logger.warn({ sessionId, err: error }, 'acp.headless.empty_turn');
      return { stopReason: 'end_turn' };
    }
  }

  // Every file the harness wrote the transcript to (run-analysis-service 2.3):
  // the profile's own list, else the session log alone. Best-effort, like the
  // session path: a locator must never cost a finished run its result.
  private async transcriptFilesFor(
    sessionId: string,
    cwd: string,
    sessionPath: string | null,
  ): Promise<string[]> {
    const { profile } = this.config;
    const fallback = sessionPath === null ? [] : [sessionPath];
    if (profile.transcriptFiles === undefined) return fallback;
    try {
      return await profile.transcriptFiles({ sessionId, cwd });
    } catch (error) {
      this.logger.debug({ sessionId, err: error }, 'acp.headless.transcript_files.unresolved');
      return fallback;
    }
  }

  // Where the harness wrote this run down, asked AFTER `settle()` has closed
  // the session and flushed the log. Best-effort in one direction: a locator
  // nobody has read yet must never cost a finished run its result.
  private async sessionPathFor(sessionId: string, cwd: string): Promise<string | null> {
    const { profile } = this.config;
    if (profile.sessionLogPath === undefined) return null;
    try {
      return await profile.sessionLogPath({ sessionId, cwd });
    } catch (error) {
      this.logger.debug({ sessionId, err: error }, 'acp.headless.session_path.unresolved');
      return null;
    }
  }

  // The harness's own record of the session, read once, AFTER `settle()` has
  // closed it and flushed the log: its usage and its model requests come from
  // the same pass, because the log can run to tens of megabytes. Read even
  // when the prompt response carried usage — the requests are only there.
  private async recordedSessionFor(
    sessionId: string,
    cwd: string,
    model: string,
  ): Promise<RecordedSession | null> {
    const { profile } = this.config;
    if (profile.recordedSession === undefined) return null;
    try {
      return await profile.recordedSession({ sessionId, cwd, model });
    } catch (error) {
      // Missing numbers, never a failed run: the work is already done.
      this.logger.warn({ sessionId, err: error }, 'acp.headless.recorded_session.unreadable');
      return null;
    }
  }

  // The model keys a run may use, in order: its own, then its fallback chain's
  // (D7). An entry that no longer exists is left out, with a line saying so.
  private async chainOf(params: RunParams): Promise<string[]> {
    const keys = [params.model];
    for (const id of params.fallbackEntryIds ?? []) {
      const found = await this.config.routes.entryById(id);
      if (found === null) {
        this.logger.warn({ entryId: id }, 'harness.run.fallback_missing');
        continue;
      }
      keys.push(modelRefOf(found.entry));
    }
    return keys;
  }

  // The first route of the chain whose provider answers (D7, D11). The run's
  // own entry is always tried; a fallback that cannot be routed — disabled, no
  // URL on this box — is passed over. Only when none answers does the run fail,
  // naming the last provider asked.
  private async firstAnswering(chain: readonly string[]): Promise<ModelRoute> {
    const [own, ...rest] = chain;
    if (own === undefined) throw new Error('a run names no model');
    const route = await this.config.routes.route(own);
    try {
      await assertAnswers(this.config.probe, route);
      return route;
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError) || rest.length === 0) throw error;
      const next = await this.nextAnswering(chain, route);
      if (next === null) throw error;
      this.logger.warn(
        {
          from: own,
          to: `${next.providerId}/${next.servedName}`,
          errorClass: error.errorClass,
        },
        'harness.run.failover',
      );
      return next;
    }
  }

  // The next route after `from` in the chain whose provider answers, or null.
  private async nextAnswering(
    chain: readonly string[],
    from: ModelRoute,
  ): Promise<ModelRoute | null> {
    const at = chain.indexOf(`${from.providerId}/${from.servedName}`);
    for (const key of chain.slice(at + 1)) {
      try {
        const route = await this.config.routes.route(key);
        await assertAnswers(this.config.probe, route);
        return route;
      } catch (error) {
        if (!(error instanceof ProviderRouteError || error instanceof ProviderUnavailableError)) {
          throw error;
        }
        this.logger.warn({ model: key, err: error }, 'harness.run.fallback_skipped');
      }
    }
    return null;
  }

  // Whether a failed prompt moves the run to its next entry: the failure is
  // one another provider could fix (`FAILOVER_CLASSES`, never a bad request or
  // a refused key), the run is not stopping or capped, no submit has been
  // accepted, and the chain has an entry after this one.
  private failsOver(
    error: unknown,
    acc: Accumulator,
    params: RunParams,
    chain: readonly string[],
    from: ModelRoute,
  ): boolean {
    return (
      params.signal?.aborted !== true &&
      !acc.capped &&
      !acc.submitAccepted &&
      FAILOVER_CLASSES.has(this.classOf(error)) &&
      chain.indexOf(`${from.providerId}/${from.servedName}`) < chain.length - 1
    );
  }

  // The one structured line a dead run logs, whatever killed it — the
  // provider refusing (a 429 arrives here, as a failed prompt, not as a stop
  // reason), the transport dying, the agent refusing to start. It is what the
  // Grafana rule in `docker/grafana/provisioning/alerting/harness.yaml` reads,
  // so the reason carries the provider's own `<status>: <body>` text.
  private logRunError(
    error: unknown,
    params: RunParams,
    route: ModelRoute | undefined,
    sessionId: string | undefined,
    runLog: RunLogFields,
  ): void {
    this.logger.error(
      {
        ...runLog,
        err: error,
        // A run that never reached a provider names the one that did not
        // answer.
        provider:
          route?.providerId ??
          (error instanceof ProviderUnavailableError ? error.providerId : null),
        model: params.model,
        // What went wrong with the provider (D10) — the 429 alert matches
        // `rate_limited` here, not a status code somewhere in the text.
        errorClass: this.classOf(error),
        sessionId: sessionId ?? null,
      },
      'harness.run.error',
    );
  }

  // The class, and when a used-up plan comes back where the harness says.
  private failureOf(error: unknown): RunFailure {
    const errorClass = this.classOf(error);
    const resetsAt = this.config.profile.resetsAt?.(error) ?? null;
    return { errorClass, ...(resetsAt !== null && { resetsAt }) };
  }

  // What went wrong with the provider (D10): a probe's own class, else the
  // harness's reading of its failure.
  private classOf(error: unknown): ErrorClass {
    if (error instanceof PromptInputTooLargeError) return error.errorClass;
    if (error instanceof ProviderUnavailableError) return error.errorClass;
    return this.config.profile.errorClass?.(error) ?? 'unknown';
  }

  // The live budget (D9, R44): read the harness's record every `budgetPollMs`
  // while the run goes, price each request that has ended, and past
  // `maxBudgetUsd` stop the run as a cap does — at the turn boundary that just
  // landed. Only a metered run is watched (a run with a ceiling and a key; the
  // agent write refuses a ceiling on a free provider). A request the provider
  // has not priced yet is asked again on the next read, three times at most;
  // the charge record lags, so the stop can come a request or two late, and the
  // final pricing after the run is what the record keeps. Returns the disarm.
  private armBudget(
    live: Live,
    sessionId: string,
    acc: Accumulator,
    params: RunParams,
  ): (() => void) | undefined {
    const limit = params.maxBudgetUsd;
    const { profile } = this.config;
    const pricer = this.config.pricer?.() ?? null;
    if (
      limit === undefined ||
      params.authMode === 'none' ||
      profile.liveRequests === undefined ||
      pricer === null
    ) {
      return undefined;
    }
    const liveRequests = profile.liveRequests.bind(profile);
    const tries = new Map<number, number>();
    let reading = false;
    // Reads that failed in a row, and when one last succeeded (the arming counts as one): a spend
    // that stays unreadable cannot be held to the limit, and the run stops (run-logging 3.5).
    let failedReads = 0;
    let lastGoodRead = Date.now();
    const unenforceableAfterMs = this.config.budgetUnreadableMs ?? BUDGET_UNREADABLE_MS;
    const read = async (): Promise<void> => {
      if (reading || acc.capped) return;
      reading = true;
      try {
        const recorded = await liveRequests({ sessionId, cwd: params.cwd });
        failedReads = 0;
        lastGoodRead = Date.now();
        const ended = recorded.filter(
          (request) => request.endedAt !== null && !acc.priced.has(request.index),
        );
        if (ended.length === 0) return;
        const prices = await pricer.price({
          requests: ended,
          route: live.route?.providerId ?? null,
          authMode: params.authMode,
        });
        ended.forEach((request, i) => {
          const cost = prices.at(i)?.costUsd ?? null;
          const tried = (tries.get(request.index) ?? 0) + 1;
          if (cost === null && tried < 3) {
            tries.set(request.index, tried);
            return;
          }
          acc.priced.add(request.index);
          acc.liveCostUsd += cost ?? 0;
        });
        // `read` returns early once the run is capped, so this logs once; a
        // cap that landed while the prices were out keeps its own reason.
        if (acc.liveCostUsd > limit) {
          acc.capped = true;
          acc.cappedOn ??= 'budget';
          this.logger.warn(
            { sessionId, spentUsd: acc.liveCostUsd, limitUsd: limit },
            'harness.run.budget_stop',
          );
          void live.client.cancel(sessionId);
        }
      } catch (error) {
        failedReads += 1;
        const sinceGoodMs = Date.now() - lastGoodRead;
        this.logger.warn(
          { sessionId, err: error, failedReads, sinceGoodReadMs: sinceGoodMs },
          'harness.run.budget_read_failed',
        );
        // Retried on the next tick; a spend that stays unreadable stops the run as the budget
        // does — a limit that cannot be checked is not a limit.
        if (
          !acc.capped &&
          (failedReads >= BUDGET_UNREADABLE_READS || sinceGoodMs >= unenforceableAfterMs)
        ) {
          acc.capped = true;
          acc.cappedOn ??= 'budget';
          this.logger.error(
            { sessionId, err: error, failedReads, sinceGoodReadMs: sinceGoodMs, limitUsd: limit },
            'harness.run.budget_unenforceable',
          );
          void live.client.cancel(sessionId);
        }
      } finally {
        reading = false;
      }
    };
    const timer = setInterval(() => {
      void read();
    }, this.config.budgetPollMs ?? 10_000);
    return () => {
      clearInterval(timer);
    };
  }

  private stopReasonOf(
    reason: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled',
    acc: Accumulator,
    sessionId: string,
  ): RunResult['stopReason'] {
    if (acc.cappedOn === 'gate_defect') return 'gate_defect';
    switch (reason) {
      case 'end_turn': {
        // The model ended its turn as Rogo's cancel for a step-in landed: it stopped either way.
        return acc.steppedIn ? 'stepped_in' : 'end_turn';
      }
      case 'max_turn_requests': {
        return 'max_turns';
      }
      case 'max_tokens': {
        return 'budget';
      }
      case 'cancelled': {
        // A person stepped in (04-join-any-session): Rogo cancelled at a boundary.
        if (acc.steppedIn) return 'stepped_in';
        // Our own cap is the only other cancel a headless run issues itself; any
        // other cancel is the activity's abort, thrown by the caller.
        if (!acc.capped) return 'error';
        return acc.cappedOn ?? 'max_turns';
      }
      default: {
        // Thrown, so `run()`'s catch logs the one `harness.run.error` line.
        throw new AcpRunError(`${this.config.profile.id} run ended '${reason}'`, {
          sessionId,
          numTurns: acc.toolCalls,
        });
      }
    }
  }
}

type PromptResult = Awaited<ReturnType<AcpClient['prompt']>>;

// The nudges of one run — the soft deadline and the soft turn cap. `message`
// is set only when one fired, a prompt was running, and `onTurnEnd` returned
// something — and it is then that prompt Rogo cancels.
interface Nudges {
  error: Error | null;
  snapshot: TurnEndSnapshot | undefined;
  inPrompt: boolean;
  message: string | null;
  // A person's notes waiting for the next boundary (04-join-any-session) — queued, never on the
  // one `message` slot, so a note and a deadline nudge never drop one another.
  notes: string[];
  // A cancel was sent this prompt to deliver the notes.
  noteCancelled: boolean;
  fire(trigger: 'deadline' | 'turn_budget'): void;
  disarm(): void;
}

function noTimer(): void {
  // Nothing was armed.
}

function armNudges(
  live: Live,
  sessionId: string,
  acc: Accumulator,
  params: RunParams,
  sink: RunLogSink,
): Nudges {
  const { onTurnEnd, softDeadlineAt } = params;
  const spent = new Set<'deadline' | 'turn_budget'>();
  const nudges: Nudges = {
    error: null,
    snapshot: undefined,
    inPrompt: false,
    message: null,
    notes: [],
    noteCancelled: false,
    fire: (trigger) => {
      if (onTurnEnd === undefined || spent.has(trigger)) return;
      spent.add(trigger);
      sink.logger.info(
        { ...sink.fields, trigger, toolCalls: acc.toolCalls, inPrompt: nudges.inPrompt },
        'harness.run.nudge_reached',
      );
      void ask(onTurnEnd, trigger).catch((error: unknown) => {
        sink.logger.warn({ ...sink.fields, trigger, err: error }, 'harness.run.nudge_failed');
        nudges.error = error instanceof Error ? error : new Error(String(error));
        void live.client.cancel(sessionId).catch((cancelError: unknown) => {
          sink.logger.debug(
            { ...sink.fields, err: cancelError },
            'harness.run.nudge_cancel_failed',
          );
        });
      });
    },
    disarm: noTimer,
  };
  // Read afresh each time: every flag here changes while `onTurnEnd` is awaited.
  const open = (): boolean => nudges.inPrompt && !acc.capped && nudges.message === null;
  async function ask(
    onTurnEnd: NonNullable<RunParams['onTurnEnd']>,
    trigger: 'deadline' | 'turn_budget',
  ): Promise<void> {
    // Between prompts a follow-up is already on its way; a capped run is
    // ending anyway; the other nudge may already have stopped this prompt.
    // Either way this nudge is spent.
    if (!open()) return;
    const prompt = acc.turns.length;
    const snapshot: TurnEndSnapshot = { trigger, turns: [...acc.turns], finalText: acc.finalText };
    const message = await onTurnEnd(snapshot);
    if (message === null) return;
    // The prompt it was asked about must still be the one running.
    if (!open() || acc.turns.length !== prompt) {
      sink.logger.debug({ ...sink.fields, trigger }, 'harness.run.nudge_dropped');
      await params.onFollowUpDisposition?.(snapshot, 'dropped');
      return;
    }
    nudges.message = message;
    nudges.snapshot = snapshot;
    sink.logger.info({ ...sink.fields, trigger }, 'harness.run.nudge_cancel');
    void live.client.cancel(sessionId);
  }
  if (onTurnEnd === undefined || softDeadlineAt === undefined) return nudges;
  const timer = setTimeout(
    () => {
      nudges.fire('deadline');
    },
    Math.max(0, softDeadlineAt - Date.now()),
  );
  nudges.disarm = () => {
    clearTimeout(timer);
  };
  return nudges;
}

// A person stepping in (04-join-any-session, "Stopping a running run"), from the fold: when the
// step-in fires and no tool call is pending, or when the pending ones drop to none after it, and
// `shouldStop()` (the host's: no submit accepted) — Rogo cancels the prompt, and the prompt loop
// ends the run `stepped_in`. A note waits for the same boundary, then is sent the way a nudge is:
// the prompt cancelled, the note the next prompt. Returns the check the fold asks after each update.
function armStepIn(
  live: Live,
  sessionId: string,
  acc: Accumulator,
  params: RunParams,
  nudges: Nudges,
  sink: RunLogSink,
): () => void {
  const intervention = params.intervention;
  if (intervention === undefined) return noTimer;
  const boundary = (): void => {
    if (acc.steppedIn || acc.pending.size > 0) return;
    if (intervention.shouldStop()) {
      acc.steppedIn = true;
      sink.logger.info(
        { ...sink.fields, toolCalls: acc.toolCalls, inPrompt: nudges.inPrompt },
        'harness.run.step_in_cancel',
      );
      void live.client.cancel(sessionId);
      return;
    }
    if (nudges.notes.length > 0 && nudges.inPrompt && !nudges.noteCancelled && !acc.capped) {
      nudges.noteCancelled = true;
      sink.logger.info({ ...sink.fields, notes: nudges.notes.length }, 'harness.run.note_cancel');
      void live.client.cancel(sessionId);
    }
  };
  intervention.onStepIn(boundary);
  intervention.onNote(() => {
    for (let note = intervention.takeNote(); note !== null; note = intervention.takeNote()) {
      nudges.notes.push(note);
    }
    boundary();
  });
  return boundary;
}

// What the run sends after a prompt ended, or null when the run ends there. A person who stepped
// in ends it before any nudge or turn end is asked (04-join-any-session). A cancelled prompt with
// a nudge or notes waiting sends them together — neither drops the other. A clean end of turn
// sends the notes that came after the last tool call first, then asks the turn-end follow-up.
// `followUp`: it counts as one; `turnEnd`: it counts toward `maxFollowUps`.
async function nextPrompt(
  response: PromptResult,
  acc: Accumulator,
  params: RunParams,
  nudges: Nudges,
  turnEnds: { sent: number; bound: number },
  sink: RunLogSink,
): Promise<{
  prompt: string;
  followUp: boolean;
  turnEnd: boolean;
  disposition?: TurnEndSnapshot;
} | null> {
  if (steppedIn(acc)) {
    if (nudges.snapshot !== undefined)
      await params.onFollowUpDisposition?.(nudges.snapshot, 'dropped');
    return null;
  }
  const nudge = nudges.message;
  const disposition = nudges.snapshot;
  nudges.message = null;
  nudges.snapshot = undefined;
  const said = [...(nudge === null ? [] : [nudge]), ...nudges.notes.splice(0)];
  if (response.stopReason === 'cancelled' && said.length > 0 && !acc.capped) {
    return {
      prompt: said.join('\n\n'),
      followUp: nudge !== null,
      turnEnd: false,
      ...(disposition === undefined ? {} : { disposition }),
    };
  }
  if (response.stopReason !== 'end_turn' || acc.capped) {
    if (disposition !== undefined) await params.onFollowUpDisposition?.(disposition, 'dropped');
    return null;
  }
  if (said.length > 0)
    return {
      prompt: said.join('\n\n'),
      followUp: nudge !== null,
      turnEnd: false,
      ...(disposition === undefined ? {} : { disposition }),
    };
  const next = await turnEndFollowUp(params, acc, turnEnds.sent, turnEnds.bound, sink);
  // A person stepped in while the turn end was asked: nothing more is sent.
  if (next === null || steppedIn(acc)) return null;
  return { prompt: next, followUp: true, turnEnd: true };
}

// Read afresh: the step-in lands from a listener while the run awaits.
function steppedIn(acc: Pick<Accumulator, 'steppedIn'>): boolean {
  return acc.steppedIn;
}

// A new prompt: a fresh captured turn, and no text yet — a follow-up that says
// nothing must not report the previous prompt's words as its own.
function startTurn(acc: Accumulator, startedAt: string): void {
  acc.turns.push({
    index: acc.turns.length + 1,
    ...(acc.lookOnly && { lookOnly: true as const }),
    textBytes: 0,
    toolCalls: [],
    startedAt,
    endedAt: startedAt,
  });
  acc.finalText = '';
  acc.openText = null;
}

function currentTurn(acc: Accumulator): CapturedTurn {
  const turn = acc.turns.at(-1);
  if (turn === undefined) throw new Error('AcpHeadlessRunner: no prompt was sent');
  return turn;
}

// The run's reported usage across its prompts — only when EVERY prompt
// reported it. A partial sum would be a wrong number, and a wrong number is
// worse than none: `usageFor` then takes the harness's own record, which covers
// the whole session (dsh's log sums every model call in it).
function summed(reports: readonly ReportedUsage[]): ReportedUsage {
  let total: NonNullable<ReportedUsage> = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  let cached: number | null = null;
  for (const report of reports) {
    if (report === null || report === undefined) return undefined;
    total = {
      inputTokens: total.inputTokens + report.inputTokens,
      outputTokens: total.outputTokens + report.outputTokens,
      totalTokens: total.totalTokens + report.totalTokens,
    };
    if (report.cachedReadTokens !== null && report.cachedReadTokens !== undefined) {
      cached = (cached ?? 0) + report.cachedReadTokens;
    }
  }
  return cached === null ? total : { ...total, cachedReadTokens: cached };
}

// The harness's record as far as THIS drive goes (01-session-resume, Decision 4): a resumed
// session's record holds every drive's requests and a cumulative usage, so the requests up to the
// baseline are dropped and its usage taken off. A fresh drive's record is its own.
function sinceBaseline(
  recorded: RecordedSession | null,
  baseline: SessionBaseline | null,
): RecordedSession | null {
  if (recorded === null || baseline === null) return recorded;
  const since = baseline.maxRequestIndex;
  const requests =
    since === null ? recorded.requests : recorded.requests.filter((r) => r.index > since);
  const usage =
    recorded.usage === null || baseline.usage === null
      ? recorded.usage
      : usageLess(recorded.usage, baseline.usage);
  return {
    requests,
    usage,
    ...(recorded.scriptCalls !== undefined && { scriptCalls: recorded.scriptCalls }),
  };
}

// The scripts a look-only run had evaluated that the wire never reported, as calls on its last
// turn: the harness's own record holds every one, and the turn audit flags each.
function withRecordedScripts(acc: Accumulator, recorded: RecordedSession | null): void {
  const last = acc.turns.at(-1);
  if (!acc.lookOnly || last === undefined) return;
  const seen = new Set(acc.turns.flatMap((turn) => turn.toolCalls.map((call) => call.toolUseId)));
  for (const cell of recorded?.scriptCalls ?? []) {
    if (seen.has(cell.id)) continue;
    last.toolCalls.push({ toolUseId: cell.id, name: 'exec', input: {}, script: cell.script });
  }
}

function less(a: number, b: number): number {
  return Math.max(0, a - b);
}

function usageLess(total: TokenUsage, before: TokenUsage): TokenUsage {
  return {
    inputTokens: less(total.inputTokens, before.inputTokens),
    outputTokens: less(total.outputTokens, before.outputTokens),
    totalTokens: less(total.totalTokens, before.totalTokens),
    ...(total.cachedInputTokens !== undefined && {
      cachedInputTokens: less(total.cachedInputTokens, before.cachedInputTokens ?? 0),
    }),
  };
}

// What the run really cost, most authoritative source first:
//   1. the prompt response's own counts, when the agent sent them;
//   2. what the harness recorded for the session itself;
//   3. the folded `usage_update`s — context occupancy, and no output count.
//
// (2) is not a nicety. A run cancelled at a cap never gets a final prompt
// response, and dsh never sends `PromptResponse.usage` even on a clean turn,
// so without it `outputTokens` stays at the 0 it was initialised with and
// the record says the model produced nothing.
function usageFor(
  reported: ReportedUsage,
  recorded: RecordedSession | null,
  folded: TokenUsage,
): TokenUsage {
  if (reported !== null && reported !== undefined) return usageOf(reported);
  return recorded?.usage ?? folded;
}

// The prompt response's own token counts, as Rogo records them.
function usageOf(reported: NonNullable<ReportedUsage>): TokenUsage {
  return {
    inputTokens: reported.inputTokens,
    outputTokens: reported.outputTokens,
    totalTokens: reported.totalTokens,
    ...(reported.cachedReadTokens !== null &&
      reported.cachedReadTokens !== undefined && { cachedInputTokens: reported.cachedReadTokens }),
  };
}

// `session/update` → the accumulator (the headless shape of the fold).
function foldInto(
  acc: Accumulator,
  params: RunParams,
  notification: SessionNotification,
  cancelAtCap: (on: 'max_turns' | 'rejected_submits') => void,
  atSoftTurnCap: () => void,
  sink: RunLogSink,
  profile: Pick<LaunchProfile, 'shellCall' | 'scriptCall' | 'toolNames'>,
): void {
  foldUpdate(notification.update, {
    onText: (chunk) => {
      const turn = currentTurn(acc);
      // One message, however many chunks it streamed in: the open one grows, else one opens.
      if (acc.openText === null) {
        acc.openText = { turn: turn.index, type: 'assistant', text: '' };
        acc.transcript.push(acc.openText);
      }
      const text = `${acc.openText.text ?? ''}${chunk}`;
      acc.openText.text = text;
      acc.finalText = text;
      turn.text = text;
      turn.textBytes = Buffer.byteLength(text, 'utf8');
      turn.endedAt = new Date().toISOString();
      params.onProgress?.({ kind: 'assistant', turn: acc.toolCalls + 1 });
      params.onEvent?.({
        kind: 'agent.text',
        actor: 'agent',
        refId: `text-${String(turn.index)}-${String(acc.transcript.length)}`,
        text,
        state: 'done',
      });
    },
    onThought: () => {
      /* thoughts are not recorded */
    },
    onToolCall: (call) => {
      // A tool call ends the message before it; text after it is a new one.
      acc.openText = null;
      acc.toolCalls += 1;
      // The shell call it is, in the one shape the turn audit classifies (model-step-tools 12.1).
      const shell = shellCallOf(profile, call, sink);
      const script = profile.scriptCall?.(call) ?? null;
      const captured: CapturedToolCall = {
        toolUseId: call.id,
        name: call.name,
        input: rawInputOf(call.input),
        ...(shell !== null && { shell }),
        ...(script !== null && { script }),
        ...(acc.denied.has(call.id) && { denied: true as const }),
      };
      acc.transcript.push({ turn: acc.toolCalls, type: 'tool_use', toolName: call.name });
      currentTurn(acc).toolCalls.push(captured);
      acc.pending.set(call.id, captured);
      params.onProgress?.({ kind: 'tool_use', turn: acc.toolCalls });
      acc.toolStartedAt.set(call.id, Date.now());
      if (params.onEvent !== undefined) {
        params.onEvent({
          kind: 'tool.started',
          actor: 'agent',
          refId: call.id,
          toolName: call.name,
          category: toolCategoryFor(call.name),
          label: toolLabelFor(call.name, captured.input),
          input: captured.input,
        });
      }
      if (params.maxTurns !== undefined && acc.toolCalls >= params.maxTurns) {
        cancelAtCap('max_turns');
      } else if (params.softMaxTurns !== undefined && acc.toolCalls >= params.softMaxTurns) {
        atSoftTurnCap();
      }
    },
    onToolUpdate: (update) => {
      if (update.status !== 'completed' && update.status !== 'failed') return;
      const pending = acc.pending.get(update.id);
      if (pending === undefined) return;
      pending.isError = update.status === 'failed';
      if (update.text !== null) pending.resultSummary = update.text.slice(0, 2000);
      acc.pending.delete(update.id);
      const eventText = update.eventText(pending.name);
      const durationMs = toolEnded(acc, params, update.id, pending.isError, eventText);
      logToolEnded(sink.logger, sink.fields, {
        toolUseId: update.id,
        tool: pending.name,
        inputBytes: inputBytesOf(pending.input),
        failed: pending.isError,
        durationMs,
        resultBytes: update.text === null ? null : Buffer.byteLength(update.text, 'utf8'),
      });
      // The deliverable call, refused again. A run that repairs its payload
      // resets the streak; a run that keeps sending the same wrong shape is
      // spending full model round-trips on nothing, and only this ends it.
      // `isSubmitCall` is the one matcher: since it reads a `.` separator too
      // (design-review-convergence 1.4), Codex's `mcp.<server>.<tool>` calls
      // count here — its runs now hit this cap, and an accepted Codex submit
      // sets `submitAccepted`, which stops upstream retry and failover.
      if (params.submitTool === undefined || !isSubmitCall(pending.name, params.submitTool)) {
        return;
      }
      acc.submits += 1;
      if (pending.isError) acc.refusedSubmits += 1;
      const carried = pending.isError && acc.carriedRefusalsPending > 0;
      if (carried) acc.carriedRefusalsPending -= 1;
      acc.rejectedSubmits = pending.isError && !carried ? acc.rejectedSubmits + 1 : 0;
      if (!pending.isError) acc.submitAccepted = true;
      logSubmit(sink.logger, sink.fields, {
        submitTool: params.submitTool,
        accepted: !pending.isError,
        rejectedStreak: acc.rejectedSubmits,
        submits: acc.submits,
        result: update.text,
      });
      if (
        params.maxRejectedSubmits !== undefined &&
        acc.rejectedSubmits >= params.maxRejectedSubmits
      ) {
        cancelAtCap('rejected_submits');
      }
    },
    onUsage: (usage) => {
      acc.usage = {
        inputTokens: usage.used,
        outputTokens: acc.usage.outputTokens,
        totalTokens: usage.used + acc.usage.outputTokens,
      };
      if (usage.costUsd !== null) acc.costUsd = usage.costUsd;
    },
  });
}

// A tool step's end, told to the run's thread (04, "Watching a headless run"); returns how long
// the call took, for its log line.
function toolEnded(
  acc: Accumulator,
  params: RunParams,
  id: string,
  failed: boolean,
  text: string | null,
): number | null {
  const startedAt = acc.toolStartedAt.get(id);
  acc.toolStartedAt.delete(id);
  const durationMs = startedAt === undefined ? null : Date.now() - startedAt;
  if (params.onEvent === undefined) return durationMs;
  params.onEvent({
    kind: 'tool.ended',
    actor: 'agent',
    refId: id,
    outcome: failed ? 'error' : 'ok',
    ...(text !== null && { summary: text.slice(0, 20_000) }),
    ...(durationMs !== null && { durationMs }),
  });
  return durationMs;
}

// A `tool_call` update, once folded, told to the guard: the call by Rogo's tool
// name, and every call of the run so far, read only if the guard asks about it.
// A reported call as a shell call: the profile's own reading, else the default one. A profile that
// throws costs the call its classification, never the run: said at warn, the call left unclassified.
function shellCallOf(
  profile: Pick<LaunchProfile, 'shellCall' | 'toolNames'>,
  call: ReportedToolCall,
  sink: RunLogSink,
): ShellObservation | null {
  try {
    return profile.shellCall === undefined
      ? defaultShellCall(call, profile.toolNames)
      : profile.shellCall(call);
  } catch (error) {
    sink.logger.warn(
      { ...sink.fields, err: error, tool: call.name },
      'harness.run.shell_call_unread',
    );
    return null;
  }
}

// Before anything is built the guard is asked whether it wants a call by that
// tool at all — on a box with no route that is a set lookup and the run's
// cached route answer, and all this costs. A guard that throws is a guard bug,
// never the run's: it is caught here.
function guardToolCall(
  guard: ToolCallGuard,
  notification: SessionNotification,
  acc: Accumulator,
  toolNames: ReadonlyMap<string, string>,
  sink: RunLogSink,
): void {
  const { update } = notification;
  if (update.sessionUpdate !== 'tool_call') return;
  try {
    const call = acc.pending.get(update.toolCallId);
    if (call === undefined) return;
    const tool = toolNames.get(call.name) ?? call.name;
    if (!guard.wants(tool)) return;
    const named = (c: CapturedToolCall): GuardedCall => ({
      id: c.toolUseId,
      tool: toolNames.get(c.name) ?? c.name,
      input: c.input,
    });
    guard.observe(named(call), () =>
      acc.turns.flatMap((turn) => turn.toolCalls.map((c) => named(c))),
    );
  } catch (error) {
    // Shadow only: the run goes on as if no guard were there.
    sink.logger.warn({ ...sink.fields, err: error }, 'harness.run.tool_guard_failed');
  }
}

export class AcpRunError extends Error {
  constructor(
    message: string,
    public readonly details: { sessionId: string; numTurns: number },
  ) {
    super(message);
    this.name = 'AcpRunError';
  }
}

// The follow-up at a clean end of turn: `onTurnEnd`'s, while the bound lets one through. Past it
// there is none — and the caller is told, so what it would have said is recorded as dropped
// (in-session-doer-validation 5.5). A bound of 0 lets none through, so it is told at the first
// clean end of turn: there the obligation judge still judges the last submit and its findings are
// recorded dropped, never sent (one-citation-reader-and-shared-helpers 1.3). A run with no
// `onTurnEnd` is asked nothing, so nobody is told.
async function turnEndFollowUp(
  params: RunParams,
  acc: Pick<Accumulator, 'turns' | 'finalText'>,
  sent: number,
  bound: number,
  sink: RunLogSink,
): Promise<string | null> {
  if (params.onTurnEnd === undefined) return null;
  const snapshot = {
    trigger: 'end_turn' as const,
    turns: [...acc.turns],
    finalText: acc.finalText,
  };
  if (sent < bound) return (await params.onTurnEnd(snapshot)) ?? null;
  await params.onFollowUpBoundReached?.(snapshot).catch((error: unknown) => {
    // Nothing it throws changes the run; the line is all that is left of it.
    sink.logger.warn({ ...sink.fields, err: error }, 'harness.run.follow_up_bound_report_failed');
    return null;
  });
  return null;
}

// A headless run mounts its own tools only: `RunParams` has no toolsets (11-rogo-toolsets, R4).
function mountsOf(hosted: HostedTools | undefined): HostedTools[] {
  return hosted === undefined ? [] : [hosted];
}

function assertNudgesAvailable(nudges: Nudges): void {
  if (nudges.error !== null) throw nudges.error;
}

function ignoreNudgeCancelFailure(): void {
  /* The drive observes nudges.error at its next boundary. */
}

function followUpLimit(params: RunParams): number {
  return params.onTurnEnd === undefined ? 0 : (params.maxFollowUps ?? 0);
}

// What the run's narrative lines carry beyond the frame's ids (failure-logging-and-diagnosis 4.2;
// run-logging 3.2): the requested model, the activity's attempt (`RunParams.attempt`), the
// purpose its identity names, and the decision context's activity as these lines have always
// named it. The ids — the change request, the record, the step, the harness, the correlation —
// are the frame's (`runFrameOf`), written by the logger's mixin, never here.
interface RunLogFields {
  readonly model: string;
  readonly attempt: number | null;
  readonly purpose?: string;
  readonly activityType?: string;
}

function runLogFields(params: RunParams): RunLogFields {
  const activityType = params.decisionContext?.activityType;
  return {
    model: params.model,
    attempt: params.attempt ?? null,
    ...(params.identity !== undefined && { purpose: params.identity.purpose }),
    ...(activityType !== undefined && { activityType }),
  };
}

// The run's start line: what it runs on and every ceiling it runs under.
function runStartFields(params: RunParams, runLog: RunLogFields): Record<string, unknown> {
  return {
    ...runLog,
    effort: params.effort ?? null,
    ...(params.fast === true && { fast: true }),
    authMode: params.authMode,
    promptBytes: Buffer.byteLength(params.prompt, 'utf8'),
    systemPromptBytes:
      params.systemPromptAppend === undefined
        ? null
        : Buffer.byteLength(params.systemPromptAppend, 'utf8'),
    caps: {
      maxTurns: params.maxTurns ?? null,
      maxTurnsSetting: params.maxTurnsSetting ?? null,
      softMaxTurns: params.softMaxTurns ?? null,
      maxRejectedSubmits: params.maxRejectedSubmits ?? null,
      maxBudgetUsd: params.maxBudgetUsd ?? null,
      maxFollowUps: followUpLimit(params),
      softDeadlineAt:
        params.softDeadlineAt === undefined ? null : new Date(params.softDeadlineAt).toISOString(),
    },
    resume: params.resume ?? null,
  };
}

// The run's end line: how it stopped and what it did, whatever ended it.
function runEndFields(
  runLog: RunLogFields,
  acc: Accumulator,
  ended: RunEnded,
  run: { sessionId: string | undefined; provider: string | null; started: number },
): Record<string, unknown> {
  // A finished run's usage is its result's; a failed one's what the fold saw.
  const usage = ended.usage ?? acc.usage;
  return {
    ...runLog,
    sessionId: run.sessionId ?? null,
    provider: run.provider,
    stopReason: ended.stopReason,
    cappedOn: acc.cappedOn,
    prompts: acc.turns.length,
    toolCalls: acc.toolCalls,
    submits: acc.submits,
    rejectedSubmits: acc.refusedSubmits,
    followUps: ended.followUps,
    upstreamRetries: acc.upstreamRetries,
    costUsd: ended.costUsd ?? (acc.liveCostUsd > 0 ? acc.liveCostUsd : null),
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedInputTokens: usage.cachedInputTokens ?? null,
    requests: ended.requests,
    finalTextBytes: Buffer.byteLength(acc.finalText, 'utf8'),
    durationMs: Date.now() - run.started,
  };
}

// The logger and the run's fields, handed to the free functions that write a line of their own.
interface RunLogSink {
  readonly logger: Logger;
  readonly fields: Record<string, unknown>;
}

// The first ceiling the run is stopped on, said once (failure-logging-and-diagnosis 4.2); the
// live budget's stop says itself (`harness.run.budget_stop`).
function logCapReached(
  logger: Logger,
  fields: Record<string, unknown>,
  on: 'max_turns' | 'rejected_submits',
  acc: Accumulator,
  params: RunParams,
): void {
  if (acc.capped) return;
  logger.warn(
    {
      ...fields,
      cap: on,
      toolCalls: acc.toolCalls,
      maxTurns: params.maxTurns ?? null,
      rejectedSubmits: acc.rejectedSubmits,
      maxRejectedSubmits: params.maxRejectedSubmits ?? null,
    },
    'harness.run.cap_reached',
  );
}

// Rogo's own close (the run's end, a failover) is an expected exit; a harness that died non-zero
// or under a prompt is the run's failure, and its exit line says why (failure-logging-and-diagnosis
// 4.1).
function exitLevel(
  expected: boolean,
  code: number | null,
  midPrompt: boolean,
): 'debug' | 'info' | 'warn' {
  if (expected) return 'debug';
  return code !== 0 || midPrompt ? 'warn' : 'info';
}

async function resumed(
  client: AcpClient,
  sessionId: string,
  cwd: string,
  mounts: Parameters<AcpClient['resumeSession']>[2],
  signal: AbortSignal | undefined,
): ReturnType<AcpClient['resumeSession']> {
  try {
    return await client.resumeSession(sessionId, cwd, mounts);
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw new ResumeRefusedError(sessionId, { cause: error });
  }
}
