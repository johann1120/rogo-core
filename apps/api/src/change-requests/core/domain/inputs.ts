// Service input shapes — what the API features hand to a port. Distinct from
// the HTTP-facing zod schemas (which live in @rogo/api-schemas) so the port
// surface doesn't depend on the wire format.
//
// A BARREL, not a module. One file holding every area's input types made this
// the crossroads that every change request had to edit (rogo-own-code-map §2:
// 308 lines, 53 importers). The shapes now sit in `inputs/` beside the area
// that owns them; this file re-exports them so no importer had to change.

export type * from './inputs/agents.js';
export type * from './inputs/change-request.js';
export type * from './inputs/execution.js';
export type * from './inputs/org.js';
export type * from './inputs/placement.js';
export type * from './inputs/repository.js';
export type * from './inputs/workflow.js';
