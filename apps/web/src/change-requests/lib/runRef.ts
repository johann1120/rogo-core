// A `headless_run` conversation's `ref`: its change request and the chain's first record. Kept out
// of any `'use client'` module, so the window's server page may call it — a function exported from
// a client module is a client reference on the server, and calling it throws
// (`rogo/no-client-call-in-server`).
export function runRefOf(
  ref: unknown,
): { readonly changeRequestId: string; readonly activityRecordId: string } | null {
  if (ref === null || typeof ref !== 'object') return null;
  const { changeRequestId, activityRecordId } = ref as Record<string, unknown>;
  if (typeof changeRequestId !== 'string' || typeof activityRecordId !== 'string') return null;
  return { changeRequestId, activityRecordId };
}
