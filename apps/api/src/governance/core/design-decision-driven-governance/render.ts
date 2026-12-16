// The write half of the decision store (design-stage req §24): a proposed
// decision → the `_rogo/decisions/<id>.md` file the compiler reads back.
//
// PURE, and deliberately the only place the on-disk ADR format is written.
// Two activities propose decisions — solution-design, and design-triage at
// either depth (req §30) — and a second implementation of this format is how
// the store starts disagreeing with its own compiler. Round-tripping through
// `compileDecisionIndex` is what the unit test asserts.

import { type DecisionStatus, type ProposedDecision, UNMAPPED_AREA } from '@rogo/api-schemas';

import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';

export const DECISIONS_DIR = '_rogo/decisions';
export const DECISION_ARTIFACT_TYPE = 'design_decision';

export interface RenderDecisionInput {
  crNumber: number;
  decision: ProposedDecision;
  // Freshly proposed decisions are written `proposed` and promoted on review
  // approval; the promoter re-renders with the new status.
  status: DecisionStatus;
  // ISO date. Passed in rather than read from a clock — this is core, and a
  // renderer that read the time would not be a pure function.
  date: string;
  supersededBy?: string | null;
}

// `dm-<crNumber>-<slug>`: repo-unique, and sortable by the CR that made the
// decision, which is the order a reader wants when two decisions collide.
export function decisionId(crNumber: number, slug: string): string {
  return `dm-${String(crNumber)}-${slug}`;
}

export function decisionPath(id: string): string {
  return `${DECISIONS_DIR}/${id}.md`;
}

// The decision a repository path is the file of — `_rogo/decisions/<id>.md`, the root folder's
// only, as the compiler reads them; null for any other path.
export function decisionIdOf(path: string): string | null {
  return /^_rogo\/decisions\/([^/]+)\.md$/.exec(path)?.[1] ?? null;
}

export function renderDecision(input: RenderDecisionInput): AgentArtifact {
  const id = decisionId(input.crNumber, input.decision.slug);
  const supersedes = input.decision.supersedes === undefined ? [] : [input.decision.supersedes];
  const frontmatter = [
    '---',
    `id: ${id}`,
    `crNumber: ${String(input.crNumber)}`,
    `title: ${yamlScalar(input.decision.title)}`,
    `status: ${input.status}`,
    `reversibility: ${input.decision.reversibility}`,
    `supersedes: ${yamlList(supersedes)}`,
    `supersededBy: ${input.supersededBy ?? 'null'}`,
    // `unmapped` is the "no functional area" placeholder, not an id: a decision names only real ones.
    `areas: ${yamlList(input.decision.areas.filter((area) => area !== UNMAPPED_AREA))}`,
    `tags: ${yamlList(input.decision.tags)}`,
    `date: ${input.date}`,
    '---',
  ].join('\n');

  // The three ADR sections the compiler reads back by heading. A decision
  // without its context is a fact nobody can revisit, which is the whole
  // reason the store exists.
  const body = [
    `# ${input.decision.title}`,
    '',
    '## Context',
    '',
    input.decision.context,
    '',
    '## Decision',
    '',
    input.decision.decision,
    '',
    '## Consequences',
    '',
    input.decision.consequences,
  ].join('\n');

  return {
    relativePath: decisionPath(id),
    content: `${frontmatter}\n\n${body}\n`,
    artifactType: DECISION_ARTIFACT_TYPE,
  };
}

export function renderDecisions(
  crNumber: number,
  decisions: readonly ProposedDecision[],
  status: DecisionStatus,
  date: string,
): AgentArtifact[] {
  return decisions.map((decision) => renderDecision({ crNumber, decision, status, date }));
}

// Quoted only when it has to be. A title carrying a colon or a leading
// indicator would otherwise re-parse as something other than a string.
function yamlScalar(value: string): string {
  const needsQuotes = /[:#{}[\],&*?|<>=!%@`"'\\]/.test(value) || value.trim() !== value;
  return needsQuotes ? JSON.stringify(value) : value;
}

function yamlList(values: readonly string[]): string {
  return values.length === 0 ? '[]' : `[${values.map((v) => yamlScalar(v)).join(', ')}]`;
}
