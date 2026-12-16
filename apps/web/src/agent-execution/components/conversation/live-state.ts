// One live state for every conversation (_plans/mvp-rework/02-base-conversation.md, "Live state",
// U1): what the model is doing about the person's message, in a word, the same for every harness.
//
//   received → working (tool label | writing | thinking) → replied | waiting for you | held | parked | failed
//
// Pure over the projection, the follower's silence timer (`pace`) and the socket. Which parts are
// the server's and which the web's:
//
// | Shown                    | From                                                          |
// |--------------------------|---------------------------------------------------------------|
// | Received                 | `session.status received` (the base, on every delivered message), nothing after it yet |
// | Starting the … again     | `session.status reopening` (the base, at a background re-open) |
// | a tool's label           | a running `tool.started` (the harness)                        |
// | Writing / Thinking       | `streaming` or a streaming message / `thinking`, `started`, `resumed`, or any agent event after `received` |
// | Still thinking / Not responding | the web's silence timer (`pace` slow / stalled)        |
// | Your turn                | `idle` (the harness, at its turn's end)                       |
// | Waiting for …            | `waiting_owner` + `waitingOn` (the harness; an act's card, 11)  |
// | Held                     | a message of the person's still held for an open batch (`owner.text.held`) |
// | Parked                   | `paused` (every park but a failed relay; recover)             |
// | Stopped: …               | `error`                                                       |
// | Reconnecting…            | the web's socket                                              |
//
// Claude writes `thinking` once per drain and never `streaming`, so from its second turn the
// latest status stays `received` until `idle`: any agent event after the latest `received` reads
// as working, and only `received` with nothing after it reads "Received".

import type { SessionProjection, TimelineItem } from '../agent-session/projection';

export type LiveStateKind =
  | 'none'
  | 'reconnecting'
  | 'received'
  | 'reopening'
  | 'working'
  | 'slow'
  | 'stalled'
  | 'replied'
  | 'waiting'
  | 'held'
  | 'parked'
  | 'failed'
  | 'ended';

export interface LiveState {
  readonly state: LiveStateKind;
  // The words the status line shows; empty for `none`.
  readonly label: string;
}

export type Pace = 'idle' | 'working' | 'slow' | 'stalled';

// The held rule's copy (02, "Text typed while questions are open — a normal message, held"): one
// wording for every chat, on the row, in the status line and in the composer's placeholder.
export const HELD_ROW_NOTE = 'Waits for your answers to the questions above.';
export const HELD_PLACEHOLDER = 'Questions are open: a message now waits for your answers';
const HELD_LABEL = 'Your message waits for your answers';

export interface LiveStateOptions {
  // What the agent is called: "Starting the assistant again".
  readonly roleName?: string;
}

function isOwnerTurn(item: TimelineItem): boolean {
  return item.kind === 'owner.text' || item.kind === 'owner.answer';
}

// The agent has said or done something since the person's latest message.
function agentMovedSinceOwner(items: readonly TimelineItem[]): boolean {
  const lastOwner = items.findLastIndex((item) => isOwnerTurn(item));
  return items.slice(lastOwner + 1).some((item) => item.kind !== 'system');
}

function runningToolLabel(items: readonly TimelineItem[]): string | null {
  const tool = items.findLast((item) => item.kind === 'tool' && item.state === 'running');
  return tool?.kind === 'tool' ? tool.label || tool.toolName : null;
}

function waitingLabel(projection: SessionProjection): LiveState {
  if (projection.items.some((item) => item.kind === 'owner.text' && item.held !== undefined)) {
    return { state: 'held', label: HELD_LABEL };
  }
  const waiting = projection.waitingOn.at(0);
  if (waiting?.kind === 'question') return { state: 'waiting', label: 'Waiting for your answers' };
  if (waiting?.kind === 'permission') {
    const ask = projection.items.find(
      (item) => item.kind === 'permission' && item.refId === waiting.refId,
    );
    return {
      state: 'waiting',
      label:
        ask?.kind === 'permission' ? `Asks to run ${ask.toolName}` : 'Waiting for your permission',
    };
  }
  if (waiting?.kind === 'approval') {
    const card = projection.items.find(
      (item) => item.kind === 'approval' && item.refId === waiting.refId,
    );
    return {
      state: 'waiting',
      label:
        card?.kind === 'approval'
          ? `Waits for your approval: ${card.toolSays}`
          : 'Waits for your approval',
    };
  }
  return { state: 'waiting', label: 'Waiting for you' };
}

const WORKING_STATUSES: ReadonlySet<SessionProjection['status']> = new Set([
  'started',
  'thinking',
  'resumed',
  'received',
]);

export function liveStateOf(
  projection: SessionProjection,
  pace: Pace,
  connected: boolean,
  options: LiveStateOptions = {},
): LiveState {
  const role = options.roleName ?? 'assistant';
  const { status, items } = projection;
  if (!connected) return { state: 'reconnecting', label: 'Reconnecting…' };
  if (projection.errorReason !== null) {
    return { state: 'failed', label: `Stopped: ${projection.errorReason}` };
  }
  if (projection.ended) return { state: 'ended', label: 'Finished' };
  if (status === 'paused') return { state: 'parked', label: 'Parked' };
  if (status === 'reopening') return { state: 'reopening', label: `Starting the ${role} again` };
  if (projection.waitingOn.length > 0 || status === 'waiting_owner')
    return waitingLabel(projection);
  if (status === 'idle') return { state: 'replied', label: 'Your turn' };
  if (pace === 'stalled') return { state: 'stalled', label: 'Not responding' };
  const moved = agentMovedSinceOwner(items);
  if (status === 'received' && !moved) return { state: 'received', label: 'Received' };
  const tool = runningToolLabel(items);
  if (tool !== null) return { state: 'working', label: tool };
  const writing =
    status === 'streaming' || items.some((item) => item.kind === 'agent.text' && item.streaming);
  if (writing) return { state: 'working', label: 'Writing' };
  if (pace === 'slow') return { state: 'slow', label: 'Still thinking' };
  if (WORKING_STATUSES.has(status) || pace === 'working') {
    return { state: 'working', label: 'Thinking' };
  }
  return { state: 'none', label: '' };
}
