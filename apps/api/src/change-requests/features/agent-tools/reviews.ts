// The reviews' run tools (model-step-tools 9.2–9.4). Presentation only — the name, the input shape,
// the description and one call into the owner:
//   - a consolidator's `panel_items` and `check_disposition` (`structured-contract/panel/
//     disposition.ts`, `submission-diagnostic.ts`);
//   - a reviewer's `parts`: the valid targets of a blocking finding (`review-protocol/
//     finding-target.ts`);
//   - the final review's `phase_changes`, `seams` (`scope/phase-changes-read.ts`) and
//     `requirement_trace` (`activities/requirement-proof.ts`).

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import {
  DIFF_SPLIT,
  pagedResult,
  pageItems,
} from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';

const PAGE = z
  .string()
  .max(20)
  .optional()
  .describe('Only to read on: the `next` an earlier answer to the same input returned.');

function pageOf(input: Record<string, unknown>): string | null {
  return typeof input['page'] === 'string' ? input['page'] : null;
}

// ── 9.2 the consolidator ────────────────────────────────────────────────────

export const panelItemsTool = crRunTool({
  name: 'panel_items',
  description:
    "Every panel member's items as the disposition rule reads them: each member's key, whether " +
    'it rejected, and each item it raised (id, rank, text) with whether your disposition owes it ' +
    'an entry and why; the obligations each member disputed; and whether a member-level entry ' +
    'is owed if your verdict approves. Use the ids exactly as listed.',
  inputShape: { page: PAGE },
  needs: ['panelItems', 'responseLimit'],
  // eslint-disable-next-line @typescript-eslint/require-await -- a refused page rejects, never throws
  bind: (facts) => async (input) =>
    pagedResult(facts.panelItems(), facts.responseLimit, pageOf(input)),
});

export const checkDispositionTool = crRunTool({
  name: 'check_disposition',
  description:
    'Your disposition judged by the rule the submit holds it to, before you submit: send the ' +
    'whole submit call (the payload with its `disposition`). It answers every problem at once — ' +
    'an unknown member or item, an entry missing or given twice, a blocker downgraded or ' +
    'dropped without a reason, an approval over a rejection, an overruled dispute — or ' +
    '`accounted: true`. Nothing is saved; `check_submission` judges the payload itself.',
  inputShape: { candidate: z.record(z.string(), z.unknown()) },
  needs: ['checkDisposition'],
  bind: (facts) => async (input) =>
    await facts.checkDisposition(input['candidate'] as Record<string, unknown>),
});

// ── 9.3 a reviewer's finding targets ────────────────────────────────────────

export const partsTool = crRunTool({
  name: 'parts',
  description:
    "The parts of the delivery under review a blocking finding's `target` may name, as the " +
    'gate resolves a target — and, with `text` (a target or an anchor such as `src/a.ts:14` or ' +
    '`claim:k3`), the one part it resolves to, or why none or several. `bound: false`: findings ' +
    'on this run need no target.',
  inputShape: { text: z.string().min(1).max(300).optional(), page: PAGE },
  needs: ['findingParts', 'responseLimit'],
  // eslint-disable-next-line @typescript-eslint/require-await -- a refused page rejects, never throws
  bind: (facts) => async (input) =>
    pagedResult(
      facts.findingParts(typeof input['text'] === 'string' ? input['text'] : undefined),
      facts.responseLimit,
      pageOf(input),
    ),
});

// ── 9.4 the final review ────────────────────────────────────────────────────

export const phaseChangesTool = crRunTool({
  name: 'phase_changes',
  description:
    "What each of the change request's phases changed, from git: with no `phase`, every phase " +
    "(number, name, status, its commit range and files; Rogo's own records flagged `pipeline`); " +
    "with `phase` (its number), that phase alone; with `phase` and `path`, that file's diff in " +
    'that phase, paged by hunk. Use `seams` for the files more than one phase touched.',
  inputShape: {
    phase: z.number().int().min(1).optional(),
    path: z.string().min(1).max(300).optional(),
    page: PAGE,
  },
  needs: ['phaseChanges', 'phaseFileDiff', 'responseLimit'],
  bind: (facts) => async (input) => {
    const phases = await facts.phaseChanges();
    const asked = input['phase'];
    if (typeof asked !== 'number') {
      if (input['path'] !== undefined)
        throw new ToolCallRefusedError('Name the `phase` whose diff of `path` you want.');
      return pagedResult({ phases }, facts.responseLimit, pageOf(input));
    }
    const phase = phases.find((candidate) => candidate.phaseNumber === asked);
    if (phase === undefined)
      throw new ToolCallRefusedError(
        `There is no phase ${String(asked)}; the phases are ${phases.map((p) => String(p.phaseNumber)).join(', ') || 'none'}.`,
      );
    if (input['path'] === undefined) return pagedResult(phase, facts.responseLimit, pageOf(input));
    const raw = typeof input['path'] === 'string' ? input['path'] : '';
    const path = normalizeRepoPath(raw);
    if (path === null || path.split('/').includes('..'))
      throw new ToolCallRefusedError(
        `"${raw}" is not a repository-relative path inside the repository.`,
      );
    const diff = await facts.phaseFileDiff(phase.phaseId, path);
    return pageItems([diff.diff], {
      cursor: pageOf(input),
      limit: facts.responseLimit,
      split: DIFF_SPLIT,
      render: (piece) => ({
        phase: phase.phaseNumber,
        path,
        diff: piece.items.join(''),
        truncated: diff.truncated,
        next: piece.next,
      }),
    });
  },
});

export const seamsTool = crRunTool({
  name: 'seams',
  description:
    'The files more than one phase changed — where one phase built on or rewrote another’s ' +
    "work — each with the phases that touched it, their op and counts. Rogo's own records are " +
    'left out. The place a whole-change review reads first.',
  inputShape: { page: PAGE },
  needs: ['seams', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult({ seams: await facts.seams() }, facts.responseLimit, pageOf(input)),
});

export const requirementTraceTool = crRunTool({
  name: 'requirement_trace',
  description:
    "Every requirement's proof as the developer's deliveries saved it, per phase and the final " +
    'fix: each requirement the requirement-spec check looked at with its outcome, the named ' +
    'specs the tree did not have, a waiver; which delivery the approval is judged on, and what ' +
    'blocks it. Read from the saved check, never run again.',
  inputShape: { page: PAGE },
  needs: ['requirementTrace', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult(await facts.requirementTrace(), facts.responseLimit, pageOf(input)),
});

export const reviewRunTools = [
  panelItemsTool,
  checkDispositionTool,
  partsTool,
  phaseChangesTool,
  seamsTool,
  requirementTraceTool,
];
