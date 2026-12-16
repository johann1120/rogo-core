import type { StopPointExplanation } from '@rogo/api-schemas';
import { getLogger } from '../../../logger.js';
import { DISPATCH_ACTS } from '../../../platform/core/domain/settings/dispatcher.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import { stopFactsOf } from '../domain/stop-point.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrStore } from '../ports/CrStore.port.js';
import { getScopeContextResolver } from '../ports/ScopeContextResolver.port.js';
import type { CrStateView } from '../state/view.js';
import { stopExplanationOfView } from './stop-point.js';

// The park reader's narrow enrichment. Bulk pipeline readers already have these facts
// and call the same pure policy directly rather than issuing one query per item.
export async function readStopPointExplanation(
  id: string,
  view: CrStateView,
): Promise<StopPointExplanation | undefined> {
  if (view.state.park?.kind !== 'stop_point') return undefined;
  const [stored, cr] = await Promise.all([
    getCrStore().read(id),
    getChangeRequestService().findById(id),
  ]);
  if (cr === null) return undefined;
  let dispatcherActs: boolean | null = null;
  try {
    const scope = await getScopeContextResolver().resolve(id);
    dispatcherActs = await getSettings().get(DISPATCH_ACTS, {
      level: 'customer',
      id: scope.customerId,
    });
  } catch (error) {
    getLogger().warn({ err: error, changeRequestId: id }, 'stop_point.dispatcher_state_unread');
  }
  const facts = stopFactsOf(stored?.view.control?.stop, {
    releasedBy: cr.releasedBy ?? null,
    releasedAt: cr.releasedAt ?? null,
  });
  return stopExplanationOfView(view, facts, dispatcherActs);
}
