// Poll-until-true helpers for flow tests. Playwright's expect.toPass() works
// for DOM polling; these wrap DB polling so flows can wait on workflow
// completion without round-tripping through the UI.

import { apiGet, psqlQuery } from './api';

const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_INTERVAL_MS = 500;

export async function waitForCrStatus(
  crId: string,
  expected: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const start = Date.now();
  let lastSeen = '';
  while (Date.now() - start < timeoutMs) {
    const { rows } = psqlQuery(
      `SELECT status FROM change_requests.change_requests WHERE id='${crId}'`,
    );
    lastSeen = rows[0]?.['_0'] ?? '';
    if (lastSeen === expected) return;
    if (['failed', 'cancelled'].includes(lastSeen) && lastSeen !== expected) {
      throw new Error(`CR ${crId} reached terminal status '${lastSeen}', wanted '${expected}'`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `CR ${crId} did not reach '${expected}' within ${String(timeoutMs)}ms (last: '${lastSeen}')`,
  );
}

export interface OpenTicketRow {
  id: string;
  activityType: string;
  kind: string;
  status: string;
}

// Wait for the CR to park on an open ticket for `activityType` — the real
// pipeline's way of producing a "waiting for you" state (git-derived
// done-ness: a ticket the UI can resolve needs a worktree and a step folder,
// which only a real run has; hand-inserted rows cannot be resolved any more).
export async function waitForOpenTicket(
  crId: string,
  activityType: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<OpenTicketRow> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = psqlQuery(
      `SELECT status FROM change_requests.change_requests WHERE id='${crId}'`,
    ).rows[0]?.['_0'];
    if (status === 'failed' || status === 'cancelled') {
      throw new Error(`CR ${crId} reached '${status}' before parking on ${activityType}`);
    }
    const open = await apiGet<{ data: OpenTicketRow[] }>(
      `/api/change-requests/${crId}/tickets/open`,
    );
    const ticket = open.data.find((t) => t.activityType === activityType);
    if (ticket !== undefined) return ticket;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `CR ${crId} did not park on an open ${activityType} ticket within ${String(timeoutMs)}ms`,
  );
}
