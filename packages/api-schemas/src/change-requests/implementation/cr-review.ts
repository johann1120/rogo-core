// `submit_review` — the final reviewer's verdict at the merge gate
// (claude-5-prompt-alignment Phase 4.2).
//
// `cr_reviewer` was the last live activity still emitting a fenced ```json
// block for a scanner to pick out of its chat prose. The three keys are the
// ones that block was already carrying, so nothing downstream has to learn a
// new word — what changes is that they now arrive as a tool call the gate can
// refuse with a reason, instead of as text the parser had to guess at. The
// old fallback guessed by looking for the word "approved" in the transcript.
//
// The severity ladder is the one `_docs/prompts/_blocks/severity.md` teaches
// this reviewer, verbatim. An enum that disagreed with the block would deny
// every first submission for using the vocabulary the prompt just taught it.

import { z } from 'zod';
import {
  UPSTREAM_CONFORMANCE_DESCRIPTION,
  upstreamConformanceSchema,
} from '../../governance/documents.js';
import { findingObligationIdSchema } from '../../governance/obligations.js';
import { facts, factsLength, legacyFactsIn, legacyFactsInRows } from '../../shared/common.js';
import { reviewerProtocolShape, reviewFindingProtocolShape } from '../review-protocol.js';

export const crReviewSeveritySchema = z
  .enum(['blocker', 'major', 'minor', 'note'])
  .describe(
    'How much this issue matters. Report every issue you find at its honest severity: ' +
      'the gate decides what blocks, you decide what is true.\n' +
      'blocker: the change is wrong, unsafe, or does not do what was asked — shipping ' +
      'it causes a defect, a regression, or a security or data problem. An approval ' +
      'cannot carry one.\n' +
      'major: correct but materially deficient — a missing test for behaviour that can ' +
      'break, a contract left ambiguous, a failure mode nobody handled.\n' +
      'minor: real but small — naming, a clearer structure, a redundant branch.\n' +
      'note: context worth having that asks nothing of the author.\n' +
      'Two symmetrical failures: inflating severity to be heard teaches the pipeline to ' +
      'discount your blockers, and holding back a finding because it feels too small — ' +
      'or because you are unsure it blocks — is the one loss no later stage can ' +
      'recover. Uncertain? Report it as minor and move on.',
  );
export type CrReviewSeverity = z.infer<typeof crReviewSeveritySchema>;

// Submit-gate caps (activity-cards-rework Phase 0b), the default `CrReviewCaps`
// (operator, 2026-09-25): a tighter gate cost a rejected-submit round trip per
// overrun and bought nothing the card's fold does not already do. Each entry
// is capped by the schemas below; the gate caps the field's TOTAL at the same
// number, so a list never buys more room than the string it replaced had.
// Same output type as the submit schema, so the contract's `TPayload` does not
// change. Declared before the schemas so each field's description states its
// total (pipeline-efficiency #1c). Stored reviews read at
// `CR_REVIEW_STORED_CEILING`, not at these (settings-registry 5.2a).
export const SUBMIT_REVIEW_GATE_CAPS = { comments: 4000, description: 2000 } as const;

// The caps a submitted final review is held to (settings-registry 5.2a, decision 5): the most
// characters in one entry of `comments` / an issue's `description`, and in all of its entries
// together. They drive the submit schema, the advertised tool schema and the prompt's schema
// section. A reader of a STORED review never takes them — it reads at the fixed ceiling
// (`storedReviewSchema`).
export interface CrReviewCaps {
  readonly comments: number;
  readonly description: number;
}

// The fixed ceiling every reader of a stored final review holds both fields to, entry and total
// (decision 5 / 1.4a): at least as high as the settings' declared maximums, and as high as a
// person's verdict text the merge-gate ticket's resolve route takes (`interactive-ticket.ts`) —
// `humanPayload` puts that text, whole, into `comments[0]` and `issues[0].description[0]`.
export const CR_REVIEW_STORED_CEILING = 20_000;

// The final-review schemas that carry a cap, built for `caps`. Pure: every call builds fresh
// instances (each `facts()` list registered as one), so a schema built for one run's caps never
// leaks into another's.
export function crReviewSchemas(caps: CrReviewCaps) {
  const issue = z.object({
    // The issue's handle within this one review (_plans/review-panels.md 1.3) — what a panel's
    // consolidator names when it disposes of it. Rogo fills it by position (`i1`, `i2`, …) at
    // submit and when a stored review is read (`fillCrReviewIssueIds`), so the model is never
    // asked for one: the submit tool and the prompt advertise the issue without it.
    id: z
      .string()
      .optional()
      .describe('Rogo numbers the issues by position (i1, i2, …) when this is left out.'),
    severity: crReviewSeveritySchema,
    // What is wrong, in terms the developer can act on without guessing which
    // file was meant. A string until 2026-09-25; `storedReviewSchema` still
    // reads one.
    description: facts({
      entry: caps.description,
      total: caps.description,
      describe:
        'What is wrong, one fact per entry — in terms the developer can act on without ' +
        'guessing which file was meant.',
    }),
    // The files it is about (final-review-sends-fixes-to-developer 1.1): a rejection sends the
    // developer a fix bounded by them, so a `rejected` decision needs an issue that names one (the
    // gate's `rejectionRule`). Repo paths, normalised by the contract's `normalise`.
    files: z
      .array(z.string().min(1).max(400))
      .max(50)
      .default([])
      .describe(
        'The repository files this issue is about, each `path` or `path:line`, relative to the ' +
          "repository root. A rejection sends the developer a fix bounded by its issues' files, " +
          'so a rejection names at least one; an issue about no file leaves this empty.',
      ),
    // The obligation it is about (design-review-convergence 7.4): a `blocker` names one disputed.
    obligationId: findingObligationIdSchema(),
    // The review protocol's per-finding fields (design-review-convergence 8.2). The final review
    // runs once, so it continues no thread; `outOfScope` still files a follow-up.
    ...reviewFindingProtocolShape,
  });

  const submit = z.object({
    decision: z
      .enum(['approved', 'rejected'])
      .describe(
        'The merge gate.\n' +
          'approved: the change request merges. It cannot carry a blocker-severity issue; ' +
          'if something really does block, the decision is rejected.\n' +
          'rejected: the developer fixes the issues, bounded by the files they name; the ' +
          'change is verified and comes back to this review. It needs at least one issue ' +
          'that names its files — a rejection nobody can act on stops the work without ' +
          'saying what would restart it. If nothing is actually wrong, the decision is approved.',
      ),
    // The overall assessment, and on a rejection what must change. Non-empty:
    // a verdict nobody can read is a verdict nobody can act on. A string until
    // 2026-09-25; `storedReviewSchema` still reads one, and a person's verdict
    // text arrives wrapped as a one-entry list.
    comments: facts({
      entry: caps.comments,
      total: caps.comments,
      describe:
        'The overall assessment, and on a rejection what must change, one fact per entry. ' +
        'One sentence each; never a paragraph.',
    }),
    issues: z.array(issue).default([]),
    // The reviewer's attestation of the upstream producers' lists (audit-pipeline Phase 7;
    // per obligation since design-review-convergence 7.4): the union of every doer's list it
    // was shown. Empty when it was shown no producer that stamped one.
    upstreamConformance: z
      .array(upstreamConformanceSchema)
      .default([])
      .describe(UPSTREAM_CONFORMANCE_DESCRIPTION),
    // The review protocol (8.2): questions and coverage; a single cycle has no thread to close.
    ...reviewerProtocolShape,
  });

  // The field totals, which JSON schema cannot say: a `superRefine` on the same object, so the
  // output type (and `.shape`) is the submit schema's.
  const gate = submit.superRefine((v, ctx) => {
    const total = factsLength(v.comments);
    if (total > caps.comments) {
      ctx.addIssue({
        code: 'custom',
        path: ['comments'],
        message: `comments is ${String(total)} characters across its entries; the cap is ${String(caps.comments)}`,
      });
    }
    v.issues.forEach((issue, index) => {
      const issueTotal = factsLength(issue.description);
      if (issueTotal > caps.description) {
        ctx.addIssue({
          code: 'custom',
          path: ['issues', index, 'description'],
          message: `description is ${String(issueTotal)} characters across its entries; the cap is ${String(caps.description)}`,
        });
      }
    });
  });

  return { issue, submit, gate };
}

// The default instances, at `SUBMIT_REVIEW_GATE_CAPS` — what the contract registers and what
// every reader that takes no setting uses.
export const {
  issue: crReviewIssueSchema,
  submit: submitReviewSchema,
  gate: submitReviewGateSchema,
} = crReviewSchemas(SUBMIT_REVIEW_GATE_CAPS);
export type CrReviewIssue = z.infer<typeof crReviewIssueSchema>;
export type SubmitReviewInput = z.infer<typeof submitReviewSchema>;

// The id each issue of a final review goes by (_plans/review-panels.md 1.3): a sent id is kept
// when it is a non-empty string no earlier issue already holds; every other issue is numbered
// by its position — the third issue is `i3` — moving on to the next free number when a kept id
// already took that one. Deterministic, so the submit path and every later read of the stored
// review agree, and unique within the review. Takes the issues as sent: an entry that is not
// an object still has its place.
export function crReviewIssueIds(issues: readonly unknown[]): string[] {
  const kept = issues.map((issue) => sentId(issue));
  const taken = new Set<string>();
  const owned = kept.map((id) => {
    if (id === null || taken.has(id)) return null;
    taken.add(id);
    return id;
  });
  return owned.map((id, position) => {
    if (id !== null) return id;
    let n = position + 1;
    while (taken.has(`i${String(n)}`)) n += 1;
    const filled = `i${String(n)}`;
    taken.add(filled);
    return filled;
  });
}

function sentId(issue: unknown): string | null {
  if (issue === null || typeof issue !== 'object' || Array.isArray(issue)) return null;
  const id: unknown = (issue as Record<string, unknown>)['id'];
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  return trimmed === '' ? null : trimmed;
}

// Gives every issue object in a raw final review its id (`crReviewIssueIds`), leaving anything
// that is not the expected shape for the schema to refuse. The ONE filler: the contract's
// `normalise` runs it on a submission, `storedReviewSchema` on every stored read. Pure.
export function fillCrReviewIssueIds<T>(raw: T): T {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const issues: unknown = (raw as Record<string, unknown>)['issues'];
  if (!Array.isArray(issues)) return raw;
  const ids = crReviewIssueIds(issues);
  return {
    ...raw,
    issues: issues.map((issue: unknown, position) =>
      issue !== null && typeof issue === 'object' && !Array.isArray(issue)
        ? { ...issue, id: ids.at(position) }
        : issue,
    ),
  };
}

// A final review as STORED: one written before `comments` and the issue
// `description` became lists still parses, each string as a one-entry list,
// and one written before issues had ids reads with them, numbered by position.
// Readers of records use this; the submit tool keeps the list-only schema. Held to
// the fixed ceiling, never the submit caps (decision 5 / 1.4a): a review accepted
// under any cap the settings allow reads back, and so does a person's verdict
// text, which only the route caps. A string within its old cap is one entry
// within the new total.
export const storedReviewSchema = z.preprocess(
  (raw) =>
    fillCrReviewIssueIds(
      legacyFactsInRows(legacyFactsIn(raw, ['comments']), 'issues', ['description']),
    ),
  crReviewSchemas({ comments: CR_REVIEW_STORED_CEILING, description: CR_REVIEW_STORED_CEILING })
    .gate,
);

// The deterministic plain-text rendition, for the string channel the gate,
// the event log, the CR history and the review card already surface. Rendered
// once, here — the same job `renderCodeReviewSummary` does for the phase
// reviewer.
export function renderCrReviewSummary(payload: SubmitReviewInput): string {
  const lines: string[] = [crReviewHeadline(payload), ...payload.comments];
  for (const issue of payload.issues) {
    lines.push(`[${issue.severity}] ${issue.description.join(' ')}`);
  }
  return lines.join('\n');
}

function crReviewHeadline(payload: SubmitReviewInput): string {
  const count = String(payload.issues.length);
  return payload.decision === 'approved'
    ? `Approved for merge — ${count} issue(s), none blocking.`
    : `Merge blocked — ${count} issue(s).`;
}
