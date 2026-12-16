// What a host answered a failed HTTP call with — GitHub's status and response body, as an
// Octokit `RequestError` carries them (`status`, `response.data`) — for the failure's log line
// (_plans/run-logging/run-logging-and-error-handling.md, 7.4): the body bounded and scrubbed by
// `failureEvidence`. Empty for an error that carries neither. Portable: no Node import.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';

function bodyText(data: unknown): string | undefined {
  if (data === undefined || data === null) return undefined;
  if (typeof data === 'string') return data;
  try {
    return JSON.stringify(data);
  } catch (error) {
    // A body that cannot be serialized (a cycle) is described, not dropped.
    return `[unserializable body: ${errorMessage(error, 'unknown')}]`;
  }
}

export function httpFailureOf(error: unknown): { status?: number; evidence?: string } {
  if (error === null || typeof error !== 'object') return {};
  const e = error as { status?: unknown; response?: { data?: unknown } | null };
  const evidence = failureEvidence(bodyText(e.response?.data));
  return {
    ...(typeof e.status === 'number' && { status: e.status }),
    ...(evidence !== undefined && { evidence }),
  };
}
