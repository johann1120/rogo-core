import type { ScopeLevel } from '@rogo/api-schemas';

import { Pill } from '@/shared/components/ui/pill';
import { sourceChip, sourceLabel, sourceState } from '@/shared/lib/status';

// "set here" or "from <level>" — the level name in words, one of two tones.
// A third state ("set by the architect") is Phase 7's alone to add.
export function SourceBadge({
  from,
  scope,
}: {
  readonly from: ScopeLevel;
  readonly scope: ScopeLevel;
}) {
  const state = sourceState(from, scope);
  return <Pill className={sourceChip(state)}>{sourceLabel(from, scope)}</Pill>;
}
