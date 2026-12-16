// G4 (prod drift, pure core) — behavioural baselines per
// (activityType, agentId, promptHash, model) and N-σ deviation detection. The
// join keys are exactly what G2 records on every run, so "the same prompt+model
// started behaving differently" (tokens/turn, numTurns, tool-mix, approve ratio)
// becomes a query, attributable to the exact prompt/model revision. A script
// feeds it real run records from the DB; this module is the pure math.

export interface AgentRunRecord {
  activityType: string;
  agentId: string;
  promptHash: string;
  model: string;
  // Numeric behavioural metrics: tokensInput, tokensOutput, numTurns, etc.
  metrics: Record<string, number>;
}

export interface MetricBaseline {
  mean: number;
  stddev: number;
  n: number;
}

export interface BehaviorBaseline {
  key: string;
  n: number;
  metrics: Record<string, MetricBaseline>;
}

export interface DriftFinding {
  metric: string;
  observed: number;
  mean: number;
  stddev: number;
  sigma: number;
}

export function behaviorKey(r: {
  activityType: string;
  agentId: string;
  promptHash: string;
  model: string;
}): string {
  return `${r.activityType}|${r.agentId}|${r.promptHash}|${r.model}`;
}

function summarize(values: number[]): MetricBaseline {
  const n = values.length;
  const mean = n === 0 ? 0 : values.reduce((a, b) => a + b, 0) / n;
  const variance = n === 0 ? 0 : values.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return { mean, stddev: Math.sqrt(variance), n };
}

export function computeBaselines(records: AgentRunRecord[]): Map<string, BehaviorBaseline> {
  const byKey = new Map<string, AgentRunRecord[]>();
  for (const r of records) {
    const k = behaviorKey(r);
    const list = byKey.get(k) ?? [];
    list.push(r);
    byKey.set(k, list);
  }

  const out = new Map<string, BehaviorBaseline>();
  for (const [key, group] of byKey) {
    const metricNames = new Set<string>();
    for (const r of group) for (const m of Object.keys(r.metrics)) metricNames.add(m);
    const metrics = Object.fromEntries(
      [...metricNames].map((name) => [
        name,
        summarize(group.map((r) => metricValue(r.metrics, name))),
      ]),
    );
    out.set(key, { key, n: group.length, metrics });
  }
  return out;
}

// Read a metric by name. `name` is a metric-name string derived from the
// records, never user input.
function metricValue(metrics: Record<string, number>, name: string): number {
  // eslint-disable-next-line security/detect-object-injection -- name is a metric key from the data
  return metrics[name] ?? 0;
}

// Flags metrics in `observation` that deviate from the baseline by >= `sigma`
// standard deviations. A zero-stddev baseline (a constant) flags ANY change.
export function detectDrift(
  baseline: BehaviorBaseline,
  observation: Record<string, number>,
  sigma: number,
): DriftFinding[] {
  const findings: DriftFinding[] = [];
  for (const [metric, observed] of Object.entries(observation)) {
    // eslint-disable-next-line security/detect-object-injection -- metric is a metric key from the observation
    const b = baseline.metrics[metric];
    if (b === undefined) continue;
    const delta = Math.abs(observed - b.mean);
    if (b.stddev === 0) {
      if (delta > 0) {
        findings.push({
          metric,
          observed,
          mean: b.mean,
          stddev: 0,
          sigma: Number.POSITIVE_INFINITY,
        });
      }
      continue;
    }
    const z = delta / b.stddev;
    if (z >= sigma) {
      findings.push({ metric, observed, mean: b.mean, stddev: b.stddev, sigma: z });
    }
  }
  return findings;
}
