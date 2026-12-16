import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';

export interface IEventPublisher {
  publish(event: WorkflowEvent): Promise<void>;
}

let _impl: IEventPublisher | undefined;

export function registerEventPublisher(impl: IEventPublisher): void {
  _impl = impl;
}

export function getEventPublisher(): IEventPublisher {
  if (!_impl) {
    throw new Error('IEventPublisher not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetEventPublisher(): void {
  _impl = undefined;
}
