import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { getAreaSynchronizationService } from '../../core/areas/AreaSynchronizationService.js';
import { areaSyncStatus } from './areas.routes.js';
import { productReply } from './http-errors.js';

export const PRODUCT_EDITOR_TOOLS = {
  area_sync_status: {
    effect: 'read',
    description:
      'Whether a product’s areas follow the code maps of its repositories, when they last did, and why the last sync failed.',
    run: (_by, { customerId, productId }, viewer) => areaSyncStatus(customerId, productId, viewer),
  },
  area_sync_retry: {
    effect: 'act',
    description:
      'Sync a product’s areas with its code maps again, after a sync that failed. `opId` is your own id for this call.',
    run: (_by, { customerId, productId, opId }) =>
      productReply(() => getAreaSynchronizationService().retry(customerId, productId, opId)),
  },
} as const satisfies Partial<EditorTools>;
