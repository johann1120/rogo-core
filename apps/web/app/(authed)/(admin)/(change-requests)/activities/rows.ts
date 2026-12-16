import type {
  Activity,
  ActivityStage,
  Agent,
  AssignmentLevel,
  EffectiveAssignment,
  EffectiveAssignmentRow,
  ScopeLevel,
} from '@rogo/api-schemas';

import { runLine } from '@/agent-execution/lib/agents';
import { sourceLabel } from '@/shared/lib/status';

// Row-building, filtering and grouping for the Activities page. Every value
// the page shows is materialised here, so what filtering and grouping act on
// is exactly what is on screen.
//
// One line per activity, with one exception, and it is why the Level column
// exists: an activity with an assignment KEYED ON AN ASSURANCE LEVEL runs a
// different agent depending on what the design triage resolved, and one line
// can only state one of those. `solution_architect` is the live case —
// headless on dsh at L1/L2, a person in their own editor at L3 — and a page
// that showed only the every-level row said `headless / dsh` about a request
// that was about to open a Claude session. So a keyed level gets its OWN
// line, and the Level cell says which answer each line is.

export interface ActivityRow {
  // Unique per LINE, not per activity: an activity with keyed levels has
  // several. React keys, and the "which editor is open" state, both key on
  // this rather than on `activityType`.
  key: string;
  activityType: string;
  displayName: string;
  stage: ActivityStage | null;
  sortOrder: number;
  row: EffectiveAssignmentRow;
  // The assignment THIS line is about — the every-level winner on a base
  // line, the level-keyed winner on a level line.
  effective: EffectiveAssignment | null;
  // Which assurance level this line states the answer for. null = every
  // level (or: no level has been told yet, and no keyed row changes it).
  level: AssignmentLevel | null;
  // The Level cell's words — 'any', or 'L3'. At CR scope the triage has
  // already resolved a level, so the single line reads `L3` rather than
  // `any`: it is that level's answer, not a general one.
  levelLabel: string;
  // True on a level-keyed line, which belongs to the activity on the line
  // above it: it repeats none of the activity's own cells and is drawn as a
  // continuation of that row, not as a row of its own.
  isVariant: boolean;
  // Whether the activity can run as a panel (`activitySchema.panelCapable`,
  // _plans/review-panels.md) — what the editor's "Single agent | Panel" choice
  // is offered on. False for an activity the page has no definition for.
  panelCapable: boolean;
  // The consolidator on a panel line (the run cells describe it), else the
  // one agent that works the step.
  agent: Agent | null;
  // A panel's seats — members in order, then the consolidator — or null when
  // one agent works the step.
  panel: PanelView | null;
  // The run line's cells, plus the source badge's words — derived once so
  // sorting and filtering never re-compute them per comparison.
  harness: string | null;
  sessionKind: string | null;
  model: string;
  effort: string | null;
  source: string;
  // Lowercased concatenation of every visible value, for the filter box.
  haystack: string;
}

export type SortKey =
  | 'pipeline'
  | 'activity'
  | 'type'
  | 'stage'
  | 'harness'
  | 'session'
  | 'model'
  | 'effort'
  | 'assurance'
  | 'source';

export interface Sort {
  key: SortKey;
  dir: 'asc' | 'desc';
}

export const DEFAULT_SORT: Sort = { key: 'pipeline', dir: 'asc' };

const STAGE_ORDER: readonly ActivityStage[] = [
  'intake',
  'design',
  'planning',
  'implementation',
  'close',
];

export const STAGE_LABEL: Record<ActivityStage, string> = {
  intake: 'Intake',
  design: 'Design',
  planning: 'Planning',
  implementation: 'Implementation',
  close: 'Close',
};

export function stageLabel(stage: ActivityStage | null): string {
  // eslint-disable-next-line security/detect-object-injection -- stage is a closed ActivityStage union
  return stage ? STAGE_LABEL[stage] : '';
}

// The words in the assurance-level cell. `every level` rather than a blank:
// the base line makes a positive claim — this agent runs the step whatever
// the triage resolves — and a blank would read as "unknown". It is also the
// phrase the assignment row itself is described by (`assuranceLevel: null` =
// the every-level row), so the page and the code say the same thing.
export const EVERY_LEVEL_LABEL = 'every level';

export function levelLabel(level: AssignmentLevel | null): string {
  return level === null ? EVERY_LEVEL_LABEL : `L${String(level)}`;
}

// WHY this line runs instead of the one above it.
//
// A chip reading `L3` is a fact with no reason attached, and the reason is the
// whole question an operator arrives with: the page said `headless / dsh` and
// the request opened a Claude session, and nothing on screen closed that gap.
// So the rule that picks the level is on the line, in the words of the rule
// itself — the conditions in `deriveAssuranceLevel` (design triage), not a
// paraphrase of the level's number.
const LEVEL_REASON: Record<AssignmentLevel, string> = {
  1: 'when the change moves no contract, opens no one-way door and migrates no data',
  2: 'when the change is ordinary — the floor every unlabelled change lands on',
  3: 'when the change opens a one-way door, migrates data, or lands in an area that demands full rigor',
};

export function levelReason(level: AssignmentLevel | null): string {
  if (level === null) return '';
  // eslint-disable-next-line security/detect-object-injection -- level is a closed 1|2|3 union
  return LEVEL_REASON[level];
}

export function buildRows(
  rows: readonly EffectiveAssignmentRow[],
  activities: readonly Activity[],
  agents: readonly Agent[],
  scope: ScopeLevel,
): ActivityRow[] {
  const activityByType = new Map(activities.map((a) => [a.activityType, a]));

  return rows.flatMap((row) => {
    const activity = activityByType.get(row.activityType);
    // The base line. At CR scope the triage has already told a level and
    // `effective` IS that level's answer, so the line says so — `toldAssurance
    // Level` is the API's word for "there was only ever one answer here".
    const base = buildRow(row, activity, agents, scope, {
      effective: row.effective,
      level: row.toldAssuranceLevel,
      keySuffix: '',
    });
    // One more line per level that resolves somewhere else. The API lists
    // only the levels whose winner is a DIFFERENT row, so a step with no
    // keyed assignment anywhere stays exactly one line.
    return [
      base,
      ...row.levels.map((variant) =>
        buildRow(row, activity, agents, scope, {
          effective: variant.effective,
          level: variant.level,
          keySuffix: `@L${String(variant.level)}`,
        }),
      ),
    ];
  });
}

function buildRow(
  row: EffectiveAssignmentRow,
  activity: Activity | undefined,
  agents: readonly Agent[],
  scope: ScopeLevel,
  line: {
    effective: EffectiveAssignment | null;
    level: AssignmentLevel | null;
    keySuffix: string;
  },
): ActivityRow {
  const displayName = activity?.displayName ?? row.activityType.replaceAll('_', ' ');
  const agentId = line.effective?.agentId ?? null;
  const agent = agents.find((a) => a.id === agentId) ?? null;
  const run = runLine(agentId ? agent : null);
  const source = line.effective ? sourceLabel(line.effective.from, scope) : '';
  const label = levelLabel(line.level);
  const panel = panelLabel(line.effective, agents);

  return {
    key: `${row.activityType}${line.keySuffix}`,
    activityType: row.activityType,
    displayName,
    stage: row.stage,
    sortOrder: activity?.sortOrder ?? Number.MAX_SAFE_INTEGER,
    row,
    effective: line.effective,
    level: line.level,
    levelLabel: label,
    isVariant: line.keySuffix !== '',
    panelCapable: activity?.panelCapable ?? false,
    agent,
    panel,
    harness: run.harness,
    sessionKind: run.sessionKind,
    model: agentId ? run.model : '',
    effort: run.effort,
    source,
    haystack: [
      displayName,
      row.activityType,
      stageLabel(row.stage),
      label,
      run.harness ?? '',
      run.sessionKind ?? '',
      agentId ? run.model : '',
      run.effort ?? '',
      source,
      panel === null ? '' : panelWords(panel),
    ]
      .join(' ')
      .toLowerCase(),
  };
}

// One seat of a panel: the short words a reader scans (model · effort) and the
// agent's own computed name, as the editor's pickers show it.
export interface PanelSeat {
  label: string;
  name: string;
}

export interface PanelView {
  members: readonly PanelSeat[];
  consolidator: PanelSeat;
}

const UNKNOWN_SEAT: PanelSeat = { label: 'unknown agent', name: 'unknown agent' };

// A row with two or more members is a panel, and its `agentId` is the
// consolidator (`effectiveAssignmentSchema`). An id the page has no agent for
// (deleted since) says so rather than vanishing from the line.
export function panelLabel(
  effective: EffectiveAssignment | null,
  agents: readonly Agent[],
): PanelView | null {
  if (!effective || effective.panelMemberIds.length < 2) return null;
  const seatOf = (id: string | null): PanelSeat => {
    const agent = agents.find((a) => a.id === id);
    if (agent === undefined) return UNKNOWN_SEAT;
    const run = runLine(agent);
    return {
      label: run.effort === null ? run.model : `${run.model} · ${run.effort}`,
      name: agent.name,
    };
  };
  return {
    members: effective.panelMemberIds.map((id) => seatOf(id)),
    consolidator: seatOf(effective.agentId),
  };
}

// The panel as one line of plain words, for the filter: `panel: A + B → C`, by name.
export function panelWords(panel: PanelView): string {
  const members = panel.members.map((seat) => seat.name).join(' + ');
  return `panel: ${members} → ${panel.consolidator.name}`;
}

// Every whitespace-separated term must appear somewhere in the line, so
// "design dsh" narrows instead of widening. Groups with nothing left simply
// stop being rendered — there is no "0 activities" husk to read past.
// The activities nobody works at the bottom of the chain. At global scope
// the chain IS global, so an empty `effective` on a base line means no
// global row — exactly what the `assignments.global` readiness check counts,
// and what makes the system `down`
// (`_plans/system-processing-status.md` Phase 2).
export function unassignedCount(lines: readonly ActivityRow[]): number {
  return lines.filter((line) => !line.isVariant && line.effective === null).length;
}

export function filterRows(rows: readonly ActivityRow[], query: string): ActivityRow[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...rows];
  return rows.filter((row) => terms.every((term) => row.haystack.includes(term)));
}

// Pipeline order, intake to close — the default.
export function pipelineOrder(rows: readonly ActivityRow[]): ActivityRow[] {
  return rows.toSorted(comparePipeline);
}

// Sorting moves ACTIVITIES, never lines.
//
// An activity with a level-keyed assignment has more than one line, and those
// lines are one thing on screen — the step, and the exception to it. Sorting
// them as loose rows would put an architect's L3 line six rows away from the
// architect, which is exactly what makes a level look like an unrelated
// activity. So the sort orders each activity by its FIRST line, and its other
// lines follow it wherever it lands.
export function sortRows(rows: readonly ActivityRow[], sort: Sort): ActivityRow[] {
  const byActivity = new Map<string, ActivityRow[]>();
  for (const row of pipelineOrder(rows)) {
    const lines = byActivity.get(row.activityType);
    if (lines) lines.push(row);
    else byActivity.set(row.activityType, [row]);
  }
  const factor = sort.dir === 'asc' ? 1 : -1;
  const ordered = [...byActivity.values()].toSorted((left, right) => {
    const a = left[0];
    const b = right[0];
    if (!a || !b) return 0;
    // Blank cells sink in BOTH directions, so this comparison happens BEFORE
    // the direction factor and is never flipped by it: an absence is never
    // the most interesting line on screen.
    const blank = sort.key === 'pipeline' ? 0 : compareBlank(a, b, sort.key);
    if (blank !== 0) return blank;
    const primary = sort.key === 'pipeline' ? comparePipeline(a, b) : compareColumn(a, b, sort.key);
    // Ties always fall back to pipeline order ASCENDING — a stable, meaningful
    // secondary that keeps "all the dsh steps" reading in pipeline order.
    return primary === 0 ? comparePipeline(a, b) : primary * factor;
  });
  return ordered.flat();
}

function compareBlank(a: ActivityRow, b: ActivityRow, key: Exclude<SortKey, 'pipeline'>): number {
  const left = columnValue(a, key) === '';
  const right = columnValue(b, key) === '';
  if (left === right) return 0;
  return left ? 1 : -1;
}

function compareColumn(a: ActivityRow, b: ActivityRow, key: Exclude<SortKey, 'pipeline'>): number {
  // Stage sorts by pipeline position, never by the alphabet — "Close" before
  // "Design" would be a lie about the order the work happens in.
  if (key === 'stage') return stageIndex(a.stage) - stageIndex(b.stage);
  // Level sorts by the number, so `any` leads and L1 < L2 < L3 — the alphabet
  // would read L1, L2, L3, any.
  if (key === 'assurance') return (a.level ?? 0) - (b.level ?? 0);
  return columnValue(a, key).localeCompare(columnValue(b, key));
}

// The exact string the cell shows — what both the blank test and the
// alphabetical comparison read, so sorting can never disagree with the screen.
function columnValue(row: ActivityRow, key: Exclude<SortKey, 'pipeline'>): string {
  switch (key) {
    case 'activity': {
      return row.displayName;
    }
    case 'type': {
      return row.activityType;
    }
    case 'stage': {
      return stageLabel(row.stage);
    }
    case 'assurance': {
      return row.levelLabel;
    }
    case 'harness': {
      return row.harness ?? '';
    }
    case 'session': {
      return row.sessionKind ?? '';
    }
    case 'model': {
      return row.model;
    }
    case 'effort': {
      return row.effort ?? '';
    }
    case 'source': {
      return row.source;
    }
  }
}

function comparePipeline(a: ActivityRow, b: ActivityRow): number {
  const stageDiff = stageIndex(a.stage) - stageIndex(b.stage);
  if (stageDiff !== 0) return stageDiff;
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  const typeDiff = a.activityType.localeCompare(b.activityType);
  if (typeDiff !== 0) return typeDiff;
  // One activity's lines stay together and in level order, base first — the
  // every-level answer is the one to read first, and the keyed ones are the
  // exceptions to it.
  return (a.level ?? 0) - (b.level ?? 0);
}

function stageIndex(stage: ActivityStage | null): number {
  if (stage === null) return STAGE_ORDER.length;
  const index = STAGE_ORDER.indexOf(stage);
  return index === -1 ? STAGE_ORDER.length : index;
}
