import { randomUUID } from 'node:crypto';

import { type CrHotfixInput, type CrRunCheckInput, crHotfixInputSchema } from '@rogo/api-schemas';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  type AskHotfixRequest,
  type AskHotfixState,
  getAskHotfix,
  getAskSandbox,
} from '../../core/ports/AskWorkspace.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { type ActOutcome, actTool, type Gathered } from './act-tools.js';

async function subject(changeRequestId: string) {
  const cr = await getChangeRequestService().findById(changeRequestId);
  const repo = cr === null ? null : await getRepositoryService().findById(cr.repositoryId);
  if (cr === null || repo === null) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  return { cr, repo };
}

async function hotfixRequest(caller: ToolCaller, args: CrHotfixInput): Promise<AskHotfixRequest> {
  if (caller.kind !== 'person_via_model' || caller.way !== 'conversation')
    throw new HttpError(403, 'CONVERSATION_ONLY', 'Open an Ask to work on its own hotfix branch.');
  const { cr, repo } = await subject(args.changeRequestId);
  return {
    ...args,
    conversationId: caller.conversationId,
    repositoryId: cr.repositoryId,
    repositoryUrl: repo.repoUrl,
    targetBranch: cr.targetBranch,
  };
}

export async function crRunCheck(caller: ToolCaller, args: CrRunCheckInput) {
  const { cr } = await subject(args.changeRequestId);
  return getAskSandbox().run({
    ...args,
    repositoryId: cr.repositoryId,
    jobId: randomUUID(),
    conversationId:
      caller.kind === 'person_via_model' && caller.way === 'conversation'
        ? caller.conversationId
        : randomUUID(),
  });
}

const hotfix = actTool({
  name: 'cr_hotfix',
  description:
    'Work on an independent hotfix/* branch for this Ask: edit files, commit the edits, push the branch, or open its PR. Each operation has its own approval card under confined access. Give each edit as a repository path with its complete file content, or with an exact replacement (`old` found once in the file — or `all` of it — and its `new`), all applied or none; Rogo then runs the repository’s fix commands on the edited files in its sandbox and writes what they leave (the answer says which changed, or why formatting failed). Nothing merges or deploys.',
  input: crHotfixInputSchema,
  async gather(caller, args): Promise<Gathered> {
    const request = await hotfixRequest(caller, args);
    const state = await getAskHotfix().inspect(request);
    return {
      subject: { kind: 'change_request', id: args.changeRequestId },
      facts: { conversationId: request.conversationId, operation: args.operation, ...state },
      policyFacts: { cr: null },
    };
  },
  async act(args, context): Promise<ActOutcome> {
    const request = await hotfixRequest(context.by, args);
    const facts = context.gathered.facts;
    const expected: AskHotfixState = {
      branch: String(facts['branch']),
      head: typeof facts['head'] === 'string' ? facts['head'] : null,
      tree: typeof facts['tree'] === 'string' ? facts['tree'] : null,
    };
    const result = await getAskHotfix().run(request, expected);
    return { status: 'done', says: result.says, output: result };
  },
  describe: (args, facts) => {
    const operation =
      args.operation === 'open_pr'
        ? 'Open a pull request'
        : args.operation.charAt(0).toUpperCase() + args.operation.slice(1);
    const count = args.operation === 'edit' ? ` (${String(args.edits.length)} edits)` : '';
    return `${operation} on ${String(facts['branch'])}${count}`;
  },
});

export const ASK_WORKSPACE_READ_TOOLS = {
  cr_run_check: {
    description:
      'Run one named repository package script or one exact Vitest/Playwright spec path in a disposable copy of this CR’s current worktree. Optional edits try a candidate fix only in the copy. No network, no host writes, no Rogo environment; dependencies are read-only and output is bounded and secret-scrubbed. Reports copy cost, exit and changed paths; nothing is retained.',
    run: crRunCheck,
  },
};
export const ASK_WORKSPACE_ACT_TOOLS = { cr_hotfix: hotfix };
