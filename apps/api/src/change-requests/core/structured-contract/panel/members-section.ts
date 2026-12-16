// What a consolidator's user message shows of its panel (_plans/review-panels.md 3.4): every
// member's delivery of this same step, rendered by the contract's own consolidate mode
// (`renderMembers`) — verdict first, the items it raised with their ids and ranks (what the
// disposition names), then every field it delivered, one line per row.
//
// Pure: the deliveries in, one section of text out.

import type { PanelClaimVerdict, PanelMemberDelivery } from '../../domain/activity-panel.js';

import type { ConsolidateMode, PanelMemberOutput } from './consolidate-mode.js';
import { type MemberClaims, renderMemberClaims } from './member-claims.js';
import { memberPayloadOf } from './member-payload.js';

// One member's delivery as the contract's renderer reads it. The family is the one the run
// actually ran on, when its record names one — a subscription fallback can move a member off
// its row's family, and the consolidator weighs what was said by what said it.
export function memberOutputOf(member: PanelMemberDelivery): PanelMemberOutput {
  return {
    key: member.key,
    family: member.ranOnFamily ?? member.family,
    agentName: member.agentName,
    payload: memberPayloadOf(member.outputData),
    output: member.outputData,
  };
}

// The user-message section a consolidator works from — only with members to merge (a
// consolidator revising alone has none, and no section). `claimVerdicts`: the verdict on each
// member's version of a claim the members disagree on, had before the run (verified-review-cycle
// 9.2, `disagreed-claim-verdicts.ts`); a version without one reads `not verified`.
export function panelMembersSection(
  mode: ConsolidateMode,
  members: readonly PanelMemberDelivery[],
  claimVerdicts?: readonly PanelClaimVerdict[],
): string {
  return [
    "## The panel members' outputs",
    '',
    `${String(members.length)} panel members did this same step on their own. Each one's ` +
      'output follows: the items it raised (id and rank — what your `disposition` names) and ' +
      'every field it delivered, one line per row, each item under its id. ' +
      `${owedLine(mode.owes)} Merge them into the one output this step delivers.`,
    '',
    mode.renderMembers(members.map((member) => memberOutputOf(member))),
    ...claimsSection(mode, members, claimVerdicts),
  ].join('\n');
}

// Each member's claims, read through the contract's mode, in panel order: what the claims
// section shows, and what a check of the disagreed ones reads (`disagreedClaimsOf`). None for a
// contract whose payload states no claims.
export function panelMemberClaims(
  mode: ConsolidateMode,
  members: readonly PanelMemberDelivery[],
): MemberClaims[] {
  if (mode.claimsOf === undefined) return [];
  return members.map((member) => ({
    member: member.key,
    claims: mode.claimsOf?.(memberPayloadOf(member.outputData)) ?? [],
  }));
}

// The claims section, after a blank line; nothing when no member states a claim.
function claimsSection(
  mode: ConsolidateMode,
  members: readonly PanelMemberDelivery[],
  claimVerdicts: readonly PanelClaimVerdict[] | undefined,
): string[] {
  const text = renderMemberClaims(panelMemberClaims(mode, members), claimVerdicts);
  return text === '' ? [] : ['', text];
}

// What the disposition owes an entry for, under the contract's rule (`ConsolidateMode.owes`).
function owedLine(owes: ConsolidateMode['owes']): string {
  return owes === 'every'
    ? 'Your disposition owes an entry for every item of every member.'
    : 'Your disposition owes an entry for every blocker, and for every item of a member that rejected.';
}
