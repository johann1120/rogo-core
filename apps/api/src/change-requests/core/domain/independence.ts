// Reviewer independence (review-levels Phase 4) — how far the reviewer sits
// from the author, made machine-checkable.
//
// The research behind it: a second pass by the SAME model is worth zero
// (+0pp, 3 fixes against 3 regressions), while a different model reviewing the
// same draft is worth +18.1pp. How much of that a level demands is the admin's
// call (_plans/review-independence-setting.md): one setting per level,
// `review-and-ship.independence.l1|l2|l3`, frozen per change request.
//
//   none    — any agent, the author's own row included.
//   agent   — a different agent row, and not a seat of the author's panel.
//   family  — that, and a different model lineage.
//
// Every reader asks the policy here — the executor (the run), the assignment
// save and the `assignments.independence` status — and nothing else spells a
// level's requirement. A requirement that cannot be satisfied FAILS LOUD.
//
// Pure and free of the settings declarations: the workflow bundle reaches this
// file through `activity-panel.ts`. The settings are read in
// `independence-policy.ts`.

import type { Mode } from '../../../agent-execution/core/domain/execution-profile.js';
import type { Agent } from '../../../shared/core/domain/types.js';
import type { AssuranceLevel } from './assurance-level.js';

export type IndependenceRequirement = 'none' | 'agent' | 'family';

// What each assurance level demands, as the admin set it (`independence-policy.ts` reads it).
export type IndependencePolicy = Readonly<Record<AssuranceLevel, IndependenceRequirement>>;

// What a reviewer at `level` is held to. A panel member is held to `agent` at most: a `family`
// demand on a member would steer it off its own family onto a fallback link, and the panel-wide
// family rule is the consolidator run's (`panelIndependence`).
export function requirementAt(
  policy: IndependencePolicy,
  level: AssuranceLevel,
  seat: 'single' | 'member' | 'consolidator' = 'single',
): IndependenceRequirement {
  // eslint-disable-next-line security/detect-object-injection -- a level, 1 | 2 | 3
  const requirement = policy[level];
  return seat === 'member' && requirement === 'family' ? 'agent' : requirement;
}

// What the gate tells a validator call: the producer it reviews. Rides on the
// activity input; the executor — the only place that knows which agent row a
// step actually resolved to, and the change request's frozen policy — decides
// what that review demands. A demand recorded before the policy was a setting
// also carries the level's requirement then; it is not read.
export interface IndependenceDemand {
  producerActivityType: string;
}

export interface AgentIdentity {
  id: string;
  name: string;
  // Who the agent is (`model | human | system | null`, harness-session-modes
  // D2). Read for one question only — see `isModelBacked`.
  type: string;
  // The model lineage. Null = undeclared, which cannot satisfy `family` for
  // an agent that IS model-backed.
  family: string | null;
  // How the assignment it resolved to runs (harness-session-modes D8). A
  // `user_session` is a person working in their own editor with a model at
  // hand; the person is the independence, so it is not counted as a model
  // pass. Null for the no-model kinds.
  mode: Mode | null;
}

// The identity an independence check reads off an agent row — the one mapping every reader uses.
export function agentIdentityOf(agent: Agent): AgentIdentity {
  return {
    id: agent.id,
    name: agent.name,
    type: agent.type,
    family: agent.family,
    mode: agent.mode,
  };
}

/**
 * Whether a model produced this agent's output UNATTENDED.
 *
 * The `family` requirement exists to stop a second pass BY THE SAME MODEL
 * from being counted as an independent review. Between a model and a person —
 * or a model and the canned Null agent — there is no same-model pass to
 * prevent, and a human reviewer is about as independent as a reviewer gets.
 * Rejecting one for failing to declare a model lineage is a category error.
 *
 * `model` is the ONE type with a model behind it (harness-session-modes D2);
 * `human`, `system` and `null` run none. A `model` in a `user_session` is the
 * person's review with a model at hand (D8): the person read the design and
 * signs the verdict, so it counts as theirs, not the model's. `auto_session`
 * stays a model pass — the model drives and the person answers its questions.
 */
export function isModelBacked(agent: AgentIdentity): boolean {
  return agent.type === 'model' && agent.mode !== 'user_session';
}

/**
 * The canned no-op stand-in — `Agent.type === 'null'`, what the hermetic
 * pipeline assigns to every activity when no harness is configured.
 *
 * It authors nothing. Its "output" is a fixed payload the activity returns
 * without consulting anything, and its "review" is the same. Independence
 * asks whether the reviewer sits far enough from the AUTHOR; where there is
 * no author, the question has no content — a Null agent reviewing Null output
 * is not a second pass dressed up as a first, it is the wiring being
 * exercised with the thinking taken out.
 *
 * Deliberately narrow. `human` and `system` also run no model, but a person
 * CAN approve their own change, and that is exactly the floor `same_agent`
 * exists to hold — so they are not exempted.
 */
export function isCannedNull(agent: AgentIdentity): boolean {
  return agent.type === 'null';
}

export type IndependenceVerdict =
  // `excludeFamilies`: the families the validator must not run on — its chain
  // passed because a link of another family can (subscription-fallback D9).
  | { ok: true; excludeFamilies?: readonly string[] }
  | { ok: false; reason: 'same_agent' | 'same_family' | 'unknown_family' };

/**
 * Pure. Does this validator sit far enough from this producer?
 *
 * `producer` is null when no producer agent could be resolved — which is not
 * a pass. "We could not tell" is exactly the case where a level would
 * silently become a weaker one, so it is treated as a violation and the
 * caller says so out loud.
 */
export function checkIndependence(
  requirement: 'agent' | 'family',
  validator: AgentIdentity,
  producer: AgentIdentity | null,
  // The families of the validator's subscription fallbacks, in order
  // (subscription-fallback D9). Empty: the row alone, as it always was.
  validatorLinkFamilies: readonly (string | null)[] = [],
): IndependenceVerdict {
  if (producer === null) return { ok: false, reason: 'unknown_family' };
  // The canned Null agent is every activity's assignment in the hermetic
  // pipeline, so producer and validator are the same ROW by construction.
  // There is no author to be independent of (see `isCannedNull`) — failing it
  // here would make an all-Null run unable to clear any review gate, which is
  // a statement about the fixture, not about assurance.
  if (isCannedNull(validator) || isCannedNull(producer)) return { ok: true };
  if (validator.id === producer.id) return { ok: false, reason: 'same_agent' };
  if (requirement === 'agent') return { ok: true };
  // `family` from here: a different ROW is not enough — unless one side is
  // not model-backed, in which case a different row is already the strongest
  // independence the pair can express (see `isModelBacked`).
  if (!isModelBacked(validator) || !isModelBacked(producer)) return { ok: true };
  if (validatorLinkFamilies.length > 0) {
    return chainIndependence(validator.family, validatorLinkFamilies, producer.family);
  }
  if (validator.family === null || producer.family === null) {
    return { ok: false, reason: 'unknown_family' };
  }
  return validator.family === producer.family ? { ok: false, reason: 'same_family' } : { ok: true };
}

// A validator with a subscription chain (D9). Independence is judged between
// the ASSIGNED agents (four-subscription-pairs.md): a main of another family
// than the producer's is independent, and nothing is excluded — its fallbacks,
// of the producer's family or not, may run, so a pair whose reviewer's plan is
// down still reviews. A main of the producer's family is independent only on a
// link of another family: the producer's family is then excluded, and the run
// starts on a link that is not of it. Fails `same_family` only when every link
// is the producer's.
function chainIndependence(
  main: string | null,
  links: readonly (string | null)[],
  producer: string | null,
): IndependenceVerdict {
  if (producer === null) return { ok: false, reason: 'unknown_family' };
  if (main !== null && main !== producer) return { ok: true };
  const families = [main, ...links];
  if (families.some((family) => family !== null && family !== producer)) {
    return { ok: true, excludeFamilies: [producer] };
  }
  return families.every((family) => family === null)
    ? { ok: false, reason: 'unknown_family' }
    : { ok: false, reason: 'same_family' };
}

export function describeIndependenceFailure(
  verdict: Extract<IndependenceVerdict, { ok: false }>,
  validator: AgentIdentity,
  producer: AgentIdentity | null,
): string {
  const pair = `validator '${validator.name}' vs producer '${producer?.name ?? 'unresolved'}'`;
  switch (verdict.reason) {
    case 'same_agent': {
      return `${pair}: the same agent row cannot review its own work. Assign a different agent to the reviewing activity.`;
    }
    case 'same_family': {
      return `${pair}: both are model family '${validator.family ?? 'unknown'}'. A second pass by the same family is not an independent review — assign an agent of a different family.`;
    }
    case 'unknown_family': {
      return `${pair}: model family is not declared on one or both agents (validator '${validator.family ?? 'unset'}', producer '${producer?.family ?? 'unset'}'), so independence cannot be established. Set 'family' on the agent rows, or pin a lower assurance level.`;
    }
  }
}
