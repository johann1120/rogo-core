// The pane's draft (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 2): one object holding every kind's fields as the form edits them, so
// switching the kind of a new work item keeps what still fits. The pane holds
// it in one piece of state and updates it immutably; "dirty" and what is sent
// are computed from it, never stored beside it.

import type {
  CancelReason,
  RequestType,
  Severity,
  TechDebtCategory,
  WorkItem,
  WorkItemFunctionalArea,
  WorkItemKind,
  WorkItemProblem,
  WorkItemStatus,
} from '@rogo/api-schemas';

export interface WorkItemDraft {
  kind: WorkItemKind;
  clientId: string;
  customerId: string;
  title: string;
  description: string;
  // "Done when", one criterion per line.
  acceptanceCriteria: string;
  // The proposed approach (_plans/plans-in-rogo-work-units.md, 1.6): a Request's, a Bug's or Tech
  // debt's; blank when not its kind or not written.
  guidance: string;
  status: WorkItemStatus;
  cancelReason: CancelReason | null;
  duplicateOfId: string | null;
  reporter: string;
  projectIds: string[];
  // In order; the first is the primary.
  functionalAreas: WorkItemFunctionalArea[];
  // An Epic's.
  initiativeId: string | null;
  // Each kind's own; blank when not its kind or not written.
  successMeasure: string;
  outOfScope: string;
  requestType: RequestType | '';
  why: string;
  severity: Severity;
  expected: string;
  steps: string;
  environment: string;
  evidence: string;
  cost: string;
  proposedFix: string;
  foundIn: string;
  category: TechDebtCategory | '';
  // Its attached files (_plans/target-chat-and-attachments.md, 2.4), in the order attached; null
  // when the work item was read without them, and then not sent, so a save keeps what it has.
  attachmentIds: string[] | null;
}

// Which own fields each kind sends. The shared ones every kind sends.
const OWN_FIELDS: Record<WorkItemKind, readonly (keyof WorkItemDraft)[]> = {
  initiative: ['successMeasure'],
  epic: ['initiativeId', 'outOfScope'],
  request: ['requestType', 'why', 'guidance'],
  bug: ['severity', 'expected', 'steps', 'environment', 'evidence', 'proposedFix', 'guidance'],
  tech_debt: ['cost', 'proposedFix', 'foundIn', 'category', 'guidance'],
};

export function takesProjects(kind: WorkItemKind): 'none' | 'one' | 'many' {
  if (kind === 'initiative') return 'none';
  return kind === 'epic' ? 'many' : 'one';
}

// The projects a kind keeps of these: none, the first, or all.
function keptProjects(projectIds: readonly string[], takes: 'none' | 'one' | 'many'): string[] {
  if (takes === 'none') return [];
  return takes === 'one' ? projectIds.slice(0, 1) : [...projectIds];
}

export interface DraftDefaults {
  clientId: string;
  customerId: string;
  // The signed-in user.
  reporter: string;
  // The project of the customer's latest work item.
  projectIds: readonly string[];
  // From "Add epic" on an Initiative.
  initiativeId?: string | null;
}

export function emptyDraft(kind: WorkItemKind, defaults: DraftDefaults): WorkItemDraft {
  const projects = takesProjects(kind);
  return {
    kind,
    clientId: defaults.clientId,
    customerId: defaults.customerId,
    title: '',
    description: '',
    acceptanceCriteria: '',
    guidance: '',
    status: 'todo',
    cancelReason: null,
    duplicateOfId: null,
    reporter: defaults.reporter,
    projectIds: keptProjects(defaults.projectIds, projects),
    functionalAreas: [],
    initiativeId: kind === 'epic' ? (defaults.initiativeId ?? null) : null,
    successMeasure: '',
    outOfScope: '',
    requestType: '',
    why: '',
    severity: 'medium',
    expected: '',
    steps: '',
    environment: '',
    evidence: '',
    cost: '',
    proposedFix: '',
    foundIn: '',
    category: '',
    attachmentIds: [],
  };
}

// The draft of a stored work item: its own fields filled, the others blank.
export function draftOf(item: WorkItem): WorkItemDraft {
  const blank = emptyDraft(item.kind, {
    clientId: item.clientId,
    customerId: item.customerId,
    reporter: item.reporter ?? '',
    projectIds: item.projectIds,
  });
  const own: Partial<WorkItemDraft> = {};
  const record = item as unknown as Record<string, unknown>;
  for (const key of OWN_FIELDS[item.kind]) {
    // eslint-disable-next-line security/detect-object-injection -- keys from the fixed table above
    const value = record[key];
    // eslint-disable-next-line security/detect-object-injection -- the same fixed keys
    (own as Record<string, unknown>)[key] = value ?? (key === 'initiativeId' ? null : '');
  }
  return {
    ...blank,
    ...own,
    title: item.title,
    description: item.description,
    acceptanceCriteria: item.acceptanceCriteria ?? '',
    status: item.status,
    cancelReason: item.cancelReason,
    duplicateOfId: item.duplicateOfId,
    reporter: item.reporter ?? '',
    projectIds: [...item.projectIds],
    functionalAreas: item.functionalAreas.map((area) => ({ ...area })),
    attachmentIds: item.attachmentIds === undefined ? null : [...item.attachmentIds],
  };
}

// A new work item's kind switched: the title, the description, "Done when",
// the projects (the first one when the kind takes one) and the functional
// areas that still fit — those of a repository of the projects kept — stay.
export function switchKind(
  draft: WorkItemDraft,
  kind: WorkItemKind,
  repositoriesOf: (projectIds: readonly string[]) => ReadonlySet<string>,
): WorkItemDraft {
  const projects = takesProjects(kind);
  const projectIds = keptProjects(draft.projectIds, projects);
  const repositories = repositoriesOf(projectIds);
  return {
    ...draft,
    kind,
    projectIds,
    functionalAreas: draft.functionalAreas.filter((area) => repositories.has(area.repositoryId)),
    initiativeId: kind === 'epic' ? draft.initiativeId : null,
    // Can't reproduce is a Bug's reason only.
    ...(draft.cancelReason === 'cannot_reproduce' &&
      kind !== 'bug' && { status: 'todo' as const, cancelReason: null }),
  };
}

const blankToNull = (value: string): string | null => (value.trim() === '' ? null : value);

// What the form sends: the shared fields and the kind's own, blanks as null.
// The api's schema is the judge; the web runs it before it sends.
export function inputOf(draft: WorkItemDraft): Record<string, unknown> {
  const own: Record<string, unknown> = {};
  for (const key of OWN_FIELDS[draft.kind]) {
    // eslint-disable-next-line security/detect-object-injection -- keys from the fixed table above
    const value = draft[key];
    // eslint-disable-next-line security/detect-object-injection -- the same fixed keys
    own[key] =
      typeof value === 'string' && key !== 'expected' && key !== 'cost'
        ? blankToNull(value)
        : value;
  }
  // The proposed approach is sent only when written: its absence clears it as `null` would, and a
  // work item without one sends what it always did.
  if (own['guidance'] === null) delete own['guidance'];
  return {
    kind: draft.kind,
    clientId: draft.clientId,
    customerId: draft.customerId,
    title: draft.title,
    description: draft.description,
    ...(draft.kind !== 'initiative' && {
      acceptanceCriteria: blankToNull(draft.acceptanceCriteria),
    }),
    status: draft.status,
    cancelReason: draft.status === 'canceled' ? draft.cancelReason : null,
    duplicateOfId:
      draft.status === 'canceled' && draft.cancelReason === 'duplicate'
        ? draft.duplicateOfId
        : null,
    reporter: blankToNull(draft.reporter),
    projectIds: draft.projectIds,
    functionalAreas: draft.functionalAreas,
    ...own,
    ...(draft.attachmentIds !== null && { attachmentIds: draft.attachmentIds }),
  };
}

// Whether the draft says anything its base does not: what would be sent differs.
export function isDirty(draft: WorkItemDraft, base: WorkItemDraft): boolean {
  return JSON.stringify(inputOf(draft)) !== JSON.stringify(inputOf(base));
}

// A 422's problems by field, the first message of each; `functionalAreas.1`
// counts as `functionalAreas`.
export function problemsByField(problems: readonly WorkItemProblem[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const problem of problems) {
    const field = problem.field.split('.')[0] ?? problem.field;
    if (!out.has(field)) out.set(field, problem.message);
  }
  return out;
}
