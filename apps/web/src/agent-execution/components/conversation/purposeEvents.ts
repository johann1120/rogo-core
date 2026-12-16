// The web's purpose-event registry (_plans/mvp-rework/02-base-conversation.md, U2): the extension
// point through which a purpose's own events reach the thread. The api writes them as one generic
// `purpose.event { purpose, name, refId?, payload }`, checked against the purpose's schema before
// the append; here each purpose says how its events fold and how they render. The base thread
// knows no purpose's events — an unregistered name renders nothing.
//
// - `fold(payload, prior)` turns an event into the value its row shows. Events with the same
//   `refId` fold into one row, in order (`prior` is the value so far), so a record that changes
//   updates its row in place instead of stacking rows. Null leaves the row as it was (or adds
//   none).
// - `render(value, ctx)` draws the row in its place in the thread.
//
// Registered at module load by the purpose's own web code, before anything folds a transcript:
// the projection is memoised on its events, so a late registration shows only from the next event.
// Pure data in and out; no import from the session view, which imports this.

import type { ReactNode } from 'react';

export interface PurposeEventContext {
  // What the agent is called in this thread.
  readonly roleName: string;
}

export interface PurposeEventView<V = unknown> {
  readonly fold: (payload: unknown, prior?: V) => V | null;
  readonly render: (value: V, ctx: PurposeEventContext) => ReactNode;
}

const registry = new Map<string, PurposeEventView>();

function keyOf(purpose: string, name: string): string {
  return `${purpose}\u0000${name}`;
}

// Registers how one purpose event folds and renders; returns the call that takes it away again.
// A second registration of the same name replaces the first.
export function registerPurposeEvent<V>(
  purpose: string,
  name: string,
  view: PurposeEventView<V>,
): () => void {
  const key = keyOf(purpose, name);
  const stored = view as PurposeEventView;
  registry.set(key, stored);
  return () => {
    if (registry.get(key) === stored) registry.delete(key);
  };
}

// The view registered for a purpose's event, if any.
export function purposeEventView(purpose: string, name: string): PurposeEventView | undefined {
  return registry.get(keyOf(purpose, name));
}
