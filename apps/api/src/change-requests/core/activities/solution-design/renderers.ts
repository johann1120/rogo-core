// Pure renderers (§1.6): the validated design payload → the document set
// under `_rogo/change-requests/CR-<n>-<slug>/design/`.
//
// Code renders ALL documents; the model never writes files. The `design/`
// subdirectory is what ends the old `analyst.md` collision, exactly as
// `assessment/` did for intake.
//
// Every document is a FLAT `## ` section sequence with stable heading text,
// because the heading is the section's identity for the review surface: it is
// what a disposition, a comment anchor and a redline span are keyed on. A
// renamed heading reads as a deleted section plus a new one, so headings do
// not move with the payload — empty sections say "None." instead of
// disappearing (the intake rule: absence is a finding, not a gap).
//
// Depth decides the set: `full` renders all seven, `minimal` folds coverage
// and open questions into design.md and skips alternatives and traceability.
// The degrade path (no submit) renders the always-present four, banner-first,
// with whatever the draft managed to record.

import type { Experiment, HighLevelDesign } from '@rogo/api-schemas';
import { MAP_FOLDER_FIELDS } from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { renderDecisions as renderDecisionFiles } from '../../../../governance/core/design-decision-driven-governance/index.js';
import type { CoChangeReport } from '../../../../governance/core/ports/CoChangeIndex.port.js';
import { qualifyRepeatedHeadings } from '../../../../shared/core/domain/citation/sections.js';
import { crSubdirRel } from '../../deliverables/index.js';
import type { AdoptedAssumption } from '../../domain/adopted-assumptions.js';
import { adoptedAssumptionList } from '../../domain/adopted-assumptions.js';
import type { HighLevelDesignComponent } from '../../domain/high-level-design-mermaid.js';
import { renderHighLevelDesignView } from '../../domain/high-level-design-mermaid.js';
import { renderExperiments } from '../experiments-document.js';
import { facts, factsInline, factsOr, renderClaimsTable } from '../render.js';
import type {
  DesignInterface,
  MapProposalAdd,
  MapProposalAmend,
  RecordDesignDecisionInput,
  SubmitDesignInput,
} from './schema.js';
import { UNMAPPED_AREA } from './schema.js';

const ARTIFACT_TYPE = 'design_doc';

export interface RenderDesignInput {
  crNumber: number;
  crSlug: string;
  crTitle: string;
  // The workflow's design revision (req §19); null when nobody told us.
  revision: number | null;
  // Undefined on the degrade path — no submit ever landed.
  payload?: SubmitDesignInput | undefined;
  // Draft leftovers for the degrade path: recorded decisions still render.
  decisions?: RecordDesignDecisionInput[] | undefined;
  // Advisory (req §34): what history says changes alongside this code.
  coChange: CoChangeReport;
  // The requester questions Rogo answered with the triage's assumption
  // (pipeline-efficiency #13), listed under Assumptions. Absent = none.
  adoptedAssumptions?: readonly AdoptedAssumption[] | undefined;
  // What the architect tried while designing, and what each run showed.
  experiments?: readonly Experiment[] | undefined;
  degraded: boolean;
  // ISO date stamped into the ADR files this design records.
  today: string;
}

export function renderDesignDocs(input: RenderDesignInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'design');
  const doc = (name: string, content: string): AgentArtifact => ({
    relativePath: `${dir}/${name}`,
    content: `${content.trimEnd()}\n`,
    artifactType: ARTIFACT_TYPE,
  });

  // A document is written because its CONTENT exists, not because a routing
  // enum said `full` (five-signal-design-triage Phase 2). `depth` picked four
  // unrelated things at once; two of them are answered by the design itself
  // and no longer need asking.
  //
  // CR-35 is the case: a `minimal` design that HAD weighed alternatives wrote
  // none of them down, and its reviewers' standing must-fix — "no alternatives
  // are written anywhere in the design set" — could not be discharged at any
  // depth, so the gate exhausted and the change request blocked. Keyed on the
  // candidates the design actually recorded, that design writes the file and
  // the objection never arises.
  const payload = input.payload;
  const wroteAlternatives = (payload?.alternatives.length ?? 0) > 0;
  // Traceability is a requirements × components mapping — it has something to
  // say exactly when the design registered either side of it.
  const hasTraceability =
    (payload?.verification?.length ?? 0) > 0 ||
    (payload?.derivedRequirements.length ?? 0) > 0 ||
    (payload?.notAddressed.length ?? 0) > 0 ||
    // A high-level design keeps its verification in the detailed design, so its coverage has
    // something to say whenever a component satisfies a requirement.
    (payload !== undefined &&
      isHighLevel(payload) &&
      payload.components.some((component) => component.satisfies.length > 0));
  // Still `depth`-keyed until Phase 3 — its own consumer, unchanged here.
  const full = payload?.depth === 'full';

  const docs: AgentArtifact[] = [doc('design.md', renderDesign(input))];
  if (wroteAlternatives) docs.push(doc('alternatives.md', renderAlternatives(input)));
  docs.push(doc('decisions.md', renderDecisions(input)), doc('risks.md', renderRisks(input)));
  if (hasTraceability) docs.push(doc('traceability.md', renderTraceability(input)));
  if (full) docs.push(doc('open-questions.md', renderOpenQuestions(input)));
  const experiments = input.experiments ?? [];
  if (experiments.length > 0)
    docs.push(doc('experiments.md', renderExperiments(titleOf(input, 'Experiments'), experiments)));
  // The decisions also land in the shared cross-CR store (req §24) as
  // `proposed` — they become precedent only when a human approves the design
  // that carried them. Rendered through the store's own writer so the format
  // has exactly one implementation.
  docs.push(
    doc('review-summary.md', renderReviewSummary(input)),
    ...renderDecisionFiles(
      input.crNumber,
      input.payload?.decisions ?? input.decisions ?? [],
      'proposed',
      input.today,
    ),
  );
  return docs;
}

// ── shared shapes ──────────────────────────────────────────────────────────

const NO_SUBMIT = 'No design was submitted before the run ended.';

// A high-level design (_plans/mvp-rework/07-design-split.md) leaves its files, interface and
// data-model changes, analyses and verification to the detailed design; the sections that would
// hold them say where they are, so a reader never takes "None." for an answer.
function isHighLevel(payload: SubmitDesignInput): boolean {
  return payload.altitude === 'high';
}

const IN_DETAIL = 'In the detailed design (`detailed-design.md`).';

function inDetail(section: string): string {
  return `In the detailed design (\`detailed-design.md#${section}\`).`;
}

function header(input: RenderDesignInput, title: string): string {
  const banner = input.degraded
    ? '\n\n> **Degraded:** the run ended without a complete, validated submit; this document reflects everything recorded up to that point.'
    : '';
  return `# ${titleOf(input, title)}${banner}`;
}

function titleOf(input: RenderDesignInput, title: string): string {
  return `${title} — CR-${String(input.crNumber)} ${input.crTitle}`;
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

// Pre-formatted markdown lines (nested blocks, rows with their citations) —
// NOT a facts list; those go through `facts()` / `factsOr()` in `../render`.
function linesOr(lines: string[], empty: string): string {
  return lines.length === 0 ? empty : lines.join('\n');
}

function table(headers: string[], rows: string[][]): string {
  const divider = headers.map(() => '---');
  return [headers, divider, ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');
}

// A citation as the reviewer must see it: the location AND the claim it was
// offered for, side by side (req §5). A citation whose justification lives
// somewhere else is a citation nobody checks. A named symbol is shown beside
// the location — `(proposed)` when the design introduces it — so the reviewer
// knows what to look for, and that the gate found it there.
interface CitationView {
  path: string;
  line?: number | undefined;
  justification: string;
  symbol?: string | undefined;
  proposed?: boolean | undefined;
}

export function citationLine(citation: CitationView): string {
  return `  - ${citationAt(citation)} — ${citation.justification}`;
}

function citationAt(citation: CitationView): string {
  const at =
    citation.line === undefined ? citation.path : `${citation.path}:${String(citation.line)}`;
  if (citation.symbol === undefined) return `\`${at}\``;
  const proposed = citation.proposed === true ? ' (proposed)' : '';
  return `\`${at}\` \`${citation.symbol}\`${proposed}`;
}

// ── design.md ──────────────────────────────────────────────────────────────

function renderDesign(input: RenderDesignInput): string {
  const payload = input.payload;
  const parts = [header(input, 'Design')];
  if (payload === undefined) {
    parts.push(section('Context', NO_SUBMIT));
    return parts.join('\n\n');
  }
  // The one exception to "headings never disappear": a design recorded before
  // the high-level design existed (_plans/high-level-design/plan.md, 6.3; its
  // review, finding 12) has no `highLevel`, and gets no section rather than a
  // "None." — so an old design renders exactly as it always did. The gate
  // demands `highLevel` of every new submission, so a new design always has it.
  if (payload.highLevel !== undefined) {
    parts.push(section('High-level design', renderHighLevel(payload, payload.highLevel)));
  }
  parts.push(
    section('Context', facts(payload.context)),
    // What exists today, one row per claim (verified-review-cycle 11.1): the heading a
    // `claim:<id>` citation points into. A design stored before claims renders without it, as it
    // always did.
    ...(payload.claims === undefined
      ? []
      : [section('Current behaviour', renderClaimsTable(payload.claims))]),
    section('Goals', factsOr(payload.goals, 'None stated.')),
    section('Non-goals', factsOr(payload.nonGoals, 'None stated.')),
    section('Approach', renderApproach(payload)),
    section('Components', renderComponents(payload)),
    // Above the interface and data-model changes because it outranks them: a
    // map change decides how every FUTURE change to that folder is processed,
    // not just this one (architect-grooms-the-code-map Phase 3). A design with a
    // functional area list (15-functional-domain-gates) lists it here instead;
    // the list's own document is `assessment/areas.md`. A design from before the
    // list keeps its map proposal.
    ...(payload.functionalAreas === undefined
      ? [section('Map proposal', renderMapProposal(payload))]
      : [section('Functional areas', renderFunctionalAreas(payload))]),
    // A design that names its interfaces (design-levels-adoption 5.1) lists them here; their
    // concrete shapes, and the stored data, are the detailed design's. A design stored before them
    // keeps its interface and data-model change sections, as it always rendered.
    ...(payload.interfaces === undefined
      ? [
          section(
            'Interface changes',
            isHighLevel(payload) ? IN_DETAIL : renderChangeList(payload.interfaceChanges ?? []),
          ),
          section(
            'Data model changes',
            isHighLevel(payload) ? IN_DETAIL : renderChangeList(payload.dataModelChanges ?? []),
          ),
        ]
      : [section('Interfaces', renderInterfaces(payload, payload.interfaces))]),
    section('Assumptions', renderAssumptions(payload, input.adoptedAssumptions ?? [])),
  );
  // At minimal there is no traceability.md and no open-questions.md, so the
  // two things a reviewer always needs come inline instead of vanishing.
  if (payload.depth === 'minimal') {
    parts.push(
      section('Coverage', renderCoverageTable(payload)),
      section('Open questions', renderOpenQuestionList(payload)),
    );
  }
  // A narrative heading that repeats one of these sections' names is qualified, so a citation of
  // the name names one section (model-step-tools 2.3).
  return qualifyRepeatedHeadings(parts.join('\n\n'));
}

// The page a reviewer reads first: the profile, the headline, then each view
// under its own `###` (inside this `##`, so the section stays one review
// anchor) with its why-line and the view drawn by the shared generator —
// Mermaid fences GitHub draws, or markdown tables.
function renderHighLevel(payload: SubmitDesignInput, highLevel: HighLevelDesign): string {
  const components = payload.components.flatMap((component) =>
    component.key === undefined ? [] : [viewComponent(component.key, component)],
  );
  const parts = [
    `**Profile:** ${highLevel.profile.shape} · ${highLevel.profile.scale}`,
    '',
    highLevel.headline,
  ];
  for (const view of highLevel.views) {
    parts.push(
      '',
      `### ${view.title}`,
      '',
      view.why,
      '',
      renderHighLevelDesignView(view, components),
    );
  }
  return parts.join('\n');
}

// A component as a view draws it. `unmapped` is "nowhere to live", not an
// area: such a component, like one never placed, goes under "Other".
function viewComponent(
  key: string,
  component: SubmitDesignInput['components'][number],
): HighLevelDesignComponent {
  const areas = (component.areas ?? []).filter((area) => area !== UNMAPPED_AREA);
  return areas.length === 0 ? { key, name: component.name } : { key, name: component.name, areas };
}

function renderApproach(payload: SubmitDesignInput): string {
  const parts = [facts(payload.approach.summary), '', payload.approach.narrative];
  for (const diagram of payload.approach.diagrams) {
    parts.push('', `**${diagram.title}**`, '', '```mermaid', diagram.mermaid, '```');
  }
  return parts.join('\n');
}

function renderComponents(payload: SubmitDesignInput): string {
  const lines: string[] = [];
  for (const component of payload.components) {
    const satisfies =
      component.satisfies.length === 0
        ? 'nothing directly (plumbing)'
        : component.satisfies.join(', ');
    lines.push(
      `- **${component.name}** (${component.change})`,
      ...component.responsibility.map((r) => `  - ${r}`),
      `  - satisfies: ${satisfies}`,
      // "not placed" rather than nothing: a design from before the map, or
      // for a repository without one, says so instead of hiding the column.
      `  - area: ${areaCell(component.areas)}`,
      ...component.citations.map((citation) => citationLine(citation)),
    );
  }
  return linesOr(lines, 'None.');
}

// The proposed map change as the reviewer must judge it: the id, where it
// sits in the hierarchy, its folder or that it has none, the purpose, the
// floors it would set, and the reason the nearest existing functional area is
// wrong. Floors are called out by name because a proposal carrying
// `rigor: full` is setting process policy for every future change there.
function renderMapProposal(payload: SubmitDesignInput): string {
  const lines = payload.mapProposal.flatMap((entry) =>
    entry.kind === 'add' ? renderAddProposal(entry) : renderAmendProposal(entry),
  );
  // Two different "none": the design placed everything, or nothing was
  // placed at all because the repository declares no areas — a reader must
  // not mistake the second for the first.
  const placed = payload.components.some((component) => component.areas !== undefined);
  return linesOr(
    lines,
    placed
      ? 'None — every component lands in a declared area.'
      : 'None — no component is placed; this repository declares no functional areas.',
  );
}

// The list as the design leaves it: each entry with its status, role and reason, a new one's
// definition and folder, an amendment's changes, and what it dropped. The reviewer judges it here:
// every functional area the change reaches is listed, and a new one is not an existing one renamed.
function renderFunctionalAreas(payload: SubmitDesignInput): string {
  const lines = (payload.functionalAreas ?? []).flatMap((entry) => {
    const head = `- **\`${entry.functionalAreaId}\`** — ${entry.status}, ${entry.role}: ${entry.reason}`;
    const unused =
      entry.unusedReason === undefined ? [] : [`  - no code lands in it: ${entry.unusedReason}`];
    if (entry.status === 'new') {
      return [
        head,
        `  - ${entry.name}: ${entry.purpose}`,
        `  - ${parentWords(entry.parent)}; ${folderWords(entry.dir)}`,
        ...policyLabelLines(entry),
        ...unused,
      ];
    }
    if (entry.status === 'amend') {
      const changes = Object.entries(entry.changes)
        .filter(([, value]) => value !== undefined)
        .map(([field, value]) => `${field} → ${String(value)}`);
      return [
        head,
        `  - changes: ${changes.length > 0 ? changes.join(', ') : 'its folders'}`,
        ...(entry.dir === undefined ? [] : [`  - folder: ${folderName(entry.dir)} points at it`]),
        ...unused,
      ];
    }
    return [head, ...unused];
  });
  const dropped = payload.droppedFunctionalAreas.map(
    (entry) => `- dropped \`${entry.functionalAreaId}\`: ${entry.reason}`,
  );
  return linesOr([...lines, ...dropped], 'None.');
}

function parentWords(parent: string | undefined): string {
  return parent === undefined ? 'top level, no parent' : `parent: \`${parent}\``;
}

function folderWords(dir: string | undefined): string {
  return dir === undefined ? 'no folder yet' : `folder ${folderName(dir)}`;
}

function areaCell(areas: string[] | undefined): string {
  return areas === undefined ? '_not placed_' : areas.map((area) => `\`${area}\``).join(', ');
}

function renderAddProposal(entry: MapProposalAdd): string[] {
  return [
    `- **Add \`${entry.functionalArea}\`** — ${entry.name}, ${addWhere(entry)}`,
    `  - purpose: ${entry.purpose}`,
    ...(entry.features.length > 0 ? [`  - features: ${entry.features.join('; ')}`] : []),
    `  - ${levelOf(entry)}`,
    ...(entry.crossCutting ? ['  - cross-cutting'] : []),
    ...policyLabelLines(entry),
    `  - why: ${entry.reason}`,
  ];
}

function levelOf(entry: MapProposalAdd): string {
  return entry.parent === undefined ? 'top level, no parent' : `parent: \`${entry.parent}\``;
}

// The folder a new functional area governs, or that it has none: then it
// reads its parent's files (a top-level one, nothing until a folder names it).
function addWhere(entry: MapProposalAdd): string {
  if (entry.dir === undefined) {
    return entry.parent === undefined
      ? 'no folder of its own'
      : "no folder of its own (it reads its parent's files)";
  }
  return `governing ${folderName(entry.dir)}`;
}

function folderName(dir: string): string {
  return dir === '' || dir === '.' ? 'the repository root' : `\`${dir}/\``;
}

// The definition fields first, then — on the folder named, or the
// functional area's own — the folder's.
function renderAmendProposal(entry: MapProposalAmend): string[] {
  const changes = Object.entries(entry.changes)
    .filter(([field, value]) => value !== undefined && !isFolderField(field))
    .map(
      ([field, value]) => `${field} → ${Array.isArray(value) ? value.join('; ') : String(value)}`,
    );
  const head = changes.length > 0 ? changes.join(', ') : 'its folders';
  return [
    `- **Amend \`${entry.functionalArea}\`** — ${head}`,
    ...(entry.dir === undefined ? [] : [`  - folder: ${folderName(entry.dir)} points at it`]),
    ...policyLabelLines(entry.changes),
    `  - why: ${entry.reason}`,
  ];
}

function isFolderField(field: string): boolean {
  return (MAP_FOLDER_FIELDS as readonly string[]).includes(field);
}

function policyLabelLines(entry: {
  sensitivity?: string | undefined;
  rigor?: string | undefined;
  maturity?: string | undefined;
  contractSurface?: boolean | undefined;
  risk?: string | undefined;
  coversSubfolders?: boolean | undefined;
}): string[] {
  const labels = [
    entry.rigor === undefined ? null : `rigor ${entry.rigor} (a FLOOR)`,
    entry.sensitivity === undefined ? null : `sensitivity ${entry.sensitivity} (a FLOOR)`,
    entry.maturity === undefined ? null : `maturity ${entry.maturity}`,
    entry.contractSurface === undefined ? null : `contractSurface ${String(entry.contractSurface)}`,
    entry.risk === undefined ? null : `risk ${entry.risk}`,
    entry.coversSubfolders === undefined
      ? null
      : `coversSubfolders ${String(entry.coversSubfolders)}`,
  ].filter((label): label is string => label !== null);
  return labels.length === 0 ? [] : [`  - process labels: ${labels.join(', ')}`];
}

export function renderChangeList(
  changes: {
    name: string;
    change: string;
    citations: CitationView[];
    // The high-level design's interface a detailed design's change makes concrete
    // (design-levels-adoption 6.1); absent on a change that names none, and on a whole design's.
    realises?: string | undefined;
    databaseTarget?: import('@rogo/api-schemas').DatabaseTarget | undefined;
  }[],
): string {
  const lines: string[] = [];
  for (const change of changes) {
    const realises = change.realises === undefined ? '' : ` (realises ${change.realises})`;
    lines.push(
      `- **${change.name}**${realises} — ${change.change}`,
      ...(change.databaseTarget === undefined
        ? []
        : [
            change.databaseTarget.kind === 'prisma_model'
              ? `  - Database target: model \`${change.databaseTarget.model}\` in \`${change.databaseTarget.path}\`.`
              : `  - Database target: table \`${change.databaseTarget.schema}.${change.databaseTarget.table}\`.`,
          ]),
      ...change.citations.map((citation) => citationLine(citation)),
    );
  }
  return linesOr(lines, 'None.');
}

// The interfaces between the components (design-levels-adoption 5.1): one row each, its ends by
// key and name — `external` for something outside the change — and what it carries.
function renderInterfaces(
  payload: SubmitDesignInput,
  interfaces: readonly DesignInterface[],
): string {
  if (interfaces.length === 0) return 'None — no component talks to another or to the outside.';
  const names = new Map(
    payload.components.flatMap((component) =>
      component.key === undefined ? [] : [[component.key, component.name] as const],
    ),
  );
  const end = (key: string): string => {
    const name = names.get(key);
    return name === undefined ? key : `${key} ${name}`;
  };
  return table(
    ['Interface', 'From', 'To', 'Carries'],
    interfaces.map((entry) => [entry.id, end(entry.from), end(entry.to), entry.carries]),
  );
}

// Present-or-explicitly-absent (req §2): "none" is a claim with a reason
// attached, never a missing section.
//
// The assumptions Rogo adopted follow the design's own (#13): the same section,
// because the design proceeds on both, and the one a reviewer anchors to when
// an assumption is wrong. They come from the triage record, never the payload.
function renderAssumptions(
  payload: SubmitDesignInput,
  adopted: readonly AdoptedAssumption[],
): string {
  const own = designAssumptions(payload);
  if (adopted.length === 0) return own;
  return [own, ADOPTED_LEAD, adoptedAssumptionList(adopted)].join('\n\n');
}

const ADOPTED_LEAD =
  '**Adopted by Rogo.** The design triage asked the requester these questions and marked ' +
  'them non-blocking. Rogo adopted the assumption stated with each, and this design proceeds ' +
  'on it:';

function designAssumptions(payload: SubmitDesignInput): string {
  if (payload.assumptions.none) {
    return payload.assumptions.reason.length === 1
      ? `None — ${factsInline(payload.assumptions.reason)}`
      : `None.\n\n${facts(payload.assumptions.reason)}`;
  }
  return payload.assumptions.items
    .map((item) => {
      const instead =
        item.insteadOfAsking === undefined
          ? ''
          : `\n  - asked nobody: ${item.insteadOfAsking} (req §36)`;
      return `- ${item.assumption}${instead}`;
    })
    .join('\n');
}

// ── alternatives.md (full only) ────────────────────────────────────────────

function renderAlternatives(input: RenderDesignInput): string {
  const payload = input.payload;
  const parts = [header(input, 'Alternatives')];
  if (payload === undefined) {
    parts.push(section('Do nothing', NO_SUBMIT));
    return parts.join('\n\n');
  }
  const doNothing = payload.alternatives.filter((alternative) => alternative.isDoNothing);
  const others = payload.alternatives.filter((alternative) => !alternative.isDoNothing);
  parts.push(
    // Do-nothing first, deliberately: it is the baseline every other option
    // has to beat, and burying it is how it stops being considered.
    section(
      'Do nothing',
      linesOr(
        doNothing.map((alternative) => alternativeBlock(alternative)),
        'Not weighed.',
      ),
    ),
    section(
      'Alternatives considered',
      linesOr(
        others.map((alternative) => alternativeBlock(alternative)),
        'None weighed.',
      ),
    ),
  );
  return parts.join('\n\n');
}

function alternativeBlock(alternative: {
  id: string;
  title: string;
  approach: string[];
  tradeoffs: { pros: string[]; cons: string[] };
  whyRejected: string[];
}): string {
  const whyRejected =
    alternative.whyRejected.length === 1
      ? [`Why rejected: ${factsInline(alternative.whyRejected)}`]
      : ['Why rejected:', '', facts(alternative.whyRejected)];
  return [
    `**${alternative.id} — ${alternative.title}**`,
    '',
    facts(alternative.approach),
    '',
    ...alternative.tradeoffs.pros.map((pro) => `- pro: ${pro}`),
    ...alternative.tradeoffs.cons.map((con) => `- con: ${con}`),
    '',
    ...whyRejected,
    '',
  ].join('\n');
}

// ── decisions.md ───────────────────────────────────────────────────────────

function renderDecisions(input: RenderDesignInput): string {
  const decisions = input.payload?.decisions ?? input.decisions ?? [];
  const oneWay = decisions.filter((decision) => decision.reversibility === 'one_way');
  const twoWay = decisions.filter((decision) => decision.reversibility === 'two_way');
  return [
    header(input, 'Decisions'),
    // Grouped by reversibility because that is what changes the review
    // (req §31), not because it reads tidily.
    section(
      'One-way doors',
      linesOr(
        oneWay.map((decision) => decisionBlock(decision)),
        'None.',
      ),
    ),
    section(
      'Two-way doors',
      linesOr(
        twoWay.map((decision) => decisionBlock(decision)),
        'None.',
      ),
    ),
  ].join('\n\n');
}

function decisionBlock(decision: RecordDesignDecisionInput): string {
  const lines = [
    `**${decision.id} — ${decision.title}**`,
    '',
    `- context: ${decision.context}`,
    `- decision: ${decision.decision}`,
    `- consequences: ${decision.consequences}`,
  ];
  if (decision.supersedes !== undefined) {
    lines.push(`- supersedes: \`${decision.supersedes}\``);
  }
  for (const derived of decision.derivedRequirements) {
    lines.push(
      derived.statement.length === 1
        ? `- derived requirement **${derived.id}**: ${factsInline(derived.statement)} (${derived.rationale})`
        : [
            `- derived requirement **${derived.id}** (${derived.rationale})`,
            ...derived.statement.map((entry) => `  - ${entry}`),
          ].join('\n'),
    );
  }
  lines.push('');
  return lines.join('\n');
}

// ── risks.md ───────────────────────────────────────────────────────────────

function renderRisks(input: RenderDesignInput): string {
  const payload = input.payload;
  const parts = [header(input, 'Risks and analyses')];
  if (payload === undefined) {
    parts.push(section('Risk register', NO_SUBMIT));
    return parts.join('\n\n');
  }
  parts.push(
    section('Risk register', renderRiskRegister(payload)),
    section(
      'Threat model (STRIDE)',
      isHighLevel(payload) ? inDetail('Analyses') : renderStride(payload.analyses),
    ),
    section(
      'Failure matrix',
      isHighLevel(payload) ? inDetail('Analyses') : renderFailureMatrix(payload.analyses),
    ),
    section(
      'Capacity math',
      isHighLevel(payload) ? inDetail('Analyses') : renderCapacity(payload.analyses),
    ),
  );
  return parts.join('\n\n');
}

function renderRiskRegister(payload: SubmitDesignInput): string {
  if (payload.risks.length === 0) return 'None recorded.';
  return table(
    ['Id', 'Risk', 'Severity', 'Owner', 'Trigger', 'Disposition'],
    payload.risks.map((risk) => [
      risk.id,
      risk.risk,
      risk.severity,
      risk.owner,
      risk.trigger,
      risk.accepted ? 'accepted' : `mitigated — ${risk.mitigation ?? 'unstated'}`,
    ]),
  );
}

// Every red cell names one of exactly three resolutions (req §28); the
// renderer shows which, so "noted" cannot hide in a table.
function describeResolution(resolution: {
  kind: string;
  text?: string;
  riskId?: string;
  requirementId?: string;
}): string {
  switch (resolution.kind) {
    case 'mitigation': {
      return `mitigation — ${resolution.text ?? ''}`;
    }
    case 'accepted_risk': {
      return `accepted risk — ${resolution.riskId ?? ''}`;
    }
    default: {
      return `derived requirement — ${resolution.requirementId ?? ''}`;
    }
  }
}

// The analyses as both designs render them: a whole design's failure matrix a row per mode, each
// resolved and grounded; the detailed design's one row per dependency, its mode and resolution
// optional (design-levels-adoption 6.3).
interface FailureRowView {
  dependency: string;
  mode?: string | undefined;
  behavior: string;
  resolution?: Parameters<typeof describeResolution>[0] | undefined;
  citations?: readonly CitationView[] | undefined;
}

type AnalysesView =
  | (Omit<NonNullable<SubmitDesignInput['analyses']>, 'failureMatrix'> & {
      failureMatrix?: readonly FailureRowView[] | undefined;
    })
  | undefined;

function renderStride(analyses: AnalysesView): string {
  const rows = analyses?.strideRows ?? [];
  if (rows.length === 0) return 'Not demanded.';
  return table(
    ['Element', 'Threat', 'Scenario', 'Resolution'],
    rows.map((row) => [row.element, row.threat, row.scenario, describeResolution(row.resolution)]),
  );
}

// A column for the mode and one for the resolution only where a row gives one: a row per mode of a
// whole design renders as it always has, a detailed design's lighter rows without empty cells.
function renderFailureMatrix(analyses: AnalysesView): string {
  const rows = analyses?.failureMatrix ?? [];
  if (rows.length === 0) return 'Not demanded.';
  const modes = rows.some((row) => row.mode !== undefined);
  const resolved = rows.some((row) => row.resolution !== undefined);
  return table(
    ['Dependency', ...(modes ? ['Mode'] : []), 'Behaviour', ...(resolved ? ['Resolution'] : [])],
    rows.map((row) => [
      row.dependency,
      ...(modes ? [row.mode ?? '—'] : []),
      behaviourCell(row.behavior, row.citations ?? []),
      ...(resolved
        ? [row.resolution === undefined ? '—' : describeResolution(row.resolution)]
        : []),
    ]),
  );
}

// A grounded behaviour carries its citations in the same cell: a table row has
// no room for a nested list, and a citation shown elsewhere is not checked.
function behaviourCell(behavior: string, citations: readonly CitationView[]): string {
  if (citations.length === 0) return behavior;
  return `${behavior} (cites ${citations.map((citation) => citationAt(citation)).join(', ')})`;
}

function renderCapacity(analyses: AnalysesView): string {
  const lines = analyses?.capacityMath ?? [];
  if (lines.length === 0) return 'Not demanded.';
  return lines
    .map((line) => {
      const inputs = line.inputs.map(
        (input) =>
          `  - ${input.name} = ${input.value} (${citationAt({ ...input.source, line: undefined })} — ${input.source.justification})`,
      );
      const headroom = line.headroom === undefined ? [] : [`  - headroom: ${line.headroom}`];
      return [
        `- **${line.quantity}** — \`${line.formula}\` = ${line.result}`,
        ...inputs,
        ...headroom,
      ].join('\n');
    })
    .join('\n');
}

// The three analyses' bodies, for the detailed design's own document (it carries the analyses
// since the split, _plans/mvp-rework/07-design-split.md) — rendered as the risks document
// renders them, so the two never draw one analysis differently.
export function renderAnalysesSections(analyses: AnalysesView): {
  stride: string;
  failure: string;
  capacity: string;
} {
  return {
    stride: renderStride(analyses),
    failure: renderFailureMatrix(analyses),
    capacity: renderCapacity(analyses),
  };
}

// ── traceability.md (full only) ────────────────────────────────────────────

function renderTraceability(input: RenderDesignInput): string {
  const payload = input.payload;
  const parts = [header(input, 'Traceability')];
  if (payload === undefined) {
    parts.push(section('Coverage', NO_SUBMIT));
    return parts.join('\n\n');
  }
  parts.push(
    section('Coverage', renderCoverageTable(payload)),
    section('Not addressed', renderNotAddressed(payload)),
    section(
      'Verification',
      isHighLevel(payload) ? inDetail('Verification') : renderVerification(payload),
    ),
    section('Impact neighbors', renderCoChange(input.coChange)),
  );
  return parts.join('\n\n');
}

// 'unclaimed' is reachable only for a derived requirement the design
// registered and then forgot — the gate rejects that, so it shows up here as
// a state rather than as a silently blank cell.
function coverageLabel(satisfied: boolean, notAddressed: boolean, verified: boolean): string {
  if (satisfied) return 'satisfied';
  if (notAddressed) return 'not addressed';
  // Verified but satisfied by no component: the design has a strategy for
  // proving the requirement and no component that answers it. That is a hole,
  // and naming it is the point — it used to render as `unclaimed`, in a row
  // that only appeared if the id was already somewhere else.
  return verified ? 'verified only — no component satisfies it' : 'unclaimed';
}

// The R/D × component matrix, computed from the payload — the coverage state
// is derived, never claimed.
function renderCoverageTable(payload: SubmitDesignInput): string {
  const notAddressed = new Map(payload.notAddressed.map((entry) => [entry.id, entry.reason]));
  const verified = new Set((payload.verification ?? []).map((entry) => entry.requirementId));
  // Every id the payload mentions ANYWHERE. `verification` used to be left
  // out, and the omission was silent in the worst way: a requirement with a
  // verification strategy and no component satisfying it did not appear as an
  // uncovered row — it did not appear at all. The table read as complete
  // while a requirement traced to nothing, which is exactly the failure a
  // coverage table exists to make impossible.
  const ids = [
    ...new Set([
      ...payload.components.flatMap((component) => component.satisfies),
      ...payload.derivedRequirements.map((requirement) => requirement.id),
      ...notAddressed.keys(),
      ...verified,
    ]),
  ].toSorted((a, b) => a.localeCompare(b));
  if (ids.length === 0) return 'No requirements were traced.';
  return table(
    ['Requirement', 'Satisfied by', 'State'],
    ids.map((id) => {
      const components = payload.components
        .filter((component) => component.satisfies.includes(id))
        .map((component) => component.name);
      return [
        id,
        components.length > 0 ? components.join(', ') : '—',
        coverageLabel(components.length > 0, notAddressed.has(id), verified.has(id)),
      ];
    }),
  );
}

function renderNotAddressed(payload: SubmitDesignInput): string {
  if (payload.notAddressed.length === 0)
    return 'None — every requirement is answered by a component.';
  return linesOr(
    payload.notAddressed.map((entry) => `- **${entry.id}** — ${entry.reason}`),
    'None.',
  );
}

function renderVerification(payload: SubmitDesignInput): string {
  const verification = payload.verification ?? [];
  if (verification.length === 0) return 'None recorded.';
  return table(
    ['Requirement', 'Method', 'AC shape', 'Strategy'],
    verification.map((entry) => [entry.requirementId, entry.method, entry.shape, entry.strategy]),
  );
}

// Advisory (req §34). An untouched frequent partner is a question for the
// reviewer and the critic, never a gate denial.
function renderCoChange(report: CoChangeReport): string {
  const scanned = `_${String(report.commitsScanned)} commit(s) scanned._`;
  if (report.partners.length === 0) {
    return ['No historical co-change partners found.', '', scanned].join('\n');
  }
  return [
    table(
      ['Path', 'Co-changed in', 'Last commit'],
      report.partners.map((partner) => [
        `\`${partner.path}\``,
        `${String(partner.count)} commit(s)`,
        `\`${partner.lastSha}\``,
      ]),
    ),
    '',
    scanned,
  ].join('\n');
}

// ── open-questions.md (full only) ──────────────────────────────────────────

function renderOpenQuestions(input: RenderDesignInput): string {
  const payload = input.payload;
  return [
    header(input, 'Open questions'),
    section('Open questions', payload === undefined ? NO_SUBMIT : renderOpenQuestionList(payload)),
  ].join('\n\n');
}

// Rendered even when empty — absence is the success signal.
function renderOpenQuestionList(payload: SubmitDesignInput): string {
  if (payload.openQuestions.length === 0) return 'None — the design settled everything it raised.';
  return payload.openQuestions
    .map((question) => {
      const about =
        question.requirementId === undefined ? '' : ` · about ${question.requirementId}`;
      const blocking = question.blocking ? ' · **blocking**' : '';
      return `- ${question.question}\n  - owner: ${question.owner}${blocking}${about}`;
    })
    .join('\n');
}

// ── review-summary.md ──────────────────────────────────────────────────────

function renderReviewSummary(input: RenderDesignInput): string {
  const payload = input.payload;
  const parts = [
    header(input, 'Review summary'),
    section('Summary', payload === undefined ? NO_SUBMIT : facts(payload.approach.summary)),
    section('Coverage state', payload === undefined ? NO_SUBMIT : coverageState(payload)),
    section('Must read', factsOr(mustRead(payload), 'Nothing rendered.')),
    section('Audit trail', factsOr(auditTrail(payload), 'Nothing rendered.')),
    section('What changed', whatChanged(input)),
  ];
  // At depth full the critic re-renders this file after its pass (§3.4); the
  // placeholder is what tells a reader the pass has not run yet.
  if (payload?.depth === 'full') {
    parts.push(section('Critic findings', '_Pending._'));
  }
  return parts.join('\n\n');
}

function coverageState(payload: SubmitDesignInput): string {
  const claimed = new Set(payload.components.flatMap((component) => component.satisfies));
  return [
    `- ${String(claimed.size)} requirement(s) satisfied by a component`,
    `- ${String(payload.notAddressed.length)} deliberately not addressed`,
    `- ${String(payload.derivedRequirements.length)} derived by design decisions`,
    `- ${String(payload.openQuestions.filter((question) => question.blocking).length)} blocking open question(s)`,
  ].join('\n');
}

// What a reviewer must read to have an opinion, versus what is there so the
// reasoning can be audited later (req §22).
function mustRead(payload: SubmitDesignInput | undefined): string[] {
  const docs = ['`design.md` — the design itself'];
  if (payload?.depth === 'full')
    docs.push('`alternatives.md` — what else was weighed, and why not');
  docs.push('`risks.md` — what could go wrong and who owns it');
  return docs;
}

function auditTrail(payload: SubmitDesignInput | undefined): string[] {
  const docs = ['`decisions.md` — the ADRs this design proposes'];
  if (payload?.depth === 'full') {
    docs.push(
      '`traceability.md` — requirement × component coverage and verification',
      '`open-questions.md` — what is still unsettled',
    );
  }
  return docs;
}

function whatChanged(input: RenderDesignInput): string {
  if (input.revision === null) {
    return 'First submission on record — the workflow did not report a revision number.';
  }
  return input.revision <= 1
    ? 'Revision 1 — the first design submitted for this change request.'
    : `Revision ${String(input.revision)} — this design was resubmitted after review or citation findings.`;
}
