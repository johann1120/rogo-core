import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { crSubdirRel } from '../../deliverables/index.js';
import { facts } from '../render.js';
import { specPath } from '../requirement-spec-links.js';
import { isSpecCase } from './decision.js';
import type { SubmitTestDeterminationInput, TestDecisionCase } from './schema.js';

const ARTIFACT_TYPE = 'design_doc';

export const TEST_DECISION_FILE = 'test-decision.md';

export interface RenderTestDecisionInput {
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: SubmitTestDeterminationInput;
}

const SECTIONS: readonly (readonly [TestDecisionCase['action'], string])[] = [
  ['add', 'New tests'],
  ['strengthen', 'Strengthened tests'],
  ['reuse', 'Existing tests'],
  ['non_test', 'Shown without a test'],
];

function detailOf(entry: TestDecisionCase): string {
  if (entry.action === 'strengthen') return ` Missing assertion: ${entry.assertion}`;
  if (entry.action === 'add') return ` Without it: ${entry.failure}`;
  return '';
}

function caseLine(entry: TestDecisionCase): string {
  const ids = entry.requirementIds.join(', ');
  if (!isSpecCase(entry)) {
    return `- **${entry.id}** (${ids}) — ${entry.method}: ${entry.how} Expected: ${entry.expected} Why it suffices: ${entry.reason}`;
  }
  const target = `\`${specPath(entry.spec)}\` — "${entry.title}"`;
  return `- **${entry.id}** (${ids}) — ${target}. Expected: ${entry.expected}${detailOf(entry)}`;
}

export function renderTestDecision(input: RenderTestDecisionInput): string {
  const { payload } = input;
  const sections = SECTIONS.map(([action, heading]) => {
    const cases = payload.cases.filter((entry) => entry.action === action);
    const body = cases.length === 0 ? 'None.' : cases.map((entry) => caseLine(entry)).join('\n');
    return `## ${heading}\n\n${body}`;
  });
  return [
    `# Test decision — CR-${String(input.crNumber)} ${input.crTitle}`,
    `## Summary\n\n${payload.summary.length === 0 ? 'None.' : facts(payload.summary)}`,
    ...sections,
  ].join('\n\n');
}

export function renderTestDecisionDocs(input: RenderTestDecisionInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'design');
  return [
    {
      relativePath: `${dir}/${TEST_DECISION_FILE}`,
      content: `${renderTestDecision(input).trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}
