// Routing for the code-map owner's findings. This does not decide whether a finding holds.
import type {
  CompletionRoute,
  CrFunctionalAreaEntry,
  FunctionalAreaCheckFinding,
} from '@rogo/api-schemas';
import { CENTRAL_LIST_PATH } from '../domain/functional-area-list.js';

const LISTED_UNUSED_POINTER =
  'Settle each with settle_functional_area (unusedReason to keep it, dropReason to drop it); editing areas.md, detailed-design.md or _rogo/functional-area-list.yaml does not settle it. A new or amended entry needs needsDesignChange.';

/** The existing send-back's files/reason, also consumed by completion actions. */
export function functionalAreaRemedy(finding: FunctionalAreaCheckFinding): {
  reason: string;
  files: string[];
} {
  return {
    reason:
      finding.rule === 'functional_area_listed_unused'
        ? `${finding.rule}: ${finding.message} ${LISTED_UNUSED_POINTER}`
        : `${finding.rule}: ${finding.message}`,
    files:
      finding.rule === 'functional_area_off_list'
        ? [...new Set(finding.items.map((item) => item.split(' → ')[0]?.trim() ?? item))].filter(
            (file) => file !== '',
          )
        : [CENTRAL_LIST_PATH],
  };
}

export function functionalAreaRecovery(
  finding: FunctionalAreaCheckFinding,
  entries: readonly CrFunctionalAreaEntry[],
  aggregate: boolean,
): CompletionRoute {
  if (finding.rule !== 'functional_area_listed_unused') return 'scoped_revise';
  const designOwned = entries.some(
    (entry) => entry.status !== 'existing' && finding.items.includes(entry.functionalAreaId),
  );
  if (!designOwned) return 'scoped_revise';
  return aggregate ? 'final_fix_design_change' : 'design_correction';
}
