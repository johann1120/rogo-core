// `cr:test`'s flags, and the combinations it refuses before anything runs (exit 2). Split out of
// `cr-test.ts` so the flags, their refusals and their exit code are pinned by a spec
// (`cr-test-args.spec.ts`, post-deploy-bench B.1) — the script itself runs a real stack.
//
// pnpm 11 forwards script arguments only after a `--`, and that `--` reaches us verbatim through
// `docker compose exec … tsx`; parseArgs would otherwise stop at it and reject `--scenario` as a
// stray positional. So every `--` is dropped first:
//   pnpm cr:test -- --scenario <name>

import { parseArgs } from 'node:util';

export const CR_TEST_OPTIONS = {
  scenario: { type: 'string' },
  repo: { type: 'string' },
  list: { type: 'boolean' },
  from: { type: 'string' },
  'no-drift': { type: 'boolean' },
  seed: { type: 'boolean' },
  until: { type: 'string' },
  'stop-after': { type: 'string' },
  repin: { type: 'string', multiple: true },
  producer: { type: 'string' },
  reviewer: { type: 'string' },
  // `--agent <activity>=<agent>`: one activity on one named headless agent for this run — a model
  // profile's per-activity handoff (post-deploy-bench 0.4). It wins over the scenario's own
  // `agents` entry for that activity (precedence: `pins.ts`).
  agent: { type: 'string', multiple: true },
  // `--bench-run <id>`: the bench run this child belongs to (post-deploy-bench 3.4). The child
  // prints a `ROGO-BENCH` line for every CR and intake it makes, as it makes it, and names the run
  // in its verdict.
  'bench-run': { type: 'string' },
} as const;

export type CrTestValues = ReturnType<typeof parseCrTestArgs>;

export function parseCrTestArgs(argv: readonly string[]) {
  return parseArgs({
    args: argv.filter((arg) => arg !== '--'),
    options: CR_TEST_OPTIONS,
  }).values;
}

// The one stop point there is: the stop a seeded start asks for (`/dev/seeds/:id/start`).
export const STOP_POINTS = ['detailed_design'] as const;

// A bench run id names a folder (`$DATA_DIR/bench/<id>/`).
const BENCH_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** `--agent a=b` flags as activity → agent name, or why one is malformed. */
export function agentFlagsOf(
  flags: readonly string[] | undefined,
): { agents: Map<string, string> } | { error: string } {
  const byActivity = new Map<string, string>();
  for (const flag of flags ?? []) {
    const at = flag.indexOf('=');
    const activity = flag.slice(0, at).trim();
    const agent = flag.slice(at + 1).trim();
    if (at <= 0 || activity === '' || agent === '') {
      return { error: `--agent takes <activity>=<agent>, not ${flag}` };
    }
    if (byActivity.has(activity)) return { error: `--agent names ${activity} twice` };
    byActivity.set(activity, agent);
  }
  return { agents: byActivity };
}

/** Why these flags cannot run together; null when they can. Every refusal exits 2. */
export function argsRefusal(values: CrTestValues): string | null {
  const stopAfter = values['stop-after'];
  if (stopAfter !== undefined && !(STOP_POINTS as readonly string[]).includes(stopAfter)) {
    return `--stop-after takes detailed_design, the one stop point there is — not ${stopAfter}`;
  }
  if (stopAfter !== undefined && values.from === undefined) {
    return '--stop-after needs --from: only a seeded start is given a stop';
  }
  if (values.until !== undefined && values.from !== undefined) {
    return '--until captures a seed from a fresh run: it does not take --from';
  }
  const agents = agentFlagsOf(values.agent);
  if ('error' in agents) return agents.error;
  const benchRun = values['bench-run'];
  if (benchRun !== undefined && !BENCH_RUN_ID.test(benchRun)) {
    return `--bench-run takes a run id ([A-Za-z0-9._-], at most 64), not ${benchRun}`;
  }
  return null;
}

// The exit codes: 0 PASS, CAPTURED or STOPPED; 1 FAIL (a verdict was printed); 2 refused before
// the run (bad flags, no such scenario, a seed that would not instantiate, a CR that took merge).
export const EXIT = { pass: 0, fail: 1, refused: 2 } as const;
