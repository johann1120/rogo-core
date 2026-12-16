// Where each change request is and what it waits on: the CR workflow's one
// derivation (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a),
// published to the other features. The Dashboard, the Work Items chips
// (`waitingForYou`) and the change request page all read it, so no two screens
// disagree.
//
// It shows a draft as queued and reads no link: whether a draft's turn has
// come is work items' (decision 2). Implemented in `core/pipeline/in-flight/`.

import type {
  Attention,
  InFlightChangeRequest,
  InFlightState,
  UnreadableChangeRequest,
} from '@rogo/api-schemas';

import type { LinkViewer } from '../../../shared/core/domain/link-viewer.js';

// A change request's state as the other screens read it. `state` is null once
// it failed or was cancelled: it is not in flight and waits on nothing.
export interface PipelineState {
  state: InFlightState | null;
  attention: Attention | null;
  since: string | null;
  // Opt-in snapshot fence for callers that re-read durable progress before acting.
  positionVersion?: { generation: number; seq: number };
}

// What a change request changed, per area, placed with today's code map.
export interface ChangedAreas {
  repositoryId: string;
  areas: InFlightChangeRequest['areas'];
}

export interface PipelineView {
  history(input: {
    repositoryIds: string[];
    cursor?: string;
  }): Promise<import('@rogo/api-schemas').InFlightHistoryPage>;
  // Every change request of these repositories that is open, and those
  // completed since `doneSince`. With `unmerged`, also every completed one
  // whose merge is still waited for: integrated by its closer, merged by none,
  // and not among `unmerged.seen` (_plans/functional-areas/
  // functional-area-hierarchy.md, Phase 5: started work until its merge is
  // seen). Only the Dispatcher asks for them; the Dashboard never does.
  inFlight(input: {
    repositoryIds: string[];
    doneSince: Date;
    unmerged?: { seen: readonly string[] };
  }): Promise<InFlightChangeRequest[]>;
  // The same derivation for a few change requests, for summaries and the
  // change request page. A CR that no longer exists is left out.
  states(
    changeRequestIds: string[],
    options?: { versioned: true },
  ): Promise<Map<string, PipelineState>>;
  // The CRs of these repositories `inFlight` cannot place (no state projection),
  // for a page to show as errors.
  unreadable(repositoryIds: string[]): Promise<UnreadableChangeRequest[]>;
  // What these change requests changed, whatever their status (5c).
  changedAreas(changeRequestIds: string[]): Promise<Map<string, ChangedAreas>>;
  // The viewer's VS Code link of each of these user-session tickets, batched:
  // one repository read per repository. Null where the viewer has none.
  editorLinks(ticketIds: string[], viewer: LinkViewer): Promise<Map<string, string | null>>;
  // Per activity type, its typical time in ms (the 85th percentile of the
  // last 30 days, with at least 20 runs). Types without enough history are
  // left out.
  typicalTimes(): Record<string, number>;
}

let _impl: PipelineView | undefined;

export function registerPipelineView(impl: PipelineView): void {
  _impl = impl;
}

export function getPipelineView(): PipelineView {
  if (!_impl) {
    throw new Error('PipelineView not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPipelineView(): void {
  _impl = undefined;
}
