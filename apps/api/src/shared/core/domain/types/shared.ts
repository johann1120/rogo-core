// Paging and cascade-count shapes every area's ports share. Deliberately not
// claimed by one area: `core/domain/` is on the root policy file's
// deliberately-unclaimed list, and these are the part of it nothing owns.

export interface ListOpts {
  cursor?: string;
  limit?: number;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

// Every key is optional — each previewDelete fills only the keys reachable
// from its subtree, so the UI dialog matches reality.
export interface CascadeCounts {
  customers?: number;
  products?: number;
  projects?: number;
  repositories?: number;
  changeRequests?: number;
  implementationPhases?: number;
  activityRecords?: number;
  stepComments?: number;
  agentSessions?: number;
  activityAgents?: number;
  notifications?: number;
  eventLogs?: number;
  workflowDefinitions?: number;
}
