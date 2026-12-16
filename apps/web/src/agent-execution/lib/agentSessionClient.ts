import {
  type InteractiveTicketContext,
  interactiveTicketContextSchema,
  type SessionEvent,
} from '@rogo/api-schemas';
import { correlatedFetch } from '@/shared/lib/correlation';

// Phase 4 — thin fetch wrappers for the interactive Agent SDK session routes
// (apps/api/.../interactive-sessions.routes.ts). Sits beside crControlClient.ts
// and uses the same auth/credentials posture. The live stream itself rides the
// Socket.IO room (see agent-session/useSession); these just start/submit/cancel.

export interface StartSessionResult {
  sessionId: string;
  ticketId: string;
  room: string;
  // P1.1 — the session's canonical correlationId (the ticket's), minted by the
  // API and echoed here so the socket join carries the SAME id end-to-end.
  correlationId: string;
}

export type SubmitOutcome = 'approved' | 'rejected' | 'completed' | 'abandoned';

function sessionUrl(apiUrl: string, crId: string, ticketId: string, suffix = ''): string {
  return `${apiUrl}/api/change-requests/${crId}/tickets/${ticketId}/session${suffix}`;
}

// A3 — surface the server's self-describing error envelope instead of a bare
// status. Reads `{ error: { code, message, remediation } }`; if the body isn't
// that shape (e.g. a proxy 502 with HTML) it falls back to the status line.
async function failure(res: Response, action: string): Promise<never> {
  let detail = `${action} failed (${String(res.status)})`;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string; remediation?: string };
    };
    const e = body.error;
    if (e) {
      // Keep the machine code in the message — callers branch on it (e.g. the
      // session hook treats SESSION_ALREADY_OPEN as "join the existing one").
      const code = e.code === undefined ? '' : `${e.code}: `;
      detail = `${action} failed: ${code}${e.message ?? String(res.status)}`;
      if (e.remediation !== undefined) detail += ` — ${e.remediation}`;
    }
  } catch {
    // non-JSON error body; keep the status-based message
  }
  throw new Error(detail);
}

// GET .../session/events — the persisted transcript. `since` is a seq,
// exclusive: pass the highest seq you already have. Omit it on a fresh mount
// to get the trailing window.
export async function getSessionEvents(
  apiUrl: string,
  accessToken: string,
  crId: string,
  ticketId: string,
  options: { since?: number; limit?: number } = {},
): Promise<{ events: SessionEvent[]; cursor: number; hasMore: boolean }> {
  const query = new URLSearchParams();
  if (options.since !== undefined) query.set('since', String(options.since));
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  const suffix = query.size === 0 ? '/events' : `/events?${query.toString()}`;
  const res = await correlatedFetch(sessionUrl(apiUrl, crId, ticketId, suffix), {
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
  });
  if (!res.ok) return failure(res, 'load session events');
  const body = (await res.json()) as {
    data: { events: SessionEvent[]; cursor: number; hasMore: boolean };
  };
  return body.data;
}

// GET /api/conversations/:id — whether a ticket's conversation (`cr_step`) is open (02 S3): a view
// that never started the session (the peek, a pop-out) follows it live while it is.
export async function getConversationState(
  apiUrl: string,
  accessToken: string,
  conversationId: string,
): Promise<'open' | 'closed'> {
  const res = await correlatedFetch(
    `${apiUrl}/api/conversations/${encodeURIComponent(conversationId)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      credentials: 'include',
    },
  );
  if (!res.ok) return failure(res, 'load conversation');
  const body = (await res.json()) as { data: { state: 'open' | 'closed' } };
  return body.data.state;
}

// GET /api/interactive-tickets/:ticketId/context — what the step session's view renders itself from,
// given only its id (a CR step's conversation id is its ticket's): the ticket's CR, the activity,
// the record it waits on and whether it is pending (conversation-windows-and-detail-level 3.4).
// Pending or not: a finished step's transcript still opens, read-only.
export async function getTicketContext(
  apiUrl: string,
  accessToken: string,
  ticketId: string,
  signal?: AbortSignal,
): Promise<InteractiveTicketContext> {
  const res = await correlatedFetch(
    `${apiUrl}/api/interactive-tickets/${encodeURIComponent(ticketId)}/context`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      credentials: 'include',
      ...(signal !== undefined && { signal }),
    },
  );
  if (!res.ok) return failure(res, 'load the session');
  const body = (await res.json()) as { data: unknown };
  return interactiveTicketContextSchema.parse(body.data);
}

// POST .../session → 201 { sessionId, ticketId, room }.
export async function startSession(
  apiUrl: string,
  accessToken: string,
  crId: string,
  ticketId: string,
): Promise<StartSessionResult> {
  const res = await correlatedFetch(sessionUrl(apiUrl, crId, ticketId), {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
  });
  if (!res.ok) return failure(res, 'start session');
  const body = (await res.json()) as { data: StartSessionResult };
  return body.data;
}

// POST .../session/submit → resolve the ticket via submitHumanVerdict.
export async function submitSession(
  apiUrl: string,
  accessToken: string,
  crId: string,
  ticketId: string,
  outcome: SubmitOutcome,
  comments?: string,
): Promise<void> {
  const res = await correlatedFetch(sessionUrl(apiUrl, crId, ticketId, '/submit'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
    body: JSON.stringify({ outcome, ...(comments !== undefined && { comments }) }),
  });
  if (!res.ok) return failure(res, 'submit');
}

// ── VS Code remote sessions ──────────────────────────────────────────────

export interface VscodeWorkspace {
  deepLink: string;
  worktreePath: string;
  branch: string;
}

// POST .../vscode-workspace — provisions THIS viewer's own worktree for the CR
// on the Rogo box, then returns the `vscode://` link that opens it.
//
// Deliberately not "just navigate to `ticket.vscodeDeepLink`": that field is a
// pure derivation and names a directory that may not exist yet, so opening it
// blind lands VS Code on a missing folder. The field says whether the button
// should render; this call makes the folder real.
export async function openVscodeWorkspace(
  apiUrl: string,
  accessToken: string,
  crId: string,
  ticketId: string,
): Promise<VscodeWorkspace> {
  const res = await correlatedFetch(
    `${apiUrl}/api/change-requests/${crId}/tickets/${ticketId}/vscode-workspace`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      credentials: 'include',
    },
  );
  if (!res.ok) return failure(res, 'open VS Code workspace');
  const body = (await res.json()) as { data: VscodeWorkspace };
  return body.data;
}

// POST .../session/cancel → close the session without resolving the ticket.
export async function cancelSession(
  apiUrl: string,
  accessToken: string,
  crId: string,
  ticketId: string,
): Promise<void> {
  const res = await correlatedFetch(sessionUrl(apiUrl, crId, ticketId, '/cancel'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
  });
  if (!res.ok) return failure(res, 'cancel');
}
