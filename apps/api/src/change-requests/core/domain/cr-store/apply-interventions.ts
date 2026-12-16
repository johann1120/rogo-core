// The rules of a running step's interventions (_plans/one-cr-store.md, 7.1), one per change of
// `changes-interventions.ts`, listed in `apply.ts`'s `RULES`. What Redis held with a compare-and-set
// is held here by the rule, on the document the caller decided on:
//
//   - a retirement removes a request only while it is still the named step-in's, so a delayed
//     retirement never removes a newer request or its notes (the Lua `RETIRE_STEP_IN`);
//   - a clear removes a request, or a list of notes, only as it was read: one that changed since
//     (a new request, a note added) is kept (the Lua `CLEAR_STAMPED_RESOURCE`);
//   - a note is taken once: taking notes no longer there is refused, so two watches racing never
//     both deliver one.
//
// A slot with neither a request nor a note left is dropped from the document.

import type { CrView, CrViewIntervention, CrViewRunRequest } from '@rogo/api-schemas';

import type { CrChange } from './changes.js';
import type { InterventionChange } from './changes-interventions.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';

type Change<K extends InterventionChange['kind']> = Extract<CrChange, { kind: K }>;

function slotsOf(doc: CrDocument): CrViewIntervention[] {
  return doc.view.interventions ?? [];
}

// The slots with `next` in place of the slot (null drops it, as an empty one is dropped).
function withSlot(
  doc: CrDocument,
  stepKey: string,
  next: (slot: CrViewIntervention) => CrViewIntervention | null,
): CrDocument {
  const slots = slotsOf(doc);
  const slot = slots.find((one) => one.stepKey === stepKey) ?? {
    stepKey,
    request: null,
    notes: [],
  };
  const changed = next(slot);
  const kept = changed === null || isEmpty(changed) ? null : changed;
  const others = slots.filter((one) => one.stepKey !== stepKey);
  const interventions: CrView['interventions'] = kept === null ? others : [...others, kept];
  return { view: { ...doc.view, interventions }, generation: doc.generation };
}

function isEmpty(slot: CrViewIntervention): boolean {
  return slot.request === null && slot.notes.length === 0;
}

export function sameRequest(a: CrViewRunRequest | null, b: CrViewRunRequest | null): boolean {
  if (a === null || b === null) return a === b;
  return a.stepInId === b.stepInId && a.by === b.by && a.byName === b.byName && a.at === b.at;
}

function interventionRequested(
  doc: CrDocument,
  change: Change<'interventionRequested'>,
): CrDocument {
  return withSlot(doc, change.stepKey, (slot) => ({ ...slot, request: change.request }));
}

function interventionWithdrawn(
  doc: CrDocument,
  change: Change<'interventionWithdrawn'>,
): CrDocument {
  return withSlot(doc, change.stepKey, (slot) => ({ ...slot, request: null }));
}

function interventionRetired(doc: CrDocument, change: Change<'interventionRetired'>): CrDocument {
  const slot = slotsOf(doc).find((one) => one.stepKey === change.stepKey);
  if (slot?.request?.stepInId !== change.stepInId) {
    throw new CrChangeRefusedError(
      change.kind,
      `slot ${change.stepKey} holds no request of step-in ${change.stepInId}`,
    );
  }
  return withSlot(doc, change.stepKey, () => null);
}

function runNoteLeft(doc: CrDocument, change: Change<'runNoteLeft'>): CrDocument {
  if (slotsOf(doc).some((slot) => slot.notes.some((note) => note.id === change.note.id))) {
    throw new CrChangeRefusedError(change.kind, `note ${change.note.id} exists`);
  }
  return withSlot(doc, change.stepKey, (slot) => ({
    ...slot,
    notes: [...slot.notes, change.note],
  }));
}

function runNotesTaken(doc: CrDocument, change: Change<'runNotesTaken'>): CrDocument {
  const slot = slotsOf(doc).find((one) => one.stepKey === change.stepKey);
  const held = new Set((slot?.notes ?? []).map((note) => note.id));
  const gone = change.noteIds.filter((noteId) => !held.has(noteId));
  if (gone.length > 0) {
    throw new CrChangeRefusedError(change.kind, `notes already taken: ${gone.join(', ')}`);
  }
  const taken = new Set(change.noteIds);
  return withSlot(doc, change.stepKey, (one) => ({
    ...one,
    notes: one.notes.filter((note) => !taken.has(note.id)),
  }));
}

function interventionsCleared(doc: CrDocument, change: Change<'interventionsCleared'>): CrDocument {
  let next = doc;
  for (const read of change.slots) {
    next = withSlot(next, read.stepKey, (slot) => {
      const noteIds = slot.notes.map((note) => note.id);
      const notesUnchanged =
        noteIds.length === read.noteIds.length &&
        noteIds.every((noteId, index) => noteId === read.noteIds.at(index));
      return {
        ...slot,
        request: sameRequest(slot.request, read.request) ? null : slot.request,
        notes: notesUnchanged ? [] : slot.notes,
      };
    });
  }
  return next;
}

type InterventionRules = {
  readonly [K in InterventionChange['kind']]: (
    doc: CrDocument,
    change: Extract<CrChange, { kind: K }>,
  ) => CrDocument;
};

export const INTERVENTION_RULES: InterventionRules = {
  interventionRequested,
  interventionWithdrawn,
  interventionRetired,
  runNoteLeft,
  runNotesTaken,
  interventionsCleared,
};
