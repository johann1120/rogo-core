import { randomUUID } from 'node:crypto';
import { crRunCheckInputSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { SessionToolImage } from '../../../agent-execution/core/ports/session-tools.js';
import { getAskSandbox } from '../../core/ports/AskWorkspace.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';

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
