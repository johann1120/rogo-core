// One run of a panel's member or consolidator, as the executor starts it
// (_plans/review-panels.md 3.1-3.3): which agent runs, under which step id,
// what its record says about the panel and what the agent is told about it.
// Shared by `ActivityExecutor` and
// `FakeActivityExecutor`, so the two cannot drift apart on it — the fake
// drifted on step ids once already (CR-8, `resolveStepId`).
//
// A run with no `panel` on its input is a single agent's: every function here
// answers exactly what the executor did before panels existed.

import { isRecord } from '@rogo/api-schemas/primitives';

import { needsMergeableBase } from '../../../change-requests/core/activities/activity-types.js';
import { activityStepId, resolveStepId } from '../../../change-requests/core/deliverables/index.js';
import type { FlowTurn } from '../../../change-requests/core/doer-flows/shared/flow.js';
import { FlowRefusedError } from '../../../change-requests/core/doer-flows/shared/refused.js';
import { doerFlowOf } from '../../../change-requests/core/doer-flows/shared/registry.js';
import {
  memberStepSuffix,
  type PanelExecution,
  type PanelInputData,
  type PanelMemberDelivery,
  type PanelRunContext,
} from '../../../change-requests/core/domain/activity-panel.js';
import type { ExecuteActivityInput } from '../../../change-requests/core/domain/inputs.js';
import type { CrActivityPanelTag } from '../../../change-requests/core/domain/workflow.js';
import { getLogger } from '../../../logger.js';
import { NoAgentAssignedError } from '../../../shared/core/domain/errors.js';
import type { Agent, AssignmentLevel } from '../../../shared/core/domain/types.js';
import { getAgentService } from '../ports/AgentService.port.js';
import { flowSeatsAt } from './flow-seats.js';
import {
  resolveAssignmentForChangeRequest,
  toldAssuranceLevel,
} from './resolve-for-change-request.js';

export type ConsolidatorExecution = Extract<PanelExecution, { role: 'consolidator' }>;

/**
 * The agent row this run runs. A single run resolves its assignment for the
 * change request, as it always has. A panel run — member or consolidator —
 * runs the agent the workflow names and never resolves: a member is one seat
 * of the row, and the consolidator is the agent the panel was bound with for
 * this attempt, so a second resolution at the told level cannot hand it
 * another row's agent. `refusalToWork` still holds every one of them
 * (`BaseAgent.execute`).
 */
export async function agentForRun(
  input: ExecuteActivityInput,
  repositoryId: string,
): Promise<Agent> {
  if (input.flowTurn && input.panel)
    throw new Error('A reviewer correction requires a single headless actor');
  const assigned =
    input.panel === undefined ? await assignedAgentId(input, repositoryId) : undefined;
  const agentId = input.panel?.agentId ?? assigned?.agentId ?? '';
  const agent = await getAgentService().findById(agentId);
  if (!agent) throw new Error(`Agent ${agentId} missing`);
  // Which agent the step resolved to, how it runs and where the row came from (run-logging 3.8):
  // the change request and the step are the frame's.
  getLogger().info(
    {
      activityType: input.activityType,
      agentId: agent.id,
      agentName: agent.name,
      agentHarness: agent.harness,
      model: agent.model,
      mode: agent.mode,
      effort: agent.effort,
      scope: assigned?.scope ?? 'panel',
      assuranceLevel: assigned?.assuranceLevel ?? null,
      panel: panelLineOf(input.panel),
    },
    'assignment.resolved',
  );
  return agent;
}

// A panel run's place in its panel, for `assignment.resolved`; null for a single agent's run.
function panelLineOf(panel: PanelExecution | undefined): Record<string, unknown> | null {
  if (panel === undefined) return null;
  if (panel.role === 'member') return { role: 'member', key: panel.key };
  return { role: 'consolidator', level: panel.level, members: panel.panelKeys };
}

async function assignedAgentId(
  input: ExecuteActivityInput,
  repositoryId: string,
): Promise<{ agentId: string; scope: string; assuranceLevel: AssignmentLevel | null }> {
  // Through the one CR-aware resolver, so the told design depth joins the
  // cascade here exactly as it does for the session service and the deep
  // links (harness-session-modes D5).
  if (input.flowTurn) return flowActor(input, input.flowTurn, repositoryId);
  const resolved = await resolveAssignmentForChangeRequest({
    activityType: input.activityType,
    repositoryId,
    changeRequestId: input.changeRequestId,
  });
  if (resolved?.assignment.agentId == null) {
    throw new NoAgentAssignedError(input.activityType, repositoryId);
  }
  return {
    agentId: resolved.assignment.agentId,
    scope: resolved.resolvedFrom,
    assuranceLevel: resolved.assignment.assuranceLevel,
  };
}

async function flowActor(
  input: ExecuteActivityInput,
  turn: FlowTurn,
  repositoryId: string,
): Promise<{ agentId: string; scope: string; assuranceLevel: AssignmentLevel | null }> {
  const flow = doerFlowOf({ name: turn.flow });
  const gate = { producer: turn.producer, reviewerGroups: [[turn.reviewer]], onExhausted: 'block' };
  const told = input.parameters?.['assuranceLevel'];
  const level =
    told === 1 || told === 2 || told === 3 ? told : await toldAssuranceLevel(input.changeRequestId);
  const seats = await flowSeatsAt(gate, level, {
    repositoryId,
    changeRequestId: input.changeRequestId,
  });
  const refusal = flow.refusal(gate, [seats]);
  const actor = flow.actor(turn.turn, seats);
  if (refusal !== null || actor === null)
    throw new FlowRefusedError(
      input.activityType,
      refusal ?? 'The flow names no agent for this turn',
    );
  return { agentId: actor.agentId, scope: 'flow', assuranceLevel: level ?? null };
}

/**
 * The step id a run writes its folder under: `<stepId>--<activityType>`, the
 * phase joined when it runs in one (`resolveStepId`), and a member's key after
 * it (`…--design_review_l2~m1`). The consolidator writes the step's own
 * folder, so every reader of the step's output reads it as a single agent's.
 */
export async function runStepId(input: ExecuteActivityInput, recordId: string): Promise<string> {
  const stepId = activityStepId(
    await resolveStepId(input.stepId ?? recordId, input.phaseId),
    input.activityType,
  );
  return input.panel?.role === 'member' ? `${stepId}${memberStepSuffix(input.panel.key)}` : stepId;
}

// What the run's record keeps under `inputData.panel` (`isPanelMember` reads
// it back). A single run's record has no `panel` key at all.
export function panelInputDataOf(panel: PanelExecution): PanelInputData {
  if (panel.role === 'member') return { role: 'member', key: panel.key };
  return {
    role: 'consolidator',
    keys: [...panel.panelKeys],
    memberRecordIds: [...panel.memberRecordIds],
    assignmentId: panel.assignmentId,
    level: panel.level,
  };
}

// The same, as fields to spread into the record's `inputData`: none for a
// single run.
export function panelRecordFields(input: ExecuteActivityInput): { panel?: PanelInputData } {
  return input.panel === undefined ? {} : { panel: panelInputDataOf(input.panel) };
}

// What the run's `cr.activity.*` events carry of its seat.
export function panelTagOf(panel: PanelExecution): CrActivityPanelTag {
  return panel.role === 'member' ? { role: 'member', key: panel.key } : { role: 'consolidator' };
}

// The same, as fields to spread into an event's data: none for a single run.
export function panelEventFields(input: ExecuteActivityInput): { panel?: CrActivityPanelTag } {
  return input.panel === undefined ? {} : { panel: panelTagOf(input.panel) };
}

/**
 * Whether the run trial-merges the CR's target branch before it starts
 * (`assertBaseMergeable`'s `check`): an activity that declares it needs a
 * mergeable base at the run's scope (its phase, or none), unless the run is a panel member — the panel's one check
 * runs on its consolidator's run (3.7). A redo's conflict stops a member all
 * the same; that is raised whatever `check` says.
 */
export function checksMergeableBase(input: ExecuteActivityInput): boolean {
  return (
    input.panel?.role !== 'member' &&
    needsMergeableBase(input.activityType, { inPhase: input.phaseId != null })
  );
}

// A member's record as the consolidator's run reads it: the executor reads
// these from its own store (Prisma, or the fake's).
export interface PanelMemberRecord {
  id: string;
  agentId: string | null;
  inputData: unknown;
  outputData: unknown;
}

// One member as the consolidator's run is handed it, with its agent row for
// the panel's independence check.
export interface LoadedPanelMember {
  delivery: PanelMemberDelivery;
  agent: Agent;
}

/**
 * The members' deliveries, in the panel's order: `memberRecordIds[i]` is the
 * record of `panelKeys[i]`. Each names its agent row and that row's family
 * (the one independence is judged on), the family it actually ran on
 * (`inputData.execution.family` — a subscription fallback can move it), its
 * step key and its sealed output. A record that is missing, has no output, or
 * names an agent that is gone fails the run: a consolidator handed fewer
 * members than its panel has would merge a panel that never ran.
 */
export async function panelMembersOf(
  panel: ConsolidatorExecution,
  records: readonly PanelMemberRecord[],
): Promise<LoadedPanelMember[]> {
  if (panel.memberRecordIds.length !== panel.panelKeys.length) {
    throw new Error(
      `panel: ${String(panel.memberRecordIds.length)} member records for ${String(panel.panelKeys.length)} member keys`,
    );
  }
  const byId = new Map(records.map((record) => [record.id, record]));
  const members: LoadedPanelMember[] = [];
  for (const [index, recordId] of panel.memberRecordIds.entries()) {
    const key = panel.panelKeys.at(index) ?? '';
    const record = byId.get(recordId);
    if (record === undefined)
      throw new Error(`panel: member ${key}'s record ${recordId} not found`);
    const outputData = asObject(record.outputData);
    if (outputData === null) {
      throw new Error(`panel: member ${key}'s record ${recordId} has no output`);
    }
    const execution = asObject(asObject(record.inputData)?.['execution']);
    const agentId = record.agentId ?? stringOr(execution?.['agentId'], null);
    if (agentId === null)
      throw new Error(`panel: member ${key}'s record ${recordId} names no agent`);
    const agent = await getAgentService().findById(agentId);
    if (agent === null) throw new Error(`panel: member ${key}'s agent ${agentId} missing`);
    members.push({
      agent,
      delivery: {
        key,
        agentId: agent.id,
        agentName: agent.name,
        family: agent.family,
        ranOnFamily: stringOr(execution?.['family'], null),
        recordId,
        stepKey: stringOr(asObject(record.inputData)?.['stepKey'], ''),
        outputData,
      },
    });
  }
  return members;
}

// What the agent's context says about the panel (`AgentContext.panel`): a
// member's key, or the consolidator's members.
export function panelRunContextOf(
  panel: PanelExecution,
  members: readonly LoadedPanelMember[] | null,
): PanelRunContext {
  if (panel.role === 'member') return { role: 'member', key: panel.key };
  return { role: 'consolidator', members: (members ?? []).map((member) => member.delivery) };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function stringOr<T>(value: unknown, fallback: T): string | T {
  return typeof value === 'string' ? value : fallback;
}
