// A rule check (_plans/cr-retro/run-analysis-service.md, 5.4): one fixed question about a run,
// answered by code. Pure — it reads only its RecordView, no I/O, no clock — so the same record
// always gives the same answer (rule.rule-checks-are-pure). The checks themselves and the sets
// they are run in are the Run Audit Service's (`run-audit-service.md`, 2.0); a new one is a
// module, a registration line and an id in a new set version.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../../logger.js';
import { withRunContext } from '../../../../run-context.js';
import type { FindingDraft } from '../domain/finding.js';
import type { CheckRow } from '../domain/rules-answer.js';
import type { RecordView } from './record-view.js';

export type { CheckRow } from '../domain/rules-answer.js';

export interface CheckResult {
  status: 'pass' | 'fail' | 'not_applicable';
  findings: FindingDraft[];
  metrics?: Record<string, number>;
  // Table rows beside the metrics, for a check whose answer is a table (`run.numbers@1`).
  rows?: CheckRow[];
}

export interface RuleCheck {
  // Versioned: `documents.unanswered@1`.
  readonly id: string;
  readonly title: string;
  run(view: RecordView): CheckResult;
}

// One check on one record. A check that throws is a fault of the check, reported as `error`
// with no findings, never a failed analysis.
export interface CheckOutcome {
  recordId: string;
  checkId: string;
  status: CheckResult['status'] | 'error';
  findings: FindingDraft[];
  metrics: Record<string, number>;
  rows?: CheckRow[];
  error?: string;
}

export class CheckRegistry {
  private readonly checks = new Map<string, RuleCheck>();
  private readonly sets = new Map<string, readonly string[]>();

  register(check: RuleCheck): this {
    if (this.checks.has(check.id))
      throw new Error(`rule check "${check.id}" is already registered`);
    this.checks.set(check.id, check);
    return this;
  }

  // A named set (`audit@1`): the ids of registered checks, in the order they run. A set is
  // defined once and never changes; a new or changed check is a new set version.
  defineSet(name: string, ids: readonly string[]): this {
    if (this.sets.has(name)) throw new Error(`check set "${name}" is already defined`);
    if (ids.length === 0) throw new Error(`check set "${name}" names no rule check`);
    if (new Set(ids).size !== ids.length) {
      throw new Error(`check set "${name}" names a rule check twice`);
    }
    for (const id of ids) {
      if (!this.checks.has(id)) throw new Error(`check set "${name}" names no rule check "${id}"`);
    }
    this.sets.set(name, [...ids]);
    return this;
  }

  // A set name — exactly its checks, in its order — or a list of check ids. An unknown set, an
  // unknown id or nothing to run throws: an analysis of no check would pass as empty.
  resolve(spec: string | readonly string[]): RuleCheck[] {
    const ids = typeof spec === 'string' ? this.setIds(spec) : spec;
    if (ids.length === 0) throw new Error('no rule check to run');
    return ids.map((id) => {
      const check = this.checks.get(id);
      if (check === undefined) throw new Error(`no rule check "${id}"`);
      return check;
    });
  }

  private setIds(name: string): readonly string[] {
    const ids = this.sets.get(name);
    if (ids === undefined) throw new Error(`no check set "${name}"`);
    return ids;
  }

  all(): readonly RuleCheck[] {
    return [...this.checks.values()];
  }

  setNames(): readonly string[] {
    return [...this.sets.keys()];
  }
}

// Every check on every view; pure, so the same views give the same outcomes.
export function runChecks(
  views: readonly RecordView[],
  checks: readonly RuleCheck[],
): CheckOutcome[] {
  return views.flatMap((view) =>
    checks.map((check): CheckOutcome => {
      try {
        const result = check.run(view);
        return {
          recordId: view.recordId,
          checkId: check.id,
          status: result.status,
          findings: result.findings,
          metrics: result.metrics ?? {},
          ...(result.rows !== undefined && { rows: result.rows }),
        };
      } catch (error) {
        // The outcome keeps the message; the line keeps the error, in the record's CR frame.
        withRunContext({ changeRequestId: view.changeRequestId }, () => {
          getLogger().warn(
            { recordId: view.recordId, checkId: check.id, err: error },
            'run_audit.check.threw',
          );
        });
        return {
          recordId: view.recordId,
          checkId: check.id,
          status: 'error',
          findings: [],
          metrics: {},
          error: errorMessage(error),
        };
      }
    }),
  );
}
