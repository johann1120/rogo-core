// Body-free question audit shared by the execution owner and its storage port.
import type { ExecutionBudget } from '../../../agent-execution/core/domain/execution-budget.js';
import type { EvidenceSessionAudit } from './evidence-tools.js';

export interface AskExecutionAudit {
  readonly policy: string;
  readonly budget: ExecutionBudget | null;
  readonly coverage: EvidenceSessionAudit | null;
  readonly failure: string | null;
  readonly reduction?: {
    readonly summaryAskIds: readonly string[];
    readonly sourceManifestIds: readonly string[];
  };
}

export function withEvidenceReduction(
  audit: AskExecutionAudit | undefined,
  reduction: AskExecutionAudit['reduction'],
): AskExecutionAudit | undefined {
  return audit === undefined || reduction === undefined ? audit : { ...audit, reduction };
}
