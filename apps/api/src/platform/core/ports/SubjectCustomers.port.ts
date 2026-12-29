// Whose a tool call's subject is (_plans/mvp-rework/12-authorize-by-permissions.md, B2, "Subject
// resolvers"): the customer of the change request, work item, intake, finding, retrospective,
// analysis, repository or ticket an argument names. The guards that hold a call to one customer
// read it here — the systems middleware (`outsideCustomerOf`) for a System, and the conversation
// tool guard for a person through a model — so one lookup answers both.
//
// Core cannot reach the lookups themselves (cr-intake and the run services are fenced, a ticket's
// CR is read in agent-execution, a work item's owner in work-tracking), so each domain contributes
// its resolvers from the composition root (`wiring.ts`), keyed by the argument name they read.
// A name with no resolver throws: a tool whose subject nobody resolves is a wiring mistake, never
// "outside" or "inside" by default.
//
// Beside it, the subject facts a permission is read over (`TOOL_ACCESS`'s `SubjectPermission`):
// `intake.kind`, which decides whether approving an intake starts a CR.

import type { Place } from '../../../shared/core/domain/permission.js';
import type { SubjectFactName } from '../agent-toolsets/tool-access.js';

// The argument names a subject is resolved by. `id` is a work item (`explain_work_item`,
// `work_chain`, `similar_work`); `after` holds change request ids (`link_change_request`);
// `subject` is a next-actions subject (`next_actions`, `act`), read as `<type>:<id>`.
export const SUBJECT_ARG_NAMES = [
  'changeRequestId',
  'earlierChangeRequestId',
  'laterChangeRequestId',
  'afterId',
  'after',
  'workItemId',
  'afterWorkItemId',
  'toWorkItemId',
  'duplicateOfId',
  'id',
  'intakeId',
  'findingId',
  'retrospectiveId',
  'analysisId',
  'repositoryId',
  'ticketId',
  'stepInId',
  'workProposalId',
  'planCheckId',
  'subject',
  'conversationId',
  'attachmentId',
  'fileId',
  'attachmentIds',
  'fileIds',
  'noteId',
  'sourceNoteIds',
  'descriptionRevisionId',
  // Product argument names are subjects, never plain filters; destination names resolve too.
  'productId',
  'projectId',
  'featureId',
  'areaId',
  'toAreaId',
  'ideaId',
  'toProductId',
  'toProjectId',
  'toFeatureId',
  'toIdeaId',
] as const;
export type SubjectArgName = (typeof SUBJECT_ARG_NAMES)[number];

// The customer of one subject; null when there is none (or it is not one customer's).
export type SubjectResolver = (id: string) => Promise<Place | null>;
// A fact of one subject (`intake.kind` → `epic`); null when there is no such subject.
export type SubjectFactReader = (id: string) => Promise<string | null>;

export interface SubjectCustomers {
  placeOf(argName: string, id: string): Promise<Place | null>;
  // The customer of the subject `argName` names. Throws for a name nobody registered.
  of(argName: string, id: string): Promise<string | null>;
  // Whether a resolver is registered for the name.
  resolves(argName: string): boolean;
  // A fact of the subject; throws for a fact nobody registered.
  fact(name: SubjectFactName, id: string): Promise<string | null>;
}

const _resolvers = new Map<string, SubjectResolver>();
const _facts = new Map<SubjectFactName, SubjectFactReader>();

function isSubjectArgName(name: string): name is SubjectArgName {
  return (SUBJECT_ARG_NAMES as readonly string[]).includes(name);
}

// One domain's resolvers, from the composition root (and the integration harness); a second
// registration of a name replaces the first (a harness re-wiring). That no two domains answer for
// one name is the coverage spec's (`subject-customers.spec.ts`).
export function registerSubjectResolvers(
  resolvers: Partial<Record<SubjectArgName, SubjectResolver>>,
): void {
  for (const [name, resolver] of Object.entries(resolvers)) {
    if (isSubjectArgName(name)) _resolvers.set(name, resolver);
  }
}

export function registerSubjectFact(name: SubjectFactName, reader: SubjectFactReader): void {
  _facts.set(name, reader);
}

const subjectCustomers: SubjectCustomers = {
  async of(argName, id) {
    const owner = await subjectCustomers.placeOf(argName, id);
    return owner?.customerId ?? null;
  },
  placeOf(argName, id) {
    const resolver = _resolvers.get(argName);
    if (resolver === undefined) {
      return Promise.reject(
        new Error(`No subject resolver for ${argName} — wire it from the composition root first.`),
      );
    }
    return resolver(id);
  },
  resolves(argName) {
    return _resolvers.has(argName);
  },
  fact(name, id) {
    const reader = _facts.get(name);
    if (reader === undefined) {
      return Promise.reject(
        new Error(`No subject fact ${name} — wire it from the composition root first.`),
      );
    }
    return reader(id);
  },
};

export function getSubjectCustomers(): SubjectCustomers {
  return subjectCustomers;
}

export function resetSubjectCustomers(): void {
  _resolvers.clear();
  _facts.clear();
}
