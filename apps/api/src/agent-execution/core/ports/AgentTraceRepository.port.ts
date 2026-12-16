// G1 — persistence port for captured per-turn agent traces (agent_turns), and
// for the model requests a run sent (model_requests, pipeline-efficiency #6).
// The executor hands it turns that are already redacted (G7) and audited (G5);
// the repository only writes/reads. Retention sweep (G7) lives here too so the
// reaper has one place to call.

import {
  activityOwner,
  type FeatureRunOwner,
  type RunOwner,
} from '../../../change-requests/core/domain/run-owner.js';
import type { ModelRequest } from '../domain/agent.js';
import type {
  AgentTurnRow,
  OwnedAgentTurnRow,
  OwnedModelRequestRow,
  PersistableAgentTurn,
} from '../domain/agent-trace.js';

// Who a trace is recorded under (stage 2 chunk 4b). A change request's run
// passes the two ids every CR run has always passed; a feature's run passes
// its owner in their place. One or the other, never both.
export type TraceOwnerInput =
  | { activityRecordId: string; changeRequestId: string; owner?: never }
  | { owner: FeatureRunOwner; activityRecordId?: never; changeRequestId?: never };

export function traceOwnerOf(input: TraceOwnerInput): RunOwner {
  if (input.owner !== undefined) return input.owner;
  return activityOwner(input.activityRecordId, input.changeRequestId);
}

// The input fields that name `owner` — the way back from `traceOwnerOf`.
export function traceOwnerInput(owner: RunOwner): TraceOwnerInput {
  return owner.kind === 'activity'
    ? { activityRecordId: owner.activityRecordId, changeRequestId: owner.changeRequestId }
    : { owner };
}

export type RecordAgentTurnsInput = TraceOwnerInput & {
  agentSessionId: string;
  correlationId: string | null;
  // Already redacted + flagged.
  turns: PersistableAgentTurn[];
};

export type RecordModelRequestsInput = TraceOwnerInput & {
  agentSessionId: string;
  // Metadata only — tool NAMES, token counts, times — so nothing here is
  // content-gated; the error text arrives already scrubbed of secrets.
  requests: ModelRequest[];
  // The model entry the run was sent for (llm-provider-design D15), filed on
  // every one of its requests: a run takes one entry today, so the run says
  // it once. Each request keeps its own provider and model strings. Absent or
  // null: none — a Claude run, or a model no entry describes.
  modelEntryId?: string | null;
};

// The harness session an attempt's run recorded at its end (`agent_sessions`): which harness ran
// it, its own session id and its transcript files. What a finished attempt's transcript is read
// from once a later drive has taken its hosted session row over
// (_plans/cr-live-session-transcript-tool.md, 1.2).
export interface RecordedAgentSession {
  // The `agent_sessions` row's id: what the CR store's copy of its files is keyed by (7.3).
  readonly id: string;
  readonly harness: string | null;
  readonly providerSessionId: string | null;
  readonly transcriptFiles: readonly string[];
  // Null while the session is open.
  readonly endedAt?: Date | null;
}

export interface IAgentTraceRepository {
  recordTurns(input: RecordAgentTurnsInput): Promise<void>;
  recordRequests(input: RecordModelRequestsInput): Promise<void>;
  listTurnsForActivity(activityRecordId: string): Promise<AgentTurnRow[]>;
  // The attempt's latest session that names its harness session; null when none does.
  latestSessionOfActivity(activityRecordId: string): Promise<RecordedAgentSession | null>;
  // Every session of the attempt, oldest first: what the CR store copies the files of when the
  // run ends (_plans/one-cr-store.md 7.3).
  sessionsOfActivity(activityRecordId: string): Promise<RecordedAgentSession[]>;
  listTurnsForCr(changeRequestId: string, limit: number): Promise<AgentTurnRow[]>;
  // A feature reads its own runs by owner: its label and its record's id.
  // Oldest first. A change request's runs are read by CR or activity above.
  listTurnsByOwner(feature: string, id: string): Promise<OwnedAgentTurnRow[]>;
  listRequestsByOwner(feature: string, id: string): Promise<OwnedModelRequestRow[]>;
  // G7 retention — delete turns created before `before`; returns rows removed.
  // Turns only: G7 bounds how long captured CONTENT is kept, a model request
  // holds none, and its response id is what prices the run after the fact —
  // so requests live as long as their session (`agent_sessions`, not swept).
  // A turn of an attempt the Run Recorder has still to capture is kept
  // (run-analysis-service 4.6): until its capture is final, or its CR started
  // before the recording cutoff, or it is 30 days past `before` — then it goes
  // anyway and its record names the gap. A feature's turns (an intake's) go by
  // the retention alone.
  deleteOlderThan(before: Date): Promise<number>;
}

let _impl: IAgentTraceRepository | undefined;

export function registerAgentTraceRepository(impl: IAgentTraceRepository): void {
  _impl = impl;
}

export function getAgentTraceRepository(): IAgentTraceRepository {
  if (!_impl) {
    throw new Error('IAgentTraceRepository not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetAgentTraceRepository(): void {
  _impl = undefined;
}
