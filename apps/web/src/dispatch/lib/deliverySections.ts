// Delivery's list sections (_plans/delivery-list-and-cr-monitor.md, 2.2): the one owner of which
// section a row belongs to, for each grouping. The list, its keyboard order and its counts read it;
// nothing else derives a section.
//
// - Status: the delivery group (`deliveryGroupOf`, the badge's owner) — Needs you, Running, Up next,
//   Done; draft work items sit under Up next, and the step-in slot under Needs you.
// - Area: a change request's first declared functional area (else its first designed one), named
//   from the code maps; work with none — intakes, ready work items — under "No area". Sections
//   in the order of their oldest row.
// - Work item: the work item a row belongs to, named by its number and title; a ready work item
//   under its own; none under "No work item". Sections in the order of their oldest row.
// - Project: a change request's repository's project, else its work item's first project; a draft
//   work item under its first project; none under "No project". Sections by name.
// - In Area and Work item, draft work items go under "No work item", finished work under Done.
//
// Done is a section in every grouping, and always last: it is the one switch for finished work
// (its rows come from the history read, made only while it is unfolded). The rows keep the order
// they are handed in (the held natural order); sections never reorder their rows.

import {
  type DeliveryGroupBy,
  deliveryGroupOf,
  firstFunctionalArea,
  type InFlightHistoryItem,
  type InFlightItem,
  type InFlightView,
  type ProductWorkSummary,
  type RepositoryFunctionalAreas,
} from '@rogo/api-schemas';

export type DeliveryItem = InFlightItem | InFlightHistoryItem;

export type SectionRow =
  | { readonly kind: 'item'; readonly item: DeliveryItem }
  | { readonly kind: 'draft'; readonly draft: ProductWorkSummary };

export interface DeliverySection {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly SectionRow[];
  /** The step-in slot is drawn at the top of this section. */
  readonly stepIns: boolean;
  /** Draft work items (and their Load more) are in this section. */
  readonly drafts: boolean;
}

export const DONE_SECTION = 'done';
export const NO_AREA = 'no-area';
export const NO_WORK_ITEM = 'no-work-item';
export const NO_PROJECT = 'no-project';

const STATUS_SECTIONS = [
  { key: 'needs_you', label: 'Needs you' },
  { key: 'running', label: 'Running' },
  { key: 'up_next', label: 'Up next' },
] as const;

export interface SectionInput {
  readonly items: readonly DeliveryItem[];
  readonly drafts: readonly ProductWorkSummary[];
  readonly groupBy: DeliveryGroupBy;
  readonly view: Pick<InFlightView, 'workItems'> &
    Partial<Pick<InFlightView, 'repositories' | 'projects'>>;
  readonly functionalAreas: readonly RepositoryFunctionalAreas[];
}

function finished(item: DeliveryItem): boolean {
  return deliveryGroupOf(item) === 'done';
}

// When a row entered the line (a ready work item: when it became ready); unknown sorts last.
function startedMs(item: DeliveryItem): number {
  let at: string | null = null;
  if ('enteredAt' in item) at = item.enteredAt;
  else if ('since' in item) at = item.since;
  const ms = at === null ? Number.NaN : Date.parse(at);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

function areaName(
  repositoryId: string,
  areaId: string,
  trees: readonly RepositoryFunctionalAreas[],
): string {
  const tree = trees.find((candidate) => candidate.repositoryId === repositoryId);
  return tree?.areas.find((area) => area.id === areaId)?.name ?? areaId;
}

/** A row's area — its first declared area, else its first designed one — or null when it has none. */
export function areaOf(
  item: DeliveryItem,
  trees: readonly RepositoryFunctionalAreas[],
): { key: string; label: string } | null {
  if (item.type !== 'change_request' || !('areas' in item)) return null;
  const areaId = firstFunctionalArea(item.areas);
  if (areaId === undefined) return null;
  return {
    key: `${item.repositoryId}:${areaId}`,
    label: areaName(item.repositoryId, areaId, trees),
  };
}

function workItemOf(
  item: DeliveryItem,
  view: Pick<InFlightView, 'workItems'>,
): { key: string; label: string } | null {
  if (item.workItemId === null) return null;
  const header = view.workItems[item.workItemId];
  if (header !== undefined) {
    return { key: item.workItemId, label: `${header.displayNumber} ${header.title}` };
  }
  if (item.type === 'work_item_ready') {
    return { key: item.workItemId, label: `${item.displayNumber} ${item.title}` };
  }
  return null;
}

function projectOf(
  item: DeliveryItem,
  view: SectionInput['view'],
): { key: string; label: string } | null {
  const projectId =
    item.type === 'change_request'
      ? view.repositories?.[item.repositoryId]?.projectId
      : view.workItems[item.workItemId]?.projectIds[0];
  if (projectId === undefined) return null;
  return {
    key: projectId,
    label: new Map(Object.entries(view.projects ?? {})).get(projectId)?.name ?? projectId,
  };
}

function byProject(input: SectionInput): DeliverySection[] {
  const named = new Map<string, { label: string; rows: SectionRow[]; oldest: number }>();
  const unnamed: SectionRow[] = [];
  const add = (section: { key: string; label: string }, row: SectionRow, at: number): void => {
    const entry = named.get(section.key) ?? {
      label: section.label,
      rows: [],
      oldest: Number.POSITIVE_INFINITY,
    };
    entry.rows.push(row);
    entry.oldest = Math.min(entry.oldest, at);
    named.set(section.key, entry);
  };
  for (const item of input.items) {
    if (finished(item)) continue;
    const section = projectOf(item, input.view);
    if (section === null) unnamed.push({ kind: 'item', item });
    else add(section, { kind: 'item', item }, startedMs(item));
  }
  for (const draft of input.drafts) {
    const project = draft.projects[0];
    if (project === undefined) unnamed.push({ kind: 'draft', draft });
    else
      add(
        { key: project.id, label: project.name },
        { kind: 'draft', draft },
        Number.POSITIVE_INFINITY,
      );
  }
  const ordered = [...named.entries()]
    .toSorted(([, a], [, b]) => a.label.localeCompare(b.label))
    .map(
      ([key, { label, rows }]): DeliverySection => ({
        key,
        label,
        rows,
        stepIns: false,
        drafts: false,
      }),
    );
  return [
    ...ordered,
    { key: NO_PROJECT, label: 'No project', rows: unnamed, stepIns: false, drafts: true },
    doneSection(input.items),
  ];
}

function doneSection(items: readonly DeliveryItem[]): DeliverySection {
  return {
    key: DONE_SECTION,
    label: 'Done',
    rows: items.filter((item) => finished(item)).map((item) => ({ kind: 'item', item })),
    stepIns: false,
    drafts: false,
  };
}

function byStatus(input: SectionInput): DeliverySection[] {
  const open = STATUS_SECTIONS.map(({ key, label }) => ({
    key,
    label,
    rows: [
      ...input.items
        .filter((item) => deliveryGroupOf(item) === key)
        .map((item): SectionRow => ({ kind: 'item', item })),
      ...(key === 'up_next'
        ? input.drafts.map((draft): SectionRow => ({ kind: 'draft', draft }))
        : []),
    ],
    stepIns: key === 'needs_you',
    drafts: key === 'up_next',
  }));
  return [...open, doneSection(input.items)];
}

function byKey(
  input: SectionInput,
  sectionOf: (item: DeliveryItem) => { key: string; label: string } | null,
  none: { key: string; label: string },
): DeliverySection[] {
  const named = new Map<string, { label: string; rows: SectionRow[]; oldest: number }>();
  const unnamed: SectionRow[] = [];
  for (const item of input.items) {
    if (finished(item)) continue;
    const section = sectionOf(item);
    if (section === null) {
      unnamed.push({ kind: 'item', item });
      continue;
    }
    const entry = named.get(section.key) ?? {
      label: section.label,
      rows: [],
      oldest: Number.POSITIVE_INFINITY,
    };
    entry.rows.push({ kind: 'item', item });
    entry.oldest = Math.min(entry.oldest, startedMs(item));
    named.set(section.key, entry);
  }
  const ordered = [...named.entries()]
    .toSorted(([, a], [, b]) => a.oldest - b.oldest || a.label.localeCompare(b.label))
    .map(
      ([key, { label, rows }]): DeliverySection => ({
        key,
        label,
        rows,
        stepIns: false,
        drafts: false,
      }),
    );
  const drafts = input.drafts.map((draft): SectionRow => ({ kind: 'draft', draft }));
  const tail: DeliverySection[] =
    none.key === NO_WORK_ITEM
      ? [{ ...none, rows: [...unnamed, ...drafts], stepIns: false, drafts: true }]
      : [
          { ...none, rows: unnamed, stepIns: false, drafts: false },
          { key: NO_WORK_ITEM, label: 'No work item', rows: drafts, stepIns: false, drafts: true },
        ];
  return [...ordered, ...tail, doneSection(input.items)];
}

/** The list's sections, in order; Done always last. Empty sections are kept: the caller hides them. */
export function deliverySections(input: SectionInput): DeliverySection[] {
  switch (input.groupBy) {
    case 'status': {
      return byStatus(input);
    }
    case 'area': {
      return byKey(input, (item) => areaOf(item, input.functionalAreas), {
        key: NO_AREA,
        label: 'No area',
      });
    }
    case 'work_item': {
      return byKey(input, (item) => workItemOf(item, input.view), {
        key: NO_WORK_ITEM,
        label: 'No work item',
      });
    }
    case 'project': {
      return byProject(input);
    }
  }
}

/** The ids j/k step through: the item rows of the sections on screen, in screen order. */
export function sectionIds(
  sections: readonly DeliverySection[],
  folded: ReadonlySet<string>,
): string[] {
  return sections
    .filter((section) => !folded.has(section.key))
    .flatMap((section) =>
      section.rows.flatMap((row) => (row.kind === 'item' ? [row.item.id] : [])),
    );
}
