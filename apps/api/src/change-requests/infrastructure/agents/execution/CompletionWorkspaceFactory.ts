import type {
  CompletionWorkspaceTarget,
  ICompletionWorkspaceFactory,
} from '../../../core/ports/CompletionWorkspaceFactory.port.js';
import type { CompletionWorkspace } from '../../../core/structured-contract/completion/completion-check.js';
import { completionWorkspaceFor } from './completion-workspace.js';

/** Construction executes no checks; the existing workspace owns every operation. */
export class CompletionWorkspaceFactory implements ICompletionWorkspaceFactory {
  constructor(
    private readonly build: (
      target: CompletionWorkspaceTarget,
    ) => CompletionWorkspace = completionWorkspaceFor,
  ) {}

  forRun(target: CompletionWorkspaceTarget): CompletionWorkspace {
    return this.build(target);
  }
}
