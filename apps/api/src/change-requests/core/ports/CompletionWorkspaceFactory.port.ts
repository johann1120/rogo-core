// A finalizer obtains the same narrow workspace that a headless completion check uses.
import type { AgentContext } from '../../../agent-execution/core/domain/agent.js';
import type { CompletionWorkspace } from '../structured-contract/completion/completion-check.js';

export type CompletionWorkspaceTarget = Pick<
  AgentContext,
  'repositoryId' | 'changeRequestId' | 'worktreePath' | 'deadlineAt' | 'signal'
> &
  Partial<Pick<AgentContext, 'panel' | 'crDocsDir' | 'correlationId' | 'activityRecordId'>>;

export interface ICompletionWorkspaceFactory {
  forRun(target: CompletionWorkspaceTarget): CompletionWorkspace;
}

let implementation: ICompletionWorkspaceFactory | undefined;
export function registerCompletionWorkspaceFactory(factory: ICompletionWorkspaceFactory): void {
  implementation = factory;
}
export function findCompletionWorkspaceFactory(): ICompletionWorkspaceFactory | undefined {
  return implementation;
}
export function resetCompletionWorkspaceFactory(): void {
  implementation = undefined;
}
