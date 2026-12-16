// The Dispatcher's report as the Dashboard reads it (_plans/initiatives-and-epics/
// detailed-design-stage4.md, 7c "On the Dashboard"). Pure, no React. The page composes two reads
// — the in-flight view and the Dispatcher's report — and this is where they meet:
//
// - `dispatchLookups`: the names the Dispatcher's words need (functional areas from the code
//   maps, repositories, work items, what a queued change request waits on, how a piece of work
//   touches a functional area), all from what the page already holds;
// - `dispatchVisible`: the filters narrow the Dispatcher's section as they narrow the column
//   (all but State, which would empty it; stage 3, principle 11). A finding shows when any piece
//   of work it names passes. A change request on the line is matched as its row is; a piece not
//   on the line (a work item waiting for intake) by what the view knows of it.

import type {
  DispatchWorkRef,
  InFlightChangeRequestItem,
  InFlightLiveView as InFlightView,
  InFlightWorkItemHeader,
  RepositoryFunctionalAreas,
} from '@rogo/api-schemas';
import type { DispatchLookups, DispatchTouch } from '@/dispatch/components/dispatchWords';
import type { FlightFilters } from '@/dispatch/lib/flightFilters';
import { matches } from '@/dispatch/lib/inFlightModel';
import { pathOf } from '@/governance/components/functional-areas/areaTree';

function changeRequestsOf(view: InFlightView): Map<string, InFlightChangeRequestItem> {
  const out = new Map<string, InFlightChangeRequestItem>();
  for (const item of view.items) if (item.type === 'change_request') out.set(item.id, item);
  return out;
}

/** The names the Dispatcher's words need, from the in-flight view and the code maps. */
export function dispatchLookups(
  view: InFlightView,
  trees: readonly RepositoryFunctionalAreas[],
): DispatchLookups {
  const changeRequests = changeRequestsOf(view);
  const repositories = new Map(Object.entries(view.repositories));
  const workItems = new Map(Object.entries(view.workItems));
  const areasOf = (repositoryId: string) =>
    trees.find((tree) => tree.repositoryId === repositoryId)?.areas ?? [];
  return {
    functionalAreaName: (repositoryId, id) =>
      areasOf(repositoryId).find((area) => area.id === id)?.name ?? id,
    functionalAreaPath: (repositoryId, id) => {
      const path = pathOf(areasOf(repositoryId), id);
      return path.length === 0 ? id : path.map((area) => area.name).join(' › ');
    },
    repositoryName: (repositoryId) => repositories.get(repositoryId)?.name ?? null,
    workItemNumber: (workItemId) => workItems.get(workItemId)?.displayNumber ?? null,
    changeRequestNumber: (changeRequestId) =>
      changeRequests.get(changeRequestId)?.displayNumber ?? null,
    waitsOn: (changeRequestId) =>
      changeRequests.get(changeRequestId)?.waitsOn.map((ref) => ref.displayNumber) ?? [],
    touchOf: (ref, repositoryId, functionalAreaId): DispatchTouch | null => {
      if (ref.kind === 'work_item') {
        const targets = workItems.get(ref.id)?.targets ?? [];
        const targeted = targets.some(
          (t) => t.repositoryId === repositoryId && t.functionalAreaId === functionalAreaId,
        );
        return targeted ? { how: 'targets' } : null;
      }
      const item = changeRequests.get(ref.id);
      if (item?.repositoryId !== repositoryId) return null;
      const changed = item.areas.changed.find((area) => area.areaId === functionalAreaId);
      if (changed !== undefined) {
        return { how: 'changed', files: changed.files, undeclared: changed.undeclared };
      }
      if (item.areas.declared.includes(functionalAreaId)) return { how: 'declared' };
      // Where its detailed design lands (_plans/mvp-rework/10-cr-orchestration.md).
      return item.areas.designed?.includes(functionalAreaId) === true ? { how: 'designed' } : null;
    },
  };
}

// The work item a piece of work is, or comes from.
function headerOf(ref: DispatchWorkRef, view: InFlightView): InFlightWorkItemHeader | undefined {
  if (ref.kind === 'work_item') return view.workItems[ref.id];
  return ref.workItemId === null ? undefined : view.workItems[ref.workItemId];
}

function projectsOf(
  ref: DispatchWorkRef,
  view: InFlightView,
  header: InFlightWorkItemHeader | undefined,
): string[] {
  if (ref.kind === 'work_item') return header?.projectIds ?? [];
  const project = view.repositories[ref.repositoryId]?.projectId;
  return project === undefined ? [] : [project];
}

function searchedFor(ref: DispatchWorkRef, header: InFlightWorkItemHeader | undefined, q: string) {
  if (q === '') return true;
  const text = `${ref.displayNumber} ${ref.title} ${header?.displayNumber ?? ''} ${header?.title ?? ''}`;
  return text.toLowerCase().includes(q);
}

// A piece of work that has no row on the line, matched by what the view knows of it.
function offTheLine(
  ref: DispatchWorkRef,
  view: InFlightView,
  filters: FlightFilters,
  wantedAreas: ReadonlySet<string> | null,
): boolean {
  // It is at no station: a Station filter hides it.
  if (filters.station !== null) return false;
  const header = headerOf(ref, view);
  const kind = ref.kind === 'work_item' ? ref.workItemKind : (header?.kind ?? null);
  if (filters.kinds.length > 0 && (kind === null || !filters.kinds.includes(kind))) return false;
  if (wantedAreas !== null) {
    const keys = (header?.targets ?? []).map((t) => `${t.repositoryId}:${t.functionalAreaId}`);
    if (!keys.some((key) => wantedAreas.has(key))) return false;
  }
  if (filters.projects.length > 0) {
    const projects = projectsOf(ref, view, header);
    if (!projects.some((project) => filters.projects.includes(project))) return false;
  }
  return searchedFor(ref, header, filters.q.trim().toLowerCase());
}

/** Whether the Dashboard's filters show a finding: any piece of work it names passes. */
export function dispatchVisible(
  view: InFlightView,
  filters: FlightFilters,
  wantedAreas: ReadonlySet<string> | null,
): (refs: readonly DispatchWorkRef[]) => boolean {
  const items = new Map(view.items.map((item) => [item.id, item]));
  const context = { view, wantedAreas };
  return (refs) =>
    refs.some((ref) => {
      const item = items.get(ref.id);
      if (item !== undefined) return matches(item, filters, context, { state: true });
      return offTheLine(ref, view, filters, wantedAreas);
    });
}
