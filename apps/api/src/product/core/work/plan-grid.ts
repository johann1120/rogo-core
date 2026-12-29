// `parsePlanGrid` (_plans/plans-in-rogo-work-units.md, 2.1): the one reader of a plan's Rogo
// sections into a `PlanGrid` — `plan_grid_check` and `plan_file` read a plan through it, and no
// skill or caller sends a parsed grid. Pure. Everything it cannot read, or that the grid and the
// sections disagree on, is a problem with the ref or line it is about; the grid is built from what
// could be read, so `checkPlanGrid` can report the rest at once.
//
// The shape is the schema's (`@rogo/api-schemas`, `product/plan-grid.ts`): the grid table says
// which work item each phase delivers, with its area, what it depends on and the
// person's overrides; the sections hold area definitions and the work items' and phases'
// words, nested as the grid says.

import {
  PLAN_DESCRIPTION_HEADINGS,
  PLAN_DONE_WHEN_HEADING,
  PLAN_FIRST_DONE_WHEN,
  PLAN_ITEM_LINES,
  PLAN_ITEM_TEXT,
  PLAN_SETTLED_FIELDS,
  type PlanArea,
  type PlanDependency,
  type PlanGrid,
  type PlanGridHeader,
  type PlanOverride,
  type PlanPhase,
  type PlanProblem,
  type PlanWorkItem,
  planAreaSchema,
} from '@rogo/api-schemas';
import { collapseWhitespace, type Heading } from '@rogo/api-schemas/primitives';

import {
  isSeparatorRow,
  NEW_MARK,
  type PlanSection,
  type PlanText,
  readPlanText,
  sectionOf,
  tableCells,
  unstamped,
} from './plan-text.js';

export interface ParsedPlan {
  readonly grid: PlanGrid;
  // What could not be read, or disagrees between the grid and the sections: always errors.
  readonly problems: readonly PlanProblem[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORK_NUMBER = /^(?:#|[a-z]{1,2}-|)\d{1,9}$/i;
const PHASE_IN = /\bP[1-9]\d{0,2}\b/;
const ITEM_IN = /\bW[1-9]\d{0,2}\b/;
const ITEM_REF = /^W[1-9]\d{0,2}$/;
const CRITERION_ID = /^AC[1-9]\d{0,2}$/;
const ANY_REF = /^[PAW][1-9]\d{0,2}$/;
const FINDING = /^[a-z_]+$/;
const REF_AT_START = /^[PAW][1-9]\d{0,2}/;
const TITLE_SEPARATORS = new Set(['—', '–', ':', '-']);
const LABEL_LINE = /^([A-Za-z][A-Za-z ]{0,40}):(.*)$/;
const CRITERION_LINE = /^[-*]\s+\**(AC[1-9]\d{0,2})\**[.:)]?\s+(\S.*)$/;
const DEPENDENCY_SEPARATORS = [' — ', ' – ', ' - ', ': ', ':'];

const COLUMNS = ['phase', 'work item', 'functional area', 'depends on', 'override'] as const;
type Column = (typeof COLUMNS)[number];

const AREA_LABELS: ReadonlySet<string> = new Set([
  'area',
  'parent',
  'mapping',
  'new functional area',
  'purpose',
]);
const TEXT_BY_KIND = new Map(Object.entries(PLAN_ITEM_TEXT));
const LINES_BY_KIND = new Map(Object.entries(PLAN_ITEM_LINES));
const FIRST_BY_KIND = new Map(Object.entries(PLAN_FIRST_DONE_WHEN));

interface Row {
  readonly line: number;
  readonly phaseId: string;
  readonly itemRef: string;
  readonly area: string | null;
  // The area is marked ★ new: this plan's work adds it to the code map.
  readonly areaNew: boolean;
  readonly depends: PlanDependency[];
  readonly overrides: PlanOverride[];
}

interface PhaseSection {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly criteria: string[];
  readonly itemRef: string;
}

type ItemWords = Omit<PlanWorkItem, 'guidance' | 'phaseIds' | 'dependsOn'>;

interface ItemSection {
  readonly item: ItemWords;
  readonly phases: PhaseSection[];
}

class Problems {
  readonly list: PlanProblem[] = [];
  add(code: PlanProblem['code'], message: string, at?: string): void {
    this.list.push({ code, message, ...(at !== undefined && { at }) });
  }
}

const lineAt = (line: number): string => `line ${String(line)}`;
const stripTicks = (text: string): string => text.replaceAll('`', '').trim();
// A functional area as a plan writes it: its id, `★` before or after it when the plan adds it.
const areaOf = (text: string): { readonly id: string; readonly isNew: boolean } => ({
  id: stripTicks(text.replaceAll(NEW_MARK, '')),
  isNew: text.includes(NEW_MARK),
});
const textOfLines = (lines: readonly string[]): string =>
  lines
    .join('\n')
    .trim()
    .replaceAll(/\n{3,}/g, '\n\n');

// A name's value in a table keyed by words, matched without case.
function lookup(
  table: Readonly<Record<string, string>> | undefined,
  name: string,
): string | undefined {
  const lower = name.trim().toLowerCase();
  return Object.entries(table ?? {}).find(([key]) => key.toLowerCase() === lower)?.[1];
}

// ── the header ────────────────────────────────────────────────────────────────

function headerOf(plan: PlanText, problems: Problems): PlanGridHeader | null {
  if (plan.header === null) {
    problems.add(
      'no_header',
      'The plan has no `Rogo: <repository> · <product> · <project> · <env>` line before its first `##` heading.',
    );
    return null;
  }
  const parts = plan.header.text
    .replace(/^Rogo:/, '')
    .split('·')
    .map((part) => part.trim());
  const [repository, product, project, env] = parts;
  if (
    parts.length !== 4 ||
    parts.includes('') ||
    repository === undefined ||
    product === undefined ||
    project === undefined ||
    env === undefined
  ) {
    problems.add(
      'no_header',
      'The `Rogo:` line names four things, separated by `·`: the repository, the product, the project and the environment.',
      lineAt(plan.header.line),
    );
    return null;
  }
  return { repository, product, project, env };
}

// ── the grid ──────────────────────────────────────────────────────────────────

// `<target> — <why>`: the target, then what follows the first separator.
function splitDependency(entry: string): { target: string; why: string } {
  for (const separator of DEPENDENCY_SEPARATORS) {
    const at = entry.indexOf(separator);
    if (at > 0) {
      return {
        target: stripTicks(entry.slice(0, at)),
        why: entry.slice(at + separator.length).trim(),
      };
    }
  }
  return { target: stripTicks(entry), why: '' };
}

function dependenciesOf(cell: string, phaseId: string): PlanDependency[] {
  return cell
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => {
      const { target, why } = splitDependency(entry);
      return { on: ITEM_REF.test(target) ? { ref: target } : { workItem: target }, why, phaseId };
    });
}

function overrideKind(ref: string): PlanOverride['on']['kind'] {
  if (ref.startsWith('A')) return 'area';
  if (ref.startsWith('W')) return 'work_item';
  return 'phase';
}

// `[<P|A|W ref>] <finding>: <reason>`; null when it is not.
function overrideOf(entry: string, phaseId: string): PlanOverride | null {
  const colon = entry.indexOf(':');
  if (colon <= 0) return null;
  const words = entry.slice(0, colon).trim().split(/\s+/);
  const reason = entry.slice(colon + 1).trim();
  const [first, second] = words;
  if (words.length === 1 && first !== undefined && FINDING.test(first)) {
    return { on: { kind: 'phase', ref: phaseId }, finding: first, reason };
  }
  if (
    words.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    ANY_REF.test(first) &&
    FINDING.test(second)
  ) {
    return { on: { kind: overrideKind(first), ref: first }, finding: second, reason };
  }
  return null;
}

function overridesOf(cell: string, phaseId: string, line: number, problems: Problems) {
  const out: PlanOverride[] = [];
  for (const entry of cell.split(';').map((e) => e.trim())) {
    if (entry === '') continue;
    const override = overrideOf(entry, phaseId);
    if (override === null) {
      problems.add(
        'grid_row',
        `An override of ${phaseId} is written \`[<P|A|W ref>] <finding>: <reason>\`, e.g. \`fit_split: this is one deliverable\`; read: ${entry}`,
        lineAt(line),
      );
    } else out.push(override);
  }
  return out;
}

function columnsOf(cells: readonly string[]): Map<Column, number> | null {
  const named = cells.map((cell) => cell.toLowerCase());
  const index = new Map<Column, number>();
  for (const column of COLUMNS) {
    const at = named.indexOf(column);
    if (at === -1) return null;
    index.set(column, at);
  }
  return index;
}

function rowOf(
  cells: readonly string[],
  columns: Map<Column, number>,
  line: number,
  problems: Problems,
): Row | null {
  const cell = (column: Column): string => cells.at(columns.get(column) ?? -1) ?? '';
  const phaseId = PHASE_IN.exec(cell('phase'))?.[0];
  const itemRef = ITEM_IN.exec(cell('work item'))?.[0];
  if (phaseId === undefined || itemRef === undefined) {
    problems.add(
      'grid_row',
      'Each grid row names its phase (`P1`) and its work item (`W1`).',
      lineAt(line),
    );
    return null;
  }
  const area = areaOf(cell('functional area'));
  return {
    line,
    phaseId,
    itemRef,
    area: area.id === '' ? null : area.id,
    areaNew: area.id !== '' && area.isNew,
    depends: dependenciesOf(cell('depends on'), phaseId),
    overrides: overridesOf(cell('override'), phaseId, line, problems),
  };
}

function gridRowsOf(plan: PlanText, problems: Problems): Row[] {
  if (plan.grid === null) {
    problems.add('no_grid', 'The plan has no `## Rogo grid` section.');
    return [];
  }
  const rows: Row[] = [];
  let columns: Map<Column, number> | null = null;
  const lines = uncommented(plan.lines.slice(0, plan.grid.end));
  for (let index = plan.grid.start + 1; index < plan.grid.end; index += 1) {
    const cells = tableCells(lines.at(index) ?? '');
    if (cells === null || isSeparatorRow(cells)) continue;
    if (columns === null) {
      columns = columnsOf(cells);
      if (columns === null) {
        problems.add(
          'grid_columns',
          "The grid's columns are `Phase | Work item | Functional area | Depends on | Override`.",
          lineAt(index + 1),
        );
        return [];
      }
      continue;
    }
    const row = rowOf(cells, columns, index + 1, problems);
    if (row !== null) rows.push(row);
  }
  if (columns === null) problems.add('no_grid', 'The `## Rogo grid` section has no table.');
  return rows;
}

// ── the sections ──────────────────────────────────────────────────────────────

// The subsections of `section` one level down, and the lines before the first of them.
function childrenOf(plan: PlanText, section: PlanSection) {
  const level = section.heading.level + 1;
  const inside = plan.headings.filter(
    (h) => h.line - 1 > section.start && h.line - 1 < section.end && h.level === level,
  );
  const firstChild = inside[0];
  const lead = uncommented(
    unstamped(
      plan.lines.slice(
        section.start + 1,
        firstChild === undefined ? section.end : firstChild.line - 1,
      ),
    ),
  );
  const children = inside.map((h) => {
    const child = sectionOf(plan.headings, h, plan.lines.length);
    return { ...child, end: Math.min(child.end, section.end) };
  });
  return { lead, children };
}

// The lines with their HTML comments (`<!-- … -->`, one line or several) left out: a plan's notes
// to its writer, as the template has them, are not its words.
function uncommented(lines: readonly string[]): string[] {
  const kept: string[] = [];
  let open = false;
  for (const line of lines) {
    let rest = line;
    let out = '';
    while (rest !== '') {
      if (open) {
        const close = rest.indexOf('-->');
        if (close === -1) break;
        open = false;
        rest = rest.slice(close + 3);
        continue;
      }
      const start = rest.indexOf('<!--');
      if (start === -1) {
        out += rest;
        break;
      }
      out += rest.slice(0, start);
      open = true;
      rest = rest.slice(start + 4);
    }
    // A line that was only a comment reads as blank, so line numbers hold.
    kept.push(out.trim() === '' ? '' : out);
  }
  return kept;
}

const bodyOf = (plan: PlanText, section: PlanSection): string[] =>
  uncommented(unstamped(plan.lines.slice(section.start + 1, section.end)));

// `Label: value` lines at the start of a line — only the `known` labels when given — and the rest
// as text.
function labelled(
  lines: readonly string[],
  known?: ReadonlySet<string>,
): { labels: Map<string, string>; text: string[] } {
  const labels = new Map<string, string>();
  const text: string[] = [];
  for (const line of lines) {
    const match = /^\s/.test(line) ? null : LABEL_LINE.exec(line.trim());
    const label = (match?.[1] ?? '').trim();
    if (match !== null && (known === undefined || known.has(label.toLowerCase()))) {
      labels.set(label, (match[2] ?? '').trim());
    } else text.push(line);
  }
  return { labels, text };
}

function labelOf(labels: ReadonlyMap<string, string>, name: string): string | undefined {
  return [...labels].find(([key]) => key.toLowerCase() === name)?.[1];
}

// `<word> <ref> — <title>` (`Work item W1 — Export invoices`), the ★ mark left out; null when the
// heading is not one.
function headingTitle(heading: Heading, word: string): { ref: string; title: string } | null {
  const text = heading.text.replaceAll(NEW_MARK, '').trim();
  if (!text.toLowerCase().startsWith(`${word.toLowerCase()} `)) return null;
  const rest = text.slice(word.length).trim();
  const ref = REF_AT_START.exec(rest)?.[0];
  const prefix = word === 'Product area' ? 'A' : word.charAt(0).toUpperCase();
  if (ref?.startsWith(prefix) !== true) return null;
  let title = rest.slice(ref.length);
  if (title !== '' && !/^\s/.test(title)) return null;
  title = title.trim();
  if (TITLE_SEPARATORS.has(title.charAt(0))) title = title.slice(1).trim();
  return { ref, title };
}

function kindOf(word: string | undefined): string {
  return (word ?? '')
    .trim()
    .toLowerCase()
    .replaceAll(/[\s-]+/g, '_');
}

function criteriaOf(lines: readonly string[], at: string, problems: Problems) {
  const out: { id: string; text: string }[] = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    const last = out.at(-1);
    // An indented line goes on with the line above it.
    if (/^\s/.test(line) && last !== undefined) {
      last.text = `${last.text} ${line.trim()}`;
      continue;
    }
    const match = CRITERION_LINE.exec(line.trim());
    const id = match?.[1];
    if (id === undefined) {
      problems.add(
        'criterion_line',
        `Each "Done when" line of ${at} is \`- AC<n> <what must be true>\`; read: ${line.trim()}`,
        at,
      );
    } else if (out.some((c) => c.id === id)) {
      problems.add('criterion_line', `${at} names ${id} twice.`, at);
    } else out.push({ id, text: (match?.[2] ?? '').trim() });
  }
  return out;
}

function phaseOf(
  plan: PlanText,
  section: PlanSection,
  owner: { itemRef: string },
  problems: Problems,
): PhaseSection | null {
  const named = headingTitle(section.heading, 'Phase');
  if (named === null) return null;
  const lines = bodyOf(plan, section);
  const coversAt = lines.findIndex((line) => line.trim().toLowerCase().startsWith('covers:'));
  const coversLine = coversAt === -1 ? '' : (lines.at(coversAt) ?? '').trim();
  const ids = coversLine
    .slice('covers:'.length)
    .split(',')
    .map((id) => stripTicks(id))
    .filter((id) => id !== '');
  if (ids.some((id) => !CRITERION_ID.test(id))) {
    problems.add(
      'phase_section',
      `${named.ref}'s \`Covers:\` names "Done when" ids of its work item: \`AC1, AC2\`.`,
      named.ref,
    );
  }
  const body = textOfLines(lines.filter((_, i) => i !== coversAt));
  return {
    id: named.ref,
    title: named.title,
    summary: collapseWhitespace(body.split(/\n\s*\n/)[0] ?? ''),
    body,
    criteria: ids.filter((id) => CRITERION_ID.test(id)),
    ...owner,
  };
}

function allowedHeadings(kind: string): string {
  const own = Object.keys(TEXT_BY_KIND.get(kind) ?? {});
  return [PLAN_DESCRIPTION_HEADINGS[0], PLAN_DONE_WHEN_HEADING, ...own, 'Phase P<n> — <title>']
    .map((h) => `\`### ${h}\``)
    .join(', ');
}

// The kind's one-line fields from the labels before the first `###`.
function lineFieldsOf(
  at: string,
  kind: string,
  labels: ReadonlyMap<string, string>,
  problems: Problems,
): Map<string, string> {
  const fields = new Map<string, string>();
  for (const [label, value] of labels) {
    if (
      ['kind', 'existing', 'product areas', 'functional areas', 'files'].includes(
        label.toLowerCase(),
      )
    )
      continue;
    const key = lookup(LINES_BY_KIND.get(kind), label);
    if (key === undefined) {
      problems.add('item_section', `${at} has a \`${label}:\` line its kind does not take.`, at);
      continue;
    }
    fields.set(
      key,
      PLAN_SETTLED_FIELDS.has(key) ? value.toLowerCase().replaceAll(' ', '_') : value,
    );
  }
  return fields;
}

type Child =
  | { readonly is: 'description' }
  | { readonly is: 'done_when' }
  | { readonly is: 'text'; readonly key: string }
  | { readonly is: 'other' };

function childOf(heading: string, kind: string): Child {
  const lower = heading.toLowerCase();
  if (PLAN_DESCRIPTION_HEADINGS.some((h) => h.toLowerCase() === lower))
    return { is: 'description' };
  if (lower === PLAN_DONE_WHEN_HEADING.toLowerCase()) return { is: 'done_when' };
  const key = lookup(TEXT_BY_KIND.get(kind), heading);
  return key === undefined ? { is: 'other' } : { is: 'text', key };
}

interface ItemParts {
  description: string;
  criteria: { id: string; text: string }[];
  phases: PhaseSection[];
}

function itemPartsOf(
  plan: PlanText,
  children: readonly PlanSection[],
  owner: { itemRef: string; kind: string },
  fields: Map<string, string>,
  problems: Problems,
): ItemParts {
  const parts: ItemParts = { description: '', criteria: [], phases: [] };
  const at = owner.itemRef;
  for (const child of children) {
    const heading = child.heading.text.trim();
    const kindOfChild = childOf(heading, owner.kind);
    switch (kindOfChild.is) {
      case 'description': {
        parts.description = textOfLines(bodyOf(plan, child));
        break;
      }
      case 'done_when': {
        parts.criteria = criteriaOf(bodyOf(plan, child), at, problems);
        break;
      }
      case 'text': {
        fields.set(kindOfChild.key, textOfLines(bodyOf(plan, child)));
        break;
      }
      case 'other': {
        const phase = phaseOf(plan, child, owner, problems);
        if (phase === null) {
          problems.add(
            'unknown_heading',
            `${at} has a \`### ${heading}\` heading; its headings are ${allowedHeadings(owner.kind)}.`,
            at,
          );
        } else parts.phases.push(phase);
        break;
      }
    }
  }
  return parts;
}

function itemOf(plan: PlanText, section: PlanSection, problems: Problems): ItemSection | null {
  const named = headingTitle(section.heading, 'Work item');
  if (named === null) {
    problems.add(
      'item_section',
      `A work item's heading is \`## Work item W<n> — <title>\`; read: ${section.heading.text}`,
      lineAt(section.heading.line),
    );
    return null;
  }
  const at = named.ref;
  const { lead, children } = childrenOf(plan, section);
  const { labels, text } = labelled(lead);
  const kind = kindOf(labels.get('Kind'));
  if (!labels.has('Kind')) problems.add('item_section', `${at} has no \`Kind:\` line.`, at);
  if (text.some((line) => line.trim() !== '')) {
    problems.add(
      'item_section',
      `${at}'s words go under its \`###\` headings: ${allowedHeadings(kind)}.`,
      at,
    );
  }
  const fields = lineFieldsOf(at, kind, labels, problems);
  const parts = itemPartsOf(plan, children, { itemRef: at, kind }, fields, problems);
  if (parts.description === '') {
    problems.add('item_section', `${at} has no \`### What's needed\`.`, at);
  }
  const areas = (labelOf(labels, 'functional areas') ?? '')
    .split(',')
    .map((area) => areaOf(area))
    .filter((area) => area.id !== '');
  return {
    item: {
      ref: at,
      existing: existingOf(labels, at, problems),
      productAreaRefs: productRefsOf(labels, at, problems),
      kind,
      title: named.title,
      description: parts.description,
      acceptanceCriteria: parts.criteria,
      functionalAreas: areas.map((a) => a.id),
      newFunctionalAreas: areas.filter((a) => a.isNew).map((a) => a.id),
      fields: Object.fromEntries(fields),
      attachmentIds: filesOf(labels, at, problems),
    },
    phases: parts.phases,
  };
}

function existingOf(
  labels: ReadonlyMap<string, string>,
  at: string,
  problems: Problems,
): string | null {
  const value = labelOf(labels, 'existing');
  if (value === undefined) return null;
  const named = stripTicks(value);
  if (UUID.test(named) || WORK_NUMBER.test(named)) return named;
  problems.add(
    'item_section',
    `${at} Existing: names one work item by its number (\`RQ-17\`, \`17\`) or id.`,
    at,
  );
  return null;
}

function filesOf(labels: ReadonlyMap<string, string>, at: string, problems: Problems): string[] {
  const value = labelOf(labels, 'files');
  if (value === undefined || value.toLowerCase() === 'none') return [];
  const ids = value
    .split(',')
    .map((id) => stripTicks(id).toLowerCase())
    .filter((id) => id !== '');
  if (ids.length === 0 || ids.some((id) => !UUID.test(id)))
    problems.add(
      'item_section',
      `${at} Files: names uploaded files by their ids, separated by commas (\`file_upload\` gives each id).`,
      at,
    );
  return [...new Set(ids.filter((id) => UUID.test(id)))];
}

function productRefsOf(
  labels: ReadonlyMap<string, string>,
  at: string,
  problems: Problems,
): string[] {
  const value = labelOf(labels, 'product areas');
  if (value === undefined) {
    problems.add('item_section', `${at} needs a Product areas: line (A refs, UUIDs, or none).`, at);
    return [];
  }
  if (value.toLowerCase() === 'none') return [];
  const refs = value
    .split(',')
    .map((value) => stripTicks(value))
    .filter((ref) => ref !== '');
  if (refs.length === 0 || refs.some((ref) => !/^A[1-9]\d{0,2}$/.test(ref) && !UUID.test(ref)))
    problems.add('item_section', `${at} Product areas: names A refs or existing area UUIDs.`, at);
  return [...new Set(refs)];
}

const alignmentParts = (text: string) => text.split('·').map((value) => stripTicks(value));

function alignmentOf(labels: ReadonlyMap<string, string>, at: string, problems: Problems) {
  const mapping = labelOf(labels, 'mapping');
  const proposed = labelOf(labels, 'new functional area');
  if (mapping !== undefined && alignmentParts(mapping).length !== 2)
    problems.add(
      'area_section',
      `${at} Mapping: names one repository UUID and one functional-area id separated by ·.`,
      at,
    );
  if (proposed !== undefined && alignmentParts(proposed).length > 2)
    problems.add(
      'area_section',
      `${at} New functional area: names one repository UUID and an optional id separated by ·.`,
      at,
    );
  return {
    ...(mapping === undefined
      ? {}
      : {
          mapping: {
            repositoryId: alignmentParts(mapping)[0] ?? '',
            functionalAreaId: alignmentParts(mapping)[1] ?? '',
          },
        }),
    ...(proposed === undefined
      ? {}
      : {
          newFunctionalArea: {
            repositoryId: alignmentParts(proposed)[0] ?? '',
            ...(alignmentParts(proposed)[1]
              ? { functionalAreaId: alignmentParts(proposed)[1] }
              : {}),
            purpose: labelOf(labels, 'purpose') ?? '',
          },
        }),
  };
}

function productAreaOf(plan: PlanText, section: PlanSection, problems: Problems): PlanArea | null {
  const named = headingTitle(section.heading, 'Product area');
  if (named === null) {
    problems.add(
      'area_section',
      'A product area heading is ## Product area A<n> — <title>.',
      lineAt(section.heading.line),
    );
    return null;
  }
  const { labels, text } = labelled(bodyOf(plan, section), AREA_LABELS);
  const identity = labelOf(labels, 'area');
  const parent = labelOf(labels, 'parent');
  if (identity === undefined || (identity.toLowerCase() !== 'new' && !UUID.test(identity)))
    problems.add(
      'area_section',
      `${named.ref} needs Area: new or an existing area UUID.`,
      named.ref,
    );
  if (parent === undefined)
    problems.add('area_section', `${named.ref} needs Parent: none, an A ref or a UUID.`, named.ref);
  const area = {
    ref: named.ref,
    title: named.title,
    areaId: identity !== undefined && UUID.test(identity) ? identity.toLowerCase() : null,
    parentRef: parent?.toLowerCase() === 'none' || parent === undefined ? null : stripTicks(parent),
    description: textOfLines(text) || null,
    ...alignmentOf(labels, named.ref, problems),
  };
  const parsed = planAreaSchema.safeParse(area);
  if (!parsed.success) {
    for (const issue of parsed.error.issues)
      problems.add(
        'area_section',
        `${named.ref} ${issue.path.join('.')}: ${issue.message}`,
        named.ref,
      );
    return null;
  }
  if (area.mapping !== undefined && area.newFunctionalArea !== undefined)
    problems.add(
      'area_alignment',
      `${named.ref} selects both an existing and a new functional area.`,
      named.ref,
    );
  return parsed.data;
}

// ── the grid and the sections together ───────────────────────────────────────

// Its phases' steps in the grid's order, each under its title and the `DW` lines it delivers.
function guidanceOf(item: ItemWords, phases: readonly PhaseSection[]): string {
  const first = FIRST_BY_KIND.get(item.kind);
  const offset =
    first !== undefined && (new Map(Object.entries(item.fields)).get(first) ?? '').trim() !== ''
      ? 1
      : 0;
  const dw = (id: string): string => {
    const at = item.acceptanceCriteria.findIndex((c) => c.id === id);
    return at === -1 ? id : `DW${String(at + 1 + offset)}`;
  };
  return phases
    .map((phase) => {
      const lines = phase.criteria.map((id) => dw(id)).join(', ');
      const delivers = phase.criteria.length === 0 ? '' : ` — delivers ${lines}`;
      const head = `**${phase.id} — ${phase.title}**${delivers}`;
      return phase.body === '' ? head : `${head}\n\n${phase.body}`;
    })
    .join('\n\n');
}

interface Sections {
  readonly items: ReadonlyMap<string, ItemSection>;
  readonly phases: ReadonlyMap<string, PhaseSection>;
}

function sectionsOf(items: readonly ItemSection[], problems: Problems): Sections {
  const phases = items.flatMap((item) => item.phases);
  duplicates(
    items.map((item) => item.item.ref),
    'item_section',
    problems,
  );
  duplicates(
    phases.map((phase) => phase.id),
    'phase_section',
    problems,
  );
  return {
    items: new Map(items.map((item) => [item.item.ref, item])),
    phases: new Map(phases.map((phase) => [phase.id, phase])),
  };
}

function duplicates(refs: readonly string[], code: PlanProblem['code'], problems: Problems): void {
  const seen = new Set<string>();
  for (const ref of refs) {
    if (seen.has(ref)) problems.add(code, `${ref} has two sections.`, ref);
    seen.add(ref);
  }
}

// Each row against the sections it names.
function rowAgainstSections(row: Row, sections: Sections, problems: Problems): void {
  const item = sections.items.get(row.itemRef);
  const phase = sections.phases.get(row.phaseId);
  if (item === undefined) {
    problems.add(
      'missing_section',
      `The grid names ${row.itemRef}, which has no \`## Work item ${row.itemRef} — …\` section.`,
      row.itemRef,
    );
  }
  if (phase === undefined) {
    problems.add(
      'missing_section',
      `The grid names ${row.phaseId}, which has no \`### Phase ${row.phaseId} — …\` section.`,
      row.phaseId,
    );
  } else if (phase.itemRef !== row.itemRef) {
    problems.add(
      'misplaced',
      `The grid puts ${row.phaseId} in ${row.itemRef}; its section is under ${phase.itemRef}.`,
      row.phaseId,
    );
  }
}

// Each section the grid leaves out.
function sectionsAgainstRows(rows: readonly Row[], sections: Sections, problems: Problems): void {
  const phases = new Set(rows.map((r) => r.phaseId));
  const items = new Set(rows.map((r) => r.itemRef));
  for (const id of sections.phases.keys()) {
    if (!phases.has(id))
      problems.add('not_in_grid', `${id} has a section but no row in the grid.`, id);
  }
  for (const ref of sections.items.keys()) {
    if (!items.has(ref)) problems.add('not_in_grid', `${ref} has no phase in the grid.`, ref);
  }
}

function phasesOf(rows: readonly Row[], sections: Sections): PlanPhase[] {
  return rows.map((row) => {
    const section = sections.phases.get(row.phaseId);
    return {
      id: row.phaseId,
      title: section?.title ?? '',
      summary: section?.summary ?? '',
      body: section?.body ?? '',
      criteria: section?.criteria ?? [],
      area: row.area,
      workItemRef: row.itemRef,
    };
  });
}

function workItemsOf(rows: readonly Row[], sections: Sections): PlanWorkItem[] {
  return [...sections.items.values()].map(({ item }) => {
    const own = rows.filter((row) => row.itemRef === item.ref);
    const phaseIds = [...new Set(own.map((row) => row.phaseId))];
    const phases = phaseIds
      .map((id) => sections.phases.get(id))
      .filter((p): p is PhaseSection => p?.itemRef === item.ref);
    const areas = [...item.functionalAreas];
    const added = new Set(item.newFunctionalAreas);
    for (const row of own) {
      if (row.area === null) continue;
      if (!areas.includes(row.area)) areas.push(row.area);
      if (row.areaNew) added.add(row.area);
    }
    return {
      ...item,
      functionalAreas: areas,
      newFunctionalAreas: areas.filter((a) => added.has(a)),
      guidance: guidanceOf(item, phases),
      phaseIds,
      dependsOn: own.flatMap((row) => row.depends),
    };
  });
}

export function parsePlanGrid(planText: string): ParsedPlan {
  const plan = readPlanText(planText);
  const problems = new Problems();
  const header = headerOf(plan, problems);
  const rows = gridRowsOf(plan, problems);
  if (plan.format !== '2')
    problems.add(
      'unsupported_format',
      'Use Rogo format: 2. Legacy feature-owned plans are history and cannot be filed by this build.',
    );
  const areas = plan.areas
    .map((section) => productAreaOf(plan, section, problems))
    .filter((area) => area !== null);
  duplicates(
    areas.map((area) => area.ref),
    'area_section',
    problems,
  );
  const items = plan.workItems
    .map((section) => itemOf(plan, section, problems))
    .filter((item) => item !== null);
  const sections = sectionsOf(items, problems);
  for (const row of rows) rowAgainstSections(row, sections, problems);
  sectionsAgainstRows(rows, sections, problems);
  return {
    grid: {
      formatVersion: 2,
      header,
      plan: { title: (plan.title ?? '').replace(/^Plan:/i, '').trim() },
      areas,
      workItems: workItemsOf(rows, sections),
      phases: phasesOf(rows, sections),
      overrides: rows.flatMap((row) => row.overrides),
    },
    problems: problems.list,
  };
}
