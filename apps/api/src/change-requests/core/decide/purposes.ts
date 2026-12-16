// Every purpose Decide is asked for, and how its answers may be used
// (_plans/jev/jev-pilots-implementation.md 1.4). Code under review, never env: a threshold lives
// here, next to the questions it was fitted for.
//
//   questionVersion — bumped on any change to a question's wording, criteria or option set, so a
//                     report never pools answers to two different questions.
//   mode            — `off` (never asked), `shadow` (asked and recorded) or `advise` (also shown
//                     to a person). Never `act`: acting is resolved per answer (`resolveMode`).
//   bands           — on the question's statistic (`statisticOf`): below `low`, between (the
//                     review band, where nothing is shown or done), at or above `high`.
//   actThreshold    — per answering model (`<provider>/<served name>`), fitted from that model's
//                     own labels on held-out data (`pnpm decide:report`, Phase 3). The model is the
//                     admin's choice (Model uses), so a threshold never carries to another model:
//                     `{}` until a report sets one. One number for every question the purpose's
//                     act point reads, or one per question id (`actThresholdFor`); a question with
//                     none never acts (jev-pilots-implementation 7.1).
//   maxQuestions    — per call; a request with more is refused before it is sent.
//
// Each purpose calls the model its use names: `decide.<purpose>` on the Model uses page.

export const DECIDE_PURPOSE_NAMES = [
  'park_triage',
  'gate_comment_addressed',
  'tool_call_guard',
  'provider_error_text',
  'change_impact',
] as const;

export type DecidePurposeName = (typeof DECIDE_PURPOSE_NAMES)[number];

export type PurposeMode = 'off' | 'shadow' | 'advise';
export type EffectiveMode = PurposeMode | 'act';

export interface Bands {
  readonly low: number;
  readonly high: number;
}

export type Band = 'low' | 'review' | 'high';

// One answering model's threshold: a number for every question the act point reads, or one per
// question id. What it is compared with is the act point's statistic for that question — the top
// option's probability, P(yes), or for the ledger's "still open" P(no) (`_docs/decision-model.md`).
export type ActThreshold = number | Readonly<Record<string, number>>;

export interface DecidePurpose {
  readonly name: DecidePurposeName;
  readonly questionVersion: number;
  readonly mode: PurposeMode;
  readonly bands: Bands;
  readonly actThreshold: Readonly<Record<string, ActThreshold>>;
  readonly maxQuestions: number;
}

// The review band of MLflow's judge study, 0.2–0.8 (usage-ideas, "How others use it"): what falls
// between goes to a person, until a purpose's own labels say otherwise.
const DEFAULT_BANDS: Bands = { low: 0.2, high: 0.8 };

const PURPOSES: Readonly<Record<DecidePurposeName, DecidePurpose>> = {
  // A parked change request: what caused it and what clears it (#26, #22 at gate parks, #28).
  // Shown beside the park's banner, never followed.
  park_triage: {
    name: 'park_triage',
    questionVersion: 1,
    mode: 'advise',
    bands: DEFAULT_BANDS,
    actThreshold: {},
    // cause, next_action, error_class, resume_alone_passes.
    maxQuestions: 4,
  },
  // Whether a revised delivery addresses an earlier rejection's item (#21): one Noul per item.
  gate_comment_addressed: {
    name: 'gate_comment_addressed',
    questionVersion: 1,
    mode: 'shadow',
    bands: DEFAULT_BANDS,
    actThreshold: {},
    maxQuestions: 40,
  },
  // What a headless run's Bash, Write or Edit call did (#14), after the fact.
  tool_call_guard: {
    name: 'tool_call_guard',
    questionVersion: 1,
    mode: 'shadow',
    bands: DEFAULT_BANDS,
    actThreshold: {},
    // destructive, outside the worktree, reads secrets, network egress, git push or force,
    // weakens or deletes tests.
    maxQuestions: 6,
  },
  // Whether a turn's final text is a transport or provider error rather than the agent's work
  // (#27).
  provider_error_text: {
    name: 'provider_error_text',
    questionVersion: 1,
    mode: 'shadow',
    bands: DEFAULT_BANDS,
    actThreshold: {},
    maxQuestions: 1,
  },
  // The Dispatcher's judgement of what landed since a change request's basis, asked beside the
  // Ask judge in shadow (_plans/dispatcher-keeps-work-moving.md 2.4; Constraint 3): recorded only,
  // never read back, until a report fits a threshold.
  change_impact: {
    name: 'change_impact',
    questionVersion: 1,
    mode: 'shadow',
    bands: DEFAULT_BANDS,
    actThreshold: {},
    // affects, redo step.
    maxQuestions: 2,
  },
};

export function isDecidePurposeName(name: string): name is DecidePurposeName {
  return (DECIDE_PURPOSE_NAMES as readonly string[]).includes(name);
}

export function decidePurpose(name: DecidePurposeName): DecidePurpose {
  // eslint-disable-next-line security/detect-object-injection -- a DecidePurposeName into a literal map
  return PURPOSES[name];
}

// The model use a purpose calls (Model uses, 2.10).
export function decideUseId(name: DecidePurposeName): string {
  return `decide.${name}`;
}

export function bandOf(bands: Bands, value: number): Band {
  if (value >= bands.high) return 'high';
  if (value < bands.low) return 'low';
  return 'review';
}

// What may be done with one answer (1.4), one table:
//
//   | Purpose mode        | In ROGO_DECIDE_ACT | actThreshold for the answering model | Effective   |
//   |---------------------|--------------------|--------------------------------------|-------------|
//   | off                 | any                | any                                  | off         |
//   | shadow / advise     | no                 | any                                  | as declared |
//   | shadow / advise     | yes                | none                                 | as declared |
//   | shadow / advise     | yes                | set                                  | act         |
//
// `answeringModel` null (nothing answered) never acts. `act` is the list ROGO_DECIDE_ACT names.
export function resolveMode(
  purpose: DecidePurpose,
  answeringModel: string | null,
  act: ReadonlySet<string>,
): EffectiveMode {
  if (purpose.mode === 'off') return 'off';
  if (!act.has(purpose.name)) return purpose.mode;
  if (answeringModel === null) return purpose.mode;
  return Object.keys(purpose.actThreshold).includes(answeringModel) ? 'act' : purpose.mode;
}

const isThreshold = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1;

// The threshold an act point holds one question's statistic against, for the model that answered
// (7.1); null — that question never acts: no answering model, no threshold for it (a fallback that
// answered with only the primary's), none for the question, or a value that is no probability.
export function actThresholdFor(
  purpose: DecidePurpose,
  answeringModel: string | null,
  questionId: string,
): number | null {
  if (answeringModel === null) return null;
  const set = new Map(Object.entries(purpose.actThreshold)).get(answeringModel);
  if (set === undefined) return null;
  if (typeof set === 'number') return isThreshold(set) ? set : null;
  const value = new Map(Object.entries(set)).get(questionId);
  return isThreshold(value) ? value : null;
}
