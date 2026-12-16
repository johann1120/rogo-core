import {
  type AssignmentSnapshot,
  type FamilyRuleViolation,
  independenceViolations,
} from '../../../agent-execution/core/assignments/family-rule-check.js';
import type { ScopeRef } from '../../../agent-execution/core/ports/ActivityAssignmentService.port.js';
import type { IndependencePolicy } from '../../../change-requests/core/domain/independence.js';
import type { ActivityAgent, ScopeLevel } from '../../../shared/core/domain/types.js';
import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

// "Does every reviewer sit as far from its producer as the independence policy
// asks?" (_plans/review-panels.md, 2.7; _plans/review-independence-setting.md).
//
// A save that breaks the policy is refused (2.4), so a violation here arrived
// another way: the producer's agent was changed (at the reviewer's scope or a
// narrower one), an agent's family was edited, the seed wrote it, or the
// policy was raised. NON-BLOCKING: a violation is `degraded` — a warning
// naming the scope and where to fix it — never `down`.
//
// Every configured scope (global, client, customer, repository — a change
// request's pins are not configuration) where a reviewer type or its producer
// has a row is judged: the reviewer in force there against the producer in
// force there, under the policy at that scope (`independenceViolations`, over
// the judgement the save refuses with). Each (reviewer type, scope) is reported
// once. The rows, their agents and their scope chains are read once
// (`snapshot`), so the check costs a few queries whatever the table holds.

export interface IndependenceReadinessDeps {
  readonly snapshot: () => Promise<AssignmentSnapshot>;
  readonly policyAt: (scope: ScopeRef) => Promise<IndependencePolicy>;
}

// The order the detail lists violations in: broadest scope first, as the
// Execution page's scope switcher reads.
const SCOPE_ORDER: readonly ScopeLevel[] = ['global', 'client', 'customer', 'repository'];

export class IndependenceReadinessCheck implements IReadinessCheck {
  readonly id = 'assignments.independence';
  readonly title = 'Reviewers sit as far from their producers as the independence policy asks';
  readonly blocking = false;

  constructor(private readonly deps: IndependenceReadinessDeps) {}

  async run(): Promise<ReadinessOutcome> {
    const snapshot = await this.deps.snapshot();
    const violations = await independenceViolations(snapshot, this.deps.policyAt);
    if (violations.length === 0) return { passed: true };

    const ordered = violations.toSorted(
      (a, b) =>
        SCOPE_ORDER.indexOf(a.scope.scopeLevel) - SCOPE_ORDER.indexOf(b.scope.scopeLevel) ||
        a.activityType.localeCompare(b.activityType) ||
        (a.scope.scopeId ?? '').localeCompare(b.scope.scopeId ?? ''),
    );
    const first = ordered[0]?.scope;
    return {
      passed: false,
      detail: ordered.map((v) => `${violationLabel(v)}: ${v.reason}`).join('; '),
      ...(first !== undefined && {
        fix: { label: `Activities (${first.scopeLevel})`, href: activitiesHref(first) },
      }),
    };
  }
}

// `repository <id>`, `global`.
function scopeName(scope: ScopeRef): string {
  return scope.scopeId === null ? scope.scopeLevel : `${scope.scopeLevel} ${scope.scopeId}`;
}

// `code_review_l3 at repository <id> (reviewer from global; developer from
// repository <id> at level 3)` — the scope judged and, for each row in force
// there that is not that scope's own every-level row, where it is set.
function violationLabel(v: FamilyRuleViolation): string {
  const notes = [
    rowNote('reviewer', v.reviewer, v.scope),
    rowNote(v.producerType, v.producer, v.scope),
  ].filter((note): note is string => note !== null);
  const suffix = notes.length === 0 ? '' : ` (${notes.join('; ')})`;
  return `${v.activityType} at ${scopeName(v.scope)}${suffix}`;
}

function rowNote(role: string, row: ActivityAgent, scope: ScopeRef): string | null {
  const inherited = row.scopeLevel !== scope.scopeLevel || row.scopeId !== scope.scopeId;
  if (!inherited && row.assuranceLevel === null) return null;
  const level = row.assuranceLevel === null ? '' : ` at level ${String(row.assuranceLevel)}`;
  return `${role} from ${scopeName(row)}${level}`;
}

// The Execution page at the scope — `?scope=&id=`, its one source of truth.
function activitiesHref(scope: ScopeRef): string {
  const query = new URLSearchParams({
    scope: scope.scopeLevel,
    ...(scope.scopeId !== null && { id: scope.scopeId }),
  });
  return `/activities?${query.toString()}`;
}
