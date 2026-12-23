// The family rule as a CONFIGURATION check (review-panels 2.3, Decisions R1),
// wherever the independence policy demands `family`
// (_plans/review-independence-setting.md). At run time a `same_family` verdict
// does not stop a run (3.3); a save which breaks the rule is refused (2.4) and a
// violation that arrives another way — a producer or agent edited later, the
// seed, the policy changed — is a system-status warning (2.7). Both ask the
// same questions, and this file answers them:
//
//   - which activity types review at a level, and of which producer
//     (`validatorProducersAt`) — read from the default pipeline definitions,
//     the one place a gate is declared;
//   - does this row, one agent or a panel, break the rule against that
//     producer's agent (`familyRuleVerdict`, `breaksFamilyRule`), and how to
//     say so (`describeFamilyRuleBreak`).
//
// Pure: no ports, no clock. The callers resolve the agents and their links.

import {
  type AgentWithLinkFamilies,
  panelIndependence,
} from '../../../change-requests/core/domain/activity-panel.js';
import type { AssuranceLevel } from '../../../change-requests/core/domain/assurance-level.js';
import {
  type AgentIdentity,
  checkIndependence,
  describeIndependenceFailure,
  type IndependenceRequirement,
  type IndependenceVerdict,
} from '../../../change-requests/core/domain/independence.js';
import { buildDefaultDefinition } from '../../../change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type { StepTableKind } from '../../../change-requests/core/pipeline/step-tables.js';
import type { SubscriptionLink } from '../../../models/core/domain/subscriptions/chain.js';
import { harnessCapabilities } from '../domain/execution-profile.js';
import { executionProfile, isKnownProfile } from '../domain/profile-catalog.js';

const DEFINITION_KINDS: readonly StepTableKind[] = ['cr', 'phase'];

const producersByLevel = new Map<AssuranceLevel, ReadonlyMap<string, string>>();

/**
 * Every activity type that reviews at `level`, mapped to the producer it sits
 * apart from — read from the gates of the default `cr` and `phase` definitions
 * (a gate's `validatorsByLevel[level]`, or its declared validators when it has
 * no per-level selection, which run at every level).
 *
 * Left out: a validator that IS its gate's inert producer: a review-only gate
 * or a single-cycle gate. The workflow makes no independence demand there
 * (`shared-steps.ts` `demandFor`) and neither does this. The default tables
 * have none. A validator the tables have retired (the design lenses, the final
 * reviewer `cr_reviewer`) is in no gate and so in no answer here: no new change
 * request runs it. Other validators, including `local_verification`, keep the
 * demand.
 *
 * A type reviewing under two gates keeps the first gate's producer.
 * `local_verification` checks under two — the phase's code review and the merge
 * gate — and both are produced by `developer`, so the answer is the same.
 */
export function validatorProducersAt(level: AssuranceLevel): ReadonlyMap<string, string> {
  const known = producersByLevel.get(level);
  if (known !== undefined) return known;
  const read = readValidatorProducers(level);
  producersByLevel.set(level, read);
  return read;
}

// A gate's validators at `level`: its per-level selection, or its declared validators, which run
// at every level.
function validatorsAt(
  cfg: {
    validatorsByLevel?: Partial<Record<1 | 2 | 3, readonly string[]>>;
    validatorActivityTypes: readonly string[];
  },
  level: AssuranceLevel,
): readonly string[] {
  // eslint-disable-next-line security/detect-object-injection -- a level, 1 | 2 | 3
  return cfg.validatorsByLevel?.[level] ?? cfg.validatorActivityTypes;
}

function readValidatorProducers(level: AssuranceLevel): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const kind of DEFINITION_KINDS) {
    for (const step of buildDefaultDefinition(kind).steps) {
      if (step.kind !== 'gate_cycle') continue;
      const cfg = step.config;
      for (const validator of validatorsAt(cfg, level)) {
        const inertProducer =
          (cfg.maxCycles === 1 || cfg.retryProducer === false) &&
          validator === cfg.producerActivityType;
        if (inertProducer || out.has(validator)) continue;
        out.set(validator, cfg.producerActivityType);
      }
    }
  }
  return out;
}

/**
 * The family each subscription fallback link runs: its harness's
 * (subscription-fallback D2). A profile gone from the catalog has none. The
 * same reading the executor makes of a validator's chain.
 */
export function subscriptionLinkFamilies(links: readonly SubscriptionLink[]): (string | null)[] {
  return links.map((link) =>
    isKnownProfile(link.profile)
      ? harnessCapabilities(executionProfile(link.profile).harness).family
      : null,
  );
}

// What an assignment row puts at a step: one agent with its chain, or a panel.
export type FamilyRuleRow =
  | AgentWithLinkFamilies
  | { panel: { members: readonly AgentWithLinkFamilies[]; consolidator: AgentIdentity } };

export interface FamilyRuleInput {
  // What the policy demands at the level the row applies at. The family rule
  // is `family`'s; under `none` or `agent` it has nothing to say.
  requirement: IndependenceRequirement;
  // The producer's effective agent at the row's scope and level; null when
  // none resolves (`unknown_family`, never a pass).
  producer: AgentIdentity | null;
  row: FamilyRuleRow;
}

/**
 * The family rule's verdict on one row. Pure; never throws.
 *
 * Not `family`: ok. A single agent: `checkIndependence('family', …)` with its
 * link families, exactly as the run checks it. A panel: `panelIndependence`
 * under `family` — every member and the consolidator a different row from the
 * producer, at least one member of another family.
 *
 * The verdict carries every outcome (`same_agent`, `unknown_family`
 * included); what counts as breaking the rule is `breaksFamilyRule`'s call.
 */
export function familyRuleVerdict(input: FamilyRuleInput): IndependenceVerdict {
  const { requirement, producer, row } = input;
  if (requirement !== 'family') return { ok: true };
  if ('panel' in row) {
    return panelIndependence('family', producer, row.panel.members, row.panel.consolidator);
  }
  return checkIndependence('family', row.agent, producer, row.linkFamilies);
}

/**
 * Whether a verdict breaks the family rule: `same_family` and nothing else
 * (review-panels Decisions, R1). `same_agent` and `unknown_family` are not
 * part of that decision — they stay what they are at run time — so a save is
 * never refused and system status never warns on them as the family rule.
 */
export function breaksFamilyRule(verdict: IndependenceVerdict): boolean {
  return !verdict.ok && verdict.reason === 'same_family';
}

/**
 * The plain sentence a UI shows for a row that breaks the family rule
 * (`breaksFamilyRule`): what is wrong and what to change.
 */
export function describeFamilyRuleBreak(input: FamilyRuleInput): string {
  const { producer, row } = input;
  if (!('panel' in row)) {
    return describeIndependenceFailure({ ok: false, reason: 'same_family' }, row.agent, producer);
  }
  const names = row.panel.members.map((m) => `'${m.agent.name}'`).join(', ');
  const of = `the producer '${producer?.name ?? 'unresolved'}' (${producer?.family ?? 'unknown'})`;
  return `No panel member (${names}) is of a model family other than that of ${of}. Where the independence policy demands family, at least one member must be — add or swap in an agent of another family.`;
}
