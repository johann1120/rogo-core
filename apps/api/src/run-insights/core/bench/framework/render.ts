// A report as Markdown, and two reports side by side (moved from `scripts/design-bench/report.ts`,
// post-deploy-bench 0.1). A report from before the move renders byte for byte as it did (the
// golden): every section added since — the run's identity, its profile, its seeds, its verdict,
// its steps' models — is printed only when the report carries it.

import { canonicalJson } from '../../../../shared/core/domain/content-digest.js';
import {
  type BenchProfile,
  type BenchReport,
  type CrInput,
  type CrNumbers,
  DEFAULT_PROFILE,
  type ScenarioSummary,
  type Spread,
  type VerdictRecord,
} from './domain.js';
import type { BenchSuite } from './ports.js';
import { spreadNamed } from './summary.js';

/** What a suite's report looks like: its heading and its summary metrics' names, in order. */
export interface ReportView {
  title: string;
  metrics: readonly string[];
  // More of one CR's numbers on its `## Runs` line (the suite's `runDetail`).
  runDetail?: (cr: CrNumbers) => string;
}

/** A suite's report view: its title, its summary metrics' names and its runs' detail. */
export function viewOf(
  suite: Pick<BenchSuite, 'title' | 'summaryMetrics' | 'runDetail'>,
): ReportView {
  return {
    title: suite.title,
    metrics: suite.summaryMetrics.map((metric) => metric.name),
    ...(suite.runDetail !== undefined && { runDetail: suite.runDetail }),
  };
}

function num(value: number | null): string {
  if (value === null) return '–';
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function spreadText(spread: Spread | undefined): string {
  if (spread?.median === undefined || spread.median === null) return '–';
  return spread.min === spread.max
    ? num(spread.median)
    : `${num(spread.median)} (${num(spread.min)}–${num(spread.max)})`;
}

function inputText(input: CrInput): string {
  return [
    `depth ${input.depth ?? '?'}`,
    `${input.requirementCount === null ? '?' : String(input.requirementCount)} req`,
    `target ${input.targetSha?.slice(0, 9) ?? '?'}`,
    `${String(input.documentProfile.length)} docs`,
  ].join(', ');
}

export function profileOf(report: BenchReport): BenchProfile {
  return report.profile ?? DEFAULT_PROFILE;
}

function profileText(profile: BenchProfile): string {
  const agents = Object.entries(profile.agents).map(([step, agent]) => `${step}=${agent}`);
  return [
    `profile ${profile.name}`,
    ...(profile.producer === null ? [] : [`producer ${profile.producer}`]),
    ...(profile.reviewer === null ? [] : [`reviewer ${profile.reviewer}`]),
    ...(profile.repin.length === 0 ? [] : [`repin ${profile.repin.join(', ')}`]),
    ...(agents.length === 0 ? [] : [`agents ${agents.join(', ')}`]),
  ].join(' · ');
}

function identityLines(report: BenchReport): string[] {
  const lines: string[] = [];
  const { run } = report;
  if (run !== undefined) {
    const build = run.expected?.buildId ?? run.observed.start?.buildId ?? null;
    lines.push(
      [
        `Run ${run.runId}`,
        `suite ${run.suite}`,
        `stack ${run.stack}`,
        `sha ${run.sha?.slice(0, 12) ?? '?'}`,
        `build ${build ?? '–'}`,
        ...(run.workingTree === null ? [] : [`tree ${run.workingTree.slice(0, 12)}`]),
      ].join(' · '),
    );
  }
  if (report.profile !== undefined) lines.push(profileText(report.profile));
  return lines.length === 0 ? [] : [...lines, ''];
}

function verdictLines(report: BenchReport): string[] {
  const { verdict } = report;
  if (verdict === undefined) return [];
  return ['', '## Verdict', '', ...verdictText(verdict)];
}

/** A verdict and every rule outcome that did not pass, as Markdown lines. */
export function verdictText(verdict: VerdictRecord): string[] {
  const reference =
    verdict.reference === null
      ? 'no reference: the relative rules were not applied'
      : `reference ${verdict.reference.runId} (${verdict.reference.label}, ${verdict.reference.date})`;
  const lines = [`**${verdict.verdict}** — ${verdict.reason} (${verdict.decidedBy}); ${reference}`];
  const told = verdict.outcomes.filter((outcome) => outcome.outcome !== 'pass');
  if (told.length > 0) lines.push('');
  for (const outcome of told) {
    const where = outcome.scenario === null ? '' : ` ${outcome.scenario}`;
    lines.push(`- ${outcome.outcome} ${outcome.rule}${where}: ${outcome.reason}`);
  }
  return lines;
}

function seedLines(report: BenchReport): string[] {
  if (report.seeds === undefined || report.seeds.length === 0) return [];
  const lines = ['', '## Seeds', ''];
  for (const seed of report.seeds) {
    const models = Object.entries(seed.execution)
      .map(([step, e]) => `${step} ${e.model ?? e.harness ?? '?'}`)
      .join(', ');
    const how = seed.built ? 'built by this run' : 'reused';
    const ran = models === '' ? '' : `; ${models}`;
    lines.push(
      `- ${seed.scenario}@${seed.boundary}: ${how}, captured ${seed.capturedAt} from CR-${String(seed.capturedFromCr)}${ran}`,
    );
  }
  return lines;
}

function executionLines(report: BenchReport): string[] {
  const ran = report.crs.filter((cr) => (cr.steps?.length ?? 0) > 0);
  if (ran.length === 0) return [];
  const lines = ['', '## Models', ''];
  for (const cr of ran) {
    const steps = (cr.steps ?? []).map((step) => {
      const parts = [step.harness, step.model, step.effort].filter((part) => part !== null);
      return `${step.activityType} ${step.agentName ?? step.agentId ?? '?'} (${parts.join(' ')})`;
    });
    lines.push(`- ${cr.scenario} CR-${String(cr.crNumber)}: ${steps.join('; ')}`);
  }
  return lines;
}

// The partial runs' numbers (0.6): a table of their own, printed only when a run failed and was
// measured, so a report without one renders as it did.
function partialLines(report: BenchReport): string[] {
  const partial = report.scenarios.filter((s) => s.partial !== undefined);
  if (partial.length === 0) return [];
  const names = partial[0]?.partial?.metrics.map((metric) => metric.name) ?? [];
  const lines = [
    '',
    '## Partial runs',
    '',
    'Failed drives, measured as far as they got: never in the medians above, never compared with completed work.',
    '',
    `| scenario | runs | ended at | ${names.join(' | ')} |`,
    `|---|---|---|${names.map(() => '---').join('|')}|`,
  ];
  for (const s of partial) {
    const p = s.partial;
    if (p === undefined) continue;
    const runs = `${String(p.runs - p.depthMismatched)}/${String(p.runs)}`;
    lines.push(
      `| ${s.scenario} (${s.expectedDepth}) | ${runs} | ${p.endedAt.join(', ')} | ${p.metrics.map((metric) => spreadText(metric.spread)).join(' | ')} |`,
    );
  }
  return lines;
}

function failureText(failure: BenchReport['failures'][number]): string {
  const at = failure.step === undefined ? '' : ` at ${failure.step}`;
  const typed = failure.cause === undefined ? '' : ` [${failure.cause}${at}]`;
  return `- ${failure.scenario}: ${failure.reason}${typed}`;
}

// One CR under `## Runs`: its input, design time, cost and rejected submits, the suite's detail,
// and whether it was left out (another depth) or summed apart (a failed drive's partial run).
function runLine(view: ReportView, cr: CrNumbers): string {
  const flag = cr.depthMatched ? '' : ' — **depth not the expected one: left out**';
  const at = cr.endedAt == null ? '' : ` at ${cr.endedAt}`;
  const partial = cr.completed === false ? ` — **failed${at}: partial, summed apart**` : '';
  const unpriced =
    (cr.unpricedSteps ?? 0) > 0 ? `, ${String(cr.unpricedSteps)} unpriced step(s)` : '';
  const detail = view.runDetail === undefined ? '' : `; ${view.runDetail(cr)}`;
  return `- ${cr.scenario} CR-${String(cr.crNumber)}: ${inputText(cr.input)}; ${num(cr.designWallMs / 60_000)} min, $${num(cr.costUsd)}${unpriced}, ${String(cr.rejectedSubmits)} rejected submits${detail}${partial}${flag}`;
}

/** The report as Markdown: per scenario, median (min–max) of every number; then every run. */
export function renderReport(view: ReportView, report: BenchReport): string {
  const names = view.metrics;
  const lines = [
    `# ${view.title} — ${report.label} (${report.date})`,
    '',
    ...identityLines(report),
    ...(report.smoke
      ? [
          '## Sample change request',
          '',
          report.smoke.landed && report.smoke.errors.length === 0 ? 'PASS' : 'FAIL',
          report.smoke.crId ?? 'No CR created',
          report.smoke.landed ?? 'No landed commit',
          ...(report.smoke.runs ?? []).map((run) => `- ${run.activity} — ${run.model}`),
          `${String(report.smoke.elapsedMs)} ms`,
          '',
        ]
      : []),
    `${String(report.runsPerScenario)} run(s) per scenario; median (min–max) over the runs whose depth matched.`,
    '',
    `| scenario | runs | ${names.join(' | ')} |`,
    `|---|---|${names.map(() => '---').join('|')}|`,
  ];
  for (const s of report.scenarios) {
    const runs = `${String(s.runs - s.depthMismatched)}/${String(s.runs)}`;
    lines.push(
      `| ${s.scenario} (${s.expectedDepth}) | ${runs} | ${s.metrics.map((metric) => spreadText(metric.spread)).join(' | ')} |`,
    );
  }
  lines.push(...partialLines(report), ...verdictLines(report), '', '## Runs', '');
  for (const cr of report.crs) lines.push(runLine(view, cr));
  if (report.failures.length > 0) {
    lines.push('', '## Failed', '');
    for (const failure of report.failures) lines.push(failureText(failure));
  }
  lines.push(...seedLines(report), ...executionLines(report));
  return `${lines.join('\n')}\n`;
}

function signed(value: number): string {
  const sign = value >= 0 ? '+' : '';
  return `${sign}${num(value)}`;
}

function inputsText(inputs: readonly CrInput[]): string {
  return inputs.map((input) => inputText(input)).join(' · ');
}

/**
 * Why two reports may not be compared (0.4): they ran on different model profiles. Null when they
 * may. A report from before profiles were recorded ran on the default one.
 */
export function comparisonRefusal(a: BenchReport, b: BenchReport): string | null {
  const left = profileOf(a);
  const right = profileOf(b);
  if (canonicalJson(left) === canonicalJson(right)) return null;
  return `${a.label} ran on ${profileText(left)}, ${b.label} on ${profileText(right)}: different models — pass --across-models to compare them anyway`;
}

/** Two reports side by side: per scenario and number, a's median, b's median and the change. */
export function renderComparison(
  view: ReportView,
  a: BenchReport,
  b: BenchReport,
  options: { acrossModels?: boolean } = {},
): string {
  const refusal = comparisonRefusal(a, b);
  if (refusal !== null && options.acrossModels !== true) throw new Error(refusal);
  const lines = [
    `# ${view.title} — ${a.label} (${a.date}) vs ${b.label} (${b.date})`,
    '',
    `| scenario | number | ${a.label} | ${b.label} | change |`,
    '|---|---|---|---|---|',
  ];
  const scenarios = [...new Set([...a.scenarios, ...b.scenarios].map((s) => s.scenario))].toSorted(
    (x, y) => x.localeCompare(y),
  );
  const find = (report: BenchReport, scenario: string): ScenarioSummary | undefined =>
    report.scenarios.find((s) => s.scenario === scenario);
  for (const scenario of scenarios) {
    const left = find(a, scenario);
    const right = find(b, scenario);
    for (const name of view.metrics) {
      const l = spreadNamed(left, name);
      const r = spreadNamed(right, name);
      const change =
        l?.median === undefined || l.median === null || r?.median === undefined || r.median === null
          ? '–'
          : signed(r.median - l.median);
      lines.push(`| ${scenario} | ${name} | ${spreadText(l)} | ${spreadText(r)} | ${change} |`);
    }
  }
  lines.push('', '## Inputs', '');
  for (const scenario of scenarios) {
    const left = find(a, scenario)?.inputs ?? [];
    const right = find(b, scenario)?.inputs ?? [];
    lines.push(
      `- ${scenario}: ${a.label} [${inputsText(left)}] — ${b.label} [${inputsText(right)}]`,
    );
  }
  if (refusal !== null) {
    lines.push(
      '',
      '## Different models',
      '',
      `- ${a.label}: ${profileText(profileOf(a))}`,
      `- ${b.label}: ${profileText(profileOf(b))}`,
    );
  }
  return `${lines.join('\n')}\n`;
}
