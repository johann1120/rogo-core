// The change request page's links (_plans/next-actions.md 8.1): the page, on a step when one is
// named, and the page opened on one of its actions (`?act=`). Read by the subjects that open it —
// the park's, the ticket's, the change request's own (`core/next-actions/`).

export function crHref(changeRequestId: string, activityType: string | null = null): string {
  const page = `/change-requests/${changeRequestId}`;
  return activityType === null ? page : `${page}?step=${encodeURIComponent(activityType)}`;
}

// The page opened on an action, on a step when one is named: Redo redoes the step the page has
// selected.
export function crActHref(
  changeRequestId: string,
  act: 'override' | 'redo' | 'resume',
  activityType: string | null = null,
): string {
  const page = crHref(changeRequestId, activityType);
  return `${page}${activityType === null ? '?' : '&'}act=${act}`;
}
