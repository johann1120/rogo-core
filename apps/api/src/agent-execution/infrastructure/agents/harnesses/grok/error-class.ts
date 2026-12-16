// What a failed Grok prompt says went wrong (_plans/subscription-fallback/design.md,
// D7; spike 2026-10-03, grok 1.0.46). A failure is always a JSON-RPC error on
// `session/prompt`, after grok's own retries (429 once, 5xx up to fifteen
// times):
//
//   429 → `-32003 "Rate limited"`, `data` "API error (status 429 …): …"
//   402 → `-32603`, `data.http_status: 402` ("Payment Required")
//   401 → `-32603`, "Unauthorized (401) … Invalid or expired credentials"
//
// The plan's own usage-limit words are read wherever they appear; which status
// the proxy sends them with is unverified, so a 429 that names the plan's limit
// is `exhausted`, and a bare one `rate_limited`.

import { rpcErrorText } from '@rogo/api-schemas/primitives';

import type { ErrorClass } from '../../../../../models/core/domain/providers/errors.js';

interface RpcErrorLike {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly data?: unknown;
}

function rpcOf(error: unknown): RpcErrorLike {
  return typeof error === 'object' && error !== null ? error : {};
}

function httpStatusOf(error: unknown): number | null {
  const data = rpcOf(error).data;
  if (typeof data !== 'object' || data === null) return null;
  const status = (data as { http_status?: unknown }).http_status;
  return typeof status === 'number' ? status : null;
}

// The plan's limit, in the words grok 1.0.46 ships.
const PLAN_LIMIT =
  /rate limit for your plan|usage limit|free-usage-exhausted|requires a Grok subscription|out of credits|spending limit|spending cap|weekly limit|credit limit/i;
const AUTH = /Unauthorized|Invalid or expired credentials|Authentication required|status 401/i;

export function grokErrorClass(error: unknown): ErrorClass {
  const text = rpcErrorText(error);
  const status = httpStatusOf(error);
  const code = rpcOf(error).code;
  if (PLAN_LIMIT.test(text) || status === 402) return 'exhausted';
  if (code === -32_003 || status === 429 || /\b429\b|Rate limited/i.test(text)) {
    return 'rate_limited';
  }
  if (status === 401 || status === 403 || AUTH.test(text)) return 'auth';
  if ((status !== null && status >= 500) || /\b5\d\d\b|overloaded/i.test(text)) {
    return 'server_error';
  }
  if (status !== null && status >= 400) return 'bad_request';
  if (/process exited|exited with code/i.test(text)) return 'unreachable';
  return 'unknown';
}
