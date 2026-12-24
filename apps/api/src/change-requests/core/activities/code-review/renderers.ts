import { renderSavedCompletion, type SavedCompletionView } from '@rogo/api-schemas';
// The code-review verdict as a document: the verdict, every admissible finding with its citation and how it was
// established — and, the part prose reviews always lost, what was DROPPED.
//
// One path per CR, overwritten by each phase and each cycle. Every version
// survives in the step trail (`steps/<stepId>/cycle-<k>/`), the same way the
// design and plan review documents work.

import type { CodeReviewFinding, CodeReviewPayload } from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { crSubdirRel } from '../../deliverables/index.js';
import { factsInline } from '../render.js';

const ARTIFACT_TYPE = 'code_review_doc';

export interface RenderCodeReviewInput {
  completion?: SavedCompletionView;
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: CodeReviewPayload;
  // Findings whose citation resolved — what the review actually says.
  kept: readonly CodeReviewFinding[];
  // Findings dropped for citing a file the worktree does not have. Recorded
  // rather than hidden: a reviewer citing invented paths is a signal.
  dropped: readonly CodeReviewFinding[];
}

export function renderCodeReviewDocs(input: RenderCodeReviewInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'implementation');
  const p = input.payload;
  const body = [
    `# Code review — CR-${String(input.crNumber)} ${input.crTitle}`,
    ...(input.completion === undefined || renderSavedCompletion(input.completion) === ''
      ? []
      : [section('Completion', renderSavedCompletion(input.completion))]),
    section('Verdict', renderVerdict(p)),
    section(
      'Findings',
      renderFindings(input.kept, p.suppressedNitCount ?? 0, input.completion !== undefined),
    ),
    section('Dropped (uncited)', renderDropped(input.dropped)),
  ].join('\n\n');

  return [
    {
      relativePath: `${dir}/code-review.md`,
      content: `${body.trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

// `split_required` only on a stored record: a review from before the size limit was removed
// (cr-throughput-review-and-verification Phase 1), finalized after it.
const VERDICT_LABEL: Readonly<Record<CodeReviewPayload['verdict'], string>> = {
  approve: '**Approved**',
  revise: '**Revision requested**',
  split_required: '**Split required**',
};

function renderVerdict(payload: CodeReviewPayload): string {
  return `${VERDICT_LABEL[payload.verdict]}\n\n${factsInline(payload.summary)}`;
}

function renderFindings(
  findings: readonly CodeReviewFinding[],
  suppressedNitCount: number,
  hasCompletion: boolean,
): string {
  const lines =
    findings.length === 0
      ? [hasCompletion ? 'No domain findings.' : 'None — nothing the phase must change.']
      : findings.map((f) => renderFinding(f));
  if (suppressedNitCount > 0) {
    lines.push(`- _+${String(suppressedNitCount)} nit(s) suppressed by the cap._`);
  }
  return lines.join('\n');
}

// Citation and grading on one line; the finding's facts under it, then what
// was run, then the quoted source. The quote is indented into a fenced block
// so a multi-line citation stays readable.
function renderFinding(f: CodeReviewFinding): string {
  const facts = f.finding.map((fact) => `  - ${fact}\n`).join('');
  const evidence = (f.evidence ?? []).map((ran) => `  - Evidence: ${ran}\n`).join('');
  const quote = f.quote.split('\n').join('\n    ');
  return (
    `- **${f.id}** \`${f.file}:${String(f.line)}\` · ${f.severity} · ${f.category} · ` +
    `${f.verification}\n` +
    facts +
    evidence +
    `  - \`\`\`\n    ${quote}\n    \`\`\``
  );
}

function renderDropped(dropped: readonly CodeReviewFinding[]): string {
  if (dropped.length === 0) return 'None — every finding cited a file in the worktree.';
  return dropped
    .map((f) => `- **${f.id}** \`${f.file}:${String(f.line)}\` — file not in the worktree`)
    .join('\n');
}
