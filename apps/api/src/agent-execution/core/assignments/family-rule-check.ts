// Reviewer independence applied to assignment rows as they are configured
// (_plans/review-panels.md, 2.4 and 2.7; _plans/review-independence-setting.md).
// What a level demands is the independence policy at the row's scope
// (`review-and-ship.independence.*`); the rules themselves are `family-rule.ts`
// (the family rule) and the panel-seat rule below. Under `agent` a reviewer must
// not sit on its producer's panel; under `family` it must not either, and must
// not break the family rule. Under `none` nothing is judged.
//
// Two callers, one judgement (`judgeAt`) and one precedence rule
// (`pickAlongChain`), so they cannot drift:
//   - the upsert route refuses a save that breaks the policy (`independenceBreak`),
//     judging the row being saved against the producer in force at the row's own scope;
//   - the `assignments.independence` readiness check reports every configured
//     scope where it is broken (`independenceViolations`, over one snapshot read in a
//     few queries), judging the reviewer AND the producer in force at every scope
//     where either has a row — so a producer changed at a scope narrower than its
//     reviewer's is caught where it was changed.
//
// Configured rows only: global, client, customer and repository. A
// change-request pin (intake's approve, the `cr:test` harness) is not judged
// here — it is saved as it is, and a violation it brings shows at its run.

import { reviewsByContract } from '../../../change-requests/core/activities/review-panel.js';
import {
  type AgentWithLinkFamilies,
  panelMemberKey,
} from '../../../change-requests/core/domain/activity-panel.js';
import {
  ASSURANCE_LEVELS,
  type AssuranceLevel,
} from '../../../change-requests/core/domain/assurance-level.js';
import {
  agentIdentityOf,
  type IndependencePolicy,
  type IndependenceRequirement,
} from '../../../change-requests/core/domain/independence.js';
import { independencePolicyOf } from '../../../change-requests/core/domain/independence-policy.js';
import { GLOBAL_SCOPE, type SettingScope } from '../../../platform/core/domain/settings/setting.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import type { ActivityAgent, Agent } from '../../../shared/core/domain/types.js';
import {
  getActivityAssignmentService,
  type ScopeRef,
} from '../ports/ActivityAssignmentService.port.js';
import { getAgentService } from '../ports/AgentService.port.js';
import {
  breaksFamilyRule,
  describeFamilyRuleBreak,
  type FamilyRuleInput,
  familyRuleVerdict,
  subscriptionLinkFamilies,
  validatorProducersAt,
} from './family-rule.js';
import { chainForScope, pickAlongChain } from './resolve-effective-for-scope.js';

// What the check reads, injected.
export interface FamilyRuleSource {
  // The scope chain from a scope, most specific first and ending in global;
  // null when the scope's entity does not exist.
  chainFor(scope: ScopeRef): Promise<readonly ScopeRef[] | null>;
  // Every assignment row at these scopes — any activity, any level.
  rowsAt(scopes: readonly ScopeRef[]): Promise<readonly ActivityAgent[]>;
  agent(id: string): Promise<Agent | null>;
  // The independence policy in force at a scope.
  policyAt(scope: ScopeRef): Promise<IndependencePolicy>;
}

// A row as it is stored, or as a save would store it.
export interface FamilyRuleSubject {
  activityType: string;
  scopeLevel: ActivityAgent['scopeLevel'];
  scopeId: string | null;
  assuranceLevel: ActivityAgent['assuranceLevel'];
  // The single agent, or a panel's consolidator.
  agentId: string | null;
  panelMemberIds: readonly string[];
}

// Why a row breaks the policy: the family rule, or a seat on its producer's panel. The code is
// the save route's 422 code.
export interface IndependenceBreak {
  readonly code: 'FAMILY_RULE' | 'PANEL_SEAT';
  readonly reason: string;
}

// The settings scope a configured row reads the policy at: its own customer or repository, else
// global (settings have no client scope).
export function settingScopeOf(scope: ScopeRef): SettingScope {
  if (
    (scope.scopeLevel === 'customer' || scope.scopeLevel === 'repository') &&
    scope.scopeId !== null
  ) {
    return { level: scope.scopeLevel, id: scope.scopeId };
  }
  return GLOBAL_SCOPE;
}

// The independence policy in force at a configured scope, through the settings port.
export function independencePolicyAt(scope: ScopeRef): Promise<IndependencePolicy> {
  const at = settingScopeOf(scope);
  return independencePolicyOf((setting) => getSettings().get(setting, at));
}

function withLinkFamilies(agent: Agent): AgentWithLinkFamilies {
  return {
    agent: agentIdentityOf(agent),
    linkFamilies: subscriptionLinkFamilies(agent.subscriptionFallbacks ?? []),
  };
}

const sameScope = (row: ActivityAgent, scope: ScopeRef): boolean =>
  row.scopeLevel === scope.scopeLevel && row.scopeId === scope.scopeId;

// The levels a row is in force at: its own, or every level for an every-level row.
function levelsOf(level: ActivityAgent['assuranceLevel']): readonly AssuranceLevel[] {
  return level === null ? ASSURANCE_LEVELS : [level];
}

// An every-level row shadowed at its own scope by a row of its type keyed on `level`: it never
// runs at that level, so it is not judged there.
function shadowedAt(
  subject: Pick<FamilyRuleSubject, 'activityType' | 'assuranceLevel'>,
  rows: readonly ActivityAgent[],
  scope: ScopeRef,
  level: AssuranceLevel,
): boolean {
  return (
    subject.assuranceLevel === null &&
    rows.some(
      (row) =>
        row.activityType === subject.activityType &&
        row.assuranceLevel === level &&
        sameScope(row, scope),
    )
  );
}

/**
 * Why this row breaks the independence policy at its own scope — or null.
 * Never throws for configuration.
 *
 * Judged at every level the row is in force at whose policy is not `none`:
 * the producer is the one in force at the row's OWN scope at that level (the
 * chain is walked from the row's scope with `pickAlongChain`, as a step
 * resolves it). Not judged: a change-request pin, a row nobody runs (`agentId`
 * null), a type that reviews nothing at that level, and an every-level row
 * shadowed there by a row keyed on that level.
 */
export async function independenceBreak(
  subject: FamilyRuleSubject,
  source: FamilyRuleSource,
): Promise<IndependenceBreak | null> {
  if (subject.scopeLevel === 'change_request' || subject.agentId === null) return null;
  const scope: ScopeRef = { scopeLevel: subject.scopeLevel, scopeId: subject.scopeId };
  const chain = await source.chainFor(scope);
  if (chain === null) return null;
  const policy = await source.policyAt(scope);
  let rows: readonly ActivityAgent[] | null = null;
  for (const level of levelsOf(subject.assuranceLevel)) {
    // eslint-disable-next-line security/detect-object-injection -- a level, 1 | 2 | 3
    const requirement = policy[level];
    const producerType = validatorProducersAt(level).get(subject.activityType);
    if (requirement === 'none' || producerType === undefined) continue;
    rows ??= await source.rowsAt(chain);
    if (shadowedAt(subject, rows, scope, level)) continue;
    const producer = pickAlongChain(
      rows.filter((row) => row.activityType === producerType),
      chain,
      level,
    );
    const found = await judgeAt(subject, producer, { producerType, level, requirement }, (id) =>
      source.agent(id),
    );
    if (found !== null) return found;
  }
  return null;
}

// The source the upsert route reads through: the ports, as the Execution
// page's effective projection reads them.
export function familyRuleSourceFromPorts(): FamilyRuleSource {
  return {
    chainFor: (scope) => chainForScope(scope.scopeLevel, scope.scopeId),
    rowsAt: (scopes) => getActivityAssignmentService().listByScopeRefs(scopes),
    agent: (id) => getAgentService().findById(id),
    policyAt: independencePolicyAt,
  };
}

// Every configured row — no change-request pins — and what the check reads
// about it, read once (2.7): the rows with their members, the agents they
// name, and each row's scope chain (null when its scope entity is gone).
export interface AssignmentSnapshot {
  readonly rows: readonly ActivityAgent[];
  readonly agents: ReadonlyMap<string, Agent>;
  readonly chainFor: (scope: ScopeRef) => readonly ScopeRef[] | null;
}

// One configured scope where the policy is broken (2.7).
export interface FamilyRuleViolation {
  // The reviewer type, and the producer type it must sit apart from.
  readonly activityType: string;
  readonly producerType: string;
  // The configured scope judged — one where a row of either type sits. The
  // operator fixes it here: override the reviewer or the producer.
  readonly scope: ScopeRef;
  // The rows in force at that scope at the level judged; either may be
  // inherited from a broader scope.
  readonly reviewer: ActivityAgent;
  readonly producer: ActivityAgent;
  readonly reason: string;
}

// The configured scopes where a row applies at `level` (keyed on it, or on
// every level), each once. A row keyed on another level changes nothing there,
// so its scope reads exactly as the one above it; a change-request pin is not
// configuration.
function scopesAtLevel(level: AssuranceLevel, rows: readonly ActivityAgent[]): ScopeRef[] {
  const scopes = new Map<string, ScopeRef>();
  for (const row of rows) {
    if (row.scopeLevel === 'change_request') continue;
    if (row.assuranceLevel !== null && row.assuranceLevel !== level) continue;
    scopes.set(`${row.scopeLevel}:${row.scopeId ?? ''}`, {
      scopeLevel: row.scopeLevel,
      scopeId: row.scopeId,
    });
  }
  return [...scopes.values()];
}

/**
 * Every configured scope where a reviewer in force breaks the policy in force
 * there against its producer in force there — each (reviewer type, scope)
 * once. For every level, every type reviewing at it and its producer
 * (`validatorProducersAt`), at every configured scope where a row of either
 * applies at that level, both are resolved along that scope's chain with
 * `pickAlongChain` and judged as the save judges (`judgeAt`).
 */
export async function independenceViolations(
  snapshot: AssignmentSnapshot,
  policyAt: (scope: ScopeRef) => Promise<IndependencePolicy>,
): Promise<FamilyRuleViolation[]> {
  const policies = new Map<string, Promise<IndependencePolicy>>();
  const policyOf = (scope: ScopeRef): Promise<IndependencePolicy> => {
    const key = `${scope.scopeLevel}:${scope.scopeId ?? ''}`;
    const known = policies.get(key);
    if (known !== undefined) return known;
    const read = policyAt(scope);
    policies.set(key, read);
    return read;
  };
  const violations = new Map<string, FamilyRuleViolation>();
  for (const level of ASSURANCE_LEVELS) {
    for (const [activityType, producerType] of validatorProducersAt(level)) {
      const reviewers = snapshot.rows.filter((row) => row.activityType === activityType);
      const producers = snapshot.rows.filter((row) => row.activityType === producerType);
      for (const scope of scopesAtLevel(level, [...reviewers, ...producers])) {
        const key = `${activityType}\u0000${scope.scopeLevel}\u0000${scope.scopeId ?? ''}`;
        if (violations.has(key)) continue;
        const policy = await policyOf(scope);
        const found = await violationAt(snapshot, {
          activityType,
          producerType,
          level,
          scope,
          // eslint-disable-next-line security/detect-object-injection -- a level, 1 | 2 | 3
          requirement: policy[level],
          reviewers,
          producers,
        });
        if (found !== null) violations.set(key, found);
      }
    }
  }
  return [...violations.values()];
}

// The reviewer and the producer in force at one scope, at one level, judged under the policy
// there: the violation, or null.
async function violationAt(
  snapshot: AssignmentSnapshot,
  at: {
    activityType: string;
    producerType: string;
    level: AssuranceLevel;
    scope: ScopeRef;
    requirement: IndependenceRequirement;
    reviewers: readonly ActivityAgent[];
    producers: readonly ActivityAgent[];
  },
): Promise<FamilyRuleViolation | null> {
  if (at.requirement === 'none') return null;
  const chain = snapshot.chainFor(at.scope);
  if (chain === null) return null;
  const reviewer = pickAlongChain(at.reviewers, chain, at.level);
  const producer = pickAlongChain(at.producers, chain, at.level);
  if (reviewer === null || producer === null) return null;
  const found = await judgeAt(reviewer, producer, at, (id) =>
    Promise.resolve(snapshot.agents.get(id) ?? null),
  );
  if (found === null) return null;
  return {
    activityType: at.activityType,
    producerType: at.producerType,
    scope: at.scope,
    reviewer,
    producer,
    reason: found.reason,
  };
}

/**
 * The one judgement of a reviewer against the producer row in force beside it,
 * under `requirement`: the family rule first (`family` only), then the
 * panel-seat rule (`agent` and `family`: a reviewer must not have written what
 * it reviews as a seat of its producer's panel, _plans/mvp-rework/09-design-panel.md).
 */
async function judgeAt(
  reviewer: Pick<FamilyRuleSubject, 'activityType' | 'agentId' | 'panelMemberIds'>,
  producer: ActivityAgent | null,
  at: { producerType: string; level: AssuranceLevel; requirement: IndependenceRequirement },
  agentOf: (id: string) => Promise<Agent | null>,
): Promise<IndependenceBreak | null> {
  if (at.requirement === 'none' || reviewer.agentId === null) return null;
  if (at.requirement === 'family') {
    const reason = await familyBreak(reviewer, producer, agentOf);
    if (reason !== null) return { code: 'FAMILY_RULE', reason };
  }
  const seat = producer === null ? null : seatOn(reviewer.agentId, producer);
  if (seat === null) return null;
  const agent = await agentOf(reviewer.agentId);
  const name = agent?.name ?? reviewer.agentId;
  return { code: 'PANEL_SEAT', reason: panelSeatReason(name, at.producerType, seat) };
}

/**
 * The family rule's judgement of one reviewer — a single agent, or a panel
 * and its consolidator — against the producer row in force beside it: why it
 * breaks the rule, or null. A reviewer nobody runs (`agentId` null, or an
 * agent that is gone) is not judged; a producer that resolves to nobody is
 * `unknown_family`, which does not break it (R1). Members that are gone are
 * left out, as a run would leave them. A review's row is judged as the one
 * agent it runs, its members (a panel saved before) aside: a review runs one
 * reviewer (obligation-list-review-and-scoped-revision 1.4, `resolve-panels.ts`).
 */
async function familyBreak(
  reviewer: Pick<FamilyRuleSubject, 'activityType' | 'agentId' | 'panelMemberIds'>,
  producerRow: ActivityAgent | null,
  agentOf: (id: string) => Promise<Agent | null>,
): Promise<string | null> {
  if (reviewer.agentId === null) return null;
  const agent = await agentOf(reviewer.agentId);
  if (agent === null) return null;
  const producerAgent = producerRow?.agentId == null ? null : await agentOf(producerRow.agentId);

  const memberIds = reviewsByContract(reviewer.activityType) ? [] : reviewer.panelMemberIds;
  const members: Agent[] = [];
  for (const id of memberIds) {
    const member = await agentOf(id);
    if (member !== null) members.push(member);
  }
  const input: FamilyRuleInput = {
    requirement: 'family',
    producer: producerAgent === null ? null : agentIdentityOf(producerAgent),
    row:
      memberIds.length === 0
        ? withLinkFamilies(agent)
        : {
            panel: {
              members: members.map((member) => withLinkFamilies(member)),
              consolidator: agentIdentityOf(agent),
            },
          },
  };
  return breaksFamilyRule(familyRuleVerdict(input)) ? describeFamilyRuleBreak(input) : null;
}

// The reviewer's seat on the producer row's panel (`m1`, …), or null when it holds none.
function seatOn(reviewerAgentId: string, producer: ActivityAgent): string | null {
  const at = producer.panelMemberIds.indexOf(reviewerAgentId);
  return at === -1 ? null : panelMemberKey(at);
}

function panelSeatReason(reviewerName: string, producerType: string, seat: string): string {
  return (
    `'${reviewerName}' sits on the ${producerType} panel as ${seat}: the independence policy ` +
    'asks that a reviewer not have written what it reviews. Assign another reviewer, take it off ' +
    'the panel, or set review-and-ship.independence to none for this level.'
  );
}
