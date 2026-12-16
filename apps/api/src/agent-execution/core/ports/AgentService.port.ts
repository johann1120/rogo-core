import type {
  CreateAgentInput,
  UpdateAgentInput,
} from '../../../change-requests/core/domain/inputs.js';
import type { Agent, ListOpts, Page } from '../../../shared/core/domain/types.js';

// What still points at an agent, so a delete that would strand an activity
// (or orphan run history) is refused rather than silently nulling the
// assignment out. Counts, not rows — the caller only ever says how many.
export interface AgentUsage {
  // `activity_agents` rows this agent is on, at ANY scope level — naming it
  // or seating it on the row's review panel (_plans/review-panels.md, 2.6) —
  // each row once, however many ways it is on it.
  assignments: number;
  // `activity_records` this agent has run.
  activityRecords: number;
  // `agent_sessions` this agent owns.
  sessions: number;
}

export interface IAgentService {
  list(opts?: ListOpts): Promise<Page<Agent>>;
  findById(id: string): Promise<Agent | null>;
  findByName(name: string): Promise<Agent | null>;
  create(input: CreateAgentInput): Promise<Agent>;
  update(id: string, patch: UpdateAgentInput): Promise<Agent>;
  countUsage(id: string): Promise<AgentUsage>;
  delete(id: string): Promise<void>;
}

let _impl: IAgentService | undefined;

export function registerAgentService(impl: IAgentService): void {
  _impl = impl;
}

export function getAgentService(): IAgentService {
  if (!_impl) {
    throw new Error('IAgentService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetAgentService(): void {
  _impl = undefined;
}
