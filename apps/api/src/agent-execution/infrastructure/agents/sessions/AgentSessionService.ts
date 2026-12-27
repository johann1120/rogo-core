import { requireCrInput } from '../../../../change-requests/core/state/control-inputs.js';
// Phase 2 — the orchestrator that binds a steerable AgentSession (the SDK-backed
// interactive session, behind IAgentSessionRunner) to an existing interactive
// ticket and resolves it through the SAME path the resolve route uses:
// InteractiveTicketService.resolve(...) then the `submitHumanVerdict` signal, so
// the parked workflow resumes. No SDK types, no transport types — DIP: this
// depends only on ports.
//
// One session per ticket. The session itself is held by the host
// (`HostedSessions`, chunk 4b of _plans/initiatives-and-epics/detailed-design-stage2.md),
// keyed by the ticket's id: the cap, the runner, resume, the budget raise, the
// idle clock and the park are the host's, and any feature's session gets them
// the same way. What stays here is the ticket's: the CR's worktree, the
// contract's tools, the workflow signals, the verdict.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { CrStateInput } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import { activityTypeDefinition } from '../../../../change-requests/core/activities/activity-types.js';
import { resolvePlanPhaseId } from '../../../../change-requests/core/activities/plan-phase-id.js';
import {
  crDocsDirRel,
  crDocumentsProfileRel,
} from '../../../../change-requests/core/deliverables/index.js';
import { completionRunContextFieldsOf } from '../../../../change-requests/core/domain/completion-input.js';
import { contextRequirementsSchema } from '../../../../change-requests/core/domain/context-requirement-schema.js';
import {
  crFunctionalAreasOf,
  currentFunctionalAreaList,
} from '../../../../change-requests/core/domain/functional-area-list.js';
import { activityOwner } from '../../../../change-requests/core/domain/run-owner.js';
import { workflowIdFor } from '../../../../change-requests/core/domain/workflow-id.js';
import {
  askPersonFor,
  askPersonRunOf,
} from '../../../../change-requests/core/human-loop/asks/ask-person-for.js';
import { askRoundsOf } from '../../../../change-requests/core/human-loop/asks/ask-rounds.js';
import { deliverHumanVerdict } from '../../../../change-requests/core/human-loop/deliver-verdict.js';
import { getActivityCatalog } from '../../../../change-requests/core/ports/ActivityCatalog.port.js';
import { getArtifactPersister } from '../../../../change-requests/core/ports/ArtifactPersister.port.js';
import { findAskJudge } from '../../../../change-requests/core/ports/AskJudge.port.js';
import { getChangeRequestService } from '../../../../change-requests/core/ports/ChangeRequestService.port.js';
import { findClaimDisputes } from '../../../../change-requests/core/ports/ClaimDisputes.port.js';
import { getCrChangeNotifier } from '../../../../change-requests/core/ports/CrChangeNotifier.port.js';
import { findPersonAskStore } from '../../../../change-requests/core/ports/PersonAsks.port.js';
import { getPhaseService } from '../../../../change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../../../change-requests/core/ports/PlanFileStore.port.js';
import { getStepCommentService } from '../../../../change-requests/core/ports/StepCommentService.port.js';
import {
  reconcileTicket,
  WorkflowSignalError,
} from '../../../../change-requests/core/reconcile/reconcile-ticket.js';
import {
  collectPriorOutputForRun,
  functionalAreaListPorts,
  priorOutputsOfRun,
  reviewProtocolPorts,
  runFactsOf,
} from '../../../../change-requests/core/review-protocol/engine-ports.js';
import type {
  ActivityHost,
  PersonAskPorts,
} from '../../../../change-requests/core/structured-contract/index.js';
import {
  contractForRun,
  createEngine,
} from '../../../../change-requests/core/structured-contract/index.js';
import {
  contractAnswersObligations,
  contractAttestsCode,
  contractAttestsObligations,
} from '../../../../change-requests/core/structured-contract/registry.js';
import { listRepoFiles } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { resolveCrReadScope } from '../../../../governance/core/code-map-driven-governance/cr-read-scope.js';
import type { DocumentProfile } from '../../../../governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../../../governance/core/document-driven-governance/render.js';
import {
  documentsDeliveredOf,
  resolveDocumentsForActivity,
} from '../../../../governance/core/document-driven-governance/resolve.js';
import { knownFactsEnginePorts } from '../../../../governance/core/known-facts/engine-port.js';
import {
  blockingClaimsOf,
  producerLedgersOf,
} from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import { getAuditEmitter } from '../../../../platform/core/ports/AuditEmitter.port.js';
import { getFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import { runQuestionsPort } from '../../../../run-insights/core/ports/RunQuestions.port.js';
import { resolveAssignmentForChangeRequest } from '../../../core/assignments/resolve-for-change-request.js';
import type { AskPersonRun } from '../../../core/domain/agent.js';
import type { Effort, HarnessId, Mode } from '../../../core/domain/execution-profile.js';
import {
  type InteractiveTicketRow,
  isSessionKind,
} from '../../../core/domain/interactive-ticket.js';
import { agentConfigForAssignment } from '../../../core/domain/mapAgentToConfig.js';
import { fastRan } from '../../../core/domain/run-effort.js';
import { sessionCapScope, sessionTurnCapAt } from '../../../core/domain/session-caps.js';
import { ticketIdOfSessionKey } from '../../../core/domain/session-key.js';
import { getAgentService } from '../../../core/ports/AgentService.port.js';
import type {
  AgentSession,
  AgentSessionParams,
  AgentSessionResult,
  OwnerAnswerItem,
  SessionEventBody,
} from '../../../core/ports/AgentSessionRunner.port.js';
import type {
  IAgentSessionService,
  ParkedListener,
  ParkedSession,
  ParkReason,
  StartSessionOptions,
  SubmitVerdict,
} from '../../../core/ports/AgentSessionService.port.js';
import {
  mountForId,
  NOTHING_MOUNTED,
  toolsetsWired,
  withToolsets,
} from '../../../core/ports/ConversationToolsets.port.js';
import { getInteractiveTicketService } from '../../../core/ports/InteractiveTicketService.port.js';
import { HostedSessions } from './HostedSessions.js';

export type { SubmitVerdict } from '../../../core/ports/AgentSessionService.port.js';
// The host's refusals, imported from here by the routes and the specs.
export {
  NoSessionForTicketError,
  SessionAlreadyOpenError,
  SessionCapReachedError,
} from './session-errors.js';

import { runToolsPorts } from '../../../../change-requests/core/run-tools/registry.js';
import { runReadsPorts } from '../../../../change-requests/core/scope/run-reads.js';
import { workTreePorts } from '../../../../change-requests/core/verification/work-tree-port.js';
import { getLogger } from '../../../../logger.js';
import { withRunContext } from '../../../../run-context.js';
import { isAbsence } from '../../../../shared/core/domain/absent-on.js';

// The activity's resolved agent config slice a session needs (§3.1).
interface ResolvedSessionConfig {
  // Which harness runs this session — the registry key.
  harness: HarnessId;
  model: string;
  authMode: 'subscription' | 'api_key' | 'none';
  maxTurns: number | null;
  maxBudgetUsd: number | null;
  // From the agent's execution profile (execution-profiles Phase 3). null =
  // send none and let the harness use its own default.
  effort: Effort | null;
  fast: boolean;
  // Carried only so `startForTicket` can record what actually ran
  // (admin-ui-execution-and-defaults Phase 6) — this resolution happens at
  // session-start time, which can be well after the record was first
  // created, so it is the freshest answer to "on what".
  agentId: string;
  mode: Mode | null;
  // The agent's lineage, recorded with what ran so a later L3 check compares
  // a hosted producer the way it compares a headless one (subscription-
  // fallback D9).
  family: string | null;
}

// Cap subtypes → conversationEnded reasons (§10). Anything else — success,
// crash, mid-execution error — is NOT a dead conversation.
function terminalStopReason(
  resultSubtype: string | undefined,
): Extract<CrStateInput, { kind: 'session_cap' }>['reason'] | null {
  if (resultSubtype === 'error_max_budget_usd') return 'budget';
  if (resultSubtype === 'error_max_turns') return 'max_turns';
  if (resultSubtype === 'error_gate_defect') return 'gate_defect';
  return null;
}

export class TicketNotInteractiveError extends Error {
  constructor(ticketId: string) {
    super(`ticket ${ticketId} is not a pending session ticket`);
    this.name = 'TicketNotInteractiveError';
  }
}

// The ticket is a `user_session`: worked in the developer's own editor, never
// hosted here (harness-session-modes D3). The route maps this to a 409 that
// names the editor path, so the UI never shows a Retry for a session that was
// never meant to start.
export class TicketNotHostedError extends Error {
  constructor(ticketId: string, activityType: string) {
    super(
      `ticket ${ticketId} ("${activityType}") is worked in the developer's own editor — open it with "VS Code" and deliver with /rogo-verdict; Rogo does not host a session for it`,
    );
    this.name = 'TicketNotHostedError';
  }
}

// A rejected verdict needs reject notes — the next gate loop shows them to the
// human (priorComments). Mirrors the resolve route's 400 guard.
export class RejectedRequiresCommentsError extends Error {
  constructor(ticketId: string) {
    super(`a rejected outcome requires comments (ticket ${ticketId})`);
    this.name = 'RejectedRequiresCommentsError';
  }
}

// The verdict is in Rogo's store but the workflow signal failed — the
// ticket stays PENDING and the next reconcile sweep retries the signal
// (architecture-review Phase 9). Mirrors the route's 502: nothing is lost,
// the caller learns the workflow has not been signalled yet.
export class WorkflowSignalFailedError extends Error {
  constructor(ticketId: string, cause: unknown) {
    super(
      `ticket ${ticketId}: the verdict is delivered but the workflow could not be signalled; the ticket stays pending and the next reconcile sweep retries`,
      { cause },
    );
    this.name = 'WorkflowSignalFailedError';
  }
}

// Append one capability-contributed section to the session's system prompt;
// a null section appends nothing.
function appendPromptSection(extras: Partial<AgentSessionParams>, section: string | null): void {
  if (section === null) return;
  extras.systemPromptAppend =
    extras.systemPromptAppend === undefined
      ? section
      : `${extras.systemPromptAppend}\n\n${section}`;
}

export class AgentSessionService implements IAgentSessionService {
  // The session host every ticket's session is held by, keyed by ticket id.
  private readonly hosted: HostedSessions;

  // Phase 5b — `maxConcurrent` is the global, per-process cap on simultaneously
  // open sessions and `idleTimeoutMs` the idle reclaim window (0 disables it);
  // both are the host's, and apply only when no host is handed in (a unit
  // test) — wiring hands in the one host the process shares with every other
  // owner, built with the same env values.
  constructor(
    private readonly logger: Logger,
    maxConcurrent: number,
    idleTimeoutMs: number,
    // The interactive host — the one host with an owner dialogue. Built in
    // `wireApiPorts()` only: this constructor is the sole place its type
    // appears, which is what keeps it out of the worker (Phase 4 rule).
    private readonly host: ActivityHost,
    sessionHost?: HostedSessions,
  ) {
    this.hosted = sessionHost ?? new HostedSessions(logger, maxConcurrent, idleTimeoutMs);
  }

  // Load the pending interactive ticket, build AgentSessionParams from it +
  // the activity's resolved agent config, open the session via the port, and
  // register it. Returns the session id.
  async startForTicket(
    ticketId: string,
    options?: StartSessionOptions,
    by?: string,
  ): Promise<string> {
    // One session per ticket, and the global concurrency cap — checked BEFORE
    // anything is loaded so a denied start never reaches the runner. The host
    // checks again when it opens (the cap is soft; see `assertCanOpen`).
    this.hosted.assertCanOpen(ticketId);

    const ticket = await getInteractiveTicketService().findById(ticketId);
    if (ticket?.status !== 'pending' || !isSessionKind(ticket.kind)) {
      throw new TicketNotInteractiveError(ticketId);
    }
    // The rest in the ticket's frame (run-logging 3.6): every line of the start — the documents,
    // the record writes, the open — names its change request, record and step.
    return await withRunContext(
      {
        changeRequestId: ticket.changeRequestId,
        activityRecordId: ticket.activityRecordId,
        stepActivityType: ticket.activityType,
        ticketId,
        ...(ticket.phaseId !== null && { phaseId: ticket.phaseId }),
      },
      () => this.startTicketInFrame(ticket, options, by),
    );
  }

  private async startTicketInFrame(
    ticket: InteractiveTicketRow,
    options: StartSessionOptions | undefined,
    by: string | undefined,
  ): Promise<string> {
    const ticketId = ticket.id;
    // A `user_session` is the developer's own editor, on their own credential
    // (harness-session-modes D3). Rogo holds no session for it; starting one
    // here would run the step twice, on a credential the profile never named.
    if (ticket.kind === 'user_session') {
      throw new TicketNotHostedError(ticketId, ticket.activityType);
    }

    const config = await this.resolveAgentConfig(ticket);
    // Best-effort, same as every other record-adjacent write here — losing
    // this must never stop the session from opening.
    await getArtifactPersister()
      .recordExecution(ticket.activityRecordId, {
        agentId: config.agentId,
        mode: config.mode,
        harness: config.harness,
        model: config.model,
        effort: config.effort,
        ...fastRan(config, config.harness),
        family: config.family,
        link: 0,
      })
      .catch((error: unknown) => {
        this.logger.warn({ ticketId, error }, 'agent_session.record_execution.failed');
      });

    const seed = ticket.promptSeed ?? `Work on the ${ticket.activityType} activity.`;
    const seeded =
      options?.extraInstructions === undefined
        ? seed
        : `${seed}\n\n---\n\n${options.extraInstructions}`;
    const firstMessage = options?.firstMessage;
    const outputData = await getArtifactPersister()
      .readOutputData(ticket.activityRecordId)
      .catch((error: unknown) => {
        // The session opens without the step's prior output; the read's failure is a line
        // (failure-logging 4.6).
        this.logger.warn(
          { ticketId, activityRecordId: ticket.activityRecordId, err: error },
          'agent_session.read_output.failed',
        );
        return null;
      });
    // 11 R5: the Rogo toolsets the `cr_step` purpose offers the person who opens it, through 12's
    // guard. A step with no conversation view (no base wired) mounts nothing.
    const mounted = toolsetsWired()
      ? await mountForId(
          ticket.id,
          { opener: by ?? null, model: config.model },
          (error: unknown) => {
            this.logger.warn({ ticketId, error }, 'agent_session.toolsets.failed');
          },
        )
      : NOTHING_MOUNTED;
    // The HARNESS comes from the agent's execution profile, not from a
    // process-wide registration (execution-profiles Phase 4). The host
    // resumes the provider's transcript and raises a spent budget cap.
    const { session } = await this.hosted.open(
      {
        key: ticket.id,
        owner: activityOwner(ticket.activityRecordId, ticket.changeRequestId),
        harness: config.harness,
        maxBudgetUsd: config.maxBudgetUsd,
        agentId: config.agentId,
        // A re-open by a person's message (02, `cr_step`): a resumed session hears the message
        // alone; a fresh one gets it after the seed.
        ...(firstMessage !== undefined && { resumePrompt: firstMessage }),
        params: withToolsets(
          {
            cwd: ticket.worktreePath,
            // The promptSeed is the resolved activity prompt + context (built by
            // human-loop.buildPromptSeed). It seeds the first user turn so the
            // session opens already on-task. An operator-managed run (cr:test) may
            // append its own instructions (e.g. "the operator submits the verdict").
            initialPrompt: firstMessage === undefined ? seeded : `${seeded}\n\n${firstMessage}`,
            model: config.model,
            authMode: config.authMode,
            // A CR step's ticket session is the change request's work (claude-api-key-per-use, 2.5).
            apiKeyUse: 'cr_work',
            // 'default' so each tool execution drives a permission_request event the
            // human approves/denies from the UI (vs. auto-accept). Managed runs may
            // request 'bypassPermissions' — the same mode the headless agent uses.
            permissionMode: options?.permissionMode ?? 'default',
            correlationId: ticket.correlationId,
            // Bound ticket — threaded into SessionToolContext so session tools can
            // persist against the ticket's ActivityRecord.
            ticketId: ticket.id,
            ...(await this.sessionExtras(ticket, config, outputData)),
          },
          mounted,
        ),
      },
      {
        // A terminal result is durable on the ticket's record, and a spent cap
        // is the one unrecoverable end the workflow must hear about (§10).
        onTerminal: async (result) => {
          await this.persistSessionResult(ticketId, result);
          const reason = terminalStopReason(result.resultSubtype);
          if (reason !== null) await this.signalConversationEnded(ticketId, reason);
        },
      },
    );

    this.logger.info(
      { ticketId, sessionId: session.id, correlationId: ticket.correlationId },
      'agent_session.started',
    );
    // The page shows the session on the ticket's record (recordExecution above).
    await getCrChangeNotifier().bump(
      ticket.changeRequestId,
      'session.changed',
      ticket.phaseId ?? undefined,
    );

    return session.id;
  }

  // Session composition beyond the base params: the turn cap and effort, and
  // the activity's structured contract, documents and read scope. Resume and
  // the budget are the host's. The session core hosts whatever it is handed —
  // composition happens HERE.
  private async sessionExtras(
    ticket: InteractiveTicketRow,
    config: ResolvedSessionConfig,
    outputData: Record<string, unknown> | null,
  ): Promise<Omit<Partial<AgentSessionParams>, 'resume' | 'maxBudgetUsd'>> {
    const extras: Partial<AgentSessionParams> = {};
    if (config.maxTurns !== null) extras.maxTurns = config.maxTurns;
    // Constant for the life of the session — see the note on the adapter.
    if (config.effort !== null) extras.effort = config.effort;
    if (config.fast) extras.fast = true;

    // If the activity declares a structured contract, the interactive session
    // composes it exactly as the headless path does.
    //
    // It did not, and that was a real failure, not a missing nicety. A
    // contract activity's prompt ends "your deliverable is exactly one
    // `submit_design_triage` tool call" — so an interactive session with no
    // tool server handed the model an instruction it could not carry out. It
    // then found `/rogo-verdict` (a slash command Rogo itself provisions into
    // every worktree for the LOCAL Claude Code fallback), invoked that, and
    // started shelling out to write a verdict file and push a branch — on a
    // step whose contract is read-only. Same contract, both hosts.
    // The `_rogo` documents delivered to this activity, resolved through the
    // SAME function the headless gatherer calls (doc-catalog Phase 3) — an
    // interactive run must be shown (and be gated against) the same profile
    // a headless run of the same activity gets.
    const documents = await this.documentsFor(ticket);
    Object.assign(extras, await this.contractExtras(ticket, outputData, documents));
    appendPromptSection(
      extras,
      documents === null
        ? null
        : renderDocumentsSection(
            documents,
            ticket.activityType,
            activityTypeDefinition(ticket.activityType)?.role ?? '',
          ),
    );
    // Read scope, resolved through the SAME function the headless gatherer
    // calls (code-map plan 6.3). An interactive run of an activity must see
    // the same repository a headless run of it sees; anything else is a bug
    // that only shows up as two agents disagreeing about what the code says.
    appendPromptSection(extras, await this.readScopeSection(ticket));
    return extras;
  }

  // The `documents` requirement, on the interactive path. Returns null when
  // the activity declared none — most do, eventually, but never all.
  private async documentsFor(ticket: InteractiveTicketRow): Promise<DocumentProfile | null> {
    const activity = await getActivityCatalog().findByType(ticket.activityType);
    if (activity == null) return null;
    const requirements = contextRequirementsSchema.safeParse(activity.contextRequirements);
    if (!requirements.success) return null;
    const directive = requirements.data.find((req) => req.kind === 'documents');
    if (directive === undefined) return null;

    const priorOutputs = await this.priorOutputsFor(ticket, activity.contextRequirements);
    const allPaths = await listRepoFiles(ticket.worktreePath);
    const profile = await resolveDocumentsForActivity({
      source: { allPaths, read: (relPath) => readWorktreeFile(ticket.worktreePath, relPath) },
      worktreePath: ticket.worktreePath,
      activityType: ticket.activityType,
      mode: directive.mode,
      areas: crFunctionalAreasOf(
        await currentFunctionalAreaList(ticket.changeRequestId),
        priorOutputs,
      ),
      profileRelPath: crDocumentsProfileRel(ticket.crNumber, ticket.crSlug),
      audit: {
        changeRequestId: ticket.changeRequestId,
        activityRecordId: ticket.activityRecordId,
        phaseId: ticket.phaseId,
        correlationId: ticket.correlationId,
      },
      producerClaims: blockingClaimsOf(priorOutputs),
      producerLedgers: producerLedgersOf(priorOutputs),
      attestsUpstream: contractAttestsObligations(activity.structuredContract),
      attestsCode: contractAttestsCode(activity.structuredContract),
      filesConformance: contractAnswersObligations(activity.structuredContract),
      // Where this run sits, for the path scoping at delivery (#12a) — the
      // same facts the headless gatherer passes.
      position: {
        repositoryId: ticket.repositoryId,
        changeRequestId: ticket.changeRequestId,
        branch: ticket.branch,
        crDocsDirRel: crDocsDirRel(ticket.crNumber, ticket.crSlug),
        phaseId: ticket.phaseId,
      },
    });
    // Kept on the attempt's record; a resumed session resolves again and the
    // last resolution wins (run-analysis-service 2.1). Never stops the session.
    if (profile !== null) {
      await getArtifactPersister()
        .recordDocumentsDelivered(ticket.activityRecordId, documentsDeliveredOf(profile))
        .catch((error: unknown) => {
          this.logger.warn({ ticketId: ticket.id, error }, 'agent_session.documents_record_failed');
        });
    }
    return profile;
  }

  // The `read_scope` requirement, on the interactive path. Returns null when
  // the activity declared none — most do not.
  private async readScopeSection(ticket: InteractiveTicketRow): Promise<string | null> {
    const activity = await getActivityCatalog().findByType(ticket.activityType);
    if (activity == null) return null;
    const requirements = contextRequirementsSchema.safeParse(activity.contextRequirements);
    if (!requirements.success) return null;
    const prefixes = requirements.data
      .filter((req) => req.kind === 'read_scope')
      .map((req) => req.prefix);
    if (prefixes.length === 0) return null;

    const priorOutputs = await this.priorOutputsFor(ticket, activity.contextRequirements);
    const allPaths = await listRepoFiles(ticket.worktreePath);
    const scope = await resolveCrReadScope(
      { allPaths, read: (relPath) => readWorktreeFile(ticket.worktreePath, relPath) },
      crFunctionalAreasOf(await currentFunctionalAreaList(ticket.changeRequestId), priorOutputs),
      prefixes,
    );
    return renderReadScopeSection(scope);
  }

  // The contract's tool server, submit gate and tool restrictions for an
  // interactive session. Empty for a legacy prose activity (`null` contract),
  // which keeps the old behaviour byte-for-byte.
  private async contractExtras(
    ticket: InteractiveTicketRow,
    outputData: Record<string, unknown> | null,
    documents: DocumentProfile | null,
  ): Promise<Partial<AgentSessionParams>> {
    const activity = await getActivityCatalog().findByType(ticket.activityType);
    if (activity == null) return {};
    // `=== null` — only a genuinely contract-less activity takes the prose
    // path. This once read `== null` to dodge an `undefined` coming out of a
    // stale Prisma client, which quietly downgraded every contract step to
    // prose: no tool server, no submit gate, and a design step that "succeeded"
    // having produced no design. `mapActivity` now rejects that `undefined` at
    // the boundary, so this can be strict again.
    const contractId = activity.structuredContract;
    if (contractId === null) return {};

    // Built for the change request's frozen settings (settings-registry 5.1 / 5.2a), so the
    // session's schema section, advertised tool and submit gate take the caps it started with.
    // The reader is lazy: a contract that takes no setting never reads them.
    // A revise (its record carries a failed list) takes the doer's revise variant
    // (obligation-list-review-and-scoped-revision 3.2).
    const runFacts = await runFactsOf(ticket.changeRequestId, ticket.activityRecordId);
    const contract = await contractForRun(
      contractId,
      ticket.changeRequestId,
      (changeRequestId) => getFrozenSettings().read(changeRequestId),
      runFacts,
    );
    const priorOutputs = await this.priorOutputsFor(ticket, activity.contextRequirements);
    // The facts the workflow told this activity, read back off its record.
    // This was `{}` — an empty object standing in for information nobody had
    // persisted — and it is why opening a session on planning_triage returned
    // "Session failed to start": its contract requires `designWasSkipped` and
    // rightly refuses to guess.
    const persister = getArtifactPersister();
    const stepParameters = await persister.readStepParameters(ticket.activityRecordId);
    // The renderers need the CR's own name. Read here rather than threaded
    // through the ticket row so the interactive path renders byte-identically
    // to the headless one and to the finalizer.
    const cr = await getChangeRequestService().findById(ticket.changeRequestId);

    // ONE engine prepares every host's session (Phase 12): gate context,
    // composed tools + submit gate, the owner-dialogue tool (this host has
    // one), and the draft rehydrated from the record — the crash-proof rule.
    const engine = createEngine({
      persister,
      comments: getStepCommentService(),
      audit: getAuditEmitter(),
      ...runQuestionsPort(),
      ...reviewProtocolPorts(),
      ...functionalAreaListPorts(),
      ...knownFactsEnginePorts(),
      ...personAskPortsOf(),
      ...runToolsPorts(),
      ...workTreePorts(),
      ...runReadsPorts(),
    });
    const askPerson = await askPersonOfTicket(ticket);
    const prepared = await engine.prepare({ contract, activityRole: activity.role }, this.host, {
      owner: activityOwner(ticket.activityRecordId, ticket.changeRequestId),
      ...(runFacts.designCorrection === undefined
        ? {}
        : { designCorrection: runFacts.designCorrection }),
      ...(runFacts.reviewedDeliveries === undefined
        ? {}
        : { reviewedDeliveries: runFacts.reviewedDeliveries }),
      ...(runFacts.upstream === undefined ? {} : { upstream: runFacts.upstream }),
      ...(runFacts.reviewed === undefined ? {} : { reviewed: runFacts.reviewed }),
      ...completionRunContextFieldsOf(runFacts),
      activityRecordId: ticket.activityRecordId,
      changeRequestId: ticket.changeRequestId,
      phaseId: ticket.phaseId,
      // A hosted developer (including a step-in) owes every planned step too.
      planPhaseId: await resolvePlanPhaseId(
        {
          phaseId: ticket.phaseId,
          worktreePath: ticket.worktreePath,
          crDocsDir: `${ticket.worktreePath}/${crDocsDirRel(ticket.crNumber, ticket.crSlug)}`,
        },
        {
          readPhase: (id) => getPhaseService().findById(id),
          readLegacyPlan: (worktree, docs) =>
            getPlanFileStore().read(worktree, docs, ticket.changeRequestId),
          onError: (error) => {
            this.logger.warn(
              { changeRequestId: ticket.changeRequestId, phaseId: ticket.phaseId, error },
              'contract_run.plan_phase_id.unresolved',
            );
          },
        },
        runFacts,
      ),
      activityType: ticket.activityType,
      crNumber: ticket.crNumber,
      crSlug: ticket.crSlug,
      crTitle: cr?.title ?? ticket.crSlug,
      worktreePath: ticket.worktreePath,
      crDocsDir: `${ticket.worktreePath}/${crDocsDirRel(ticket.crNumber, ticket.crSlug)}`,
      stepKey: ticket.stepKey ?? '',
      priorOutputs,
      stepParameters,
      documents,
      today: new Date().toISOString().slice(0, 10),
      agentId: null,
      repositoryId: ticket.repositoryId,
      ...(askPerson !== undefined && { askPerson }),
    });
    // `outputData` is what the caller already read off the record; the
    // engine hydrated from the same row. Keep the caller's copy authoritative
    // for anything it read AFTER (nothing today), by hydrating it last.
    prepared.session.state.hydrate(outputData);
    const { session } = prepared;

    return {
      sessionTools: session.sessionTools,
      tools: session.tools,
      allowedTools: session.allowedTools,
      disallowedTools: session.disallowedTools,
      // The engine's schema block, the same bytes the headless host appends.
      systemPromptAppend: prepared.outputSchema,
      // No project settings: the contract is the whole instruction set, and
      // the worktree's `/rogo-verdict` command contradicts it outright.
      settingSources: [],
    };
  }

  // The `prior_output` directives the activity declares, resolved through the
  // SAME helper the context gatherer uses so an interactive run cannot see a
  // different set of prior outputs than a headless one: a level doer's by the id
  // the run persisted (its upstream, plan-review-on-the-shared-doer-reviewer-base
  // 3.2), the rest by recency.
  private async priorOutputsFor(
    ticket: InteractiveTicketRow,
    contextRequirements: Record<string, unknown>,
  ): Promise<Record<string, Record<string, unknown>>> {
    const facts = await runFactsOf(ticket.changeRequestId, ticket.activityRecordId);
    const priorOutputs = await priorOutputsOfRun(
      ticket.changeRequestId,
      ticket.activityRecordId,
      {},
    );
    for (const req of contextRequirementsSchema.parse(contextRequirements)) {
      if (req.kind !== 'prior_output') continue;
      await collectPriorOutputForRun(
        priorOutputs,
        req,
        ticket.activityType,
        ticket.changeRequestId,
        facts.upstreamReads,
      );
    }
    return priorOutputs;
  }

  // Best-effort: the target workflow may already be closed — swallowed like
  // the control fan-out.
  private async signalConversationEnded(
    ticketId: string,
    reason: Extract<CrStateInput, { kind: 'session_cap' }>['reason'],
  ): Promise<void> {
    try {
      const ticket = await getInteractiveTicketService().findById(ticketId);
      if (!ticket) return;
      // The slot rides in the signal (Phase 10): the step whose session it
      // was parks.
      await requireCrInput({
        changeRequestId: ticket.changeRequestId,
        action: {
          kind: 'session_cap',
          activityType: ticket.activityType,
          sessionId: ticketId,
          reason,
        },
        source: { kind: 'event', id: `session-cap:${ticket.id}:${reason}` },
      });
      this.logger.info({ ticketId, reason }, 'agent_session.conversation_ended.signalled');
    } catch (error) {
      this.logger.warn({ ticketId, reason, error }, 'agent_session.conversation_ended.failed');
    }
  }

  // Best-effort: registry reconciliation must never fail because a persist
  // did. The write itself goes through the shared ArtifactPersister seam.
  private async persistSessionResult(ticketId: string, result: AgentSessionResult): Promise<void> {
    try {
      const ticket = await getInteractiveTicketService().findById(ticketId);
      if (!ticket) return;
      await getArtifactPersister().persistSessionResult(ticket.activityRecordId, result);
      this.logger.info(
        {
          ticketId,
          activityRecordId: ticket.activityRecordId,
          resultSubtype: result.resultSubtype,
          totalCostUsd: result.totalCostUsd,
        },
        'agent_session.result.persisted',
      );
    } catch (error) {
      this.logger.warn({ ticketId, error }, 'agent_session.result.persist_failed');
    }
  }

  // ── Accessors the transport (Phase 3) drives ─────────────────────────────

  sessionFor(ticketId: string): AgentSession {
    return this.hosted.sessionFor(ticketId);
  }

  events(ticketId: string): AsyncIterable<SessionEventBody> {
    return this.hosted.events(ticketId);
  }

  async sendMessage(ticketId: string, text: string, priority?: 'now' | 'next'): Promise<void> {
    await this.hosted.sendMessage(ticketId, text, priority);
  }

  async answerPermission(
    ticketId: string,
    toolUseId: string,
    decision: 'allow' | 'deny',
    message?: string,
  ): Promise<void> {
    await this.hosted.answerPermission(ticketId, toolUseId, decision, message);
  }

  async answerOwnerQuestion(
    ticketId: string,
    callId: string,
    answers: OwnerAnswerItem[],
  ): Promise<void> {
    await this.hosted.answerOwnerQuestion(ticketId, callId, answers);
  }

  async interrupt(ticketId: string): Promise<void> {
    await this.hosted.interrupt(ticketId);
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  // Resolve the ticket through the EXISTING resolution path — the same two
  // steps resolveTicketHandler runs: persist the outcome, then signal the
  // workflow's `submitHumanVerdict` so the parked interpreter resumes. Then
  // tear the session down and unregister.
  async submit(ticketId: string, verdict: SubmitVerdict): Promise<void> {
    const ticket = await getInteractiveTicketService().findById(ticketId);
    if (ticket?.status !== 'pending' || !isSessionKind(ticket.kind)) {
      // Re-read guard — this is also the double-submit / idempotency net: a
      // second submit() on an already-resolved ticket throws here, so exactly
      // one submitHumanVerdict signal is ever emitted per ticket.
      throw new TicketNotInteractiveError(ticketId);
    }

    // Mirror the resolve route's 400: a rejected verdict needs comments (the
    // next gate loop shows them to the human as priorComments).
    if (
      verdict.outcome === 'rejected' &&
      (verdict.comments === undefined || verdict.comments.trim() === '')
    ) {
      throw new RejectedRequiresCommentsError(ticketId);
    }

    // Submit is a SCRIBE. Beat 1 — deliver the result file into Rogo's store
    // and the step folder (result.json from the accepted draft for a
    // structured contract, result.md otherwise); never a commit. Beat 2 — the
    // reconciler, told the approver, derives the resolution from the stored
    // revision: finalize the contract from the delivered payload, resolve
    // the ticket, project the verdict + sha, signal the workflow with the
    // hoisted routing. Exactly one signal is ever emitted per ticket: the
    // pending-status guard above plus the reconciler's own re-read.
    //
    // From here the result is durable in the store. Whatever happens next, the
    // session must be torn down — a leaked dead session would pin the
    // registry and block re-opening the ticket. So teardown runs in finally.
    try {
      await deliverHumanVerdict(
        ticket,
        {
          outcome: verdict.outcome,
          ...(verdict.comments !== undefined && { comments: verdict.comments }),
        },
        verdict.resolvedByUserId,
      );
      const reconciled = await reconcileTicket(ticketId, {
        resolvedByUserId: verdict.resolvedByUserId,
      });
      if (!reconciled.done) {
        throw new Error(
          `ticket ${ticketId}: result delivered but the step did not reconcile (${reconciled.state})`,
        );
      }
    } catch (error) {
      if (error instanceof WorkflowSignalError) {
        // Mirror the route's 502 contract: the ticket stays `pending` (the
        // verdict is durable in the store; the next reconcile sweep retries the
        // signal), but the caller MUST learn the workflow has not got it.
        this.logger.warn(
          {
            ticketId,
            workflowId: workflowIdFor(ticket.changeRequestId),
            correlationId: ticket.correlationId,
            error,
          },
          'agent_session.submit.signal_failed',
        );
        throw new WorkflowSignalFailedError(ticketId, error);
      }
      throw error;
    } finally {
      await this.hosted.close(ticketId);
    }

    // The reconcile bumped for the verdict; this one is for the session's
    // own end state on the record. The page's debounce folds the two.
    await getCrChangeNotifier().bump(
      ticket.changeRequestId,
      'session.changed',
      ticket.phaseId ?? undefined,
    );
    this.logger.info(
      { ticketId, outcome: verdict.outcome, correlationId: ticket.correlationId },
      'agent_session.submitted',
    );
  }

  // Close + unregister WITHOUT resolving the ticket (it stays pending).
  //
  // Clearing the resume anchor is the point of the button. Resume exists so a
  // crash or an idle reclaim does not lose the transcript — but a person
  // clicking Cancel is saying "that run went wrong, start over", and resuming
  // hands the model back the exact conversation they just killed. A triage
  // that had talked itself into shelling out git commands came back after
  // every cancel with "I've already completed the analysis and written the
  // verdict file — let me try the git operations again", forever. Cancel now
  // means cancel.
  async cancel(ticketId: string): Promise<void> {
    await this.hosted.close(ticketId);
    await this.hosted.forget(ticketId);
    const ticket = await getInteractiveTicketService().findById(ticketId);
    if (ticket !== null) {
      await getCrChangeNotifier().bump(
        ticket.changeRequestId,
        'session.changed',
        ticket.phaseId ?? undefined,
      );
    }
    this.logger.info({ ticketId }, 'agent_session.cancelled');
  }

  // ── Phase 11 — park / idle (the host's) ─────────────────────────────────

  // Tear the process down but keep the resume anchor: an idle reclaim or a
  // failed relay is not the owner saying "start over", so the next
  // startForTicket picks the transcript back up.
  async park(ticketId: string, reason: ParkReason): Promise<void> {
    await this.hosted.park(ticketId, reason);
  }

  isParked(ticketId: string): boolean {
    return this.hosted.isParked(ticketId);
  }

  parkedFor(ticketId: string): ParkedSession | undefined {
    return this.hosted.parkedFor(ticketId);
  }

  touch(ticketId: string): void {
    this.hosted.touch(ticketId);
  }

  idleTimerActive(ticketId: string): boolean {
    return this.hosted.idleTimerActive(ticketId);
  }

  onParked(listener: ParkedListener): () => void {
    return this.hosted.onParked(listener);
  }

  hasSession(ticketId: string): boolean {
    return this.hosted.has(ticketId);
  }

  sessionIdFor(ticketId: string): string | undefined {
    return this.hosted.sessionIdFor(ticketId);
  }

  // The tickets with a live session. The host may hold a feature's sessions
  // too; they are not tickets.
  enumerate(): { ticketId: string }[] {
    return this.hosted
      .enumerate()
      .filter(({ key }) => ticketIdOfSessionKey(key) !== null)
      .map(({ key }) => ({ ticketId: key }));
  }

  // ── internals ──────────────────────────────────────────────────────────

  // model + authMode for the session come from the activity's resolved agent
  // config: resolve the assignment (most-specific scope wins) → load the Agent
  // row → mapAgentToConfig. Both must be present — a Claude session has no
  // runtime fallback for either (mirrors the headless executor's contract).
  // Caps ride along (request-intake §3.1); null = uncapped. The turn cap is the session setting.
  private async resolveAgentConfig(ticket: InteractiveTicketRow): Promise<ResolvedSessionConfig> {
    const resolved = await resolveAssignmentForChangeRequest({
      activityType: ticket.activityType,
      repositoryId: ticket.repositoryId,
      changeRequestId: ticket.changeRequestId,
    });
    const agentId = resolved?.assignment.agentId;
    if (!agentId) {
      throw new Error(
        `no agent assigned for activity ${ticket.activityType} (ticket ${ticket.id})`,
      );
    }
    const agent = await getAgentService().findById(agentId);
    if (!agent) {
      throw new Error(`agent ${agentId} not found (ticket ${ticket.id})`);
    }
    const config = agentConfigForAssignment(agent);
    if (config.model === null) {
      throw new Error(`agent ${agent.name} has no model configured (ticket ${ticket.id})`);
    }
    if (config.authMode === null) {
      throw new Error(`agent ${agent.name} has no authMode configured (ticket ${ticket.id})`);
    }
    // Which credentials a harness can hold a platform-driven session with is
    // the HARNESS's business: the catalog validates the pairing per harness
    // (`assertAuthModeSupported`), and each session adapter rejects a mode it
    // cannot honour — Claude Code refuses 'none', dsh accepts it for an
    // unauthenticated route. No backstop here would be honest about all three.
    return {
      harness: config.harness,
      model: config.model,
      authMode: config.authMode,
      // The session settings at the ticket's repository, in the harness's unit — never the agent
      // row's maxTurns (_plans/agent-run-caps-as-settings.md 2.4; `sessionTurnCapAt` says why).
      maxTurns: await sessionTurnCapAt(config, sessionCapScope(ticket.repositoryId, null)),
      maxBudgetUsd: config.maxBudgetUsd,
      effort: config.effort,
      fast: config.fast === true,
      agentId: agent.id,
      mode: config.mode,
      family: agent.family,
    };
  }
}

// The read-scope prompt section. Says plainly that it is a starting point and
// not a boundary — an agent told "these are the files" that then believes it
// may not read anything else will stop short of understanding the change
// (R5.2), and that failure is quieter and worse than reading too much.
function renderReadScopeSection(scope: {
  files: string[];
  totalFiles: number;
  truncated: boolean;
  unscoped: boolean;
}): string {
  if (scope.unscoped) {
    return [
      '## Read scope',
      '',
      'This change request has no area classification (intake has not run, or classified nothing),',
      'so no read scope could be computed. Read whatever you need.',
    ].join('\n');
  }
  const header = scope.truncated
    ? `The ${String(scope.totalFiles)} files below are the code map's scope for this change request (first ${String(scope.files.length)} shown).`
    : `The ${String(scope.totalFiles)} files below are the code map's scope for this change request.`;
  return [
    '## Read scope',
    '',
    header,
    'Start here. This is a starting point, NOT a boundary — read anything else you need to',
    'understand the change, and say so if the scope looks wrong.',
    '',
    ...scope.files.map((filePath) => `- ${filePath}`),
  ].join('\n');
}

// Repo-root-relative read off the worktree, `null` when absent. The read-scope
// resolver needs it to find `_rogo/*.yaml` in the listing it was handed.
async function readWorktreeFile(worktreePath: string, relPath: string): Promise<string | null> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- path derives from the ticket's own worktree
    return await readFile(path.join(worktreePath, relPath), 'utf8');
  } catch (error: unknown) {
    if (!isAbsence(error, ['ENOENT', 'ENOTDIR'])) {
      getLogger().warn({ err: error, path: relPath }, 'session.worktree_file_unreadable');
    }
    return null;
  }
}

// The ports a hosted run's `ask_person` needs, when they are wired (05-asking-the-person).
function personAskPortsOf(): { personAsks?: PersonAskPorts } {
  const store = findPersonAskStore();
  if (store === undefined) return {};
  const judge = findAskJudge();
  // Where an ask on a claim dispute is kept for the review bench (verified-review-cycle 3.4).
  const disputes = findClaimDisputes();
  return {
    personAsks: {
      store,
      ...(judge !== undefined && { judge }),
      ...(disputes !== undefined && { disputes }),
    },
  };
}

// What a hosted run of the ticket's step may ask (05): the frozen settings and the step's asks.
async function askPersonOfTicket(ticket: InteractiveTicketRow): Promise<AskPersonRun | undefined> {
  const store = findPersonAskStore();
  if (store === undefined || ticket.stepKey === null) return undefined;
  const settings = askPersonFor(
    await getFrozenSettings().read(ticket.changeRequestId),
    ticket.activityType,
    { member: false },
  );
  if (settings === null) return undefined;
  return askPersonRunOf(
    settings,
    await store.listForChangeRequest(ticket.changeRequestId),
    ticket.stepKey,
    await askRoundsOf(ticket.changeRequestId, ticket.activityRecordId),
  );
}
