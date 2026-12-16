// Assembles the full AgentContext before an agent executes. Reads CR docs
// from the worktree and metadata from the CR/Repository ports. Validates
// `Activity.contextRequirements` JSONB at read time.

import type { AgentContext } from '../../../agent-execution/core/domain/agent.js';
import type { GatherContextParams } from '../domain/inputs.js';

export interface IContextGatherer {
  gather(params: GatherContextParams): Promise<AgentContext>;
}

let _impl: IContextGatherer | undefined;

export function registerContextGatherer(impl: IContextGatherer): void {
  _impl = impl;
}

export function getContextGatherer(): IContextGatherer {
  if (!_impl) {
    throw new Error('IContextGatherer not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetContextGatherer(): void {
  _impl = undefined;
}
