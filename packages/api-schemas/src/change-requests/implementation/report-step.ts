// `report_step` — the developer's running confirmation, one step at a time
// (`plan-phases-and-steps.md` Design §3).
//
// Deliberately tiny. The step's own text (title, what it does, what done
// means) is already in `plan.yaml`; the developer is not restating it, it is
// SAYING WHERE IT IS. Everything else the file already knows.

import { z } from 'zod';

export const reportStepStatusSchema = z.enum(['started', 'done', 'blocked']);
export type ReportStepStatus = z.infer<typeof reportStepStatusSchema>;

export const reportStepSchema = z.object({
  // The step id from `plan.yaml` for the phase being worked ('S1', 'S2', …).
  step: z.string().min(1).max(20),
  status: reportStepStatusSchema,
  // Free text, one line: what was actually done differently, or — on
  // `blocked` — why it could not be. Required for `blocked`: a blocked step
  // with no reason is the one report nobody can act on (enforced by the
  // handler, not the schema, so the refusal reads as corrective text).
  //
  // No `max`: this shape is the tool's registered input schema, so a cap here
  // is enforced by the MCP host as a bare -32602 (8 refused calls on CR-3). The
  // handler cuts a long note to plan.yaml's `PLAN_FILE_STEP_NOTE_MAX` at a
  // sentence, marked (pipeline-efficiency #1c).
  note: z
    .string()
    .optional()
    .describe(
      'One line: what you did differently from the plan, or — when blocked — why. ' +
        'plan.yaml keeps 300 characters; a longer note is cut at a sentence.',
    ),
  // The files this step actually touched, when they differ from what the plan
  // said. Omitted = the plan's own list stands.
  files: z.array(z.string().min(1).max(300)).optional(),
});
export type ReportStepInput = z.infer<typeof reportStepSchema>;

// A step's FINAL status, delivered in `submit_file_changes` (`steps`) rather
// than by a `report_step` call (pipeline-efficiency #17). The submit gate needs
// every planned step settled; CR-3 spent 39 `report_step` calls, 29 of them
// requests that did nothing else, saying so one step at a time. `report_step`
// stays for live progress on the page; every planned step must still appear
// in the final submission, including steps already reported live.
//
// Final, so no order applies and there is no `started`. Written to the plan
// file by the submit handler exactly as a `report_step` with the same status
// would have been (`developer/tools.ts`, one writer).
export const submittedStepStatusSchema = z.enum(['done', 'blocked']);

export const submittedStepSchema = z.object({
  // The step id from the plan for the phase being worked ('S1', 'S2', …).
  step: z.string().min(1).max(20),
  status: submittedStepStatusSchema,
  // Uncapped for the same reason `reportStepSchema.note` is: display prose,
  // cut to `PLAN_FILE_STEP_NOTE_MAX` at a sentence before it is kept. A
  // `blocked` step without one is refused by the gate, as corrective text.
  note: z
    .string()
    .optional()
    .describe(
      'One line: what you did differently from the plan, or — when blocked — why (required ' +
        'for blocked). The plan keeps 300 characters; a longer note is cut at a sentence.',
    ),
});
export type SubmittedStep = z.infer<typeof submittedStepSchema>;
