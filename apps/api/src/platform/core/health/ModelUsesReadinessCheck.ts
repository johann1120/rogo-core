import { errorMessage } from '@rogo/api-schemas/primitives';

import type { EvidenceSupportSummary } from '../../../agent-execution/core/domain/execution-budget.js';
import type { AskResolution } from '../../../models/core/ask/ask.js';
import type { IAskLog } from '../../../models/core/ask/ports/AskLog.port.js';
import { MODEL_USES, type ModelUseDeclaration } from '../../../models/core/model-uses/catalog.js';
import type { IModelUses } from '../../../models/core/ports/ModelUses.port.js';
import { ASK_NEVER_SUCCEEDED_WINDOW } from '../domain/settings/ask.js';
import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';
import type { ProviderReadiness } from './ProvidersReadinessCheck.js';

// "Does every model Rogo calls directly — Ask's and Decide's model uses — reach a model on this
// box?" (_plans/dispatcher-keeps-work-moving.md 1.1, 1.4, 1.5). On 2026-11-05 prod's
// `change_impact` judge had had no model for four weeks, 68 `no_model` answers logged at info and
// shown nowhere, and the Dispatcher could never resume the change request waiting on it.
//
// For every use in `MODEL_USES` it resolves the refs a question would go to — an Ask use through
// `askResolution` (its use's entry and fallbacks, else the purpose's model, else ROGO_ASK_MODEL), a
// Decide use through its model use's entry and fallbacks — and asks, of each ref's provider, the
// `providers` check's question: is there a row, is it enabled, has it a URL and its key on this box,
// does it answer its probe (`ProviderReadiness`, the same probes and cache). A use resolves when
// one ref is ready.
//
// It FAILS on a `required` use (catalog.ts) that resolves to nothing, naming it and why, and on a
// required Ask use whose last `HISTORY_WINDOW` questions all ended other than `ok` ("never
// succeeded", 1.4) — a route that answers its probe and still answers no question. Only questions
// newer than the purpose's newest `no_model` count: a `no_model` says the configuration had no
// route then, which the resolution line judges for now, so a fixed route is not failed on old
// `no_model`s (2026-11-09: prod's suggest_functional_areas, fixed, still failed on five of them
// from October because no question had been asked since). A use that is
// not required (every Decide use while none acts, 1.5: production's `typesafe/jev-1.13.0` with no
// TypeSafe URL is deliberate) is an informational line and never fails it.
//
// NON-BLOCKING: a model that cannot answer fails what asks it (a judgement stays unsure, a
// suggestion is missing), never every other step. `_rogo/deploy.sh` `verify()` fails a deploy on
// the first kind of failure only (`unresolvedRequiredUses`): a box whose configuration reaches no
// model. History is not configuration — the deploy that brings the fix has no new question yet.

export const MODEL_USES_CHECK_ID = 'model_uses';

// How many of a required Ask purpose's latest questions are read: all of them not `ok` fails the
// check. Fewer recorded than this: no verdict from history.
export const HISTORY_WINDOW = ASK_NEVER_SUCCEEDED_WINDOW.default;

// The words a failing line starts with. `unresolvedRequiredUses` reads the first kind back out of
// a served detail, so the deploy's verify tells a box that reaches no model from one whose calls
// failed, without a resolver of its own.
const REQUIRED = 'required';
const RESOLVES_TO_NOTHING = 'resolves to nothing';
const NEVER_SUCCEEDED = 'never succeeded';
// A failing resolution line, at the start of the detail or after a separator.
const UNRESOLVED_LINE = /(?:^|; )required (\S+) resolves to nothing — /g;

export interface ModelUsesReadinessDeps {
  // `askResolution` (models/core/ask/ask.ts): where a purpose's question would go now.
  readonly askResolution: (purpose: string) => Promise<AskResolution>;
  // A Decide use's entry and fallbacks.
  readonly modelUses: Pick<IModelUses, 'get'>;
  // The `providers` check's verdict on one provider (`ProvidersReadinessCheck.readiness`).
  readonly providerReady: (providerId: string) => Promise<ProviderReadiness>;
  readonly askLog: Pick<IAskLog, 'recent'>;
  readonly askExecution: (
    purpose: string,
    ref: string,
  ) => Promise<
    | { readonly ok: true; readonly supportPolicy?: EvidenceSupportSummary }
    | { readonly ok: false; readonly why: string }
  >;
  // The catalog; a spec narrows it.
  readonly uses?: readonly ModelUseDeclaration[];
  // `ask.neverSucceededWindow`: read at each check.
  readonly historyWindow?: () => Promise<number>;
}

interface Line {
  readonly failing: boolean;
  readonly text: string;
}

// Where one use's questions would go, or why it goes nowhere before any provider is asked.
type Refs =
  | {
      readonly ok: true;
      readonly refs: readonly string[];
      readonly support?: ReadonlyMap<string, EvidenceSupportSummary>;
    }
  | { readonly ok: false; readonly why: string };

export class ModelUsesReadinessCheck implements IReadinessCheck {
  readonly id = MODEL_USES_CHECK_ID;
  readonly title = 'Model uses reach a model';
  readonly blocking = false;

  private readonly uses: readonly ModelUseDeclaration[];

  constructor(private readonly deps: ModelUsesReadinessDeps) {
    this.uses = deps.uses ?? MODEL_USES;
  }

  async run(): Promise<ReadinessOutcome> {
    // One verdict per provider per report: many uses name the same one.
    const asked = new Map<string, Promise<ProviderReadiness>>();
    const providerReady = (id: string): Promise<ProviderReadiness> => {
      let pending = asked.get(id);
      if (pending === undefined) {
        pending = this.deps.providerReady(id).catch(
          (error: unknown): ProviderReadiness => ({
            ready: false,
            why: 'no_row',
            says: `its provider rows could not be read (${errorMessage(error)})`,
          }),
        );
        asked.set(id, pending);
      }
      return pending;
    };
    const perUse = await Promise.all(this.uses.map((use) => this.linesFor(use, providerReady)));
    const lines = perUse.flat();
    const failing = lines.filter((line) => line.failing);
    const detail = [
      ...failing.map((line) => line.text),
      ...lines.filter((line) => !line.failing).map((line) => line.text),
    ];
    return {
      passed: failing.length === 0,
      detail: detail.length === 0 ? 'no model uses' : detail.join('; '),
      ...(failing.length > 0 && { fix: { label: 'Model uses', href: '/model-uses' } }),
    };
  }

  private async linesFor(
    use: ModelUseDeclaration,
    providerReady: (id: string) => Promise<ProviderReadiness>,
  ): Promise<Line[]> {
    const [resolved, history] = await Promise.all([
      this.resolve(use, providerReady),
      use.required && use.consumer === 'ask' ? this.history(use) : Promise.resolve(null),
    ]);
    return history === null ? [resolved] : [resolved, history];
  }

  private async resolve(
    use: ModelUseDeclaration,
    providerReady: (id: string) => Promise<ProviderReadiness>,
  ): Promise<Line> {
    const found = await this.refsOf(use);
    let why: string;
    if (found.ok) {
      const answers = await Promise.all(
        found.refs.map(async (ref) => ({ ref, answer: await refReadiness(ref, providerReady) })),
      );
      const ready = answers.find(({ answer }) => answer.ready);
      const skipped = answers.flatMap(({ ref, answer }) =>
        answer.ready ? [] : [`${ref}: ${saysOf(answer)}`],
      );
      if (ready !== undefined) {
        const passed = `${use.id}: answers on ${ready.ref}${supportText(found.support?.get(ready.ref))}`;
        return {
          failing: false,
          text: skipped.length === 0 ? passed : `${passed} (${skipped.join(', ')})`,
        };
      }
      why = skipped.join(', ');
    } else {
      why = found.why;
    }
    return use.required
      ? { failing: true, text: `${REQUIRED} ${use.id} ${RESOLVES_TO_NOTHING} — ${why}` }
      : { failing: false, text: `${use.id} (not required): ${RESOLVES_TO_NOTHING} — ${why}` };
  }

  private async refsOf(use: ModelUseDeclaration): Promise<Refs> {
    if (use.consumer === 'ask') {
      let resolution: AskResolution;
      try {
        resolution = await this.deps.askResolution(askPurposeOf(use.id));
      } catch (error) {
        return { ok: false, why: `the use could not be read (${errorMessage(error)})` };
      }
      if (resolution.from === 'unread') {
        return {
          ok: false,
          why: `the use could not be read (${errorMessage(resolution.error)})`,
        };
      }
      if (resolution.refs.length === 0) {
        return {
          ok: false,
          why: 'no entry on the Model uses page, no purpose model and no ROGO_ASK_MODEL',
        };
      }
      const checked = await Promise.all(
        resolution.refs.map(async (ref) => ({
          ref,
          result: await this.deps
            .askExecution(askPurposeOf(use.id), ref)
            .catch((error: unknown) => ({
              ok: false as const,
              why: `the execution could not be read (${errorMessage(error)})`,
            })),
        })),
      );
      const refs = checked.flatMap(({ ref, result }) => (result.ok ? [ref] : []));
      return refs.length > 0
        ? {
            ok: true,
            refs,
            support: new Map(
              checked.flatMap(({ ref, result }) =>
                result.ok && result.supportPolicy !== undefined
                  ? [[ref, result.supportPolicy] as const]
                  : [],
              ),
            ),
          }
        : {
            ok: false,
            why: checked
              .flatMap(({ ref, result }) => (result.ok ? [] : [`${ref}: ${result.why}`]))
              .join(', '),
          };
    }
    try {
      const chosen = await this.deps.modelUses.get(use.id);
      const refs = [chosen.entry, ...chosen.fallbacks].flatMap((entry) =>
        entry === null ? [] : [`${entry.providerId}/${entry.servedName}`],
      );
      return refs.length === 0
        ? { ok: false, why: 'no entry on the Model uses page' }
        : { ok: true, refs };
    } catch (error) {
      return { ok: false, why: `the use could not be read (${errorMessage(error)})` };
    }
  }

  // 1.4: the purpose's latest questions since its newest `no_model`, all not `ok`. Null when fewer
  // were asked since or all is well; a history that cannot be read is said, never failed on.
  private async history(use: ModelUseDeclaration): Promise<Line | null> {
    let rows: Awaited<ReturnType<ModelUsesReadinessDeps['askLog']['recent']>>;
    let window = HISTORY_WINDOW;
    try {
      window = (await this.deps.historyWindow?.()) ?? HISTORY_WINDOW;
      rows = await this.deps.askLog.recent(askPurposeOf(use.id), window);
    } catch (error) {
      return {
        failing: false,
        text: `${use.id}: its recent questions could not be read (${errorMessage(error)})`,
      };
    }
    // Newest first: the questions asked after the newest `no_model`.
    const sinceNoModel = rows.findIndex((row) => row.outcome === 'no_model');
    if (sinceNoModel !== -1) rows = rows.slice(0, sinceNoModel);
    if (rows.length < window || rows.some((row) => row.outcome === 'ok')) return null;
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.outcome, (counts.get(row.outcome) ?? 0) + 1);
    const ended = [...counts]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([outcome, n]) => `${outcome} ×${String(n)}`)
      .join(', ');
    const since = new Date(Math.min(...rows.map((row) => row.at.getTime())));
    return {
      failing: true,
      text: `${REQUIRED} ${use.id} ${NEVER_SUCCEEDED} — its last ${String(rows.length)} questions ended ${ended}, since ${since.toISOString()}`,
    };
  }
}

function supportText(policy: EvidenceSupportSummary | undefined): string {
  if (policy === undefined) return '';
  const capacity = policy.knownCapacity ? 'declared' : 'conservative unknown';
  return ` (${policy.id}; ceiling ${String(policy.maxTurns)} ${policy.unit ?? 'uncounted'}; ${capacity} capacity ${String(policy.contextTokens)} tokens)`;
}

// `ask.<purpose>` → `<purpose>`.
function askPurposeOf(useId: string): string {
  return useId.slice('ask.'.length);
}

// A ref's provider is the part before its first slash, lowercased as Ask routes it.
async function refReadiness(
  ref: string,
  providerReady: (id: string) => Promise<ProviderReadiness>,
): Promise<ProviderReadiness> {
  const slash = ref.indexOf('/');
  if (slash <= 0 || slash === ref.length - 1) {
    return { ready: false, why: 'no_row', says: 'not a <provider>/<model> ref' };
  }
  return providerReady(ref.slice(0, slash).toLowerCase());
}

function saysOf(answer: Extract<ProviderReadiness, { ready: false }>): string {
  return answer.why === 'probe_down' ? `does not answer its probe (${answer.says})` : answer.says;
}

// The required uses a served `model_uses` detail says resolve to nothing — what `_rogo/deploy.sh`
// `verify()` fails a deploy on (1.6), read back with the words `run` wrote them in. A passed check,
// one that failed only on history, or one the report cut short (a timeout, a throw) names none.
export function unresolvedRequiredUses(check: {
  readonly passed: boolean;
  readonly detail?: string;
}): string[] {
  if (check.passed || check.detail === undefined) return [];
  // `${REQUIRED} <use> ${RESOLVES_TO_NOTHING} — `, as a literal.
  return [...check.detail.matchAll(UNRESOLVED_LINE)].map((match) => match[1] ?? '');
}
