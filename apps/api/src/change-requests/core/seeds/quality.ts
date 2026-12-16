// cr:test seeds — is this checkpoint good enough to be everyone's starting
// point? Two layers, both recorded in the manifest:
//
// 1. Mechanical checks (no model): every covered step succeeded and delivered,
//    no gate let work through on exhaustion, the documents the boundary
//    implies exist with real content. (A payload's shape is not re-checked:
//    the submit gate validated it when it was produced, and a contract that
//    changed since is a hard-stale seed by fingerprint — see classify.ts.)
// 2. A frontier-model judgement of the documents against the requirements —
//    the thing no schema can see: a design that does not answer the ask, a
//    plan that contradicts the design, a placeholder that parses.
//
// A seed that fails either is not written. The reasons go back to the
// operator; there is no force flag.

import { truncate } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { getLogger } from '../../../logger.js';
import {
  getTextCompletion,
  TextCompletionFailedError,
} from '../../../models/core/ports/TextCompletion.port.js';
import { failureEvidence } from '../../../shared/core/domain/failure-evidence.js';
import { readJsonReply } from '../../../shared/core/domain/model-reply.js';
import { skippedAtDepth, stepDepthOf } from '../domain/step-depth.js';
import type { WorkflowStepRow } from '../domain/workflow.js';

import { CREATION_BOUNDARY, seedStepName, stepsThrough } from './boundaries.js';
import type { SeedDocument, SeedJudgement, SeedQualityCheck } from './manifest.js';
import type { SeedSelection } from './select.js';

// The harness's own rule for "a document with real content" (cr-test.ts
// `doc_exists`): more than 80 characters once trimmed.
export const REAL_CONTENT_MIN_CHARS = 80;

// The CR's own request, at the docs-folder root. Written into the worktree by
// the CR create path and never committed (every commit is scoped to a step
// folder), so a seed carries it from the working tree — see SeedService.
export const REQUIREMENTS_MD = 'requirements.md';

// What a boundary must have rendered by the time it is passed, relative to
// the CR docs folder. Cumulative: a later boundary requires everything before.
// A required document is one path, or a list of alternatives where any one
// satisfies it — the plan file is `plan.yaml` or `plan.md` depending on the
// release planner's own shape, and a seed should not care which.
type RequiredDoc = string | readonly string[];

const DOCS_BY_STEP: Record<string, readonly RequiredDoc[]> = {
  // The creation: the brief and the intake documents written at start.
  request_intake: [REQUIREMENTS_MD, 'assessment/requirements.md'],
  design_triage: ['design/triage.md'],
  solution_architect: ['design/design.md'],
  detailed_design: ['design/detailed-design.md'],
  planning_triage: ['planning/triage.md'],
  release_planner: [['plan.yaml', 'plan.md']],
};

// A step the triage's depth skipped (the detailed design at `minimal`, design-levels-adoption 9.1)
// rendered nothing, and is owed nothing.
export function requiredDocuments(
  steps: readonly WorkflowStepRow[],
  boundaryStepIndex: number,
  depth: string | null = null,
): RequiredDoc[] {
  const out: RequiredDoc[] = [...(DOCS_BY_STEP[CREATION_BOUNDARY.name] ?? [])];
  const at = stepDepthOf({ depth });
  for (const step of stepsThrough(steps, boundaryStepIndex)) {
    if (skippedAtDepth(step, at)) continue;
    for (const doc of DOCS_BY_STEP[seedStepName(step, steps)] ?? []) out.push(doc);
  }
  return out;
}

export interface MechanicalInput {
  steps: readonly WorkflowStepRow[];
  boundaryStepIndex: number;
  selection: SeedSelection;
  // Gates that ran out of cycles on this CR (from the snapshot's event log).
  gateExhausted: boolean;
  documents: readonly SeedDocument[];
}

export function mechanicalChecks(input: MechanicalInput): SeedQualityCheck[] {
  const { selection } = input;
  const present = new Map(input.documents.map((d) => [d.path, d.content]));
  const required = requiredDocuments(
    input.steps,
    input.boundaryStepIndex,
    input.selection.assurance.depth,
  );
  const satisfied = (doc: RequiredDoc): boolean => {
    const names = typeof doc === 'string' ? [doc] : doc;
    return names.some((name) => (present.get(name)?.trim().length ?? 0) > REAL_CONTENT_MIN_CHARS);
  };
  const thin = required.filter((doc) => !satisfied(doc));
  return [
    {
      name: 'every_step_succeeded',
      pass: selection.missing.length === 0,
      detail:
        selection.missing.length === 0
          ? 'every covered step has a success record'
          : `no success record for: ${selection.missing.join(', ')}`,
    },
    {
      name: 'tip_delivered',
      pass: selection.tip?.source === 'deliveredSha',
      detail:
        selection.tip === null
          ? 'no covered record carries a deliveredSha'
          : `tip ${selection.tip.sha.slice(0, 7)} from ${selection.tip.source}`,
    },
    {
      name: 'no_gate_exhausted',
      pass: !input.gateExhausted,
      detail: input.gateExhausted
        ? 'a gate ran out of cycles with comments outstanding'
        : 'every gate converged',
    },
    {
      name: 'documents_present',
      pass: thin.length === 0,
      detail:
        thin.length === 0
          ? `${String(required.length)} required document(s) present with real content`
          : `missing or placeholder: ${thin.map((d) => (typeof d === 'string' ? d : d.join(' | '))).join(', ')}`,
    },
  ];
}

// ── the judge ──────────────────────────────────────────────────────────────

const JUDGE_DOC_BYTE_CAP = 160_000;

export interface JudgeInput {
  scenario: string;
  step: string;
  requirements: string;
  documents: readonly SeedDocument[];
}

export function judgePrompt(input: JudgeInput): string {
  let budget = JUDGE_DOC_BYTE_CAP;
  const docs: string[] = [];
  for (const d of input.documents) {
    if (d.path === 'requirements.md') continue;
    const shown = truncate(d.content, budget, { noting: true });
    budget -= shown.length;
    // The judge rejects a truncated document, so the cut says it is the prompt's own.
    const cut = shown === d.content ? '' : '\n[… truncated for the judge …]';
    docs.push(`### ${d.path}\n\n${shown}${cut}`);
    if (budget <= 0) break;
  }
  return [
    'You are reviewing a checkpoint of an automated software-delivery pipeline.',
    `Scenario "${input.scenario}" has completed every stage through "${input.step}".`,
    'This checkpoint will be reused, unchanged, as the fixed starting point for many',
    'future test runs of the LATER stages. A flawed checkpoint poisons every one of them.',
    '',
    'Reject when: a document does not address the requirements; documents contradict',
    'each other; a document is a placeholder, truncated, or generic boilerplate; a design',
    'or plan is not implementable as written; a decision the requirements forbid was made.',
    'Accept when the work so far is faithful, complete for its stage, and internally',
    'consistent. Style, verbosity and formatting are not grounds to reject.',
    '',
    'Reply with ONLY a JSON object: {"verdict": "accept" | "reject", "reasons": ["…"]}.',
    'Give at most five reasons; each one concrete and specific to these documents.',
    '',
    '## Requirements',
    '',
    input.requirements,
    '',
    '## Documents produced so far',
    '',
    docs.join('\n\n'),
  ].join('\n');
}

// The judge's answer, as the prompt asks for it.
const judgementReplySchema = z.object({
  verdict: z.enum(['accept', 'reject']),
  reasons: z.array(z.string()).optional(),
});

// What a reply that cannot be used keeps of itself in the manifest's reasons.
const REPLY_IN_REASONS = 1000;

// The judge's verdict, read with `readJsonReply` (run-logging 2.1). Anything but a clean accept is
// a rejection; a reply that cannot be read rejects with why — the parse or schema issues — and the
// reply itself, bounded and scrubbed, so the operator sees what the judge said.
export function parseJudgement(text: string, model: string): SeedJudgement {
  const read = readJsonReply(text, judgementReplySchema, { mode: 'first_object' });
  if (!read.ok) {
    const reply = failureEvidence(text, REPLY_IN_REASONS);
    getLogger().warn(
      {
        model,
        kind: read.kind,
        detail: read.detail,
        ...(read.excerpt !== undefined && { evidence: read.excerpt }),
      },
      'seed_quality.reply.invalid',
    );
    return {
      model,
      verdict: 'reject',
      reasons: [
        `the judge's reply could not be read (${read.kind}): ${read.detail}`,
        ...(reply === undefined ? [] : [`the reply: ${reply}`]),
      ],
    };
  }
  const { verdict } = read.value;
  const reasons = (read.value.reasons ?? []).slice(0, 5);
  if (verdict === 'reject' && reasons.length === 0) reasons.push('judge rejected without reasons');
  return { model, verdict, reasons };
}

export interface JudgeOptions {
  model: string;
}

// The judge runs Claude Code on the operator's subscription, like every Claude
// call (llm-provider-design D13) — or on ANTHROPIC_API_KEY while `apiKeyFor` lists the judges
// (claude-api-key-per-use, 3.4).
export async function judgeSeed(input: JudgeInput, options: JudgeOptions): Promise<SeedJudgement> {
  let text: string;
  try {
    text = await getTextCompletion().complete(judgePrompt(input), {
      model: options.model,
      authMode: 'subscription',
      apiKeyUse: 'judges',
    });
  } catch (error) {
    // A judge that could not run rejects the seed, as an unusable reply does: the operator sees
    // why and what the run said (`TextCompletionFailedError.evidence`), and the capture refuses.
    if (!(error instanceof TextCompletionFailedError)) throw error;
    getLogger().warn(
      {
        model: options.model,
        err: error,
        ...(error.evidence !== undefined && { evidence: error.evidence }),
      },
      'seed_quality.judge_failed',
    );
    return {
      model: options.model,
      verdict: 'reject',
      reasons: [
        `the judge could not run: ${error.message}`,
        ...(error.evidence === undefined ? [] : [`what it said: ${error.evidence}`]),
      ],
    };
  }
  const judgement = parseJudgement(text, options.model);
  getLogger().info(
    { model: options.model, verdict: judgement.verdict, reasons: judgement.reasons.length },
    'seed_quality.judged',
  );
  return judgement;
}
