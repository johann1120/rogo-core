// `ask_about_runs` (_plans/cr-retro/run-analysis-service.md, 8.2): a step asks the Run Analysis
// Service a question about earlier runs, and gets the answer back as the tool result. A contract
// opts in by stating `asksAboutRuns`; the engine adds the tool to that contract's server when it
// was handed `RunQuestions` (registered only with `RUN_ASK_TOOL=on`). The answer is never
// waited on: with no analysis slot free it says "unavailable now" at once.

import { z } from 'zod';
import type { SessionToolDefinition } from '../../../agent-execution/core/ports/session-tools.js';
import type { RunQuestions } from '../../../run-insights/core/ports/RunQuestions.port.js';
import type { ComposedContractSession } from './build-config.js';
import { type StructuredContract, toolWireName } from './contract.js';

export const ASK_ABOUT_RUNS_TOOL = 'ask_about_runs';

const inputSchema = {
  question: z.string().trim().min(1).max(2000),
  scope: z
    .enum(['this_cr', 'repository'])
    .default('this_cr')
    .describe(
      "this_cr: this change request's own run so far. repository: the newest finished runs of this repository.",
    ),
};

export function askAboutRunsTool(
  questions: RunQuestions,
  run: { changeRequestId: string; activityRecordId: string },
): SessionToolDefinition {
  const parse = z.object(inputSchema);
  return {
    name: ASK_ABOUT_RUNS_TOOL,
    description: [
      'Ask a question about how change requests ran: which steps failed or were sent back and why, what a review asked for, what an earlier attempt tried.',
      'An analyst reads the run records and answers with citations; it can take a few minutes.',
      'When no analyst is free it answers "unavailable now" at once: carry on without the answer.',
    ].join(' '),
    inputSchema,
    handler: async (raw) => {
      const { question, scope } = parse.parse(raw);
      const answer = await questions.ask({ ...run, question, scope });
      if (answer.state === 'answered') {
        return { answer: answer.answer, citations: answer.citations };
      }
      return {
        unavailable: true,
        reason:
          answer.state === 'unavailable' ? `unavailable now: ${answer.reason}` : answer.reason,
      };
    },
  };
}

// The composed session with `ask_about_runs` on the contract's own server, for a contract that
// asks about runs, when the questions are wired; the session as it was otherwise.
export function withRunQuestions<TPayload, TToolsInput>(
  session: ComposedContractSession<TPayload, TToolsInput>,
  contract: Pick<StructuredContract, 'serverName' | 'asksAboutRuns'>,
  questions: RunQuestions | undefined,
  run: { changeRequestId: string; activityRecordId: string },
): ComposedContractSession<TPayload, TToolsInput> {
  if (contract.asksAboutRuns !== true || questions === undefined) return session;
  return {
    ...session,
    sessionTools: {
      ...session.sessionTools,
      tools: [...session.sessionTools.tools, askAboutRunsTool(questions, run)],
    },
    allowedTools: [...session.allowedTools, toolWireName(contract.serverName, ASK_ABOUT_RUNS_TOOL)],
  };
}
