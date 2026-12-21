// The declared MCP result envelope is shared by evidence paging and both tool hosts.
import {
  SESSION_TOOL_IMAGE_CHARGE,
  SessionToolImage,
  type SessionToolResponseLimit,
  ToolCallRefusedError,
} from './session-tools.js';

export interface SessionToolResultEnvelope extends Record<string, unknown> {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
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
  if (value instanceof SessionToolImage)
    return {
      content: [
        { type: 'text', text: value.caption },
        { type: 'image', data: value.data, mimeType: value.mimeType },
      ],
    };
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }], ...(isError && { isError: true as const }) };
}
export function sessionToolResultSize(
  value: unknown,
  isError = false,
): { characters: number; bytes: number } {
  if (value instanceof SessionToolImage) {
    const caption = JSON.stringify(sessionToolResultEnvelope(value.caption));
    const characters = caption.length + SESSION_TOOL_IMAGE_CHARGE;
    return { characters, bytes: Buffer.byteLength(caption, 'utf8') + SESSION_TOOL_IMAGE_CHARGE };
  }
  const serialized = JSON.stringify(sessionToolResultEnvelope(value, isError));
  return { characters: serialized.length, bytes: Buffer.byteLength(serialized, 'utf8') };
}
export function boundedSessionToolResult(
  value: unknown,
  limit: SessionToolResponseLimit,
): SessionToolResultEnvelope {
  if (sessionToolResultSize(value).characters > limit.serializedResultChars)
    throw new SessionToolResponseLimitError();
  return sessionToolResultEnvelope(value);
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
