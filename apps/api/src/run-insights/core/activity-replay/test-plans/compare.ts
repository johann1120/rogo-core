import { selectionId, type Trial } from './batch.js';

function measure(values: (number | null)[]) {
  const known = values.filter((v): v is number => v !== null);
  const sum = known.reduce((a, b) => a + b, 0);
  return {
    n: known.length,
    missing: values.length - known.length,
    mean: known.length > 0 ? sum / known.length : null,
    total: known.length > 0 ? sum : null,
  };
}
function summarize(rows: Trial[], live: boolean) {
  const executed = live
    ? rows.filter((r) => r.status === 'completed' || r.status === 'failed')
    : [];
  return {
    count: rows.length,
    completion: measure(executed.map((r) => Number(r.status === 'completed'))),
    elapsed: measure(rows.map((r) => r.elapsedMs)),
    tokens: measure(rows.map((r) => r.tokens)),
    cost: measure(rows.map((r) => r.cost)),
    rows,
  };
}
function groups(rows: Trial[]) {
  const map = new Map<string, Trial[]>();
  for (const r of rows) {
    const key = selectionId(r.selection);
    const list = map.get(key) ?? [];
    list.push(r);
    map.set(key, list);
  }
  return map;
}
function paired(before: Trial[], after: Trial[], live: boolean) {
  const a = summarize(before, live),
    b = summarize(after, live);
  const digests = new Set([...before, ...after].map((r) => r.caseDigest));
  const comparable =
    before.length > 0 && after.length > 0 && digests.size === 1 && !digests.has(null);
  const change =
    comparable && a.completion.mean !== null && b.completion.mean !== null
      ? b.completion.mean - a.completion.mean
      : null;
  const delta = (left: number | null, right: number | null) =>
    comparable && left !== null && right !== null ? right - left : null;
  const differences = {
    elapsedMs: delta(a.elapsed.mean, b.elapsed.mean),
    cost: delta(a.cost.mean, b.cost.mean),
    tokens: delta(a.tokens.mean, b.tokens.mean),
  };
  return {
    before: a,
    after: b,
    comparable,
    change,
    differences,
    regression: change !== null && change < 0,
  };
}
export function compare(before: Trial[], after: Trial[], live = true) {
  const left = groups(before),
    right = groups(after);
  const pairs = [...new Set([...left.keys(), ...right.keys()])].map((key) =>
    paired(left.get(key) ?? [], right.get(key) ?? [], live),
  );
  const mean = (metric: (summary: ReturnType<typeof summarize>) => number | null) => {
    const eligible = pairs.filter(
      (p) => p.comparable && metric(p.before) !== null && metric(p.after) !== null,
    );
    return {
      scenarios: eligible.length,
      excluded: pairs.length - eligible.length,
      before: measure(eligible.map((p) => metric(p.before))).mean,
      after: measure(eligible.map((p) => metric(p.after))).mean,
    };
  };
  return {
    pairs,
    completion: mean((s) => s.completion.mean),
    elapsed: mean((s) => s.elapsed.mean),
    tokens: mean((s) => s.tokens.mean),
    cost: mean((s) => s.cost.mean),
    spend: { before: measure(before.map((r) => r.cost)), after: measure(after.map((r) => r.cost)) },
  };
}
