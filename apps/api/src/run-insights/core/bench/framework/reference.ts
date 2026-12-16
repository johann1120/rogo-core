// Which earlier report a run is judged against (post-deploy-bench 2.3), and how a label, a SHA or a
// run id names one stored run (1.3). Pure: the store lists, this chooses.
//
// The comparison key is the suite, its config version, the model profile (the agents every step
// is pinned to — what the stack resolves to models) and the scenarios the run requires. The
// reference is the newest earlier run with the same key whose verdict was green, chosen — frozen —
// before the run starts. A seed is input identity too, but it is only known per scenario once the
// seed keeper has run, so it is held per scenario instead: a relative rule does not apply to a
// scenario whose seed is not the reference's (`rules/relative-median.ts`).

import { canonicalJson, shortDigest } from '../../../../shared/core/domain/content-digest.js';
import type { BenchProfile } from './domain.js';
import type { StoredRun } from './ports.js';

export function comparisonKeyOf(parts: {
  suite: string;
  configVersion: string;
  profile: BenchProfile;
  scenarios: readonly string[];
}): string {
  return shortDigest(
    canonicalJson({ ...parts, scenarios: parts.scenarios.toSorted((a, b) => a.localeCompare(b)) }),
    16,
  );
}

export type ReferenceChoice =
  | { kind: 'chosen'; run: StoredRun; why: string }
  | { kind: 'none'; why: string }
  | { kind: 'refused'; why: string };

function newestFirst(runs: readonly StoredRun[]): StoredRun[] {
  return runs.toSorted((a, b) => b.writtenAt.localeCompare(a.writtenAt));
}

/** The stored run `query` names: a run id, else the newest run of that label, else of that SHA. */
export function resolveRun(runs: readonly StoredRun[], query: string): StoredRun | null {
  const ordered = newestFirst(runs);
  return (
    ordered.find((run) => run.runId === query) ??
    ordered.find((run) => run.label === query) ??
    ordered.find((run) => run.sha !== null && query.length >= 7 && run.sha.startsWith(query)) ??
    null
  );
}

/** How a suite's config picks its reference (`SuiteConfig.reference`). */
export type ReferencePolicy = 'newest-green' | 'explicit';

// The run `--reference <override>` names: by run id, label or SHA — by exact run id alone when the
// suite's reference is explicit — refused when it names none or was measured on another key.
function namedReference(
  earlier: readonly StoredRun[],
  override: string,
  key: string,
  explicit: boolean,
): ReferenceChoice {
  const named = explicit
    ? (earlier.find((run) => run.runId === override) ?? null)
    : resolveRun(earlier, override);
  if (named === null) {
    if (!explicit) return { kind: 'refused', why: `--reference ${override} names no stored run` };
    const byName = resolveRun(earlier, override);
    const hint = byName === null ? '' : ` (it is not a run id; did you mean run ${byName.runId}?)`;
    return {
      kind: 'refused',
      why: `--reference ${override} is no stored run id: this suite is judged against a run named by its exact id${hint}`,
    };
  }
  if (named.comparisonKey !== key) {
    return {
      kind: 'refused',
      why: `--reference ${override} is run ${named.runId}, measured on another suite, config, profile or scenario set (key ${named.comparisonKey ?? 'none'}, this run ${key})`,
    };
  }
  return { kind: 'chosen', run: named, why: `named by --reference ${override}` };
}

/**
 * The reference for a run with `key`, among the runs stored before it started. `override`
 * (`--reference <run-id|label|sha>`) names one instead, and is refused when its key differs or it
 * names nothing. Its verdict does not matter: a named reference is judged against as it is (a red
 * `before` is the baseline an `after` is measured against).
 *
 * Under the `explicit` policy (plan-review-on-the-shared-doer-reviewer-base 7.1) nothing is picked
 * by itself — a run with no `--reference` has none, and the relative rules say so — and the
 * override is a run id, exactly: a label or SHA names a run by accident of what was stored last.
 */
export function chooseReference(
  runs: readonly StoredRun[],
  args: { key: string; runId: string; override?: string; policy?: ReferencePolicy },
): ReferenceChoice {
  const earlier = runs.filter((run) => run.runId !== args.runId);
  const explicit = args.policy === 'explicit';
  if (args.override !== undefined)
    return namedReference(earlier, args.override, args.key, explicit);
  if (explicit) {
    return {
      kind: 'none',
      why: 'this suite picks no reference by itself: name one with --reference <run-id>',
    };
  }
  const green = newestFirst(earlier).find(
    (run) => run.comparisonKey === args.key && run.verdict === 'green',
  );
  return green === undefined
    ? { kind: 'none', why: 'no earlier green run with this comparison key' }
    : { kind: 'chosen', run: green, why: 'the newest earlier green run with this comparison key' };
}
