// A customer's work in flight, as the Dashboard composes it, published for the Dispatcher
// (_plans/initiatives-and-epics/detailed-design-stage4.md, decision 4). Implemented by the
// in-flight feature, which never reads the Dispatcher: one way, no cycle — the three features →
// in-flight → the Dispatcher.
//
// Everything here is read, never derived again by the reader (decision 3): where each change
// request is (PipelineView, through the view), whether a draft's turn has come and what it waits
// on through the chain (work items, through the links), what open work touches each functional
// area (the functional area index), and the system status.

import type { AreaTouch, InFlightLiveView, SystemStatusReport } from '@rogo/api-schemas';

import type { AreaTree } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type {
  ChangeRequestLinkInFlight,
  OpenTargets,
} from '../../../work-tracking/core/ports/WorkItemsInFlight.port.js';

export interface CustomerWork {
  customerId: string;
  // The Dashboard's view of open work, without any viewer's links.
  view: InFlightLiveView;
  // Each change request's link: its work item, what it comes after (directly and through the
  // chain), whether its turn has come, and its Epic's plan versions.
  links: ReadonlyMap<string, ChangeRequestLinkInFlight>;
  // Every open work item and the functional areas it targets.
  targets: OpenTargets[];
  // `<repositoryId>:<functionalAreaId>` → every touch of that functional area, not its
  // children's (the functional area index).
  touches: ReadonlyMap<string, AreaTouch[]>;
  // Each of the customer's repositories' code map, as a tree.
  trees: ReadonlyMap<string, AreaTree>;
  status: SystemStatusReport;
}

export interface WorkInFlight {
  // With `unmerged`, the view also holds the completed change requests whose merge is still
  // waited for — integrated by their closer, merged by none, and not among `unmerged.seen`, the
  // ones whose merge the Dispatcher has seen (_plans/functional-areas/
  // functional-area-hierarchy.md, Phase 5): started work until their merge is seen. They show as
  // `done`.
  of(
    customerId: string,
    viewer: Viewer,
    options?: { unmerged?: { seen: readonly string[] } },
  ): Promise<CustomerWork>;
}

let _impl: WorkInFlight | undefined;

export function registerWorkInFlight(impl: WorkInFlight): void {
  _impl = impl;
}

export function getWorkInFlight(): WorkInFlight {
  if (!_impl) {
    throw new Error('WorkInFlight not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetWorkInFlight(): void {
  _impl = undefined;
}
