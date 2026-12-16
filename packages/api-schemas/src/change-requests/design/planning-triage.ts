// `submit_planning_triage` — the planning router's deliverable (design-stage
// req §12, §35).
//
// Inputs are deliberately NOT fields here: the design doc set, risk register,
// open questions and decision memory arrive through context directives, and
// the payload only REFERENCES them (`satisfies`, `revisitsRisks`,
// `addressesConditions`) — which is exactly what a pure gate can check.

import { z } from 'zod';

import { facts } from '../../shared/common.js';

export const planningPhaseSchema = z.object({
  id: z.string().min(1).max(20), // 'P1', 'P2', …
  goal: z
    .string()
    .min(1)
    // Raised from 300 on the evidence — `phases.N.goal` overran it
    // (contract-submit-retry-loops Phase 2).
    .max(600)
    .describe(
      'What this phase makes true, stated as an outcome someone can check when it ' +
        'lands — not a list of the files it touches.',
    ),
  // Requirement ids this phase satisfies — assessment R-ids AND design-derived
  // D-ids (req §33) enter identically. min(1): no phase exists without a
  // requirement behind it.
  satisfies: z
    .array(z.string().min(1))
    .min(1)
    .describe(
      'Requirement ids this phase satisfies — assessment R-ids and design-derived ' +
        'D-ids count the same. The gate checks every id exists, so copy them; a phase ' +
        'with nothing behind it is not a phase. Not every requirement has to land in ' +
        'some phase: an intentionally partial slicing is allowed and plan review ' +
        'checks coverage, so never invent a phase to fill a gap.',
    ),
  // Ordering constraints: phases that must complete first, with the why.
  after: z
    .array(
      z.object({
        phaseId: z.string().min(1).max(20),
        why: z
          .string()
          .min(1)
          // Raised from 200 on the evidence — `phases.N.after.M.why` overran it.
          .max(600)
          .describe(
            'What this phase would be unable to do if the other had not run — a real ' +
              'dependency (a shape, a migration, a config that must exist first), not ' +
              'a preference about order.',
          ),
      }),
    )
    .default([])
    .describe(
      'Phases that must complete before this one. Only real dependencies: the ordering ' +
        'graph must run one way, and the gate rejects a cycle, a phase after itself, ' +
        'or a phase id this submission never declared.',
    ),
  // The riskiest work inside this phase — what the plan should isolate.
  riskiestPart: z
    .string()
    .max(300)
    .optional()
    .describe(
      'The one part of this phase most likely to go wrong or to be discovered wrong ' +
        'late — the unproven assumption, the integration nobody has exercised, the ' +
        'data that has to survive. Name the work, not the feeling ("the backfill of ' +
        'existing rows", not "this is complex"). Omit it only when the phase has no ' +
        'part riskier than the rest.',
    ),
  // Beyond code: migrations, seed data, config, docs, rollout (req §12).
  beyondCode: z
    .array(z.string().max(200))
    .default([])
    .describe(
      'Work this phase needs that is not application code: migrations and backfills, ' +
        'seed or fixture data, configuration and secrets, documentation, rollout or ' +
        'rollback steps. One item per entry, each at most 200 characters — the release plan ' +
        'picks these entries as written, so write each as the work itself. These are what a ' +
        'plan silently drops, which is why they are asked for here rather than left to the ' +
        'planner.',
    ),
  // Risk-register ids (design risks) this phase revisits (req §35).
  revisitsRisks: z
    .array(z.string().min(1))
    .default([])
    .describe(
      "Ids from the design's risk register that this phase re-opens or has to settle. " +
        "Use the register's own ids — the gate rejects an id it never recorded, and " +
        'rejects any entry at all when no design ran.',
    ),
  // Review-condition ids (checkAt:'planning', from the design review verdict)
  // this phase discharges (req §18; gate P6).
  addressesConditions: z
    .array(z.string().min(1))
    .default([])
    .describe(
      'Ids of design-review conditions (the ones marked checkAt: planning) this phase ' +
        'discharges. Every such condition must land in exactly one phase — the gate ' +
        'refuses a submission that leaves one unplaced, and refuses an id the review ' +
        'never raised.',
    ),
});
export type PlanningPhase = z.infer<typeof planningPhaseSchema>;

export const submitPlanningTriageSchema = z.object({
  request: z.object({
    restated: facts({
      describe:
        'The request restated in your own words, one fact per entry — what is asked for, ' +
        'not how. Never a paragraph joined with semicolons.',
    }),
  }),
  // Told, not inferred (req §12): the workflow states whether design ran and
  // the contract's `normalise` writes it here on a submit — the model is not
  // asked for it (pipeline-efficiency #9b). The gate cross-checks, which is
  // the whole check for a hand-written result.json. Never derived from
  // "design.md wasn't on disk".
  designWasSkipped: z
    .boolean()
    .describe(
      'Echo what the message told you about whether the design stage ran. The gate ' +
        'checks it against what actually happened, so a guess is caught. Never infer ' +
        'it from a missing file: if design was skipped you are slicing from the ' +
        'requirements alone, and saying so is the point.',
    ),
  phases: z
    .array(planningPhaseSchema)
    .min(1)
    .describe(
      'How the implementation is sliced, in the order it will be built. A phase is one ' +
        'coherent piece of work that can be verified on its own when it lands; ' +
        'everything a phase needs to be checkable — the code and its tests — belongs ' +
        'in the same phase. Split when a piece can be verified without the rest, when ' +
        'it must land before something else can be built, or when it isolates the ' +
        'riskiest work. Do not split to make the list look thorough: a single-phase ' +
        'verdict is a complete verdict, not a lazy one, and a phase nobody can verify ' +
        'alone is one phase too many.',
    ),
  // The first phase is the thinnest end-to-end slice with the riskiest part
  // front-loaded — named, justified, and gate-checked. On a submit Rogo names
  // it (`phaseId` = `phases[0].id`, the contract's `normalise`); the model
  // writes only `why`.
  thinnestSlice: z.object({
    phaseId: z.string().min(1).max(20),
    why: facts({
      describe:
        'Why this phase is the thinnest end-to-end slice, one fact per entry — what it ' +
        'exercises, which risk it front-loads. Never a paragraph joined with semicolons.',
    }),
  }),
  // Open questions surviving the design boundary, with owners (req §35).
  carriedQuestions: z
    .array(
      z.object({
        question: z.string().min(1).max(300),
        owner: z
          .enum(['requester', 'design', 'operator'])
          .describe(
            'Who is the only one who can answer it.\n' +
              'requester: it is about what they want, and nobody else can settle it.\n' +
              'design: the code or a design decision answers it — it survived only ' +
              'because it was never read or decided.\n' +
              'operator: it needs whoever runs this system or its environment — ' +
              'access, credentials, an environment or policy call.',
          ),
        blocking: z
          .boolean()
          .describe(
            'True only when implementation cannot honestly start without the answer — ' +
              'it is surfaced on the change request as work waiting on a person. False ' +
              'when a phase can proceed on a stated assumption; say the assumption in ' +
              'the question so the reader knows what was assumed.',
          ),
      }),
    )
    .default([])
    .describe(
      'Open questions that survived the design boundary and still bear on how the work ' +
        'is sliced. A question the design already answered is not carried.',
    ),
});
export type SubmitPlanningTriageInput = z.infer<typeof submitPlanningTriageSchema>;
