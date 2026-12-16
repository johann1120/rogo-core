// Fake rows hanging off a change request — `api-test-kit`.

import type { CrStatus } from '../../../../../change-requests/core/domain/workflow.js';

export interface CrStateTransitionRow {
  crId: string;
  fromStatus: CrStatus;
  toStatus: CrStatus;
  reason: string | null;
  occurredAt: Date;
}
