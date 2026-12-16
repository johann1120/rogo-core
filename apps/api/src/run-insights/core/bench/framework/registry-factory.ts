// The bench registry's factory (post-deploy-bench 0.3), as the doer/reviewer framework's
// `createLevelRegistry` is for levels: the registered suites, measurers and budget rules put
// together, every cross-reference resolved when it is built — a suite naming a measurer or rule
// nobody registered, two of its measurers answering one field, an id under the wrong key: each
// fails the import, never a run. The registry file (`core/bench/registry.ts`) is the one place a
// suite, measurer or rule is added.

import type { BudgetEntry } from './config.js';
import type { CrNumbers } from './domain.js';
import type { AnyMeasurer, BenchSuite, BudgetRule, MeasureInput } from './ports.js';
import type { ResolvedBudget } from './verdict.js';

// Every CR's numbers start with these; a measurer may not answer them.
const BASE_FIELDS = ['scenario', 'crNumber', 'crId'] as const;

export interface BenchRegistry {
  suite(id: string): BenchSuite;
  suiteIds(): string[];
  /** One CR's numbers: the base fields, then each of the suite's measurers' fields in order. */
  numbersOf(suiteId: string, input: MeasureInput): CrNumbers;
  /** A config's budgets, each resolved to its rule and checked; throws naming every bad entry. */
  resolveBudgets(suiteId: string, entries: readonly BudgetEntry[]): ResolvedBudget[];
}

function keyed<T extends { id: string }>(kind: string, entries: Readonly<Record<string, T>>) {
  const map = new Map<string, T>();
  for (const [key, entry] of Object.entries(entries)) {
    if (entry.id !== key) throw new Error(`bench ${kind} registered as ${key} has id ${entry.id}`);
    map.set(key, entry);
  }
  return map;
}

function checkSuite(
  suite: BenchSuite,
  measurers: ReadonlyMap<string, AnyMeasurer>,
  rules: ReadonlyMap<string, BudgetRule>,
): void {
  const fields = new Map<string, string>(BASE_FIELDS.map((field) => [field, 'the base']));
  for (const id of suite.measurers) {
    const measurer = measurers.get(id);
    if (measurer === undefined) throw new Error(`bench suite ${suite.id} names measurer ${id}`);
    for (const field of measurer.fields) {
      const owner = fields.get(field);
      if (owner !== undefined) {
        throw new Error(`bench suite ${suite.id}: ${id} and ${owner} both answer ${field}`);
      }
      fields.set(field, id);
    }
  }
  for (const id of suite.rules) {
    if (!rules.has(id)) throw new Error(`bench suite ${suite.id} names budget rule ${id}`);
  }
  const names = suite.summaryMetrics.map((metric) => metric.name);
  const twice = names.find((name, at) => names.indexOf(name) !== at);
  if (twice !== undefined) throw new Error(`bench suite ${suite.id} lists metric ${twice} twice`);
}

export function createBenchRegistry(entries: {
  suites: Readonly<Record<string, BenchSuite>>;
  measurers: Readonly<Record<string, AnyMeasurer>>;
  rules: Readonly<Record<string, BudgetRule>>;
}): BenchRegistry {
  const suites = keyed('suite', entries.suites);
  const measurers = keyed('measurer', entries.measurers);
  const rules = keyed('budget rule', entries.rules);
  for (const suite of suites.values()) checkSuite(suite, measurers, rules);

  const suiteOf = (id: string): BenchSuite => {
    const suite = suites.get(id);
    if (suite === undefined) {
      throw new Error(`no bench suite ${id} (registered: ${[...suites.keys()].join(', ')})`);
    }
    return suite;
  };

  return {
    suite: suiteOf,
    suiteIds: () => [...suites.keys()],
    numbersOf(suiteId, input) {
      const numbers: Record<string, unknown> = {
        scenario: input.scenario.scenario,
        crNumber: input.timing.crNumber,
        crId: input.timing.crId,
      };
      for (const id of suiteOf(suiteId).measurers) {
        // Checked when the registry was built: every id is registered.
        Object.assign(numbers, measurers.get(id)?.measure(input));
      }
      // The suite's measurers answer every CrNumbers field (the framework spec holds each suite to
      // it); this is the one place the composed object is named by its type.
      return numbers as unknown as CrNumbers;
    },
    resolveBudgets(suiteId, budgetEntries) {
      const suite = suiteOf(suiteId);
      const metrics = new Set(suite.summaryMetrics.map((metric) => metric.name));
      const problems: string[] = [];
      const resolved: ResolvedBudget[] = [];
      budgetEntries.forEach((entry, at) => {
        const { rule: id, ...params } = entry;
        const rule = suite.rules.includes(id) ? rules.get(id) : undefined;
        if (rule === undefined) {
          problems.push(`budgets[${String(at)}]: suite ${suite.id} has no rule ${id}`);
          return;
        }
        const refusal = rule.check(params);
        if (refusal !== null) problems.push(`budgets[${String(at)}] ${id}: ${refusal}`);
        const metric = params['metric'];
        if (typeof metric === 'string' && !metrics.has(metric)) {
          problems.push(`budgets[${String(at)}] ${id}: suite ${suite.id} has no metric ${metric}`);
        }
        resolved.push({ rule, params });
      });
      if (problems.length > 0)
        throw new Error(`the bench budgets are not valid — ${problems.join('; ')}`);
      return resolved;
    },
  };
}
