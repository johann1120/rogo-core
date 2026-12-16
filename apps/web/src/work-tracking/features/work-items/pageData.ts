// What the Work Items page is rendered from, and how its URL reads
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunks 2–3). The
// server page fetches it all from the tenant and the URL; the client page
// takes it as props and never fetches on mount.
//
// The URL:
//   ?status=in_progress,done   the Status filter (absent: Open, the first visit's)
//   &kind=bug,request          the Type filter
//   &area=<repositoryId>:<id>  the Functional area filter (a parent covers its children)
//   &project=<id>              the Project filter
//   &by=people,<systemId>      the Created by filter: people, or a system (stage 4, 11)
//   &q=login                   the search
//   &item=B-17                 the open work item
//   &new=bug[&initiative=I-3]  a new work item of that kind (from "Add epic")
//   &fold=bugs,plan            the folded sections

import type {
  ChoicesResponse,
  FunctionalAreasResponse,
  WorkItem,
  WorkItemChangeRequestsView,
  WorkItemKind,
  WorkItemListResponse,
  WorkItemListRow,
  WorkItemStatus,
} from '@rogo/api-schemas';

import type { Tenant } from '@/organization/components/tenant/tenant';

export const OPEN_STATUSES: readonly WorkItemStatus[] = ['todo', 'in_progress'];
export const CLOSED_STATUSES: readonly WorkItemStatus[] = ['done', 'canceled'];
export const ALL_STATUSES: readonly WorkItemStatus[] = ['todo', 'in_progress', 'done', 'canceled'];

// The URL keys the filters are kept under, which a stored view restores.
export const FILTER_KEYS = ['status', 'kind', 'area', 'project', 'by', 'q'] as const;

// The Created by filter's value for every work item a person created; a system is named by its
// id (stage 4, 11).
export const CREATED_BY_PEOPLE = 'people';

export interface WorkItemFilters {
  statuses: WorkItemStatus[];
  kinds: WorkItemKind[];
  // `repositoryId:functionalAreaId`
  functionalAreas: string[];
  projectIds: string[];
  // `people`, or a system's id (stage 4, 11)
  createdBy: string[];
  q: string;
}

export type OpenPane =
  | {
      mode: 'item';
      item: WorkItem;
      // Its change requests (stage 2, chunk 4d): null when they could not be
      // read, absent for an Initiative, whose are its Epics'.
      changeRequests?: WorkItemChangeRequestsView | null;
    }
  // `?item=` named nothing this customer has.
  | { mode: 'missing'; ref: string }
  | { mode: 'new'; kind: WorkItemKind; initiativeId: string | null };

export interface WorkItemsPageData {
  tenant: Tenant;
  // The signed-in user: a new work item's reporter.
  me: string;
  filters: WorkItemFilters;
  // Whether the URL named any filter; a visit that names none starts from
  // the filters last left with on this browser.
  filtersInUrl: boolean;
  list: WorkItemListResponse;
  // Every work item of the customer, whatever is filtered, newest first: the
  // duplicate and Initiative pickers search it, and a new work item takes the
  // project of the latest one.
  allItems: WorkItemListRow[];
  choices: ChoicesResponse;
  // Every repository of the customer's projects: the pickers, the chips and
  // the filter menu name areas from it.
  functionalAreas: FunctionalAreasResponse;
  open: OpenPane | null;
  folded: string[];
  // The proposal a proposal link opened the page on (`?proposal=<id>`,
  // _plans/cr-retro/bots-work-items-messaging-routines.md, 1.9).
  proposal?: string | null;
}
