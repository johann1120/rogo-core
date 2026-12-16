// Phase 10 — thin fetch wrapper for the CR control routes (pause/resume/
// cancel). Sits beside socketClient.ts. The authoritative status flip arrives
// over the `cr.state.changed` socket channel, so callers treat a 202 as
// "accepted" and wait for the live status to settle (P10-D3).

import type {
  GrantGateBudgetBody,
  ParkSuggestion,
  RedoPreview,
  RedoPreviewView,
  RedoRequestView,
  RedoStepsView,
} from '@rogo/api-schemas';
import { correlatedFetch } from '@/shared/lib/correlation';
import { type BrowserApi, BrowserApiError, browserFetch } from '../../shared/lib/browserApi';

export type ControlSignal = 'pause' | 'resume' | 'cancel';

// The server's sentence, not the status code. A 409 on a control route is
// never a generic conflict — it names the reason ("this change request has
// finished", "resolve the open ticket first", "the workflow cannot replay its
// own history"), and those need completely different things from the reader.
// Throwing `pause failed (409)` threw that sentence away, which is how an
// operator ends up clicking a dead button repeatedly with nothing to read.
async function messageFrom(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: unknown } };
    const message = body.error?.message;
    return typeof message === 'string' && message !== '' ? message : fallback;
  } catch {
    return fallback;
  }
}

export async function sendControl(
  apiUrl: string,
  accessToken: string,
  crId: string,
  signal: ControlSignal,
): Promise<void> {
  const res = await correlatedFetch(`${apiUrl}/api/change-requests/${crId}/${signal}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(await messageFrom(res, `${signal} failed (${String(res.status)})`));
  }
}

export async function grantGateBudget(
  api: BrowserApi,
  crId: string,
  request: GrantGateBudgetBody,
): Promise<void> {
  await browserFetch(api, `/api/change-requests/${encodeURIComponent(crId)}/grant-rounds`, {
    method: 'POST',
    body: JSON.stringify(request),
  });
}

// Redo a finished step (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a): the redo dialog reads what it replaces first (`GET …/redo/preview`),
// then sends the redo with that preview's token, the instructions and whether
// to update from main. The api refuses a redo whose preview moved since
// (`PREVIEW_CHANGED`, 409) and hands back the preview as it is now, which the
// dialog shows instead. `phaseId` names a phase's own step; null is a change
// request's step (or `implementation`, the whole build). The preview names the
// workflow run the redo would replace (`runId`); the redo sends it back as
// `expectedRunId`, and another run in its place is refused STALE.

export interface RedoStepRef {
  readonly activityType: string;
  readonly phaseId: string | null;
}

export interface RedoAsk extends RedoStepRef {
  readonly instructions: string;
  readonly updateBase: boolean;
  readonly previewToken: string;
  // The run the preview named (`RedoPreviewView.runId`).
  readonly expectedRunId: string;
}

export interface RedoAccepted {
  readonly requestNumber: number;
}

// What the redo replaced moved after the person looked: `preview` is the one
// to show now, its token the one to send. The api refuses it before it touches
// the run, so the run it names is still the one the redo was sent for.
export class RedoPreviewChangedError extends Error {
  constructor(readonly preview: RedoPreviewView) {
    super('What this redo replaces changed since you looked. Check it again, then redo.');
    this.name = 'RedoPreviewChangedError';
  }
}

function stepQuery(step: RedoStepRef): string {
  const query = new URLSearchParams({ activityType: step.activityType });
  if (step.phaseId !== null) query.set('phaseId', step.phaseId);
  return query.toString();
}

export async function fetchRedoPreview(
  api: BrowserApi,
  crId: string,
  step: RedoStepRef,
): Promise<RedoPreviewView> {
  const envelope = await browserFetch<{ data: RedoPreviewView }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/redo/preview?${stepQuery(step)}`,
  );
  return envelope.data;
}

export async function requestRedo(
  api: BrowserApi,
  crId: string,
  ask: RedoAsk,
): Promise<RedoAccepted> {
  const instructions = ask.instructions.trim();
  try {
    const envelope = await browserFetch<{ data: RedoAccepted }>(
      api,
      `/api/change-requests/${encodeURIComponent(crId)}/redo`,
      {
        method: 'POST',
        body: JSON.stringify({
          activityType: ask.activityType,
          ...(ask.phaseId !== null && { phaseId: ask.phaseId }),
          ...(instructions !== '' && { instructions }),
          updateBase: ask.updateBase,
          previewToken: ask.previewToken,
          expectedRunId: ask.expectedRunId,
        }),
      },
    );
    return envelope.data;
  } catch (error) {
    const preview = changedPreviewOf(error);
    if (preview !== null) {
      throw new RedoPreviewChangedError({ ...preview, runId: ask.expectedRunId });
    }
    throw error;
  }
}

function changedPreviewOf(error: unknown): RedoPreview | null {
  if (!(error instanceof BrowserApiError) || error.code !== 'PREVIEW_CHANGED') return null;
  const details = error.details as { preview?: RedoPreview } | undefined;
  return details?.preview ?? null;
}

// The change request's redo requests, newest first: its page's activity
// history lists them.
export async function fetchRedoRequests(api: BrowserApi, crId: string): Promise<RedoRequestView[]> {
  const envelope = await browserFetch<{ data: RedoRequestView[] }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/redo/requests`,
  );
  return envelope.data;
}

// The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.4): a decision
// model's answer to what clears it, or `none`. Advisory: nothing here acts.
export async function fetchParkSuggestion(api: BrowserApi, crId: string): Promise<ParkSuggestion> {
  const envelope = await browserFetch<{ data: ParkSuggestion }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/park-suggestion`,
  );
  return envelope.data;
}

// Operator override of the review gate the CR is parked on
// (_plans/review-override.md): the gate counts as passed and the run moves on.
// The server picks the gate from the running workflow; the body is only why.
export async function overrideReview(
  apiUrl: string,
  accessToken: string,
  crId: string,
  reason: string,
  expected?: { stepIndex: number; phaseId: string | null; activityRecordId?: string },
): Promise<void> {
  const res = await correlatedFetch(`${apiUrl}/api/change-requests/${crId}/override-review`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ reason, ...(expected !== undefined && { expected }) }),
  });
  if (!res.ok) {
    throw new Error(await messageFrom(res, `override failed (${String(res.status)})`));
  }
}

// Delete is not a control signal — it drops the CR entirely (the API cancels
// the workflow and removes the worktree first). Kept here because every
// surface that offers Cancel also offers Delete.
export async function deleteCr(apiUrl: string, accessToken: string, crId: string): Promise<void> {
  const res = await correlatedFetch(`${apiUrl}/api/change-requests/${crId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(await messageFrom(res, `delete failed (${String(res.status)})`));
  }
}

// Release a change request waiting at its stop point into implementation
// (_plans/mvp-rework/10-cr-orchestration.md): a person's release is a command, 202 whenever it waits
// there. Overlapping implementing work pauses it at once as the Dispatcher's pause (`pausedFor`, the
// references; `paused` false when that pause could not be sent). A refusal (`NOT_AT_STOP_POINT`,
// `ALREADY_RELEASED`) is the api's error. The status flip arrives live.
export async function releaseCr(
  api: BrowserApi,
  crId: string,
): Promise<{ workflowId: string; paused: boolean; pausedFor: string[] }> {
  return browserFetch<{ workflowId: string; paused: boolean; pausedFor: string[] }>(
    api,
    `/api/change-requests/${crId}/release`,
    { method: 'POST', body: JSON.stringify({ anyway: false }) },
  );
}

// Restart a started change request: Redo from its first step (_plans/one-redo-always-available.md
// 4.2) in a new run, its intake kept, its open run terminated first. `expectedRunId` is the run the
// page showed (`RedoStepsView.runId`): another run in its place is refused. 202 when restarted; a
// refusal is the api's 409 `RESTART_REFUSED` with why. The status flip arrives live.
export async function restartCr(
  api: BrowserApi,
  crId: string,
  expectedRunId: string | null = null,
): Promise<void> {
  await browserFetch<{ workflowId: string }>(api, `/api/change-requests/${crId}/restart`, {
    method: 'POST',
    ...(expectedRunId !== null && { body: JSON.stringify({ expectedRunId }) }),
  });
}

// Every step of the change request's frozen pipeline, each with whether a redo from it would be
// refused now and why, and the run a redo would replace (_plans/one-redo-always-available.md,
// Phase 4): the step rows' "Redo from here" and the control bar's Restart.
export async function fetchRedoSteps(api: BrowserApi, crId: string): Promise<RedoStepsView> {
  const envelope = await browserFetch<{ data: RedoStepsView }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/redo/steps`,
  );
  return envelope.data;
}

// Skip one step of the accepted plan (_plans/agent-cr-wait-note-and-step-handoff.md 5.2): the
// page's Skip, with the person's reason. The api records it, then tells a running developer of that
// phase or runs a park on its review gate or closer again; the answer says which. A refusal (a step
// done, a phase closed, skipped already) is the api's sentence.
export async function skipPlanStep(
  api: BrowserApi,
  crId: string,
  body: import('@rogo/api-schemas').SkipStepBody,
): Promise<import('@rogo/api-schemas').SkipStepResponse> {
  const { data } = await browserFetch<{ data: import('@rogo/api-schemas').SkipStepResponse }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/skip-step`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return data;
}
