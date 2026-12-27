// One line per step for the rail: the fact that classifies what happened —
// "change", "minimal design, high confidence", "3 files, no tests". The panel
// carries everything else; this is the part that must be readable without
// opening it. Same selection as the panel registry: by `outputData.contractId`
// where a contract exists, by activity type for the prose and system steps.
// Pure and untyped-tolerant — a payload that does not parse yields `null`, and
// the rail shows nothing rather than a broken line.

import {
  functionalAreaCheckSchema,
  RELEASE_PLAN_DELIVERY,
  scopeVerdictSchema,
  storedCodeReviewSchema,
  storedFileChangesSchema,
  storedRefutationSchema,
  storedReviewSchema,
  submitReviewAnswersSchema,
} from '@rogo/api-schemas';
import { countOf, truncate } from '@rogo/api-schemas/primitives';
import { doerPartsOf, levelRecordOf, reviewPayloadOf } from '@/change-requests/lib/delivery';
import { questionsAsked } from '@/change-requests/lib/provisionalVerdict';
import { deriveRecordOutcomeDetail } from '@/change-requests/lib/recordOutcome';
import { shortSha } from '@/change-requests/lib/stepState';
import { reviewVerdictLabel, verdictLabel } from '@/shared/lib/status';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { turnHeadline } from './review/reviewFlowModel';
import { asRecord, contractPayload, str, strList } from './stepPanelKit';

// A rejected delivery never gets a `contractId` stamped (that only happens
// once the contract is finalized, i.e. accepted) — so every structured
// activity in the pipeline, not just one, would otherwise fall through
// `CONTRACT_HEADLINES`/`ACTIVITY_HEADLINES` to a blank subtitle on the exact
// commit that most needs a subtitle. Read `outputData.deliverable` directly,
// once, ahead of the contract-based lookup below.
const HEADLINE_MAX = 80;

function rejectedHeadline(record: ActivityRecordRow): string | null {
  const { outcome, reasons } = deriveRecordOutcomeDetail(record);
  if (outcome !== 'delivered-invalid') return null;
  const [first] = reasons;
  return first === undefined ? 'rejected' : `rejected — ${truncate(first, HEADLINE_MAX)}`;
}

type Payload = Record<string, unknown>;
type PayloadHeadline = (payload: Payload, record: ActivityRecordRow) => string | null;
type RecordHeadline = (record: ActivityRecordRow) => string | null;

function list(value: unknown): Payload[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => asRecord(v)).filter((v): v is Payload => v !== null);
}

function join(parts: readonly (string | null)[]): string | null {
  const kept = parts.filter((p): p is string => p !== null && p !== '');
  return kept.length === 0 ? null : kept.join(', ');
}

const CODE_REVIEW_VERDICT = new Map<string, string>([
  ['approve', 'approved'],
  ['revise', 'revision requested'],
  // No submit carries it since the review size limit was removed
  // (cr-throughput-review-and-verification Phase 1); old records still do.
  ['split_required', 'split required'],
]);

const designTriage: PayloadHeadline = (payload) => {
  const verdict = asRecord(payload['verdict']);
  const depth = str(verdict?.['depth']);
  const confidence = str(verdict?.['confidence']);
  if (depth === '') return null;
  return join([`${depth} design`, confidence === '' ? null : `${confidence} confidence`]);
};

const solutionDesign: PayloadHeadline = (payload) => {
  const depth = str(payload['depth']);
  const components = list(payload['components']);
  const unmapped = components.filter((c) => str(c['area']) === 'unmapped').length;
  // The functional area list's new and amended entries (15-functional-domain-gates), else a
  // design's `mapProposal` from before the list.
  const mapChanges =
    list(payload['mapProposal']).length +
    list(payload['functionalAreas']).filter((e) => e['status'] === 'new' || e['status'] === 'amend')
      .length;
  const blocking = list(payload['openQuestions']).filter((q) => q['blocking'] === true).length;
  return join([
    depth === '' ? 'design' : `${depth} design`,
    countOf(components.length, 'component'),
    unmapped > 0 ? `${String(unmapped)} unmapped` : null,
    mapChanges > 0 ? countOf(mapChanges, 'map change') : null,
    blocking > 0 ? countOf(blocking, 'blocking question') : null,
  ]);
};

// The detailed design (_plans/mvp-rework/07-design-split.md): how many files and other artifacts.
const detailedDesign: PayloadHeadline = (payload) => {
  const files = list(payload['files']);
  const artifacts = list(payload['otherArtifacts']);
  const blocking = list(payload['openQuestions']).filter((q) => q['blocking'] === true).length;
  return join([
    countOf(files.length, 'file'),
    artifacts.length > 0 ? countOf(artifacts.length, 'other artifact') : null,
    blocking > 0 ? countOf(blocking, 'blocking question') : null,
  ]);
};

const planningTriage: PayloadHeadline = (payload, record) => {
  const phases = list(payload['phases']);
  const blocking = list(payload['carriedQuestions']).filter((q) => q['blocking'] === true).length;
  const uncovered = strList(record.outputData?.['uncoveredRequirementIds']).length;
  return join([
    countOf(phases.length, 'phase'),
    blocking > 0 ? countOf(blocking, 'blocking question') : null,
    uncovered > 0 ? `${String(uncovered)} uncovered` : null,
  ]);
};

// A plan from before the planner sliced (08) still says how many deviations it declared; the
// planner hoists what no phase covers.
const releasePlan: PayloadHeadline = (payload, record) => {
  const phases = list(payload['phases']);
  const files = phases.reduce((n, p) => n + list(p['files']).length, 0);
  const deviations = list(payload['deviations']).length;
  const uncovered = strList(
    doerPartsOf(record, RELEASE_PLAN_DELIVERY)?.uncoveredRequirementIds,
  ).length;
  return join([
    countOf(phases.length, 'phase'),
    countOf(files, 'file'),
    deviations > 0 ? countOf(deviations, 'deviation') : null,
    uncovered > 0 ? `${String(uncovered)} uncovered` : null,
  ]);
};

// Design and plan reviews share a shape; older records keep the verdict under
// `structuredVerdict` instead of the contract payload (same fallback as the panel).
const review: PayloadHeadline = (payload) => {
  const verdict = str(payload['verdict']);
  if (verdict === '') return null;
  const conditions = list(payload['conditions']).length;
  const mustFix = list(payload['comments']).filter((c) => str(c['kind']) === 'must_fix').length;
  return join([
    reviewVerdictLabel(verdict),
    conditions > 0 ? countOf(conditions, 'condition') : null,
    mustFix > 0 ? countOf(mustFix, 'must-fix', 'must-fixes') : null,
  ]);
};

const developer: PayloadHeadline = (payload) => {
  const parsed = storedFileChangesSchema.safeParse(payload);
  if (!parsed.success) return null;
  const files = parsed.data.fileChanges;
  const tests = files.filter((f) => f.isTest).length;
  return join([countOf(files.length, 'file'), tests === 0 ? 'no tests' : countOf(tests, 'test')]);
};

const codeReview: PayloadHeadline = (payload) => {
  const parsed = storedCodeReviewSchema.safeParse(payload);
  if (!parsed.success) return null;
  const blocking = parsed.data.findings.filter((f) => f.severity === 'blocking').length;
  const major = parsed.data.findings.filter((f) => f.severity === 'major').length;
  return join([
    CODE_REVIEW_VERDICT.get(parsed.data.verdict) ?? parsed.data.verdict,
    blocking > 0 ? `${String(blocking)} blocking` : null,
    major > 0 ? `${String(major)} major` : null,
    blocking === 0 && major === 0 ? countOf(parsed.data.findings.length, 'finding') : null,
  ]);
};

const refutation: PayloadHeadline = (payload) => {
  const parsed = storedRefutationSchema.safeParse(payload);
  if (!parsed.success) return null;
  const total = parsed.data.verdicts.length;
  const survives = parsed.data.verdicts.filter((v) => v.outcome === 'survives').length;
  return `${String(survives)} of ${String(total)} promoted`;
};

const reviewAnswers: PayloadHeadline = (payload) => {
  const parsed = submitReviewAnswersSchema.safeParse(payload);
  if (!parsed.success) return null;
  return `${countOf(parsed.data.answers.length, 'answer')} to reviewer questions`;
};

const crReview: PayloadHeadline = (payload) => {
  const parsed = storedReviewSchema.safeParse(payload);
  if (!parsed.success) return null;
  if (parsed.data.decision === 'approved') return 'approved for merge';
  const blockers = parsed.data.issues.filter((i) => i.severity === 'blocker').length;
  return `blocked by ${countOf(blockers || parsed.data.issues.length, 'issue')}`;
};

const intake: RecordHeadline = (record) => {
  const payload = contractPayload(record);
  const kind = str(asRecord(payload?.['request'])?.['kind']);
  const outcome = str(asRecord(payload?.['verdict'])?.['outcome']);
  return join([kind, outcome === '' || outcome === 'proceed' ? null : verdictLabel(outcome)]);
};

const commit: RecordHeadline = (record) => {
  const output = record.outputData;
  const sha = shortSha(typeof output?.['sha'] === 'string' ? output['sha'] : null);
  if (output?.['committed'] !== true) return 'nothing to commit';
  const verdict = scopeVerdictSchema.safeParse(output['scopeVerdict']);
  const outOfScope =
    verdict.success && verdict.data.kind === 'checked' ? verdict.data.outOfScope : 0;
  // The functional area check (15-functional-domain-gates): every finding, phase and before-PR.
  const check = functionalAreaCheckSchema.safeParse(output['functionalAreaCheck']);
  const findings = check.success ? check.data.phase.length + check.data.beforePr.length : 0;
  return join([
    sha === null ? 'committed' : `committed ${sha}`,
    outOfScope > 0 ? `${String(outOfScope)} out of scope` : null,
    findings > 0 ? countOf(findings, 'functional area finding') : null,
  ]);
};

const verification: RecordHeadline = (record) => {
  const output = record.outputData;
  if (output?.['shape'] !== 'system_result') return null;
  const checks = list(output['checks']);
  if (str(output['decision']) !== 'rejected') {
    return checks.length === 0 ? 'passed' : `${countOf(checks.length, 'check')} passed`;
  }
  const failed = checks.find((c) => c['ok'] === false);
  const name = str(failed?.['name']);
  return name === '' ? 'failed' : `${name} failed`;
};

const phaseClose: RecordHeadline = (record) => {
  const output = record.outputData;
  if (typeof output?.['phaseNumber'] !== 'number') return null;
  const sha = shortSha(typeof output['commitSha'] === 'string' ? output['commitSha'] : null);
  return sha === null ? 'closed' : `closed at ${sha}`;
};

const crClose: RecordHeadline = (record) => {
  const output = record.outputData;
  if (typeof output?.['merged'] !== 'boolean') return null;
  // preview-deploy plan, Phase 3 — absent on a record from before this
  // shipped, which always took today's path.
  if (output['integrated'] === false) return 'declined';
  if (!output['merged']) return 'not merged';
  const sha = shortSha(typeof output['mergeSha'] === 'string' ? output['mergeSha'] : null);
  return sha === null ? 'merged' : `merged ${sha}`;
};

const CONTRACT_HEADLINES = new Map<string, PayloadHeadline>([
  ['design_triage@1', designTriage],
  ['solution_design@1', solutionDesign],
  ['detailed_design@1', detailedDesign],
  ['planning_triage@1', planningTriage],
  ['release_plan@1', releasePlan],
  ['design_review@1', review],
  ['detailed_design_review@1', review],
  ['plan_review@1', review],
  ['developer@1', developer],
  ['code_review@1', codeReview],
  ['refutation@1', refutation],
  ['answer_review_questions@1', reviewAnswers],
  ['cr_review@1', crReview],
]);

const ACTIVITY_HEADLINES = new Map<string, RecordHeadline>([
  ['request_intake', intake],
  ['phase_committer', commit],
  ['local_verification', verification],
  ['phase_closer', phaseClose],
  ['cr_closer', crClose],
]);

export function stepHeadline(record: ActivityRecordRow | null): string | null {
  if (record === null) return null;
  const rejected = rejectedHeadline(record);
  if (rejected !== null) return rejected;
  const turn = turnHeadline(record);
  if (turn !== null) return turn;
  const contractId = levelRecordOf(record)?.contractId;
  const byContract =
    typeof contractId === 'string' ? CONTRACT_HEADLINES.get(contractId) : undefined;
  if (byContract !== undefined) {
    const payload = reviewPayloadOf(record);
    const headline = payload === null ? null : byContract(payload, record);
    // A reviewer's verdict that asked the doer questions is provisional: its re-run with the
    // answers replaces it (design-review-convergence 8.4).
    const asked = questionsAsked(record);
    return asked === 0 ? headline : join([headline, `provisional — ${countOf(asked, 'question')}`]);
  }
  return ACTIVITY_HEADLINES.get(record.activityType)?.(record) ?? null;
}
