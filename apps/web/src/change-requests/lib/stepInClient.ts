// A person stepping into a running headless step, from the browser
// (_plans/mvp-rework/04-join-any-session.md, "API"): what the step-in bar, the copy panel and the
// Dashboard's "Your step-ins" call. Every call is the person's; the api refuses a System.

import type { StepInOffer, StepInRequested, StepInWire } from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

async function data<T>(api: BrowserApi, path: string, init?: RequestInit): Promise<T> {
  const envelope = await browserFetch<Envelope<T>>(api, path, init);
  return envelope.data;
}

function post(body?: unknown): RequestInit {
  return { method: 'POST', ...(body !== undefined && { body: JSON.stringify(body) }) };
}

// What the person may do with a run, and the run's thread to watch.
export function fetchStepInOffer(
  api: BrowserApi,
  crId: string,
  recordId: string,
): Promise<StepInOffer> {
  return data(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/step-ins/offer/${encodeURIComponent(recordId)}`,
  );
}

// The change request's step-ins, oldest first.
export function listStepIns(api: BrowserApi, crId: string): Promise<StepInWire[]> {
  return data(api, `/api/change-requests/${encodeURIComponent(crId)}/step-ins`);
}

// The caller's step-ins not yet over.
export function listMyStepIns(api: BrowserApi): Promise<StepInWire[]> {
  return data(api, '/api/step-ins?open=true&mine=true');
}

export function requestStepIn(
  api: BrowserApi,
  crId: string,
  activityRecordId: string,
  mode: 'steer' | 'copy',
): Promise<StepInRequested> {
  return data(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/step-ins`,
    post({ activityRecordId, mode }),
  );
}

export function withdrawStepIn(api: BrowserApi, stepInId: string): Promise<StepInWire> {
  return data(api, `/api/step-ins/${encodeURIComponent(stepInId)}`, { method: 'DELETE' });
}

export function carryOn(api: BrowserApi, stepInId: string, message: string): Promise<StepInWire> {
  const trimmed = message.trim();
  return data(
    api,
    `/api/step-ins/${encodeURIComponent(stepInId)}/carry-on`,
    post(trimmed === '' ? {} : { message: trimmed }),
  );
}

export function sendNote(api: BrowserApi, stepInId: string, text: string): Promise<StepInWire> {
  return data(api, `/api/step-ins/${encodeURIComponent(stepInId)}/notes`, post({ text }));
}

export function closeCopy(api: BrowserApi, stepInId: string): Promise<StepInWire> {
  return data(api, `/api/step-ins/${encodeURIComponent(stepInId)}/close`, post());
}

// The key a copy's conversation is followed under (`run-copy:<conversation>`).
export function runCopyKey(conversationId: string): string {
  return `run-copy:${conversationId}`;
}
