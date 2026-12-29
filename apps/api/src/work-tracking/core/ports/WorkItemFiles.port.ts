import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { DomainError } from '../../../shared/core/domain/errors.js';

export class FileNamedInTextError extends DomainError {
  constructor(readonly fields: readonly string[]) {
    super(
      `The work item still names this file in its ${fields.join(', ')}. Take it out of the text first; the next save would attach it again.`,
    );
    this.name = 'FileNamedInTextError';
  }
}

export interface WorkItemFiles {
  present(customerId: string, workItemId: string, viewer: Viewer): Promise<boolean>;
  link(customerId: string, workItemId: string, fileIds: readonly string[]): Promise<void>;
  refuseNamed(customerId: string, workItemId: string, fileIds: readonly string[]): Promise<void>;
  unlink(customerId: string, workItemId: string, fileIds: readonly string[]): Promise<void>;
}

let implementation: WorkItemFiles | undefined;

export function registerWorkItemFiles(files: WorkItemFiles): void {
  implementation = files;
}

export function getWorkItemFiles(): WorkItemFiles {
  if (implementation === undefined) throw new Error('WorkItemFiles not wired');
  return implementation;
}

export function resetWorkItemFiles(): void {
  implementation = undefined;
}
