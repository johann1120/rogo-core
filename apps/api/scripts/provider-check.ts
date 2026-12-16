// Proves a provider works before any agent runs on it (R28;
// _plans/llm-provider-design/design.md, D11): its probe, what it lists, then
// one real headless turn on each of its enabled model entries, each on the
// entry's own key, credential and effort. An entry on one of its kind's
// decision wires (System One) is a decision model: no harness runs it, so it is
// listed `decision model — checked by pnpm decide:try` and sent nothing here
// (_plans/jev/jev-openrouter-and-fallback.md 1.5). Run where the agents run —
// normally the api container, through the root script:
//
//   pnpm provider:check openrouter
//   pnpm provider:check -- splash
//
// It generalises `pnpm harness:smoke`, which stays for a model no entry
// describes. The rows are this environment's, read through the registry; the
// key is this box's. Exits 1 on any failure, 2 on a usage error.
import { parseArgs } from 'node:util';

import {
  type DiscoveredModel,
  EFFORT_RUNGS,
  type Effort,
  harnessIdSchema,
  type Wire,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import {
  type HarnessId,
  harnessCapabilities,
} from '../src/agent-execution/core/domain/execution-profile.js';
import type { ErrorClass } from '../src/models/core/domain/providers/errors.js';
import { providerKind } from '../src/models/core/domain/providers/kinds.js';
import {
  type ModelEntryRecord,
  modelRefOf,
  PROVIDER_ID,
  type ProviderRecord,
  providerKeyEnv,
} from '../src/models/core/domain/providers/provider.js';
import { providerStanding } from '../src/models/core/domain/providers/readiness.js';
import type { ProviderRows } from '../src/models/core/domain/providers/route.js';
import { getProviderDiscovery } from '../src/models/core/ports/ProviderDiscovery.port.js';
import { getProviderProbe } from '../src/models/core/ports/ProviderProbe.port.js';
import { getProviderRegistry } from '../src/models/core/ports/ProviderRegistry.port.js';
import { runPongTurn } from './harness-turn.js';

const USAGE = 'usage: pnpm provider:check <provider id>';

export class UsageError extends Error {
  constructor(message: string) {
    super(`${message}\n${USAGE}`);
    this.name = 'UsageError';
  }
}

// pnpm forwards the `--` separator to the script; parseArgs would read every
// flag after it as a positional, so it goes first.
export function parseProviderCheckArgs(argv: readonly string[]): { providerId: string } {
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  let positionals: string[];
  try {
    ({ positionals } = parseArgs({ args, options: {}, allowPositionals: true, strict: true }));
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
  const [providerId, ...rest] = positionals;
  if (providerId === undefined) throw new UsageError('name the provider to check.');
  if (rest.length > 0) {
    throw new UsageError(`one provider at a time, got: ${positionals.join(' ')}`);
  }
  if (!PROVIDER_ID.test(providerId)) {
    throw new UsageError(`'${providerId}' is not a provider id (lowercase [a-z0-9_]).`);
  }
  return { providerId };
}

export type CheckTarget =
  | { readonly provider: ProviderRecord; readonly baseURL: string }
  | { readonly refused: string };

// The provider to check, or why it cannot be checked here: the same standing
// the `providers` readiness check reads, so the two never disagree.
export function checkTarget(rows: ProviderRows, providerId: string, keySet: boolean): CheckTarget {
  const provider = rows.providers.find((p) => p.id === providerId);
  if (provider === undefined) {
    const declared = rows.providers.map((p) => p.id).toSorted((a, b) => a.localeCompare(b));
    const named = declared.length === 0 ? '(none)' : declared.join(', ');
    return { refused: `no provider row has id '${providerId}'. Declared: ${named}.` };
  }
  const standing = providerStanding(provider, keySet);
  return standing.ready
    ? { provider, baseURL: standing.baseURL }
    : { refused: `provider '${providerId}': ${standing.says}.` };
}

// The harness a turn runs on: the first that runs headless over the entry's
// wire, by what each declares — no harness is named here.
export function harnessFor(wire: Wire): HarnessId | null {
  return (
    harnessIdSchema.options.find((id) => {
      const can = harnessCapabilities(id);
      return can.modes.includes('headless') && can.modelApis.includes(wire);
    }) ?? null
  );
}

const EFFORT_CEILING: Effort = 'high';
const rung = (effort: Effort): number => EFFORT_RUNGS.indexOf(effort);

// The effort a proving turn asks for: the entry's highest level up to `high`
// — enough to show the provider takes its reasoning setting, without paying
// for `max` on a one-word answer. An entry that states no levels gets none
// sent, as a run on it would. An entry whose every level is above `high` gets
// its lowest.
export function turnEffort(
  levels: readonly Effort[],
  harnessEfforts: readonly Effort[],
): Effort | undefined {
  const usable = levels
    .filter((level) => harnessEfforts.includes(level))
    .toSorted((a, b) => rung(a) - rung(b));
  if (usable.length === 0) return undefined;
  const upToCeiling = usable.filter((level) => rung(level) <= rung(EFFORT_CEILING));
  return upToCeiling.at(-1) ?? usable[0];
}

// The class a thrown run carries, on the error or a cause it wraps. A harness
// that classifies only in its `harness.run.error` log line leaves `unknown`
// here; the message beside it still carries the provider's own text.
export function errorClassOf(error: unknown): ErrorClass {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const carried: unknown = (current as Error & { errorClass?: unknown }).errorClass;
    // A `HeadlessRunError` says `unknown` when it was not told a class; the
    // cause it wraps may know better.
    if (typeof carried === 'string' && carried !== 'unknown') return carried as ErrorClass;
    current = current.cause;
  }
  return 'unknown';
}

const EXCERPT = 160;

export function excerpt(text: string): string {
  const flat = text.replaceAll(/\s+/g, ' ').trim();
  return flat.length <= EXCERPT ? flat : `${flat.slice(0, EXCERPT - 1)}…`;
}

export interface TurnOutcome {
  readonly durationMs: number;
  readonly finalText?: string;
  readonly error?: unknown;
}

// One entry's line: what discovery said of it, and how its turn went. `listed`
// is null when discovery failed; an entry that is not listed is not a failure
// on its own — an OpenRouter preset never is — the turn is the proof.
export interface EntrySummary {
  readonly servedName: string;
  readonly model: string;
  readonly harness: HarnessId | null;
  readonly effort: Effort | null;
  readonly listed: boolean | null;
  readonly listedWindow: number | null;
  readonly entryWindow: number | null;
  readonly turn: 'PASS' | 'FAIL';
  readonly durationMs: number;
  readonly finalText: string;
  readonly errorClass?: ErrorClass;
  readonly error?: string;
}

export function entrySummary(input: {
  readonly entry: ModelEntryRecord;
  readonly harness: HarnessId | null;
  readonly effort: Effort | undefined;
  readonly models: readonly DiscoveredModel[] | null;
  readonly outcome: TurnOutcome;
}): EntrySummary {
  const { entry, outcome } = input;
  const listing = input.models?.find((m) => m.servedName === entry.servedName);
  const finalText = outcome.finalText ?? '';
  const failure = turnFailure(outcome.error, finalText);
  return {
    servedName: entry.servedName,
    model: modelRefOf(entry),
    harness: input.harness,
    effort: input.effort ?? null,
    listed: input.models === null ? null : listing !== undefined,
    listedWindow: listing?.contextWindow ?? null,
    entryWindow: entry.contextWindow,
    turn: failure === null ? 'PASS' : 'FAIL',
    durationMs: outcome.durationMs,
    finalText: excerpt(finalText),
    ...failure,
  };
}

// Why a turn failed, or null when it passed: it threw, or it answered
// something other than the word it was asked for.
function turnFailure(
  error: unknown,
  finalText: string,
): { errorClass?: ErrorClass; error: string } | null {
  if (error === undefined) {
    return finalText.includes('PONG') ? null : { error: 'the final text does not contain PONG' };
  }
  return {
    errorClass: errorClassOf(error),
    error: excerpt(error instanceof Error ? error.message : JSON.stringify(error)),
  };
}

// What checks a decision model instead of a turn here.
const DECISION_MODEL = 'checked by pnpm decide:try';

// The check's last line: PASS when every entry's turn passed and discovery
// answered, else what failed. The decision models listed are named after the
// turns; they neither pass nor fail here.
export function checkVerdict(
  summaries: readonly EntrySummary[],
  models: readonly DiscoveredModel[] | null,
  decisionModels = 0,
): { readonly pass: boolean; readonly line: string } {
  const failed = summaries.filter((s) => s.turn === 'FAIL').length;
  if (failed > 0 || models === null) {
    const what =
      failed > 0
        ? `${String(failed)} of ${String(summaries.length)} entries failed their turn`
        : 'discovery failed';
    return { pass: false, line: `FAIL — ${what}` };
  }
  const plural = decisionModels === 1 ? '' : 's';
  const decisions =
    decisionModels === 0
      ? ''
      : `; ${String(decisionModels)} decision model${plural} listed, ${DECISION_MODEL}`;
  return {
    pass: true,
    line: `PASS — ${String(summaries.length)} of ${String(summaries.length)} entries answered${decisions}`,
  };
}

// An entry on one of its provider kind's decision wires: a decision model,
// which Decide alone calls and no harness runs.
export function isDecisionModel(provider: ProviderRecord, entry: ModelEntryRecord): boolean {
  return providerKind(provider.kind).decisionWires.includes(entry.wire ?? provider.wire);
}

// A decision model's line: what it is and whether discovery listed it, no turn.
// `listed` is false on OpenRouter, whose plain `/models` leaves decision models
// out, and that is no failure: `pnpm decide:try -- --model <model>` is the proof.
export interface DecisionModelLine {
  readonly servedName: string;
  readonly model: string;
  readonly wire: Wire;
  readonly listed: boolean | null;
  readonly entryWindow: number | null;
  readonly skipped: string;
}

export function decisionModelLine(
  provider: ProviderRecord,
  entry: ModelEntryRecord,
  models: readonly DiscoveredModel[] | null,
): DecisionModelLine {
  return {
    servedName: entry.servedName,
    model: modelRefOf(entry),
    wire: entry.wire ?? provider.wire,
    listed: models === null ? null : models.some((m) => m.servedName === entry.servedName),
    entryWindow: entry.contextWindow,
    skipped: `decision model — ${DECISION_MODEL}`,
  };
}

// What one entry's proving turn runs: the wire it speaks, the harness that
// runs headless over it, and the effort the turn asks for. No harness: no turn
// can run on it here, and no effort is asked.
export function turnPlan(
  provider: ProviderRecord,
  entry: ModelEntryRecord,
): {
  readonly wire: Wire;
  readonly harness: HarnessId | null;
  readonly effort: Effort | undefined;
} {
  const wire = entry.wire ?? provider.wire;
  const harness = harnessFor(wire);
  if (harness === null) return { wire, harness, effort: undefined };
  return { wire, harness, effort: turnEffort(entry.levels, harnessCapabilities(harness).efforts) };
}

async function proveEntry(
  provider: ProviderRecord,
  entry: ModelEntryRecord,
  models: readonly DiscoveredModel[] | null,
): Promise<EntrySummary> {
  const { wire, harness, effort } = turnPlan(provider, entry);
  if (harness === null) {
    return entrySummary({
      entry,
      harness,
      effort: undefined,
      models,
      outcome: { durationMs: 0, error: new Error(`no harness runs headless over '${wire}'`) },
    });
  }
  const started = Date.now();
  try {
    const { result, durationMs } = await runPongTurn({
      harness,
      model: modelRefOf(entry),
      authMode: provider.keyed ? 'api_key' : 'none',
      permissionMode: 'bypassPermissions',
      ...(effort !== undefined && { effort }),
      ...(entry.contextWindow !== null && { contextWindow: entry.contextWindow }),
    });
    return entrySummary({
      entry,
      harness,
      effort,
      models,
      outcome: { durationMs, finalText: result.finalText },
    });
  } catch (error) {
    return entrySummary({
      entry,
      harness,
      effort,
      models,
      outcome: { durationMs: Date.now() - started, error },
    });
  }
}

// The check itself, on the ports `wireSharedPorts` registered. True when
// everything passed.
async function checkProvider(providerId: string): Promise<boolean> {
  const rows = await getProviderRegistry().list();
  const discovery = getProviderDiscovery();
  const checked = checkTarget(rows, providerId, discovery.keySet(providerId));
  if ('refused' in checked) {
    console.error(`REFUSED — ${checked.refused}`);
    return false;
  }
  const { provider, baseURL } = checked;
  const keyEnv = providerKeyEnv(provider.id);
  const credential = provider.keyed ? `${keyEnv} set` : 'no key';
  console.log(`provider ${provider.id} — ${provider.kind}, ${baseURL}, ${credential}`);

  const target = {
    id: provider.id,
    keyed: provider.keyed,
    kind: provider.kind,
    wire: provider.wire,
    baseURL,
  };
  const probed = await getProviderProbe().probe(target);
  if (!probed.ok) {
    console.error(`probe: FAIL [${probed.errorClass}] ${probed.reason}`);
    return false;
  }
  console.log('probe: PASS');

  let models: DiscoveredModel[] | null = null;
  try {
    models = await discovery.models(target);
    console.log(`discovery: ${String(models.length)} models listed`);
  } catch (error) {
    console.error(`discovery: FAIL [${errorClassOf(error)}] ${errorMessage(error)}`);
  }

  const entries = rows.entries.filter((e) => e.providerId === provider.id);
  for (const entry of entries.filter((e) => e.disabled)) {
    console.log(JSON.stringify({ servedName: entry.servedName, skipped: 'disabled' }));
  }
  const enabled = entries.filter((e) => !e.disabled);
  if (enabled.length === 0) {
    console.error('FAIL — no enabled model entry to run a turn on: add one on the Providers page.');
    return false;
  }
  // One at a time: a provider's rate limit is per key, and the lines come out
  // in order.
  const summaries: EntrySummary[] = [];
  let decisionModels = 0;
  for (const entry of enabled) {
    if (isDecisionModel(provider, entry)) {
      console.log(JSON.stringify(decisionModelLine(provider, entry, models)));
      decisionModels += 1;
      continue;
    }
    const summary = await proveEntry(provider, entry, models);
    console.log(JSON.stringify(summary));
    summaries.push(summary);
  }
  const verdict = checkVerdict(summaries, models, decisionModels);
  if (verdict.pass) console.log(verdict.line);
  else console.error(verdict.line);
  return verdict.pass;
}

// Imported by its spec for the pure parts above; only a direct run wires the
// ports and talks to the provider.
const invokedDirectly = process.argv[1]?.endsWith('provider-check.ts') === true;

if (invokedDirectly) {
  let providerId: string;
  try {
    ({ providerId } = parseProviderCheckArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(errorMessage(error));
    process.exit(2);
  }
  // Loaded here, not at the top: the spec imports this file and must not pull
  // the whole composition root in with it.
  const { wireSharedPorts } = await import('../src/infrastructure/wiring.js');
  const handles = await wireSharedPorts();
  try {
    process.exitCode = (await checkProvider(providerId)) ? 0 : 1;
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  } finally {
    await handles.stopEventDelivery();
    await handles.database.close();
    handles.redisClient.disconnect();
    await handles.temporalConnection.close();
    // The tool host's listener keeps the process alive otherwise.
    await handles.sessionToolHost.close();
  }
}
