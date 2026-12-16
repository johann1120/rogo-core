# The decision model — how Rogo asks a System One model, and why nothing acts on it yet

For the next engineer reading `apps/api/src/change-requests/core/decide/`. The plan that built it is
`_plans/jev/jev-pilots-implementation.md` (each step's ✅ note says what was decided where the plan
was silent); the route through OpenRouter and the fallbacks are
`_plans/jev/jev-openrouter-and-fallback.md`; the ideas and evidence behind it are
`_plans/jev/usage-ideas.md`; the rules a change here must keep are
`_rogo/architecture/decision-model.md` and `_rogo/rules/decision-model-never-sole-gate.md`.

## In one paragraph

A **decision model** (TypeSafe's Jev; off production `typesafe/jev-1.13` through OpenRouter, with
Inception's Mercury Decide and Upstage's Solar Decide Flash as its fallbacks) answers typed
questions about a state with a probability per answer, never with text. Rogo asks one through a
single seam, `decide()`, under a **purpose** — a row of `purposes.ts` with its question version,
mode, bands and act thresholds.
Every call that reaches a model writes one row in `change_requests.model_decisions`, claimed before the
call; people's actions, later outcomes and a regex label those rows in `change_requests.decision_labels`;
`pnpm decide:report` fits a threshold from the labels. Four pilots ask today — park triage
(advisory: shown beside a park), the gate comment ledger, the tool-call guard and the
provider-error check (shadow: recorded only). The **act switches** are built and off: no answer
does anything on its own until a threshold fitted on its own model's held-out labels is written in
`purposes.ts` and the purpose is listed in `ROGO_DECIDE_ACT`. Without a route for the use's model —
its provider's URL and key on the box — nothing leaves the box and no row is written; production's
uses have none.

## What Rogo uses it for

In use today:

1. **A change request is stuck** (`park_triage`, advise)
   - When: a CR parks on a step.
   - Asks: why it is stuck; what to do next (resume, cancel, redo a step, override); for a failed
     step, what kind of error; whether a plain Resume would get past it.
   - Then: shown as a suggestion on the CR page. The person decides.
   - Learns from: the button the person then presses, and what happened after a Resume.
2. **A review round from round 2** (`gate_comment_addressed`, shadow)
   - When: a reviewer reviews a later round.
   - Asks: for each point an earlier round rejected, did the new delivery fix it?
   - Then: recorded only.
   - Learns from: the gate's own verdict — passed, or the point raised again.
3. **An agent ran a command** (`tool_call_guard`, shadow)
   - When: an agent has just run Bash, or written or edited a file.
   - Asks: destructive? outside its worktree? reads secrets? network? git push? weakens tests?
   - Then: recorded only, nothing blocked.
   - Learns from: a regex check on the same call, kept beside it.
4. **An agent ended without submitting** (`provider_error_text`, shadow)
   - When: an agent's turn or run ends with no submit.
   - Asks: is the last text a provider or transport error, or the agent's own reply?
   - Then: recorded only.

Built, switched off:

5. **Auto-resume** — one automatic Resume of a step that failed on its own, when confident enough
   and no subscription is cooling down.
6. **Reviewer hints** — a "Still open from earlier rounds" list in the reviewer's prompt, of the
   points judged unfixed.

None of it runs in production: no OpenRouter decision entry is seeded there, and its uses stay on
`typesafe/jev-1.13.0`, which has no URL there. Sending there takes an admin adding an OpenRouter
System One entry on the Providers page and choosing it on Model uses.

## The seam

`decide(purpose, { state, questions, subject, scope, correlationId, signal })` in
`change-requests/core/decide/decide.ts`. Its shape copies Ask (`models/core/ask/`): a core service with its own ports
(`IDecisionModel`, `IDecisionLog`, `IModelUses`), a purposes table, and it **never throws** — every
failure is an `Abstained` answer, its own arm and never a probability, so a failure cannot fall
into a band. One call, in order:

1. The purpose: unknown or `off` abstains `off`; over `DECIDE_MAX_IN_FLIGHT` calls in this
   process, `off` too. No row.
2. The request: every state field and question text scrubbed (`scrubSecretsInString`), `unknown`
   added to every Choice, Choice options shuffled (first-option bias). More questions than the
   purpose takes, or invalid ones: `failed`, no row.
3. The model and its fallbacks from the purpose's model use (`decide.<purpose>`), and the state cut
   in code to the caps: state plus the longest question under 32K tokens, the request under 64K,
   both under the model's `contextWindow` when it is smaller (`requestCap`), measured at 3
   characters a token. Still over: `failed`, no row. None set, or none with a URL and key on this
   box: `no_route`, no row.
4. The row claimed `pending` by `(purpose, subject)` **before** the call. A subject asked already
   gets that row's answer (or `pending`) and no second call — parallel askers share one row.
5. The model, then each fallback in order, once, while the last one abstained `no_route`,
   `timeout` or `failed`, each sent the same request, fitted to the model. No retry (the TypeSafe
   SDK is not used because it retries on its own and hides latency and cost); each attempt has its
   own `DECIDE_TIMEOUT_MS`.
6. The row completed with the answering model, its version and every attempt (model, outcome,
   duration, tokens, cost).

Variants: `startDecide()` returns `claimed` (settles once the row is claimed) beside `result`, so
the `rogo-decisions` consumer acks a park after the claim and a person acting while the model
answers finds the row; `startDecideBatch()` asks many subjects in few requests, each item its own
row (the ledger); `decideHasRoute()` answers whether a purpose would reach a model from here, so a
caller whose state costs reads reads nothing on a box with no route.

## The purposes

| Purpose | Mode | Asked from | Subject | Questions |
|---|---|---|---|---|
| `park_triage` | advise | the `rogo-decisions` consumer on `cr.blocked`, and a boot backstop | `park:<eventId>` | `cause`, `next_action` (legal actions computed in code), `error_class` (non-gate parks), `resume_alone_passes` |
| `gate_comment_addressed` | shadow | a reviewer's gate-history build from round 2, never awaited | `ledger:<cr>:<gate step>:<phase or cr>:<round>:<delivery commit>:<item>` | `addressed`, one Noul per earlier rejection item |
| `tool_call_guard` | shadow | the ACP runner's `tool_call` updates (Bash, Write, Edit), after the fact | `tool:<runKey>:<toolCallId>` | six Nouls: destructive, outside the worktree, reads secrets, network egress, git push, weakens tests |
| `provider_error_text` | shadow | the headless host, at a turn end without a submit and once after a run without one | `provider_error:<runKey>:<turn>` | one Noul: is this text a provider or transport error? |

Each purpose carries a **question version** — bump it on any change to a question's wording,
criteria or option set, so a report never pools two different questions — its **bands** (0.2 / 0.8
on the question's statistic: below, the review band, at or above), `maxQuestions`, and its
**`actThreshold`**, `{}` for all four.

Which park is triaged: the change request's current park (`currentParkOf`, the page's rule), never
a person's wait and never a merge conflict with the target branch (its panel and Claude's
per-conflict proposals own that park). Which items a ledger round asks: every earlier round's
rejections, once each, split from each review contract's own asks (`reviewAsks`) or a prose list,
keyed by a hash of the text and its anchor.

## Model uses: which model answers

A **model use** is a named place in Rogo that calls a model directly, not through an agent. Each
decide purpose is one (`decide.park_triage`, …; `models/core/model-uses/catalog.ts`), its model entry and
up to two fallbacks chosen on the **Model uses** admin page (`/model-uses`), stored in
`model_uses`, read through `IModelUses` (cached 30 s per process). The seed sets each to its
environment's default (`modelUseDefaults`): off production the OpenRouter chain below, in production
`typesafe/jev-1.13.0` with no fallback. A re-seed moves a row only the seed ever set when its entry
or its fallbacks differ (`seedUseChange`), and never a row an operator saved. Disabling an entry a
use names answers 409 on the Providers page.

**Why a threshold does not follow a model change.** A threshold is fitted on one model's labels and
says nothing about another's. So `actThreshold` is keyed by the **answering** model
(`<provider>/<served name>`): change a use's model on the admin page and the new model has no
threshold until a report on its own labels sets one; a fallback that answered when the primary
failed acts only on a threshold of its own. The admin page shows, read-only, the purpose's mode,
whether `ROGO_DECIDE_ACT` lists it, the models it holds a threshold for, and for the model and each
fallback whether its answers would act.

## The route: Jev through OpenRouter, two fallbacks

**The route.** Jev is reached through OpenRouter's System One surface,
`POST https://openrouter.ai/api/v1/systemone`, with the OpenRouter key as a bearer
(`ROGO_PROVIDER_OPENROUTER_URL` / `_KEY`, the dsh agents' route). The adapter is the one that speaks
TypeSafe direct, `models/infrastructure/providers/system-one/SystemOneDecisionModel.ts`: it posts to
`<provider URL>/systemone`, and the `openrouter` provider's URL ends in `/api/v1`. An entry is on it
when its wire is `system_one`, which the `openrouter` and `typesafe` kinds declare as a decision
wire (`decisionWires`, `models/core/domain/providers/kinds.ts`); a decision entry takes no levels and no
preset, and no agent may use it. OpenRouter's answer adds `id`, `provider` and `usage.cost`; the
cost is read as the attempt's when the answer has it.

**Finding the models.** OpenRouter lists its decision models at
`GET https://openrouter.ai/api/v1/models?output_modalities=decisions`; the plain `/models` omits
them, Jev included. The Providers page's "Fetch models" reads the plain list and never finds one, so
the served name is typed (`typesafe/jev-1.13`).

**The chain.** Off production (local, develop, e2e) every decide use is seeded on one chain
(`modelUseDefaults`, `models/core/model-uses/catalog.ts`; the entries are `seedModelEntries`,
`prisma/seed-agents.ts`), tried in order by the fallback round above:

| Order | Entry | `contextWindow` |
|---|---|---|
| model | `openrouter/typesafe/jev-1.13` | 32,000 — OpenRouter's `max_prompt_tokens` for it (context 64,000) |
| fallback 1 | `openrouter/inception/mercury-decide` | 65,536 |
| fallback 2 | `openrouter/upstage/solar-decide-flash` | 524,288 |

A fallback never acts: `actThreshold` is keyed by the answering model, so a Mercury or Solar answer
stays as declared until it has a threshold fitted from its own labels. A re-seed moves a seed-owned
use's entry and fallbacks to the chain (`seedUseChange`), never an operator's. The TypeSafe-direct
entry, `typesafe/jev-1.13.0`, stays registered and can be chosen. Production seeds none of the
three (`seedModelEntries(true)`).

**The request cap is the primary entry's.** Decide caps a request at the primary entry's
`contextWindow` when that is under 64,000 (`requestCap`, `change-requests/core/decide/decide.ts`), so with Jev on
OpenRouter every request, a ledger batch's included, is cut to 32,000 tokens, and each fallback gets
that same request. A request too big for Jev is trimmed to its cap, never sent to it to fail: a
fallback answers only when Jev failed, timed out or had no route, and the row's `attempts` say
which, so Jev's labelled rows are not skewed toward small requests. If OpenRouter accepts Jev at
64,000 (unverified), the window can move. The seed writes an entry only where it is missing
(`seedProvidersAndEntries` upserts with no update), so that is a seed change for a new database and
an edit of the entry's context window on the Providers page for one that has the row.

**The alias.** `typesafe/jev-1.13` is OpenRouter's alias for whichever dated snapshot is current; a
row's `modelVersion` records the one that answered (`typesafe/jev-1.13-20260917`). A threshold is
keyed by entry, not version, so one set on `openrouter/typesafe/jev-1.13` carries across snapshots:
check `decide:report` by model × version before setting one, and re-fit on a new version.

**One gateway, one key.** All three are on OpenRouter with one key, the dsh agents' key and
credits. An OpenRouter outage, a 401, a 402 or a key-level 429 fails all three in turn: up to
3 × `DECIDE_TIMEOUT_MS`, 6 s at the default, per request. A ledger batch holds one of the 8
`DECIDE_MAX_IN_FLIGHT` places and runs its requests one after another, so a batch of k requests can
hold it for k × 6 s.

**Cost.** A row's cost is its attempts' sum, and null when any attempt failed or timed out
(`costOf`): a call that failed may have been billed. A `no_route` attempt was never sent and adds 0,
so a fallback's answer after a skipped route has a known cost.

**When sending starts.** On local and develop, at the first boot's seed that carries the chain:
both have the `openrouter` row with a URL, and once the seed-owned uses move to the chain, every
park, every review round from round 2, every Bash, Write or Edit call of a headless ACP run and
every turn that ends without a submit — release `cr:test` runs included — sends its state to
OpenRouter and on to TypeSafe, Inception or Upstage, on the dsh agents' key and credits. To stop
it, set the uses to no model on the Model uses page: the row is then the operator's, and the seed
never moves it back.
The e2e stack blanks the OpenRouter route on api and worker (`docker-compose.e2e.yml`), so every use
there abstains `no_route` and nothing is sent.

## Modes, bands and `resolveMode`

A purpose declares `off`, `shadow` (asked and recorded) or `advise` (also shown to a person); never
`act`. Whether one answer may act is resolved per answer, in one table (`resolveMode`, its result
on every `DecideResult` as `mode`):

| Declared | In `ROGO_DECIDE_ACT` | `actThreshold` for the answering model | Effective |
|---|---|---|---|
| `off` | any | any | `off` |
| `shadow` / `advise` | no | any | as declared |
| `shadow` / `advise` | yes | none | as declared |
| `shadow` / `advise` | yes | set | `act` |

An `actThreshold` value is one number for every question an act point reads, or one per question id
(`{ next_action: 0.9, resume_alone_passes: 0.85 }`); `actThresholdFor(purpose, model, question)`
reads it, and a question with none — or a value that is no probability in (0, 1] — never acts.
`decideMayAct(purpose)` (not `off`, listed, some threshold) is what an act point asks before it
reads or waits for anything: false, and it does exactly what it did before the switches existed.
At boot each process warns (`decide.act.no_threshold`) for a listed purpose whose primary model has
no threshold, and says so for a listed name that is no purpose, a purpose `off`, a use naming no
model, or a use it could not read.

## The wire and the statistic

`types.ts` maps one to one onto TypeSafe's `system_one` wire, which OpenRouter serves too
(`POST <url>/systemone`; the mapping and the response checks are `wire.ts`, pure):

- **Choice** — up to 255 options, each with its criterion (sent as an object, so an option key may
  not be integer-like: integer keys would sort first). Answered with a probability per option, the
  pick and the API's normalised confidence. **Statistic: `top_p`**, the top option's probability.
- **Score** — 2–10 levels, each judged on its own. Answered with a probability per level, the
  weighted score, the legend and a spread confidence. **Statistic: `top_p`**, the top level's.
- **Noul** — yes / no with optional criteria. Answered with P(yes) only. **Statistic: `p_yes`.**

The API's confidence is stored and never treated as an accuracy. An answer is accepted only when it
names exactly the questions asked, of their own type, with the keys and levels asked and finite
probabilities that sum to 1; anything else is `failed`. An attempt's cost is what the provider
billed when its answer says (OpenRouter's `usage.cost`; 0 is kept as free), else the rate in code
(`pricing.ts`: `jev-1.13.0` at $0.042 per million input tokens, output free); any other version
without a billed cost is unpriced (null).

## The record and its labels

`change_requests.model_decisions` — one row per (purpose, subject): the purpose, its question version and
declared mode, the answering model, provider, entry and version, `attempts`, the scope (client,
customer, repository, change request), the questions as sent (options in the order the model read
them), the answers, tokens, duration, cost, a scrubbed `state_summary` (≤1,000 characters, always)
and the whole state only with `CAPTURE_AGENT_CONTENT`. Since the act switches it also carries the
action an answer took (below).

`change_requests.decision_labels` — one per (decision, question, source), side by side and reported
apart, never mixed:

| Source | Means | Written by |
|---|---|---|
| `person` | a person's action, or the operator at the CLI | the control routes at a park (resume, cancel, redo with its step, override — only a person's, only at a park), and `pnpm decide:label` |
| `outcome` | what happened afterwards | `resume_alone_passes` from the stream after a Resume (`yes` past the step, `no` parked again on it); `addressed` from the gate's own verdict on the round (`yes` when it passed, `no` for an item raised again) |
| `weak` | a regex's opinion | the tool-call guard: each `RISKY_BASH` pattern mapped to the Noul it speaks to; no match, no label |

A `person` label is never replaced. No label is ever written for `cause`; `decide:label` covers it.

## Measuring, and how to set an `actThreshold`

- `pnpm decide:try [--model <provider>/<served>]` — one sample call; prints the probabilities,
  attempts and answering model. Its rows (subject kind `try`) are left out of everything below. Its
  probes change only that run, never a stored use: `--fallback <model>` (up to two, in order; after
  `--model`, the broken-primary check), `--state-chars <n>` (the state padded to n characters, so
  Decide's own trim cuts it to the cap), `--nouls <n>` (n Nouls, asked as the review comment ledger
  — its use and its 40-question cap; park triage takes 4), `--score` (one Score question added).
- `pnpm provider:check <provider>` lists a System One entry as `decision model — checked by pnpm
  decide:try` and sends it nothing; a provider with only decision models reads PASS.
- `pnpm decide:label <purpose> [--n 20]` — the operator labels unlabelled rows (`person`).
- `pnpm decide:eval <purpose> [--model …] [--corpus …]` — a frozen, labelled corpus
  (`apps/api/test/fixtures/decide/<purpose>/corpus.jsonl`, versioned with the question version)
  put to the real model in both option orders, beside today's rule: precision and recall at the
  band edges, calibration, coverage, order stability, latency and cost. Writes no row. On demand,
  never in `pnpm check`. `pnpm decide:corpus <purpose>` renders the agent-loop corpora's states and
  questions from the pilots' own code.
- `pnpm decide:report <purpose> [--since …] [--target 0.95] [--side yes|no]` — per answering model
  and version, question version, question and source: n, agreement, reliability bins, AUROC, and a
  threshold fitted on the older 70 % and checked on the newer 30 % at the target precision's Wilson
  lower bound, or "not enough labels" (fewer than 10, or one class). `--side no` fits a Noul on
  P(no) instead of P(yes).

To switch a purpose on, the operator, not a plan step:

1. Choose the **target precision** for the purpose — what a wrong act costs there (the open
   default is 0.95).
2. Gather labels on the model the use names: the corpus through `decide:eval`, and real rows
   through the person and outcome labels (or `decide:label`) — at least 10 labelled answers per
   question, both classes.
3. Run `decide:report <purpose> --target <precision>` (for the ledger, `--side no`) and read the
   fitted threshold and its check on the newer labels, per question, for that model.
4. Write the numbers in `purposes.ts`, keyed by that model, one per question the act point reads —
   `park_triage`: `next_action` (top option `resume`, on `top_p`) and `resume_alone_passes`
   (`p_yes`); `gate_comment_addressed`: `addressed` on P(not addressed), i.e. `--side no`. A
   reviewed code change.
5. List the purpose in `ROGO_DECIDE_ACT` for the environment, restart, and read the boot log: no
   `decide.act.no_threshold`.
6. Re-fit on every version pin — on an alias such as `openrouter/typesafe/jev-1.13`, on every new
   `modelVersion` — and whenever the traffic mix shifts; a threshold fitted on one model never
   carries to another.

## The act switches (built, off)

**Park auto-resume** (`change-requests/core/decide/act/park-resume.ts`, from `ParkTriage` once a park is answered).
At most one automatic Resume of a park that failed on its own. Each check fails closed, in order:

1. the answer's mode is `act` for the model that answered — with the switch off this is the only
   line that runs, nothing is read;
2. a non-gate `error` park on a step — never a gate's park, a person's wait, or a merge conflict;
3. `next_action`'s top option is `resume` at its threshold, and `resume_alone_passes` at its own;
4. no subscription cooling down, read from `ISubscriptionStore` (never asked of the model; Rogo
   keeps cooldowns per subscription, so any one in force — or a store that cannot be read — means
   no auto-resume, and there is no delayed variant);
5. the action recorded on the decision's row **before** anything is sent — at most one per decision,
   and one per (change request, purpose, `resume:<level>:<phase | cr>:<step>`) by a unique index,
   so a second park on the same step never acts again;
6. immediately before the signal, the park re-read: still `blocked`, the same `LastPark.eventId`,
   no redo pending or asked since the park;
7. `IParkResumer.resume(cr, 'system:decisions')`: the control route's own `sendControlSignal`
   (draft / closed / workflow-health checks, the `resume` signal, the `cr.control_requested`
   audit), behind the running workflow's `getStatus` — not paused by a person, no Resume pending,
   still blocked. A refusal is `stale`.

The record is settled `sent`, `stale` (with why) or `failed`. One left unsettled — a process that
stopped between the record and the signal — is never retried: the park stays a person's.
`system:decisions` is a System, so its Resume labels nothing as a person's action. Known residue: a
person's action that lands after the re-read and before the signal; two Resumes of one park are
harmless (the workflow clears its resume flag at each park).

**The ledger in the prompt** (`change-requests/core/decide/act/still-open.ts`, from `gate-history-builder.ts`).
Once `gate_comment_addressed` acts, a reviewer's build from round 2 reads back the ledger rows of the
exact delivery it reviews (the subject carries the delivering commit), waits up to
`DECIDE_TIMEOUT_MS` for the ones still coming (its own ask or a parallel reviewer's), and lists the
items whose P(not addressed) reaches the answering model's threshold under "Still open from earlier
rounds" — at most 20, each with its probability, as a pointer the reviewer still checks. Missing
answers, a fallback with no threshold, another question version: today's section. With the switch
off the section is today's byte for byte, and nothing waits.

## The data rule

- Nothing is sent without a route for the use's model: its provider row's URL and
  `ROGO_PROVIDER_<ID>_KEY` on the box (a keyed route without its key, or any wire but `system_one`,
  is `no_route`). Production's uses have none: they stay on `typesafe/jev-1.13.0`, with no TypeSafe
  URL or key in `_prod/.env`, and no OpenRouter decision entry is seeded there.
- Every state and question is scrubbed of secrets before it is sent or stored, filtered in code to
  what the questions need, and cut to the caps; the whole state is kept only with
  `CAPTURE_AGENT_CONTENT`.
- Local and develop govern only `rogo-mvp-test`. Through OpenRouter, OpenRouter and the vendor that
  answers (TypeSafe, Inception or Upstage) are each a party. Whether a customer's repository text
  may go to them (TypeSafe: no zero data retention below enterprise) is an open decision; #46 — a
  local adapter on the same port — is the alternative, not built.
- The state is untrusted text: injected or irrelevant text moves the model's answers, which is why
  options are shuffled, the corpora carry adversarial cases, and no answer stands alone before an
  action (`rule.decision-model-never-sole-gate`).

## Why the workflow is untouched

Nothing under any domain's `infrastructure/temporal/` changed for any of this: no `wf.patched`, no replay corpus
change, no `WORKFLOW_VERSION` bump. The pilots hang off what already exists — the event stream
(`rogo-decisions` on `rogo:events`), the gate-history build, the headless host and the ACP runner's
update stream — and the one act that touches a change request is the same `resume` signal a
person's control sends. A model call inside a workflow would need an activity, a recorded answer to
branch on (answers are nearly, not exactly, deterministic) and a patch on every in-flight history;
none of that is worth it before an answer has shown it can be trusted.

## Why the guard has no hold

Headless ACP writing profiles run in `bypassPermissions` (dsh `danger-full-access`, Codex
`agent-full-access`, Grok `--always-approve`): they never ask for permission, so there is no
pre-execution seam to hold a call at, and an ACP permission answer is an option id — no reason
reaches the agent. The guard therefore reads the runner's `tool_call` updates after the call, which
is enough to measure it in shadow. A hold needs either a harness mode that asks (a behaviour change
with its own baseline) or a hook inside the harness runtime with the reason sent as a follow-up —
a plan of its own, once `tool_call_guard`'s report justifies it. Claude Code headless is not
guarded: `ClaudeAgentSdkRunner` has no update stream for it (the provider-error check covers it,
since it lives in the shared host).

## Configuration

| Env | Default | Means |
|---|---|---|
| `ROGO_PROVIDER_OPENROUTER_URL` / `_KEY` | URL in `.env.example`, key unset | the chain's route off production — the dsh agents' key and credits; blanked on the e2e stack |
| `ROGO_PROVIDER_TYPESAFE_URL` / `_KEY` | unset | TypeSafe direct (`typesafe/jev-1.13.0`); unset, that entry has no route |
| `DECIDE_TIMEOUT_MS` | 2000 | one attempt; also the lookup-and-claim, the completion, and the longest an act point waits |
| `DECIDE_MAX_IN_FLIGHT` | 8 | calls in flight per process; over it a call abstains and writes no row |
| `ROGO_DECIDE_ACT` | empty | the purposes that may act, comma-separated — and only with a threshold for the answering model |

A `_URL` is copied once into a provider row that has none; the key is read per call. The model is
never env: it is the Model uses page. `wireDecide()` (in `wireSharedPorts`) wires the System One
adapter, the log, the action records, the model uses, the park facts and the gate trails for
the api and the worker; `wireDecisions()` wires the consumer, the backstop and the resumer, in the
api only.

## What the operator still has to do

- The eval corpora for `park_triage` (≥40 parks: gate, error and phase parks) and
  `gate_comment_addressed` (≥40 item–delivery pairs, revised deliveries and items an injected
  document claims done), built and labelled from the rig's history (plan 4.6, 5.4).
- Review the agent-authored corpora for `tool_call_guard` (78 calls) and `provider_error_text`
  (46 texts) — their labels were written by an agent from each question's criteria (plan 6.5).
- The checks on local with `ROGO_PROVIDER_OPENROUTER_KEY` set (jev-pilots plan Phases 2, 4, 5, 6
  and Final verification 3): `decide:try` answering, a fallback after a broken primary, a parked
  rig CR showing its suggestion and collecting person and outcome labels, a two-round gate leaving
  ledger rows, a dsh run leaving guard rows, and `decide:eval` / `decide:report` printing for each
  purpose.
- The OpenRouter checks (`jev-openrouter-and-fallback.md` Final verification 2): Jev, Mercury and
  Solar each through `decide:try --model` at the cap, at 40 Nouls and with a Score question; a
  broken primary with `--fallback`; each attempt's `durationMs`. Unverified until a call with the
  OpenRouter key:
  - how OpenRouter counts Jev's 32,000 prompt tokens — the whole request, as the cap assumes, or per
    question — and whether it takes 64,000;
  - that it takes `typesafe/jev-1.13` as the request's `model` and `state` as an object: the
    guide's example sends `jev-1.13` and a plain string, ours `{ key: value }` as TypeSafe's own API
    reference shows;
  - that Mercury and Solar Flash accept every field sent (instructions, criteria, Score legends, our
    option counts) and the ledger's 40 Nouls;
  - how `usage.cost` relates to the listed rate: the guide's example bills 275 input tokens
    $0.00003, about 2.6 × $0.042/M;
  - each model's per-request limits: the three-characters-a-token estimate does not prove another
    tokenizer agrees;
  - whether OpenRouter answers within the 2 s `DECIDE_TIMEOUT_MS`; if not, it is raised in local's
    and develop's env;
  - whether OpenRouter takes the dated id (`typesafe/jev-1.13-20260917`) as a served name, which
    would pin the entry to one snapshot.

  A refusal or a malformed answer is `failed` and moves to the next fallback, so a mismatch shows in
  `attempts`, never in an answer.
- The data decision: whether a customer's repository text may be sent to OpenRouter and the vendors
  behind it, or #46.
- Before switching anything on: the target precision per purpose, then the steps under "How to set
  an `actThreshold`".

## Where the code is

```
change-requests/core/decide/   decide.ts, purposes.ts, types.ts, wire.ts, calibration.ts, labels.ts,
                               eval.ts, measure.ts, report.ts, pricing.ts; ports/ (+ __fakes__)
  park-triage/                 ParkTriage, state, questions, actions, outcomes, action labels, suggestion
  gate-ledger/                 items, delivery, questions, ledger, subject, outcomes
  agent-loop/                  tool-guard, provider-error, weak-labels, run
  act/                         park-resume, still-open, boot-warning; ports/ DecisionActions, ParkResumer
models/core/model-uses/catalog.ts   the uses, their seeded defaults (modelUseDefaults), the re-seed's rule (seedUseChange)
prisma/seed-agents.ts          the decision entries per environment (seedModelEntries)
models/infrastructure/providers/system-one/SystemOneDecisionModel.ts, providers/NullDecisionModel.ts
change-requests/infrastructure/data/prisma/   PrismaDecisionLog, PrismaDecisionActions, PrismaParkFacts
models/infrastructure/data/prisma/PrismaModelUses.ts
change-requests/infrastructure/events/DecisionsConsumer.ts   the `rogo-decisions` group
change-requests/infrastructure/agents/execution/gate-history-builder.ts, GitGateTrails.ts
change-requests/features/      park-suggestion.routes.ts, park-resumer.ts; models/features/model-uses/
apps/web/app/(authed)/(admin)/(models)/model-uses/, apps/web/src/change-requests/components/cr-detail/ParkSuggestion.tsx
scripts/decide-{try,label,eval,report,corpus}.ts, scripts/provider-check.ts
```

`features/` may not import a decision-model adapter or the decision log's Prisma adapters
(`decide-port-only` in `.dependency-cruiser.cjs`). The code-map areas are `decide`
(`change-requests/core/decide/`, near the 200k read-set bound) and its children `gate-ledger`, `agent-loop`
and `park-triage` (the act switches and the park suggestion).
