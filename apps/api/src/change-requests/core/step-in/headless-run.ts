// The conversation a headless run's thread belongs to (_plans/mvp-rework/04-join-any-session.md,
// "Watching a headless run"): purpose `headless_run`, one row per session chain, keyed by the
// step's session key (`stepSessionKey(seat)`, `step:<id>`) — the row's id is the key's id, so the
// key names its conversation and the conversation its key. Created by the executor at the first
// headless attempt of the chain, with no opener and no session; the person's steer chat (step 7)
// opens a session on that key.

import {
  featureOfSessionKey,
  featureSessionKey,
  STEP_SESSION_FEATURE,
} from '../../../agent-execution/core/domain/session-key.js';

export const HEADLESS_RUN_PURPOSE = 'headless_run';

// The subject a headless run's conversation is about.
export const HEADLESS_RUN_SUBJECT_TYPE = 'activity_record';

export interface HeadlessRunRef {
  readonly changeRequestId: string;
  // The record that started the chain; a later attempt of the same seat logs under the same key.
  readonly activityRecordId: string;
}

// The conversation id a step session key names, or null for a key that is not a step's.
export function headlessRunConversationId(sessionKey: string): string | null {
  if (featureOfSessionKey(sessionKey) !== STEP_SESSION_FEATURE) return null;
  return sessionKey.slice(STEP_SESSION_FEATURE.length + 1);
}

export function headlessRunSessionKey(conversationId: string): string {
  return featureSessionKey(STEP_SESSION_FEATURE, conversationId);
}

export function headlessRunRefOf(ref: unknown): HeadlessRunRef | null {
  if (ref === null || typeof ref !== 'object') return null;
  const { changeRequestId, activityRecordId } = ref as Record<string, unknown>;
  if (typeof changeRequestId !== 'string' || typeof activityRecordId !== 'string') return null;
  return { changeRequestId, activityRecordId };
}
