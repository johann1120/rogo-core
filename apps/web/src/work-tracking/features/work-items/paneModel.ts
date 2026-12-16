// What the work item pane computes from its props and its draft
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2, "The work
// item pane"): the repositories of the chosen projects, the functional area
// catalog the picker offers, an Initiative's roll-up from its Epics, the
// problems of a draft by field, and the order the fields take focus in.
// No React, and pure but for `focusField`: the pane computes the rest during
// render.

import {
  type AidDraft,
  type ChoiceProduct,
  type FunctionalAreasResponse,
  type RepositoryFunctionalAreas,
  schemaIssueList,
  type WorkItem,
  type WorkItemFunctionalArea,
  type WorkItemInput,
  type WorkItemKind,
  type WorkItemListRow,
  type WorkItemProblem,
  type WorkItemStatus,
  workItemInputSchema,
} from '@rogo/api-schemas';

import { draftOf, inputOf, type WorkItemDraft } from './draft';
import { KIND_FORM, type TextFieldSpec } from './kindForm';

// ── the org: projects, repositories, functional areas ───────────────────────

/** The repositories of these projects, from the customer's choices. A removed project has none. */
export function repositoriesOfProjects(
  products: readonly ChoiceProduct[],
  projectIds: readonly string[],
): Set<string> {
  const wanted = new Set(projectIds);
  const out = new Set<string>();
  for (const product of products) {
    for (const project of product.projects) {
      if (!wanted.has(project.id)) continue;
      for (const repository of project.repositories) out.add(repository.id);
    }
  }
  return out;
}

/** The project a new work item starts on: the latest work item's, if the customer still has it. */
export function defaultProjectIds(
  allItems: readonly WorkItemListRow[],
  products: readonly ChoiceProduct[],
): string[] {
  const known = new Set(products.flatMap((product) => product.projects.map((p) => p.id)));
  for (const row of allItems) {
    const first = row.projectIds.find((id) => known.has(id));
    if (first !== undefined) return [first];
  }
  return [];
}

/**
 * What the functional area picker offers: the repositories of the chosen
 * projects, and those of the areas already chosen (a removed project's), so
 * every chip still has its name.
 */
export function areaCatalog(
  functionalAreas: FunctionalAreasResponse,
  repositoryIds: ReadonlySet<string>,
  chosen: readonly WorkItemFunctionalArea[],
): RepositoryFunctionalAreas[] {
  const wanted = new Set([...repositoryIds, ...chosen.map((area) => area.repositoryId)]);
  return functionalAreas.repositories.filter((repository) => wanted.has(repository.repositoryId));
}

export function sameArea(a: WorkItemFunctionalArea, b: WorkItemFunctionalArea): boolean {
  return a.repositoryId === b.repositoryId && a.functionalAreaId === b.functionalAreaId;
}

/**
 * The areas a change of projects takes away: those of a repository the old
 * projects had and the new ones do not. An area whose repository no known
 * project names (a project removed on the org side) is not the change's to
 * take (decision 12).
 */
export function areasLeaving(
  areas: readonly WorkItemFunctionalArea[],
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): WorkItemFunctionalArea[] {
  return areas.filter((area) => before.has(area.repositoryId) && !after.has(area.repositoryId));
}

export interface ProjectChange {
  readonly patch: Pick<WorkItemDraft, 'projectIds' | 'functionalAreas'>;
  // The areas the change took; the pane names them, with Undo.
  readonly removed: readonly WorkItemFunctionalArea[];
}

/** The draft's projects changed to these: the areas of repositories no longer chosen go. */
export function projectChange(
  draft: WorkItemDraft,
  projectIds: string[],
  repositoriesOf: (projectIds: readonly string[]) => ReadonlySet<string>,
): ProjectChange {
  const removed = areasLeaving(
    draft.functionalAreas,
    repositoriesOf(draft.projectIds),
    repositoriesOf(projectIds),
  );
  return {
    removed,
    patch: {
      projectIds,
      functionalAreas: draft.functionalAreas.filter(
        (area) => !removed.some((gone) => sameArea(gone, area)),
      ),
    },
  };
}

// ── an Initiative's roll-up ─────────────────────────────────────────────────

/** An Initiative's Epics, from the customer's rows, in their order. */
export function epicsOf(allItems: readonly WorkItemListRow[], initiativeId: string) {
  return allItems.filter((row) => row.kind === 'epic' && row.initiativeId === initiativeId);
}

export interface Rollup {
  readonly total: number;
  readonly counts: Readonly<Record<WorkItemStatus, number>>;
  readonly projectIds: readonly string[];
  readonly functionalAreas: readonly WorkItemFunctionalArea[];
}

/** What an Initiative's Epics add up to: their statuses, and their projects and areas, each once. */
export function rollupOf(epics: readonly WorkItemListRow[]): Rollup {
  const counts: Record<WorkItemStatus, number> = { todo: 0, in_progress: 0, done: 0, canceled: 0 };
  const projectIds: string[] = [];
  const functionalAreas: WorkItemFunctionalArea[] = [];
  for (const epic of epics) {
    counts[epic.status] += 1;
    for (const id of epic.projectIds) if (!projectIds.includes(id)) projectIds.push(id);
    for (const area of epic.functionalAreas) {
      if (!functionalAreas.some((known) => sameArea(known, area))) functionalAreas.push(area);
    }
  }
  return { total: epics.length, counts, projectIds, functionalAreas };
}

// ── fields, their ids and their problems ────────────────────────────────────

// Every control of the pane that a problem can be shown under, in the order
// the pane shows them: the first in error takes focus.
const FIELD_ORDER = [
  'title',
  'status',
  'initiativeId',
  'severity',
  'requestType',
  'category',
  'projectIds',
  'functionalAreas',
  'environment',
  'foundIn',
  'reporter',
  'description',
  'successMeasure',
  'expected',
  'cost',
  'acceptanceCriteria',
  'steps',
  'outOfScope',
  'why',
  'evidence',
  'proposedFix',
  'guidance',
  'attachmentIds',
] as const;

export type PaneField = (typeof FIELD_ORDER)[number];

// A problem no control owns (the client, the customer, the kind).
export const FORM = 'form';

const FIELDS: ReadonlySet<string> = new Set(FIELD_ORDER);
// The status control shows the reason it ended and the work item it duplicates.
const STATUS_FIELDS: ReadonlySet<string> = new Set(['status', 'cancelReason', 'duplicateOfId']);

function isPaneField(field: string): field is PaneField {
  return FIELDS.has(field);
}

/** The control a problem is shown under: `functionalAreas.1` is the picker's, `cancelReason` the status's. */
export function paneFieldOf(field: string): PaneField | typeof FORM {
  const top = field.split('.')[0] ?? field;
  if (STATUS_FIELDS.has(top)) return 'status';
  return isPaneField(top) ? top : FORM;
}

/** Each control's element id, under one `useId()` base. */
export function paneIds(base: string): Readonly<Record<PaneField, string>> {
  return Object.fromEntries(FIELD_ORDER.map((field) => [field, `${base}-${field}`])) as Record<
    PaneField,
    string
  >;
}

/** These problems' fields, in the order the pane shows them: the first takes focus. */
export function fieldsInOrder(problems: readonly WorkItemProblem[]): PaneField[] {
  const fields = new Set<string>(problems.map((problem) => paneFieldOf(problem.field)));
  return FIELD_ORDER.filter((field) => fields.has(field));
}

/** Messages by the control they are shown under, the first of each; `form` for the rest. */
export function messagesByField(problems: readonly WorkItemProblem[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const problem of problems) {
    const field = paneFieldOf(problem.field);
    if (!out.has(field)) out.set(field, problem.message);
  }
  return out;
}

export type Checked =
  | { readonly ok: true; readonly input: WorkItemInput }
  | { readonly ok: false; readonly problems: WorkItemProblem[] };

/** The draft against the wire schema, as the api will check it; its messages say what to do. */
export function checkDraft(draft: WorkItemDraft): Checked {
  const parsed = workItemInputSchema.safeParse(inputOf(draft));
  if (parsed.success) return { ok: true, input: parsed.data };
  return {
    ok: false,
    problems: schemaIssueList(parsed.error, { root: '' }).map(({ path, message }) => ({
      field: path,
      message,
    })),
  };
}

/**
 * The api's problems that still apply: each one while its field still holds
 * what was sent. Editing the field clears it; the next save asks again.
 */
export function problemsStillSent(
  problems: readonly WorkItemProblem[],
  sent: Readonly<Record<string, unknown>>,
  draft: WorkItemDraft,
): WorkItemProblem[] {
  const now = inputOf(draft);
  return problems.filter((problem) => {
    const key = problem.field.split('.')[0] ?? problem.field;
    // eslint-disable-next-line security/detect-object-injection -- a key the api named, read from our own two objects
    return JSON.stringify(sent[key]) === JSON.stringify(now[key]);
  });
}

// ── the text, in the kind's words ───────────────────────────────────────────

export type TextKey =
  | 'description'
  | 'successMeasure'
  | 'outOfScope'
  | 'why'
  | 'expected'
  | 'steps'
  | 'evidence'
  | 'cost'
  | 'proposedFix'
  | 'guidance';

const TEXT_KEYS: ReadonlySet<string> = new Set<TextKey>([
  'description',
  'successMeasure',
  'outOfScope',
  'why',
  'expected',
  'steps',
  'evidence',
  'cost',
  'proposedFix',
  'guidance',
]);

export function isTextKey(key: string): key is TextKey {
  return TEXT_KEYS.has(key);
}

export interface TextLayout {
  readonly description: TextFieldSpec;
  // Between the description and "Done when": the kind's required text.
  readonly before: readonly TextFieldSpec[];
  readonly doneWhen: { readonly placeholder: string } | null;
  // After "Done when": the kind's other text, always shown.
  readonly after: readonly TextFieldSpec[];
  // Behind a "+ label" button until added or filled.
  readonly folded: readonly TextFieldSpec[];
}

/**
 * The kind's text in the pane's order: the description, what the kind must
 * say (a Bug's what should happen, Tech debt's cost), "Done when", then the
 * rest (a Bug's steps). Without "Done when" every own field comes first.
 */
export function textLayout(kind: WorkItemKind): TextLayout {
  // eslint-disable-next-line security/detect-object-injection -- a WorkItemKind, the map's own keys
  const form = KIND_FORM[kind];
  const own = form.own.filter((spec) => isTextKey(spec.key));
  const required = own.filter((spec) => spec.required === true);
  const optional = own.filter((spec) => spec.required !== true);
  return {
    description: form.description,
    before: form.doneWhen === null ? own : required,
    doneWhen: form.doneWhen,
    after: form.doneWhen === null ? [] : optional,
    folded: form.folded.filter((spec) => isTextKey(spec.key)),
  };
}

/** A text field's value in the draft. */
export function textOf(draft: WorkItemDraft, key: TextKey): string {
  // eslint-disable-next-line security/detect-object-injection -- a TextKey, one of the draft's string fields
  return draft[key];
}

// ── the stored work item and the draft ──────────────────────────────────────

/** A status and why it ended, as a row changes it. */
export function statusOf(item: WorkItem) {
  return {
    status: item.status,
    cancelReason: item.cancelReason,
    duplicateOfId: item.duplicateOfId,
  };
}

/** Whether `next` differs from `prev` in its status alone, as a row's change does. */
export function onlyStatusDiffers(prev: WorkItem, next: WorkItem): boolean {
  const moved = inputOf({ ...draftOf(prev), ...statusOf(next) });
  return JSON.stringify(moved) === JSON.stringify(inputOf(draftOf(next)));
}

/** What the aids read: the draft as far as it has got. */
export function aidDraftOf(draft: WorkItemDraft, id: string | undefined): AidDraft {
  return {
    clientId: draft.clientId,
    customerId: draft.customerId,
    ...(id === undefined ? {} : { id }),
    kind: draft.kind,
    title: draft.title,
    description: draft.description,
    projectIds: draft.projectIds,
    functionalAreas: draft.functionalAreas,
  };
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}

/** Focus a control by its id; `useId()` ids need the attribute selector. False when it is not there. */
export function focusField(id: string): boolean {
  const el = document.querySelector<HTMLElement>(`[id="${id}"]`);
  if (el === null) return false;
  el.focus();
  return true;
}
