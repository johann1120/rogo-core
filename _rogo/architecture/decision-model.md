---
id: arch.decision-model
title: Decision model — typed questions to a System One model, answered with probabilities and measured before they act
description: How Rogo asks a System One decision model (Jev, then its fallbacks, via OpenRouter or TypeSafe) typed questions through one seam, decide(), and the rules that keep an unmeasured answer from acting.
kind: architecture
status: active
concerns: [architecture, boundaries, security, privacy, reliability, data-model, testing]
activities:
  solution_architect: >
    Design against the Constraints below and cite the ones your design touches. A question asked
    around the one decision seam, a threshold kept anywhere but in the code under review, an
    answer that acts without a threshold fitted on held-out labels for its answering model, or a
    decision standing alone between untrusted text and an action is a breach; change this
    document first if the design needs it.
  detailed_design: >
    Design against the Constraints below and cite the ones your design touches. A question asked
    around decide(), a threshold outside purposes.ts, an answer that acts without a threshold
    fitted on held-out labels for its answering model, or a decision standing alone between
    untrusted text and an action is a breach; change this document first if the design needs it.
  planner: >
    A new question is a purpose in purposes.ts (its question version, mode, bands and an empty
    actThreshold), its state builder and questions in core, and its labelled corpus; acting on it
    is a separate step that needs a report and a threshold, and is never the same step.
  coder: >
    Ask only through decide() and its ports; build the state in code, filtered to what the
    questions need; give every Choice its own criteria and leave `unknown` to decide(); read
    answers by their statistic, never the API's confidence; never throw on an abstention. A
    feature never imports a decision model adapter (decide-port-only).
  reviewer: >
    Attest each Constraint by its id; dispute one the work breaks, citing the place — a design
    section, a plan step or a file.
  code_review_l1: &code-review >
    Check the change keeps every Constraint; a breach is a rejection, cite the file. A call to a
    decision model outside change-requests/core/decide, a threshold or band in env or in a
    caller, an act path that ignores resolveMode, a state with unscrubbed text, or an answer
    that skips a rule's block are each a rejection on their own.
  code_review_l2: *code-review
  code_review_l3: *code-review
functionalAreas: [decide]
paths:
  - apps/api/src/change-requests/core/decide
severity: blocking
delivery: summary
evidence: cite_file
examples:
  good:
    - apps/api/src/change-requests/core/decide/decide.ts
    - apps/api/src/change-requests/core/decide/purposes.ts
owner: platform
---

## Summary

A **decision model** answers typed questions about a state with probabilities, never with text:
a Choice over up to 255 options, a Score over 2–10 levels, a Noul (yes/no). Rogo asks one through
a single seam, `decide(purpose, { state, questions, subject, scope })` in `change-requests/core/decide` (the change-requests domain; model uses and providers are the
models domain's). A
purpose (`purposes.ts`) carries its question version, its mode (`off`, `shadow`, `advise`), its
bands and an `actThreshold` per answering model. The model and its fallbacks are a model use
(`decide.<purpose>`) chosen on the Model uses admin page (`IModelUses`), tried in order: every one
speaks System One (the `system_one` wire) through any provider whose kind declares it — OpenRouter
(off production: Jev, then Mercury Decide, then Solar Decide Flash) or TypeSafe direct
(production's default, with no route there) — and a fallback's answer never acts until a
threshold is fitted for that model. Every call that reaches a model is one
`change_requests.model_decisions` row, claimed before the call by (purpose, subject), and the labels it
is measured against are `change_requests.decision_labels`, one per question and source (`person`,
`outcome`, `weak`).

## Constraints

1. [code] [non-blocking] **Every question goes through one seam.** The change imports no decision model
   adapter into a feature, and reaches it from core and the other layers only through its ports.
   - The seam is `decide()`.
   - The import ban is `decide-port-only`.
2. [judgement] **It never throws; it abstains instead.** A failure gives an abstention, its own
   answer and never a probability, so it can never land in a band. Every caller can go on without
   the answer.
   - The abstention is `Abstained`, its own arm.
   - It comes from: no route, a timeout, a failure, a purpose switched off, or the in-flight bound.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
3. [judgement] **Nothing acts on an unmeasured answer.** A purpose acts only when it is switched on
   and holds a threshold measured for the answering model.
   - `resolveMode` is the one table.
   - Switched on means listed in `ROGO_DECIDE_ACT`.
   - The threshold lives in `purposes.ts`, fitted on the answering model's own labels and
     validated on held-out ones.
   - Rule: `rule.decision-model-never-sole-gate`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
4. [judgement] **The state is untrusted and scrubbed.** Every state field and question text is
   scrubbed before it is sent or stored, and is truncated in code to the caps. The whole state is
   kept only when agent content capture is on.
   - The scrubber is `scrubSecretsInString`.
   - Keeping the whole state needs `CAPTURE_AGENT_CONTENT`.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
5. [judgement] **Each subject is asked once.** The row is claimed before the call. A second asker
   gets that row's answer or `pending`, never a second call.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
6. [judgement] **Decisions change no workflow.** Decisions hang off events, the headless host and
   the runner's update stream. An act, when one is switched on, is the same signal a person's
   control sends.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.

The eight design rules, drawn from others' results (`_plans/jev/usage-ideas.md`):

7. [guideline] **The model judges, code decides.** Thresholds live in code under review. The
   probabilities are stored so a policy can be re-tuned without asking again.
8. [judgement] **Answers fall into three bands.** Act above, refuse below, and send the middle to a
   person; each threshold is set by what a wrong action costs. A gate fails closed; an advisory step
   fails open.
   - To hold: each new purpose's threshold constant and its fail mode are in
     `apps/api/src/change-requests/core/decide/purposes.ts`.
9. [judgement] **Deterministic evidence first; rules can't be overruled.** The model sees only what
   the rules let through, and a rule's block stands whatever it says.
   - To hold: the spec that keeps it — named in the detailed design's `verification`, under
     `apps/api/test/` — exists and passes at code review.
10. [judgement] **One question per item, composed in code.** A Noul per rubric line, comment or
    claim, never one overall verdict. The answers are composed with min, max or weights in code.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
11. [judgement] **The model raises scrutiny alone; lowering needs evidence.** The model may raise
    scrutiny on its own. Skipping, downgrading or approving needs measured calibration on Rogo's own
    labels and the operator's sign-off.
    - To hold: a purpose that skips, downgrades or approves has a measured threshold in
      `apps/api/src/change-requests/core/decide/purposes.ts` and an accepted decision in
      `_rogo/decisions/` recording the sign-off.
12. [guideline] **Confident errors need a different check, not a bigger model.** Escalating the
    uncertain band works; a confident miss is caught by a rule, a test or a person.
13. [judgement] **The state carries the definitions.** The rule text and the reference belong in the
    state, filtered in code first.
    - To hold: the spec that keeps it — named in the detailed design's `verification`, under
      `apps/api/test/` — exists and passes at code review.
14. [guideline] **Follow six hygiene habits.**
    - Always offer `unknown`.
    - Pin the version.
    - Shuffle Choice options in shadow and advise runs.
    - Fit thresholds on 10–25 labels per question.
    - Re-fit when the traffic mix shifts.
    - Treat the state as untrusted.

## Rationale

- Typed answers with probabilities are the point of a decision model; squeezing them through
  Ask's text interface would lose them.
- A purposes table in code puts every threshold under review next to the questions it was fitted
  for, and a question version keeps a report from pooling two different questions.
- A threshold belongs to a model: the model is the admin's choice, so a threshold fitted on one
  never carries to another.
- A decision model's confident mistakes are shared by the language models that would check it,
  so it never stands alone before an action.

## Details

`types.ts` maps one to one onto the `system_one` wire (`wire.ts`); `calibration.ts` computes
reliability bins, AUROC, the Wilson threshold and the held-out check in code, never asking a
model. The act switches (`change-requests/core/decide/act/`) are built and off: one automatic Resume of an error
park, recorded on its decision before the signal and re-checked just before it, and a gate's
still-open items in front of its reviewer; each acts only through `resolveMode` and
`actThresholdFor` for the answering model. How it all works, for the next engineer, is
`_docs/decision-model.md`; the plan that built it is `_plans/jev/jev-pilots-implementation.md`.
