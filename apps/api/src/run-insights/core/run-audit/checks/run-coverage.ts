// `run.coverage@1` (`audit@4`, design-review-convergence 7.10): never fails. The coverage gauge's
// rows for one run (`coverage.ts`): the areas and files the change touched with the obligations
// scoped to each, and the review findings no obligation covers. Grafana's *Coverage* dashboard and
// `pnpm documents:coverage` read them across runs (`run_insights.v_coverage`).

import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import { coverageOf, functionalAreaListFactsOf } from './coverage.js';

export const runCoverage: AuditCheck = {
  id: 'run.coverage@1',
  title: 'Coverage: changed code no obligation reached, findings no obligation covers',
  severity: 'advisory',
  run(view) {
    const facts = coverageOf(view);
    const rows: CheckRow[] = facts.map((fact) => ({ ...fact }));
    const count = (kind: string) => facts.filter((f) => f.kind === kind).length;
    return {
      status: 'pass',
      findings: [],
      metrics: {
        rows: rows.length,
        uncovered: facts.filter((f) => f.uncovered === true).length,
        offList: count('off_list'),
        refused: count('refused'),
      },
      rows,
    };
  },
};

// `run.coverage@2` (`audit@9`, _plans/mvp-rework/15-functional-domain-gates.md, "Drift"): `@1`'s
// rows, and the change request's functional area list's drift — each id a revision added or
// dropped, by the stage or person that revised it, and each functional area the change landed in
// that the last list misses. Never fails.
export const runCoverageV2: AuditCheck = {
  id: 'run.coverage@2',
  title:
    'Coverage: changed code no obligation reached, findings no obligation covers, functional area list drift',
  severity: 'advisory',
  run(view) {
    const facts = [...coverageOf(view), ...functionalAreaListFactsOf(view)];
    const rows: CheckRow[] = facts.map((fact) => ({ ...fact }));
    const count = (kind: string) => facts.filter((f) => f.kind === kind).length;
    return {
      status: 'pass',
      findings: [],
      metrics: {
        rows: rows.length,
        uncovered: facts.filter((f) => f.uncovered === true).length,
        offList: count('off_list'),
        refused: count('refused'),
        functionalAreasAdded: count('fa_added'),
        functionalAreasDropped: count('fa_dropped'),
        functionalAreasMissed: count('fa_off_list'),
      },
      rows,
    };
  },
};
