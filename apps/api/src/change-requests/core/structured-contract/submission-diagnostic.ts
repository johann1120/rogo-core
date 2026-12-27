// The one submission diagnostic (model-step-tools 3.1): what the real submit would decide on a
// candidate, decided by the same functions, with nothing saved — the operator's `cr_try_submit`
// on a stored record and a step's `check_submission` on its live run both call it.
//
// It is cut at `evaluate(contract, gateContext, sessionState, candidate, { mode: 'dry_run' })`:
//   - the payload's evaluation is `evaluateSubmission` — the repairs, the revise merge, the
//     contract's `normalise`, the schema, the evidence reads and every gate rule, in `dry_run`
//     mode, so a waiver is read for the candidate and never consumed;
//   - a consolidator's disposition is split off first and judged by the disposition rule once the
//     payload passes, as the submit tool does;
//   - schema issues and the gate's findings come back together, each as the submit would word it;
//   - the completion checks that only run once a submit is accepted (the repository's checks, the
//     document scripts, the claim verifier, the ready-for-review turn) are named as not run.
//
// The caller passes the gate context and the session state it judges with: the live run's
// (what `gateSubmit` judges with) for `check_submission`, the ones `prepareRecordDiagnosis`
// rebuilds for `cr_try_submit`. Nothing here reads a port.

import { claimSchema } from '@rogo/api-schemas';
import { splitLines } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';
import { z as zod } from 'zod';
import { compileAreaIndex } from '../../../governance/core/code-map-driven-governance/area-map.js';
import { getLogger } from '../../../logger.js';
import { matchSection, sectionsOf } from '../../../shared/core/domain/citation/sections.js';
import { readReviewerVerdict } from '../doer-reviewer/delivery.js';
import type { ISubmissionWaivers } from '../ports/SubmissionWaivers.port.js';
import { evaluateSubmission, type SubmitJudgement } from './build-config.js';
import { checkDraftClaims, type DraftClaimOutcome, knownFactTextsOn } from './claim-facts.js';
import {
  activityCompletionChecks,
  activityIoCompletionChecks,
} from './completion/ready-for-review.js';
import type { GateFinding } from './gate-findings.js';
import {
  type Consolidation,
  dispositionRefusalOf,
  judgeDisposition,
  splitDisposition,
} from './panel/disposition.js';
import type { SubmitGateContract } from './submission-judgement.js';
import { createSubmitReader, MAX_CLAIM_FILES } from './worktree-read.js';

export interface SubmissionDiagnosisInput<P, C> {
  contract: SubmitGateContract<P, C> & {
    toOutput(payload: P, ctx: C): unknown;
  };
  gateContext: C;
  candidate: Record<string, unknown>;
  // The run's panel, when it consolidates one: its disposition is judged too.
  consolidation?: Consolidation | undefined;
  // What the evaluation reads beside the candidate; its `mode` is always `dry_run`.
  judgement?: Omit<SubmitJudgement<C>, 'mode' | 'onAccepted' | 'onJudged'>;
  submissionWaivers?: ISubmissionWaivers;
  // The completion checks the submit would run once accepted, by id — named in the answer.
  completionCheckIds?: readonly string[];
  // The ready-for-review turn's questions an accepted candidate would be asked (3.4): returned
  // with the dry run, so the run can answer them before it submits. Null: none would be asked.
  readyQuestions?: (payload: P, judged: C) => string | null;
}

export type SubmissionDiagnosis<P> =
  | { kind: 'accepted'; payload: P; notRun: string[]; readyForReview?: string | null }
  | { kind: 'schema'; issues: z.core.$ZodIssue[]; notRun: string[] }
  | {
      kind: 'gate';
      refusal: { reason: string; codes?: string[] };
      findings: GateFinding[];
      notRun: string[];
    }
  | { kind: 'merge_refused'; code: string; reason: string; notRun: string[] };

/** What the real submit decides on `candidate`, without saving anything. */
export async function diagnoseSubmission<P, C>(
  input: SubmissionDiagnosisInput<P, C>,
): Promise<SubmissionDiagnosis<P>> {
  const { contract, gateContext, candidate, consolidation } = input;
  const notRun = [...(input.completionCheckIds ?? [])];
  const split = consolidation === undefined ? null : splitDisposition(candidate);
  const verdict = await evaluateSubmission(contract, gateContext, split?.rest ?? candidate, {
    ...input.judgement,
    ...(input.submissionWaivers !== undefined && { submissionWaivers: input.submissionWaivers }),
    mode: 'dry_run',
  });
  if (verdict.kind === 'schema') return { kind: 'schema', issues: verdict.issues, notRun };
  if (verdict.kind === 'merge_refused')
    return { kind: 'merge_refused', code: verdict.code, reason: verdict.reason, notRun };
  if (verdict.kind === 'gate')
    return {
      kind: 'gate',
      refusal: verdict.refusal,
      findings: [...(contract.gateFindings?.(verdict.payload, verdict.context) ?? [])],
      notRun,
    };
  if (consolidation !== undefined && split !== null) {
    const judged = judgeDisposition(
      consolidation,
      {
        payload: verdict.payload,
        rejected: consolidatedRejected(contract, verdict.payload, verdict.context),
      },
      split.disposition,
    );
    if (judged.kind === 'schema') return { kind: 'schema', issues: judged.issues, notRun };
    const findings = judged.findings;
    const reason = dispositionRefusalOf(findings);
    if (reason !== null)
      return {
        kind: 'gate',
        refusal: { reason, codes: findings.map((finding) => finding.code) },
        findings,
        notRun,
      };
  }
  return {
    kind: 'accepted',
    payload: verdict.payload,
    notRun,
    ...(input.readyQuestions !== undefined && {
      readyForReview: input.readyQuestions(verdict.payload, verdict.context),
    }),
  };
}

// Whether the consolidated payload's verdict rejects, as the gate interpreter reads it.
function consolidatedRejected<P, C>(
  contract: { toOutput(payload: P, ctx: C): unknown },
  payload: P,
  ctx: C,
): boolean {
  return readReviewerVerdict(contract.toOutput(payload, ctx) as never).decision === 'rejected';
}

// ── check_disposition (model-step-tools 9.2) ─────────────────────────────────

export type DispositionDiagnosis =
  // The consolidated payload does not parse: the disposition cannot be judged against it.
  | { kind: 'payload_schema'; issues: z.core.$ZodIssue[] }
  | { kind: 'merge_refused'; code: string; reason: string }
  | { kind: 'disposition_schema'; issues: z.core.$ZodIssue[] }
  // Every finding the disposition rule has, none when it accounts for the panel; `payloadRefused`
  // when the payload's own gate would refuse it too (`check_submission` says why).
  | {
      kind: 'judged';
      accounted: boolean;
      findings: GateFinding[];
      refusal: string | null;
      payloadRefused: boolean;
    };

/**
 * A consolidator's disposition judged on its own (`check_disposition`): the candidate's payload
 * read as the submit reads it (`evaluateSubmission`, dry run), then the disposition rule — the
 * same `judgeDisposition` the submit and `diagnoseSubmission` call. A payload the gate refuses is
 * still judged, so the disposition is answered before the payload is finished.
 */
export async function diagnoseDisposition<P, C>(
  input: Omit<SubmissionDiagnosisInput<P, C>, 'consolidation' | 'readyQuestions'> & {
    consolidation: Consolidation;
  },
): Promise<DispositionDiagnosis> {
  const { contract, gateContext, candidate, consolidation } = input;
  const split = splitDisposition(candidate);
  const verdict = await evaluateSubmission(contract, gateContext, split.rest, {
    ...input.judgement,
    ...(input.submissionWaivers !== undefined && { submissionWaivers: input.submissionWaivers }),
    mode: 'dry_run',
  });
  if (verdict.kind === 'schema') return { kind: 'payload_schema', issues: verdict.issues };
  if (verdict.kind === 'merge_refused')
    return { kind: 'merge_refused', code: verdict.code, reason: verdict.reason };
  const judged = judgeDisposition(
    consolidation,
    {
      payload: verdict.payload,
      rejected: consolidatedRejected(contract, verdict.payload, verdict.context),
    },
    split.disposition,
  );
  if (judged.kind === 'schema') return { kind: 'disposition_schema', issues: judged.issues };
  return {
    kind: 'judged',
    accounted: judged.findings.length === 0,
    findings: judged.findings,
    refusal: dispositionRefusalOf(judged.findings),
    payloadRefused: verdict.kind === 'gate',
  };
}

/**
 * The completion checks a contract's accepted submit would run before the run ends (its own, the
 * repository's, the document scripts, the claim verifier, the ready-for-review turn): what a dry
 * run names as not run.
 */
export function completionCheckIdsOf(
  contract: Parameters<typeof activityCompletionChecks>[0] &
    Parameters<typeof activityIoCompletionChecks>[0],
): string[] {
  return [
    ...activityIoCompletionChecks(contract).map((check) => check.id),
    ...activityCompletionChecks(contract).map((check) => check.id),
  ];
}

// ── preview_document (model-step-tools 3.2) ─────────────────────────────────

export interface PreviewSection {
  name: string;
  qualified: string;
  level: number;
  startLine: number;
  endLine: number;
}

export interface PreviewedDocument {
  path: string;
  // `<n>: <line>`, 1-based, as a citation counts lines.
  lines: string[];
  // Every section a citation's `#fragment` can name, as the citation reader reads it.
  sections: PreviewSection[];
  // Names two sections share: a citation of one is refused as ambiguous.
  repeated: string[];
}

export type DocumentPreview =
  | { kind: 'schema'; issues: z.core.$ZodIssue[] }
  | { kind: 'merge_refused'; reason: string }
  | {
      kind: 'rendered';
      // Set when the gate would refuse the draft: the documents are still what it renders.
      refused: string | null;
      documents: PreviewedDocument[];
    };

/**
 * The documents the contract's own renderer writes for `candidate` — the bytes and the section
 * list the gate and the citation reader read — with line numbers, every citable section and every
 * name two sections share. Nothing is saved. A draft the schema refuses renders nothing.
 */
export async function previewSubmission<P, C>(input: {
  contract: SubmitGateContract<P, C>;
  gateContext: C;
  candidate: Record<string, unknown>;
  render: (payload: P, ctx: C) => readonly { relativePath: string; content: string }[];
  judgement?: Omit<SubmitJudgement<C>, 'mode' | 'onAccepted' | 'onJudged'>;
}): Promise<DocumentPreview> {
  const verdict = await evaluateSubmission(input.contract, input.gateContext, input.candidate, {
    ...input.judgement,
    mode: 'dry_run',
  });
  if (verdict.kind === 'schema') return { kind: 'schema', issues: verdict.issues };
  if (verdict.kind === 'merge_refused') return { kind: 'merge_refused', reason: verdict.reason };
  const artifacts = input.render(verdict.payload, verdict.context);
  return {
    kind: 'rendered',
    refused: verdict.kind === 'gate' ? verdict.refusal.reason : null,
    documents: artifacts.map((artifact) =>
      previewedDocument(artifact.relativePath, artifact.content),
    ),
  };
}

function previewedDocument(path: string, content: string): PreviewedDocument {
  const sections = sectionsOf(path, content);
  const repeated = new Set<string>();
  for (const section of sections) {
    if ('ambiguous' in matchSection(section.name, sections)) repeated.add(section.name);
  }
  return {
    path,
    lines: splitLines(content).map((line, index) => `${String(index + 1)}: ${line}`),
    sections: sections.map((section) => ({
      name: section.name,
      qualified: section.qualified,
      level: section.level,
      startLine: section.startLine,
      endLine: section.endLine,
    })),
    repeated: [...repeated],
  };
}

// ── check_claims (model-step-tools 3.3) ──────────────────────────────────────

export type DraftClaimsAnswer =
  | { kind: 'schema'; issues: z.core.$ZodIssue[] }
  | { kind: 'checked'; claims: DraftClaimOutcome[] };

/**
 * A run's check of the claims its draft states, on its worktree: the claim schema first, then the
 * gate's own reads and checks (`checkDraftClaims`), under the claims' own read cap, with the known
 * facts its gate context was handed. Nothing is saved.
 */
export function draftClaimsCheckOf(
  worktreeRoot: string,
  gateContext: unknown,
  changeRequestId?: string,
): (claims: unknown) => Promise<DraftClaimsAnswer> {
  return async (claims) => {
    const parsed = zod.array(claimSchema).max(200).safeParse(claims);
    if (!parsed.success) return { kind: 'schema', issues: parsed.error.issues };
    const knownFacts = knownFactTextsOn(gateContext);
    return {
      kind: 'checked',
      claims: await checkDraftClaims(parsed.data, {
        reader: createSubmitReader(worktreeRoot, {}, changeRequestId).budget(MAX_CLAIM_FILES),
        areaIndex: () =>
          compileAreaIndex(worktreeRoot).catch((error: unknown) => {
            // The area claims are not checked (`fact_unknown`), as at the submit.
            getLogger().warn({ err: error }, 'check_claims.code_map_unread');
            return null;
          }),
        ...(knownFacts !== undefined && { knownFacts }),
      }),
    };
  };
}
