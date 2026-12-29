import { crFilesRefreshInputSchema } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getRequestFiles, NoRequestFilesError } from '../../core/ports/RequestFiles.port.js';
import { type ActTool, actTool } from './act-tools.js';
import { changeRequestOf, factsOfCr, refusalOf, subjectOf } from './ticket-tools.js';

const named = (label: string, names: readonly string[]): string =>
  names.length === 0 ? '' : ` ${label}: ${names.join(', ')}.`;

const crFilesRefresh = actTool({
  name: 'cr_files_refresh',
  description:
    'Give a started change request its request’s files as they are now. A change request keeps the files its request had when it started; after a file is added to the request or taken off it, this records the new set. The step under way is not changed: the files are in the checkout before the next step begins, and its requirements list them. To have finished work redone with them, `redo_from_step` after this. Refused for a draft (its start takes the files as they are then), one that ended, or one with no request.',
  input: crFilesRefreshInputSchema,
  async gather(_caller, args, viewer: Viewer) {
    const cr = await changeRequestOf(args.changeRequestId);
    return {
      subject: subjectOf(cr),
      facts: { changeRequestId: cr.id },
      policyFacts: { cr: await factsOfCr(cr, viewer) },
    };
  },
  async act(args, { by }) {
    try {
      const done = await getRequestFiles().refresh(args.changeRequestId, by);
      const changed = done.added.length + done.removed.length > 0;
      return {
        status: 'done',
        says: changed
          ? `Recorded.${named('Added', done.added)}${named('Removed', done.removed)} The next step has them before it begins; the step under way is not changed.`
          : 'It already has the request’s files as they are now; nothing changed.',
        output: { files: done.files, added: done.added, removed: done.removed },
      };
    } catch (error) {
      if (error instanceof NoRequestFilesError) {
        return { status: 'refused', says: error.message, output: null, refusal: error.code };
      }
      return refusalOf(error);
    }
  },
  describe: (args) =>
    `Give change request ${args.changeRequestId} its request’s files as they are now.`,
});

export const REQUEST_FILES_TOOLS = {
  cr_files_refresh: crFilesRefresh,
} as const satisfies Record<string, ActTool>;
