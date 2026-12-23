// The release plan's parts (obligation-list-review-and-scoped-revision 3.2): what a revise edits,
// and what `whatChanged` reports between two plans — one vocabulary, the plan's anchors
// (`plan-review/gate.ts`: a phase by its id, a step as `<phase>.<step>`).
//
//   <phase id>          one phase without its steps (`P2`) — its title, deliverables, files,
//                       ordering, work beyond code and requirements; a replace that carries no
//                       `steps` keeps the phase's steps as they are
//   <phase>.<step>      one step of a phase (`P2.S3`)
//   summary             the plan's own top-level field, compared whole (a plan stored before 08
//                       also carries `deviations`, which no submit asks for)
//   claim <id>          one claim about what the repository has today, by its id (`claim k3`,
//                       verified-review-cycle 11.2)
//
// `order` reorders `phases` (by phase id), one phase's steps (`order` on the phase, by step id), or
// `claims` (by `claim <id>`).
// The protocol's own fields (`replies`, `weakestPoints`, `answers`, `readyCheck`, `decisions`,
// `assumptions`, `fixes`) are no part: a revise sends them as the envelope's own fields; nor are
// the answers (`documentConformance`, merged by obligation). PURE.

import type { ReviseEdit } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { ReviseApplied } from '../../review-protocol/adapter.js';
import type { PartList } from '../../review-protocol/part-list.js';
import {
  applyEach,
  applyToList,
  keyedEntryOf,
  partsHintOf,
} from '../../review-protocol/part-list.js';

import type { SubmitReleasePlanInput } from './schema.js';

// The plan's top-level fields that are parts, each compared and replaced whole.
const FIELD_PARTS = ['summary'] as const;

// What a revise sends as the envelope's own fields, never as an edit.
const OWN_FIELD = "send it as the envelope's own field";
const NOT_PARTS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    replies: OWN_FIELD,
    weakestPoints: OWN_FIELD,
    answers: OWN_FIELD,
    readyCheck: OWN_FIELD,
    decisions: OWN_FIELD,
    assumptions: OWN_FIELD,
    fixes: OWN_FIELD,
    responses: OWN_FIELD,
    responseBase: 'Rogo binds this to the checked revision base',
    documentConformance:
      "send the answer rows you change as the envelope's own `documentConformance` — the others carry over",
  }),
);

const PHASES = 'phases';
const CLAIMS = 'claims';
const CLAIM_PREFIX = 'claim ';

// ── what a plan's parts are ─────────────────────────────────────────────────

/** Every editable part of a plan, in `whatChanged`'s vocabulary: phases, their steps, fields. */
export function planPartsOf(plan: SubmitReleasePlanInput): string[] {
  return [
    ...plan.phases.flatMap((phase) => [
      phase.id,
      ...phase.steps.map((step) => stepKey(phase.id, step.id)),
    ]),
    ...FIELD_PARTS,
    ...planClaimsOf(plan).map((claim) => claim.key),
  ];
}

/** Each claim, keyed `claim <id>` (verified-review-cycle 11.2); none on a plan stored before them. */
export function planClaimsOf(plan: SubmitReleasePlanInput) {
  return (plan.claims ?? []).map((claim) => ({ key: `${CLAIM_PREFIX}${claim.id}`, claim }));
}

/** Each phase without its steps, which are parts of their own. */
export function phasesWithoutSteps(plan: SubmitReleasePlanInput) {
  return plan.phases.map(({ steps: _steps, ...phase }) => phase);
}

/** Each step, keyed `<phase>.<step>`. */
export function planStepsOf(plan: SubmitReleasePlanInput) {
  return plan.phases.flatMap((phase) =>
    phase.steps.map((step) => ({ key: stepKey(phase.id, step.id), step })),
  );
}

/** The plan's field parts, each compared whole. */
export function planFieldsOf(plan: SubmitReleasePlanInput): { field: string; value: unknown }[] {
  return FIELD_PARTS.map((field) => ({ field, value: fieldOf(plan, field) }));
}

/** One part's value in a plan, as an edit of it replaces it; undefined when it has none. */
export function planPartValue(plan: SubmitReleasePlanInput, part: string): unknown {
  const name = part.trim();
  if ((FIELD_PARTS as readonly string[]).includes(name)) return fieldOf(plan, name);
  const phase = phasesWithoutSteps(plan).find((candidate) => candidate.id === name);
  if (phase !== undefined) return phase;
  if (name.startsWith(CLAIM_PREFIX)) {
    return planClaimsOf(plan).find((entry) => entry.key === name)?.claim;
  }
  return planStepsOf(plan).find((entry) => entry.key === name)?.step;
}

function stepKey(phaseId: string, stepId: string): string {
  return `${phaseId}.${stepId}`;
}

// ── apply ───────────────────────────────────────────────────────────────────

/** The edits applied to a previous plan, in order; the first that cannot apply is the error. */
export function applyPlanEdits(
  prev: SubmitReleasePlanInput,
  edits: readonly ReviseEdit[],
): ReviseApplied {
  return applyEach(prev, edits, applyOne);
}

function applyOne(payload: Record<string, unknown>, edit: ReviseEdit): ReviseApplied {
  const part = edit.part.trim();
  const notPart = NOT_PARTS.get(part);
  if (notPart !== undefined) return { error: `\`${part}\` is not a part — ${notPart}.` };
  if ((FIELD_PARTS as readonly string[]).includes(part)) return applyField(payload, edit, part);
  // `claims` (only `order`) and `claim <id>`.
  if (part === CLAIMS || part.startsWith(CLAIM_PREFIX)) {
    return applyToList(claimList(payload), edit, part);
  }
  const phases = phaseList(payload);
  if (part === PHASES) return applyToList(phases, edit, part);
  // A phase's own part — and `order` on it reorders its steps.
  if (phases.ids.includes(part)) {
    return edit.op === 'order'
      ? applyToList(stepList(payload, part), edit, part)
      : applyToList(phases, edit, part);
  }
  // `<phase>.<step>`: a step of a phase the plan has.
  const owner = phases.ids.find((id) => part.startsWith(`${id}.`));
  if (owner !== undefined) {
    if (edit.op === 'order') {
      return { error: `reorder a phase's steps with \`order\` on the phase, \`${owner}\`.` };
    }
    return applyToList(stepList(payload, owner), edit, part);
  }
  // A phase the plan does not have yet: only an insert makes one.
  if (edit.op === 'insert') return applyToList(phases, edit, part);
  return { error: `the plan has no part \`${part}\`. ${partsHint(payload)}` };
}

// `summary`: replaced, or deleted (the schema then judges what is left).
function applyField(
  payload: Record<string, unknown>,
  edit: ReviseEdit,
  field: string,
): ReviseApplied {
  switch (edit.op) {
    case 'replace': {
      return { payload: { ...payload, [field]: edit.value } };
    }
    case 'insert': {
      return { error: `\`${field}\` is already there — replace it instead.` };
    }
    case 'delete': {
      return {
        payload: Object.fromEntries(Object.entries(payload).filter(([key]) => key !== field)),
      };
    }
    case 'order': {
      return {
        error: `\`${field}\` is not a list of parts — only \`phases\`, a phase's steps (\`order\` on the phase) and \`claims\` are reordered.`,
      };
    }
    default: {
      return edit satisfies never;
    }
  }
}

function phaseList(payload: Record<string, unknown>): PartList<Record<string, unknown>> {
  const items = recordsOf(fieldOf(payload, PHASES));
  return {
    name: PHASES,
    partPattern: '<phase id>',
    idOf: (part) => part.trim(),
    ids: items.map((phase) => stringOf(phase['id'])),
    items,
    make: (value, id, old) => {
      const made = keyedEntryOf(value, 'id', id);
      if ('error' in made) return made;
      // A replaced phase keeps its steps unless the value carries them; a new one has its own.
      const steps = made.item['steps'] ?? old?.['steps'] ?? [];
      return { item: { ...made.item, steps } };
    },
    write: (next) => ({ ...payload, [PHASES]: next }),
    hint: () => partsHint(payload),
  };
}

// The claims, by `claim <id>`: an edit's value is the whole claim, its `id` left out or the part's.
function claimList(payload: Record<string, unknown>): PartList<Record<string, unknown>> {
  const items = recordsOf(fieldOf(payload, CLAIMS));
  return {
    name: CLAIMS,
    partPattern: 'claim <id>',
    idOf: (part) => {
      const name = part.trim();
      return name.startsWith(CLAIM_PREFIX) ? name.slice(CLAIM_PREFIX.length).trim() : name;
    },
    ids: items.map((claim) => stringOf(claim['id'])),
    items,
    make: (value, id) => keyedEntryOf(value, 'id', id),
    write: (next) => ({ ...payload, [CLAIMS]: next }),
    hint: () => partsHint(payload),
  };
}

function stepList(
  payload: Record<string, unknown>,
  phaseId: string,
): PartList<Record<string, unknown>> {
  const phases = recordsOf(fieldOf(payload, PHASES));
  const at = phases.findIndex((phase) => phase['id'] === phaseId);
  const phase = phases.at(at) ?? {};
  const items = recordsOf(fieldOf(phase, 'steps'));
  const prefix = `${phaseId}.`;
  return {
    // `order` on the phase reorders its steps.
    name: phaseId,
    partPattern: `${phaseId}.<step id>`,
    idOf: (part) => {
      const name = part.trim();
      return name.startsWith(prefix) ? name.slice(prefix.length) : name;
    },
    ids: items.map((step) => stringOf(step['id'])),
    items,
    make: (value, id) => keyedEntryOf(value, 'id', id),
    write: (next) => ({ ...payload, [PHASES]: phases.with(at, { ...phase, steps: next }) }),
    hint: () => partsHint(payload),
  };
}

// The parts a payload being edited has, read structurally: an edit may have left it unparsed.
function partsHint(payload: Record<string, unknown>): string {
  const parts = recordsOf(fieldOf(payload, PHASES)).flatMap((phase) => {
    const id = stringOf(phase['id']);
    return [
      id,
      ...recordsOf(fieldOf(phase, 'steps')).map((step) => stepKey(id, stringOf(step['id']))),
    ];
  });
  const claims = recordsOf(fieldOf(payload, CLAIMS)).map(
    (claim) => `${CLAIM_PREFIX}${stringOf(claim['id'])}`,
  );
  return partsHintOf([...parts, ...FIELD_PARTS, ...claims]);
}

// A field of an object, read without indexing it by a variable key.
function fieldOf(record: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value as unknown;
}

function recordsOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((entry) => isRecord(entry)) : [];
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
