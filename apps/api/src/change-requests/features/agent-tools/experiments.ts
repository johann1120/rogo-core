import { randomUUID } from 'node:crypto';
import { crRunCheckInputSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { SessionToolImage } from '../../../agent-execution/core/ports/session-tools.js';
import { getAskSandbox } from '../../core/ports/AskWorkspace.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';
import { checkCallWaitMs } from '../../core/verification/check-runs.js';
import { MAX_EXPERIMENT_CHARS } from '../../core/verification/experiment-workspace.js';

const { script, specPath, edits, timeoutMs } = crRunCheckInputSchema.shape;

export const runExperimentTool = crRunTool({
  name: 'run_experiment',
  description:
    'Run one package script (script) or test file (specPath) in a fresh, offline copy of this change request. ' +
    'A spec can be new. This runs the repository pretest script if present, then the one spec. ' +
    'Optionally add or edit files first using path and complete content or an exact old/new replacement. ' +
    'Returns the exit code, output and changed paths. The copy is discarded after each call.',
  inputShape: {
    script,
    specPath,
    edits,
    timeoutMs,
    screenshot: z
      .boolean()
      .optional()
      .describe(
        'Return the review.png screenshot written in the copy root by this check, up to 1 MiB.',
      ),
  },
  needs: ['changeRequestId', 'activityRecordId'],
  bind:
    ({ changeRequestId, activityRecordId }) =>
    async (input) => {
      const args = crRunCheckInputSchema.parse({ ...input, changeRequestId });
      const cr = await getChangeRequestService().findById(changeRequestId);
      if (cr === null) throw new Error('The change request is no longer available.');
      const { screenshotPng, ...result } = await getAskSandbox().run({
        screenshot: input['screenshot'] === true,
        ...(args.specPath && { runPretest: true }),
        ...args,
        repositoryId: cr.repositoryId,
        conversationId: activityRecordId,
        jobId: randomUUID(),
      });
      return screenshotPng
        ? new SessionToolImage(JSON.stringify(result), screenshotPng, 'image/png')
        : result;
    },
});

const FILE = z.string().min(1).max(300);

export const writeExperimentTool = crRunTool({
  name: 'write_experiment',
  description:
    'Try something out. Writes one whole file in a workspace of your own — a checkout of the ' +
    'pinned commit, apart from the change request and its branch — either a new small test or a ' +
    'trial change to existing code. Put a test beside the code it tests and name it as the ' +
    'repository names its tests; then run it with `run_check` (`check: spec`, the file in ' +
    '`files`). What you wrote and each result are kept with your work. Nothing here is delivered ' +
    'as code. Waits while a check runs.',
  inputShape: { path: FILE, content: z.string().max(MAX_EXPERIMENT_CHARS) },
  needs: ['experiments'],
  bind: (facts) => async (input) =>
    await facts.experiments.write(String(input['path']), String(input['content'])),
});

export const resetExperimentTool = crRunTool({
  name: 'reset_experiment',
  description:
    'Put one file of your experiment workspace back as the pinned commit has it (`path`; a file ' +
    'you added is removed), or the whole workspace when you name none. What you wrote before and ' +
    'its results stay on record. Waits while a check runs.',
  inputShape: { path: FILE.optional() },
  needs: ['experiments'],
  bind: (facts) => async (input) =>
    await facts.experiments.reset(typeof input['path'] === 'string' ? input['path'] : undefined),
});

export const viewScreenTool = crRunTool({
  name: 'view_screen',
  description:
    'See a screen of the product as it looks now, with whatever trial change is in your ' +
    "experiment workspace. Name the screen (`screen`) in the words of the repository's own list " +
    'of screens; every screen whose name holds those words is pictured. Answers with the ' +
    'pictures, each a file to open with `Read`. One that takes longer than this call answers with ' +
    'an id for `check_status`, which gives the pictures.',
  inputShape: {
    screen: z.string().min(1).max(100),
    repository: z
      .string()
      .min(1)
      .max(300)
      .optional()
      .describe('Its folder, where you read several repositories.'),
  },
  needs: ['screens'],
  optional: true,
  bind: (facts) => async (input, ctx) =>
    await facts.screens.view(
      String(input['screen']),
      checkCallWaitMs(ctx.callCeilingMs),
      typeof input['repository'] === 'string' ? input['repository'] : undefined,
    ),
});
