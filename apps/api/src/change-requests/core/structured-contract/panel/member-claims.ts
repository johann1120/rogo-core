// What a consolidator is shown of its members' claims, and which of them the members disagree on
// (verified-review-cycle 1.5). A claim is a member's typed statement of what EXISTS — how current
// code, configuration or docs behave (`claimSchema`, @rogo/api-schemas). A panel's members state
// theirs on their own, so the same fact can come from two members — in the same words or not — and
// two members can state the same fact two ways.
//
// - Identity. A claim's own id (`k1`) is unique within its delivery only: `m1`'s `k1` and `m2`'s
//   `k1` are different claims. Across members a claim is named by what it is about: its kind and
//   its subject (path, and symbol when it names one) — `claim:<kind>:<path>` or
//   `claim:<kind>:<path>#<symbol>`. That is its item id, the one a disposition names, so the
//   members' claims about one thing share one id, and the consolidator's own claim about it
//   (`into`) has it too. A member stating two claims of one kind about one subject — two orders in
//   one file — gets `~<its id>` on each (`claim:order:src/run.ts~k3`): a member's item ids stay
//   unique, and the group still holds both.
// - Agreement. The members' claims about one thing form a group. When two or more members state
//   it and each member's `expected` values are the same — deep-compared, a `fields` list as the
//   set it is — they agree, and the group is shown once with every member named. When they differ
//   it is `disagreed`: shown with each member's version, and returned by `disagreedClaimsOf` so a
//   verdict can be had before the consolidator writes (verified-review-cycle 9.2). One member
//   alone neither agrees nor disagrees.
//
// Pure: claims in, groups and text out.

import type { Claim, ClaimEvidenceSpan, ClaimKind, ClaimVerdictValue } from '@rogo/api-schemas';
import { andMore, normalizeRepoPath, oneLine, quoted } from '@rogo/api-schemas/primitives';

import { canonicalJson } from '../../../../shared/core/domain/content-digest.js';
import type { PanelClaimVerdict } from '../../domain/activity-panel.js';
import { behaviourExpectedText } from '../../domain/behaviour-claim-text.js';

import type { PanelItem } from './consolidate-mode.js';

// One member's claims, as its delivery states them.
export interface MemberClaims {
  // Its key on the panel: `m1`, `m2`, …
  member: string;
  claims: readonly Claim[];
}

// One member's claim inside a group, with the item id its disposition entry names.
export interface ClaimStatement {
  member: string;
  itemId: string;
  claim: Claim;
}

export type ClaimGroupStatus = 'agreed' | 'disagreed' | 'single';

// Every member's claims of one kind about one subject.
export interface ClaimGroup {
  // The claim's identity across members: `claim:<kind>:<path>[#<symbol>]`.
  key: string;
  kind: ClaimKind;
  subject: Claim['subject'];
  // `single`: one member states it. `agreed`: two or more do, each the same. `disagreed`: two or
  // more do, not all the same.
  status: ClaimGroupStatus;
  // In panel order, then in each member's own order.
  statements: readonly ClaimStatement[];
}

// A claim's identity across members: its kind and its subject.
export function claimKey(claim: Pick<Claim, 'kind' | 'subject'>): string {
  const path = normalizeRepoPath(claim.subject.path) ?? claim.subject.path;
  const symbol = claim.subject.symbol === undefined ? '' : `#${claim.subject.symbol}`;
  return `claim:${claim.kind}:${path}${symbol}`;
}

// Each claim of one delivery with the item id its disposition entry names: its key, or — for a
// key the delivery states twice — its key and `~<its id>`.
export function claimItemIds(claims: readonly Claim[]): { claim: Claim; itemId: string }[] {
  const counts = new Map<string, number>();
  for (const claim of claims) {
    const key = claimKey(claim);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return claims.map((claim) => {
    const key = claimKey(claim);
    return { claim, itemId: (counts.get(key) ?? 0) > 1 ? `${key}~${claim.id}` : key };
  });
}

// A delivery's claims as the items a disposition names, each `minor`, like a detail's lines. The
// text points at the one place the claim is shown in full.
export function claimItemsOf(claims: readonly Claim[]): PanelItem[] {
  return claimItemIds(claims).map(({ claim, itemId }) => ({
    id: itemId,
    rank: 'minor',
    text: `its ${claim.kind} claim ${claim.id}, under "The members' claims"`,
  }));
}

// What a claim asserts, as the deep comparison reads it: a `fields` list is a set of keys, so its
// order is not part of it; every other kind's `expected` is compared as it is.
function expectedValue(claim: Claim): string {
  return canonicalJson(
    claim.kind === 'fields'
      ? claim.expected.toSorted((a, b) => a.localeCompare(b))
      : claim.expected,
  );
}

// Every member's claims grouped by identity, in the order they first appear.
export function claimGroupsOf(members: readonly MemberClaims[]): ClaimGroup[] {
  const groups = new Map<string, ClaimStatement[]>();
  for (const { member, claims } of members) {
    for (const { claim, itemId } of claimItemIds(claims)) {
      const key = claimKey(claim);
      const group = groups.get(key) ?? [];
      group.push({ member, itemId, claim });
      groups.set(key, group);
    }
  }
  return [...groups.entries()].map(([key, statements]) => {
    const first = statements[0]?.claim;
    if (first === undefined) throw new Error(`claim group ${key} has no statement`);
    return {
      key,
      kind: first.kind,
      subject: first.subject,
      status: statusOf(statements),
      statements,
    };
  });
}

// The groups two or more members state differently: what is verified before the consolidator
// writes (verified-review-cycle 9.2).
export function disagreedClaimsOf(members: readonly MemberClaims[]): ClaimGroup[] {
  return claimGroupsOf(members).filter((group) => group.status === 'disagreed');
}

// Each member's `expected` values as a set: the members agree when every set is the same.
function statusOf(statements: readonly ClaimStatement[]): ClaimGroupStatus {
  const byMember = new Map<string, Set<string>>();
  for (const { member, claim } of statements) {
    const values = byMember.get(member) ?? new Set<string>();
    values.add(expectedValue(claim));
    byMember.set(member, values);
  }
  const [first, ...rest] = [...byMember.values()];
  if (first === undefined || rest.length === 0) return 'single';
  const same = (values: ReadonlySet<string>): boolean =>
    values.size === first.size && [...values].every((value) => first.has(value));
  return rest.every((values) => same(values)) ? 'agreed' : 'disagreed';
}

// ── The render ───────────────────────────────────────────────────────────────

// What a claim asserts, as text: its kind's own shape, never JSON.
function expectedText(claim: Claim): string {
  switch (claim.kind) {
    case 'exists': {
      return claim.expected ? 'exists' : 'does not exist';
    }
    case 'fields': {
      return claim.expected.join(', ');
    }
    case 'order': {
      return claim.expected.join(' before ');
    }
    case 'setting': {
      return typeof claim.expected === 'string' ? `"${claim.expected}"` : String(claim.expected);
    }
    case 'command': {
      return claim.expected.flag === undefined
        ? claim.expected.script
        : `${claim.expected.script} ${claim.expected.flag}`;
    }
    case 'shell_flag': {
      return claim.expected.value === undefined
        ? claim.expected.flag
        : `${claim.expected.flag} ${claim.expected.value}`;
    }
    case 'area':
    case 'doc_fact': {
      return claim.expected;
    }
    // The behaviour kinds (verified-review-cycle 11.3).
    case 'can_throw':
    case 'reachable':
    case 'failure':
    case 'retention': {
      return behaviourExpectedText(claim, (text) => text);
    }
  }
}

// One claim's body: its statement, what it expects, and where it shows.
function claimLine(claim: Claim, locators: readonly string[]): string {
  const at = locators.length === 0 ? '' : ` · at: ${locators.join('; ')}`;
  return `${claim.statement} · expected: ${expectedText(claim)}${at}`;
}

// `m1 (k2)`, or `m1 (k2 as \`claim:…~k2\`)` when its item id is not the group's.
function statedBy(group: ClaimGroup, statement: ClaimStatement): string {
  const as = statement.itemId === group.key ? '' : ` as \`${statement.itemId}\``;
  return `${statement.member} (${statement.claim.id}${as})`;
}

function groupLines(group: ClaimGroup, verdicts: VerdictLookup): string[] {
  const subject = `${group.kind} · ${group.subject.path}${
    group.subject.symbol === undefined ? '' : ` · ${group.subject.symbol}`
  }`;
  const members = group.statements.map((statement) => statedBy(group, statement)).join(', ');
  const [first] = group.statements;
  if (first === undefined) return [];
  if (group.status === 'disagreed') {
    return [
      `- \`${group.key}\` · ${subject} · **disagreed** — stated differently by ${members}`,
      ...group.statements.flatMap((statement) => [
        `  - ${statedBy(group, statement)}: ${claimLine(statement.claim, statement.claim.locators)}`,
        `    - ${verdictLine(verdicts(statement))}`,
      ]),
    ];
  }
  const locators = [...new Set(group.statements.flatMap(({ claim }) => claim.locators))];
  const label = group.status === 'agreed' ? `agreed by ${members}` : `${members} only`;
  return [`- \`${group.key}\` · ${subject} · ${label}`, `  - ${claimLine(first.claim, locators)}`];
}

// ── a disagreed claim's verdicts (verified-review-cycle 9.2) ─────────────────

// A member's version's verdict, by the member and its own claim id; undefined when none was had.
type VerdictLookup = (statement: ClaimStatement) => PanelClaimVerdict | undefined;

function verdictLookupOf(verdicts: readonly PanelClaimVerdict[] | undefined): VerdictLookup {
  const byVersion = new Map(
    (verdicts ?? []).map((verdict) => [`${verdict.member}/${verdict.claimId}`, verdict]),
  );
  return (statement) => byVersion.get(`${statement.member}/${statement.claim.id}`);
}

const VERDICT_REASON_MAX = 240;
const VERDICT_LABELS: Record<ClaimVerdictValue, string> = {
  holds: 'holds',
  refuted: 'refuted',
  undeterminable: 'undeterminable (the verifier could not tell)',
};
const VERDICT_SPANS_SHOWN = 4;

function spanText(span: ClaimEvidenceSpan): string {
  const at = span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
  return span.found === undefined ? `\`${at}\`` : `\`${at}\` (${oneLine(span.found, 120)})`;
}

// What the verifier found of one version, as one line: its verdict, what it found and where.
function verdictLine(verdict: PanelClaimVerdict | undefined): string {
  if (verdict === undefined) return 'not verified — no verification ran for it';
  if (verdict.status === 'not_verified') {
    return `not verified — ${oneLine(verdict.reason, VERDICT_REASON_MAX)}`;
  }
  const found =
    verdict.reason === undefined ? '' : ` — found: ${quoted(verdict.reason, VERDICT_REASON_MAX)}`;
  const spans = andMore(
    verdict.evidence.map((span) => spanText(span)),
    VERDICT_SPANS_SHOWN,
  );
  const evidence = spans.length === 0 ? '' : ` — evidence: ${spans.join(', ')}`;
  return `verified (${verdict.method}): ${VERDICT_LABELS[verdict.verdict]}${found}${evidence}`;
}

// The members' claims, each thing once: what the consolidator's prompt shows under the members'
// sections. Empty when no member states a claim — a panel of non-adopters reads as it did. Each
// version of a disagreed claim carries its verdict (`verdicts`, 9.2): `not verified` where none
// was had — the run was set up without one, or the verification could not run.
export function renderMemberClaims(
  members: readonly MemberClaims[],
  verdicts?: readonly PanelClaimVerdict[],
): string {
  const groups = claimGroupsOf(members);
  if (groups.length === 0) return '';
  const disagreed = groups.filter((group) => group.status === 'disagreed').length;
  const lookup = verdictLookupOf(verdicts);
  return [
    "### The members' claims",
    '',
    'What the members state exists today, each thing once, by its item id (kind and subject). ' +
      'Each member that states it owes its own disposition entry under that id, as its Items ' +
      'list it. `agreed`: the members state the same. `disagreed`: they do not — each version ' +
      'is shown, and none is right by being argued for.' +
      (disagreed === 0
        ? ''
        : ` ${String(disagreed)} disagreed. Each version of a disagreed claim was put to ` +
          "Rogo's claim verifier before this run, and its verdict is under it: `holds`, " +
          '`refuted`, `undeterminable`, or `not verified` when the verification could not run.'),
    '',
    ...groups.flatMap((group) => groupLines(group, lookup)),
  ].join('\n');
}
