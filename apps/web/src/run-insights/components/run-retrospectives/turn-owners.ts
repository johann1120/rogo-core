// Whose answer each piece of a run conversation's text is (_plans/mvp-rework/03-move-chats-onto-base.md,
// 4.2): a pure fold of the conversation's transcript. The server says, as a purpose event
// `turn.owner { analysisId | null }`, whose answer the turn starting now is — at the open (the
// opening turn, owned by none), at a re-open, and after each turn end that leaves a next question.
// The agent's text after a `turn.owner X` and before that turn's end belongs to X only; the opening
// turn's to none. Text that arrives before its turn's owner is said (the owner event can land a
// moment after the turn began) waits for it; an owner said after the turn's last text, before its
// end, is the next turn's (the end and the next owner can land in either order). It is in the
// transcript, so a reload folds it back.
//
// It replaces "every text since the question was asked", which put the first answer under the
// second follow-up too.

import type { SessionEvent } from '@rogo/api-schemas';

export const TURN_OWNER_EVENT = 'turn.owner';

const TURN_ENDS = new Set(['idle', 'ended', 'error']);

interface Piece {
  owner: string | null | undefined;
  text: string;
}

type OwnerEvent = Extract<SessionEvent, { kind: 'purpose.event' }>;
type TextEvent = Extract<SessionEvent, { kind: 'agent.text' | 'agent.text.delta' }>;

// The owner a `turn.owner` names; undefined for any other purpose event.
function ownerOf(event: OwnerEvent): string | null | undefined {
  if (event.name !== TURN_OWNER_EVENT) return undefined;
  const id = (event.payload as { analysisId?: unknown } | null)?.analysisId;
  if (id === null) return null;
  return typeof id === 'string' ? id : undefined;
}

class TurnOwners {
  // undefined: no turn in progress, or one whose owner is not said yet.
  private owner: string | null | undefined;
  // The owner was said after the turn's last text: it is the next turn's, and outlives this end.
  private saidForNext = false;
  private readonly pieces = new Map<string, Piece>();
  private readonly waiting: Piece[] = [];

  said(owner: string | null): void {
    this.owner = owner;
    this.saidForNext = true;
    for (const piece of this.waiting.splice(0)) piece.owner = owner;
  }

  turnEnded(): void {
    if (!this.saidForNext) this.owner = undefined;
    this.saidForNext = false;
  }

  wrote(event: TextEvent): void {
    this.saidForNext = false;
    let piece = this.pieces.get(event.refId);
    if (piece === undefined) {
      piece = { owner: this.owner, text: '' };
      this.pieces.set(event.refId, piece);
      if (this.owner === undefined) this.waiting.push(piece);
    }
    piece.text = event.kind === 'agent.text' ? event.text : piece.text + event.delta;
  }

  answers(): ReadonlyMap<string | null, string> {
    const answers = new Map<string | null, string[]>();
    for (const piece of this.pieces.values()) {
      if (piece.owner === undefined || piece.text === '') continue;
      answers.set(piece.owner, [...(answers.get(piece.owner) ?? []), piece.text]);
    }
    return new Map([...answers].map(([key, texts]) => [key, texts.join('\n\n')]));
  }
}

// The text each owner's turns wrote, in order; `null` is the opening turn's.
export function answersByOwner(
  events: readonly SessionEvent[],
): ReadonlyMap<string | null, string> {
  const fold = new TurnOwners();
  for (const event of events) {
    switch (event.kind) {
      case 'purpose.event': {
        const owner = ownerOf(event);
        if (owner !== undefined) fold.said(owner);
        break;
      }
      case 'session.status': {
        if (TURN_ENDS.has(event.status)) fold.turnEnded();
        break;
      }
      case 'agent.text':
      case 'agent.text.delta': {
        fold.wrote(event);
        break;
      }
      default: {
        break;
      }
    }
  }
  return fold.answers();
}
