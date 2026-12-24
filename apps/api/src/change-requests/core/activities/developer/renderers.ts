// Pure renderer: the validated change report → `implementation/changes.md`.
//
// Code renders the document, the model never writes it — even here, where the
// model DOES write files: the source it edited is its deliverable, the record
// of what it edited is not. One path per CR, overwritten by each phase and
// each cycle, exactly like the code review's verdict document beside it.
// Every version survives in the step trail (`steps/<stepId>/cycle-<k>/`).
//
// The reviewer reads this next to the diff. So it is ordered the way a
// reviewer reads: what the phase now does, then the files, tests first —
// "the behaviour you added has a test" is the question the table is laid out
// to answer.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { crSubdirRel } from '../../deliverables/index.js';
import { escapeCell, factsInline, renderDeviationList } from '../render.js';

import type { DeveloperDeviation, SubmitFileChangesInput, SubmittedFileChange } from './schema.js';

const ARTIFACT_TYPE = 'code_change_doc';

export interface RenderFileChangesInput {
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: SubmitFileChangesInput;
}

export function renderFileChangesDocs(input: RenderFileChangesInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'implementation');
  const body = [
    `# Changes — CR-${String(input.crNumber)} ${input.crTitle}`,
    section('Summary', factsInline(input.payload.summary)),
    section('Files', renderFiles(input.payload.fileChanges)),
    ...deferredSection(input.payload.deferredSpecs ?? []),
    ...deviationsSection(input.payload.deviations ?? []),
    ...unresolvedSection(input.payload.unresolved ?? []),
  ].join('\n\n');

  return [
    {
      relativePath: `${dir}/changes.md`,
      content: `${body.trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}

// The specs the developer's sandbox could not run (developer-loop-speed-and-judge-convergence 5.4):
// the reviewer reads that they are written and not yet run here — verification runs them.
function deferredSection(specs: readonly string[]): string[] {
  if (specs.length === 0) return [];
  return [
    section(
      'Specs left to verification',
      [
        'Written in this phase and not run in the developer sandbox; the required verification script runs them.',
        '',
        ...specs.map((spec) => `- \`${spec}\``),
      ].join('\n'),
    ),
  ];
}

// The design or plan guidance the code departs from, and why (design-levels-adoption 7.3): the
// reviewer weighs each against the diff; none sends the design back.
function deviationsSection(deviations: readonly DeveloperDeviation[]): string[] {
  if (deviations.length === 0) return [];
  return [section('Deviations from the design', renderDeviationList(deviations))];
}

function unresolvedSection(unresolved: readonly string[]): string[] {
  if (unresolved.length === 0) return [];
  return [section('Left open', unresolved.map((line) => `- ${line}`).join('\n'))];
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

const OPERATION_LABEL: Readonly<Record<SubmittedFileChange['operation'], string>> = {
  create: 'created',
  modify: 'modified',
  delete: 'deleted',
};

function renderFiles(changes: readonly SubmittedFileChange[]): string {
  const tests = changes.filter((change) => change.isTest);
  const source = changes.filter((change) => !change.isTest);
  const lines = [
    '| File | Operation | Test | What changed |',
    '| --- | --- | --- | --- |',
    ...[...tests, ...source].map((change) => renderRow(change)),
  ];
  const testNote =
    tests.length === 0
      ? '\n\nNo test file is listed for this phase.'
      : `\n\n${String(tests.length)} of ${String(changes.length)} file(s) are tests.`;
  return `${lines.join('\n')}${testNote}`;
}

function renderRow(change: SubmittedFileChange): string {
  return `| \`${change.filePath}\` | ${OPERATION_LABEL[change.operation]} | ${
    change.isTest ? 'yes' : 'no'
  } | ${change.summary.map((entry) => escapeCell(entry)).join('<br>')} |`;
}
