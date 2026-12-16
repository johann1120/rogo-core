// The candidate pre-pass (_plans/tech-debt-from-retros/top-improvements-tool.md, 4.3, 4.4): open
// retrospective findings grouped into the problems they are, counted and ranked, with what past
// suggestion runs said of each. Pure: the service reads, this decides nothing but the order.
//
// Grouping (arch.improvement-suggestions #5): a `rogo_*` finding is Rogo's own code, so it groups
// by target and key across customers; a `target_*` finding stays inside its customer and
// repository. A finding with no key groups by its fingerprint.

import { FINDING_SEVERITIES, type FindingSeverity } from '../run-analysis/domain/finding.js';
import type { FindingAcross } from '../run-retrospectives/RunRetrospectiveService.js';
import {
  type Candidate,
  type CandidateCr,
  type CandidateHistory,
  type CandidateSet,
  EXCLUSION_REASONS,
  type ExclusionReason,
} from './domain.js';

// The paths a candidate carries, at most.
const CANDIDATE_PATHS = 20;
// The candidates the model is given: the top max(3n, MIN_GIVEN); the rest are counted only.
const MIN_GIVEN = 20;

// A group of findings before it is ranked: its rows newest first, and the scope its "runs since"
// are counted in.
export interface FindingGroup {
  groupKey: string;
  target: string;
  rows: FindingAcross[];
  // The scope a `target_*` group lives in; null for a `rogo_*` one (every customer's).
  customerId: string | null;
  repositoryId: string | null;
  typeIds: string[];
  lastSeen: string;
}

const NO_HISTORY: CandidateHistory = {
  timesSuggested: 0,
  lastSuggestedAt: null,
  lastExcluded: null,
};

export function isRogoTarget(target: string): boolean {
  return target.startsWith('rogo_');
}

// The group a finding belongs to.
export function groupKeyOf(
  row: Pick<FindingAcross, 'target' | 'key' | 'fingerprint' | 'customerId' | 'repositoryId'>,
): string {
  const id = row.key ?? ['fp', row.fingerprint].join(':');
  const problem = `${row.target}:${id}`;
  return isRogoTarget(row.target)
    ? `rogo:${problem}`
    : `target:${row.customerId ?? '-'}:${row.repositoryId ?? '-'}:${problem}`;
}

const newestFirst = (a: FindingAcross, b: FindingAcross): number =>
  b.createdAt.localeCompare(a.createdAt) || b.findingId.localeCompare(a.findingId);

// The findings grouped, each group's rows newest first; groups in first-seen order of their key.
export function groupFindings(rows: readonly FindingAcross[]): FindingGroup[] {
  const groups = new Map<string, FindingAcross[]>();
  for (const row of rows) {
    const key = groupKeyOf(row);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([groupKey, members]) => {
    const sorted = members.toSorted(newestFirst);
    const latest = latestOf(sorted);
    const rogo = isRogoTarget(latest.target);
    return {
      groupKey,
      target: latest.target,
      rows: sorted,
      customerId: rogo ? null : latest.customerId,
      repositoryId: rogo ? null : latest.repositoryId,
      typeIds: distinct(sorted.map((r) => r.typeId)),
      lastSeen: latest.createdAt,
    };
  });
}

// The groups ranked and cut: by distinct change requests × severity, then the most recently seen;
// the top max(3n, 20) are given to the model with their history, the rest only counted.
export function candidatesOf(
  groups: readonly FindingGroup[],
  history: ReadonlyMap<string, CandidateHistory>,
  runsSince: ReadonlyMap<string, number>,
  n: number,
): CandidateSet {
  const ranked = groups
    .map((group) =>
      candidateOf(
        group,
        history.get(group.groupKey) ?? NO_HISTORY,
        runsSince.get(group.groupKey) ?? 0,
      ),
    )
    .toSorted(
      (a, b) =>
        weightOf(b) - weightOf(a) ||
        b.lastSeen.localeCompare(a.lastSeen) ||
        a.groupKey.localeCompare(b.groupKey),
    );
  const cut = Math.max(3 * n, MIN_GIVEN);
  return { given: ranked.slice(0, cut), counted: Math.max(0, ranked.length - cut) };
}

function candidateOf(
  group: FindingGroup,
  history: CandidateHistory,
  runsSinceLastSeen: number,
): Candidate {
  const { rows } = group;
  const latest = latestOf(rows);
  const crs = new Map<string, CandidateCr>();
  for (const row of rows) {
    if (!crs.has(row.changeRequestId)) {
      crs.set(row.changeRequestId, { id: row.changeRequestId, number: row.crNumber });
    }
  }
  return {
    groupKey: group.groupKey,
    target: group.target,
    title: latest.title,
    maxSeverity: maxSeverityOf(rows.map((r) => r.severity)),
    findings: rows.map((r) => r.findingId),
    records: distinct(rows.map((r) => r.recordId)),
    crs: [...crs.values()],
    customers: distinct(rows.flatMap((r) => (r.customerId === null ? [] : [r.customerId]))),
    customerId: group.customerId,
    repositoryId: group.repositoryId,
    occurrences: rows.length,
    seenInCrs: Math.max(...rows.map((r) => r.seenInCrs)),
    firstSeen: rows.at(-1)?.createdAt ?? latest.createdAt,
    lastSeen: latest.createdAt,
    lastRogoShas: [...latest.rogoShas],
    lastTargetSha: isRogoTarget(group.target) ? null : latest.targetHead,
    paths: distinct(rows.flatMap((r) => r.evidencePaths)).slice(0, CANDIDATE_PATHS),
    runsSinceLastSeen,
    raisedAfterFix: rows.some((r) => r.raisedAfterFix),
    history,
  };
}

// Distinct change requests × the worst severity's weight (info 1 … critical 4).
function weightOf(candidate: Candidate): number {
  return candidate.crs.length * (FINDING_SEVERITIES.indexOf(candidate.maxSeverity) + 1);
}

function maxSeverityOf(severities: readonly string[]): FindingSeverity {
  let best: FindingSeverity = 'info';
  for (const severity of severities) {
    const known = FINDING_SEVERITIES.find((s) => s === severity);
    if (
      known !== undefined &&
      FINDING_SEVERITIES.indexOf(known) > FINDING_SEVERITIES.indexOf(best)
    ) {
      best = known;
    }
  }
  return best;
}

// A group's newest finding: every group holds one.
function latestOf(rows: readonly FindingAcross[]): FindingAcross {
  const [latest] = rows;
  if (latest === undefined) throw new Error('a finding group holds at least one finding');
  return latest;
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)];
}

// ── history (4.4) ──

// One past run, as the service read it: when it was made, and its analysis's answer (null while
// it runs, or when it failed).
export interface PastRun {
  at: string;
  answer: Record<string, unknown> | null;
}

// What past runs said of each group: how often it was in their top, when last, and the last time
// one left it out, with why and what it named. Read from the analyses' answers as they are; an
// answer that does not hold the shape says nothing.
export function historyFrom(past: readonly PastRun[]): Map<string, CandidateHistory> {
  const out = new Map<string, CandidateHistory>();
  const entry = (key: string): CandidateHistory => {
    const known = out.get(key) ?? { ...NO_HISTORY };
    out.set(key, known);
    return known;
  };
  for (const run of [...past].toSorted((a, b) => a.at.localeCompare(b.at))) {
    for (const key of topKeysOf(run.answer)) {
      const known = entry(key);
      known.timesSuggested += 1;
      known.lastSuggestedAt = run.at;
    }
    for (const exclusion of exclusionsOf(run.answer)) {
      entry(exclusion.groupKey).lastExcluded = {
        at: run.at,
        reason: exclusion.reason,
        ref: exclusion.ref,
      };
    }
  }
  return out;
}

function listOf(answer: Record<string, unknown> | null, field: 'top' | 'excluded'): unknown[] {
  const value = field === 'top' ? answer?.['top'] : answer?.['excluded'];
  return Array.isArray(value) ? value : [];
}

function topKeysOf(answer: Record<string, unknown> | null): string[] {
  return distinct(
    listOf(answer, 'top').flatMap((item) => {
      const keys = (item as { groupKeys?: unknown } | null)?.groupKeys;
      return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string') : [];
    }),
  );
}

function exclusionsOf(
  answer: Record<string, unknown> | null,
): { groupKey: string; reason: ExclusionReason; ref: string }[] {
  return listOf(answer, 'excluded').flatMap((item) => {
    const { groupKey, reason, ref } = (item ?? {}) as Record<string, unknown>;
    const known = EXCLUSION_REASONS.find((r) => r === reason);
    return typeof groupKey === 'string' && typeof ref === 'string' && known !== undefined
      ? [{ groupKey, reason: known, ref }]
      : [];
  });
}
