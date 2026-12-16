// The chats' read rows of `rogo-cr` (model-step-tools 10.1, 10.2): the `answer_*` blocks and
// `cr_checks`. Presentation only. An answer is the one assembly the editor bridge serves too
// (`core/agent-interface/answers/compose.ts`), read here through the catalog's own rows for the
// caller (`AnswerReads`) with this api's context; `cr_checks` is one call into
// `core/verification/cr-checks.ts`.

import type { CrAnswerToolName, CrChecksInput, CrChecksToolName } from '@rogo/api-schemas';

import { env } from '../../../env.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  ANSWER_READS,
  ANSWERS,
  AnswerError,
  type AnswerSources,
  type AnswerSpec,
} from '../../core/agent-interface/answers/compose.js';
import { getAnswerReads } from '../../core/ports/AnswerReads.port.js';
import { crChecksOfStore } from '../../core/verification/cr-checks.js';

// This api's context for a block: the instance it is, its commit and its web's address. No edit
// clone is read here: `answer_env` says so.
const SOURCES: AnswerSources = {
  context: () =>
    Promise.resolve({
      env: env.ROGO_INSTANCE_NAME ?? env.ROGO_STACK,
      readAt: new Date().toISOString(),
      apiSha: /^[0-9a-f]{7,40}$/.test(env.DEPLOY_SHA) ? env.DEPLOY_SHA.slice(0, 7) : 'unknown',
      webUrl: env.WEB_ORIGIN,
    }),
};

// An answer's refusal as the routes' errors read.
const STATUS: Readonly<Record<string, number>> = {
  NOT_OFFERED: 403,
  VALIDATION_FAILED: 400,
  SCHEMA_MISMATCH: 502,
};

function answerRow(answer: AnswerSpec) {
  return {
    description: answer.description,
    run: async (caller: ToolCaller, args: Record<string, unknown>): Promise<string> => {
      const reads = await getAnswerReads()(caller, ANSWER_READS);
      try {
        return await answer.run(args, reads, SOURCES);
      } catch (error) {
        if (error instanceof AnswerError)
          throw new HttpError(
            new Map(Object.entries(STATUS)).get(error.code) ?? 500,
            error.code,
            error.message,
          );
        throw error;
      }
    },
  };
}

export const ANSWER_TOOLS = Object.fromEntries(
  ANSWERS.map((answer) => [answer.name, answerRow(answer)]),
) as Record<CrAnswerToolName, ReturnType<typeof answerRow>>;

export const CR_CHECKS_TOOLS: Record<
  CrChecksToolName,
  { description: string; run: (caller: ToolCaller, args: CrChecksInput) => Promise<unknown> }
> = {
  cr_checks: {
    description:
      'Its recorded checks: each local verification run, newest first — every command that did not pass with its failing tests and output, the ones that passed — and whether each failure is red on the base too (`onBase`: red, passed, not_checked), with the base verification of its current base (passed, red with each red check, unavailable with why, running, not run). Reads only.',
    run: (_caller, args) =>
      crChecksOfStore(
        args.changeRequestId,
        args.phaseId === undefined ? {} : { phaseId: args.phaseId },
      ),
  },
};
