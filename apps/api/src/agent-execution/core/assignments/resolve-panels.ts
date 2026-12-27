// Which steps a panel runs, for one change request at one assurance level
// (_plans/review-panels.md, 2.5). The workflow asks once per gate round, or
// per plain step, through the `resolvePanels` activity (4.1) and binds what
// comes back for the attempt: the assignment row, the consolidator and the
// ordered members, so members and consolidator always come from one row.
//
// The level is the CALLER's — a gate's effective level (`effective.assurance`),
// which can rise after triage — and goes into the cascade as given. It is
// never the triage's told level (`toldAssuranceLevel`): the executor's own
// resolution reads that one, and a panel bound at L3 must not become the L2
// row because the triage said 2.
//
// Never throws. A missing change request, a missing agent row, a resolver
// that throws: each is a `refused` resolution naming why. A throw out of a
// workflow-level activity either fails the CR outright or is retried forever,
// and neither is the right answer to a configuration mistake — the workflow
// decides what a refusal means for its step.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { activityTypeDefinition } from '../../../change-requests/core/activities/activity-types.js';
import { reviewsByContract } from '../../../change-requests/core/activities/review-panel.js';
import {
  isPanelCapable,
  type Panel,
  type PanelResolution,
  panelMemberKey,
  panelRefusal,
} from '../../../change-requests/core/domain/activity-panel.js';
import { agentIdentityOf } from '../../../change-requests/core/domain/agent-identity.js';
import {
  type AssuranceLevel,
  isAssuranceLevel,
} from '../../../change-requests/core/domain/assurance-level.js';
import type { IChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { getStructuredContract } from '../../../change-requests/core/structured-contract/registry.js';
import { getLogger } from '../../../logger.js';
import type { ActivityAgent, Agent } from '../../../shared/core/domain/types.js';
import type { IAgentService } from '../ports/AgentService.port.js';
import type { IEffectiveAgentResolver } from '../ports/EffectiveAgentResolver.port.js';

// What resolving reads. `WorkerPorts` satisfies it as it is.
export interface ResolvePanelsPorts {
  changeRequests: Pick<IChangeRequestService, 'findById'>;
  effectiveAgents: Pick<IEffectiveAgentResolver, 'resolve'>;
  agents: Pick<IAgentService, 'findById'>;
}

export interface ResolvePanelsInput {
  changeRequestId: string;
  activityTypes: readonly string[];
  // The level the caller runs the steps at; never re-derived here.
  level: AssuranceLevel;
}

/**
 * Each activity type's resolution, keyed by type:
 *
 *   - `single` — the row in force carries no members (or no row is in force),
 *     or it is a review's, whose saved panel runs as its consolidator alone:
 *     the executor resolves and runs its one agent as it always has, a
 *     skip or a missing assignment included;
 *   - `panel` — the row in force carries members and `panelRefusal` lets
 *     them through: its id, its agent as consolidator, the members in row
 *     order keyed `m1`, `m2`, … with each agent row's family;
 *   - `refused` — the row carries members that cannot run as a panel, or
 *     something could not be read; the reason says which.
 *
 * Types are resolved independently: one type's refusal never touches
 * another's resolution.
 */
export async function resolvePanels(
  ports: ResolvePanelsPorts,
  input: ResolvePanelsInput,
): Promise<Record<string, PanelResolution>> {
  const types = [...new Set(input.activityTypes)];
  const refuseAll = (reason: string): Record<string, PanelResolution> =>
    Object.fromEntries(types.map((type) => [type, { kind: 'refused', reason }]));

  if (!isAssuranceLevel(input.level)) {
    return refuseAll(
      `Assurance level '${String(input.level)}' is not 1, 2 or 3, so no panel could be resolved.`,
    );
  }
  let repositoryId: string;
  try {
    const cr = await ports.changeRequests.findById(input.changeRequestId);
    if (cr === null) {
      return refuseAll(
        `Change request ${input.changeRequestId} was not found, so no panel could be resolved.`,
      );
    }
    repositoryId = cr.repositoryId;
  } catch (error: unknown) {
    // Refused as before; the error itself, with its stack, is the line's (run-logging 3.8).
    getLogger().warn({ err: error, activityTypes: types }, 'assignment.panel_unresolved');
    return refuseAll(
      `Change request ${input.changeRequestId} could not be read: ${errorMessage(error)}`,
    );
  }

  const agents = agentLookup(ports.agents);
  const out: [string, PanelResolution][] = [];
  for (const activityType of types) {
    const resolution = await resolveOne(ports, agents, {
      activityType,
      repositoryId,
      changeRequestId: input.changeRequestId,
      level: input.level,
    });
    out.push([activityType, resolution]);
  }
  return Object.fromEntries(out);
}

async function resolveOne(
  ports: ResolvePanelsPorts,
  agents: AgentLookup,
  at: {
    activityType: string;
    repositoryId: string;
    changeRequestId: string;
    level: AssuranceLevel;
  },
): Promise<PanelResolution> {
  try {
    const resolved = await ports.effectiveAgents.resolve({
      activityType: at.activityType,
      repositoryId: at.repositoryId,
      changeRequestId: at.changeRequestId,
      assuranceLevel: at.level,
    });
    if (resolved === null || resolved.assignment.panelMemberIds.length === 0) {
      return { kind: 'single' };
    }
    // A review runs one reviewer (obligation-list-review-and-scoped-revision 1.4): a review
    // panel saved before resolves as its agent alone — the consolidator — never refused, so
    // the step runs rather than parks.
    if (reviewsByContract(at.activityType)) return { kind: 'single' };
    return await panelOf(at.activityType, resolved.assignment, agents);
  } catch (error: unknown) {
    getLogger().warn({ err: error, activityType: at.activityType }, 'assignment.panel_unresolved');
    return refused(
      `The assignment for '${at.activityType}' could not be resolved: ${errorMessage(error)}`,
    );
  }
}

async function panelOf(
  activityType: string,
  row: ActivityAgent,
  agents: AgentLookup,
): Promise<PanelResolution> {
  // Said first, before any agent is read: no agent could make it a panel,
  // and `panelRefusal` answers it from the type alone.
  if (!isPanelCapable(activityType)) return refused(panelRefusal(activityType, null, []));
  const memberRows: Agent[] = [];
  for (const [index, agentId] of row.panelMemberIds.entries()) {
    const agent = await agents(agentId);
    if (agent === null) {
      return refused(
        `Panel member ${panelMemberKey(index)} of the '${activityType}' assignment names agent ${agentId}, which no longer exists.`,
      );
    }
    memberRows.push(agent);
  }
  let consolidator: Agent | null = null;
  if (row.agentId !== null) {
    consolidator = await agents(row.agentId);
    if (consolidator === null) {
      return refused(
        `The consolidator of the '${activityType}' assignment names agent ${row.agentId}, which no longer exists.`,
      );
    }
  }

  const refusal = panelRefusal(
    activityType,
    consolidator === null ? null : agentIdentityOf(consolidator),
    memberRows.map((agent) => agentIdentityOf(agent)),
  );
  // `panelRefusal` refuses a null consolidator itself; the second test is
  // for the type checker.
  if (refusal !== null || consolidator === null) return refused(refusal);
  const panel: Panel = {
    assignmentId: row.id,
    consolidatorAgentId: consolidator.id,
    members: memberRows.map((agent, index) => ({
      key: panelMemberKey(index),
      agentId: agent.id,
      family: agent.family,
    })),
    reviseBy: reviseByOf(activityType),
  };
  return { kind: 'panel', panel };
}

// Who runs a revise turn when this activity is a gate's producer — its
// contract's `consolidate.reviseBy` (review-panels 4.4). The workflow cannot
// import a contract, so the bound panel carries it. `panel` when the contract
// names none, or when no contract is registered for the type here: the
// default the consolidate mode declares.
function reviseByOf(activityType: string): Panel['reviseBy'] {
  const contractId = activityTypeDefinition(activityType)?.structuredContract;
  if (contractId === undefined) return 'panel';
  try {
    return getStructuredContract(contractId).consolidate?.reviseBy ?? 'panel';
  } catch (error: unknown) {
    getLogger().debug({ err: error, contractId }, 'assignment.contract_unregistered');
    return 'panel';
  }
}

function refused(reason: string | null): PanelResolution {
  return { kind: 'refused', reason: reason ?? 'A panel needs a consolidator.' };
}

type AgentLookup = (id: string) => Promise<Agent | null>;

// One read per agent per call: a consolidator or member shared by several
// types is looked up once.
function agentLookup(service: ResolvePanelsPorts['agents']): AgentLookup {
  const seen = new Map<string, Promise<Agent | null>>();
  return (id) => {
    let found = seen.get(id);
    if (found === undefined) {
      found = service.findById(id);
      seen.set(id, found);
    }
    return found;
  };
}
