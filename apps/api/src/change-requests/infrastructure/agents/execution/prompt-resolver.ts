// Reads system-prompt markdown for an activity. Resolution order:
//   1. `{worktreePath}/{promptTemplatePath}` — per-CR override
//   2. `{PROMPT_ROOT}/{basename(promptTemplatePath)}` — global fallback
// Interpolates `{crNumber}`, `{crTitle}`, `{repositoryName}` and the four
// phase placeholders (empty when phase is absent in Phase 4).
//
// No cache in Phase 4 (P4-D17) — Null doesn't call this in the hot path,
// and caching complicates the override semantics.

/* eslint-disable security/detect-non-literal-fs-filename */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { headings, splitLines } from '@rogo/api-schemas/primitives';
import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import { getLogger } from '../../../../logger.js';
import { shortDigest } from '../../../../shared/core/domain/content-digest.js';
import {
  activityLeadBlocks,
  activityPromptBlocks,
} from '../../../core/activities/activity-types.js';
import { testSelectionText } from '../../../core/domain/test-selection.js';
import { getActivityCatalog } from '../../../core/ports/ActivityCatalog.port.js';
import type { IPromptResolver, PromptResolution } from '../../../core/ports/PromptResolver.port.js';
import { getStructuredContract, toolWireName } from '../../../core/structured-contract/index.js';

// The shared section every documents-declaring activity gets (doc-catalog
// Phase 4): what the severity groups mean and what a conformance row is.
// Conditional on the CONTEXT (a delivered document profile), not on the
// activity — which is why it is not a `promptBlocks` entry. An activity that
// files no `documentConformance` rows (the profile's `rowsOwed: false`, from
// its contract's `answersObligations`) gets the variant that asks for
// none (pipeline-efficiency #12c). The two share every other line; an edit to
// one belongs in both.
const REPOSITORY_DOCUMENTS_SECTION = '_repository-documents.md';
const REPOSITORY_DOCUMENTS_NO_ROWS_SECTION = '_repository-documents-no-rows.md';

// Where the shared block library lives, relative to the prompt root.
const BLOCKS_DIR = '_blocks';

// The lead block a review panel's consolidator read first (_plans/review-panels.md
// 3.4): what consolidating findings is and the disposition it owes. A consolidator's
// lead block is its contract's (`ConsolidateMode.leadBlock`, _plans/design-panel.md
// row 6); this one is the review stand-in's, kept for the dormant review machinery's
// pins. Conditional on the RUN (`context.panel`), not on the activity — the same step
// runs as a single agent, a member or a consolidator — which is why it is no
// `leadBlocks` entry.
export const PANEL_CONSOLIDATE_BLOCK = 'panel-consolidate.md';

// The consolidator's lead block: its contract's, and only when it has members to
// merge. A consolidator revising alone (no members, design-panel row 11) reads the
// single doer's prompt, as any other run does.
function consolidatorLeadBlock(context: AgentContext): string | null {
  const panel = context.panel;
  if (panel?.role !== 'consolidator' || panel.members.length === 0) return null;
  const mode =
    context.structuredContract === null
      ? undefined
      : getStructuredContract(context.structuredContract).consolidate;
  if (mode === undefined) {
    throw new Error(
      `${context.activityType} runs a consolidator but its contract declares no consolidate mode`,
    );
  }
  return mode.leadBlock;
}

// An activity whose own template resolves to nothing (run-logging 5.3, a deliberate change): the
// run would be sent the shared blocks and no instructions of its own — or nothing at all — so it
// is refused here, before any model is paid for. It was sent as it was.
export class EmptyPromptError extends Error {
  override readonly name = 'EmptyPromptError';
  constructor(
    readonly activityType: string,
    readonly sourcePath: string,
  ) {
    super(
      `The prompt template for activity '${activityType}' at ${sourcePath} resolves empty: the run would be sent no instructions`,
    );
  }
}

export type FindingSide = 'doer' | 'tree_doer' | 'reviewer' | undefined;

function findingSide(context: AgentContext): FindingSide {
  if (context.structuredContract === null || context.stepParameters['findingProtocol'] !== 2)
    return undefined;
  const adapter = getStructuredContract(context.structuredContract).reviewProtocol;
  if (adapter?.side === 'doer') return adapter.workFromTree === true ? 'tree_doer' : 'doer';
  return adapter?.findingTargets === true ? adapter.side : undefined;
}

function findingTemplate(template: string, side: FindingSide): string {
  if (side === undefined) return template;
  if (side === 'reviewer') {
    return template
      .replace(
        /When the message lists no obligations, a defect is a (?:`must_fix`|`blocking` finding) and the verdict a `revise`\.\n\n/u,
        '',
      )
      .replace('; with no obligations listed, a defect makes it a `revise`.', '.');
  }
  const sections = headings(template, { levels: [2] });
  const index = sections.findIndex((section) => section.text === 'When you revise');
  if (index === -1) return template;
  const start = sections.at(index);
  const end = sections.at(index + 1);
  if (start === undefined) return template;
  const lines = splitLines(template);
  lines.splice(start.line - 1, (end?.line ?? lines.length + 1) - start.line);
  return lines.join('\n');
}

export function findingBlock(block: string, side: FindingSide): string {
  if (side === 'doer' && block === 'review-handover.md') return 'finding-handover.md';
  if (side === 'tree_doer' && block === 'review-handover.md') return 'finding-handover-tree.md';
  if (side === 'reviewer' && block === 'review-findings.md') return 'finding-review.md';
  return block;
}

export class PromptResolver implements IPromptResolver {
  constructor(private readonly promptRoot: string) {}

  async resolve(activityType: string, context: AgentContext): Promise<string> {
    const meta = await this.resolveWithMeta(activityType, context);
    return meta.text;
  }

  async resolveWithMeta(activityType: string, context: AgentContext): Promise<PromptResolution> {
    const activity = await getActivityCatalog().findByType(activityType);
    if (!activity) {
      throw new Error(`Activity ${activityType} not found`);
    }
    if (!activity.promptTemplatePath) {
      throw new Error(`Activity ${activityType} has no prompt_template_path`);
    }

    const overridePath = path.join(context.worktreePath, activity.promptTemplatePath);
    const globalPath = path.join(this.promptRoot, path.basename(activity.promptTemplatePath));

    const found = await readFirst([overridePath, globalPath]);
    if (found === null) {
      throw new Error(
        `Prompt template for activity '${activityType}' not found. Tried: ${overridePath}, ${globalPath}`,
      );
    }
    const side = findingSide(context);
    let resolved = interpolate(
      findingTemplate(testSelectionText(found.content, context.testSelection), side),
      context,
    );
    if (resolved.trim() === '') throw new EmptyPromptError(activityType, found.path);
    // Lead blocks come FIRST — before the activity's own template, not after
    // it (3c). `design_triage` states its output contract once, ~7 KB in, and
    // wrote prose instead of calling its submit tool; a contract repeated at
    // the bottom would have been ~7 KB in too. Same library, same failure
    // mode on a missing file, opposite end of the prompt.
    // A panel's consolidator reads what it is before anything else, the
    // activity's own lead blocks included; every other run's lead is the
    // activity's alone, byte for byte.
    const consolidatorLead = consolidatorLeadBlock(context);
    const leadBlocks =
      consolidatorLead === null
        ? activityLeadBlocks(activityType)
        : [consolidatorLead, ...activityLeadBlocks(activityType)];
    const lead: string[] = [];
    for (const block of leadBlocks) {
      lead.push(interpolate(await this.readBlock(activityType, block, context), context));
    }
    if (lead.length > 0) resolved = `${lead.join('\n\n')}\n\n${resolved}`;
    // The shared repository-documents section (doc-catalog Phase 4): one
    // source file, appended for every activity whose context carries a
    // delivered document profile. Appended BEFORE hashing so the fingerprint
    // covers exactly what the agent was sent.
    if (context.documents !== null) {
      const section =
        context.documents.rowsOwed === false
          ? REPOSITORY_DOCUMENTS_NO_ROWS_SECTION
          : REPOSITORY_DOCUMENTS_SECTION;
      const shared = await readFirst([path.join(this.promptRoot, section)]);
      if (shared !== null) resolved = `${resolved}\n\n${shared.content}`;
    }
    // The shared block library (claude-5-prompt-alignment Phase 2): the
    // cross-cutting sections — scope discipline, grounding, severity — that
    // several prompts need and none should own a private copy of. Declared
    // per activity in code (`promptBlocks` on the activity definition), so
    // adding one to a role is a one-line change and editing one edits every
    // prompt that uses it.
    //
    // Order is the declared order, and a declared block that is missing on
    // disk THROWS: a prompt silently short one of its rules is a change in
    // agent behaviour that nothing would show up as.
    for (const block of activityPromptBlocks(activityType)) {
      resolved = `${resolved}\n\n${await this.readBlock(activityType, findingBlock(block, side), context)}`;
    }
    // G2 — fingerprint the exact resolved prompt so an agent run is traceable to
    // the prompt version that produced it (the foundation Theme G builds on).
    const promptHash = `sha256:${shortDigest(resolved, 12)}`;
    // git blob SHA-1 of the RAW template — pins the run to the exact file
    // version regardless of interpolation. Computed in-process (no git call).
    const templateSha = gitBlobSha(found.content);
    getLogger().info(
      {
        activityType,
        promptHash,
        templateSha,
        sourcePath: found.path,
        promptBytes: resolved.length,
      },
      'agent.prompt.resolved',
    );
    return { text: resolved, promptHash, templateSha, sourcePath: found.path };
  }

  // A declared block that is missing on disk THROWS: a prompt silently short
  // one of its rules is a change in agent behaviour that nothing would show up
  // as.
  private async readBlock(
    activityType: string,
    block: string,
    context: Pick<AgentContext, 'testSelection'>,
  ): Promise<string> {
    const blockPath = path.join(this.promptRoot, BLOCKS_DIR, block);
    const found = await readFirst([blockPath]);
    if (found === null) {
      throw new Error(
        `Activity '${activityType}' declares prompt block '${block}', not found at ${blockPath}`,
      );
    }
    return testSelectionText(found.content, context.testSelection);
  }
}

// git's blob object id: sha1("blob " + byteLength + "\0" + content). Matches
// `git hash-object <file>` without shelling out.
function gitBlobSha(content: string): string {
  const bytes = Buffer.from(content, 'utf8');
  const header = Buffer.from(`blob ${String(bytes.length)}\0`, 'utf8');
  // git's blob object id is SHA-1 by definition — a content fingerprint, not a
  // security primitive.
  // eslint-disable-next-line sonarjs/hashing -- git blob id is defined as SHA-1; not a sensitive context
  return createHash('sha1')
    .update(Buffer.concat([header, bytes]))
    .digest('hex');
}

async function readFirst(paths: string[]): Promise<{ content: string; path: string } | null> {
  for (const p of paths) {
    try {
      return { content: await readFile(p, 'utf8'), path: p };
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
  }
  return null;
}

// The submit tool of this activity's contract, or '' for a prose activity —
// whose prompts carry no `{submitTool}` placeholder to fill. By its WIRE name
// (`mcp__<server>__<tool>`), the one the model's tool list shows: a harness
// that knows only that name answers the bare one with "unknown tool", and both
// triages on CR-3 spent their first submit on it (pipeline-efficiency #1).
export function submitToolOf(context: Pick<AgentContext, 'structuredContract'>): string {
  if (context.structuredContract === null) return '';
  try {
    const contract = getStructuredContract(context.structuredContract);
    return toolWireName(contract.serverName, contract.submitTool);
  } catch (error: unknown) {
    // An unregistered contract id is a wiring bug the engine reports on its own; the prompt goes
    // out without the tool's name, and says why here.
    getLogger().warn(
      { err: error, contract: context.structuredContract },
      'agent.prompt.submit_tool_unresolved',
    );
    return '';
  }
}

function interpolate(template: string, context: AgentContext): string {
  const vars = new Map<string, string>([
    ['crNumber', String(context.changeRequestNumber)],
    ['crTitle', context.changeRequestTitle],
    ['repositoryName', context.repositoryName],
    ['phaseNumber', ''],
    ['totalPhases', ''],
    ['phaseDescription', ''],
    ['phaseFiles', ''],
    // Named so a lead block can say WHICH call is the deliverable. "call your
    // submit tool" is one more thing to resolve; `submit_design` is not.
    ['submitTool', submitToolOf(context)],
  ]);
  return template.replaceAll(/\{(\w+)\}/g, (match, key: string) => vars.get(key) ?? match);
}
