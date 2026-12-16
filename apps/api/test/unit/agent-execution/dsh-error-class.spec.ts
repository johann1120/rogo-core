// dsh's failed requests, classified (llm-provider-design D10). The strings are
// what dsh-acp 0.1.2-rc.1 sends — its `Internal error: turn failed: ` prefix
// around pi-ai 0.84.4's `errorMessage` — in the wording pi-ai's own retry
// policy sorts by. An upgrade that rewords them fails here first.

import { describe, expect, it } from 'vitest';

import { dshErrorClass } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/error-class.js';

const turnFailed = (failure: string) => new Error(`Internal error: turn failed: ${failure}`);

describe('dshErrorClass', () => {
  it.each([
    ['429 Rate limit exceeded: limit_rpm/qwen/qwen3.8-flash', 'rate_limited'],
    ['429 Too Many Requests', 'rate_limited'],
    ['insufficient_quota: You exceeded your current quota', 'rate_limited'],
    ['401 No auth credentials found', 'auth'],
    ['403 Forbidden', 'auth'],
    ['llm-pi-ai: no credential for provider route "openrouter"', 'auth'],
    ['Request timed out.', 'timeout'],
    ['pi-ai stream idle timeout after 120000ms', 'timeout'],
    ['Connection error.', 'unreachable'],
    ['fetch failed', 'unreachable'],
    ['getaddrinfo ENOTFOUND mac01.tail1bf17.ts.net', 'unreachable'],
    ['502 Bad Gateway', 'server_error'],
    ['503 Service Unavailable', 'server_error'],
    ['Provider returned error', 'server_error'],
    [
      'Upstream error from Sail Research: invalid or incomplete DSML tool-call block',
      'server_error',
    ],
    ["400 This model's maximum context length is 131072 tokens", 'bad_request'],
    ['pi-ai adapter does not own provider "splash"', 'unknown'],
    ['no adapter registered for provider "splash"', 'bad_request'],
  ] as const)('%s → %s', (failure, expected) => {
    expect(dshErrorClass(turnFailed(failure))).toBe(expected);
  });

  it('reads past dsh\'s own prefix: its "Internal error" is no server error', () => {
    expect(dshErrorClass(turnFailed('something nobody has seen'))).toBe('unknown');
  });

  it('reads after the last prefix when the failure was wrapped twice', () => {
    expect(dshErrorClass(turnFailed('Internal error: turn failed: 400 Bad Request'))).toBe(
      'bad_request',
    );
  });

  it('classifies a failure that came without the prefix too', () => {
    expect(dshErrorClass(new Error('429 Too Many Requests'))).toBe('rate_limited');
    expect(dshErrorClass('Connection error.')).toBe('unreachable');
  });
});
