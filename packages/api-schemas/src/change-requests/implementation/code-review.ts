// `submit_code_review` — the code reviewer's verdict (review-levels Phase 1).
//
// Code review was the last review still emitting prose-JSON: a fenced block
// the parser scraped, with `issues` free-form and nothing to check. Levels
// are meaningless on top of that — L2's whole lever is "the reviewer must
// reproduce its own finding", and there was no field to record it in.
//
// Three things the shape enforces that prose could not:
//
//  1. **Every finding is cited.** `file`, `line` and a QUOTED source snippet
//     are required, so an uncited finding cannot be expressed. A finding
//     whose file the worktree does not have is *dropped* by
//     `admissibleFindings` — dropped, never silently downgraded.
//  2. **Evidence is typed, not asserted.** `verification` says how the
//     finding was established, from `reproduced` (a check Rogo ran showed it) down to
//     `unverified` (read-only suspicion). L2 raises the bar against this
//     field rather than against the prompt's tone.
//  3. **Nits are capped, not rationed by exhortation.** At most five ride in
//     `findings`; the remainder is a COUNT. Comprehensiveness-seeking
//     critiques carry more hallucinations, so the cap is structural.
//
// There is no size limit: the reviewer reviews what it is given, however large
// (cr-throughput-review-and-verification Phase 1). The review window — the
// `split_required` verdict and the reviewer's own line count, `changedLoc` — is
// gone from the submit; `storedCodeReviewSchema` still reads records that carry
// them.

import { z } from 'zod';
import {
  documentConformanceSchema,
  UPSTREAM_CONFORMANCE_DESCRIPTION,
  upstreamConformanceSchema,
} from '../../governance/documents.js';
import { findingObligationIdSchema } from '../../governance/obligations.js';
import { normalizeRepoPath } from '../../primitives/paths.js';
import {
  facts,
  factsLength,
  legacyFactsIn,
  legacyFactsInRows,
  optionalFacts,
} from '../../shared/common.js';
import {
  claimSchema,
  closedRowsShape,
  findingTargetShape,
  reviewerProtocolShape,
  reviewFindingProtocolShape,
} from '../review-protocol.js';

// Google's review ordering, top to bottom. A finding says which rung it is
// on, so "style never blocks" is checkable rather than hoped for.
export const codeReviewCategorySchema = z
  .enum(['design_fit', 'correctness', 'complexity', 'tests', 'naming', 'comments'])
  .describe(
    'Which rung of the review ladder the finding sits on, in descending importance. ' +
      'Style never blocks: a finding in the bottom rungs is a nit unless you can say ' +
      'what breaks.\n' +
      'design_fit: the change does not match the design or lands in the wrong place — ' +
      'including code that works but sits in an area the change never named.\n' +
      'correctness: it does not do what it is supposed to do, or breaks something that ' +
      'did.\n' +
      'complexity: it works but is harder to follow or change than the problem ' +
      'requires.\n' +
      'tests: behaviour that can break is untested, or a test proves nothing.\n' +
      'naming: a name misleads about what the thing is or does.\n' +
      'comments: a comment is missing where the code cannot explain itself, or says ' +
      'something the code does not do.',
  );
export type CodeReviewCategory = z.infer<typeof codeReviewCategorySchema>;

// How the finding was established. The ladder IS the admissible-evidence
// axis: assertion → citation → execution.
export const codeReviewVerificationSchema = z
  .enum([
    // A check Rogo ran for the reviewer (`run_check`) showed the defect.
    'reproduced',
    // A test a check Rogo ran for the reviewer fails because of the defect.
    'test_fails',
    // Typecheck / lint / a read of the code proves it without running anything.
    'static_confirmed',
    // Suspicion. Admissible at L1, labelled, and severity-barred above it.
    'unverified',
  ])
  .describe(
    'How you established this finding — evidence, not confidence. Claim only the grade ' +
      'you actually reached.\n' +
      'reproduced: a check Rogo ran for you through run_check showed the defect. Name the ' +
      "check's kind and files in evidence.\n" +
      'test_fails: a test that check ran fails because of this. Name the test in ' +
      'evidence.\n' +
      'static_confirmed: reading the code, the types or a lint/typecheck run proves it ' +
      'without a check. Nothing else is needed.\n' +
      'unverified: you suspect it but have not established it. Honest and allowed — but ' +
      'it can never carry a blocking finding, and from review level 2 it is not ' +
      'admissible at minor or nit either. Establish it or drop it.\n' +
      'Claiming reproduced or test_fails with no evidence is refused; downgrading to ' +
      'static_confirmed is always the safe correction.',
  );
export type CodeReviewVerification = z.infer<typeof codeReviewVerificationSchema>;

export const codeReviewSeveritySchema = z
  .enum(['blocking', 'major', 'minor', 'nit'])
  .describe(
    'How much this finding matters. These are the words THIS tool accepts — the same ' +
      'ladder the severity guidance teaches, whose top and bottom rungs it names ' +
      "'blocker' and 'note'.\n" +
      'blocking: shipping this causes a defect, a regression, or a security or data ' +
      'problem. It stops the pipeline, so it must be established — a blocking finding ' +
      'marked unverified is refused, and an approve cannot carry one at all.\n' +
      'major: correct but materially deficient — untested behaviour that can break, an ' +
      'ambiguous contract, an unhandled failure mode.\n' +
      'minor: real but small — naming, a clearer structure, a redundant branch.\n' +
      'nit: preference. Style is never a blocker: inside this change it is dropped, ' +
      "unless an obligation asks for it — then it is that obligation's dispute. From " +
      'the second cycle onwards a nit is refused outright — by then the only findings ' +
      'worth a cycle are ones that earn it.\n' +
      'Only blocking is about this change. It is either a dispute of the obligation it ' +
      'fails, or a material defect in this change that no obligation describes, which ' +
      'blocks on its own evidence: leave obligationId out and state its relevance with ' +
      'basis requirement or regression. Never invent an obligation for it and never ' +
      'dispute one it does not fail. major, minor and nit are for a real concern outside ' +
      'this change (outOfScope: true), which Rogo files as a follow-up for a person — ' +
      'never rank a defect inside this change down to keep it. Inflating severity ' +
      'teaches the pipeline to discount you.',
  );
export type CodeReviewSeverity = z.infer<typeof codeReviewSeveritySchema>;

// Submit-gate caps (activity-cards-rework Phase 0b), at the stored ceilings
// (operator, 2026-09-25): a finding over 400 cost a full rejected-submit round
// trip on a local model and bought nothing — the card folds regardless.
// Length is asked for in the prompt, not enforced by a retry. Each entry is
// capped by the schemas below; the gate caps each field's TOTAL at the same
// number, so a list never buys more room than the string it replaced had.
// Declared before the schemas so each field's description states its total
// (pipeline-efficiency #1c).
export const SUBMIT_CODE_REVIEW_GATE_CAPS = {
  summary: 4000,
  finding: 2000,
  evidence: 1000,
} as const;

export const codeReviewFindingSchema = z.object({
  id: z.string().min(1).max(40), // 'f1', …
  // The citation. All three are required together: a path with no line is a
  // gesture, and a line with no quote cannot be checked against the file.
  file: z.string().min(1).max(300),
  line: z.number().int().min(1),
  // The source text AT that line, copied. Short enough to be a citation and
  // long enough to be findable — a two-character "quote" cites nothing.
  quote: z.string().min(8).max(600),
  // What is wrong, one fact per entry — the citation carries the location. A
  // string until 2026-09-25; `storedCodeReviewSchema` still reads one.
  finding: facts({
    entry: SUBMIT_CODE_REVIEW_GATE_CAPS.finding,
    total: SUBMIT_CODE_REVIEW_GATE_CAPS.finding,
    describe:
      'What is wrong and why it matters, one fact per entry — the citation already ' +
      'says where. Never facts joined with semicolons into one entry.',
  }),
  category: codeReviewCategorySchema,
  severity: codeReviewSeveritySchema.default('major'),
  verification: codeReviewVerificationSchema.default('unverified'),
  // What Rogo ran for the reviewer, when `verification` says a check showed it: the check's kind
  // and files, the failing test's name, the typecheck error. One entry per check.
  evidence: optionalFacts({
    entry: SUBMIT_CODE_REVIEW_GATE_CAPS.evidence,
    total: SUBMIT_CODE_REVIEW_GATE_CAPS.evidence,
    describe:
      'The check Rogo ran for you and what it showed, one entry per check — its kind and ' +
      'files, the failing test, the typecheck error.',
  }),
  // The obligation it is about (design-review-convergence 7.4): a `blocking` finding names one
  // disputed.
  obligationId: findingObligationIdSchema().describe(
    'The obligation this is about, `<documentId>#<n>` from the list you attest, when the ' +
      'finding is a dispute of one: you dispute that obligation in upstreamConformance, and ' +
      'every obligation you dispute on a send-back has one finding. Leave it out for a ' +
      'material defect in this change that no obligation describes: that finding blocks on ' +
      'its own evidence and states its relevance with basis requirement or regression.',
  ),
  // The review protocol's per-finding fields (design-review-convergence 8.2).
  ...reviewFindingProtocolShape,
  // The one part of the developer's report it is about (verified-review-cycle 5.2): a reported
  // file, by its path — what `file:line` already names when the file is in the report.
  ...findingTargetShape('a reported file by its path, `src/a.ts`'),
  // What the finding says the code does, as a claim (verified-review-cycle 11.3): the shared claim
  // shape, checked by the one verifier before the finding reaches the developer. Optional on the
  // wire, so a stored review parses; owed on a blocking correctness finding established by reading
  // (`findingClaimOwed`).
  claim: claimSchema
    .optional()
    .describe(
      'What the finding says the code does, as one claim — usually can_throw, reachable, failure ' +
        'or retention (e.g. "this call can throw and nothing catches it": kind failure, outcome ' +
        "propagates). Rogo's verifier reads the code and checks it before the developer sees the " +
        'finding: a refuted claim is told to you, and a blocking finding resting on it is refused ' +
        'until you change the claim, drop the finding, or give counterEvidence. A confirmed one ' +
        'keeps the finding blocking. Required on a blocking correctness finding marked ' +
        'static_confirmed. Ids k1, k2, … unique across your findings.',
    ),
});

/**
 * Whether a finding owes a claim (verified-review-cycle 11.3): a blocking correctness finding
 * established by reading the code (`static_confirmed`) — exactly what the claim verifier can read.
 * A check that showed the defect, or a failing test, is stronger evidence than reading; the other rungs state no behaviour.
 */
export function findingClaimOwed(finding: {
  severity: CodeReviewSeverity;
  category: CodeReviewCategory;
  verification: CodeReviewVerification;
}): boolean {
  return (
    finding.severity === 'blocking' &&
    finding.category === 'correctness' &&
    finding.verification === 'static_confirmed'
  );
}
export type CodeReviewFinding = z.infer<typeof codeReviewFindingSchema>;

// The verdicts a reviewer submits.
export const CODE_REVIEW_VERDICTS = ['approve', 'revise'] as const;

// The verdicts a STORED record may carry: the submit's, and `split_required`, the review
// window's verdict until the size limit was removed (cr-throughput-review-and-verification
// Phase 1). It rejected the BATCH, so it reads as a rejection wherever a stored record is read.
export const STORED_CODE_REVIEW_VERDICTS = [...CODE_REVIEW_VERDICTS, 'split_required'] as const;

// Everything but the verdict — the same for the submit and for a stored record.
const codeReviewBodyShape = {
  findings: z.array(codeReviewFindingSchema).default([]),
  // What the gate, the event log and the CR history all render; its first
  // fact is the hoisted one-line `summary` — the list's summary under the
  // shared rule (`SUMMARY`, which `facts()` appends). Per-entry cap here, the
  // total in the gate below.
  summary: facts({
    entry: SUBMIT_CODE_REVIEW_GATE_CAPS.summary,
    total: SUBMIT_CODE_REVIEW_GATE_CAPS.summary,
    describe:
      'The review in facts, one per entry — the verdict and why. One sentence each; ' +
      'never a paragraph.',
  }),
  // The reviewer's own rows on its delivered documents (doc-catalog Phase 5). No longer owed
  // since the obligation ledger (design-review-convergence 7.2); kept so stored payloads parse.
  documentConformance: z.array(documentConformanceSchema).default([]),
  // The reviewer's attestation of the producer's list, one row per obligation (7.4).
  upstreamConformance: z
    .array(upstreamConformanceSchema)
    .default([])
    .describe(UPSTREAM_CONFORMANCE_DESCRIPTION),
  // The review protocol (8.2): closes, questions, coverage. Optional, so stored reviews parse.
  ...reviewerProtocolShape,
  // A round-2-or-later answer to each finding of the reviewer's last verdict
  // (verified-review-cycle 5.5). Optional; the protocol rule says when it is owed.
  ...closedRowsShape,
};

// Payload-only coherence, for submitted and stored reviews alike.
interface CodeReviewRefined {
  verdict: string;
  findings: readonly { severity: CodeReviewSeverity }[];
}

// The context-dependent send-back reason belongs to the gate: a prepared completion condition
// can supply it without a model inventing a source-code finding.
// An approval cannot carry a blocking finding: that is a `revise` written
// in the wrong box.
const approveCarriesNoBlocking = (v: CodeReviewRefined): boolean =>
  v.verdict !== 'approve' || !v.findings.some((f) => f.severity === 'blocking');
const APPROVE_CARRIES_NO_BLOCKING = {
  message: 'approve cannot carry a blocking finding — that is a revise',
};

export const submitCodeReviewSchema = z
  .object({
    verdict: z
      .enum(CODE_REVIEW_VERDICTS)
      .describe(
        'The outcome for this batch of work. Only approve lets the phase move on to ' +
          'CI and commit.\n' +
          'approve: the change is right, and nothing in it blocks. It cannot carry a ' +
          'blocking finding — that combination says two opposite things.\n' +
          'revise: something must change before this ships. Needs a prepared mandatory completion condition or at least one cited ' +
          'finding, and every finding must cite a file that exists in the worktree. ' +
          'It costs a full developer cycle, so spend it on findings that earn one.',
      ),
    ...codeReviewBodyShape,
  })
  .refine(approveCarriesNoBlocking, APPROVE_CARRIES_NO_BLOCKING);
export type SubmitCodeReviewInput = z.infer<typeof submitCodeReviewSchema>;

// The caps on each field's TOTAL, for the submit and for a stored record alike.
function checkCodeReviewCaps(
  v: {
    summary: readonly string[];
    findings: readonly { finding: readonly string[]; evidence?: readonly string[] | undefined }[];
  },
  ctx: z.RefinementCtx,
): void {
  const total = factsLength(v.summary);
  if (total > SUBMIT_CODE_REVIEW_GATE_CAPS.summary) {
    ctx.addIssue({
      code: 'custom',
      path: ['summary'],
      message: `summary is ${String(total)} characters across its entries; the cap is ${String(SUBMIT_CODE_REVIEW_GATE_CAPS.summary)}`,
    });
  }
  v.findings.forEach((finding, index) => {
    const findingTotal = factsLength(finding.finding);
    if (findingTotal > SUBMIT_CODE_REVIEW_GATE_CAPS.finding) {
      ctx.addIssue({
        code: 'custom',
        path: ['findings', index, 'finding'],
        message: `finding is ${String(findingTotal)} characters across its entries; the cap is ${String(SUBMIT_CODE_REVIEW_GATE_CAPS.finding)}`,
      });
    }
    const evidenceTotal = factsLength(finding.evidence ?? []);
    if (evidenceTotal > SUBMIT_CODE_REVIEW_GATE_CAPS.evidence) {
      ctx.addIssue({
        code: 'custom',
        path: ['findings', index, 'evidence'],
        message: `evidence is ${String(evidenceTotal)} characters across its entries; the cap is ${String(SUBMIT_CODE_REVIEW_GATE_CAPS.evidence)}`,
      });
    }
  });
}

export const submitCodeReviewGateSchema = submitCodeReviewSchema.superRefine(checkCodeReviewCaps);

// A code review as STORED. Wider than the submit in two ways, so the history of a CR already
// run keeps reading:
//  - one written before `summary`, `finding` and `evidence` became lists still parses, each
//    string as a one-entry list;
//  - one written before the review size limit was removed may carry `split_required` and the
//    reviewer's line count, `changedLoc` (cr-throughput-review-and-verification Phase 1).
// Readers of records use this; the submit tool keeps `submitCodeReviewGateSchema`, which
// refuses both. Held to the gate's caps: they are the stored ceilings, and a string within its
// old cap is one entry within the new total.
export const storedCodeReviewSchema = z.preprocess(
  (raw) => legacyFactsInRows(legacyFactsIn(raw, ['summary']), 'findings', ['finding', 'evidence']),
  z
    .object({
      verdict: z.enum(STORED_CODE_REVIEW_VERDICTS),
      changedLoc: z.number().int().min(0).max(1_000_000).optional(),
      suppressedNitCount: z.number().int().min(0).max(10_000).optional(),
      ...codeReviewBodyShape,
    })
    .refine(approveCarriesNoBlocking, APPROVE_CARRIES_NO_BLOCKING)
    .superRefine(checkCodeReviewCaps),
);
// A code review as read from a record. Every submit is one (`SubmitCodeReviewInput` is
// assignable to it); a stored one may also carry the old `split_required` and `changedLoc`.
export type CodeReviewPayload = z.infer<typeof storedCodeReviewSchema>;

// What the gate interpreter reads. Only `approve` approves; a stored
// `split_required` rejected its batch, so it reads as a rejection.
export function codeReviewDecision(verdict: CodeReviewPayload['verdict']): 'approved' | 'rejected' {
  return verdict === 'approve' ? 'approved' : 'rejected';
}

// A finding is admissible when its citation resolves. `pathExists` is the
// TRI-STATE worktree predicate: `null` means the snapshot failed, and "we
// failed to look" drops nothing — every finding stands. The file is asked
// about as a repo path (`normalizeRepoPath`: `./src/a.ts` and `src\a.ts` are
// `src/a.ts`); one that names no repo path — absolute, a drive, a `..`
// escape — is dropped. The finding itself is kept as the reviewer wrote it.
export function admissibleFindings(
  findings: readonly CodeReviewFinding[],
  pathExists: ((relPath: string) => boolean) | null,
): { kept: CodeReviewFinding[]; dropped: CodeReviewFinding[] } {
  if (pathExists === null) return { kept: [...findings], dropped: [] };
  const kept: CodeReviewFinding[] = [];
  const dropped: CodeReviewFinding[] = [];
  for (const finding of findings) {
    const file = normalizeRepoPath(finding.file);
    (file !== null && pathExists(file) ? kept : dropped).push(finding);
  }
  return { kept, dropped };
}

// The deterministic plain-text rendition, for the string channel the gate,
// the event log and the CR history already surface. Rendered once, here.
export function renderCodeReviewSummary(
  payload: CodeReviewPayload,
  findings: readonly CodeReviewFinding[] = payload.findings,
): string {
  const lines: string[] = [headline(payload, findings), ...payload.summary];
  for (const finding of findings) {
    lines.push(
      `[${finding.file}:${String(finding.line)}] ${finding.severity}/${finding.category} ` +
        `(${finding.verification}) ${finding.id}: ${finding.finding.join(' ')}`,
    );
  }
  const suppressed = payload.suppressedNitCount ?? 0;
  if (suppressed > 0) {
    lines.push(`+${String(suppressed)} nit(s) suppressed by the cap.`);
  }
  return lines.join('\n');
}

function headline(payload: CodeReviewPayload, findings: readonly CodeReviewFinding[]): string {
  const count = String(findings.length);
  switch (payload.verdict) {
    case 'approve': {
      return `Approved — ${count} finding(s), none blocking.`;
    }
    case 'revise': {
      return `Revision requested — ${count} finding(s).`;
    }
    // Only a stored record carries it (no submit can since Phase 1).
    case 'split_required': {
      return payload.changedLoc === undefined
        ? 'Split required — the batch was judged past the review window.'
        : `Split required — ${String(payload.changedLoc)} changed line(s) was judged past the review window.`;
    }
  }
}
