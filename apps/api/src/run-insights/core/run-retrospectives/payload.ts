// The shared retrospective payload (_plans/cr-retro/run-retrospective-service.md, "Retrospective
// types"): a synopsis and findings, in the Run Analysis Service's own finding terms, with each
// type's categories. Its limits live in the schema, so a submit that breaks one is refused and the
// model tries again; every finding's evidence is a citation the kind's gate resolves.

import { z } from 'zod';

import {
  type Evidence,
  FINDING_SEVERITIES,
  FINDING_TARGETS,
  type FindingDraft,
  type FindingSeverity,
  type FindingTarget,
} from '../run-analysis/domain/finding.js';
import {
  type AnalysisAnswer,
  type AnalysisCode,
  type AnalysisKind,
  type Citation,
  citationSchema,
  type NullRecord,
} from '../run-analysis/kinds/kind.js';
import { RECORD_TOOL_IDS } from '../run-analysis/model/record-tools.js';

export const RETROSPECTIVE_LIMITS = {
  synopsis: 1500,
  findings: 20,
  evidence: { min: 1, max: 10 },
  title: 200,
  suggestion: 2000,
  key: 120,
  step: 120,
} as const;

export interface RetrospectiveFinding<TCategory extends string = string> {
  category: TCategory;
  target: FindingTarget;
  severity: FindingSeverity;
  // The activity type or step key it is about.
  step?: string;
  // What makes it this finding in its step and category; repeated from an earlier run's finding
  // to make it the same one.
  key: string;
  title: string;
  suggestion: string;
  evidence: Citation[];
}

export interface RetrospectivePayload<TCategory extends string = string> {
  synopsis: string;
  findings: RetrospectiveFinding<TCategory>[];
}

const noFence = (text: string): boolean => !text.includes('```');

// The submit tool's input shape for one type's categories.
export function payloadShape<TCategory extends string>(
  categories: readonly [TCategory, ...TCategory[]],
) {
  const L = RETROSPECTIVE_LIMITS;
  const finding = z
    .object({
      category: z.enum(categories),
      target: z.enum(FINDING_TARGETS),
      severity: z.enum(FINDING_SEVERITIES),
      step: z.string().min(1).max(L.step).optional(),
      key: z.string().min(1).max(L.key),
      title: z.string().min(1).max(L.title),
      suggestion: z.string().min(1).max(L.suggestion),
      evidence: z.array(citationSchema).min(L.evidence.min).max(L.evidence.max),
    })
    .strict();
  return {
    synopsis: z
      .string()
      .min(1)
      .max(L.synopsis)
      .refine(noFence, { message: 'the synopsis holds no code fences' }),
    findings: z.array(finding).max(L.findings),
  };
}

// A citation as a finding's evidence: where in the analysis's record, or a path at a commit.
function evidenceOf(c: Citation): Evidence {
  return {
    ...(c.role !== undefined && { role: c.role }),
    ...(c.attempt !== undefined && { attempt: c.attempt }),
    ...(c.session !== undefined && { session: c.session }),
    ...(c.line !== undefined && { line: c.line }),
    ...(c.commit !== undefined && { commit: c.commit }),
    ...(c.path !== undefined && { path: c.path }),
    ...(c.note !== undefined && { note: c.note }),
  };
}

// The synopsis as the answer's text, the payload as its answer, and every finding's evidence as
// its citations — the list the kind's gate resolves.
export function answerOfPayload(payload: RetrospectivePayload): AnalysisAnswer {
  return {
    text: payload.synopsis,
    answer: { synopsis: payload.synopsis, findings: payload.findings },
    citations: payload.findings.flatMap((f) => f.evidence),
  };
}

export function findingDraftsOf(payload: RetrospectivePayload): FindingDraft[] {
  return payload.findings.map((f) => ({
    category: f.category,
    target: f.target,
    severity: f.severity,
    title: f.title,
    suggestion: f.suggestion,
    ...(f.step !== undefined && { step: f.step }),
    key: f.key,
    evidence: f.evidence.map((c) => evidenceOf(c)),
  }));
}

// The hermetic answer: one finding citing the record's first attempt (or a part it holds).
export function nullPayloadOf<TCategory extends string>(
  title: string,
  category: TCategory,
  record: NullRecord,
): RetrospectivePayload<TCategory> {
  const citation: Citation =
    record.attempt === null
      ? { kind: 'record', role: record.role ?? 'cr' }
      : { kind: 'record', attempt: record.attempt };
  return {
    synopsis: `The Null analyst read no record; this stands in for ${title}.`,
    findings: [
      {
        category,
        target: 'rogo_prompt',
        severity: 'info',
        step: 'null',
        key: 'null-analyst',
        title: 'The Null analyst ran',
        suggestion: 'Run this retrospective on a model to get a real one.',
        evidence: [citation],
      },
    ],
  };
}

export interface RetrospectiveKindSpec<TCategory extends string> {
  id: string;
  title: string;
  instructions: string;
  categories: readonly [TCategory, ...TCategory[]];
  code: AnalysisCode;
}

// The analysis kind a type asks: the shared payload with the type's categories.
export function retrospectiveKind<TCategory extends string>(
  spec: RetrospectiveKindSpec<TCategory>,
): AnalysisKind<RetrospectivePayload<TCategory>> {
  const shape = payloadShape(spec.categories);
  const schema = z.object(shape).strict() as unknown as z.ZodType<RetrospectivePayload<TCategory>>;
  const [first] = spec.categories;
  return {
    id: spec.id,
    title: spec.title,
    instructions: spec.instructions,
    schema,
    shape,
    tools: RECORD_TOOL_IDS,
    code: spec.code,
    answerOf: (payload) => answerOfPayload(payload),
    findingsOf: (payload) => findingDraftsOf(payload),
    nullPayload: (_question, record) => nullPayloadOf(spec.title, first, record),
  };
}

// What every type's instructions say besides its own.
export const SHARED_INSTRUCTIONS = [
  'Answer from the run record and cite it: every finding names 1–10 citations that resolve in the record or the code.',
  'Read with the run_record tools first: run_overview, then run_timeline, then run_findings (the rule checks above already ran), then what you need.',
  'A rogo_* finding (a fix to Rogo itself) cites the record — the run’s own evidence — never Rogo’s source: the source you can read is the running build, not the one that ran.',
  'When an earlier run’s finding is the same (run_findings, runs_find, runs_step_history), give the same step, category, target and key, so it is recognised as the same finding.',
  'Never quote a secret, a token or a credential, even one the record holds.',
  'The synopsis is plain prose, at most 1500 characters, no code fences; at most 20 findings, the most useful first.',
].join('\n');
