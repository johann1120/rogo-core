// `submit_file_changes` — what the developer actually did to the worktree
// (claude-5-prompt-alignment Phase 4.1).
//
// The developer was the last producer still ending its run with a fenced
// ```json block for a parser to scrape (`extractJsonBlock(text,
// 'fileChanges')`). A fence is not a contract: a run that forgot it, wrapped
// it in prose, or emitted a second block was a `failed` step with nothing to
// correct, and the model heard about the mistake only after its session had
// already ended.
//
// The shape is the SAME shape the fence carried — `filePath`, `operation`,
// `isTest`, `summary` — because everything downstream (`touchedAreas`, the
// assurance level the code map demands, the reviewer's checklist) reads that
// and nothing else. What changes is where it arrives and when it is checked:
// a submit tool call, validated in-session, denied with the exact violation.
//
// `fileChanges` is non-empty by construction. A phase that changed no file is
// a failed phase — the fence parser already treated an empty list that way
// (`status: 'failed'`, "developer produced no fileChanges summary"), it just
// said so an hour later.

import { z } from 'zod';

import { documentConformanceSchema } from '../../governance/documents.js';
import { facts, factsLength, legacyFactsIn, legacyFactsInRows } from '../../shared/common.js';
import {
  doerProtocolShape,
  reviseEnvelopeShape,
  reviseFixesField,
  storedFindingRevisionShape,
} from '../review-protocol.js';

import { submittedStepSchema } from './report-step.js';

export const fileOperationSchema = z.enum(['create', 'modify', 'delete']);
export type FileOperation = z.infer<typeof fileOperationSchema>;

// Submit-gate caps (activity-cards-rework Phase 0b), at the stored ceilings
// (operator, 2026-09-25): a tighter gate cost a rejected-submit round trip per
// overrun and bought nothing the card's fold does not already do. Each entry
// is capped by the schema below; the gate caps the field's TOTAL at the same
// number, so a list never buys more room than the string it replaced had —
// and refuses nothing the string-era gate accepted. Declared before the schema
// so each field's description states its total (pipeline-efficiency #1c).
export const SUBMIT_FILE_CHANGES_GATE_CAPS = { summary: 4000, fileSummary: 1000 } as const;

export const fileChangeSchema = z.object({
  // Repo-root-relative, as git names it. The gate rejects an absolute path
  // and one that climbs out of the worktree: both are unresolvable for every
  // reader downstream, starting with the code map.
  filePath: z.string().min(1).max(300),
  operation: fileOperationSchema,
  // Whether this file is test code. The reviewer's "the behaviour you added
  // has a test" check is only answerable when the producer says which of its
  // files are the tests.
  isTest: z.boolean(),
  // What changed and why — lines a reviewer can hold against the diff. A
  // string until 2026-09-25; `storedFileChangesSchema` still reads one.
  // `max: 4` is the three facts it shipped with plus the summary in front.
  summary: z
    .array(z.string().min(1).max(SUBMIT_FILE_CHANGES_GATE_CAPS.fileSummary))
    .max(4)
    .default([])
    .describe(
      'What changed in this file and why, one fact per entry. Optional: Rogo reads the file, its ' +
        'operation and whether it is a test from the work tree.',
    ),
});
export type SubmittedFileChange = z.infer<typeof fileChangeSchema>;

// `deferredSpecs` — declared once, for the whole submit and the revise envelope alike.
const deferredSpecsField = z
  .array(z.string().min(1).max(300))
  .max(50)
  .optional()
  .describe(
    'Spec files you added or changed in this phase that your sandbox cannot run (an e2e or ' +
      'browser spec that needs Docker or a running stack), repository-relative. Verification ' +
      'runs them after you deliver; a failure comes back to you. Each must be in your diff and ' +
      "be a spec file by the repository's spec patterns. Omit when every spec you wrote ran here.",
  );

// `deviations` (design-levels-adoption 7.3, principle 8: deviation is recorded, not refused) —
// declared once, for the whole submit and the revise envelope alike. What of the design's guidance
// the code departs from, and why: shown to the code review in its brief and to the person on the
// change request's page, never a send-back to design. A requirement that must hold is not guidance
// — its spec still runs (principle 7). Optional: a payload stored before it parses, and most phases
// follow the design.
export const DEVELOPER_DEVIATIONS_MAX = 20;
export const developerDeviationSchema = z.object({
  guidance: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe(
      'The design or plan guidance departed from, named so a reviewer finds it — its component, ' +
        "interface, file or decision (`P2`, `I1`, `the retry mechanics of the detailed design's " +
        'src/a.ts`) and what it says.',
    ),
  instead: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe('What the code does instead, in one sentence.'),
  why: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .describe('Why — what in the code made the guidance wrong or unworkable here.'),
});
export type DeveloperDeviation = z.infer<typeof developerDeviationSchema>;
const deviationsField = z
  .array(developerDeviationSchema)
  .max(DEVELOPER_DEVIATIONS_MAX)
  .optional()
  .describe(
    "Design or plan guidance your code departs from — an interface's shape, a mechanic, an error " +
      'path, where code lives — each with what it does instead and why. Your code review and the ' +
      'person see them; a deviation is never refused and never sends the design back. Omit when the ' +
      'code follows the guidance. Never a requirement: a requirement that must hold still holds.',
  );

// `needsDesignChange` (final-review-sends-fixes-to-developer 2.3) — only on the final review's fix
// (a revise at change-request scope): the reason the fix cannot be made without changing the
// design. The developer gate refuses it on any other run; the executor maps a delivery that
// carries it to a `blocked` step, the final gate parks for a person, and nothing else of the
// submit is applied (no commit, no push).
export const NEEDS_DESIGN_CHANGE_MAX = 2000;
const needsDesignChangeField = z
  .string()
  .trim()
  .min(1)
  .max(NEEDS_DESIGN_CHANGE_MAX)
  .optional()
  .describe(
    'Set it only when the fix cannot be made without changing the design: say which design ' +
      'decision stands in the way and why. The change request then parks for a person, and ' +
      'nothing else in this submit is applied. Omit it whenever the fix can be made in the code.',
  );

export const DERIVED_REPORT_VERSION = 2;
export const DEVELOPER_UNRESOLVED_MAX = 20;
const unresolvedField = z
  .array(z.string().trim().min(1).max(600))
  .max(DEVELOPER_UNRESOLVED_MAX)
  .optional()
  .describe(
    'Work this phase leaves open that a reviewer should know about: a known gap, a follow-up, a ' +
      'risk you could not remove. One line each. Omit when nothing is open.',
  );

export const submitFileChangesSchema = z.object({
  // What this phase now does that it did not before. It is the step's
  // `summary` everywhere the record is rendered.
  summary: facts({
    entry: SUBMIT_FILE_CHANGES_GATE_CAPS.summary,
    total: SUBMIT_FILE_CHANGES_GATE_CAPS.summary,
    describe:
      'What this phase now does that it did not before, one fact per entry — the first ' +
      'thing a reviewer reads. One sentence each; never a paragraph.',
  }),
  fileChanges: z.array(fileChangeSchema).max(2000).default([]),
  reportVersion: z.literal(DERIVED_REPORT_VERSION).optional(),
  revisedPaths: z.array(z.string().min(1).max(300)).max(2000).optional(),
  unresolved: unresolvedField,
  // Every planned step's final status (pipeline-efficiency #17). Optional, and
  // added without a contract bump: a payload stored before it parses, and a
  // phase with no planned steps has nothing to say here. The gate holds a
  // phase WITH steps to a final status for each one in this payload. Live
  // report_step calls never substitute for a missing final entry.
  steps: z
    .array(submittedStepSchema)
    .max(100)
    .optional()
    .describe(
      "Every planned step of this phase, including steps reported live, with its final status: 'done' when its doneMeans hold, or " +
        "'blocked' with the reason in note. One entry per step.",
    ),
  // Spec files this delivery added or changed that the developer's sandbox cannot run — an e2e or
  // browser spec that needs Docker (developer-loop-speed-and-judge-convergence 5.4). The gate keeps
  // only files in the delivered diff that match the repository's spec patterns
  // (`settings.verification.specPatterns`) and refuses any other entry; the accepted list rides on
  // the step output (`outputData.deferredSpecs`), where the required verification script reads it.
  // Optional: a payload stored before it parses, and most phases defer nothing.
  deferredSpecs: deferredSpecsField,
  // The guidance it departed from, and why (design-levels-adoption 7.3). Rides on the stored
  // payload, where the code review's brief and the page read it.
  deviations: deviationsField,
  // The developer's answers to its obligation list (design-review-convergence 7.3): one row per
  // repository document with a `must` or `explain` obligation, answered item by item. Optional
  // so a submission stored before the ledger parses; the gate demands the rows when the
  // developer was delivered documents that oblige it.
  documentConformance: z
    .array(documentConformanceSchema)
    .optional()
    .describe(
      'One row per repository document under "Obligations you answer": holds with an answer ' +
        'per obligation in items, not_applicable with a reason, or waived citing an accepted ' +
        'decision.',
    ),
  // The review protocol (design-review-convergence 8.2): a reply per open review thread,
  // decisions, assumptions, weakest points, answers. Optional, so stored submissions parse.
  ...doerProtocolShape,
  // A revise's `fixes` (obligation-list-review-and-scoped-revision 3.2), kept on the merged
  // report. Never asked for in a whole submit: `advertisedFileChangesSchema` leaves it out.
  fixes: reviseFixesField,
  ...storedFindingRevisionShape,
  // The final review's fix that needs the design changed (2.3), kept on the merged report so the
  // gate and the executor read it. Never asked for in a whole submit.
  needsDesignChange: needsDesignChangeField,
});
export type SubmitFileChangesInput = z.infer<typeof submitFileChangesSchema>;

// The whole report as the developer is asked for it — the submit without a revise's `fixes`:
// the submit tool's published shape, and the schema a prompt and a `result.json` author are shown.
export const advertisedFileChangesSchema = submitFileChangesSchema.omit({
  fileChanges: true,
  reportVersion: true,
  revisedPaths: true,
  readyCheck: true,
  fixes: true,
  responses: true,
  responseBase: true,
  needsDesignChange: true,
});

export const submitFileChangesGateSchema = submitFileChangesSchema.superRefine((v, ctx) => {
  const total = factsLength(v.summary);
  if (total > SUBMIT_FILE_CHANGES_GATE_CAPS.summary) {
    ctx.addIssue({
      code: 'custom',
      path: ['summary'],
      message: `summary is ${String(total)} characters across its entries; the cap is ${String(SUBMIT_FILE_CHANGES_GATE_CAPS.summary)}`,
    });
  }
  v.fileChanges.forEach((change, index) => {
    const fileTotal = factsLength(change.summary);
    if (fileTotal > SUBMIT_FILE_CHANGES_GATE_CAPS.fileSummary) {
      ctx.addIssue({
        code: 'custom',
        path: ['fileChanges', index, 'summary'],
        message: `summary is ${String(fileTotal)} characters across its entries; the cap is ${String(SUBMIT_FILE_CHANGES_GATE_CAPS.fileSummary)}`,
      });
    }
  });
});

// A developer submission as STORED: one written before `summary` and the
// per-file `summary` became lists still parses, each string as a one-entry
// list. Readers of records (the web's panels, a committed `result.json` at
// finalize) use this; the submit tool keeps the list-only schema. Held to the
// gate's caps: they are the stored ceilings, and a string within its old cap
// is one entry within the new total.
export const storedFileChangesSchema = z.preprocess(
  (raw) => legacyFactsInRows(legacyFactsIn(raw, ['summary']), 'fileChanges', ['summary']),
  submitFileChangesGateSchema,
);

// The one-line summary the step record carries. Written here, next to the
// schema, so the record and the rendered document cannot describe the same
// submission differently.
export function renderFileChangesSummary(payload: SubmitFileChangesInput): string {
  const tests = payload.fileChanges.filter((change) => change.isTest).length;
  const files = payload.fileChanges.length;
  const testPart = tests === 0 ? 'no test files' : `${String(tests)} test file(s)`;
  return `${String(files)} file(s) changed, ${testPart}`;
}

// ── the revise envelope (obligation-list-review-and-scoped-revision 3.2) ──
//
// What `submit_file_changes` takes on a revise — the run after a code review failed. The code is
// the work tree, which already holds the previous delivery: the developer fixes it there, on top
// of it, and the tree is diffed against the delivered one. The envelope edits the REPORT of that
// work — one `fileChanges` entry per file, the part named by its path — and carries the
// protocol fields: the steps (every run reports them again), the answers it changes (merged onto
// the base's by document and obligation number), the phase summary when it changes. A whole
// report is still accepted on a revise, unchanged.
export const reviseFileChangesSchema = z.object({
  ...reviseEnvelopeShape,
  summary: submitFileChangesSchema.shape.summary
    .optional()
    .describe(
      "The phase's summary, only when the fix changes what the phase does — it replaces the " +
        'previous one whole; absent, the previous one stands.',
    ),
  steps: submitFileChangesSchema.shape.steps,
  deferredSpecs: deferredSpecsField.describe(
    "Only when the list changes — it replaces your previous work's deferredSpecs whole; absent, " +
      'the previous list stands. Spec files your sandbox cannot run, each in your diff and a spec ' +
      "file by the repository's spec patterns.",
  ),
  unresolved: unresolvedField.describe(
    "Only when the list changes — it replaces your previous work's unresolved list whole; absent, " +
      'the previous list stands.',
  ),
  deviations: deviationsField.describe(
    "Only when the list changes — it replaces your previous work's deviations whole; absent, the " +
      'previous list stands. Design or plan guidance your code departs from, each with what it does ' +
      'instead and why; never refused, never a send-back to design.',
  ),
  documentConformance: z
    .array(documentConformanceSchema)
    .optional()
    .describe(
      'Only the answer rows you change — a row by documentId, its items by n; every other ' +
        'answer carries from your previous work unchanged.',
    ),
  needsDesignChange: needsDesignChangeField,
  ...doerProtocolShape,
});
export type ReviseFileChangesInput = z.infer<typeof reviseFileChangesSchema>;

export const advertisedReviseFileChangesSchema = reviseFileChangesSchema.omit({
  edits: true,
  fixes: true,
  readyCheck: true,
});
