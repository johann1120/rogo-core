import type {
  FlowGate,
  LevelSeats,
  SeatAgent,
} from '../../../change-requests/core/doer-flows/shared/flow.js';
import { isCannedNull } from '../../../change-requests/core/domain/independence.js';
import type { AssignmentLevel } from '../../../shared/core/domain/types.js';
import { getAgentService, type IAgentService } from '../ports/AgentService.port.js';
import {
  getEffectiveAgentResolver,
  type IEffectiveAgentResolver,
} from '../ports/EffectiveAgentResolver.port.js';

export interface FlowSeatsPorts {
  effectiveAgents: Pick<IEffectiveAgentResolver, 'resolve'>;
  agents: Pick<IAgentService, 'findById'>;
}

export interface FlowSeatsScope {
  repositoryId: string;
  changeRequestId: string;
}

const LEVELS: readonly AssignmentLevel[] = [1, 2, 3];

function wiredPorts(): FlowSeatsPorts {
  return { effectiveAgents: getEffectiveAgentResolver(), agents: getAgentService() };
}

async function seatAgent(
  ports: FlowSeatsPorts,
  scope: FlowSeatsScope,
  activityType: string,
  assuranceLevel?: AssignmentLevel,
): Promise<SeatAgent | null> {
  const resolved = await ports.effectiveAgents.resolve({
    activityType,
    ...scope,
    ...(assuranceLevel !== undefined && { assuranceLevel }),
  });
  const agentId = resolved?.assignment.agentId;
  if (agentId == null) return null;
  const agent = await ports.agents.findById(agentId);
  if (agent === null) return null;
  const canned = isCannedNull(agent);
  return {
    agentId: agent.id,
    headless: canned || agent.mode === 'headless',
    ...(canned && { canned }),
  };
}

export async function flowSeatsAt(
  gate: FlowGate,
  level: AssignmentLevel | undefined,
  scope: FlowSeatsScope,
  ports: FlowSeatsPorts = wiredPorts(),
): Promise<LevelSeats> {
  const group =
    gate.reviewerGroups[gate.reviewerGroups.length === 1 || level === undefined ? 0 : level - 1];
  const [reviewerType] = group ?? [];
  const tried =
    level === undefined
      ? [undefined]
      : [level, ...LEVELS.filter((other) => other < level).toReversed(), undefined];
  const designers: (SeatAgent | null)[] = [];
  for (const at of tried) designers.push(await seatAgent(ports, scope, gate.producer, at));
  return {
    level: level ?? null,
    reviewer:
      reviewerType === undefined ? null : await seatAgent(ports, scope, reviewerType, level),
    designers,
  };
}

export async function flowSeatsFor(
  gate: FlowGate,
  scope: FlowSeatsScope,
  ports: FlowSeatsPorts = wiredPorts(),
): Promise<LevelSeats[]> {
  const seats: LevelSeats[] = [];
  for (const level of LEVELS) seats.push(await flowSeatsAt(gate, level, scope, ports));
  return seats;
}
