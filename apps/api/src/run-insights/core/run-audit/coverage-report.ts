// The coverage gauge across runs (design-review-convergence 7.10): do we need more `_rogo/`
// documents? Read from the latest audits' rows (`run_insights.v_coverage`, `v_obligation_ledger`) and,
// when given, the repository's catalog as it is now. Pure: rows in, a report out. Four answers:
//
//   uncovered   areas and files the runs changed that no `must`/`explain` obligation of a
//               document scoped to them reached — where a document may be missing. With the
//               catalog, one the catalog now covers (through the area hierarchy, or a document
//               added since) is said so instead of reported missing.
//   off-list    review findings no obligation covers — questions, suggestions, a person's kept
//               blocking finding, and the blocking findings the gate refused — grouped by area and
//               concern. A group recurring across runs is a candidate rule.
//   dead        obligations always answered `not_applicable` and never disputed — and, with the
//               catalog, owed obligations no run was ever given.
//   level drift `explain` obligations never disputed (a guideline in practice) or disputed often
//               (a `must` in practice).
//
// It proposes nothing itself: the `rogo-documents` skill reads it and proposes documents, and the
// repository's owner authors them (`skills/rogo-documents/SKILL.md`, "Coverage").

import { isUnder } from '@rogo/api-schemas/primitives';

// A group of off-list findings is a candidate rule from this many change requests and findings.
export const CANDIDATE_MIN_CRS = 2;
export const CANDIDATE_MIN_FINDINGS = 3;
// An obligation is judged dead, or drifting, only after this many runs were given it.
export const MIN_RUNS = 3;
// An `explain` obligation disputed in at least this share of its runs is drifting toward `must`.
export const OFTEN_DISPUTED_SHARE = 0.5;
const EXAMPLES = 3;

export interface CoverageInput {
  changeRequestId: string;
  crNumber: number;
  kind: string;
  key: string;
  activityType: string | null;
  area: string | null;
  concern: string | null;
  weight: string | null;
  detail: string | null;
  uncovered: boolean | null;
}

// Per producer and obligation, from the final record of each producer chain across runs.
export interface ObligationStats {
  producer: string;
  obligationId: string;
  documentId: string;
  level: string | null;
  runs: number;
  notApplicable: number;
  disputes: number;
  resolved: number;
  disputedAtSeal: number;
}

// One obligation of the catalog as it is now, with its document's scope.
export interface CatalogObligation {
  id: string;
  documentId: string;
  level: string;
  functionalAreas: readonly string[];
  paths: readonly string[];
  excludePaths: readonly string[];
}

export interface CatalogFacts {
  obligations: readonly CatalogObligation[];
  // The area ids that meet one (itself, its ancestors and descendants), from the code map.
  meets: (area: string) => readonly string[];
}

export interface UncoveredCode {
  kind: 'area' | 'path';
  key: string;
  crNumbers: number[];
  // With the catalog: the documents that now reach it; empty when none does.
  coveredNowBy: string[] | null;
}

export interface OffListGroup {
  area: string | null;
  concern: string | null;
  findings: number;
  refused: number;
  crNumbers: number[];
  weights: Record<string, number>;
  examples: string[];
  candidate: boolean;
}

export interface DeadObligation {
  obligationId: string;
  documentId: string;
  level: string | null;
  runs: number;
  why: 'always_not_applicable' | 'never_given';
}

export interface LevelDrift {
  obligationId: string;
  documentId: string;
  runs: number;
  disputes: number;
  drift: 'never_disputed' | 'often_disputed';
}

export interface CoverageReport {
  changeRequests: number;
  uncovered: UncoveredCode[];
  offList: OffListGroup[];
  dead: DeadObligation[];
  drift: LevelDrift[];
}

// Every level a doer answers (verified-review-cycle 4.5): all but `guideline`.
function isOwedLevel(level: string | null): boolean {
  return level !== null && level !== 'guideline';
}

function coveringNow(kind: 'area' | 'path', key: string, catalog: CatalogFacts): string[] {
  const reaching = catalog.obligations.filter((obligation) => {
    if (!isOwedLevel(obligation.level)) return false;
    if (kind === 'area') {
      const meeting = new Set(catalog.meets(key));
      return obligation.functionalAreas.some((area) => meeting.has(area));
    }
    // Under a path is `isUnder`, as the gate's selector (`select.ts`) and the audit's own
    // `scopeHasPath` read it.
    if (obligation.excludePaths.some((prefix) => isUnder(key, prefix))) return false;
    return obligation.paths.some((prefix) => isUnder(key, prefix));
  });
  return [...new Set(reaching.map((o) => o.documentId))].toSorted((a, b) => a.localeCompare(b));
}

function sortedNumbers(values: Iterable<number>): number[] {
  return [...new Set(values)].toSorted((a, b) => a - b);
}

function uncoveredOf(
  rows: readonly CoverageInput[],
  catalog: CatalogFacts | null,
): UncoveredCode[] {
  const byKey = new Map<string, { kind: 'area' | 'path'; key: string; crs: Set<number> }>();
  for (const row of rows) {
    if ((row.kind !== 'area' && row.kind !== 'path') || row.uncovered !== true) continue;
    const id = `${row.kind}\n${row.key}`;
    const entry = byKey.get(id) ?? { kind: row.kind, key: row.key, crs: new Set<number>() };
    entry.crs.add(row.crNumber);
    byKey.set(id, entry);
  }
  return [...byKey.values()]
    .map((entry) => ({
      kind: entry.kind,
      key: entry.key,
      crNumbers: sortedNumbers(entry.crs),
      coveredNowBy: catalog === null ? null : coveringNow(entry.kind, entry.key, catalog),
    }))
    .toSorted(
      (a, b) =>
        b.crNumbers.length - a.crNumbers.length ||
        a.kind.localeCompare(b.kind) ||
        a.key.localeCompare(b.key),
    );
}

function offListOf(rows: readonly CoverageInput[]): OffListGroup[] {
  const groups = new Map<
    string,
    {
      area: string | null;
      concern: string | null;
      findings: number;
      refused: number;
      crs: Set<string>;
      numbers: Set<number>;
      weights: Map<string, number>;
      examples: string[];
    }
  >();
  for (const row of rows) {
    if (row.kind !== 'off_list' && row.kind !== 'refused') continue;
    const id = `${row.area ?? ''}\n${row.concern ?? ''}`;
    const group = groups.get(id) ?? {
      area: row.area,
      concern: row.concern,
      findings: 0,
      refused: 0,
      crs: new Set<string>(),
      numbers: new Set<number>(),
      weights: new Map<string, number>(),
      examples: [],
    };
    if (row.kind === 'refused') group.refused += 1;
    else group.findings += 1;
    group.crs.add(row.changeRequestId);
    group.numbers.add(row.crNumber);
    const weight = row.weight ?? 'unknown';
    group.weights.set(weight, (group.weights.get(weight) ?? 0) + 1);
    if (row.detail !== null && group.examples.length < EXAMPLES) group.examples.push(row.detail);
    groups.set(id, group);
  }
  return [...groups.values()]
    .map((group) => ({
      area: group.area,
      concern: group.concern,
      findings: group.findings,
      refused: group.refused,
      crNumbers: sortedNumbers(group.numbers),
      weights: Object.fromEntries(
        [...group.weights.entries()].toSorted(([a], [b]) => a.localeCompare(b)),
      ),
      examples: group.examples,
      candidate:
        group.crs.size >= CANDIDATE_MIN_CRS &&
        group.findings + group.refused >= CANDIDATE_MIN_FINDINGS,
    }))
    .toSorted(
      (a, b) =>
        Number(b.candidate) - Number(a.candidate) ||
        b.findings + b.refused - (a.findings + a.refused) ||
        (a.area ?? '').localeCompare(b.area ?? '') ||
        (a.concern ?? '').localeCompare(b.concern ?? ''),
    );
}

interface PerObligation {
  obligationId: string;
  documentId: string;
  level: string | null;
  runs: number;
  notApplicable: number;
  disputes: number;
}

// Per obligation, summed over the producers given it.
function perObligation(stats: readonly ObligationStats[]): PerObligation[] {
  const byId = new Map<string, PerObligation>();
  for (const row of stats) {
    const entry = byId.get(row.obligationId) ?? {
      obligationId: row.obligationId,
      documentId: row.documentId,
      level: row.level,
      runs: 0,
      notApplicable: 0,
      disputes: 0,
    };
    entry.runs += row.runs;
    entry.notApplicable += row.notApplicable;
    entry.disputes += row.disputes;
    entry.level ??= row.level;
    byId.set(row.obligationId, entry);
  }
  return [...byId.values()].toSorted((a, b) => a.obligationId.localeCompare(b.obligationId));
}

function deadOf(all: readonly PerObligation[], catalog: CatalogFacts | null): DeadObligation[] {
  const dead: DeadObligation[] = all
    .filter(
      (o) =>
        isOwedLevel(o.level) &&
        o.runs >= MIN_RUNS &&
        o.notApplicable === o.runs &&
        o.disputes === 0,
    )
    .map((o) => ({
      obligationId: o.obligationId,
      documentId: o.documentId,
      level: o.level,
      runs: o.runs,
      why: 'always_not_applicable',
    }));
  if (catalog === null) return dead;
  const given = new Set(all.map((o) => o.obligationId));
  const givenDocuments = new Set(all.map((o) => o.documentId));
  for (const obligation of catalog.obligations) {
    if (!isOwedLevel(obligation.level) || given.has(obligation.id)) continue;
    // A document answered as a whole on records from before the ledger was given.
    if (givenDocuments.has(obligation.documentId) && !obligation.id.includes('#')) continue;
    dead.push({
      obligationId: obligation.id,
      documentId: obligation.documentId,
      level: obligation.level,
      runs: 0,
      why: 'never_given',
    });
  }
  return dead.toSorted(
    (a, b) => a.why.localeCompare(b.why) || a.obligationId.localeCompare(b.obligationId),
  );
}

function driftOf(all: readonly PerObligation[]): LevelDrift[] {
  return all.flatMap((o): LevelDrift[] => {
    if (o.level !== 'explain' || o.runs < MIN_RUNS) return [];
    const base = {
      obligationId: o.obligationId,
      documentId: o.documentId,
      runs: o.runs,
      disputes: o.disputes,
    };
    if (o.disputes === 0) return [{ ...base, drift: 'never_disputed' }];
    if (o.disputes / o.runs >= OFTEN_DISPUTED_SHARE) return [{ ...base, drift: 'often_disputed' }];
    return [];
  });
}

export function coverageReport(input: {
  coverage: readonly CoverageInput[];
  stats: readonly ObligationStats[];
  catalog?: CatalogFacts | null;
}): CoverageReport {
  const catalog = input.catalog ?? null;
  const all = perObligation(input.stats);
  return {
    changeRequests: new Set(input.coverage.map((row) => row.changeRequestId)).size,
    uncovered: uncoveredOf(input.coverage, catalog),
    offList: offListOf(input.coverage),
    dead: deadOf(all, catalog),
    drift: driftOf(all),
  };
}

function crs(numbers: readonly number[]): string {
  return numbers.map((n) => `CR-${String(n)}`).join(', ');
}

function section(title: string, body: readonly string[]): string[] {
  return ['', title, ...(body.length === 0 ? ['  none'] : body)];
}

function uncoveredLines(report: CoverageReport): string[] {
  return report.uncovered.map((code) => {
    let now = '';
    if (code.coveredNowBy !== null) {
      now =
        code.coveredNowBy.length === 0
          ? ' · no document reaches it now'
          : ` · reached now by ${code.coveredNowBy.join(', ')}`;
    }
    return `  ${code.kind.padEnd(5)} ${code.key}  (${crs(code.crNumbers)})${now}`;
  });
}

function offListLines(report: CoverageReport): string[] {
  return report.offList.flatMap((group) => {
    const weights = Object.entries(group.weights)
      .map(([weight, n]) => `${weight} ${String(n)}`)
      .join(', ');
    const head =
      `  ${group.candidate ? 'CANDIDATE RULE  ' : ''}${group.area ?? '(no area)'} · ${group.concern ?? '(no concern)'}: ` +
      `${String(group.findings)} findings, ${String(group.refused)} refused (${weights}) in ${crs(group.crNumbers)}`;
    return [head, ...group.examples.map((example) => `      - ${example}`)];
  });
}

function deadLines(report: CoverageReport): string[] {
  return report.dead.map((dead) => {
    const why =
      dead.why === 'never_given'
        ? 'never given to any run'
        : `not applicable in all ${String(dead.runs)} runs, never disputed`;
    return `  ${dead.obligationId} (${dead.level ?? '?'}): ${why}`;
  });
}

function driftLines(report: CoverageReport): string[] {
  return report.drift.map((drift) => {
    const what =
      drift.drift === 'never_disputed'
        ? `explain, never disputed in ${String(drift.runs)} runs — a guideline in practice?`
        : `explain, disputed ${String(drift.disputes)} times in ${String(drift.runs)} runs — a must in practice?`;
    return `  ${drift.obligationId}: ${what}`;
  });
}

/** The report as `pnpm documents:coverage` prints it. */
export function renderCoverageReport(report: CoverageReport): string {
  return [
    `Coverage over ${String(report.changeRequests)} audited change requests`,
    ...section(`UNCOVERED CODE (${String(report.uncovered.length)})`, uncoveredLines(report)),
    ...section(
      `OFF-LIST FINDINGS (${String(report.offList.length)} groups by area · concern)`,
      offListLines(report),
    ),
    ...section(`DEAD OBLIGATIONS (${String(report.dead.length)})`, deadLines(report)),
    ...section(`LEVEL DRIFT (${String(report.drift.length)})`, driftLines(report)),
  ].join('\n');
}
