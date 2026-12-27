// Pure renderers (request-intake design §8.2): structured submit payload →
// the seven assessment documents under
// `_rogo/change-requests/CR-<n>-<slug>/assessment/`. Code renders ALL
// documents — the model never writes files. Unit-tested with fixture
// payloads.
//
// The `assessment/` subdirectory avoids the two known collisions: the CR's
// own requirements.md in crDocsDir, and the shared analyst.md all three
// analyst roles map to.

import type {
  AssessmentAskedQuestion,
  Experiment,
  FunctionalAreaListRevision,
  RecordDecisionInput,
  SubmitAssessmentInput,
} from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { renderExperiments } from '../../activities/experiments-document.js';
import { facts, factsInline } from '../../activities/render.js';
import { crSubdirRel } from '../../deliverables/index.js';
import {
  diffFunctionalAreaLists,
  intakeFunctionalAreaList,
  renderFunctionalAreaList,
} from '../../domain/functional-area-list.js';

export interface RenderAssessmentInput {
  crNumber: number;
  crSlug: string;
  crTitle: string;
  // The submitted payload; undefined on the degrade path with no submit.
  payload?: SubmitAssessmentInput | undefined;
  // Draft leftovers for the degrade path (§10): unanswered asked questions
  // become open questions; recorded decisions still render.
  decisions?: RecordDecisionInput[];
  askedQuestions?: AssessmentAskedQuestion[];
  // Deterministic fact sheet from the FACTS stage.
  factSheet: Record<string, unknown>;
  degraded: boolean;
  // What the intake tried; its own document, only when there is any.
  experiments?: readonly Experiment[];
  // The CR's functional area list as stored, every revision (15-functional-domain-gates): when
  // given, `areas.md` renders it; absent, it renders the payload's areas as revision 1.
  functionalAreaHistory?: readonly FunctionalAreaListRevision[];
}

const ARTIFACT_TYPE = 'assessment_doc';

export function renderAssessmentDocs(input: RenderAssessmentInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'assessment');
  const doc = (name: string, content: string): AgentArtifact => ({
    relativePath: `${dir}/${name}`,
    content: `${content.trimEnd()}\n`,
    artifactType: ARTIFACT_TYPE,
  });

  const payload = input.payload;
  const decisions = payload?.decisions ?? input.decisions ?? [];
  const openQuestions = collectOpenQuestions(input);
  const experiments = input.experiments ?? [];

  if (payload?.handover === 'needs') {
    return [
      doc('requirements.md', renderRequirements(input, payload)),
      doc('decisions.md', renderDecisions(decisions)),
      doc('areas.md', renderAreas(payload, input.functionalAreaHistory)),
    ];
  }

  return [
    doc('requirements.md', renderRequirements(input, payload)),
    doc('decisions.md', renderDecisions(decisions)),
    doc('facts.md', renderFacts(input.factSheet)),
    doc('scope.md', renderScope(payload)),
    doc('areas.md', renderAreas(payload, input.functionalAreaHistory)),
    doc('open-questions.md', renderOpenQuestions(openQuestions)),
    doc('constraints.md', renderConstraints(payload)),
    ...(experiments.length === 0
      ? []
      : [doc('experiments.md', renderExperiments('What intake tried', experiments))]),
  ];
}

interface OpenQuestionRow {
  question: string;
  owner: string;
  blocking: boolean;
}

// Degrade synthesis (§10): unanswered asked questions join the submitted
// open questions.
function collectOpenQuestions(input: RenderAssessmentInput): OpenQuestionRow[] {
  const rows: OpenQuestionRow[] = (input.payload?.openQuestions ?? []).map((q) => ({ ...q }));
  if (input.degraded) {
    for (const asked of input.askedQuestions ?? []) {
      if (!asked.answered) {
        rows.push({
          question: `${asked.question} (asked, never answered — conversation ended)`,
          owner: 'requester',
          blocking: true,
        });
      }
    }
  }
  return rows;
}

function header(input: RenderAssessmentInput, title: string): string {
  const degraded = input.degraded
    ? '\n\n> **Degraded:** the conversation ended before a complete submit; this document reflects everything recorded up to that point.'
    : '';
  return `# ${title} — CR-${String(input.crNumber)} ${input.crTitle}${degraded}`;
}

// Request stated first (the CR-12 lesson), then the well-formed requirements
// with acceptance criteria, then the smell list on the original text.
function renderRequirements(
  input: RenderAssessmentInput,
  payload: SubmitAssessmentInput | undefined,
): string {
  const parts = [header(input, 'Requirements')];
  if (!payload) {
    parts.push('\nNo assessment was submitted before the conversation ended.');
    return parts.join('\n');
  }
  const restated = facts(payload.request.restated);
  parts.push(
    `\n## The request\n\n${restated}`,
    `\n_Kind: ${payload.request.kind}_`,
    ...renderVerdict(payload.verdict),
    '\n## Requirements',
  );
  for (const requirement of payload.requirements) {
    parts.push(...renderRequirement(requirement));
  }
  if (payload.smells.length > 0) {
    parts.push('\n## Smells in the original request');
    for (const smell of payload.smells) {
      parts.push(
        `\n- **${smell.code}** at ${smell.where} — "${smell.excerpt}"`,
        `  - suggested rewrite: ${smell.suggestedRewrite}`,
      );
    }
  }
  return parts.join('\n');
}

function renderVerdict(verdict: SubmitAssessmentInput['verdict']): string[] {
  const parts = [
    verdict.reason.length === 1
      ? `\n## Verdict\n\n**${verdict.outcome}** — ${factsInline(verdict.reason)}`
      : `\n## Verdict\n\n**${verdict.outcome}**\n\n${facts(verdict.reason)}`,
  ];
  if (verdict.duplicateOf !== undefined) {
    parts.push(`\nDuplicate of **${verdict.duplicateOf}** — the requester follows that CR.`);
  }
  if (verdict.childRequests !== undefined && verdict.childRequests.length > 0) {
    parts.push('\nDrafted child requests:');
    for (const child of verdict.childRequests) parts.push(`- ${child}`);
  }
  return parts;
}

function renderRequirement(requirement: SubmitAssessmentInput['requirements'][number]): string[] {
  const typeLabel =
    requirement.type === 'nonfunctional'
      ? `nonfunctional · ${requirement.nfrCategory ?? ''}`
      : requirement.type;
  const parts = [
    `\n### ${requirement.id} — ${requirement.title}`,
    `\n${facts(requirement.statement)}`,
    `\n_${typeLabel}_`,
  ];
  if (requirement.derivedFrom !== undefined) {
    parts.push(`\n_Derived from ${requirement.derivedFrom}_`);
  }
  if (requirement.rationale !== undefined) parts.push(`\n_${requirement.rationale}_`);
  if (requirement.currentBehavior !== undefined) {
    parts.push(
      `\nCurrent behavior: ${requirement.currentBehavior.description} (${requirement.currentBehavior.citation})`,
    );
  }
  if (requirement.proposedBehavior !== undefined) {
    parts.push(
      `\nProposed behavior: ${requirement.proposedBehavior.description} (${requirement.proposedBehavior.citation})`,
    );
  }
  parts.push('\nAcceptance criteria:');
  for (const criterion of requirement.acceptanceCriteria) {
    parts.push(`- **${criterion.id}** (${criterion.shape}) — ${criterion.criterion}`);
  }
  return parts;
}

function renderDecisions(decisions: RecordDecisionInput[]): string {
  const parts = ['# Decisions'];
  if (decisions.length === 0) {
    parts.push('\nNo decisions were recorded.');
    return parts.join('\n');
  }
  const bySource = new Map<string, RecordDecisionInput[]>();
  for (const decision of decisions) {
    const group = bySource.get(decision.source) ?? [];
    group.push(decision);
    bySource.set(decision.source, group);
  }
  const sourceTitles = new Map([
    ['owner', 'Answered by the owner'],
    ['code', 'Assumptions — worked out from the code'],
    ['default', 'Assumptions — chosen without being asked'],
    ['carried', 'Carried over from a baseline assessment'],
  ]);
  for (const source of ['owner', 'code', 'default', 'carried']) {
    const group = bySource.get(source);
    if (!group?.length) continue;
    parts.push(`\n## ${sourceTitles.get(source) ?? source}`);
    for (const decision of group) {
      const location = decision.location === undefined ? '' : ` (${decision.location})`;
      parts.push(
        `\n- **${decision.decision}** → ${decision.chosen}${location}`,
        `  - ${decision.reason}`,
      );
      if (decision.derivedFrom !== undefined) {
        parts.push(`  - derived from ${decision.derivedFrom}`);
      }
    }
  }
  return parts.join('\n');
}

// Deterministic and regenerable — rendered verbatim from the FACTS stage.
function renderFacts(factSheet: Record<string, unknown>): string {
  return `# Facts\n\nDeterministic fact sheet computed by code at assessment start (regenerable).\n\n\`\`\`json\n${JSON.stringify(factSheet, null, 2)}\n\`\`\``;
}

function renderScope(payload: SubmitAssessmentInput | undefined): string {
  const parts = ['# Scope'];
  if (!payload) {
    parts.push('\nNo scope was submitted before the conversation ended.');
    return parts.join('\n');
  }
  parts.push('\n## In scope');
  for (const item of payload.scope.in) parts.push(`- ${item}`);
  parts.push('\n## Out of scope');
  if (payload.scope.out.length === 0) parts.push('- (nothing explicitly excluded)');
  for (const item of payload.scope.out) parts.push(`- ${item}`);
  return parts.join('\n');
}

// The CR functional area list (15-functional-domain-gates): one renderer, called by every stage
// that revises the list, so this document is the list as it stands. At intake it is revision 1,
// built from the payload's areas when no stored history is given.
function renderAreas(
  payload: SubmitAssessmentInput | undefined,
  history: readonly FunctionalAreaListRevision[] | undefined,
): string {
  if (history !== undefined && history.length > 0) return renderFunctionalAreaList(history);
  if (!payload) {
    return '# Functional areas\n\nNo assessment was submitted before the conversation ended.';
  }
  const entries = intakeFunctionalAreaList(payload.areas);
  return renderFunctionalAreaList([
    {
      revision: 1,
      revisedBy: 'cr_intake',
      actor: null,
      entries,
      dropped: [],
      changes: diffFunctionalAreaLists([], entries),
    },
  ]);
}

// Rendered even when empty — absence is the success signal (§8.2).
function renderOpenQuestions(rows: OpenQuestionRow[]): string {
  const parts = ['# Open questions'];
  if (rows.length === 0) {
    parts.push('\nNone — design may proceed.');
    return parts.join('\n');
  }
  for (const row of rows) {
    parts.push(
      `\n- ${row.question}`,
      `  - owner: ${row.owner}${row.blocking ? ' · **blocking**' : ''}`,
    );
  }
  return parts.join('\n');
}

function renderConstraints(payload: SubmitAssessmentInput | undefined): string {
  const parts = ['# Constraints'];
  if (!payload || payload.constraints.length === 0) {
    parts.push('\nNo constraints were recorded.');
    return parts.join('\n');
  }
  for (const constraint of payload.constraints) {
    parts.push(
      `\n- **${constraint.constraint}**`,
      ...constraint.why.map((why) => `  - why: ${why}`),
    );
  }
  return parts.join('\n');
}
