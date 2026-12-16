import type {
  CompletionWorkspaceTarget,
  ICompletionWorkspaceFactory,
} from '../../../../change-requests/core/ports/CompletionWorkspaceFactory.port.js';
import type { CompletionWorkspace } from '../../../../change-requests/core/structured-contract/completion/completion-check.js';

export class FakeCompletionWorkspaceFactory implements ICompletionWorkspaceFactory {
  readonly targets: CompletionWorkspaceTarget[] = [];
  constructor(private readonly build: (target: CompletionWorkspaceTarget) => CompletionWorkspace) {}

  forRun(target: CompletionWorkspaceTarget): CompletionWorkspace {
    this.targets.push(target);
    return this.build(target);
  }
}
