// Pure functions that turn a Claude Code run's final text into the
// AgentResult shape the gate cycle + executor expect. Branches on
// `output_shape` / `role` (data from the Activity row), never on the
// activityType string (P7-D3). Kept free of I/O so they unit-test trivially.

import {
  crFindingDecisionSchema,
  functionalAreaCheckSchema,
  renderSavedCompletion,
  scopeVerdictSchema,
} from '@rogo/api-schemas';
import { lineWindow } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import type {
  AgentArtifact,
  AgentContext,
  AgentResult,
  PhaseContext,
} from '../../../../agent-execution/core/domain/agent.js';
import { renderAreaMapSection } from '../../../../governance/core/code-map-driven-governance/brief.js';
import { describeVerdict } from '../../../../governance/core/code-map-driven-governance/containment.js';
import { renderDocumentsSection } from '../../../../governance/core/document-driven-governance/render.js';
import {
  type JsonReplyOptions,
  jsonFenceBodies,
  readJsonReply,
} from '../../../../shared/core/domain/model-reply.js';
import { activityTypeDefinition } from '../../../core/activities/activity-types.js';
import { crDocsDirRel } from '../../../core/deliverables/index.js';
import type {
  ActivityOutput,
  FileChange,
  ReviewEvidence,
} from '../../../core/domain/activity-output.js';
import { priorOutputTypeOf } from '../../../core/domain/prior-output.js';
import { reviewAndFixOf } from '../../../core/levels/levels.js';
import { renderFailedList } from '../../../core/review-protocol/failed-list.js';
import type { PromptBriefPanelSeat } from '../../../core/structured-contract/index.js';
import {
  contractPromptBrief,
  getStructuredContract,
  panelMembersSection,
} from '../../../core/structured-contract/index.js';
import { priorOutputSectionText } from './prior-output-prompt.js';

export interface ParsedOutput {
  status: AgentResult['status'];
  outputData: ActivityOutput;
  artifacts: AgentArtifact[];
  errorMessage?: string;
  // DEPRECATED PATH MARKER (claude-5-prompt-alignment Phase 4.3). Set by the
  // two branches that scrape a fenced ```json block out of the final assistant
  // message. Reported as a MARKER rather than logged here so this module stays
  // free of I/O — the caller logs it.
  legacyFence?: true;
}

// Document/plan producers emit the complete document as their final message;
// the executor writes the artifact to this path under the worktree, where the
// downstream reviewer's gatherer reads it from disk (P7-D6).
// Only called for output_shape 'document'. release_planner is a structured
// contract (`release_plan@1`) and never reaches here — its plan.yaml is
// rendered from the payload by code. The phase_planner, the last prose
// planner, is a system activity since pipeline-efficiency #3 and never
// reaches here either (`infrastructure/agents/system/phase-plan.ts` renders
// phase-plan.md); the 'planner' case keeps a prose planner writing where the
// phase_plan_doc directive reads.
// The phase's steps, verbatim from `plan.yaml`, beside "Files in scope" —
// the user message, never the system prompt (`plan-phases-and-steps.md`
// recommendation 6): these are facts about THIS phase, and the prompt
// resolver's phase placeholders are deliberately empty. Rendered as the
// checklist the developer is asked to work and settle, in the file's order,
// with each step's own doneMeans so "done" has a stated meaning.
function renderPhaseSteps(steps: PhaseContext['steps']): string {
  if (steps.length === 0) return '';
  const lines = steps.map((step) => {
    const state = step.status === 'pending' ? '' : ` [${step.status}]`;
    const parts = [`- ${step.id} — ${step.title}${state}`];
    for (const does of step.does) parts.push(`    ${does}`);
    if (step.files.length > 0) parts.push(`    files: ${step.files.join(', ')}`);
    for (const done of step.doneMeans) parts.push(`    done means: ${done}`);
    // Specs only local verification runs (developer-loop-speed-and-judge-convergence 5.3): the
    // developer writes them and never runs them.
    if (step.verifiedBy !== undefined && step.verifiedBy.specs.length > 0) {
      parts.push(
        `    verified by (local verification runs these after you deliver; write them, do not run them): ${step.verifiedBy.specs.join(', ')}`,
      );
    }
    // The requirements its specs show, where no detailed design ran (design-levels-adoption 9.3).
    if (step.verifies !== undefined && step.verifies.length > 0) {
      parts.push(`    its specs show: ${step.verifies.join(', ')}`);
    }
    return parts.join('\n');
  });
  return `\nSteps (work them in this order, and give each one's final status in submit_file_changes \`steps\`):\n${lines.join('\n')}\n`;
}

function docFilename(role: string): string {
  switch (role) {
    case 'designer': {
      // Kept in step with the `design_doc` directive: a prose designer must
      // write where the gatherer reads. The structured path never reaches
      // here — its renderers own the paths.
      return 'design/design.md';
    }
    case 'planner': {
      return 'phase-plan.md';
    }
    default: {
      return `${role}.md`;
    }
  }
}

// crDocsDir is always under worktreePath — express it relative so the
// artifact's relativePath lands where the gatherer reads (P7-D6).
function crDocsRelative(context: AgentContext): string {
  const rel = context.crDocsDir.slice(context.worktreePath.length);
  return rel.replace(/^[/\\]+/, '');
}

function docArtifact(context: AgentContext, filename: string, content: string): AgentArtifact {
  return {
    relativePath: `${crDocsRelative(context)}/${filename}`,
    content,
    artifactType: context.activityOutputShape,
  };
}

function tryParse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    // silent-catch-ok: parse probe — undefined means the block is not JSON
    return undefined;
  }
}

// The developer's file changes: the first ```json fence holding `fileChanges`, or one whose body is
// the bare array.
const FILE_CHANGES_BLOCK: JsonReplyOptions = {
  mode: 'keyed_block',
  key: 'fileChanges',
  orBareArray: true,
};

interface ReviewOutput {
  decision: 'approved' | 'rejected';
  comments: string;
  issues: unknown[];
  evidence: ReviewEvidence[];
}

// G3 — pull the optional `evidence` array off a review block, keeping only
// well-formed `{file, claim, line?}` entries so the density metric is honest.
function parseEvidence(raw: unknown): ReviewEvidence[] {
  if (!Array.isArray(raw)) return [];
  const out: ReviewEvidence[] = [];
  for (const item of raw) {
    if (item !== null && typeof item === 'object') {
      const e = item as Record<string, unknown>;
      if (typeof e['file'] === 'string' && typeof e['claim'] === 'string') {
        out.push({
          file: e['file'],
          claim: e['claim'],
          ...(typeof e['line'] === 'number' && { line: e['line'] }),
        });
      }
    }
  }
  return out;
}

// A review block is the whole object {decision, comments, issues, evidence?}.
function parseReviewBlock(text: string): ReviewOutput | null {
  for (const body of jsonFenceBodies(text)) {
    const parsed = tryParse(body) as Partial<ReviewOutput> | undefined;
    if (parsed?.decision === 'approved' || parsed?.decision === 'rejected') {
      return {
        decision: parsed.decision,
        comments: typeof parsed.comments === 'string' ? parsed.comments : '',
        issues: Array.isArray(parsed.issues) ? parsed.issues : [],
        evidence: parseEvidence((parsed as Record<string, unknown>)['evidence']),
      };
    }
  }
  return null;
}

function reviewOutput(review: ReviewOutput): ParsedOutput {
  return {
    status: 'success',
    outputData: {
      shape: 'review_decision',
      summary: review.comments ? firstLines(review.comments) : review.decision,
      decision: review.decision,
      comments: review.comments,
      issues: review.issues,
      evidence: review.evidence,
    },
    artifacts: [],
  };
}

function parseReview(text: string): ParsedOutput {
  const review = parseReviewBlock(text);
  if (review) return reviewOutput(review);
  // No parseable block — fail SAFE: only approve when the text clearly says so,
  // otherwise reject with the raw text so a human sees it (P7-D7). Never a
  // silent pass.
  const approved = /\bapproved\b/i.test(text) && !/\brejected\b/i.test(text);
  return reviewOutput({
    decision: approved ? 'approved' : 'rejected',
    comments: text.trim(),
    issues: [],
    evidence: [],
  });
}

function parseDeveloper(text: string): ParsedOutput {
  const read = readJsonReply(text, z.unknown(), FILE_CHANGES_BLOCK);
  const fileChanges = read.ok ? (read.value as FileChange[] | null) : null;
  if (!fileChanges || fileChanges.length === 0) {
    return {
      status: 'failed',
      outputData: {
        shape: 'raw',
        summary: 'developer produced no fileChanges summary',
        rawOutput: text,
        error: 'No fileChanges summary found in output',
      },
      artifacts: [],
      errorMessage: 'developer produced no fileChanges summary',
    };
  }
  return {
    status: 'success',
    outputData: { shape: 'code_change', summary: firstLines(text), fileChanges },
    artifacts: [], // Claude already wrote the source via its tools.
  };
}

function parseDocument(context: AgentContext, text: string, filename: string): ParsedOutput {
  return {
    status: 'success',
    outputData: {
      shape: 'document',
      documentPath: `${crDocsRelative(context)}/${filename}`,
      summary: firstLines(text),
    },
    artifacts: [docArtifact(context, filename, text)],
  };
}

// ── DEPRECATED: the fenced-block path ────────────────────────────────────
//
// `review_decision` and `code_change` are scraped out of a ```json block in
// the final assistant message. Both are superseded by submit tools —
// `cr_review@1` and `developer@1` (Phase 4.1/4.2) — and **no LIVE activity
// reaches them any more**: the only definitions still declaring these shapes
// are the dead levels in `activities/dead-levels/definitions.ts`, which have
// no caller by construction.
//
// They stay for one release as a fallback, marked `legacyFence` so a run that
// takes one is visible in the logs rather than silently succeeding on the old
// path. When `agent.output.legacy_fence` has not fired for a release, delete
// `parseReview`, `parseDeveloper`, `FILE_CHANGES_BLOCK` and `tryParse` (and
// `readJsonReply`'s `keyed_block` mode and `jsonFenceBodies` with them) with
// the dead levels that keep them reachable.
//
// A fenced block cannot be rejected with a machine-readable reason and
// retried; a submit tool call can, which is the whole point of the move.
export function parseByRole(context: AgentContext, finalText: string): ParsedOutput {
  switch (context.activityOutputShape) {
    case 'review_decision': {
      return { ...parseReview(finalText), legacyFence: true };
    }
    case 'code_change': {
      return { ...parseDeveloper(finalText), legacyFence: true };
    }
    case 'document': {
      return parseDocument(context, finalText, docFilename(context.activityRole));
    }
    default: {
      return {
        status: 'success',
        outputData: { shape: 'raw', summary: firstLines(finalText), rawOutput: finalText },
        artifacts: [],
      };
    }
  }
}

// Builds the initial user message: embeds the canonical CR docs, the phase
// block, and any accumulated review comments. Source files are referenced by
// path only — the agent reads them on demand via its Read tool (agent-system
// §8). Sections are `---`-separated.
// Zero or one rendered repository-documents section, as a spreadable list so
// the message builder stays flat.
function documentsSections(context: AgentContext): PromptSection[] {
  if (context.documents === null) return [];
  const section = renderDocumentsSection(
    context.documents,
    context.activityType,
    context.activityRole,
  );
  return section === null ? [] : [{ name: 'documents', text: section }];
}

// Zero or one section naming the ids this activity's submit must quote — the
// design reviewer's anchors and must-answer questions (pipeline-efficiency
// #1), and who else reviews this round (design-review-convergence 6.1, every
// gate with more than one validator in 8.6).
// Rendered by its contract from the prior outputs, by the same derivation its
// gate checks against, so the list and the gate cannot disagree, and from what
// the step told the run (`stepParameters`) and its panel seat.
function submitIdsSections(context: AgentContext): PromptSection[] {
  const brief = contractPromptBrief(context.structuredContract, context.priorOutputs, {
    ...(context.reviewAndDoProducer && { reviewAndDoProducer: context.reviewAndDoProducer }),
    activityType: context.activityType,
    stepKey: context.stepKey,
    ...(context.definition !== undefined && { definition: context.definition }),
    stepParameters: context.stepParameters,
    // Where the run stands: a phase or the change request, a first run or a revise.
    phaseId: context.phase?.phaseId ?? null,
    revise: context.failedList !== undefined,
    ...briefPanelSeat(context),
    ...(context.requiredVerification !== undefined && {
      requiredVerification: context.requiredVerification,
    }),
  });
  return brief === null ? [] : [{ name: 'submit_ids', text: brief }];
}

// The panel seat the brief is told: a member's key, or the consolidator's
// members' keys. Nothing for a single agent's run.
function briefPanelSeat(context: AgentContext): { panel?: PromptBriefPanelSeat } {
  const panel = context.panel;
  if (panel === undefined) return {};
  if (panel.role === 'member') return { panel: { role: 'member', key: panel.key } };
  return {
    panel: { role: 'consolidator', memberKeys: panel.members.map((member) => member.key) },
  };
}

// Zero or one section: the note_downs the reviewers of the level above passed down to this run's
// level (design-levels-adoption 8.1), prebuilt by the gatherer.
function passedDownSections(context: AgentContext): PromptSection[] {
  return context.passedDown === undefined
    ? []
    : [{ name: 'passed_down', text: context.passedDown }];
}

// Zero or one section: a panel consolidator's members' outputs
// (_plans/review-panels.md 3.4), rendered by its contract's consolidate mode —
// what the consolidator merges and its disposition names. Any other run has
// none, so its message is what it always was — a consolidator revising alone
// (no members, _plans/design-panel.md row 11) included.
function panelMembersSections(context: AgentContext): PromptSection[] {
  const panel = context.panel;
  if (panel?.role !== 'consolidator' || panel.members.length === 0) return [];
  const contract =
    context.structuredContract === null ? null : getStructuredContract(context.structuredContract);
  if (contract?.consolidate === undefined) {
    throw new Error(
      `${context.activityType} runs a consolidator but its contract declares no consolidate mode`,
    );
  }
  // With the verdicts on its members' disagreed claims, had before this run (verified-review-cycle
  // 9.2, the executor's `withDisagreedClaimVerdicts`).
  return [
    {
      name: 'panel_members',
      text: panelMembersSection(contract.consolidate, panel.members, panel.disagreedClaimVerdicts),
    },
  ];
}

// Zero or one redo section: what the person who redid this step asked for
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a).
function redoInstructionsSections(context: AgentContext): PromptSection[] {
  const redo = context.redoInstructions;
  if (redo === undefined) return [];
  return [
    { name: 'redo_instructions', text: `## Redo instructions from ${redo.from}\n\n${redo.text}` },
  ];
}

// Zero or one failed-list section (obligation-list-review-and-scoped-revision 2.2): what the round
// before this revise turn failed on — each entry's reason and what would make it hold.
function failedListSections(context: AgentContext): PromptSection[] {
  const entries = context.failedList;
  if (entries === undefined || entries.length === 0) return [];
  const adapter =
    context.structuredContract === null
      ? undefined
      : getStructuredContract(context.structuredContract).reviewProtocol;
  const direction = adapter?.side === 'doer' ? adapter.reviseDirection : undefined;
  return [{ name: 'failed_list', text: renderFailedList(entries, direction) }];
}

// Zero or one section (obligation-list-review-and-scoped-revision 3.1): a doer's previous work on
// a revise — what it fixes on top of, and how it submits the edits.
function findingAnswerSections(context: AgentContext): PromptSection[] {
  const answers = crFindingDecisionSchema
    .array()
    .safeParse(context.stepParameters['findingAnswers']).data;
  if (!answers?.length) return [];
  return [
    {
      name: 'finding_answers',
      text: [
        '## Decisions on individual findings (not gate approval)',
        ...answers.map((answer) => JSON.stringify(answer)),
      ].join('\n'),
    },
  ];
}

function reviseBriefSections(context: AgentContext): PromptSection[] {
  return context.reviseBrief === undefined
    ? []
    : [{ name: 'revise_brief', text: context.reviseBrief }];
}

// Zero or one section: the change request's functional area list (15-functional-domain-gates).
function functionalAreaListSections(context: AgentContext): PromptSection[] {
  return context.functionalAreaList === undefined
    ? []
    : [{ name: 'functional_area_list', text: context.functionalAreaList }];
}

// Zero or one code-map section (architect-grooms-the-code-map Phase 1).
function areaMapSections(context: AgentContext): PromptSection[] {
  if (context.areaMap === undefined) return [];
  const section = renderAreaMapSection(context.areaMap);
  return section === null ? [] : [{ name: 'area_map', text: section }];
}

// Zero or one section of what the person answered anywhere in the change request (B-23): settled,
// never asked again.
function personAnswersSections(context: AgentContext): PromptSection[] {
  const text = context.personAnswers ?? '';
  return text === '' ? [] : [{ name: 'person_answers', text }];
}

/**
 * One block of the user message, named after the `contextRequirement` that put
 * it there.
 *
 * The names exist so the prompt can be weighed a piece at a time. "This
 * activity carries 40 KB, and 38 of them are `prior_output`" is an answer you
 * can act on; "this activity carries 40 KB" is not
 * (cr-test-pipeline-latency Phase 2).
 */
export interface PromptSection {
  name: string;
  text: string;
}

// What `userMessageSections` is joined with. Exported so a byte count taken
// over the sections can add the separators back and land on the real total.
export const SECTION_SEPARATOR = '\n\n---\n\n';

// The size one section may reach before the run logs a warning
// (review-gate-robustness 3b). A single section past this is the shape of
// prod CR-1's plan review: 288 KB of prior outputs in a 310 KB prompt, and a
// reviewer model that ran out its 30 minutes twice without submitting.
export const PROMPT_SECTION_BUDGET_BYTES = 64 * 1024;

export function buildUserMessage(context: AgentContext): string {
  return userMessageSections(context)
    .map((s) => s.text)
    .join(SECTION_SEPARATOR);
}

/**
 * The user message, still in pieces. `buildUserMessage` is exactly this joined
 * with `SECTION_SEPARATOR`, so anything measured here is measured on what was
 * actually sent — not on a reconstruction that can drift from it.
 */
function savedCompletionSections(context: AgentContext): PromptSection[] {
  if (!context.savedCompletion?.length) return [];
  const saved = context.savedCompletion
    .map((entry) => {
      const options = activityTypeDefinition(context.activityType)?.completionPresentation;
      const text = renderSavedCompletion(
        entry.view,
        options === undefined
          ? undefined
          : {
              presentation: options,
              detailReference:
                entry.recordId === undefined
                  ? 'Named saved record unavailable: no immutable record id supplied.'
                  : `cr_record(part: "record", id: ${JSON.stringify(entry.recordId)}) (paged)`,
            },
      );
      return `### ${entry.label}\n\n${text}`;
    })
    .join('\n\n');
  return [
    {
      name: 'saved_completion',
      text: `## Saved completion\n\nThese are stored facts for the named transitions. Review the delivery independently; the submit gate also applies its prepared mandatory completion conditions. Diagnostic paths grant no editing authority.\n\n${saved}`,
    },
  ];
}

// Only declared consumers get this index. It is built from the run's already validated exact
// sources; no recency lookup, database read, export parsing or duplicated part adapter.
function sourceIndexSections(context: AgentContext): PromptSection[] {
  if (activityTypeDefinition(context.activityType)?.promptSourceIndex !== true) return [];
  const upstream = context.upstreamRead;
  const sources = new Map<string, string>();
  const types = new Set<string>();
  for (const [type, delivery] of upstream?.deliveries ?? []) {
    types.add(type);
    sources.set(delivery.recordId, type);
  }
  for (const id of upstream?.deliveriesById?.keys() ?? [])
    if (!sources.has(id)) sources.set(id, 'transitive accepted source');
  for (const group of [upstream?.acceptedPhases, upstream?.aggregate]) {
    if (group === undefined) continue;
    types.add(group.producer);
    for (const delivery of group.phases)
      sources.set(delivery.recordId, `${group.producer} (${delivery.phaseId})`);
    if (group.fix !== null) sources.set(group.fix.recordId, `${group.producer} (change request)`);
  }
  const missing = Object.keys(context.priorOutputs).filter(
    (key) => !types.has(priorOutputTypeOf(key)),
  );
  if (missing.length > 0)
    throw new Error(
      `Required prompt source identities unavailable: ${missing.join(', ')}. Supply the run's accepted record references before starting Developer.`,
    );
  if (sources.size === 0) return [];
  const rows = [...sources].map(
    ([id, type]) =>
      `- ${type}: cr_record(part: "record", id: ${JSON.stringify(id)}) (immutable original, paged)`,
  );
  return [
    {
      name: 'source_index',
      text: [
        '## Accepted sources (omitted fields remain in these records)',
        'Before editing, read the relevant design constraints, requirement/spec links and cross-phase dependencies. Use cr_record parts design and detailed_design for their accepted parts, and plan for effective amended phases/steps (id P1 or P1.S2). A skipped level is absent, never replaced by a newer delivery. Use phase_steps for current progress; documents for retained paths. record, delivery and verdict retain the immutable original; plan applies this run’s accepted amendments. Page reads until the needed detail is found; an omitted field is not an absent source value.',
        ...rows,
      ].join('\n\n'),
    },
  ];
}

function reviewObservations(context: AgentContext): PromptSection[] {
  const notes = context.reviewHandoff;
  if (!notes?.length) return [];
  const work = reviewAndFixOf(context.reviewAndDoProducer)?.revisedWork ?? 'work';
  return [
    {
      name: 'review_comments',
      text: [
        '## Prior review observations',
        `Use these as leads. Verify the revised ${work} independently.`,
        ...notes,
      ].join('\n'),
    },
  ];
}

function experimentSections(context: AgentContext): PromptSection[] {
  return context.reviewExperiment &&
    reviewAndFixOf(context.reviewAndDoProducer)?.independentEvidence === true
    ? [{ name: 'review_experiment', text: context.reviewExperiment }]
    : [];
}

export function userMessageSections(context: AgentContext): PromptSection[] {
  const sections: PromptSection[] = [];
  const f = context.files;

  // Reference the relevant docs by path — Claude Code indexes and reads them
  // from the worktree itself, so we never inline contents into the prompt.
  const crDir = crDocsDirRel(context.changeRequestNumber, context.changeRequestSlug);
  const docRefs: string[] = [];
  if (f.requirements) docRefs.push(`${crDir}/requirements.md`);
  if (f.design) docRefs.push(`${crDir}/design/design.md`);
  if (f.plan) docRefs.push(`${crDir}/plan.yaml`);
  if (f.phasePlan) docRefs.push(`${crDir}/phase-plan.md`);
  // Stage output sets (assessment/*.md, design/*.md) — already root-relative.
  docRefs.push(...(f.assessmentDocs ?? []), ...(f.designDocs ?? []));
  if (docRefs.length > 0) {
    sections.push({
      name: 'cr_docs',
      text: `## Change-request documents\n\nRead these as needed — through \`cr_record\` (part \`documents\`, \`id\` the path) where your tools include it, else from the worktree:\n${docRefs
        .map((p) => `- \`${p}\``)
        .join('\n')}`,
    });
  }

  // The repo's authored `_rogo` documents delivered to this activity
  // (doc-catalog Phase 3) — the shared renderer, so headless and interactive
  // prompts show identical blocks. Replaces the old hardcoded `_rogo/docs/`
  // sentence: what a repo says about itself now arrives routed and graded,
  // not as a folder name to go fishing in.
  sections.push(...documentsSections(context));

  // Read scope (code-map plan Phase 6): the code map's file set for this CR,
  // paths only. Says outright that it is a starting point and not a boundary —
  // an agent that believes it may not read elsewhere will stop short of
  // understanding the change, which is a quieter failure than reading too much.
  if (f.readScope !== undefined && f.readScope.length > 0) {
    const scopeLines = f.readScope.map((p) => `- \`${p}\``).join('\n');
    sections.push({
      name: 'read_scope',
      text:
        `## Read scope\n\nThe code map scopes this change request to these files. Start here — ` +
        `this is a starting point, NOT a boundary: read anything else you need, and say so if ` +
        `the scope looks wrong.\n${scopeLines}`,
    });
  }

  // The whole code map (architect-grooms-the-code-map Phase 1): every
  // declared area and the folder it governs, for the activity that decides
  // where new code lives. Rendered by the shared brief renderer, so the
  // hosted session's seed and a VS Code producer's `instructions.md` carry
  // the identical list.
  sections.push(...areaMapSections(context), ...functionalAreaListSections(context));

  // Prebuilt per-activity history section (gatherer/CrHistoryBuilder) — the
  // on-disk step trail's reference, or inside a gate the round-by-round
  // digests of it (never a session's turns).
  if (context.history) sections.push({ name: 'history', text: context.history });
  sections.push(...personAnswersSections(context));

  if (context.phase) {
    const p = context.phase;
    const filesLine = p.files.length > 0 ? `Files in scope: ${p.files.join(', ')}\n` : '';
    const createsLine = createsFunctionalAreasLine(p.createsFunctionalAreas);
    sections.push({
      name: 'phase',
      text:
        `## Phase Information\n\n` +
        `Phase ${String(p.phaseNumber)} of ${String(p.totalPhases)}\n` +
        `${p.description}\n${filesLine}${createsLine}${renderPhaseSteps(p.steps)}\n` +
        `Read the in-scope files yourself from the worktree before changing them.`,
    });
  }
  // Retrieved precedent (req §24). Summaries inline so relevance is visible
  // without N speculative reads; the decision itself stays a path.
  if (context.decisionMemory.length > 0) {
    sections.push({
      name: 'decision_memory',
      text: `## Decisions already made (read before deciding otherwise)\n\n${context.decisionMemory
        .map((hit) => `- \`${hit.path}\` — ${hit.summary}`)
        .join('\n')}`,
    });
  }

  // Prior activity outputs (design-stage machinery §3.2). Unlike docs these
  // are INLINED: they are structured inputs this activity must obey (triage
  // obligations, review comments), not background reading it may skip — in
  // the fields this activity works from, compact (`prior-output-prompt.ts`).
  const priorOutputs = priorOutputSectionText(
    context.activityType,
    context.priorOutputs,
    context.reviewAndDoProducer,
  );
  sections.push(...reviewObservations(context));
  if (priorOutputs !== null) sections.push({ name: 'prior_output', text: priorOutputs });

  // What the reviewers of the level above passed down to this one (design-levels-adoption 8.1),
  // and a consolidator's members' outputs: beside the prior outputs, like them inputs this run
  // works from, inlined whole.
  sections.push(
    ...experimentSections(context),
    ...sourceIndexSections(context),
    ...savedCompletionSections(context),
    ...passedDownSections(context),
    ...panelMembersSections(context),
  );

  // The scope verdict, as EVIDENCE (code-map plan 8.1 / R5.6). Rendered as a
  // sentence rather than left in the prior-output JSON above, because the raw
  // record is a wall of per-file entries and the thing a reviewer needs is one
  // line. It is deliberately not framed as a finding: an out-of-area change is
  // often correct — a shared type, a caller, a test — and which it is here is
  // the reviewer's call, not the map's.
  const scopeEvidence = scopeEvidenceSection(context.priorOutputs);
  if (scopeEvidence !== null) sections.push({ name: 'scope_evidence', text: scopeEvidence });

  // The submit ids after the prior outputs they are derived from; a redo's
  // instructions (stage 4, 9a) beside the review comments: both are what a
  // person asked of this turn. Then the cycle brief (design-review-convergence 8.7), the run's
  // memory of the rounds before it.
  sections.push(
    ...submitIdsSections(context),
    ...redoInstructionsSections(context),
    ...findingAnswerSections(context),
    ...cycleBriefSections(context),
    ...settledUpstreamSections(context),
    // What the last round failed on, before the comments it came with — and on a revise, the
    // previous work it is fixed on top of, right after it.
    ...failedListSections(context),
    ...reviseBriefSections(context),
  );

  const reviewComments = currentReviewComments(context);
  if (reviewComments.length > 0) {
    sections.push({
      name: 'review_comments',
      text: `## Review Comments (address every one)\n\n${reviewComments.join('\n')}`,
    });
  }
  return sections;
}

// Zero, one or two sections: the cycle brief, prebuilt by the gatherer, and a reviewer's
// checkpoint brief beside it (verified-review-cycle 5.5) — its own section, with its own bound.
function cycleBriefSections(context: AgentContext): PromptSection[] {
  const brief = context.cycleBrief;
  if (brief === undefined) return [];
  return [
    { name: 'cycle_brief', text: brief.text },
    ...(brief.checkpoint === undefined
      ? []
      : [{ name: 'checkpoint_review', text: brief.checkpoint }]),
  ];
}

// The items the upstream gates settled (verified-review-cycle 7.1): a section of its own.
function settledUpstreamSections(context: AgentContext): PromptSection[] {
  return context.settledUpstream === undefined
    ? []
    : [{ name: 'settled_upstream', text: context.settledUpstream }];
}

// The gate tags every accumulated comment `[cycle <n>][<validator>] …`. When
// the gate history already carries the rounds before `reviewCommentsFromCycle`,
// only the newer lines stay here, verbatim — they are the ask, and the older
// ones would be shown twice (_plans/gate-cycle-history.md).
const COMMENT_CYCLE = /^\[cycle (\d{1,6})\]/;

function currentReviewComments(context: AgentContext): string[] {
  if (
    context.stepParameters['findingProtocol'] === 2 &&
    (context.failedList?.length || context.cycleBrief?.checkpoint !== undefined)
  )
    return [];
  const from = context.reviewCommentsFromCycle;
  const current =
    from === undefined || from === null
      ? context.reviewComments
      : context.reviewComments.filter((line) => {
          const cycle = COMMENT_CYCLE.exec(line)?.[1];
          return cycle === undefined || Number.parseInt(cycle, 10) >= from;
        });
  return notInCycleBrief(context, current);
}

// The cycle brief replaces the flat list (design-review-convergence 8.7): a line of a reviewer
// whose verdicts it carries is in the brief and the failed list already. A line it does not
// carry — another reviewer's, a person's, an untagged one — stays.
const COMMENT_VALIDATOR = /^\[cycle \d{1,6}\]\[([^\]]+)\]/;

function notInCycleBrief(context: AgentContext, lines: string[]): string[] {
  const carries = context.cycleBrief?.carries;
  if (carries === undefined || carries.length === 0) return lines;
  const carried = new Set(carries);
  return lines.filter((line) => {
    const validator = COMMENT_VALIDATOR.exec(line)?.[1];
    return validator === undefined || !carried.has(validator);
  });
}

// The commit activity's recorded verdict, reached through the prior-output
// channel. Returns null when this activity did not ask for the commit output,
// or the commit predates the check.
function scopeEvidenceSection(
  priorOutputs: Record<string, Record<string, unknown>>,
): string | null {
  const scope = scopeVerdictLines(priorOutputs);
  const areas = functionalAreaEvidenceLines(priorOutputs);
  if (scope === null && areas === null) return null;
  return [scope, areas].filter((part): part is string => part !== null).join('\n\n');
}

// The last phase commit's functional area check (15-functional-domain-gates): its before-PR
// findings, which the final review refuses an approval over.
function functionalAreaEvidenceLines(
  priorOutputs: Record<string, Record<string, unknown>>,
): string | null {
  const parsed = functionalAreaCheckSchema.safeParse(
    priorOutputs['phase_committer']?.['functionalAreaCheck'],
  );
  if (!parsed.success) return null;
  const findings = parsed.data.beforePr;
  return [
    '## Functional areas (refused if approved)',
    '',
    findings.length === 0
      ? "None: every changed code file lands in the change request's functional area list, every new functional area is in the code map, and the map lints no worse."
      : 'The change the PR would carry fails these. An approval is refused while any stands — reject, with an issue for each:',
    ...findings.map((finding) => `- \`${finding.rule}\`: ${finding.message}`),
  ].join('\n');
}

function scopeVerdictLines(priorOutputs: Record<string, Record<string, unknown>>): string | null {
  const verdict = priorOutputs['phase_committer']?.['scopeVerdict'];
  if (verdict === null || typeof verdict !== 'object') return null;
  const parsed = scopeVerdictSchema.safeParse(verdict);
  if (!parsed.success) return null;

  const lines = [
    '## Scope of this change (evidence, not a finding)',
    '',
    describeVerdict(parsed.data),
  ];
  if (parsed.data.kind === 'checked' && parsed.data.outOfScope > 0) {
    lines.push(
      '',
      'Files outside the areas this change request named:',
      ...parsed.data.files
        .filter((file) => file.status === 'out-of-scope')
        // Every functional area the file belongs to (functional-area-hierarchy
        // 2.2); a verdict recorded before `areas` existed names one.
        .map(
          (file) =>
            `- \`${file.path}\` (${file.areas !== undefined && file.areas.length > 0 ? file.areas.join(', ') : file.area})`,
        ),
      '',
      'Changing code outside a named area is frequently correct — a shared type, a caller, a test.',
      'Judge whether it is correct HERE. This is a fact about the diff, not a verdict.',
    );
  }
  return lines.join('\n');
}

function firstLines(text: string, n = 3): string {
  return lineWindow(text, 1, n).join('\n').trim();
}

// The functional areas a phase creates (15-functional-domain-gates): the coder writes each into the
// code map with `write_functional_area`, in this phase. Empty when it creates none.
function createsFunctionalAreasLine(creates: readonly string[] | undefined): string {
  if (creates === undefined || creates.length === 0) return '';
  return `Functional areas this phase creates (write each with write_functional_area): ${creates.join(', ')}\n`;
}
