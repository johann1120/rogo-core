// The kinds of work item change request intake shapes into change requests
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e, "The
// kinds"). An Initiative is not one: its work is in its Epics.
//
// Kept apart from `kind.ts` so the gate's context can name the type without
// importing the kind's interface, which imports the gate's rule type.
export type IntakeKindName = 'request' | 'bug' | 'tech_debt' | 'epic';
