// The developer's edit run tools (model-step-tools 4.3, Phase 7): `restore_file` — one file put back
// as it was at the running phase's start — `edit_files` — exact-match edits, all or none — and
// `format_files` — the repository's fix commands on this phase's changed files (`worktree-edits.ts`,
// `check-runs.ts`). Presentation only.

import { z } from 'zod';

import { crRunTool } from '../../core/run-tools/run-facts.js';
import { formattableFilesOf, MAX_FILE_EDITS } from '../../core/scope/worktree-edits.js';
import { checkCallWaitMs } from '../../core/verification/check-runs.js';

export const restoreFileTool = crRunTool({
  name: 'restore_file',
  description:
    "Put one of this phase's files back as it was when the phase started — an earlier phase's " +
    'commit stays — or remove it if it was not there then; in place of `git checkout`. Refused ' +
    "for Rogo's records and for a file outside this phase's files.",
  inputShape: { path: z.string().min(1).max(300) },
  needs: ['restoreFile'],
  bind: (facts) => async (input) => {
    const path = input['path'];
    if (typeof path !== 'string') throw new Error('restore_file: name the `path`.');
    return await facts.restoreFile(path);
  },
});

export const editFilesTool = crRunTool({
  name: 'edit_files',
  description:
    "Exact-match replacements over several of this phase's files, all applied or none: each " +
    '`old` must occur once in its file (or set `all`), as the earlier edits of the call leave it. ' +
    "A miss names each edit that missed and writes nothing. Refused for Rogo's records, for a " +
    'file outside the phase, and while a check runs on the tree.',
  inputShape: {
    edits: z
      .array(
        z.object({
          path: z.string().min(1).max(300),
          old: z.string().max(20_000),
          new: z.string().max(20_000),
          all: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(MAX_FILE_EDITS),
  },
  needs: ['editFiles'],
  bind: (facts) => async (input) =>
    await facts.editFiles(input['edits'] as { path: string; old: string; new: string }[]),
});

export const formatFilesTool = crRunTool({
  name: 'format_files',
  description:
    "Run the repository's fix commands (`settings.verification.fixCommands`: a formatter, a " +
    "lint --fix) on the files this phase changed, Rogo's records left out. It writes the tree, " +
    'held like a check; call check_status with its id if it is still running.',
  inputShape: {},
  needs: ['checks', 'changes'],
  bind: (facts) => async () =>
    await facts.checks.format(formattableFilesOf(await facts.changes('phase')), checkCallWaitMs()),
});
