// What a redo is refused with (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a).

import type { RedoPreview } from '@rogo/api-schemas';

// The preview the person confirmed no longer matches: a record, a ticket, the head or main moved
// after they looked. Carries the preview as it is now.
export class RedoPreviewChangedError extends Error {
  constructor(readonly preview: RedoPreview) {
    super('what this redo replaces changed since the preview was read — look again, then redo');
    this.name = 'RedoPreviewChangedError';
  }
}

// Every activity of a change request whose newest redo could not be prepared: its update from
// main conflicted, or its reset could not be pushed. The change request parks with the reason;
// Redo writes a new request, which lifts it.
export class RedoNotPreparedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'RedoNotPreparedError';
  }
}
