// Domain shapes for the per-turn agent trace (G1) and its audit flags (G5).
// The capture seam redacts CapturedTurn → PersistableAgentTurn (G7) before any
// of it reaches the agent_turns table or the on-disk NDJSON trail.

import type { FeatureRunOwner } from '../../../change-requests/core/domain/run-owner.js';
import type { CapturedToolCall, CapturedTurn, ModelRequest } from './agent.js';

// G5 — an audit flag raised on a turn: a write outside the step folder, a risky
// Bash pattern, a read of an additionalDirectories path, a permission-denied.
// The `shell_*` codes are a shell call's classes (model-step-tools 12.1,
// `shell-calls.ts`): counts, not alarms — one flag per class per call.
// `look_only_execution` is an alarm: a look-only run ran a shell command or a script, which its
// launch is meant to leave it no tool for; a call that was denied is `permission_denied` alone.
export interface AgentTurnFlag {
  code:
    | 'write_outside_step'
    | 'look_only_execution'
    | 'risky_bash'
    | 'read_additional_dir'
    | 'permission_denied'
    | 'tool_error'
    | 'shell_git_read'
    | 'shell_git_write'
    | 'shell_check'
    | 'shell_edit'
    | 'shell_rogo_record_read';
  detail: string;
}

// A turn ready to persist: redacted/content-gated (G7) and audited (G5).
export interface PersistableAgentTurn extends CapturedTurn {
  flags: AgentTurnFlag[];
}

// Read-model row returned by the trace endpoints: a turn of a change
// request's run, read by its CR or its activity.
export interface AgentTurnRow {
  id: string;
  agentSessionId: string;
  activityRecordId: string;
  changeRequestId: string;
  correlationId: string | null;
  turnIndex: number;
  role: string;
  text: string | null;
  textBytes: number;
  toolCalls: CapturedToolCall[];
  tokensInput: number;
  tokensOutput: number;
  flags: AgentTurnFlag[];
  startedAt: string;
  endedAt: string;
}

// A turn of a feature's run, read by its owner (`byOwner`, stage 2 chunk 4b).
// It has no activity or change request; its owner stands in their place.
export interface OwnedAgentTurnRow
  extends Omit<AgentTurnRow, 'activityRecordId' | 'changeRequestId'> {
  owner: FeatureRunOwner;
}

// A model request of a feature's run, read by its owner: the request as the
// harness reported it and its route priced it, with the keys it is stored under.
export interface OwnedModelRequestRow extends ModelRequest {
  id: string;
  agentSessionId: string;
  owner: FeatureRunOwner;
}
