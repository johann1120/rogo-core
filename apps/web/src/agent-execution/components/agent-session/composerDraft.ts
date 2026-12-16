// Where the composer keeps a session's unsent draft (per key, in localStorage), and the one way
// something other than the composer puts text back into it: a message the session could not take
// after the composer had already let go of it (02 S3 — a denied join keeps the text).

import { readStoredString, writeStoredString } from '@/shared/hooks/useStoredString';

const DRAFT_PREFIX = 'rogo.session.draft.';

export function composerDraftKey(sessionKey: string): string {
  return `${DRAFT_PREFIX}${sessionKey}`;
}

// Put an unsent message back in the composer, unless the person has started another one.
export function restoreComposerDraft(sessionKey: string, text: string): void {
  const key = composerDraftKey(sessionKey);
  const current = readStoredString(key);
  if (current !== null && current.trim() !== '') return;
  writeStoredString(key, text);
}
