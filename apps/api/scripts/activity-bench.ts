import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { selectAttempt } from '../src/run-insights/core/activity-replay/manifest.js';
import { jobs, plan, scenario } from '../src/run-insights/core/activity-replay/test-plans/batch.js';
import { scrubSecrets } from '../src/shared/core/domain/secret-scrub.js';
import { Bank } from './activity-bench/bank.js';
import { development } from './activity-bench/development.js';
import {
  comparison,
  expand,
  experiment,
  inspectPreparation,
  inventory,
} from './activity-bench/experiments.js';
import { reconstruct, restoreImage } from './activity-bench/reconstruct.js';
import { acquire, matches } from './activity-bench/source.js';

const bank = new Bank(
  fileURLToPath(new URL('../../../../../_local/rogo-core/data/activity-replay', import.meta.url)),
);
const positive = z.coerce.number().int().positive();
function parse() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  const {
    values: v,
    positionals: [command, ref, target],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      from: { type: 'string' },
      repository: { type: 'string' },
      customer: { type: 'string' },
      uuid: { type: 'string' },
      cr: { type: 'string' },
      name: { type: 'string' },
      version: { type: 'string' },
      record: { type: 'string' },
      attempt: { type: 'string' },
      case: { type: 'string' },
      scenarios: { type: 'string' },
      trials: { type: 'string' },
      rounds: { type: 'string' },
      parallel: { type: 'string' },
      live: { type: 'boolean' },
    },
  });
  return { command, ref, target, v };
}
async function named({ command, ref, target, v }: ReturnType<typeof parse>) {
  const kind = command === 'plan' ? 'plan' : 'scenario';
  if (ref === 'list') return bank.list(kind);
  if (!target) throw new Error('Expected name or versioned reference');
  const version = positive.optional().parse(v.version);
  if (kind === 'scenario') return handleScenario(ref, target, v, version);
  return handlePlan(ref, target, v, version);
}
async function handleScenario(
  ref: string | undefined,
  target: string,
  v: ReturnType<typeof parse>['v'],
  version?: number,
) {
  const kind = 'scenario';
  const s = scenario.parse(
    ref === 'save'
      ? { case: v.case, record: v.record, attempt: positive.parse(v.attempt) }
      : await bank.get(kind, target),
  );
  const queue = single(s, v.trials, ref === 'save' ? s.case : target);
  if (ref === 'run') return experiment(bank, queue, positive.parse(v.parallel ?? 1), !!v.live);
  const { summary } = await inventory(bank, queue);
  if (ref === 'save') return { ...(await bank.save(kind, target, s, version)), ...summary };
  if (ref === 'inspect') return summary;
  throw new Error('Expected list, inspect, save or run');
}
async function handlePlan(
  ref: string | undefined,
  target: string,
  v: ReturnType<typeof parse>['v'],
  version?: number,
) {
  const kind = 'plan';
  const p = plan.parse(
    ref === 'save'
      ? {
          scenarios: v.scenarios?.split(','),
          trials: positive.parse(v.trials ?? 1),
          parallel: positive.parse(v.parallel ?? 1),
        }
      : await bank.get(kind, target),
  );
  const queue = await expand(bank, p);
  if (ref === 'run') return experiment(bank, queue, p.parallel, !!v.live);
  const { summary } = await inventory(bank, queue);
  if (ref === 'save') return { ...(await bank.save(kind, target, p, version)), ...summary };
  if (ref === 'inspect') return { plan: p, ...summary };
  throw new Error('Expected list, inspect, save or run');
}
function single(s: z.infer<typeof scenario>, trials?: string, name = s.case) {
  return jobs(
    { scenarios: [name], trials: positive.parse(trials ?? 1), parallel: 1 },
    new Map([[name, s]]),
  );
}
async function main() {
  const args = parse();
  const { command, ref, target, v } = args;
  if (command === 'pair') {
    if (!ref || !target || !v.live)
      throw new Error('Expected pair <developer-case> <reviewer-template> --live');
    const { runPair } = await import('./activity-bench/pair.js');
    return runPair(bank, ref, target, positive.max(5).parse(v.rounds ?? 2));
  }
  if (command === 'scenario' || command === 'plan') return named(args);
  if (command === 'compare' && ref && target) return comparison(bank, ref, target);
  if (command === 'runs') return bank.list('run');
  if (command === 'report' && ref) return bank.get('run', ref);
  if (command === 'run')
    return experiment(
      bank,
      single(
        scenario.parse({ case: ref, record: v.record, attempt: positive.parse(v.attempt) }),
        v.trials,
      ),
      positive.parse(v.parallel ?? 1),
      !!v.live,
    );
  return cases(args);
}
async function cases({ command, ref, v }: ReturnType<typeof parse>) {
  if (command === 'matches') return matches(v);
  if (command === 'capture' && v.from === 'development')
    return development(
      bank,
      z.string().parse(v.name),
      { cr: v.uuid, record: v.record, attempt: positive.parse(v.attempt) },
      positive.optional().parse(v.version),
    );
  if (command === 'capture')
    return acquire(bank, v, z.string().parse(v.name), positive.optional().parse(v.version));
  if (command === 'list') return { cases: await bank.list('case'), free: await bank.free() };
  if (!ref) throw new Error('Expected a versioned reference');
  if ((command === 'reconstruct' || command === 'restore') && v.live)
    throw new Error('Historical images are offline only');
  if (command === 'restore') return restoreImage(bank.root, ref);
  const saved = await bank.open(ref);
  if (command === 'inspect') return saved.manifest;
  if (command === 'verify')
    return { ref, attempts: saved.manifest.attempts.length, missing: saved.manifest.missing };
  const selected = selectAttempt(
    saved.manifest.attempts,
    z.uuid().parse(v.record),
    positive.parse(v.attempt),
  );
  if (command === 'reconstruct')
    return reconstruct(bank.root, saved, selected.id, selected.attempt);
  if (command === 'prepare') return inspectPreparation(saved, selected.id, selected.attempt);
  throw new Error('Unknown command');
}
try {
  process.stdout.write(`${JSON.stringify(await main(), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${scrubSecrets(errorMessage(error))}\n`);
  process.exitCode = 1;
}
