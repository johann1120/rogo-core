// dsh's failed requests, classified (_plans/llm-provider-design/design.md, D10).
//
// A failed model call reaches Rogo only as text: dsh-acp's JSON-RPC internal
// error `Internal error: turn failed: <the call's failure>`, the failure being
// pi-ai's `errorMessage` — the provider SDK's own wording (`429 Rate limit
// exceeded…`, `Connection error.`, `Request timed out.`) or dsh-llm-pi-ai's
// (`pi-ai stream idle timeout after …`). The code does not cross the wire.
// This is the ONE place that reads that text.
//
// The wording below is pi-ai 0.84.4's: its retry policy (`utils/retry.js`)
// sorts the same failures by the same phrases, so they are the phrases this
// version emits. A pi-ai or dsh upgrade that rewords them fails
// `test/unit/agent-execution/dsh-error-class.spec.ts`, not the 429 alert.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { ErrorClass } from '../../../../../models/core/domain/providers/errors.js';

// Only what follows dsh's own prefix is the provider's failure: the prefix
// itself says "Internal error", which is not a server error.
const TURN_FAILED = 'turn failed: ';

// First match wins, so the order matters: a rate limit or a refused key can
// arrive inside text that also names a status class.
const RULES: readonly (readonly [ErrorClass, RegExp])[] = [
  [
    'rate_limited',
    /\b429\b|rate.?limit|too many requests|resource.?exhausted|insufficient_quota|quota exceeded|out of budget/i,
  ],
  [
    'auth',
    /\b40[13]\b|unauthori[sz]ed|forbidden|(invalid|incorrect) api key|no auth credentials|no credential for provider/i,
  ],
  ['timeout', /timed? out|timeout/i],
  // Two patterns for one class: the transport's own words, then the codes.
  [
    'unreachable',
    /connection.?(error|refused|lost|reset)|fetch failed|socket hang up|upstream.?connect|other side closed|network.?error|could not reach/i,
  ],
  ['unreachable', /getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET/],
  [
    'server_error',
    /\b5\d\d\b|overloaded|service.?unavailable|server.?error|internal.?error|provider.?returned.?error|upstream error from/i,
  ],
  [
    'bad_request',
    /\b4\d\d\b|bad request|invalid|context length|no adapter|unknown model|does not support/i,
  ],
];

export function dshErrorClass(error: unknown): ErrorClass {
  const text = errorMessage(error);
  // The last prefix: an error re-wrapped on its way out says it twice.
  const cut = text.lastIndexOf(TURN_FAILED);
  const failure = cut === -1 ? text : text.slice(cut + TURN_FAILED.length);
  for (const [errorClass, pattern] of RULES) {
    if (pattern.test(failure)) return errorClass;
  }
  return 'unknown';
}
