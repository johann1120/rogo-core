// The editor bridge's `answer_*` tools (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.5): the
// transport around the one assembly (model-step-tools 10.1,
// `change-requests/core/agent-interface/answers/compose.ts`). What stays here is the editor's own:
// the bridge tool shape, the profile's environment and web URL, the api's commit from `/livez`, and
// the edit clone's Git facts (`EDIT_CLONE`, read through the shared Git execution mechanism). The
// reads go to the api over the bridge's `Upstream`; a refusal reaches the person as the bridge's
// `BridgeToolError`.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ANSWERS,
  AnswerError,
  type AnswerSources,
  answerInputJsonSchema,
} from '../../../../../change-requests/core/agent-interface/answers/compose.js';
import type {
  BranchFacts,
  GitFacts,
} from '../../../../../change-requests/core/agent-interface/answers/env.js';
import { processGitExecution } from '../../../../../shared/infrastructure/git/GitExecution.js';
import { type BridgeTool, BridgeToolError } from '../bridge.js';
import type { EditorProfile } from '../profiles.js';

// The edit clone this file runs from: what `answer_env` compares the deployed commit in.
export const EDIT_CLONE = path.resolve(
  fileURLToPath(new URL('../../../../../../../../', import.meta.url)),
);

export interface ComposeOptions {
  readonly profile: EditorProfile;
  readonly now?: () => Date;
  // The api's deployed commit, short (`/livez`); `unknown` when it does not say.
  readonly apiSha: () => Promise<string>;
  // The edit clone's branches against a commit; specs pass their own.
  readonly git?: (deploySha: string | null) => Promise<GitFacts>;
}

const BRANCHES = ['develop', 'main'] as const;

async function gitOut(args: string[]): Promise<string | null> {
  try {
    const { stdout } = await processGitExecution.execFile(args, {
      cwd: EDIT_CLONE,
      operation: 'editor.git.read',
    });
    return stdout.trim();
  } catch {
    // silent-catch-ok: the editor bridge has no logger (stdout is JSON-RPC); null renders as
    // unknown in the answer's env block
    return null;
  }
}

async function contains(sha: string, branch: string): Promise<boolean | null> {
  try {
    await processGitExecution.execFile(['merge-base', '--is-ancestor', sha, `origin/${branch}`], {
      cwd: EDIT_CLONE,
      operation: 'editor.git.contains',
    });
    return true;
  } catch (error) {
    // 1: not an ancestor; anything else (128: an unknown commit) cannot be told.
    return (error as { code?: unknown }).code === 1 ? false : null;
  }
}

// The deployed commit against `origin/develop` and `origin/main` as last fetched: no fetch.
export async function readGit(deploySha: string | null): Promise<GitFacts> {
  const known = deploySha !== null && /^[0-9a-f]{7,40}$/.test(deploySha);
  const branches: BranchFacts[] = [];
  for (const branch of BRANCHES) {
    const head = await gitOut(['rev-parse', '--short', `origin/${branch}`]);
    branches.push({
      branch: `origin/${branch}`,
      head,
      contains: head === null || !known ? null : await contains(deploySha, branch),
    });
  }
  return { clone: EDIT_CLONE, branches };
}

// The assembly's refusal as the bridge's own.
async function bridged(run: () => Promise<string>): Promise<string> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AnswerError) throw new BridgeToolError(error.code, error.message);
    throw error;
  }
}

export function answerTools(options: ComposeOptions): BridgeTool[] {
  const { profile } = options;
  const now = options.now ?? (() => new Date());
  const sources: AnswerSources = {
    context: async () => ({
      env: profile.env,
      readAt: now().toISOString(),
      apiSha: await options.apiSha(),
      webUrl: profile.webUrl,
    }),
    git: options.git ?? readGit,
  };
  return ANSWERS.map((answer) => ({
    name: answer.name,
    description: answer.description,
    inputSchema: answerInputJsonSchema(answer.name),
    run: (args, upstream) => bridged(() => answer.run(args, upstream, sources)),
  }));
}
