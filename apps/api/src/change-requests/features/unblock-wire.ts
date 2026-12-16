// `unblock_cr`'s answer on the wire (_plans/dispatcher-keeps-work-moving.md 4.2): the service's
// result (`Unblock.port.ts`) is serialisable already — its dates are ISO strings — so the route,
// the tool and the CR page carry it as it is.

import type { UnblockResult as UnblockWire } from '@rogo/api-schemas';

import type { UnblockResult } from '../core/ports/Unblock.port.js';

export function unblockWire(result: UnblockResult): UnblockWire {
  return { ...result, history: result.history.map((item) => ({ ...item })) };
}
