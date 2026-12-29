// The one table of per-kind rules (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 1). Every rule that differs by kind is a column here, so adding a kind
// adds a row and changes none of the shared code: the store, the routes, the
// list and `validateWorkItem` read the row, never the kind's name.
//
// The kinds themselves are written once, in `workItemKindSchema`
// (@rogo/api-schemas); `satisfies Record<WorkItemKind, …>` makes a kind with
// no row here a type error.

import type { CancelReason, WorkItemKind } from '@rogo/api-schemas';

// How many projects a kind names. An Initiative names none: the list rolls its
// projects up from its Epics (decision 2).
export type ProjectCount = 'none' | 'exactly_one' | 'one_or_more';

// How many change requests a kind has (stage 2, chunk 4d). An Initiative has
// none of its own: its Epics do. A Request, a Bug or Tech debt gets one; when
// it needs several it is made an Epic, which has as many as its plan names.
export type ChangeRequestCount = 'none' | 'one' | 'many';

// One of a kind's own fields, under the label its form gives it.
export interface KindField {
  // The work item's key.
  field: string;
  label: string;
}

// A field the form decides from a closed set, and the words for each value.
export interface SettledField extends KindField {
  words: Readonly<Record<string, string>>;
}

export interface KindRules {
  kind: WorkItemKind;
  // What the kind is called in a sentence: "an Epic", "a Tech debt item".
  noun: string;
  // The number's prefix: `B-17`. The number alone finds the work item; the
  // prefix says the kind.
  prefix: string;
  // What the shared `description` is called on this kind's form.
  descriptionLabel: string;
  // Whether it may name an Initiative. Only an Epic may, and optionally.
  hasInitiative: boolean;
  // Whether it has "Done when". Not an Initiative: its success measure is its test.
  hasAcceptanceCriteria: boolean;
  // Whether it takes a proposed approach (`guidance`, _plans/plans-in-rogo-work-units.md, 1.1):
  // a kind one change request designs. Not an Initiative or an Epic: their CRs' own work items
  // carry it.
  hasGuidance: boolean;
  projects: ProjectCount;
  // Whether it names functional areas. Not an Initiative (rolled up, as projects are).
  hasFunctionalAreas: boolean;
  // The reasons it may be canceled for.
  cancelReasons: readonly CancelReason[];
  changeRequests: ChangeRequestCount;
  // Its own text beyond the description, in the order its form shows it: what
  // a reader gets as sections, and what moves into an Epic's description when
  // it is made one.
  ownText: readonly KindField[];
  // A field that is the first "Done when" line, `DW1`: a Bug's What should
  // happen. Its fix is checked against it.
  firstDoneWhen: KindField | null;
  // What the form settled from a closed set: a Request's type, a Bug's
  // severity.
  settled: readonly SettledField[];
}

const COMMON_REASONS = ['wont_do', 'duplicate'] as const satisfies readonly CancelReason[];

const SEVERITY_WORDS = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const REQUEST_TYPE_WORDS = { feature: 'Feature', change: 'Change', chore: 'Chore' };
const CATEGORY_WORDS = {
  code: 'Code',
  design: 'Design',
  tests: 'Tests',
  dependencies: 'Dependencies',
  docs: 'Docs',
  operations: 'Operations',
  security: 'Security',
};

export const KIND_RULES = {
  initiative: {
    kind: 'initiative',
    noun: 'Initiative',
    prefix: 'I',
    descriptionLabel: 'Outcome',
    hasInitiative: false,
    hasAcceptanceCriteria: false,
    hasGuidance: false,
    projects: 'none',
    hasFunctionalAreas: false,
    cancelReasons: COMMON_REASONS,
    changeRequests: 'none',
    ownText: [{ field: 'successMeasure', label: 'Success measure' }],
    firstDoneWhen: null,
    settled: [],
  },
  epic: {
    kind: 'epic',
    noun: 'Epic',
    prefix: 'E',
    descriptionLabel: 'Goal',
    hasInitiative: true,
    hasAcceptanceCriteria: true,
    hasGuidance: false,
    projects: 'one_or_more',
    hasFunctionalAreas: true,
    cancelReasons: COMMON_REASONS,
    changeRequests: 'many',
    ownText: [{ field: 'outOfScope', label: 'Out of scope' }],
    firstDoneWhen: null,
    settled: [],
  },
  request: {
    kind: 'request',
    noun: 'Request',
    prefix: 'RQ',
    descriptionLabel: "What's needed",
    hasInitiative: false,
    hasAcceptanceCriteria: true,
    hasGuidance: true,
    projects: 'exactly_one',
    hasFunctionalAreas: true,
    cancelReasons: COMMON_REASONS,
    changeRequests: 'one',
    ownText: [{ field: 'why', label: 'Why it matters' }],
    firstDoneWhen: null,
    settled: [{ field: 'requestType', label: 'Type', words: REQUEST_TYPE_WORDS }],
  },
  bug: {
    kind: 'bug',
    noun: 'Bug',
    prefix: 'B',
    descriptionLabel: 'What happened',
    hasInitiative: false,
    hasAcceptanceCriteria: true,
    hasGuidance: true,
    projects: 'exactly_one',
    hasFunctionalAreas: true,
    cancelReasons: [...COMMON_REASONS, 'cannot_reproduce'],
    changeRequests: 'one',
    ownText: [
      { field: 'steps', label: 'Steps to reproduce' },
      { field: 'environment', label: 'Environment' },
      { field: 'evidence', label: 'Evidence' },
      { field: 'proposedFix', label: 'Proposed fix' },
    ],
    firstDoneWhen: { field: 'expected', label: 'What should happen' },
    settled: [{ field: 'severity', label: 'Severity', words: SEVERITY_WORDS }],
  },
  tech_debt: {
    kind: 'tech_debt',
    noun: 'Tech debt item',
    prefix: 'TD',
    descriptionLabel: 'What it is',
    hasInitiative: false,
    hasAcceptanceCriteria: true,
    hasGuidance: true,
    projects: 'exactly_one',
    hasFunctionalAreas: true,
    cancelReasons: COMMON_REASONS,
    changeRequests: 'one',
    ownText: [
      { field: 'cost', label: 'What it costs' },
      { field: 'proposedFix', label: 'Proposed fix' },
      { field: 'foundIn', label: 'Found in' },
    ],
    firstDoneWhen: null,
    settled: [{ field: 'category', label: 'Category', words: CATEGORY_WORDS }],
  },
} as const satisfies Record<WorkItemKind, KindRules>;

export function kindRules(kind: WorkItemKind): KindRules {
  // eslint-disable-next-line security/detect-object-injection -- `kind` is a WorkItemKind, the table's own keys
  return KIND_RULES[kind];
}

// The kind in a sentence, with its article: "a Bug", "an Initiative".
export function aKind(kind: WorkItemKind): string {
  const noun = kindRules(kind).noun;
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

// The same at the start of one: "A Bug", "An Initiative".
export function aKindAtStart(kind: WorkItemKind): string {
  const phrase = aKind(kind);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

// `E-7`: the kind's prefix and the customer's number.
export function displayNumber(kind: WorkItemKind, number: number): string {
  return `${kindRules(kind).prefix}-${String(number)}`;
}

// A number as a person types it into search: `B-17`, `b-17`, `#17` or `17`.
// The prefix is not checked against the kind — the number alone is
// unambiguous (one sequence per customer, decision 5) — but it must be one of
// the prefixes. Null when the text is not a number.
export function parseWorkItemNumber(text: string): number | null {
  const trimmed = text.trim();
  const dash = trimmed.indexOf('-');
  let digits = trimmed;
  if (trimmed.startsWith('#')) digits = trimmed.slice(1);
  else if (dash > 0) {
    const prefix = trimmed.slice(0, dash).toUpperCase();
    if (!Object.values(KIND_RULES).some((rules) => rules.prefix === prefix)) return null;
    digits = trimmed.slice(dash + 1);
  }
  if (digits.length === 0 || digits.length > 9) return null;
  for (const ch of digits) if (ch < '0' || ch > '9') return null;
  const number = Number(digits);
  return number > 0 ? number : null;
}

// The text every kind shares.
export const SHARED_TEXT_FIELDS = ['title', 'description', 'acceptanceCriteria'] as const;

// Every field a kind's work item is written with, its routing aside: the shared text, its
// proposed approach when it takes one, its own text, its first "Done when" and what its form
// settles. A proposal's draft holds exactly these; `writableFields` adds what a person's form
// also writes.
export function kindFields(kind: WorkItemKind): ReadonlySet<string> {
  const rules = kindRules(kind);
  return new Set<string>([
    ...SHARED_TEXT_FIELDS,
    ...(rules.hasGuidance ? ['guidance'] : []),
    ...rules.ownText.map((f) => f.field),
    ...(rules.firstDoneWhen === null ? [] : [rules.firstDoneWhen.field]),
    ...rules.settled.map((f) => f.field),
  ]);
}

export function writableFields(kind: WorkItemKind): ReadonlySet<string> {
  const rules = kindRules(kind);
  return new Set<string>([
    ...kindFields(kind),
    'reporter',
    'attachmentIds',
    ...(rules.hasInitiative ? ['initiativeId'] : []),
    ...(rules.hasFunctionalAreas ? ['functionalAreas'] : []),
    ...(rules.projects === 'none' ? [] : ['projectIds']),
  ]);
}
