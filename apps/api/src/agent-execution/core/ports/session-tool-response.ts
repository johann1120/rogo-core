// The declared MCP result envelope is shared by evidence paging and both tool hosts.
import { type SessionToolResponseLimit, ToolCallRefusedError } from './session-tools.js';

export interface SessionToolResultEnvelope extends Record<string, unknown> {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}
export class SessionToolResponseLimitError extends ToolCallRefusedError {
  constructor() {
    super('Tool result exceeded the declared response limit.');
  }
}
export function assertSessionToolResponseLimit(limit: SessionToolResponseLimit): void {
  if (!Number.isSafeInteger(limit.serializedResultChars) || limit.serializedResultChars < 128)
    throw new Error(
      'A declared tool response limit must be an integer of at least 128 characters.',
    );
}
export function sessionToolResultEnvelope(
  value: unknown,
  isError = false,
): SessionToolResultEnvelope {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }], ...(isError && { isError: true as const }) };
}
export function sessionToolResultSize(
  value: unknown,
  isError = false,
): { characters: number; bytes: number } {
  const serialized = JSON.stringify(sessionToolResultEnvelope(value, isError));
  return { characters: serialized.length, bytes: Buffer.byteLength(serialized, 'utf8') };
}
export function boundedSessionToolResult(
  value: unknown,
  limit: SessionToolResponseLimit,
): SessionToolResultEnvelope {
  const envelope = sessionToolResultEnvelope(value);
  if (JSON.stringify(envelope).length > limit.serializedResultChars)
    throw new SessionToolResponseLimitError();
  return envelope;
}
export function boundedSessionToolError(
  message: string,
  limit: SessionToolResponseLimit,
): SessionToolResultEnvelope {
  const envelope = sessionToolResultEnvelope(message, true);
  return JSON.stringify(envelope).length <= limit.serializedResultChars
    ? envelope
    : sessionToolResultEnvelope(new SessionToolResponseLimitError().message, true);
}
