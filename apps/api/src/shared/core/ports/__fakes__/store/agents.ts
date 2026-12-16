// The fake `agent_sessions` row — `api-test-kit`.

import type { FeatureRunOwner } from '../../../../../change-requests/core/domain/run-owner.js';

export interface AgentSessionRow {
  id: string;
  // A change request's run names its activity; a feature's run names its
  // owner instead, and has no activity (stage 2 chunk 4b).
  activityRecordId: string | null;
  owner?: FeatureRunOwner;
  agentId: string;
  status: string;
  tokensInput: number;
  tokensOutput: number;
  // The cached share of tokensInput and the link's auth mode (CR-17). Absent on a row a test
  // wrote by hand means null, as on the nullable columns: not reported / recorded before.
  tokensCachedInput?: number | null;
  authMode?: string | null;
  // The subscription its spend counts against (tokens-and-cost-everywhere 6.1). Absent means null.
  subscriptionId?: string | null;
  // `null` = not priced; `0` = free. Mirrors the nullable column.
  apiCostUsd: number | null;
  model: string | null;
  answeredModel?: string | null;
  // The provider and model entry the run went through (D15). Absent on a
  // row a test wrote by hand means null, as on the nullable columns.
  provider?: string | null;
  modelEntryId?: string | null;
  presetVersion?: string | null;
  // The harness that ran it (subscription-fallback D9).
  harness?: string | null;
  // How the harness run ended and its turn count (`agent_sessions.stop_reason` / `num_turns`).
  // Absent means null, as on the nullable columns.
  stopReason?: string | null;
  numTurns?: number | null;
  errorMessage: string | null;
  metadata: Record<string, unknown>;
  startedAt: Date;
  endedAt: Date | null;
  // The harness's own session id and the files it reported at the end. Absent means null.
  providerSessionId?: string | null;
  transcriptFiles?: string[] | null;
}
