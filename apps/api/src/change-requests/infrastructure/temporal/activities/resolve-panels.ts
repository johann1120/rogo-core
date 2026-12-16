// Resolves which of a change request's activity types run as a panel, at the level the
// workflow hands it (_plans/review-panels.md, 2.5 and 4.1) — `core/assignments/resolve-panels.ts`,
// over the worker's ports. The workflow binds what comes back for the attempt (assignment row,
// consolidator, ordered members) and never resolves the same step again within it. Proxied
// with the short timeout the other small activities use.
//
// Repeat property (unbounded retry, Phase 5): read-only — it reads the change request, the
// assignment cascade and agent rows and writes nothing, so a repeat is safe and, against the
// same configuration, returns the same resolutions. It never throws for configuration or a
// failed lookup: those come back as a `refused` resolution naming why, so a retry is only ever
// a transport one.

import { resolvePanels } from '../../../../agent-execution/core/assignments/resolve-panels.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import type { PanelResolution } from '../../../core/domain/activity-panel.js';
import type { AssuranceLevel } from '../../../core/domain/assurance-level.js';

import { withActivity } from './_correlation.js';

export interface ResolvePanelsFnInput {
  correlationId: string;
  changeRequestId: string;
  // The panel-capable types the caller is about to run.
  activityTypes: string[];
  // The level the caller runs them at — a gate's effective level, not the triage's told one.
  level: AssuranceLevel;
}

// Keyed by activity type.
export type ResolvePanelsFnResult = Record<string, PanelResolution>;

export function makeResolvePanelsFn(
  ports: Pick<WorkerPorts, 'changeRequests' | 'effectiveAgents' | 'agents'>,
) {
  return function resolvePanelsFn(input: ResolvePanelsFnInput): Promise<ResolvePanelsFnResult> {
    return withActivity(input.correlationId, () =>
      resolvePanels(
        {
          changeRequests: ports.changeRequests,
          effectiveAgents: ports.effectiveAgents,
          agents: ports.agents,
        },
        {
          changeRequestId: input.changeRequestId,
          activityTypes: input.activityTypes,
          level: input.level,
        },
      ),
    );
  };
}
