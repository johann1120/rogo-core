// A question pins its actual route/assignment before execution and shape repair.

import type { Wire } from '@rogo/api-schemas';
import type { ExecutionLimit } from '../../../../agent-execution/core/domain/execution-budget.js';
import type {
  HarnessId,
  ReadOnlyHold,
  TurnCapUnit,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import type { CompletionReply, CompletionRequest } from './completion-types.js';

export interface CompletionResolutionScope {
  readonly repositoryId?: string | null;
  readonly customerId?: string | null;
}
export interface CompletionTarget {
  readonly route: string;
  readonly model: string;
}
export interface CompletionCapabilities {
  readonly selection: 'assigned' | 'configured';
  readonly wire: Wire | null;
  readonly evidenceTools: boolean;
  readonly restrictedTools: boolean;
  readonly disabledProjectSettings: boolean;
  readonly dataOnlyTools: boolean;
  readonly readOnly: ReadOnlyHold | null;
  readonly harness: HarnessId | null;
  readonly turnCapUnit: TurnCapUnit | null;
  readonly contextWindow: number | null;
}
export interface PreparedCompletion {
  readonly target: CompletionTarget;
  readonly capabilities: CompletionCapabilities;
  readonly limits?: readonly ExecutionLimit[];
  readonly fallbackCapabilities?: readonly CompletionCapabilities[];
  complete(request: Omit<CompletionRequest, 'route' | 'model'>): Promise<CompletionReply>;
}
// Provider routing and the assigned-agent resolver implement this same consumer-owned seam.
export interface ICompletionResolver {
  prepare(
    target: CompletionTarget,
    scope?: CompletionResolutionScope,
  ): Promise<PreparedCompletion | null>;
}
