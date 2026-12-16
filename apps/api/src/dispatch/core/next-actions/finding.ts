// The Dispatcher's findings, its Next to run and a paused change request as next-actions subjects
// (_plans/next-actions.md 6.2, 8.1): their state as the readers read them, and the pure parts. A
// finding is its own facts — what it proposes among them (`DispatchProposal`); what it offers is
// built here from those facts, and Dismiss (but on Next): a Start, a Release, a pause and Allow together are
// sent; an order, a redo, a plan's rework, a brief's or functional areas' edit and intake open the
// screen where a person does it, filled in. Next to run offers its one act on the choice it shows;
// a paused change request offers Resume. The readers and executors are
// `features/next-actions/finding-subject.ts`.

import type {
  ActionConsequence,
  DispatchPermissionAsk,
  DispatchProposal,
  NextItem,
  OutOfDate,
  Overlap,
  RedoTarget,
} from '@rogo/api-schemas';

import type { ActionCatalog, CatalogEntry } from '../../../shared/core/next-actions/ports.js';

export const FINDING_SUBJECT = 'finding';
export const NEXT_TO_RUN_SUBJECT = 'next_to_run';
export const PAUSE_SUBJECT = 'pause';

// Every kind a finding can offer, and its dismissal.
export const FINDING_KINDS = [
  'start',
  'release',
  'allow_together',
  'pause',
  'order',
  'redo',
  'rework_plan',
  'edit_brief',
  'edit_functional_areas',
  'start_intake',
  'dismiss',
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

// A finding as the report holds it.
export type Finding =
  | { readonly of: 'next'; readonly item: NextItem }
  | { readonly of: 'out_of_date'; readonly item: OutOfDate }
  | { readonly of: 'overlap'; readonly item: Overlap };

export interface FindingState {
  customerId: string;
  key: string;
  finding: Finding;
}

// What a finding proposes, from its facts, in the order its offers show: its own proposal, the
// advice or redo beside it, then Allow together with every pair it names.
export type FindingProposal =
  | DispatchProposal
  | { kind: 'allow_together'; permissions: DispatchPermissionAsk[] };

function allowOf(permissions: DispatchPermissionAsk[]): FindingProposal[] {
  return permissions.length === 0 ? [] : [{ kind: 'allow_together', permissions }];
}

function nextProposals(item: NextItem): FindingProposal[] {
  switch (item.kind) {
    case 'ready': {
      return [
        ...(item.proposes === null ? [] : [item.proposes]),
        ...allowOf(item.waitsFor.map((wait) => wait.permission)),
      ];
    }
    case 'ready_out_of_date': {
      return [item.proposes, item.advice].filter((p): p is DispatchProposal => p !== null);
    }
    case 'ready_to_build': {
      return [item.proposes, item.redo].filter((p): p is DispatchProposal => p !== null);
    }
    case 'ready_overlaps': {
      return item.proposes === null ? [] : [item.proposes];
    }
    case 'start_intake': {
      return [item.proposes];
    }
  }
}

export function proposalsOf(finding: Finding): FindingProposal[] {
  switch (finding.of) {
    case 'next': {
      return nextProposals(finding.item);
    }
    case 'out_of_date': {
      return finding.item.proposes === null ? [] : [finding.item.proposes];
    }
    case 'overlap': {
      return [
        ...(finding.item.proposes === null ? [] : [finding.item.proposes]),
        ...allowOf(finding.item.permission === null ? [] : [finding.item.permission]),
      ];
    }
  }
}

// A finding's id: `<customerId>:<finding key>` (a customer id has no colon).
export function findingIdOf(customerId: string, key: string): string {
  return `${customerId}:${key}`;
}

export function findingRefOf(id: string): { customerId: string; key: string } | null {
  const at = id.indexOf(':');
  return at <= 0 ? null : { customerId: id.slice(0, at), key: id.slice(at + 1) };
}

// What it proposes, then "Not now" — but on Next, which is never dismissed (`report.ts`).
export function findingPolicy(state: FindingState): FindingKind[] {
  const kinds: FindingKind[] = [];
  for (const proposal of proposalsOf(state.finding))
    if (!kinds.includes(proposal.kind)) kinds.push(proposal.kind);
  if (state.finding.of !== 'next') kinds.push('dismiss');
  return kinds;
}

export function proposalOf<K extends FindingProposal['kind']>(
  state: FindingState,
  kind: K,
): Extract<FindingProposal, { kind: K }> | undefined {
  return proposalsOf(state.finding).find(
    (p): p is Extract<FindingProposal, { kind: K }> => p.kind === kind,
  );
}

// The change request a proposal is on, when it names one.
export function changeRequestOfProposal(proposal: FindingProposal | undefined): string | null {
  if (proposal === undefined) return null;
  switch (proposal.kind) {
    case 'start':
    case 'release':
    case 'pause':
    case 'redo':
    case 'edit_brief':
    case 'edit_functional_areas': {
      return proposal.changeRequestId;
    }
    case 'order': {
      return proposal.laterChangeRequestId;
    }
    case 'allow_together': {
      return proposal.permissions[0]?.laterChangeRequestId ?? null;
    }
    case 'rework_plan':
    case 'start_intake': {
      return null;
    }
  }
}

const q = encodeURIComponent;

// Where a link proposal opens: the screen where a person does it, filled in. The redo answers
// `from` — the judgement, or the landed head — or carries a note; either ticks the dialog's
// "update from main" (`RedoHost`), so the redo takes main in and its basis moves past what landed.
function proposalHref(proposal: FindingProposal): string | null {
  switch (proposal.kind) {
    case 'order': {
      return `/work-items?item=${q(proposal.workItemDisplay)}&act=order&cr=${proposal.laterChangeRequestId}&after=${proposal.earlierChangeRequestId}`;
    }
    case 'redo': {
      const query = new URLSearchParams({ act: 'redo' });
      if (proposal.step !== null) query.set('step', proposal.step);
      if (proposal.from !== null) query.set('from', proposal.from);
      if (proposal.note !== null) query.set('note', proposal.note);
      return `/change-requests/${proposal.changeRequestId}?${query.toString()}`;
    }
    case 'rework_plan': {
      const from = proposal.judgementId === null ? '' : `&from=${proposal.judgementId}`;
      return `/work-items?item=${q(proposal.epicDisplay)}&act=rework${from}`;
    }
    case 'edit_brief': {
      return `/change-requests/${proposal.changeRequestId}?act=edit`;
    }
    case 'edit_functional_areas': {
      return `/change-requests/${proposal.changeRequestId}?act=functional-areas`;
    }
    case 'start_intake': {
      return `/work-items?item=${q(proposal.workItemDisplay)}&act=intake`;
    }
    case 'start':
    case 'release':
    case 'pause':
    case 'allow_together': {
      return null;
    }
  }
}

const REDO_STEP: ReadonlyMap<RedoTarget, string> = new Map([
  ['brief', 'Redo from the brief'],
  ['high_level_design', 'Redo the high-level design'],
  ['detailed_design', 'Redo the detailed design'],
  ['plan', 'Redo the release plan'],
  ['implementation', 'Redo the implementation'],
]);

// The redo names the step it opens on; with none there, the judgement's.
function redoLabel(state: FindingState): string {
  const { finding } = state;
  if (finding.of === 'out_of_date' && finding.item.kind === 'plan_moved')
    return 'Redo with the note';
  let step = proposalOf(state, 'redo')?.step ?? null;
  if (step === null && finding.of === 'out_of_date' && finding.item.kind === 'landed')
    step = finding.item.judgement.redo;
  if (step === null && finding.of === 'next' && finding.item.kind === 'ready_out_of_date')
    step = finding.item.judgement.redo;
  return (step === null ? undefined : REDO_STEP.get(step)) ?? 'Choose a step to redo';
}

// "Pause CR-43 until CR-41 lands": the one it pauses, until the other lands.
function pauseLabel(state: FindingState): string {
  const pausing = proposalOf(state, 'pause')?.changeRequestId;
  if (state.finding.of !== 'overlap' || pausing === undefined) return 'Pause it';
  const { a, b } = state.finding.item;
  const paused = [a, b].find((ref) => ref.id === pausing);
  if (paused === undefined) return 'Pause it';
  const other = paused === a ? b : a;
  return `Pause ${paused.displayNumber} until ${other.displayNumber} lands`;
}

function reworkLabel(state: FindingState): string {
  const epic = proposalOf(state, 'rework_plan')?.epicDisplay;
  return epic === undefined ? 'Rework the plan' : `Rework ${epic}’s plan`;
}

const WORDS: Record<FindingKind, { label: (state: FindingState) => string; meaning: string }> = {
  start: { label: () => 'Start', meaning: 'Starts the draft; its turn has come.' },
  release: {
    label: () => 'Release',
    meaning: 'Releases it from its stop point into implementation.',
  },
  allow_together: {
    label: () => 'Allow together',
    meaning: 'Lets the two run side by side; the overlap holds neither.',
  },
  pause: {
    label: pauseLabel,
    meaning: 'Pauses the later-started of the two that came to overlap.',
  },
  order: {
    label: () => 'Order them',
    meaning: 'Orders the later one after the earlier, on its work item.',
  },
  redo: { label: redoLabel, meaning: 'Opens the redo, filled from what landed.' },
  rework_plan: { label: reworkLabel, meaning: 'Opens the Epic’s plan to rework it.' },
  edit_brief: { label: () => 'Edit the brief', meaning: 'Opens the brief to edit it.' },
  edit_functional_areas: {
    label: () => 'Edit its functional areas',
    meaning: 'Opens its functional areas to edit them.',
  },
  start_intake: {
    label: () => 'Start intake',
    meaning: 'Opens the work item to start its intake.',
  },
  dismiss: { label: () => 'Not now', meaning: 'Hides the finding until its facts change.' },
};

const COMMANDS: ReadonlySet<FindingKind> = new Set([
  'dismiss',
  'start',
  'release',
  'allow_together',
  'pause',
]);

// A command is sent through `act`; a link opens where a person does it.
function entryOf(
  kind: FindingKind,
  words: (typeof WORDS)[FindingKind],
): CatalogEntry<FindingState> {
  const meaning = () => words.meaning;
  if (COMMANDS.has(kind)) return { mode: 'command', label: words.label, meaning };
  return {
    mode: 'navigate',
    label: words.label,
    meaning,
    href: (state) => {
      const proposal = proposalsOf(state.finding).find((p) => p.kind === kind);
      return (proposal === undefined ? null : proposalHref(proposal)) ?? '/';
    },
  };
}

export const FINDING_CATALOG: ActionCatalog<FindingState> = Object.fromEntries(
  (Object.entries(WORDS) as [FindingKind, (typeof WORDS)[FindingKind]][]).map(([kind, words]) => [
    kind,
    entryOf(kind, words),
  ]),
);

export function findingConsequence(_state: FindingState, kind: string): ActionConsequence {
  if (kind === 'pause') return { keeps: 'Keeps its work; it waits until resumed.', drops: null };
  return { keeps: 'Keeps the work as it is.', drops: null };
}

export interface NextToRunState {
  customerId: string;
  chosen: string | null;
  summary: string;
}

export const NEXT_TO_RUN_KINDS = ['run_next'] as const;
export const nextToRunPolicy = (state: NextToRunState): string[] =>
  state.chosen === null ? [] : ['run_next'];

export const NEXT_TO_RUN_CATALOG: ActionCatalog<NextToRunState> = {
  run_next: {
    mode: 'command',
    label: () => 'Run next',
    meaning: (s) => s.summary,
  },
};

export interface PauseState {
  changeRequestId: string;
}

export const PAUSE_KINDS = ['resume'] as const;
export const pausePolicy = (): string[] => ['resume'];
export const PAUSE_CATALOG: ActionCatalog<PauseState> = {
  resume: {
    mode: 'command',
    label: () => 'Resume',
    meaning: () => 'Lets it go on from its pause.',
  },
};

export const keepsAll = (): ActionConsequence => ({
  keeps: 'Keeps the work as it is.',
  drops: null,
});
