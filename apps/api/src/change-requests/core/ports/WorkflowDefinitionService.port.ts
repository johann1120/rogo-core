import type { WorkflowDefinitionRow } from '../domain/workflow.js';

// The default pipeline definition for a kind. There is exactly one per kind
// and it is code (`core/pipeline/CodeWorkflowDefinitionService.ts`), so this
// never returns null and takes no scope: a started CR runs on the snapshot
// it recorded at start (`definition-snapshot.ts`), not on this.
export interface IWorkflowDefinitionService {
  resolveDefault(kind: 'cr' | 'phase'): Promise<WorkflowDefinitionRow>;
}

let _impl: IWorkflowDefinitionService | undefined;

export function registerWorkflowDefinitionService(impl: IWorkflowDefinitionService): void {
  _impl = impl;
}

export function getWorkflowDefinitionService(): IWorkflowDefinitionService {
  if (!_impl) {
    throw new Error('IWorkflowDefinitionService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkflowDefinitionService(): void {
  _impl = undefined;
}
