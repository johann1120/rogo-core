// Change request intake's service (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "`IntakeService`"), over its ports only: start an intake on a
// work item, carry the conversation (answers, a skipped batch, a changed
// answer, comments, messages), approve the version the person read, and the
// rest of an intake's life — continue as an Epic, close, cancel — and what
// happens when its session is parked.
//
// Nothing here touches the CR side or the work items' store: change requests
// are created and started through `ChangeRequestGateway`, linked and planned
// through `WorkItemChangeRequests`, and the work item is read through
// `WorkItemReader`. A hosted intake is a session held by the host
// (`SessionHost`), keyed `cr-intake:<id>`; a headless one a short workflow of
// its own (`HeadlessIntakeLauncher`).

import {
  type IntakeAnswer,
  mustBeSubmittedAgain,
  type Proposal,
  proposalSchema,
  type RecordDecisionInput,
} from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import { agentConfigForAssignment } from '../../../agent-execution/core/domain/mapAgentToConfig.js';
import { fastForRun } from '../../../agent-execution/core/domain/run-effort.js';
import {
  sessionCapScope,
  sessionTurnCapAt,
} from '../../../agent-execution/core/domain/session-caps.js';
import { featureSessionKey } from '../../../agent-execution/core/domain/session-key.js';
import { getAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import { getConversationStore } from '../../../agent-execution/core/ports/ConversationStore.port.js';
import {
  ConversationRefusedError,
  getConversations,
  type QuestionBatch,
} from '../../../agent-execution/core/ports/Conversations.port.js';
import {
  type MountedToolsets,
  mountForId,
  NOTHING_MOUNTED,
  toolsetsWired,
  withToolsets,
} from '../../../agent-execution/core/ports/ConversationToolsets.port.js';
import { getEffectiveAgentResolver } from '../../../agent-execution/core/ports/EffectiveAgentResolver.port.js';
import {
  getSessionHost,
  type SessionParkReason,
} from '../../../agent-execution/core/ports/SessionHost.port.js';
import type { OwnerAnswerItem } from '../../../agent-execution/core/ports/session-tools.js';
import { getWorkSignal } from '../../../dispatch/core/ports/WorkSignal.port.js';
import { getAuditEmitter } from '../../../platform/core/ports/AuditEmitter.port.js';
import { withRunContext } from '../../../run-context.js';
import { runQuestionsPort } from '../../../run-insights/core/ports/RunQuestions.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { type Actor, actorFromId, person } from '../../../shared/core/domain/actor.js';
import { AlreadyStartedError, CrNotStartableError } from '../../../shared/core/domain/errors.js';
import {
  getWorkItemChangeRequests,
  StartRefusedError,
} from '../../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import type { WorkItemForIntake } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { getWorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { getChangeRequestGateway } from '../ports/ChangeRequestGateway.port.js';
import { getFeatureExperiments } from '../ports/FeatureExperiments.port.js';
import { getStepCommentService } from '../ports/StepCommentService.port.js';
import { runToolsPorts } from '../run-tools/registry.js';
import { type ActivityHost, createEngine } from '../structured-contract/index.js';
import { renderBrief } from './brief.js';
import { crIntakeContract } from './contract.js';
import { ApproveIncompleteError, IntakeRefusedError, isIntakeRefusalCode } from './errors.js';
import { lastSubmittedAt, writesSince } from './follow-up.js';
import { intakeKind, intakeKindFor } from './kinds/registry.js';
import { ownerDecisions } from './needs.js';
import { getHeadlessIntakeLauncher } from './ports/HeadlessIntakeLauncher.port.js';
import { getIntakeCheckouts } from './ports/IntakeCheckouts.port.js';
import { getIntakePrompts } from './ports/IntakePrompts.port.js';
import { getIntakeRunState } from './ports/IntakeRunState.port.js';
import { getIntakeStore, type NewDecision } from './ports/IntakeStore.port.js';
import { CR_INTAKE_PURPOSE } from './purpose-id.js';
import {
  CR_INTAKE_ACTIVITY,
  CR_INTAKE_FEATURE,
  intakeOwner,
  prepareIntakeRun,
  workItemDigest,
} from './run.js';
import { isLive, livenessOf } from './run-state.js';
import {
  type OwnerShape,
  ownerShapeOf,
  SHAPE_DECISION_ID,
  shapeDecision,
  shapeWords,
} from './shape.js';
import { toIntakeResult } from './to-intake-result.js';
import { intakeTrials } from './trials.js';
import {
  type Intake,
  type IntakePurpose,
  type IntakeQuestion,
  type IntakeStatus,
  isOpenIntakeStatus,
  type QuestionAnswer,
} from './types.js';

const ROGO = Viewer.rogo('intake reads the work item it shapes and the change requests around it');

// The agent intake runs on, and the repository it was chosen for (null when a harness pinned it on
// a work item with no repository).
interface IntakeAgent {
  agentId: string;
  mode: 'auto_session' | 'headless';
  repositoryId: string | null;
}

export interface IntakeServiceOptions {
  // Outside production a harness may name the agents an intake runs on.
  production: boolean;
  logWarn: (message: string, fields: Record<string, unknown>) => void;
  // An info line (a resume someone asked for, and who). Absent: nothing is logged.
  logInfo?: (message: string, fields: Record<string, unknown>) => void;
}

export interface Pin {
  activityType: string;
  agentId: string;
}

export interface ApproveInput {
  // The version the person read: any other is refused STALE.
  version: number;
  // A title the person edited, by the CR's key.
  titles?: Record<string, string>;
  // Outside production only, for the harnesses: what each change request is
  // created with, and whether approve starts a single change request (a
  // harness that pins more before starting starts it itself). An Epic's plan
  // starts nothing either way (`startSingle`).
  harness?: { autoMerge?: boolean; targetBranch?: string; start?: boolean };
}

// The session a hosted intake runs in has the person on the other end: the
// owner dialogue is on. Nothing is obtained from it — its submission is kept
// by the submit tool, and approve reads the store.
const HOSTED: ActivityHost = {
  obtainSubmission: () =>
    Promise.reject(
      new Error('a hosted intake is never run to a submission: approve reads the store'),
    ),
  ownerDialogue: (ctx, callId, questionIds) => ctx.awaitOwnerAnswer(callId, questionIds),
};

const CLOSED_CR = new Set(['cancelled', 'failed']);

// A write besides a message, as the base conversation carries it (`purpose.ts` parses it):
// a comment on a part of the proposal, or a changed earlier answer. Absent = a message.
// The person's shape decision is a write too (_plans/intake-reruns-and-ask-about-intake.md, 3.4).
export type IntakeContext =
  | { comment: { anchor: string; text: string } }
  | { change: { questionId: string; answer: IntakeAnswer } }
  | { shape: OwnerShape }
  | undefined;

// What a write kept, for the analyst's words.
export type IntakeAccepted =
  | { kind: 'message'; text: string }
  | { kind: 'comment'; anchor: string; text: string }
  | { kind: 'change'; questionId: string; before: string; after: string }
  | { kind: 'shape'; shape: OwnerShape };

export class IntakeService {
  // Approvals running in this process: a second approve meanwhile is
  // refused, while one left `approving` by a failure may continue.
  private readonly approving = new Set<string>();
  // The answers a person chose, by intake, while the base takes them: the store keeps the choice
  // as made (the recommendation as such), the session gets the option it names.
  private readonly given = new Map<string, Map<string, IntakeAnswer>>();
  // What a headless intake's write kept, between its `accept` and the base's echo: the run it
  // launches after the echo is told it in these words (_plans/intake-reruns-and-ask-about-intake.md,
  // 1.3). The base runs one call per key at a time, so one entry per intake is enough.
  private readonly stored = new Map<string, IntakeAccepted>();

  constructor(private readonly options: IntakeServiceOptions) {}

  // ── Start ────────────────────────────────────────────────────────────────

  async start(
    customerId: string,
    workItemId: string,
    by: string | null,
    opts: {
      assignments?: Pin[];
      stepParameters?: Record<string, unknown>;
      // Stage 4, 9b: `rework` an Epic's plan, for `reason`.
      purpose?: IntakePurpose;
      reason?: string;
      // The owner's shape to start with (`intake_restart` passes the one it cancelled, 3.7).
      // Absent: the latest one an earlier intake of the work item holds.
      ownerShape?: OwnerShape;
    } = {},
  ): Promise<Intake> {
    const store = getIntakeStore();
    const workItem = await getWorkItemReader().get(customerId, workItemId, ROGO);
    if (workItem === null) {
      throw new IntakeRefusedError('WORK_ITEM_NOT_FOUND', `work item ${workItemId} not found`);
    }
    const purpose = opts.purpose ?? 'shape';
    if (purpose === 'rework') await this.refuseRework(workItem, opts.reason);
    const kind = intakeKindFor(workItem.kind);
    if (kind === null) {
      throw new IntakeRefusedError(
        'NOT_A_SOURCE',
        `${workItem.displayNumber} is an Initiative: its work is in its Epics`,
      );
    }
    if (workItem.status === 'done' || workItem.status === 'canceled') {
      throw new IntakeRefusedError(
        'WORK_ITEM_CLOSED',
        `${workItem.displayNumber} is ${workItem.status}`,
      );
    }
    if (purpose === 'shape') await this.refuseSecondChangeRequest(workItem);

    const agent = await this.agentFor(workItem, opts.assignments);
    const pins = await getIntakeCheckouts().pin(
      workItem.repositories.map((r) => ({ repositoryId: r.id })),
    );
    const pinned = Object.fromEntries(pins.map((p) => [p.repositoryId, p.sha]));
    const intake = await store.create({
      customerId,
      workItemId,
      workItemRef: workItem.displayNumber,
      kind: kind.kind,
      purpose,
      reason: purpose === 'rework' ? (opts.reason ?? null) : null,
      mode: agent.mode,
      pinned,
      doneWhen: workItem.doneWhen,
      workItemVersion: new Date(workItem.updatedAt),
      workItemDigest: workItemDigest(workItem),
      assignments: this.options.production ? null : (opts.assignments ?? null),
      createdBy: by,
    });
    await store.upsertDecisions(intake.id, [
      ...(await this.carriedDecisions(workItem, intake)),
      ...(purpose === 'shape' && kind.kind !== 'epic'
        ? await this.carriedShape(workItem.id, intake, opts.ownerShape)
        : []),
    ]);
    // The base conversation's row (_plans/mvp-rework/03-move-chats-onto-base.md, 1.0), both
    // modes, before the session or the run: a headless intake's has no session key (no session
    // ever opens), and the base still derives `cr-intake:<id>` for the room its page listens on.
    await getConversationStore().create({
      id: intake.id,
      purpose: CR_INTAKE_PURPOSE,
      type: 'work_item',
      ref: { workItemId },
      customerId,
      openedBy: by,
      activityType: CR_INTAKE_ACTIVITY,
      agentId: agent.agentId,
      sessionKey:
        agent.mode === 'auto_session' ? featureSessionKey(CR_INTAKE_FEATURE, intake.id) : null,
    });

    await (agent.mode === 'auto_session'
      ? this.openSession(intake, agent, null)
      : getHeadlessIntakeLauncher().launch({
          intakeId: intake.id,
          agentId: agent.agentId,
          ...(!this.options.production &&
            opts.stepParameters !== undefined && { stepParameters: opts.stepParameters }),
        }));
    return (await store.get(intake.id)) ?? intake;
  }

  // A rework is an Epic's, with a plan to rework, and says why (stage 4, 9b).
  private async refuseRework(
    workItem: WorkItemForIntake,
    reason: string | undefined,
  ): Promise<void> {
    if (workItem.kind !== 'epic') {
      throw new IntakeRefusedError(
        'REWORK_NEEDS_EPIC',
        `${workItem.displayNumber} is not an Epic: only an Epic's plan is reworked`,
      );
    }
    if (reason === undefined || reason.trim() === '') {
      throw new IntakeRefusedError('REWORK_NEEDS_REASON', 'a rework says why: give its reason');
    }
    if ((await getWorkItemChangeRequests().planOf(workItem.id)) === null) {
      throw new IntakeRefusedError(
        'REWORK_NEEDS_PLAN',
        `${workItem.displayNumber} has no plan yet: start an intake to make one`,
      );
    }
  }

  // A Request, a Bug or Tech debt has one change request: a second intake
  // only once that one was cancelled or failed.
  private async refuseSecondChangeRequest(workItem: WorkItemForIntake): Promise<void> {
    if (workItem.kind === 'epic') return;
    const links = await getWorkItemChangeRequests().ofWorkItem(workItem.id, ROGO);
    if (links.length === 0) return;
    const summaries = await getChangeRequestGateway().summaries(
      links.map((l) => l.changeRequestId),
      ROGO,
    );
    const live = summaries.filter((s) => !CLOSED_CR.has(s.status));
    if (live.length > 0) {
      throw new IntakeRefusedError(
        'HAS_CHANGE_REQUEST',
        `${workItem.displayNumber} already has ${live.map((s) => s.displayNumber).join(', ')}`,
        { changeRequestIds: live.map((s) => s.id) },
      );
    }
  }

  // The agent for `cr_intake`: the one a harness names (outside production),
  // else the assignment in force for the work item's primary repository — the
  // repository of its first functional area, else of its first project. That repository rides
  // along: the session's turn cap is read at it.
  private async agentFor(
    workItem: WorkItemForIntake,
    pins: Pin[] | undefined,
  ): Promise<IntakeAgent> {
    const pinned = this.options.production
      ? undefined
      : pins?.find((p) => p.activityType === CR_INTAKE_ACTIVITY)?.agentId;
    const repositoryId =
      workItem.functionalAreas[0]?.repositoryId ?? workItem.repositories[0]?.id ?? null;
    let agentId = pinned;
    if (agentId === undefined && repositoryId !== null) {
      const resolved = await getEffectiveAgentResolver().resolve({
        activityType: CR_INTAKE_ACTIVITY,
        repositoryId,
      });
      agentId = resolved?.assignment.agentId ?? undefined;
    }
    if (agentId === undefined) {
      throw new IntakeRefusedError('NO_AGENT', 'no agent is assigned to cr_intake');
    }
    const agent = await getAgentService().findById(agentId);
    if (agent === null) throw new IntakeRefusedError('NO_AGENT', `agent ${agentId} not found`);
    const config = agentConfigForAssignment(agent);
    if (config.harness === 'none' && config.type !== 'null') {
      throw new IntakeRefusedError(
        'NO_AGENT',
        `${agent.name} runs no model: change request intake needs an analyst`,
      );
    }
    const mode = config.mode;
    if (mode === 'user_session') {
      throw new IntakeRefusedError(
        'USER_SESSION_NOT_ALLOWED',
        'change request intake runs as a hosted session or headless — never from an editor',
      );
    }
    return {
      agentId,
      mode: mode === 'auto_session' ? 'auto_session' : 'headless',
      repositoryId,
    };
  }

  // What the form settled, and the owner's answers of this work item's earlier
  // approved intakes, as decisions with source `carried`: the analyst does
  // not ask them again.
  private async carriedDecisions(
    workItem: WorkItemForIntake,
    intake: Intake,
  ): Promise<RecordDecisionInput[]> {
    const store = getIntakeStore();
    const kind = intakeKindFor(workItem.kind);
    const fromForm = kind?.carried(workItem) ?? [];
    const fromEarlier: RecordDecisionInput[] = [];
    for (const earlier of await store.forWorkItem(workItem.id)) {
      if (earlier.id === intake.id || earlier.status !== 'approved') continue;
      for (const d of await store.decisions(earlier.id)) {
        // The shape is carried apart, under its own id (`carriedShape`).
        if (d.source !== 'owner' || d.id === SHAPE_DECISION_ID) continue;
        fromEarlier.push({
          id: d.id,
          decision: d.decision,
          chosen: d.chosen,
          reason: truncate(`from intake ${String(earlier.number)}: ${d.reason}`, 400),
          source: 'carried',
        });
      }
    }
    return [...fromForm, ...fromEarlier].map((d, i) => ({ ...d, id: `D${String(i + 1)}` }));
  }

  // The owner's shape, carried into a new intake on the work item (3.7): the one given, else the
  // latest earlier intake's that has one — cancelled, failed or approved alike, so a restart keeps
  // it — kept as `D-shape`, source `carried`, still binding. `carriedDecisions` cannot carry it: it
  // reads approved intakes only and renumbers what it carries.
  private async carriedShape(
    workItemId: string,
    intake: Intake,
    given: OwnerShape | undefined,
  ): Promise<NewDecision[]> {
    if (given !== undefined) {
      return [shapeDecision(given, 'carried', 'Kept from the intake this one restarts.')];
    }
    const store = getIntakeStore();
    // Newest first: a newer choice wins over an older one.
    for (const earlier of await store.forWorkItem(workItemId)) {
      if (earlier.id === intake.id) continue;
      const shape = ownerShapeOf(await store.decisions(earlier.id));
      if (shape === undefined) continue;
      return [
        shapeDecision(
          shape,
          'carried',
          `The owner decided ${shapeWords(shape)} in intake ${String(earlier.number)}.`,
        ),
      ];
    }
    return [];
  }

  // ── The session ─────────────────────────────────────────────────────────

  // Opens the intake's session — again, when it was parked, from the
  // provider's transcript, with `message` as what it missed.
  private async openSession(
    intake: Intake,
    chosen: IntakeAgent,
    message: string | null,
    background = false,
  ): Promise<void> {
    const { agentId } = chosen;
    const agent = await getAgentService().findById(agentId);
    if (agent === null) throw new IntakeRefusedError('NO_AGENT', `agent ${agentId} not found`);
    const config = agentConfigForAssignment(agent);
    if (config.model === null || config.authMode === null) {
      throw new IntakeRefusedError('NO_AGENT', `agent ${agent.name} cannot hold a hosted session`);
    }
    const run = await prepareIntakeRun(intake, 'hosted', agentId, today());
    const engine = createEngine({
      persister: getArtifactPersister(),
      comments: getStepCommentService(),
      audit: getAuditEmitter(),
      ...runToolsPorts(),
      ...runQuestionsPort(),
    });
    const prepared = await engine.prepare(
      { contract: crIntakeContract, activityRole: 'analyst' },
      HOSTED,
      run.context,
    );
    const key = featureSessionKey(CR_INTAKE_FEATURE, intake.id);
    // The session settings at the repository the agent was chosen for, else the intake's customer
    // — never the agent row's maxTurns (_plans/agent-run-caps-as-settings.md 2.4).
    const maxTurns = await sessionTurnCapAt(
      config,
      sessionCapScope(chosen.repositoryId, intake.customerId),
    );
    // 11 R5: the Rogo toolsets intake's purpose offers the person, through 12's guard.
    const mounted = toolsetsWired()
      ? await this.toolsetsFor(intake.id, config.model)
      : NOTHING_MOUNTED;
    await getSessionHost().open({
      key,
      owner: intakeOwner(intake),
      // A reopen nobody waits on (after a restart) waits out a previous boot's lease
      // (_plans/mvp-rework/01-session-resume.md, Decision 7).
      ...(background && { background }),
      harness: config.harness,
      maxBudgetUsd: config.maxBudgetUsd,
      agentId,
      params: withToolsets(
        {
          cwd: run.root,
          ...(run.pictureDirs.length > 0 && { additionalDirectories: run.pictureDirs }),
          initialPrompt: message ?? run.prompt.first,
          model: config.model,
          authMode: config.authMode,
          // People's work: on ANTHROPIC_API_KEY when `apiKeyFor` lists it (claude-api-key-per-use).
          apiKeyUse: 'intake',
          permissionMode: 'default',
          correlationId: key,
          systemPromptAppend: `${run.prompt.system}\n\n${prepared.outputSchema}`,
          sessionTools: prepared.session.sessionTools,
          tools: prepared.session.tools,
          allowedTools: prepared.session.allowedTools,
          disallowedTools: prepared.session.disallowedTools,
          settingSources: [],
          ...(maxTurns !== null && { maxTurns }),
          ...(config.effort !== null && { effort: config.effort }),
          ...fastForRun(config),
        },
        mounted,
      ),
    });
    await getIntakeStore().setSession(intake.id, key);
  }

  // The toolsets for an intake's session: its conversation's view, mounted (nothing when there is
  // no base or no view — a toolset never stops the session).
  private toolsetsFor(intakeId: string, model: string): Promise<MountedToolsets> {
    return mountForId(intakeId, { model }, (error) => {
      this.options.logWarn('cr_intake.toolsets.failed', {
        intakeId,
        err: error,
      });
    });
  }

  // Into the live session, or — when it is parked — opening it again with
  // this as the message it missed.
  private async tell(intake: Intake, text: string, opts: { queue?: boolean } = {}): Promise<void> {
    if (intake.mode !== 'auto_session') return;
    const key = featureSessionKey(CR_INTAKE_FEATURE, intake.id);
    const sent = await getSessionHost().send(key, text, opts);
    if (sent === 'sent') return;
    await this.reopen(intake, text);
  }

  // Back to the analyst with something to redo: told, when hosted; run
  // again, when headless — a headless run reads the work item afresh, with `text` as what changed
  // (_plans/intake-reruns-and-ask-about-intake.md, 1.4). A run already open takes it in itself
  // after its submit (1.5): the launch is then a no-op.
  private async runAgain(intake: Intake, text: string): Promise<void> {
    if (intake.mode === 'auto_session') {
      await this.tell(intake, text);
      return;
    }
    await getHeadlessIntakeLauncher().launch({
      intakeId: intake.id,
      agentId: await this.sessionAgentOf(intake),
      ...(text.trim() !== '' && { followUp: text }),
    });
  }

  private async reopen(intake: Intake, message: string, background = false): Promise<void> {
    await this.openSession(intake, await this.sessionAgent(intake), message, background);
  }

  private async sessionAgentOf(intake: Intake): Promise<string> {
    const { agentId } = await this.sessionAgent(intake);
    return agentId;
  }

  private async sessionAgent(intake: Intake): Promise<IntakeAgent> {
    const workItem = await this.readWorkItem(intake);
    return this.agentFor(workItem, intake.assignments ?? undefined);
  }

  // A parked session of this feature: after a restart, one whose turn it is
  // (`reading`, `drafting`) opens again on its own; one waiting for the
  // person stays parked until they write. Idle or not, its checkouts go.
  async onParked(key: string, why: SessionParkReason): Promise<void> {
    const id = key.slice(CR_INTAKE_FEATURE.length + 1);
    const intake = await getIntakeStore().get(id);
    if (intake === null) return;
    getFeatureExperiments().stop(id);
    if (why === 'restart' && (intake.status === 'reading' || intake.status === 'drafting')) {
      await this.reopen(intake, 'The session restarted; carry on from your last draft.', true);
      return;
    }
    await getIntakeCheckouts().release(id);
  }

  // ── The conversation ────────────────────────────────────────────────────
  //
  // Every write the person (or a System through `IntakeActions`) makes — a message, a comment, a
  // changed answer, the batch's answers or its skip — goes through the base conversation
  // (_plans/mvp-rework/03-move-chats-onto-base.md, step 1): checked, then echoed into the thread,
  // then told to the analyst, or held while a batch waits and told with its answers. These are
  // thin callers; the `cr_intake` purpose (`purpose.ts`) calls back into the hooks below them.

  async answer(
    id: string,
    answers: { questionId: string; answer: IntakeAnswer }[],
    by: string | null,
  ): Promise<void> {
    const intake = await this.require(id);
    const batch = await this.waitingBatch(intake);
    const items = answers.map((a) => answerItem(a, batch));
    // What the person chose, as they chose it (the recommendation kept as such), for the store.
    this.given.set(id, new Map(answers.map((a) => [a.questionId, a.answer])));
    try {
      await viaBase(() =>
        getConversations().answer(intakeKey(intake), batchRefOf(batch), items, writer(by)),
      );
    } finally {
      this.given.delete(id);
    }
  }

  // Ends a waiting batch with the person's message and no answers: the base's skip.
  async skip(id: string, text: string, by: string | null): Promise<void> {
    const intake = await this.require(id);
    const batch = await this.waitingBatch(intake);
    await viaBase(() =>
      getConversations().answer(intakeKey(intake), batchRefOf(batch), [], writer(by), text),
    );
  }

  async changeAnswer(
    id: string,
    questionId: string,
    answer: IntakeAnswer,
    by: string | null,
  ): Promise<void> {
    const intake = await this.require(id);
    const questions = await getIntakeStore().questions(id);
    const question = questions.find((q) => q.id === questionId);
    const words = question === undefined ? '' : ` to "${answerText(question, answer)}"`;
    await this.post(
      intake,
      `Changed ${questionId}${words}`,
      { change: { questionId, answer } },
      by,
    );
  }

  async comment(id: string, anchor: string, text: string, by: string | null): Promise<void> {
    const intake = await this.require(id);
    await this.post(intake, `On ${anchor}: ${text}`, { comment: { anchor, text } }, by);
  }

  async message(id: string, text: string, by: string | null): Promise<void> {
    const intake = await this.require(id);
    await this.post(intake, text, undefined, by);
  }

  private async post(
    intake: Intake,
    text: string,
    context: IntakeContext,
    by: string | null,
  ): Promise<void> {
    await viaBase(() =>
      getConversations().deliver(intakeKey(intake), {
        text,
        by: writer(by),
        ...(context !== undefined && { context }),
      }),
    );
  }

  // ── The purpose's hooks (called by the base, through `purpose.ts`) ──────

  // A write's own records, before the echo: the comment (a message is one, anchored `message`)
  // or the changed answer kept, and a submitted proposal sent back to drafting. Record only on a
  // headless intake: no session ever opens for it.
  async acceptWrite(
    id: string,
    input: { text: string; context?: IntakeContext; by: string },
  ): Promise<IntakeAccepted | 'stored'> {
    const intake = await this.require(id);
    const store = getIntakeStore();
    const context = input.context;
    let accepted: IntakeAccepted;
    if (context !== undefined && 'change' in context) {
      const { questionId, answer } = context.change;
      const questions = await store.questions(id);
      const question = questions.find((q) => q.id === questionId);
      if (question?.answer == null) {
        throw new IntakeRefusedError(
          'QUESTION_NOT_ANSWERED',
          `${questionId} has no answer to change`,
        );
      }
      const before = answerText(question, question.answer);
      await store.answer(id, [{ questionId, answer }], input.by);
      accepted = { kind: 'change', questionId, before, after: answerText(question, answer) };
    } else if (context !== undefined && 'comment' in context) {
      const { anchor, text } = context.comment;
      await store.addComment(id, { anchor, text, by: input.by });
      accepted = { kind: 'comment', anchor, text };
    } else if (context !== undefined && 'shape' in context) {
      accepted = await this.acceptShape(intake, context.shape, input.by);
    } else {
      await store.addComment(id, { anchor: 'message', text: input.text, by: input.by });
      accepted = { kind: 'message', text: input.text };
    }
    await this.backToDrafting(intake);
    if (intake.mode === 'auto_session') return accepted;
    this.stored.set(id, accepted);
    return 'stored';
  }

  // The person's shape (3.4): `D-shape` as theirs, and a write of its own (anchored `shape`) — so
  // it moves the owner revision, a run that read the intake before it goes again (1.5, 1.7), and a
  // rerun's follow-up names it. Only a work item that takes one change request has a shape to
  // decide: an Epic's intake takes as many as its plan needs.
  private async acceptShape(
    intake: Intake,
    shape: OwnerShape,
    by: string,
  ): Promise<IntakeAccepted> {
    if (intake.kind === 'epic' || intake.purpose === 'rework') {
      throw new IntakeRefusedError(
        'SHAPE_SETTLED',
        `intake ${String(intake.number)} is an Epic's: it takes as many change requests as its plan needs`,
      );
    }
    if (!DECIDABLE.has(intake.status)) {
      throw new IntakeRefusedError(
        'NOT_DECIDABLE',
        `intake ${String(intake.number)} is ${intake.status}: its shape is no longer open`,
      );
    }
    const store = getIntakeStore();
    await store.upsertDecisions(intake.id, [
      shapeDecision(shape, 'owner', `Decided by ${by} on the intake.`),
    ]);
    await store.addComment(intake.id, { anchor: SHAPE_ANCHOR, text: shapeWords(shape), by });
    return { kind: 'shape', shape };
  }

  // After the base echoed a headless intake's write (1.3): the analyst runs again, told it in the
  // words a hosted session gets. Never on a write whose echo failed (the base calls this only after
  // it); a refusal to start (a system down) is logged — "Run the analyst again" recovers it (2.4).
  async afterStoredWrite(id: string, input: { text: string }): Promise<void> {
    const accepted = this.stored.get(id);
    this.stored.delete(id);
    await this.runAgainAfterWrite(id, this.turnText(input, accepted));
  }

  // The same after the echo of a headless intake's answers or skip.
  async afterStoredAnswers(
    id: string,
    batch: QuestionBatch,
    answers: OwnerAnswerItem[],
    skipReason: string | undefined,
  ): Promise<void> {
    await this.runAgainAfterWrite(id, this.answerText(batch, answers, skipReason));
  }

  private async runAgainAfterWrite(id: string, text: string): Promise<void> {
    const intake = await getIntakeStore().get(id);
    if (intake?.mode !== 'headless' || !isRunnable(intake.status)) return;
    try {
      await this.runAgain(intake, text);
    } catch (error) {
      this.options.logWarn('cr_intake.rerun.not_started', { intakeId: id, err: error });
    }
    // The page read the record on the echo, before this launch: tell it the run state moved
    // (2.5), or it keeps "Nothing is running" while a run is queued — no worker pushes anything.
    try {
      await getWorkSignal().changed(intake.customerId, { type: 'intake', id });
    } catch (error) {
      this.options.logWarn('cr_intake.signal_failed', { intakeId: id, err: error });
    }
  }

  // The batch's answers, or its skip, kept before the echo: a batch is answered whole
  // (`ANSWERS_INCOMPLETE` otherwise), and the intake goes back to drafting.
  async acceptAnswers(
    id: string,
    answers: OwnerAnswerItem[],
    by: string,
    skipReason: string | undefined,
  ): Promise<'deliver' | 'stored'> {
    const intake = await this.require(id);
    const store = getIntakeStore();
    const batch = await this.waitingBatch(intake);
    if (skipReason === undefined) {
      const given = new Set(answers.map((a) => a.questionId));
      const missing = batch.filter((q) => !given.has(q.id)).map((q) => q.id);
      if (missing.length > 0) {
        throw new IntakeRefusedError('ANSWERS_INCOMPLETE', `answer ${missing.join(', ')} too`, {
          missing,
        });
      }
      const chosen = this.given.get(id);
      await store.answer(
        id,
        answers.map((a) => ({
          questionId: a.questionId,
          answer: chosen?.get(a.questionId) ?? intakeAnswerOf(a),
        })),
        by,
      );
    } else {
      await store.addComment(id, { anchor: 'skip', text: skipReason, by });
    }
    // The batch is over, whether the waiting call takes the answers or the session opens again
    // with them.
    await store.setStatus(id, 'drafting', { from: ['asking'] });
    // A headless intake asks too: its `ask_owner` keeps the batch and leaves it `asking` before
    // the headless host refuses the wait — so its answers come here, and run it again after the
    // echo (`afterStoredAnswers`).
    return intake.mode === 'auto_session' ? 'deliver' : 'stored';
  }

  // What the analyst is told of a write.
  turnText(input: { text: string }, accepted?: IntakeAccepted): string {
    if (accepted?.kind === 'change') {
      return `The owner changed ${accepted.questionId} from "${accepted.before}" to "${accepted.after}". Update the decisions and the draft.`;
    }
    if (accepted?.kind === 'comment') {
      return `The owner commented on ${accepted.anchor}: "${accepted.text}"`;
    }
    if (accepted?.kind === 'shape') {
      return accepted.shape === 'one'
        ? `The owner decided: one change request (${SHAPE_DECISION_ID}, recorded as theirs). Your needs_epic verdict was a suggestion, and they keep it as one: answer proceed with one change request in one of the work item's repositories, covering every "Done when" line, keep ${SHAPE_DECISION_ID} in the decisions, and submit again.`
        : `The owner decided: it goes on as an Epic (${SHAPE_DECISION_ID}, recorded as theirs). Answer needs_epic with the change requests the Epic would need, keep ${SHAPE_DECISION_ID} in the decisions, and submit again.`;
    }
    return `The owner wrote: "${accepted?.text ?? input.text}"`;
  }

  // What the person wrote while a batch waited, told as one turn once the batch closes.
  heldText(held: readonly { text: string }[]): string {
    const lines = held.map((h) => `- ${h.text}`);
    return ['While you waited, the owner wrote:', ...lines].join('\n');
  }

  // The answers (or the skip) as the first prompt of a session opened again with them.
  answerText(batch: QuestionBatch, answers: OwnerAnswerItem[], skipReason?: string): string {
    if (skipReason !== undefined) {
      return `The owner skipped ${batch.questionIds.join(', ')}: "${skipReason}". Record your assumptions as decisions with source default.`;
    }
    const lines = answers.map((item) => {
      const question = batch.questions.find((q) => q['id'] === item.questionId);
      const options = Array.isArray(question?.['options'])
        ? (question['options'] as { id?: unknown; label?: unknown }[])
        : [];
      const option = options.find((o) => o.id === item.optionId);
      const label = typeof option?.label === 'string' ? option.label : (item.text ?? '');
      const asked = typeof question?.['question'] === 'string' ? question['question'] : '';
      return `- ${item.questionId} (${asked}): ${label}`;
    });
    const first = batch.questionIds[0] ?? '';
    const last = batch.questionIds.at(-1) ?? '';
    return `The owner answered ${first}–${last}:\n${lines.join('\n')}\nRecord each as a decision with source owner and update the draft.`;
  }

  // The base re-opens a parked session with the message it missed, off the request.
  async reopenWith(id: string, firstMessage: string): Promise<void> {
    const intake = await this.require(id);
    if (intake.mode !== 'auto_session') {
      throw new Error(`intake ${String(intake.number)} is headless: it opens no session`);
    }
    await this.reopen(intake, firstMessage, true);
  }

  // Anything the person writes after submit sends the analyst back to it:
  // approve waits for the next submission.
  private async backToDrafting(intake: Intake): Promise<void> {
    await getIntakeStore().setStatus(intake.id, 'drafting', { from: ['submitted'] });
  }

  // ── Approve ─────────────────────────────────────────────────────────────

  async approve(
    id: string,
    input: ApproveInput,
    by: string | null,
  ): Promise<{ key: string; changeRequestId: string; started: boolean }[]> {
    const store = getIntakeStore();
    const intake = await this.require(id);
    if (intake.status === 'approved') {
      throw new IntakeRefusedError(
        'ALREADY_APPROVED',
        `intake ${String(intake.number)} is approved`,
      );
    }
    if (intake.verdict !== 'proceed') {
      throw new IntakeRefusedError('NOT_PROCEED', 'only a proceed verdict creates change requests');
    }
    // The shape resolved again at approval (3.2): a proceed the owner's Epic overrules is not
    // approved as one change request.
    if (
      intake.kind !== 'epic' &&
      intake.purpose === 'shape' &&
      ownerShapeOf(await store.decisions(id)) === 'epic'
    ) {
      throw new IntakeRefusedError(
        'OWNER_SHAPE_EPIC',
        'you decided this goes on as an Epic: the analyst is revising the proposal',
      );
    }
    if (this.approving.has(id)) {
      throw new IntakeRefusedError('APPROVING', 'an approve of this intake is running');
    }
    const claim = await store.claimApproval(id, input.version);
    if (claim.outcome === 'stale') {
      throw new IntakeRefusedError(
        'STALE',
        `version ${String(input.version)} is not the one submitted (v${String(intake.submittedVersion)})`,
        { submittedVersion: intake.submittedVersion },
      );
    }
    if (claim.outcome === 'not_submitted') {
      throw new IntakeRefusedError('NOT_SUBMITTED', 'the analyst has not submitted a proposal');
    }
    if (claim.outcome === 'owner_wrote') {
      throw new IntakeRefusedError(
        'OWNER_WROTE',
        `you wrote after the analyst submitted v${String(input.version)}: it is revising the proposal`,
      );
    }
    // `claimed`, or `approving` left by a failure part-way: continue.
    this.approving.add(id);
    try {
      return await this.runApproval(intake, input, by);
    } finally {
      this.approving.delete(id);
    }
  }

  private async runApproval(
    intake: Intake,
    input: ApproveInput,
    by: string | null,
  ): Promise<{ key: string; changeRequestId: string; started: boolean }[]> {
    const store = getIntakeStore();
    const workItem = await this.readWorkItem(intake);
    if (workItem.status === 'done' || workItem.status === 'canceled') {
      await store.setStatus(intake.id, 'submitted', { from: ['approving'] });
      throw new IntakeRefusedError(
        'WORK_ITEM_CLOSED',
        `${workItem.displayNumber} is ${workItem.status}`,
      );
    }
    if (workItemDigest(workItem) !== intake.workItemDigest) {
      await this.recordReading(intake, workItem, intake.kind);
      await store.setStatus(intake.id, 'drafting', { from: ['approving'] });
      await this.runAgain(intake, workItemChangedText(workItem.displayNumber));
      throw new IntakeRefusedError(
        'WORK_ITEM_CHANGED',
        `${workItem.displayNumber} changed since the intake read it`,
      );
    }
    const stored = await store.proposalAt(intake.id, input.version);
    const proposal: Proposal = proposalSchema.parse(stored?.proposal);

    if (mustBeSubmittedAgain(intake, proposal)) {
      await store.setStatus(intake.id, 'drafting', { from: ['approving'] });
      await this.runAgain(intake, 'Submit the proposal again.');
      throw new IntakeRefusedError(
        'NOT_SUBMITTED',
        'this version says nothing of what you need: the analyst is submitting it again',
      );
    }

    const harness = this.options.production ? {} : (input.harness ?? {});
    // A rework's entries for the Epic's own change requests (stage 4, 9b) are theirs already:
    // only the new ones are created.
    const existing = new Map(
      proposal.changeRequests.flatMap((cr) =>
        cr.existing === undefined ? [] : [[cr.key, cr.existing.changeRequestId] as const],
      ),
    );
    const created = await this.createAndLink(
      intake,
      workItem,
      proposal,
      { titles: input.titles ?? {}, harness, existing },
      by,
    );
    try {
      const idOf = new Map([
        ...existing,
        ...created.map((c) => [c.key, c.changeRequestId] as const),
      ]);
      const planVersion =
        intake.kind === 'epic' && proposal.epicPlan !== undefined
          ? await this.recordPlanOnce(intake, workItem, proposal, idOf)
          : null;
      const restated =
        intake.purpose === 'rework' && planVersion !== null
          ? await this.applyRework(intake, workItem, proposal, {
              idOf,
              planVersion,
              titles: input.titles ?? {},
            })
          : [];
      const startable = [...created, ...restated];
      const started =
        harness.start === false || intake.kind === 'epic'
          ? new Set<string>()
          : await this.startSingle(intake, proposal, startable, by);
      await store.setStatus(intake.id, 'approved', { from: ['approving'], approvedBy: by });
      await this.confirmed(intake);
      await this.endSession(intake);
      return startable.map((c) => ({ ...c, started: started.has(c.key) }));
    } catch (error) {
      throw new ApproveIncompleteError(created, error);
    }
  }

  // The Epic's plan as a new version, with the created change requests' ids in place of the
  // keys and, for a rework, `affected` (stage 4, 9b). An approval continued after a failure finds
  // the version it wrote and writes none again.
  private async recordPlanOnce(
    intake: Intake,
    workItem: WorkItemForIntake,
    proposal: Proposal,
    idOf: ReadonlyMap<string, string>,
  ): Promise<number | null> {
    if (proposal.epicPlan === undefined) return null;
    const links = getWorkItemChangeRequests();
    const latest = await links.planOf(workItem.id);
    if (latest?.source.feature === CR_INTAKE_FEATURE && latest.source.id === intake.id) {
      return latest.version;
    }
    const plan = planWithIds(proposal.epicPlan, idOf);
    const recorded = await links.recordPlan(
      workItem.id,
      proposal.rework === undefined ? plan : { ...plan, affected: proposal.rework.affected },
      { feature: CR_INTAKE_FEATURE, id: intake.id },
    );
    return recorded.version;
  }

  // What a rework changes of the Epic's own change requests (stage 4, 9b): each restated draft's
  // brief rewritten through the CR workflow, its link moved to the new version; each dropped
  // draft cancelled with the rework's reason. Started ones are never touched. Idempotent: a
  // retried approval restates the same text again and finds the drops cancelled.
  private async applyRework(
    intake: Intake,
    workItem: WorkItemForIntake,
    proposal: Proposal,
    options: {
      idOf: ReadonlyMap<string, string>;
      planVersion: number;
      titles: Record<string, string>;
    },
  ): Promise<{ key: string; changeRequestId: string }[]> {
    const store = getIntakeStore();
    const gateway = getChangeRequestGateway();
    const links = getWorkItemChangeRequests();
    const kind = intakeKindFor('epic');
    const names = new Map([
      ...workItem.repositories.map((r) => [r.id, r.name] as const),
      ...workItem.otherRepositories.map((r) => [r.id, r.name] as const),
    ]);
    const doneWhen = new Map(intake.doneWhen.map((line) => [line.id, line.text]));
    const restated: { key: string; changeRequestId: string }[] = [];
    const experiments = await intakeTrials(intake.id);
    for (const [position, cr] of proposal.changeRequests.entries()) {
      if (cr.existing?.action !== 'restate') continue;
      const id = cr.existing.changeRequestId;
      const title = options.titles[cr.key] ?? cr.title;
      const crKind = cr.kind ?? kind?.crKind(workItem);
      await gateway.restateDraft(id, {
        title,
        requirements: renderBrief({ workItem, proposal, key: cr.key, repositoryNames: names }),
        ...(crKind !== undefined && { kind: crKind }),
        areaIds: routingAreaIds(cr.areas),
        intakeResult: toIntakeResult({
          proposal,
          key: cr.key,
          workItem,
          intake: { number: intake.number, workItemRef: intake.workItemRef },
        }),
        experiments,
        ...(intake.assignments !== null && {
          assignments: intake.assignments.filter((a) => a.activityType !== CR_INTAKE_ACTIVITY),
        }),
        briefSha: intake.pinned[cr.repositoryId] ?? null,
      });
      await links.restateLink(
        id,
        {
          covers: cr.covers.map((line) => ({ id: line, text: doneWhen.get(line) ?? '' })),
          after: cr.after.flatMap((key) => options.idOf.get(key) ?? []),
          planVersion: options.planVersion,
        },
        ROGO,
      );
      await store.recordChangeRequest(intake.id, {
        key: cr.key,
        position: position + 1,
        repositoryId: cr.repositoryId,
        title,
        changeRequestId: id,
        linked: true,
      });
      restated.push({ key: cr.key, changeRequestId: id });
    }
    for (const drop of proposal.rework?.drop ?? []) {
      const [summary] = await gateway.summaries([drop.changeRequestId], ROGO);
      if (summary === undefined || summary.status === 'cancelled') continue;
      await gateway.cancelDraft(
        drop.changeRequestId,
        `Dropped by the rework of ${workItem.displayNumber}'s plan (intake ${String(intake.number)}): ${drop.why}`,
      );
    }
    return restated;
  }

  // In order: create each change request through the gateway (idempotent by
  // origin), link it (idempotent by source), record it (idempotent by key).
  private async createAndLink(
    intake: Intake,
    workItem: WorkItemForIntake,
    proposal: Proposal,
    options: {
      titles: Record<string, string>;
      harness: NonNullable<ApproveInput['harness']>;
      // A rework's entries for the Epic's own change requests, by key: not created, only named.
      existing: ReadonlyMap<string, string>;
    },
    by: string | null,
  ): Promise<{ key: string; changeRequestId: string }[]> {
    const { titles, harness, existing } = options;
    const store = getIntakeStore();
    const gateway = getChangeRequestGateway();
    const links = getWorkItemChangeRequests();
    const kind = intakeKindFor(intake.kind === 'epic' ? 'epic' : workItem.kind);
    const names = new Map([
      ...workItem.repositories.map((r) => [r.id, r.name] as const),
      ...workItem.otherRepositories.map((r) => [r.id, r.name] as const),
    ]);
    const doneWhen = new Map(intake.doneWhen.map((line) => [line.id, line.text]));
    const created: { key: string; changeRequestId: string }[] = [];
    const [questions, decisions] = await Promise.all([
      store.questions(intake.id),
      store.decisions(intake.id),
    ]);
    const decided = ownerDecisions({ questions, decisions });
    const experiments = proposal.needs === undefined ? await intakeTrials(intake.id) : [];
    try {
      // In an order where each comes after only ones made before it: creating in the order
      // proposed dropped an `after` naming a key listed later (stage 4, 9b).
      const positions = new Map(proposal.changeRequests.map((cr, index) => [cr.key, index]));
      for (const cr of inDependencyOrder(
        proposal.changeRequests.filter((c) => !existing.has(c.key)),
      )) {
        const position = positions.get(cr.key) ?? 0;
        const title = titles[cr.key] ?? cr.title;
        const crKind = cr.kind ?? kind?.crKind(workItem);
        const made = await gateway.createWithIntake({
          repositoryId: cr.repositoryId,
          title,
          requirements: renderBrief({ workItem, proposal, key: cr.key, repositoryNames: names }),
          ...(crKind !== undefined && { kind: crKind }),
          areaIds: routingAreaIds(cr.areas),
          intakeResult: toIntakeResult({
            proposal,
            key: cr.key,
            workItem,
            intake: { number: intake.number, workItemRef: intake.workItemRef },
            ownerDecisions: decided,
          }),
          experiments,
          origin: { feature: CR_INTAKE_FEATURE, id: intake.id, key: cr.key },
          ...(intake.assignments !== null && {
            assignments: intake.assignments.filter((a) => a.activityType !== CR_INTAKE_ACTIVITY),
          }),
          ...(harness.autoMerge !== undefined && { autoMerge: harness.autoMerge }),
          ...(harness.targetBranch !== undefined && { targetBranch: harness.targetBranch }),
          createdBy: by,
          // What its brief was written against (stage 4, 7b): the pin of its
          // repository, none when the intake did not pin that one.
          briefSha: intake.pinned[cr.repositoryId] ?? null,
        });
        created.push({ key: cr.key, changeRequestId: made.id });
        const idOf = new Map([
          ...existing,
          ...created.map((c) => [c.key, c.changeRequestId] as const),
        ]);
        // Its row exists: the rest of its handling in its frame (run-logging 0.3).
        await withRunContext({ changeRequestId: made.id }, async () => {
          await links.link(
            workItem.id,
            {
              changeRequestId: made.id,
              repositoryId: cr.repositoryId,
              covers: cr.covers.map((line) => ({ id: line, text: doneWhen.get(line) ?? '' })),
              after: cr.after.flatMap((key) => {
                const after = idOf.get(key);
                return after === undefined ? [] : [after];
              }),
              source: { feature: CR_INTAKE_FEATURE, id: intake.id },
            },
            ROGO,
          );
          await store.recordChangeRequest(intake.id, {
            key: cr.key,
            position: position + 1,
            repositoryId: cr.repositoryId,
            title,
            changeRequestId: made.id,
            linked: true,
          });
        });
      }
    } catch (error) {
      throw new ApproveIncompleteError(created, error);
    }
    return created;
  }

  // A single change request (a Request, a Bug, Tech debt: the gate allows one)
  // starts at approval, as the person's start, through the chain (stage 4, 7a:
  // `startLinked`), so one whose work item comes after another open one waits
  // as a draft. An Epic's plan — a first intake's or a rework's — starts
  // nothing here (_plans/functional-areas/functional-area-hierarchy.md, 1.8):
  // its change requests stay drafts that the Dispatcher (its switch on) or a
  // person starts, so overlapping ones in one wave wait like any others.
  private async startSingle(
    intake: Intake,
    proposal: Proposal,
    created: { key: string; changeRequestId: string }[],
    by: string | null,
  ): Promise<Set<string>> {
    const store = getIntakeStore();
    const rows = await store.changeRequests(intake.id);
    const recorded = new Map(rows.map((c) => [c.key, c]));
    const started = new Set<string>();
    for (const cr of proposal.changeRequests) {
      if (cr.after.length > 0) continue;
      const made = created.find((c) => c.key === cr.key);
      if (made === undefined) continue;
      const row = recorded.get(cr.key);
      if (row?.startedAt == null) {
        const outcome = await startIfReady(made.changeRequestId, by);
        if (outcome === 'waits') continue;
        await store.recordChangeRequest(intake.id, {
          key: cr.key,
          position: row?.position ?? 0,
          repositoryId: cr.repositoryId,
          title: row?.title ?? cr.title,
          changeRequestId: made.changeRequestId,
          linked: true,
          startedAt: new Date(),
        });
      }
      started.add(cr.key);
    }
    return started;
  }

  // ── The rest of an intake's life ────────────────────────────────────────

  // After the work items feature made the work item an Epic: re-read it,
  // check out the repositories it now has, and go on as an Epic's intake.
  async continueAsEpic(id: string, _by: string | null): Promise<Intake> {
    const store = getIntakeStore();
    const intake = await this.require(id);
    if (intake.verdict !== 'needs_epic') {
      throw new IntakeRefusedError('NOT_NEEDS_EPIC', 'the verdict is not needs_epic');
    }
    const workItem = await this.readWorkItem(intake);
    if (workItem.kind !== 'epic') {
      throw new IntakeRefusedError(
        'NOT_AN_EPIC_YET',
        `${workItem.displayNumber} is not an Epic yet`,
      );
    }
    const newRepositories = await this.recordReading(intake, workItem, 'epic');
    await store.setStatus(id, 'drafting');
    const next = await this.require(id);
    await getIntakeCheckouts().prepare(
      id,
      Object.entries(next.pinned).map(([repositoryId, sha]) => ({ repositoryId, sha })),
    );
    const names = newRepositories.map((r) => r.name).join(', ');
    const verb = newRepositories.length === 1 ? 'is' : 'are';
    const added =
      newRepositories.length === 0 ? '' : `, and ${names} ${verb} checked out beside the others`;
    // A hosted session keeps the system prompt it opened with, so the Epic's blocks come with the
    // message (_plans/high-level-design/plan.md, 3.3); a headless run is prepared as an Epic's.
    const prompts = getIntakePrompts();
    const blocks = await Promise.all(intakeKind('epic').blocks.map((name) => prompts.block(name)));
    await this.runAgain(
      next,
      [
        `The work item is now ${workItem.displayNumber}, an Epic${added}. Shape its plan — goals, components, how they relate, contracts, decisions, quality, risks, rollout, waves — and the change requests that implement it; then submit.`,
        ...blocks.map((block) => block.trimEnd()),
      ].join('\n\n'),
    );
    return next;
  }

  // Ends an intake whose verdict is not proceed, once the person has acted on
  // it: nothing is created.
  async close(id: string, _by: string | null): Promise<Intake> {
    const intake = await this.require(id);
    if (intake.verdict === 'proceed') {
      throw new IntakeRefusedError(
        'IS_PROCEED',
        'a proceed verdict is approved or cancelled, not closed',
      );
    }
    await getIntakeStore().setStatus(id, 'closed');
    await this.endSession(intake);
    return await this.require(id);
  }

  async cancel(id: string, _by: string | null): Promise<void> {
    const intake = await this.require(id);
    if (intake.status === 'approved') {
      throw new IntakeRefusedError('ALREADY_APPROVED', 'an approved intake is not cancelled');
    }
    await getIntakeStore().setStatus(id, 'cancelled');
    await this.endSession(intake);
  }

  // Approve is the person's act in the thread too (02, "Panel ↔ chat"): an `owner.confirm`, and
  // no turn starts. A transcript that cannot take it does not undo the approval.
  private async confirmed(intake: Intake): Promise<void> {
    try {
      await getSessionHost().emit(intakeKey(intake), {
        kind: 'owner.confirm',
        actor: 'owner',
        action: 'approve',
      });
    } catch (error) {
      this.options.logWarn('cr_intake.confirm.unrecorded', { intakeId: intake.id, error });
    }
  }

  // The end rule (03, 1.1): the conversation closed through the base — its row, its session, its
  // room. An intake with no row (none should be left after the backfill) closes its session only.
  private async endSession(intake: Intake): Promise<void> {
    try {
      await getConversations().close(intake.id, null);
    } catch (error) {
      if (!(error instanceof ConversationRefusedError && error.code === 'NOT_FOUND')) throw error;
      if (intake.mode === 'auto_session') await getSessionHost().close(intakeKey(intake));
    }
    await getIntakeStore().setSession(intake.id, null);
    try {
      await getIntakeCheckouts().release(intake.id);
      await getFeatureExperiments().remove(intake.id);
    } catch (error) {
      // A checkout left behind is the daily sweep's; the intake is done.
      this.options.logWarn('cr_intake.checkouts.release_failed', { intakeId: intake.id, error });
    }
  }

  // The person decides the shape (_plans/intake-reruns-and-ask-about-intake.md, 3.4): one change
  // request or an Epic. Through the base like any write — echoed into the thread, held while a batch
  // waits — it records `D-shape` as the owner's, sends a submitted proposal back to drafting, and
  // runs the analyst again told so (a headless run after the echo; a hosted session as its next
  // turn). `epic` records and reruns only: "Go on as an Epic" stays the way to an Epic (decision 4).
  async decideShape(id: string, shape: OwnerShape, by: string | null): Promise<Intake> {
    const intake = await this.require(id);
    // eslint-disable-next-line security/detect-object-injection -- `shape` is an OwnerShape, the table's own keys
    await this.post(intake, SHAPE_ECHO[shape], { shape }, by);
    this.options.logInfo?.('cr_intake.shape.decided', { intakeId: id, shape, by });
    return await this.require(id);
  }

  // "Run the analyst again" (_plans/intake-reruns-and-ask-about-intake.md, 2.4): an intake left
  // `drafting`, `reading` or `failed` with no run live goes again, told what the owner wrote since
  // its last submission. An open run that stopped making progress is ended first — a launch never
  // replaces one. A `failed` intake is claimed back to `drafting` (its stale failure cleared) by one
  // conditional move, which refuses when another intake holds the work item's open slot
  // (`IntakeOpenError`). Both modes: a hosted one re-opens its session with the same words.
  async rerun(id: string, by: string | null): Promise<Intake> {
    const store = getIntakeStore();
    const intake = await this.require(id);
    if (!RERUNNABLE.has(intake.status)) {
      throw new IntakeRefusedError(
        'NOT_RERUNNABLE',
        `intake ${String(intake.number)} is ${intake.status}: only a drafting, reading or failed intake runs again`,
      );
    }
    const state = await livenessOf({ ...intake, status: 'drafting' });
    if (isLive(state)) {
      throw new IntakeRefusedError('RUN_LIVE', 'the analyst is working on it already', { state });
    }
    if (state === 'unresponsive') {
      await getIntakeRunState().stop(id, `run again by ${by ?? 'the intake feature'}`);
    }
    const claimed = await store.setStatus(
      id,
      intake.status === 'failed' ? 'drafting' : intake.status,
      {
        from: [intake.status],
      },
    );
    if (claimed === null) {
      throw new IntakeRefusedError(
        'NOT_RERUNNABLE',
        `intake ${String(intake.number)} moved on meanwhile: read it again`,
      );
    }
    this.options.logInfo?.('cr_intake.rerun', { intakeId: id, by, from: intake.status, state });
    const since = await writesSince(id, await lastSubmittedAt(intake));
    const text =
      since === null
        ? 'Run again: carry on from your last draft and submit.'
        : `Since your last submission the owner wrote:\n${since}\nRevise the proposal and submit again.`;
    // Hosted: into the live session, or re-opening a parked one with it.
    await (claimed.mode === 'auto_session'
      ? this.tell(claimed, text)
      : this.launchAgain(claimed, since));
    return claimed;
  }

  // Start over (_plans/intake-reruns-and-ask-about-intake.md, 5.2): cancel this intake and start a
  // new one on the same work item, its carried decisions and the owner's shape kept (3.7). A
  // headless run still open is stopped first, and whatever it submits later lands as a version of
  // the cancelled intake and moves nothing (`submitMoves`); a hosted session closes with the cancel.
  // An intake already over (cancelled, closed, failed) is not cancelled again: only the new one is
  // started — so a restart interrupted between its two writes recovers by being asked again. One
  // that another intake of its work item already replaced is refused SUPERSEDED, and an approved or
  // approving one ALREADY_APPROVED / APPROVING. When the new one is refused (the work item closed,
  // a live change request, no agent), the old one stays cancelled and the refusal says so.
  async restart(
    id: string,
    by: string | null,
    opts: { message?: string } = {},
  ): Promise<{ cancelled: Intake; started: Intake }> {
    const store = getIntakeStore();
    const intake = await this.require(id);
    if (intake.status === 'approved') {
      throw new IntakeRefusedError('ALREADY_APPROVED', 'an approved intake is not restarted');
    }
    if (intake.status === 'approving') {
      throw new IntakeRefusedError('APPROVING', 'it is being approved: wait for the approval');
    }
    const ofWorkItem = await store.forWorkItem(intake.workItemId);
    const newest = ofWorkItem[0];
    if (newest !== undefined && newest.id !== intake.id) {
      throw new IntakeRefusedError(
        'SUPERSEDED',
        `intake ${String(intake.number)} was replaced by intake ${String(newest.number)}: act on that one`,
        { intakeId: newest.id },
      );
    }
    const ownerShape = ownerShapeOf(await store.decisions(id));
    if (isOpenIntakeStatus(intake.status)) {
      if (intake.mode === 'headless') await this.stopRun(intake, by);
      await this.cancel(id, by);
    }
    this.options.logInfo?.('cr_intake.restarted', { intakeId: id, by, from: intake.status });
    let started: Intake;
    try {
      started = await this.start(intake.customerId, intake.workItemId, by, {
        purpose: intake.purpose,
        ...(intake.reason !== null && { reason: intake.reason }),
        ...(ownerShape !== undefined && { ownerShape }),
      });
    } catch (error) {
      if (!(error instanceof IntakeRefusedError)) throw error;
      throw new IntakeRefusedError(
        error.code,
        `intake ${String(intake.number)} is cancelled, but no new one was started: ${error.message}`,
        { ...error.details, cancelledIntakeId: id },
      );
    }
    if (opts.message !== undefined) await this.message(started.id, opts.message, by);
    return { cancelled: await this.require(id), started: await this.require(started.id) };
  }

  // Ends a headless intake's open run, whatever its liveness; Temporal down is logged, not fatal —
  // a late submit is fenced by the status the cancel writes.
  private async stopRun(intake: Intake, by: string | null): Promise<void> {
    try {
      await getIntakeRunState().stop(intake.id, `restarted by ${by ?? 'the intake feature'}`);
    } catch (error) {
      this.options.logWarn('cr_intake.restart.stop_failed', { intakeId: intake.id, err: error });
    }
  }

  private async launchAgain(intake: Intake, followUp: string | null): Promise<void> {
    await getHeadlessIntakeLauncher().launch({
      intakeId: intake.id,
      agentId: await this.sessionAgentOf(intake),
      ...(followUp !== null && { followUp }),
    });
  }

  // The person is back while it is the analyst's turn and the session is
  // parked: open it again to carry on. A waiting batch stays waiting — the
  // answers reopen it. `by`, when given, is who asked: logged with the reopen.
  async resume(id: string, by?: string | null): Promise<void> {
    const intake = await this.require(id);
    if (intake.mode !== 'auto_session') {
      throw new IntakeRefusedError('NOT_HOSTED', 'a headless intake has no session to resume');
    }
    if (!['reading', 'drafting'].includes(intake.status)) {
      throw new IntakeRefusedError(
        'NOT_ITS_TURN',
        `intake ${String(intake.number)} is ${intake.status}`,
      );
    }
    if (getSessionHost().isOpen(featureSessionKey(CR_INTAKE_FEATURE, id))) return;
    if (by !== undefined) this.options.logInfo?.('cr_intake.resumed', { intakeId: id, by });
    await this.reopen(intake, 'The person is back. Carry on from your last draft.');
  }

  // How far each repository's default branch has moved since the intake
  // pinned it: approve cuts each CR's branch from the new head.
  async behind(id: string): Promise<{ repositoryId: string; commits: number }[]> {
    const intake = await this.require(id);
    return await getIntakeCheckouts().behind(
      Object.entries(intake.pinned).map(([repositoryId, sha]) => ({ repositoryId, sha })),
    );
  }

  // ── Reads ───────────────────────────────────────────────────────────────

  // May this person join the intake's session room? An open intake's, yes.
  async joinAllowed(id: string): Promise<boolean> {
    const intake = await getIntakeStore().get(id);
    return (
      intake !== null && !['approved', 'closed', 'cancelled', 'failed'].includes(intake.status)
    );
  }

  private async require(id: string): Promise<Intake> {
    const intake = await getIntakeStore().get(id);
    if (intake === null) throw new IntakeRefusedError('INTAKE_NOT_FOUND', `intake ${id} not found`);
    return intake;
  }

  async workItemChanged(customerId: string, workItemId: string): Promise<void> {
    const store = getIntakeStore();
    const intakes = await store.forWorkItem(workItemId);
    const intake = intakes[0];
    if (intake?.customerId !== customerId) return;
    if (!isOpenIntakeStatus(intake.status) || intake.status === 'approving') return;
    if (intake.status === 'asking' && intake.mode !== 'auto_session') return;
    const workItem = await getWorkItemReader().get(customerId, workItemId, ROGO);
    if (workItem === null || workItem.status === 'done' || workItem.status === 'canceled') return;
    if (workItemDigest(workItem) === intake.workItemDigest) return;
    if (intake.status === 'submitted') {
      const moved = await store.setStatus(intake.id, 'drafting', { from: ['submitted'] });
      if (moved === null) return;
    }
    await this.recordReading(intake, workItem, intake.kind);
    this.options.logInfo?.('cr_intake.work_item_changed', {
      intakeId: intake.id,
      workItemId,
      from: intake.status,
    });
    await this.runAgain(intake, workItemChangedText(workItem.displayNumber));
  }

  private async recordReading(
    intake: Intake,
    workItem: WorkItemForIntake,
    kind: Intake['kind'],
  ): Promise<WorkItemForIntake['repositories']> {
    const newRepositories = workItem.repositories.filter((r) => intake.pinned[r.id] === undefined);
    const pins = await getIntakeCheckouts().pin(
      newRepositories.map((r) => ({ repositoryId: r.id })),
    );
    await getIntakeStore().rereadWorkItem(intake.id, {
      workItemRef: workItem.displayNumber,
      kind,
      doneWhen: workItem.doneWhen,
      workItemVersion: new Date(workItem.updatedAt),
      workItemDigest: workItemDigest(workItem),
      pinned: { ...intake.pinned, ...Object.fromEntries(pins.map((p) => [p.repositoryId, p.sha])) },
    });
    return newRepositories;
  }

  private async readWorkItem(intake: Intake): Promise<WorkItemForIntake> {
    const workItem = await getWorkItemReader().get(intake.customerId, intake.workItemId, ROGO);
    if (workItem === null) {
      throw new IntakeRefusedError(
        'WORK_ITEM_NOT_FOUND',
        `work item ${intake.workItemId} not found`,
      );
    }
    return workItem;
  }

  // The latest batch while any of it is unanswered.
  // A batch waits while the intake is asking: a skipped one stays unanswered
  // and is over.
  private async waitingBatch(intake: Intake): Promise<IntakeQuestion[]> {
    const batch =
      intake.status === 'asking' ? await getIntakeStore().waitingBatch(intake.id) : null;
    if (batch === null || batch.length === 0) {
      throw new IntakeRefusedError('NO_BATCH_WAITING', 'no questions are waiting for an answer');
    }
    return batch;
  }
}

// What the person's shape decision says in the thread (3.4).
const SHAPE_ECHO: Readonly<Record<OwnerShape, string>> = {
  one: 'Keep it as one change request.',
  epic: 'Go on as an Epic.',
};

// The anchor the person's shape decision is kept under among their writes.
const SHAPE_ANCHOR = 'shape';

// Where the shape may still be decided: the intake is open and nothing is being created from it.
const DECIDABLE: ReadonlySet<IntakeStatus> = new Set([
  'reading',
  'drafting',
  'asking',
  'submitted',
]);

// What a rerun takes (2.4), and what a write on a headless intake runs again from (1.3).
const RERUNNABLE: ReadonlySet<IntakeStatus> = new Set(['drafting', 'reading', 'failed']);

function isRunnable(status: IntakeStatus): boolean {
  return status === 'reading' || status === 'drafting' || status === 'asking';
}

function intakeKey(intake: Pick<Intake, 'id'>): string {
  return featureSessionKey(CR_INTAKE_FEATURE, intake.id);
}

// The waiting batch's ref in the transcript: the `ask_owner` call its `agent.questions` names.
function batchRefOf(batch: IntakeQuestion[]): string {
  const callId = batch[0]?.callId ?? null;
  if (callId === null) {
    throw new IntakeRefusedError('NO_BATCH_WAITING', 'no questions are waiting for an answer');
  }
  return callId;
}

// Who writes, as the base records the sender: the person's `sub` or the System's actor id; a call
// that names no one is the intake feature's own.
function writer(by: string | null): string {
  return by ?? `system:${CR_INTAKE_FEATURE}`;
}

// A base refusal of intake's own code back as intake's, so its routes answer as before; the
// base's own (`CLOSED`, `ECHO_FAILED`, …) unchanged.
async function viaBase<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConversationRefusedError && isIntakeRefusalCode(error.code)) {
      throw new IntakeRefusedError(error.code, error.message, error.details);
    }
    throw error;
  }
}

// An answer as the store keeps it, from the item the session got.
function intakeAnswerOf(item: OwnerAnswerItem): QuestionAnswer {
  if (item.optionId !== undefined) return { optionId: item.optionId };
  return { text: item.text ?? '' };
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function answerItem(
  answer: { questionId: string; answer: IntakeAnswer },
  batch: IntakeQuestion[],
): OwnerAnswerItem {
  if ('optionId' in answer.answer) {
    return { questionId: answer.questionId, optionId: answer.answer.optionId };
  }
  if ('text' in answer.answer) return { questionId: answer.questionId, text: answer.answer.text };
  const question = batch.find((q) => q.id === answer.questionId);
  const recommended = question?.options.find((o) => o.recommended === true);
  return recommended === undefined
    ? { questionId: answer.questionId, text: 'Use your recommendation.' }
    : { questionId: answer.questionId, optionId: recommended.id };
}

function answerText(question: IntakeQuestion, answer: IntakeAnswer): string {
  if ('optionId' in answer) {
    return question.options.find((o) => o.id === answer.optionId)?.label ?? answer.optionId;
  }
  if ('text' in answer) return answer.text;
  return 'the recommendation';
}

// The plan with the created change requests' ids in place of the proposal's
// keys, as the work items feature keeps it.
function planWithIds(
  plan: NonNullable<Proposal['epicPlan']>,
  idOf: ReadonlyMap<string, string>,
): NonNullable<Proposal['epicPlan']> {
  const ids = (keys: string[]): string[] => keys.map((key) => idOf.get(key) ?? key);
  return {
    ...plan,
    contracts: plan.contracts.map((c) => ({ ...c, honouredBy: ids(c.honouredBy) })),
    designDecisions: plan.designDecisions.map((d) => ({ ...d, concerns: ids(d.concerns) })),
    components: plan.components.map((c) => ({ ...c, implementedBy: ids(c.implementedBy) })),
    waves: plan.waves.map((w) => ({ ...w, changeRequests: ids(w.changeRequests) })),
  };
}

let _service: IntakeService | undefined;

function workItemChangedText(displayNumber: string): string {
  return `${displayNumber} changed since you read it (its text, its "Done when" lines, its repositories, its files or its proposed approach). Read it again. If your proposal still holds, submit it again unchanged; otherwise revise it and submit.`;
}

export function registerIntakeService(service: IntakeService): void {
  _service = service;
}

export function getIntakeService(): IntakeService {
  if (!_service) {
    throw new Error('IntakeService not wired. Call wireApiPorts() first.');
  }
  return _service;
}

export function resetIntakeService(): void {
  _service = undefined;
}

// Who the chain records as the starter: the person or the System that acted. A person through a
// model is recorded as the person: the work item's columns are two-way (`created_by_kind`), and no
// toolset tool offered to a person reaches an intake's start (11-rogo-toolsets: `intake_*` offered
// nowhere), so this is the backstop, not a path.
function startedBy(by: string | null): Actor {
  const actor = actorFromId(by ?? `system:${CR_INTAKE_FEATURE}`);
  return actor.kind === 'person_via_model' ? person(actor.sub) : actor;
}

// Starts a single change request through the chain. One whose turn has not come (its work item
// comes after open work, or something it comes after ended) waits as a draft; one someone
// started already counts as started.
async function startIfReady(
  changeRequestId: string,
  by: string | null,
): Promise<'started' | 'waits'> {
  try {
    await getWorkItemChangeRequests().startLinked(
      changeRequestId,
      {
        by: startedBy(by),
      },
      ROGO,
    );
    return 'started';
  } catch (error) {
    if (error instanceof StartRefusedError) return 'waits';
    if (error instanceof AlreadyStartedError) return 'started';
    // No longer a draft: it was started (and may have run to its end) after an approve that
    // stopped before it recorded the start. Approving again records it and goes on, instead of
    // refusing every time.
    if (error instanceof CrNotStartableError) return 'started';
    throw error;
  }
}

// The change requests in an order where each comes after only ones before it (stage 4, 9b), the
// proposal's own order kept otherwise. A cycle — which the gate refuses — takes the rest as listed.
function inDependencyOrder<T extends { key: string; after: string[] }>(crs: readonly T[]): T[] {
  const keys = new Set(crs.map((cr) => cr.key));
  const placed = new Set<string>();
  const pending = [...crs];
  const out: T[] = [];
  while (pending.length > 0) {
    const ready = pending.findIndex((cr) =>
      cr.after.every((key) => !keys.has(key) || placed.has(key)),
    );
    const [next] = pending.splice(ready === -1 ? 0 : ready, 1);
    if (next === undefined) break;
    placed.add(next.key);
    out.push(next);
  }
  return out;
}

// The ids a change request is routed by (`requestedAreas`): its existing functional areas, and for
// a new one the parent it sits in — a new id is in no map yet (15-functional-domain-gates).
function routingAreaIds(
  areas: readonly {
    area: string;
    status?: 'existing' | 'new' | undefined;
    parent?: string | undefined;
  }[],
): string[] {
  return [
    ...new Set(
      areas.flatMap((a) => {
        if (a.status !== 'new') return [a.area];
        return a.parent === undefined ? [] : [a.parent];
      }),
    ),
  ];
}
