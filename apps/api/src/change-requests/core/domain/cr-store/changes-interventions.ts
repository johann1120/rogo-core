// The changes of a running step's interventions (_plans/one-cr-store.md, 7.1): the step-in request
// and the notes a person leaves for a step's slot (`doc.interventions`), which Redis kept under
// `rogo:run:step-in:*` and `rogo:run:notes:*`. `changes.ts` lists them in the closed `CrChange`
// union; `apply-interventions.ts` holds their rules.
//
//   interventionRequested   the slot's request, replacing any before it (its notes kept)
//   interventionWithdrawn   the slot's request removed, whoever left it (its notes kept)
//   interventionRetired     the slot's request and notes removed, only while the request is still
//                           the named step-in's
//   runNoteLeft             a note for the slot's run, after the ones before it
//   runNotesTaken           the run's watch took these notes: each is taken once
//   interventionsCleared    a redo, a correction or a cancel clears these slots, each only as it
//                           was read: a request or a list of notes that changed since is kept

import { crViewRunNoteSchema, crViewRunRequestSchema } from '@rogo/api-schemas';
import { z } from 'zod';

const stepKey = z.string().min(1);
const id = z.string().min(1);

const interventionRequested = z.strictObject({
  kind: z.literal('interventionRequested'),
  stepKey,
  request: crViewRunRequestSchema,
});
const interventionWithdrawn = z.strictObject({
  kind: z.literal('interventionWithdrawn'),
  stepKey,
});
const interventionRetired = z.strictObject({
  kind: z.literal('interventionRetired'),
  stepKey,
  stepInId: id,
});
const runNoteLeft = z.strictObject({
  kind: z.literal('runNoteLeft'),
  stepKey,
  note: crViewRunNoteSchema,
});
const runNotesTaken = z.strictObject({
  kind: z.literal('runNotesTaken'),
  stepKey,
  noteIds: z.array(id).min(1),
});
const interventionsCleared = z.strictObject({
  kind: z.literal('interventionsCleared'),
  slots: z
    .array(
      z.strictObject({
        stepKey,
        // The request as it was read (null: none was there); cleared only while it still is.
        request: crViewRunRequestSchema.nullable(),
        // The notes as they were read, by id; cleared only while the list is still exactly these.
        noteIds: z.array(id),
      }),
    )
    .min(1),
});

// Spread at the end of `crChangeSchema`'s variants.
export const INTERVENTION_CHANGES = [
  interventionRequested,
  interventionWithdrawn,
  interventionRetired,
  runNoteLeft,
  runNotesTaken,
  interventionsCleared,
] as const;

export type InterventionChange = z.infer<(typeof INTERVENTION_CHANGES)[number]>;
