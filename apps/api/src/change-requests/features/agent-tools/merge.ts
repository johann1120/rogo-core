// A merge resolution's run tools (model-step-tools 9.1): `conflict`, `preview_resolution` and
// `check_resolution`. Presentation only — the name, the input shape, the description and one call
// into the merge conflict's owners (`core/pipeline/base-conflict/conflict-reads.ts`,
// `resolution.ts`), bound by the run's owner (`run-facts.ts`). A whole file on either side and a
// commit's diff are git's own `file_at` and `history`, by the shas `conflict` lists.

import { MERGE_RESOLUTION_CAPS, mergeResolutionChoiceSchema } from '@rogo/api-schemas';
import { z } from 'zod';

import { pageItems } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import {
  type ProposedResolution,
  ResolutionRefused,
} from '../../core/pipeline/base-conflict/resolution.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';
import { checkCallWaitMs } from '../../core/verification/check-runs.js';

const RESOLUTIONS = z
  .array(
    z.object({
      conflictId: z.string().trim().min(1).max(16),
      choice: mergeResolutionChoiceSchema,
      text: z.string().max(MERGE_RESOLUTION_CAPS.text).nullable().optional(),
    }),
  )
  .min(1)
  .max(MERGE_RESOLUTION_CAPS.conflicts)
  .describe('One per conflict, as the submit takes them; `why` is not needed here.');

function resolutionsOf(input: Record<string, unknown>): ProposedResolution[] {
  return (input['resolutions'] as ProposedResolution[]).map((r) => ({
    conflictId: r.conflictId,
    choice: r.choice,
    ...(r.text !== undefined && { text: r.text }),
  }));
}

async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ResolutionRefused) throw new ToolCallRefusedError(error.message);
    throw error;
  }
}

export const conflictTool = crRunTool({
  name: 'conflict',
  description:
    'This merge conflict: with no `id`, every conflict by id (c1, c2, …) with its file and kind, ' +
    'the two shas it was found at (`leftSha` the target branch, `rightSha` this change request — ' +
    "read a whole file on either side with `file_at` and that sha) and the target's commits this " +
    "change request lacks (one's diff of a file: `history` with its `sha` and `path`). With `id`, " +
    'that conflict: both sides, the base, the lines around it, and any proposal and decision.',
  inputShape: { id: z.string().trim().min(1).max(16).optional() },
  needs: ['mergeResolution'],
  // eslint-disable-next-line @typescript-eslint/require-await -- a refusal rejects, never throws
  bind: (facts) => async (input) => {
    if (typeof input['id'] !== 'string') return facts.mergeResolution.conflicts();
    const read = facts.mergeResolution.conflict(input['id']);
    if ('error' in read && typeof read.error === 'string')
      throw new ToolCallRefusedError(read.error);
    return read;
  },
});

export const previewResolutionTool = crRunTool({
  name: 'preview_resolution',
  description:
    'Each conflicted file as your resolutions would merge it — composed by the same code that ' +
    'writes the merge once a person approves — before you submit: its full text (null: the ' +
    'merge removes it; `takes`: a whole-file conflict takes that side). Refused, with every ' +
    'problem, where the submit would refuse the resolutions. Paged by file.',
  inputShape: {
    resolutions: RESOLUTIONS,
    page: z
      .string()
      .max(20)
      .optional()
      .describe('Only to read on: the `next` an earlier answer to the same input returned.'),
  },
  needs: ['mergeResolution', 'responseLimit'],
  bind: (facts) => async (input) => {
    const composed = await refusing(() => facts.mergeResolution.preview(resolutionsOf(input)));
    return pageItems(composed.files, {
      cursor: typeof input['page'] === 'string' ? input['page'] : null,
      limit: facts.responseLimit,
      render: (piece) => ({
        leftSha: composed.leftSha,
        rightSha: composed.rightSha,
        files: piece.items,
        next: piece.next,
      }),
    });
  },
});

export const checkResolutionTool = crRunTool({
  name: 'check_resolution',
  description:
    "Your resolutions' merge typechecked: composed as `preview_resolution` composes it, " +
    "written into a throwaway copy of this change request's worktree with the target merged " +
    "in, the repository's typecheck run there after installing its dependencies (a copy has " +
    'none), the copy removed. Nothing reaches the change request. A check that outlasts this ' +
    'call goes on in the background: it answers with an id for `check_status`.',
  inputShape: { resolutions: RESOLUTIONS },
  needs: ['mergeResolution'],
  bind: (facts) => async (input, ctx) =>
    await refusing(() =>
      facts.mergeResolution.check(resolutionsOf(input), checkCallWaitMs(ctx.callCeilingMs)),
    ),
});

export const mergeRunTools = [conflictTool, previewResolutionTool, checkResolutionTool];
