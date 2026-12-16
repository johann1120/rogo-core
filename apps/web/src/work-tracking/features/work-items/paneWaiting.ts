// The suggestions a new work item waits on (CR-13): Create stays disabled while any field of the
// kind's form still has an Assist suggestion nobody accepted or dismissed, the footer says how many,
// and its note jumps to the topmost one's Accept. Pure, but for the jump, which reads and moves the
// form's own DOM region and nothing else.

import type { WorkItemKind } from '@rogo/api-schemas';

import { paneDescriptor } from './paneAssist';

// The marker AssistedField puts on Accept (and its "Replace yours"), with the field's key.
const ACCEPT = '[data-assist-accept]';
// Room left above the field once it is scrolled to.
const MARGIN = 16;

// The pending fields the kind's form declares, in their order. A proposal for a field the form does
// not render could never be decided, so it never holds Create back.
export function waitingFields(
  pendingFields: readonly string[],
  kind: WorkItemKind,
): readonly string[] {
  const declared = new Set(paneDescriptor(kind).fields.map((field) => field.key));
  return pendingFields.filter((field) => declared.has(field));
}

// The footer's note: "1 suggestion to accept or dismiss", "2 suggestions to accept or dismiss".
export function waitingNote(count: number): string {
  return `${String(count)} ${count === 1 ? 'suggestion' : 'suggestions'} to accept or dismiss`;
}

// Where `root` must scroll to for `field` (and its Accept) to be in view, clamped to its range.
function scrollTopFor(root: HTMLElement, field: HTMLElement, accept: HTMLElement): number {
  const base = root.getBoundingClientRect().top - root.scrollTop;
  const fieldTop = field.getBoundingClientRect().top - base;
  const acceptBottom = accept.getBoundingClientRect().bottom - base;
  let top = fieldTop - MARGIN;
  // A tall suggested value: keep Accept, under it, inside the region.
  if (acceptBottom - top > root.clientHeight) top = acceptBottom + MARGIN - root.clientHeight;
  const most = Math.max(0, root.scrollHeight - root.clientHeight);
  return Math.min(Math.max(0, top), most);
}

// The first Accept in `root`, in document order (form order, never proposal order), whose field is
// still waiting: scroll `root` alone to it and focus it. False, and nothing moved, when none is left.
// It never clicks: jumping decides nothing.
export function jumpToFirstWaiting(root: HTMLElement, waiting: readonly string[]): boolean {
  const wanted = new Set(waiting);
  const accept = [...root.querySelectorAll<HTMLElement>(ACCEPT)].find(
    (control) => control.isConnected && wanted.has(control.dataset['assistAccept'] ?? ''),
  );
  if (accept === undefined) return false;
  const field = accept.closest<HTMLElement>('[data-slot="assisted-field"]') ?? accept;
  root.scrollTo({ top: scrollTopFor(root, field, accept) });
  accept.focus({ preventScroll: true });
  return true;
}
