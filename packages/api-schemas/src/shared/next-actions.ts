import { z } from 'zod';

// Next actions (_docs/features/next-actions.md): what can be done with anything that waits, and
// what each choice keeps or drops. One wire for every subject — a change request's park, a ticket,
// an ask, an intake, a work item, a Dispatcher finding, an agent approval — so every surface (the
// CR page, the Dashboard, the MCP tools) shows and acts through the same shapes.
//
// A subject type and an action kind are open strings, never an enum here: a new subject or kind
// is registered in the api (`shared/core/next-actions/registry.ts`), never added to a list.

const token = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/);

// What a caller names: a subject by its type and id.
export const subjectRefSchema = z.strictObject({
  type: token,
  id: z.string().min(1).max(256),
});
export type SubjectRef = z.infer<typeof subjectRefSchema>;

// A subject as it was read: its version is the full fence an act must match (for a park, a digest
// of the change request's captured identity), carried to the mutation boundary.
export const offeredSubjectSchema = z.strictObject({
  ...subjectRefSchema.shape,
  version: z.string().min(1).max(256),
});
export type OfferedSubject = z.infer<typeof offeredSubjectSchema>;

// What an action keeps and drops, in words a person reads before choosing. `drops` is null when
// it drops nothing; `preview` links what it would drop, in full.
export const actionConsequenceSchema = z.strictObject({
  keeps: z.string().min(1),
  drops: z.string().min(1).nullable(),
  preview: z.strictObject({ href: z.string().min(1), label: z.string().min(1) }).optional(),
});
export type ActionConsequence = z.infer<typeof actionConsequenceSchema>;

// An offer that needs input: the form registered for its kind on the web (`form`), and what that
// form starts with (`initial`) — the override reason box, the round grant, the redo target.
export const actionArgsSchema = z.strictObject({
  form: token,
  initial: z.record(z.string(), z.unknown()),
});
export type ActionArgs = z.infer<typeof actionArgsSchema>;

const offerBase = {
  subject: offeredSubjectSchema,
  kind: token,
  label: z.string().min(1),
  // What it does, in one sentence.
  meaning: z.string().min(1),
  consequence: actionConsequenceSchema,
  // The first offer that keeps work; at most one offer of a list is primary.
  primary: z.boolean(),
};

// A command is sent through `act`; a navigation offer opens a page, or the person's editor when
// `external`.
export const actionOfferSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    ...offerBase,
    mode: z.literal('command'),
    args: actionArgsSchema.optional(),
    // The question a person confirms before it is sent; absent: sent on the click.
    confirm: z.string().min(1).optional(),
  }),
  z.strictObject({
    ...offerBase,
    mode: z.literal('navigate'),
    href: z.string().min(1),
    external: z.boolean(),
  }),
]);
export type ActionOffer = z.infer<typeof actionOfferSchema>;
export type CommandOffer = Extract<ActionOffer, { mode: 'command' }>;
export type NavigateOffer = Extract<ActionOffer, { mode: 'navigate' }>;

export const actionOffersSchema = z.array(actionOfferSchema);

// `GET /api/next-actions?type=&id=`: the subject's offers, or none when it waits on nothing.
export const nextActionsViewSchema = z.strictObject({
  subject: offeredSubjectSchema.nullable(),
  offers: actionOffersSchema,
});
export type NextActionsView = z.infer<typeof nextActionsViewSchema>;

// `POST /api/next-actions/act`: one offered command, on the version it was offered on.
export const actRequestSchema = z.strictObject({
  subject: offeredSubjectSchema,
  kind: token,
  args: z.record(z.string(), z.unknown()).optional(),
  reason: z.string().min(1).max(4000).optional(),
});
export type ActRequest = z.infer<typeof actRequestSchema>;

// Why an act was refused, by code. `stale`: the subject moved since it was offered; `not_offered`:
// the kind is not offered now; `gone`: no such subject, or it waits on nothing; `caller`: the kind
// is not the caller's (a person-only action and a System); `invalid_args`: its input did not
// parse; `rule`: a subject's own guard refused; `refused_by_domain`: the operation refused.
export const actRefusalCodeSchema = z.enum([
  'stale',
  'not_offered',
  'gone',
  'caller',
  'invalid_args',
  'rule',
  'refused_by_domain',
]);
export type ActRefusalCode = z.infer<typeof actRefusalCodeSchema>;

// An act's answer. A refusal is a value, never an error, and carries the subject's current offers.
export const actResultSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('done'), says: z.string().min(1), output: z.unknown() }),
  z.strictObject({
    status: z.literal('refused'),
    code: actRefusalCodeSchema,
    reason: z.string().min(1),
    offers: actionOffersSchema,
  }),
]);
export type ActResult = z.infer<typeof actResultSchema>;
