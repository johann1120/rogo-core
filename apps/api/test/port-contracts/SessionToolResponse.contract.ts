import { describe, expect, it } from 'vitest';
import type { SessionToolResultEnvelope } from '../../src/agent-execution/core/ports/session-tool-response.js';
import type {
  SessionToolDefinition,
  SessionToolResponseLimit,
} from '../../src/agent-execution/core/ports/session-tools.js';

export type ResponseHost = (
  handler: SessionToolDefinition['handler'],
  limit?: SessionToolResponseLimit,
) => Promise<SessionToolResultEnvelope>;

function responseHandler(
  kind: 'object' | 'string' | 'error',
  content: string,
): SessionToolDefinition['handler'] {
  const value = kind === 'object' ? { content } : content;
  return () => (kind === 'error' ? Promise.reject(new Error(content)) : Promise.resolve(value));
}

export function sessionToolResponseContract(name: string, host: ResponseHost): void {
  describe(`Declared session tool response ceiling — ${name}`, () => {
    const limit = { serializedResultChars: 2048 };
    it('keeps a supported result whole, counting the complete envelope and escaping', async () => {
      const value = { content: 'é\n"\\\u0000'.repeat(50) };
      const result = await host(() => Promise.resolve(value), limit);
      expect(result).toEqual({ content: [{ type: 'text', text: JSON.stringify(value) }] });
      expect(JSON.stringify(result).length).toBeLessThanOrEqual(limit.serializedResultChars);
    });
    it.each([
      'object',
      'string',
      'error',
    ] as const)('refuses an oversized declared %s response instead of truncating it', async (kind) => {
      const content = '\u0000\\"\n'.repeat(10_000);
      const result = await host(responseHandler(kind, content), limit);
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('exceeded the declared response limit');
      expect(JSON.stringify(result).length).toBeLessThanOrEqual(limit.serializedResultChars);
    });
    it.each([
      'object',
      'string',
      'error',
    ] as const)('preserves the complete large non-evidence %s without a declared ceiling', async (kind) => {
      const content = 'é\n"\\'.repeat(30_000);
      const result = await host(responseHandler(kind, content));
      const text = result.content[0]?.text;
      if (kind === 'object') expect(JSON.parse(text ?? '')).toEqual({ content });
      else expect(text).toBe(content);
      expect(result.isError).toBe(kind === 'error' ? true : undefined);
    });
  });
}
