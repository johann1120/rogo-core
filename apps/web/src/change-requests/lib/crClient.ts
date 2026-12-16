// Browser-side CR calls: start a draft, correct its areas, read a file from
// its worktree, and the snapshot and revision reads the live page runs on. A
// CR is no longer created or edited here: every CR comes from a work item's
// intake (stage 2, chunk 4f's New request), and its request is the intake's
// (chunk 4h removed the old in-CR request editor). Same auth/error posture as
// crControlClient / agentSessionClient.

import { correlatedFetch } from '@/shared/lib/correlation';
import type { ChangeRequestRow, CrSnapshot } from './snapshotTypes';

// Carries the status so a caller can tell an expired token (401 — mint a new
// one) from everything else (report it) without parsing the message.
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function failure(res: Response, action: string): Promise<never> {
  let detail = `${action} failed (${String(res.status)})`;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string; remediation?: string };
    };
    const e = body.error;
    if (e) {
      detail = `${action} failed: ${e.code ?? String(res.status)} — ${e.message ?? ''}`;
      if (e.remediation !== undefined) detail += ` (${e.remediation})`;
    }
  } catch {
    // non-JSON error body; keep the status-based message
  }
  throw new ApiError(detail, res.status);
}

function headers(accessToken: string): Record<string, string> {
  return { 'content-type': 'application/json', Authorization: `Bearer ${accessToken}` };
}

// The operator's correction to the classification the analyst made. It is a
// write-through on the API side — the areas reach the intake activity's
// output, which is what every later step reads.
export async function patchCrAreas(
  apiUrl: string,
  accessToken: string,
  crId: string,
  areas: readonly { area: string; role: 'primary' | 'touched'; reason: string }[],
): Promise<ChangeRequestRow> {
  const res = await correlatedFetch(`${apiUrl}/api/change-requests/${crId}/areas`, {
    method: 'PATCH',
    headers: headers(accessToken),
    credentials: 'include',
    body: JSON.stringify({ areas }),
  });
  if (!res.ok) return failure(res, 'update areas');
  const body = (await res.json()) as { data: ChangeRequestRow };
  return body.data;
}

// Worktree file read (the Output tab's endpoint). Returns null when absent.
export async function fetchCrFile(
  apiUrl: string,
  accessToken: string,
  crId: string,
  relPath: string,
): Promise<string | null> {
  const res = await correlatedFetch(
    `${apiUrl}/api/change-requests/${crId}/file?path=${encodeURIComponent(relPath)}`,
    { headers: { Authorization: `Bearer ${accessToken}` }, credentials: 'include' },
  );
  if (!res.ok) return failure(res, 'load file');
  const body = (await res.json()) as { data: { content: string | null } };
  return body.data.content;
}

export async function fetchCrSnapshot(
  apiUrl: string,
  accessToken: string,
  crId: string,
): Promise<CrSnapshot> {
  const res = await correlatedFetch(`${apiUrl}/api/change-requests/${crId}/snapshot`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
  });
  if (!res.ok) return failure(res, 'load snapshot');
  const body = (await res.json()) as { data: CrSnapshot };
  return body.data;
}

// The cheap "did anything move?" read: one row, no joins. The live hook asks
// this on join and on its poll, and only fetches the snapshot when the
// revision is past the one it holds.
export async function fetchCrRevision(
  apiUrl: string,
  accessToken: string,
  crId: string,
): Promise<number> {
  const res = await correlatedFetch(`${apiUrl}/api/change-requests/${crId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
  });
  if (!res.ok) return failure(res, 'load revision');
  const body = (await res.json()) as { data: { revision: number } };
  return body.data.revision;
}
