// Every model use (_plans/jev/jev-pilots-implementation.md 2.10): a named place in Rogo that calls
// a model directly, not through an agent, with the wires its adapter speaks and the entry the
// seed sets it to (`modelUseDefaults`). Code, not data: a `model_uses` row is only an operator's
// choice for one of these, and a row naming a use this catalog does not know is ignored.
//
// Decide's purposes are the first consumer, one use each (`decide.<purpose>`). Ask is the second,
// one use per Ask purpose (`ask.<purpose>`, _plans/dispatcher-keeps-work-moving.md 1.2): a question
// that names no model goes through its purpose's use; the review follow-up summary (CR-12) asks
// through `prepareModelUse` itself. The obligation judge was one until it moved to GPT-6.1 Sol on the ChatGPT
// plan (_plans/obligation-judge-fail-closed.md 1.3). The retire-obligation-judge migration removes
// its old provider choice; other unknown rows retain the normal diagnostic. The consistency oracle, the seed judge and the embeddings model fit
// here as further consumers, each with the wires its adapter speaks; moving them is a later plan.

import type { Wire } from '@rogo/api-schemas';
import {
  DECIDE_PURPOSE_NAMES,
  type DecidePurposeName,
  decideUseId,
} from '../../../change-requests/core/decide/purposes.js';
import { ASK_USE_METADATA } from '../ask/purposes.js';

export { TEXT_WIRES } from '../ask/declarations.js';

export type ModelUseConsumer = 'decide' | 'ask';

export interface ModelUseDeclaration {
  readonly id: string;
  readonly consumer: ModelUseConsumer;
  readonly label: string;
  readonly description: string;
  // The wires the consumer's adapter speaks: only an entry on one of them can be chosen.
  readonly accepts: readonly Wire[];
  // Whether a real step needs it to answer (_plans/dispatcher-keeps-work-moving.md 1.2): a
  // required use that resolves to nothing, or whose recent calls all failed, fails the model-uses
  // readiness check and a production deploy's verify. Not required: reported, never failed.
  readonly required: boolean;
}

export const MODEL_USE_CONSUMERS: ReadonlyMap<ModelUseConsumer, { readonly label: string }> =
  new Map([
    ['decide', { label: 'Decision model' }],
    ['ask', { label: 'Text model' }],
  ]);

// What each decide purpose is for, in the page's words.
const DECIDE_WORDS: Readonly<Record<DecidePurposeName, { label: string; description: string }>> = {
  park_triage: {
    label: 'Park triage',
    description:
      'Why a change request parked and what would clear it — shown beside the park as a suggestion, never followed.',
  },
  gate_comment_addressed: {
    label: 'Review comment ledger',
    description:
      'Whether a revised delivery addresses each item an earlier review rejected — recorded only.',
  },
  tool_call_guard: {
    label: 'Tool-call guard',
    description:
      "What a headless run's Bash, Write or Edit call did — destructive, outside the worktree, secrets, network, a push, weakened tests — recorded after the fact.",
  },
  provider_error_text: {
    label: 'Provider error as text',
    description:
      "Whether a turn's final text is a provider or transport error rather than the agent's work — recorded only.",
  },
  change_impact: {
    label: 'Change impact (shadow)',
    description:
      "The Dispatcher's judgement of what landed since a change request's basis, asked beside the change impact judge — recorded only, never followed.",
  },
};

const DECIDE_USES: readonly ModelUseDeclaration[] = DECIDE_PURPOSE_NAMES.map((purpose) => {
  // eslint-disable-next-line security/detect-object-injection -- a DecidePurposeName into a literal map
  const words = DECIDE_WORDS[purpose];
  return Object.freeze({
    id: decideUseId(purpose),
    consumer: 'decide' as const,
    label: words.label,
    description: words.description,
    accepts: Object.freeze(['system_one'] as const),
    // No decide purpose acts yet (Constraint 3): every one records only, so none is required.
    required: false,
  });
});

// Ask's uses (dispatcher-keeps-work-moving 1.2): one per Ask purpose, so every question Ask is
// asked names its model on the Model uses page. A caller that names its own model skips its use.
const ASK_USES: readonly ModelUseDeclaration[] = ASK_USE_METADATA.map((declaration) =>
  Object.freeze({
    id: `ask.${declaration.name}`,
    consumer: 'ask' as const,
    label: declaration.label,
    description: declaration.description,
    accepts: declaration.accepts,
    required: declaration.required,
  }),
);

export const MODEL_USES: readonly ModelUseDeclaration[] = Object.freeze([
  ...DECIDE_USES,
  ...ASK_USES,
]);

const BY_ID: ReadonlyMap<string, ModelUseDeclaration> = new Map(MODEL_USES.map((u) => [u.id, u]));

export function modelUse(id: string): ModelUseDeclaration | null {
  return BY_ID.get(id) ?? null;
}

// What the seed sets one use to: `<provider>/<served name>` refs, the entry and its fallbacks in
// the order they are tried. `entry` null: none.
export interface ModelUseDefault {
  readonly entry: string | null;
  readonly fallbacks: readonly string[];
}

// Every environment's, production included (2.3): Jev through OpenRouter, then two other vendors'
// decision models on the same contract, tried in order when it fails. A fallback never acts: a
// threshold is keyed by the model that answered, and neither has one until it is fitted from its
// own labels.
const DECIDE_DEFAULT: ModelUseDefault = Object.freeze({
  entry: 'openrouter/typesafe/jev-1.13',
  fallbacks: Object.freeze([
    'openrouter/inception/mercury-decide',
    'openrouter/upstage/solar-decide-flash',
  ]),
});

const NO_DEFAULT: ModelUseDefault = Object.freeze({ entry: null, fallbacks: Object.freeze([]) });

// Each use's default, the same in every environment (_plans/jev/jev-openrouter-and-fallback.md
// 0.3). Every entry and fallback named here is one `seedModelEntries` writes
// (`model-uses-catalog.spec.ts`).
export function modelUseDefaults(): ReadonlyMap<string, ModelUseDefault> {
  return new Map(
    MODEL_USES.map((use) => {
      // Ask's uses have no seeded entry: a question goes to `ask.defaultModel` (ROGO_ASK_MODEL) —
      // Claude on the subscription by default — unless an admin sets one here.
      return [use.id, use.consumer === 'decide' ? DECIDE_DEFAULT : NO_DEFAULT];
    }),
  );
}

// Who a use's seeded choice is by: a row by anyone else is an operator's.
export const MODEL_USE_SEED_ACTOR = 'seed';

// A `model_uses` row as the re-seed reads it, and the default resolved to entry ids.
export interface SeededUseRow {
  readonly entryId: string | null;
  readonly fallbackEntryIds: readonly string[];
  readonly updatedBy: string;
}
export interface SeededUseDefault {
  readonly entryId: string;
  readonly fallbackEntryIds: readonly string[];
}

// What the re-seed does to one use (jev-pilots 2.13; jev-openrouter-and-fallback 0.4, 2.4):
// `create` a row where none exists; `move` a row only the seed ever set to the default when its
// entry or its fallbacks, in order, differ; `keep` it otherwise — the same, or an operator's
// (`updated_by` not the seed), which is never touched.
export function seedUseChange(
  row: SeededUseRow | null,
  target: SeededUseDefault,
): 'create' | 'move' | 'keep' {
  if (row === null) return 'create';
  if (row.updatedBy !== MODEL_USE_SEED_ACTOR) return 'keep';
  const same =
    row.entryId === target.entryId &&
    row.fallbackEntryIds.length === target.fallbackEntryIds.length &&
    row.fallbackEntryIds.every((id, i) => id === target.fallbackEntryIds.at(i));
  return same ? 'keep' : 'move';
}
