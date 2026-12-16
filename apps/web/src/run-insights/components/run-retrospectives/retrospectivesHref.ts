// The change request header's way to its retrospectives
// (_plans/cr-retro/run-retrospective-service.md, 7.4): any type runs by hand from there, on any CR
// with a record — a snapshot for an unfinished one. The header offers it in its More menu.

export function retrospectivesHref(crId: string): string {
  return `/change-requests/${crId}/retrospectives`;
}
