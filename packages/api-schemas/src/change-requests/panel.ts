// What a panel run records on its activity record (_plans/review-panels.md 5.1, 5.2) — the one
// shape the api writes and the web reads.
//
// A panel: several agents (members) do the same step, and one consolidator merges their outputs
// into the step's one output. Each run's record carries its role under `inputData.panel`; a
// record with no `panel` key is a single agent's run, never a member. The api's own type is
// `PanelInputData` (`apps/api/src/change-requests/core/domain/activity-panel.ts`); a type-level spec pins the two
// equal (`apps/api/test/unit/change-requests/panel-input-schema.spec.ts`).

import { z } from 'zod';

import { assignmentLevelSchema } from '../agent-execution/activity-assignment.js';

// A member's run: its key on the panel (`m1`, `m2`, …, by position on the assignment row).
export const panelMemberInputSchema = z.object({
  role: z.literal('member'),
  key: z.string(),
});

// The consolidator's run: the members' keys and records it merged, and the assignment row and
// effective level the panel was bound at for this attempt.
export const panelConsolidatorInputSchema = z.object({
  role: z.literal('consolidator'),
  keys: z.array(z.string()),
  memberRecordIds: z.array(z.string()),
  assignmentId: z.string(),
  level: assignmentLevelSchema,
});

// `inputData.panel` on an activity record.
export const panelInputSchema = z.discriminatedUnion('role', [
  panelMemberInputSchema,
  panelConsolidatorInputSchema,
]);
export type PanelInput = z.infer<typeof panelInputSchema>;

export const PANEL_DISPOSITION_OUTCOMES = ['kept', 'merged', 'dropped'] as const;
export type PanelDispositionOutcome = (typeof PANEL_DISPOSITION_OUTCOMES)[number];

// What became of one member's item in the consolidated output: kept as one of the
// consolidator's items, merged into one (`into` names it), or dropped with a reason. An entry
// with no `itemId` is member-level: that member's rejection, overturned, with the reason. It
// carries no `kind` (it may say `finding`), so a disposition stored before the attestation kind
// reads as it did.
export const panelDispositionFindingEntrySchema = z.object({
  kind: z.literal('finding').optional(),
  member: z.string(),
  itemId: z.string().optional(),
  outcome: z.enum(PANEL_DISPOSITION_OUTCOMES),
  into: z.string().optional(),
  reason: z.string().optional(),
});
export type PanelDispositionFindingEntry = z.infer<typeof panelDispositionFindingEntrySchema>;

// A member's dispute of a producer's obligation that the consolidator's own attestation row
// confirmed, overruled with the reason (in-session-doer-validation 7.1). Keyed by member,
// producer (the activity type whose obligation list it is) and obligation id: two producers may
// list the same id.
export const panelDispositionAttestationEntrySchema = z.object({
  kind: z.literal('attestation'),
  member: z.string(),
  producer: z.string(),
  obligationId: z.string(),
  reason: z.string().optional(),
});
export type PanelDispositionAttestationEntry = z.infer<
  typeof panelDispositionAttestationEntrySchema
>;

export const panelDispositionEntrySchema = z.discriminatedUnion('kind', [
  panelDispositionFindingEntrySchema,
  panelDispositionAttestationEntrySchema,
]);
export type PanelDispositionEntry = z.infer<typeof panelDispositionEntrySchema>;

// `outputData.panel` on the consolidator's record.
export const panelOutputSchema = z.object({
  role: z.literal('consolidator'),
  disposition: z.array(panelDispositionEntrySchema),
});
export type PanelOutput = z.infer<typeof panelOutputSchema>;
