// An activity panel: several agents do the same step, one consolidator merges
// their outputs into the single output the pipeline reads
// (_plans/review-panels.md).
//
// Pure. No ports, no clock, no zod. The workflow interpreter imports this
// directly (same as `assurance-level`), so it must stay free of anything a
// Temporal workflow may not touch.

import type { ClaimEvidenceSpan, ClaimVerdictMethod, ClaimVerdictValue } from '@rogo/api-schemas';

import type { AssuranceLevel } from './assurance-level.js';
import {
  type AgentIdentity,
  checkIndependence,
  type IndependenceRequirement,
  type IndependenceVerdict,
} from './independence.js';

// The activity types whose structured contract declares a consolidate mode.
// A literal, because the contracts import zod and cannot be bundled into a
// workflow; `activity-panel-capable.spec` pins it, both ways, to the contracts that
// declare `consolidate`. A review runs one reviewer (obligation-list-review-and-scoped-
// revision 5.2), so the review types left it; the two designs are the producers that
// declare a consolidate mode (`_plans/design-panel.md`, mvp-rework 09). The workflow
// freezes its own copy per marker, so a type added here never reroutes a recorded history.
const PANEL_CAPABLE_TYPES: readonly string[] = [
  'solution_architect',
  'detailed_design',
  'test_determination',
];
export const PANEL_CAPABLE_ACTIVITIES: ReadonlySet<string> = new Set(PANEL_CAPABLE_TYPES);

export function isPanelCapable(activityType: string): boolean {
  return PANEL_CAPABLE_ACTIVITIES.has(activityType);
}

// A panel's size: two members at least (one is a single agent), four at most.
export const PANEL_MIN_MEMBERS = 2;
export const PANEL_MAX_MEMBERS = 4;

export type PanelRole = 'member' | 'consolidator';

// A member's key, by its position on the row: `m1`, `m2`, …
export function panelMemberKey(index: number): string {
  return `m${String(index + 1)}`;
}

// What a member's step id carries after the step's own: `~m1`. A member step
// id is `activityStepId(stepId, type) + memberStepSuffix(key)`, so it never
// matches the `${stepId}/` prefix earlier attempts are counted by.
export function memberStepSuffix(key: string): string {
  return `~${key}`;
}

// One member of a resolved panel, in its row's order: its key (`m1`, …), its
// agent row and that row's model family. The family is the ROW's, the one
// independence is judged on — not the link a run may fall back to.
export interface PanelMember {
  key: string;
  agentId: string;
  family: string | null;
}

// A panel as it is bound for one attempt: the assignment row it came from,
// the consolidator (the row's `agentId`, who delivers the step's output) and
// the members in order.
//
// `reviseBy` is the activity's contract's (`ConsolidateMode.reviseBy`), carried
// here because the workflow cannot import a contract: who runs a gate's revise
// turn when this activity is the producer — `panel`, every member revises and
// the consolidator merges again, or the `consolidator` alone.
export interface Panel {
  assignmentId: string;
  consolidatorAgentId: string;
  members: PanelMember[];
  reviseBy: 'panel' | 'consolidator';
}

// An agent and the families of its subscription fallback links, in order
// (subscription-fallback D9) — what an independence check reads about one
// agent on an assignment row. Empty links: the row alone.
export interface AgentWithLinkFamilies {
  agent: AgentIdentity;
  linkFamilies: readonly (string | null)[];
}

const PEOPLE_AND_SESSIONS_LATER =
  'People and sessions on a panel come in a follow-up plan; for now every member and the consolidator runs headless.';

// Why a person or a session-mode agent cannot sit on a panel yet, or null.
// The canned Null agent and system agents (no mode, not a person) can.
function seatRefusal(role: PanelRole, agent: AgentIdentity): string | null {
  const who = role === 'member' ? `Member '${agent.name}'` : `Consolidator '${agent.name}'`;
  if (agent.type === 'human') return `${who} is a person. ${PEOPLE_AND_SESSIONS_LATER}`;
  if (agent.mode === 'auto_session' || agent.mode === 'user_session') {
    return `${who} runs as a session (${agent.mode}). ${PEOPLE_AND_SESSIONS_LATER}`;
  }
  return null;
}

/**
 * Why this panel cannot be configured, or null when it can — in plain words
 * a UI can show as they are. Pure; never throws.
 *
 * The checks, in order: the activity declares a consolidate mode; 2 to 4
 * members; no agent twice among the members; a consolidator is named (a row
 * whose agent is null cannot carry members); every member and the
 * consolidator runs headless (review-panels Decisions, R2). The consolidator
 * may also be one of the members.
 */
export function panelRefusal(
  activityType: string,
  consolidator: AgentIdentity | null,
  members: readonly AgentIdentity[],
): string | null {
  if (!isPanelCapable(activityType)) {
    return `'${activityType}' cannot have a panel: its contract declares no consolidate mode, so nothing could merge the members' outputs into one.`;
  }
  if (members.length < PANEL_MIN_MEMBERS) {
    return `A panel needs at least ${String(PANEL_MIN_MEMBERS)} members; this one has ${String(members.length)}. For one agent, assign it on its own.`;
  }
  if (members.length > PANEL_MAX_MEMBERS) {
    return `A panel has at most ${String(PANEL_MAX_MEMBERS)} members; this one has ${String(members.length)}.`;
  }
  const seen = new Set<string>();
  for (const member of members) {
    if (seen.has(member.id)) {
      return `Agent '${member.name}' is on the panel twice. Each member must be a different agent.`;
    }
    seen.add(member.id);
  }
  if (consolidator === null) {
    return "A panel needs a consolidator: name the agent that merges the members' outputs into the step's one output.";
  }
  for (const member of members) {
    const refusal = seatRefusal('member', member);
    if (refusal !== null) return refusal;
  }
  return seatRefusal('consolidator', consolidator);
}

/**
 * Pure. Does this panel sit far enough from the producer under `requirement`
 * (`requirementAt`, the consolidator's)? Never throws.
 *
 *   none    — anything goes.
 *   agent   — every member and the consolidator is a different agent row from
 *             the producer: `checkIndependence('agent', …)`, one by one, the first
 *             failure returned (members first, in order).
 *   family  — additionally, the panel as a whole meets the `family` rule when at
 *             least one member's own family differs from the producer's:
 *             `checkIndependence('family', member, producer)` with NO link
 *             families. A member's fallback onto another family does not count —
 *             the panel's spread is what its members are, not where they may land
 *             when a plan is down — and a member is never steered off its family
 *             (no `excludeFamilies`, review-panels Decisions). When no member
 *             passes the verdict is `same_family`, or `unknown_family` when every
 *             member failed only for want of a declared family.
 *
 * `checkIndependence`'s exemptions hold member by member: the canned Null
 * agent on either side and an agent that is not model-backed pass, and a
 * null family on a model-backed agent is `unknown_family`, never a pass. A
 * null producer is `unknown_family` whenever something is demanded, as for a
 * single reviewer.
 *
 * Each member's `linkFamilies` rides along so a caller hands a single row and
 * a panel the same shape; the `agent` rule does not read them, and the
 * panel-wide family rule deliberately does not either.
 */
export function panelIndependence(
  requirement: IndependenceRequirement,
  producer: AgentIdentity | null,
  members: readonly AgentWithLinkFamilies[],
  consolidator: AgentIdentity,
): IndependenceVerdict {
  if (requirement === 'none') return { ok: true };
  for (const member of members) {
    const verdict = checkIndependence('agent', member.agent, producer, member.linkFamilies);
    if (!verdict.ok) return verdict;
  }
  const consolidatorVerdict = checkIndependence('agent', consolidator, producer);
  if (!consolidatorVerdict.ok) return consolidatorVerdict;
  if (requirement === 'agent') return { ok: true };
  let allUnknown = true;
  for (const member of members) {
    const verdict = checkIndependence('family', member.agent, producer);
    if (verdict.ok) return { ok: true };
    if (verdict.reason !== 'unknown_family') allUnknown = false;
  }
  // No member of another family. An empty member list (which `panelRefusal`
  // never lets through) has nothing to tell, so it is `unknown_family`.
  return { ok: false, reason: allUnknown ? 'unknown_family' : 'same_family' };
}

// What the workflow tells the executor about a panel run (review-panels 3.1).
// Only the workflow sets it. A member names its agent; the consolidator names
// the agent, row and level the panel was bound at for this attempt, and the
// members' records — it is never re-resolved at the told level.
export type PanelExecution =
  | { role: 'member'; key: string; agentId: string }
  | {
      role: 'consolidator';
      agentId: string;
      assignmentId: string;
      level: AssuranceLevel;
      memberRecordIds: string[];
      panelKeys: string[];
    };

// What a panel run records under its record's `inputData.panel`. A record
// with no `panel` key is a single agent's run — never a member.
export type PanelInputData =
  | { role: 'member'; key: string }
  | {
      role: 'consolidator';
      keys: string[];
      memberRecordIds: string[];
      assignmentId: string;
      level: AssuranceLevel;
    };

// Whether a record's `inputData` is a panel member's. NULL-safe: a record
// with no `panel` key, a null `inputData` or anything unparseable is not a
// member, so a filter on this never drops a single agent's record.
export function isPanelMember(inputData: unknown): boolean {
  if (typeof inputData !== 'object' || inputData === null) return false;
  const panel = (inputData as Record<string, unknown>)['panel'];
  if (typeof panel !== 'object' || panel === null) return false;
  return (panel as Record<string, unknown>)['role'] === 'member';
}

// One member's delivery, as the consolidator's run is handed it (3.4): the
// member's agent row, the family it actually ran on (`inputData.execution`,
// which a subscription fallback can move off the row's) and its sealed
// record's output.
export interface PanelMemberDelivery {
  key: string;
  agentId: string;
  agentName: string;
  // The agent row's family — the one independence is judged on.
  family: string | null;
  // The family the run actually ran on; null when the record names none.
  ranOnFamily: string | null;
  recordId: string;
  stepKey: string;
  outputData: Record<string, unknown>;
}

// What the one claim verifier found of one member's version of a claim the
// members state differently (verified-review-cycle 9.2) — asked in the
// consolidator's run before its agent starts, so its brief carries it
// (`structured-contract/panel/disagreed-claim-verdicts.ts`). By the member's key
// and its own claim id. `verified`: the verifier's verdict on that version, with
// its method and evidence — `undeterminable` when it could not tell, a kind not
// admitted to reading included. `not_verified`: the verification could not run
// or gave no verdict, and why — never read as either verdict.
export type PanelClaimVerdict =
  | {
      member: string;
      claimId: string;
      status: 'verified';
      verdict: ClaimVerdictValue;
      method: ClaimVerdictMethod;
      evidence: readonly ClaimEvidenceSpan[];
      reason?: string;
    }
  | { member: string; claimId: string; status: 'not_verified'; reason: string };

// What a run knows about the panel it belongs to: the executor sets it on the
// agent's context and the engine reads it. Absent for a single agent's run. A
// consolidator's `disagreedClaimVerdicts`: one per member's version of every
// claim its members disagree on; absent when no verification was asked (a run
// set up without it), which its brief shows as not verified.
export type PanelRunContext =
  | { role: 'member'; key: string }
  | {
      role: 'consolidator';
      members: PanelMemberDelivery[];
      disagreedClaimVerdicts?: readonly PanelClaimVerdict[];
    };

// How one activity type resolves for a change request at a given level
// (`core/assignments/resolve-panels.ts`, review-panels 2.5) — what the
// `resolvePanels` activity hands the workflow. `single`: the row in force has
// no members, and the executor runs its one agent as before. `panel`: the
// panel bound for the attempt. `refused`: members that cannot run as a panel,
// or a lookup that failed — never a throw.
export type PanelResolution =
  | { kind: 'single' }
  | { kind: 'panel'; panel: Panel }
  | { kind: 'refused'; reason: string };
