// The transcript scrubber (_plans/cr-retro/run-analysis-service.md, 2.4): the
// new credential patterns, value-only, and a JSONL line scrubbed through its
// parsed string values.

import { describe, expect, it } from 'vitest';

import {
  scrubSecretsInString,
  scrubTranscriptLine,
} from '../../../src/agent-execution/core/domain/agent-trace-redaction.js';

const TAIL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';

describe('the new credential patterns', () => {
  it.each([
    ['a GitHub App installation token', `ghs_${TAIL}`],
    ['a GitHub OAuth token', `gho_${TAIL}`],
    ['a GitHub user-to-server token', `ghu_${TAIL}`],
    ['a GitHub refresh token', `ghr_${TAIL}`],
    ['an xAI key', `xai-${TAIL}`],
  ])('scrubs %s', (_name, secret) => {
    const out = scrubSecretsInString(`token ${secret} here`);
    expect(out).toBe('token [REDACTED] here');
  });

  it('scrubs an opaque bearer token and keeps the scheme', () => {
    expect(scrubSecretsInString('Authorization: Bearer abc.DEF_123~456+789/xyz=')).toBe(
      'Authorization: Bearer [REDACTED]',
    );
    expect(scrubSecretsInString('curl -H "authorization: bearer 0123456789abcdefXYZ"')).toBe(
      'curl -H "authorization: bearer [REDACTED]"',
    );
  });

  it('leaves the words alone', () => {
    expect(scrubSecretsInString('the Bearer short and ghs_tiny')).toBe(
      'the Bearer short and ghs_tiny',
    );
  });
});

describe('scrubTranscriptLine', () => {
  it('scrubs a secret inside an escaped string value', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----';
    const line = JSON.stringify({ type: 'tool_result', content: [{ text: `read: ${pem}` }] });
    const out = JSON.parse(scrubTranscriptLine(line)) as { content: { text: string }[] };
    expect(out.content[0]?.text).toBe('read: [REDACTED]');
  });

  it('keeps every key, the token counts included', () => {
    const line = JSON.stringify({
      usage: { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 40 },
      api_key_hint: 'none',
    });
    expect(scrubTranscriptLine(line)).toBe(line);
  });

  it('keeps an untouched line byte for byte', () => {
    const line = '{"a":  1, "b": "plain"}';
    expect(scrubTranscriptLine(line)).toBe(line);
  });

  it('scrubs a line that is not JSON as text', () => {
    expect(scrubTranscriptLine(`partial { ghs_${TAIL}`)).toBe('partial { [REDACTED]');
  });
});
