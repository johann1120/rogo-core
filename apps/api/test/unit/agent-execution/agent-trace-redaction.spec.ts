// G7 — capture governance. The seam must store metadata only by default, full
// (but secret-scrubbed) content when explicitly enabled, and never leak a
// secret-looking value or a secret-keyed field either way.

import { describe, expect, it } from 'vitest';

import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import {
  redactCapturedTurn,
  scrubSecretsInString,
  scrubValue,
} from '../../../src/agent-execution/core/domain/agent-trace-redaction.js';

function turn(): CapturedTurn {
  return {
    index: 1,
    text: 'token is ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 here',
    textBytes: 48,
    toolCalls: [
      {
        toolUseId: 't1',
        name: 'Edit',
        input: {
          file_path: '/data/wt/cr-1/src/secret/config.ts',
          authToken: 'sk-abcdefghijklmnopqrstuvwxyz',
        },
        resultSummary: 'wrote 3 lines',
        isError: false,
      },
    ],
    startedAt: '2026-06-29T00:00:00.000Z',
    endedAt: '2026-06-29T00:00:01.000Z',
  };
}

describe('agent-trace redaction (G7)', () => {
  it('scrubs secret-looking strings', () => {
    expect(scrubSecretsInString('use ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 now')).toContain(
      '[REDACTED]',
    );
    expect(scrubSecretsInString('plain text')).toBe('plain text');
  });

  it('drops secret-keyed fields wholesale', () => {
    const out = scrubValue(null, { apiKey: 'whatever', path: 'src/a.ts' }) as Record<
      string,
      unknown
    >;
    expect(out['apiKey']).toBe('[REDACTED]');
    expect(out['path']).toBe('src/a.ts');
  });

  it('metadata-only (default): no raw text, tool input reduced to shape + basename', () => {
    const r = redactCapturedTurn(turn(), false);
    expect(r.text).toBeUndefined();
    expect(r.textBytes).toBe(48);
    const call = r.toolCalls[0];
    if (!call) throw new Error('expected a tool call');
    // path-like key keeps only the basename; secret-keyed field is dropped.
    expect(call.input['file_path']).toMatchObject({ basename: 'config.ts' });
    expect(JSON.stringify(call.input)).not.toContain('secret/config.ts');
    expect(JSON.stringify(call.input)).not.toContain('sk-abcdef');
    // result content not retained, only its size.
    expect(call.resultSummary).toMatch(/bytes/);
  });

  it('full content (opt-in): keeps content but still scrubs secrets', () => {
    const r = redactCapturedTurn(turn(), true);
    expect(r.text).toContain('[REDACTED]'); // ghp_ token scrubbed
    expect(r.text).toContain('here');
    const call = r.toolCalls[0];
    if (!call) throw new Error('expected a tool call');
    expect(call.input['file_path']).toBe('/data/wt/cr-1/src/secret/config.ts');
    expect(call.input['authToken']).toBe('[REDACTED]'); // secret-keyed field dropped
    expect(call.resultSummary).toBe('wrote 3 lines');
  });

  it('metadata-only: an ERROR result keeps its text — it is Rogo’s message, not agent content', () => {
    const t = turn();
    const call0 = t.toolCalls[0];
    if (!call0) throw new Error('expected a tool call');
    call0.name = 'mcp__rogo__submit_design';
    call0.isError = true;
    call0.resultSummary =
      'Invalid arguments for tool submit_design: path: ["assumptions"] expected object, received string';

    const r = redactCapturedTurn(t, false);
    const call = r.toolCalls[0];
    if (!call) throw new Error('expected a tool call');
    expect(call.resultSummary).toContain('expected object, received string');
    expect(call.resultSummary).not.toMatch(/^\[\d+ bytes\]$/);
  });

  it('metadata-only: an ERROR result is still secret-scrubbed and bounded', () => {
    const t = turn();
    const call0 = t.toolCalls[0];
    if (!call0) throw new Error('expected a tool call');
    call0.isError = true;
    call0.resultSummary = `failed with ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 ${'x'.repeat(4000)}`;

    const r = redactCapturedTurn(t, false);
    const call = r.toolCalls[0];
    if (!call) throw new Error('expected a tool call');
    expect(call.resultSummary).toContain('[REDACTED]');
    expect(call.resultSummary).not.toContain('ghp_ABCDEF');
    expect(call.resultSummary).toContain('truncated from');
    expect(Buffer.byteLength(call.resultSummary ?? '', 'utf8')).toBeLessThan(1200);
  });
});
