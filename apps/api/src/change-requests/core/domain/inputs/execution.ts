import type { FlowTurn } from '../../doer-flows/shared/flow.js';
// Running one activity: what the executor is told, what the gatherer needs,
// and what a finished agent session reports — `cr-page`.

import type { StepSourceRef, UpstreamRef } from '@rogo/api-schemas';

import type {
  AgentConfig,
  AgentStatus,
  PromptBytes,
  TokenUsage,
  TranscriptEntry,
} from '../../../../agent-execution/core/domain/agent.js';
import type { ProfileAuthMode } from '../../../../agent-execution/core/domain/execution-profile.js';
import type { BudgetContinuationOwner } from '../../../../agent-execution/core/ports/BudgetContinuations.port.js';
import type { FailedEntry } from '../../review-protocol/failed-list.js';
import type { PanelExecution } from '../activity-panel.js';
import type { CompletionExecutionFacts } from '../completion-input.js';
import type { CorrectionDelivery, DesignCorrectionExecution } from '../design-correction.js';
import type { IndependenceDemand } from '../independence.js';
import type { FeatureRunOwner } from '../run-owner.js';
import type { RoundOpenedBy, RoundPathLevel } from './placement.js';

export interface ExecuteActivityInput extends CompletionExecutionFacts {
  flowTurn?: FlowTurn;
  correlationId: string;
  activityType: string;
  changeRequestId: string;
  // Declared now so the Phase 5 interpreter can pass it without a port
  // signature change. The gatherer reads it Phase 5+.
  phaseId?: string;
  // Accumulated gate-cycle reject comments. The gate cycle passes these on a
  // producer's revise turn; the gatherer surfaces them as
  // AgentContext.reviewComments (P7-D7).
  priorComments?: string[];
  // What the round that failed failed on (obligation-list-review-and-scoped-revision 2.2): the
  // gate cycle passes it beside `priorComments` on a producer's revise turn, when it holds an
  // entry. The executor writes it on the revise record (`inputData.failedList`); the gatherer
  // surfaces it as AgentContext.failedList.
  failedList?: FailedEntry[];
  designCorrection?: DesignCorrectionExecution;
  // The legacy exact-id input an unpatched workflow still sends a plan reviewer (the captured
  // accepted design deliveries); the activity side converts it into upstream ids
  // (`exact-design-delivery.ts` `legacyUpstreamOf`), its ownership checked.
  reviewedDeliveries?: CorrectionDelivery[];
  // The level activity's upstream by id (plan-review-on-the-shared-doer-reviewer-base 3.1, 3.2):
  // the accepted delivery record of every ancestor level that ran, root first, from CR state. A
  // doer is built on these; a reviewer is handed the producer level's ancestors. The executor
  // persists it as `inputData.upstream`; the gatherer, the engine and the hosted and committed-file
  // preparations read each by id, never by recency, and the doer's delivery records it
  // (`upstream`). Absent: a workflow that sends none — the run reads as before.
  upstream?: UpstreamRef[];
  // A reviewer's producer: that level's current delivery, by id (`inputData.reviewed`). Absent for
  // a doer and on the legacy path.
  reviewed?: UpstreamRef;
  stepSources?: StepSourceRef[];
  // Stable workflow-step id. The executor keys a step's per-step output folder
  // (`_rogo/change-requests/CR-<n>-<slug>/steps/<stepId>/`) by this, so re-runs
  // (retries / gate cycles) of the same step land in the same place.
  stepId?: string;
  // Gate-cycle round (1-based). Outputs land in `steps/<stepId>/cycle-<n>/`
  // so each round's trail survives instead of being overwritten. Defaults to 1
  // for non-gate activities.
  cycle?: number;
  // Idempotency across Temporal retries (P9b-Task4). `recordId` is a stable id
  // preallocated by v9 before its checkpoint (legacy runs derive it from
  // workflowId/activityId); the executor upserts on it so a
  // retried activity reuses ONE ActivityRecord row. `attempt` is Temporal's
  // 1-based attempt number. Both absent for non-Temporal callers → plain insert.
  recordId?: string;
  budgetContinuationOwner?: BudgetContinuationOwner;
  attempt?: number;
  // Workflow-told facts the step seeds for this activity — the things an
  // activity cannot infer and must never sniff (design-stage machinery §1.3,
  // e.g. planning triage's `designWasSkipped`). Reaches a structured
  // contract's gate context as `stepParameters`; `{}` when unset.
  parameters?: Record<string, unknown>;
  // How far this validator must sit from the work's author (review-levels
  // Phase 4). Set by the gate on a validator call whenever the assurance
  // level demands independence; absent at L1 and on every producer call.
  // Enforced in the executor, which is the only place that knows which agent
  // row a step actually resolved to.
  independence?: IndependenceDemand;
  // This run's seat on a panel (_plans/review-panels.md 3.1). Only the
  // workflow sets it. A member runs the agent it names under its own step id
  // (`…~m<k>`); the consolidator runs the agent the panel was bound with for
  // this attempt — never a second resolution — under the step's own id, and
  // is handed the members' records. Absent: a single agent's run, as before.
  panel?: PanelExecution;
  // The CREATING Temporal workflow's id, verbatim (request-intake §2.2).
  // Threaded into AgentContext so interactive tickets store the id of the
  // workflow that owns their signals — replaces phase-id reconstruction.
  workflowId?: string;
  // The step runs again with the person's answers to this ask (_plans/mvp-rework/05-asking-the-
  // person.md): the workflow sets it on the call after `answerAsk`. The executor resumes the asking
  // session with the answers, picks up its draft, and records the trigger `answer`.
  answerTo?: string;
  // Run history (_plans/activity-data-model.md): the run this activity is in (`CrProgressState.run`), the
  // path of steps and rounds down to the round its record is an attempt in (outermost first,
  // `CrProgressState.rounds`), and why that innermost round opened, with the redo request when a redo
  // opened it. Only the workflow sets them; the executor hands them to `RecordPlacement.place`
  // and never infers them. Absent on every call from before run history. Data only.
  run?: number;
  placement?: RoundPathLevel[];
  openedBy?: RoundOpenedBy;
  redoRequestId?: string;
}

export interface GatherContextParams extends CompletionExecutionFacts {
  correlationId: string;
  activityType: string;
  changeRequestId: string;
  phaseId?: string;
  activityRecordId: string;
  // `<stepId>/cycle-<n>` (core/deliverables/layout.ts) — chosen by the executor.
  stepKey: string;
  agentConfig: AgentConfig;
  priorComments?: string[];
  // The failed list of the round before this revise turn (see ExecuteActivityInput.failedList).
  failedList?: FailedEntry[];
  designCorrection?: DesignCorrectionExecution;
  reviewedDeliveries?: CorrectionDelivery[];
  // The run's upstream and, for a reviewer, its producer, by id (see ExecuteActivityInput).
  upstream?: UpstreamRef[];
  reviewed?: UpstreamRef;
  stepSources?: StepSourceRef[];
  // Creating Temporal workflow id, passed through to AgentContext (§2.2).
  workflowId?: string;
  // Workflow-told step facts (see ExecuteActivityInput.parameters).
  parameters?: Record<string, unknown>;
  // The run's seat on a panel (see ExecuteActivityInput.panel). Read only to
  // name it on the facts the gather emits (`documents.delivered`,
  // _plans/review-panels.md 5.3).
  panel?: PanelExecution;
}

// A session belongs to one owner (stage 2 chunk 4b): the activity a change
// request's run is for, as every session always has, or a feature's record
// for a run made outside any change request. `authMode` is how the run's link reaches its
// model (CR-17, D4), written on the row it opens so an interrupted run keeps its route; absent
// or null files NULL (unknown — a reader falls back to the legacy inference).
//
// `subscriptionId` is the subscription the spend counts against, from the chosen link
// (`sessionSubscriptionOf`, tokens-and-cost-everywhere 6.1): an opener that already knows its link
// writes it; absent files NULL and the subscription gate stamps it when it takes a lease.
// `startedAt` is when the work began, for a row opened after it ran (a feature run filed at its
// finish), so the session counts in the month it started; absent is now.
export type StartSessionParams =
  | {
      agentId: string;
      activityRecordId: string;
      owner?: never;
      authMode?: ProfileAuthMode | null;
      subscriptionId?: string | null;
      startedAt?: Date;
      purpose?: string;
    }
  | {
      agentId: string;
      owner: FeatureRunOwner;
      activityRecordId?: never;
      authMode?: ProfileAuthMode | null;
      subscriptionId?: string | null;
      startedAt?: Date;
      purpose?: string;
    };

export interface EndSessionParams {
  status: AgentStatus;
  durationMs: number;
  // null → coalesced to zeros by PrismaSessionTracker (P4-D11).
  tokenUsage: TokenUsage | null;
  // `null` = NOT PRICED (billed, amount not reported) — stored as SQL NULL,
  // never coalesced to 0, which would claim the run was free.
  estimatedCost: number | null;
  model: string | null;
  // The model that ANSWERED, when a gateway preset's fallback took the turn.
  answeredModel?: string;
  // The provider the run went through (`RunResult.provider`) and the model
  // entry it ran (`AgentConfig.modelEntryId`) — llm-provider-design D15:
  // `model` keeps its string, these tie it to the rows. Absent or null: none
  // — a Claude run, which owns its model access, or no model at all.
  provider?: string | null;
  modelEntryId?: string | null;
  // The preset version the run started under (D8); absent or null: none.
  presetVersion?: string | null;
  errorMessage: string | null;
  // Turn-by-turn record persisted to agent_sessions.metadata; [] when none.
  transcript?: TranscriptEntry[];
  // G2 — prompt/config/template fingerprints persisted as agent_sessions
  // columns so a run is attributable to its exact instruction revision.
  promptHash?: string;
  configHash?: string;
  templateSha?: string;
  // G2 — the resolved prompt text. Agent content (G7-sensitive): the tracker
  // persists it ONLY under CAPTURE_AGENT_CONTENT, scrubbed.
  resolvedPromptText?: string;
  // Prompt SIZES per context requirement. Sizes are not content, so this is
  // recorded unconditionally (cr-test-pipeline-latency Phase 2).
  promptBytes?: PromptBytes;
  // Completion follow-ups sent on the session (headless-completion-checks),
  // persisted to agent_sessions.metadata for `cr:timing`. A count, not content.
  followUps?: number;
  // Which check each follow-up came from — ids, not the message (content).
  followUpChecks?: string[];
  // Prompts re-sent because the model call failed upstream. A count.
  upstreamRetries?: number;
  // The harness that ran it (subscription-fallback D9) — a fallback link's can
  // differ from the agent's. Absent or null: not recorded.
  harness?: string | null;
  // Which link a chained run ran on, what it passed over, what it failed over
  // from (D11) — persisted to `agent_sessions.metadata.subscription`.
  subscription?: Record<string, unknown>;
  // The harness's own session id and the files it wrote the transcript to
  // (_plans/cr-retro/run-analysis-service.md, 2.2). Absent: not reported.
  providerSessionId?: string;
  transcriptFiles?: string[];
  // How the harness run ended (`end_turn`, `max_turns`, …) and its turn count
  // (`RunResult.stopReason` / `numTurns`), on `agent_sessions.stop_reason` /
  // `num_turns` (_plans/cr-diagnosis-finds-the-cause.md 2.1). Absent or null:
  // no run reported one — the row keeps NULL.
  stopReason?: string | null;
  numTurns?: number | null;
  purpose?: string;
  effort?: string | null;
}
