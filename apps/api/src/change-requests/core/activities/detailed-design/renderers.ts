// Pure renderer: the validated detailed design → `design/detailed-design.md`
// (_plans/mvp-rework/07-design-split.md).
//
// One document, a flat `## ` section sequence with stable headings — the heading is the section's
// identity for the review surface — and an empty section says "None." rather than disappearing.
// The narrative renders as written, so its `### ` sub-sections ("Side effects", "Harness impact",
// "Observability") are where the repository's checklists are answered and cited
// (`design/detailed-design.md#Side effects`).
//
// It lands in `design/`, so every downstream reader of the design documents reads it with the
// high-level design.
//
// "Current behaviour" (verified-review-cycle 1.3) lists the claims — what exists today, one row
// per claim — under the heading the narrative's `claim:<id>` citations point into. A detail stored
// before claims renders without the section, as it always did.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { qualifyRepeatedHeadings } from '../../../../shared/core/domain/citation/sections.js';
import { crSubdirRel } from '../../deliverables/index.js';
import { facts, renderClaimsTable } from '../render.js';
import {
  citationLine,
  renderAnalysesSections,
  renderChangeList,
} from '../solution-design/renderers.js';
import type { HighLevelView } from './gate.js';
import { artifactLabel } from './gate.js';
import type { SubmitDetailedDesignInput } from './schema.js';
import { UNMAPPED_AREA } from './schema.js';

const ARTIFACT_TYPE = 'design_doc';

export const DETAILED_DESIGN_FILE = 'detailed-design.md';

export interface RenderDetailedDesignInput {
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: SubmitDetailedDesignInput;
  // The approved high-level design: its component names, and the areas it names, for the
  // "beyond" section. Null when none was on record.
  highLevel: HighLevelView | null;
}

export function renderDetailedDesignDocs(input: RenderDetailedDesignInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'design');
  return [
    {
      relativePath: `${dir}/${DETAILED_DESIGN_FILE}`,
      content: `${renderDetailedDesign(input).trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

function linesOr(lines: string[], empty: string): string {
  return lines.length === 0 ? empty : lines.join('\n');
}

function table(headers: string[], rows: string[][]): string {
  const divider = headers.map(() => '---');
  return [headers, divider, ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');
}

function renderDetailedDesign(input: RenderDetailedDesignInput): string {
  const { payload } = input;
  const analyses = renderAnalysesSections(payload.analyses);
  // A narrative heading that repeats a section's name (`### Verification`) is qualified, so a
  // citation of the name names one section (model-step-tools 2.3).
  return qualifyRepeatedHeadings(
    [
      `# Detailed design — CR-${String(input.crNumber)} ${input.crTitle}`,
      section('Summary', facts(payload.summary)),
      ...(payload.claims === undefined
        ? []
        : [section('Current behaviour', renderClaimsTable(payload.claims))]),
      section('Narrative', payload.narrative),
      section('Files', renderFiles(input)),
      section('Other artifacts', renderArtifacts(input)),
      section('Interface changes', renderChangeList(payload.interfaceChanges)),
      section('Data model changes', renderChangeList(payload.dataModelChanges)),
      section(
        'Analyses',
        [
          '### Threat model (STRIDE)',
          '',
          analyses.stride,
          '',
          '### Failure matrix',
          '',
          analyses.failure,
          '',
          '### Capacity math',
          '',
          analyses.capacity,
        ].join('\n'),
      ),
      section('Verification', renderVerification(payload)),
      section('Diagrams', renderDiagrams(payload)),
      section('Open questions', renderOpenQuestions(payload)),
      // A detail with a functional area list (15-functional-domain-gates) lists it — a file
      // outside it is refused, so nothing is "beyond"; a detail from before keeps the section.
      input.payload.functionalAreas === undefined
        ? section('Areas beyond the high-level design', renderBeyond(input))
        : section('Functional areas', renderList(input.payload)),
    ].join('\n\n'),
  );
}

// Grouped by functional area — what the planner and the reviewers read the change by. A file in
// two areas is listed under each; one placed nowhere is under "not placed".
function renderFiles(input: RenderDetailedDesignInput): string {
  const groups = new Map<string, SubmitDetailedDesignInput['files']>();
  for (const file of input.payload.files) {
    for (const area of areaKeys(file.areas)) groups.set(area, [...(groups.get(area) ?? []), file]);
  }
  const parts: string[] = [];
  for (const [area, files] of groups) {
    parts.push(
      `### ${areaHeading(area)}`,
      '',
      ...files.flatMap((file) => [
        `- \`${file.path}\` (${file.status}) — ${componentNames(file.components, input.highLevel)}`,
        ...file.change.map((entry) => `  - ${entry}`),
        ...(file.satisfies.length > 0 ? [`  - satisfies: ${file.satisfies.join(', ')}`] : []),
        ...file.citations.map((citation) => citationLine(citation)),
      ]),
      '',
    );
  }
  return linesOr(parts, 'None.').trimEnd();
}

function areaKeys(areas: readonly string[] | undefined): string[] {
  return areas === undefined || areas.length === 0 ? [NOT_PLACED] : [...areas];
}

const NOT_PLACED = '_not placed_';

function areaHeading(area: string): string {
  if (area === NOT_PLACED) return 'Not placed';
  return area === UNMAPPED_AREA ? 'Unmapped' : `\`${area}\``;
}

function componentNames(keys: readonly string[], highLevel: HighLevelView | null): string {
  return keys
    .map((key) => {
      const name = highLevel?.components.find((component) => component.key === key)?.name;
      return name === undefined ? key : `${key} ${name}`;
    })
    .join(', ');
}

function renderArtifacts(input: RenderDetailedDesignInput): string {
  return linesOr(
    input.payload.otherArtifacts.flatMap((artifact) => [
      `- **${artifactLabel(artifact)}** — ${componentNames(artifact.components, input.highLevel)}; area: ${areaCell(artifact.areas)}`,
      ...artifact.change.map((entry) => `  - ${entry}`),
    ]),
    'None.',
  );
}

function areaCell(areas: readonly string[] | undefined): string {
  return areas === undefined ? '_not placed_' : areas.map((area) => `\`${area}\``).join(', ');
}

function renderVerification(payload: SubmitDetailedDesignInput): string {
  if (payload.verification.length === 0) return 'None recorded.';
  const namesTests = payload.verification.some(
    (entry) => entry.specs.length > 0 || (entry.cases ?? []).length > 0,
  );
  if (!namesTests)
    return table(
      ['Requirement', 'Method', 'AC shape', 'Strategy'],
      payload.verification.map((entry) => [
        entry.requirementId,
        entry.method,
        entry.shape,
        entry.strategy,
      ]),
    );
  const entries = table(
    ['Requirement', 'Method', 'AC shape', 'Strategy', 'Specs'],
    payload.verification.map((entry) => [
      entry.requirementId,
      entry.method,
      entry.shape,
      entry.strategy,
      entry.specs.length === 0 ? '—' : entry.specs.map((spec) => `\`${spec}\``).join(', '),
    ]),
  );
  const cases = payload.verification.flatMap((entry) =>
    (entry.cases ?? []).map((title) => `- \`${entry.requirementId}\` — ${title}`),
  );
  if (cases.length === 0) return entries;
  return [
    entries,
    '',
    '**The tests, by the title each carries** — the developer writes each in one of its requirement’s specs.',
    '',
    ...cases,
  ].join('\n');
}

function renderDiagrams(payload: SubmitDetailedDesignInput): string {
  if (payload.diagrams.length === 0) return 'None.';
  return payload.diagrams
    .map((diagram) => [`**${diagram.title}**`, '', '```mermaid', diagram.mermaid, '```'].join('\n'))
    .join('\n\n');
}

function renderOpenQuestions(payload: SubmitDetailedDesignInput): string {
  if (payload.openQuestions.length === 0) {
    return 'None — the detail settled everything it raised.';
  }
  return payload.openQuestions
    .map((question) => {
      const about =
        question.requirementId === undefined ? '' : ` · about ${question.requirementId}`;
      const blocking = question.blocking ? ' · **blocking**' : '';
      return `- ${question.question}\n  - owner: ${question.owner}${blocking}${about}`;
    })
    .join('\n');
}

// The list as the detail leaves it: each entry with its status and role, a new one's folder and
// files, and what was dropped.
function renderList(payload: SubmitDetailedDesignInput): string {
  const lines = (payload.functionalAreas ?? []).flatMap((entry) => {
    const head = `- ${code(entry.functionalAreaId)} — ${entry.status}, ${entry.role}: ${entry.reason}`;
    const placedAt =
      entry.status === 'new'
        ? [`  - folder: ${entry.dir === undefined ? 'not placed' : code(entry.dir)}`]
        : [];
    const unused =
      entry.unusedReason === undefined ? [] : [`  - no file lands in it: ${entry.unusedReason}`];
    return [head, ...placedAt, ...unused];
  });
  const dropped = payload.droppedFunctionalAreas.map(
    (entry) => `- dropped ${code(entry.functionalAreaId)}: ${entry.reason}`,
  );
  const all = [...lines, ...dropped];
  return all.length === 0 ? 'None.' : all.join('\n');
}

// The areas the detail lands in that no high-level component names: computed for the reviewer,
// never refused — a detail may well touch a neighbouring area the high-level design did not
// foresee, and the reviewer decides whether that is a redo of the high-level design.
function renderBeyond(input: RenderDetailedDesignInput): string {
  const beyond = areasBeyondHighLevel(input.payload, input.highLevel);
  if (beyond.length === 0) {
    return 'None — every file and artifact lands in an area the high-level design names.';
  }
  return beyond
    .map((entry) => `- ${code(entry.area)} — ${entry.lines.map((line) => code(line)).join(', ')}`)
    .join('\n');
}

/** The areas a file or artifact names that no high-level component does, `unmapped` aside. */
export function areasBeyondHighLevel(
  payload: SubmitDetailedDesignInput,
  highLevel: HighLevelView | null,
): { area: string; lines: string[] }[] {
  if (highLevel === null) return [];
  const named = new Set(highLevel.components.flatMap((component) => component.areas ?? []));
  const out = new Map<string, string[]>();
  const lines = [
    ...payload.files.map((file) => ({ label: file.path, areas: file.areas })),
    ...payload.otherArtifacts.map((artifact) => ({
      label: artifactLabel(artifact),
      areas: artifact.areas,
    })),
  ];
  for (const line of lines) {
    for (const area of line.areas ?? []) {
      if (area === UNMAPPED_AREA || named.has(area)) continue;
      out.set(area, [...(out.get(area) ?? []), line.label]);
    }
  }
  return [...out].map(([area, labels]) => ({ area, lines: labels }));
}

function code(text: string): string {
  return `\`${text}\``;
}
