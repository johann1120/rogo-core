// Envelope stamping for session events (`_plans/agent-session`, Phase A).
//
// A session — and a tool handler inside it — knows WHAT happened, not where
// it sits in the transcript. Sessions and tools therefore emit a
// `SessionEventBody`; the BRIDGE adds the envelope the projection needs (a
// unique `id`, the `turnId` that groups an exchange, a timestamp) and the LOG
// adds `seq` + `ticketId`.
//
// One authority per field is the whole point: turn boundaries are set by
// inbound owner messages, which the bridge sees and the session does not (a
// question answer never reaches `sendUserMessage`), so a session-side turn
// counter would drift out of step the first time an owner answered a card.

import { randomUUID } from 'node:crypto';
import { truncate } from '@rogo/api-schemas/primitives';

import type {
  SessionEvent,
  SessionEventBody,
  SessionEventDraft,
  ToolCategory,
} from '../ports/session-tools.js';

// A key's turn cursor. Advanced by the bridge on every owner turn that opens one; every agent
// event relayed afterwards carries that turn's id. Kept per key across attaches, so turn ids do
// not repeat when a session is re-opened; a key with no clock in this process (after a restart)
// starts from the transcript's last turn id (`TurnClock.from`).
export class TurnClock {
  private turn: number;
  private id: string;

  constructor(start = 0) {
    this.turn = start;
    this.id = `t${String(start)}`;
  }

  // The clock that continues a transcript whose latest turn id is `turnId` (`t<n>`); a missing or
  // foreign id starts at t0.
  static from(turnId: string | undefined): TurnClock {
    const match = turnId === undefined ? null : /^t(\d+)$/.exec(turnId);
    return new TurnClock(match === null ? 0 : Number(match[1]));
  }

  next(): string {
    this.turn += 1;
    this.id = `t${String(this.turn)}`;
    return this.id;
  }

  current(): string {
    return this.id;
  }
}

export function stampSessionEvent(body: SessionEventBody, turnId: string): SessionEventDraft {
  return { ...body, id: randomUUID(), turnId, ts: new Date().toISOString() };
}

// A transient event never reaches the log, so nothing assigns it a seq. It
// still goes on the wire as a complete `SessionEvent` — `seq: 0` is the
// marker that says "not in the log, do not advance your cursor".
export function asTransientEvent(draft: SessionEventDraft, ticketId: string): SessionEvent {
  return { ...draft, ticketId, seq: 0 };
}

// Categorises a tool by name so the client can style a read differently from
// a write and auto-expand only the steps that change something. Unknown tools
// (including every `mcp__…` in-process tool) count as 'exec': they do
// something, and the receipt should say so rather than guess otherwise.
const TOOL_CATEGORIES = new Map<string, ToolCategory>([
  ['Read', 'read'],
  ['NotebookRead', 'read'],
  ['Glob', 'search'],
  ['Grep', 'search'],
  ['WebSearch', 'search'],
  ['WebFetch', 'search'],
  ['Write', 'write'],
  ['Edit', 'write'],
  ['MultiEdit', 'write'],
  ['NotebookEdit', 'write'],
  ['Bash', 'exec'],
  ['BashOutput', 'exec'],
  ['KillShell', 'exec'],
  ['Task', 'subagent'],
  ['Agent', 'subagent'],
]);

export function toolCategoryFor(toolName: string): ToolCategory {
  return TOOL_CATEGORIES.get(toolName) ?? 'exec';
}

// Where a tool's human subject usually lives, most specific first.
const SUBJECT_KEYS = [
  'file_path',
  'path',
  'notebook_path',
  'pattern',
  'url',
  'command',
  'description',
  'prompt',
] as const;

// A one-line human label for a tool step — "Read src/auth/session.ts" rather
// than "Read". Falls back to the bare tool name when the input carries no
// obvious subject.
export function toolLabelFor(toolName: string, input: Record<string, unknown>): string {
  const fields = new Map(Object.entries(input));
  for (const key of SUBJECT_KEYS) {
    const value = fields.get(key);
    if (typeof value === 'string' && value !== '') {
      return `${toolName} ${truncate(value, 160)}`;
    }
  }
  return toolName;
}
