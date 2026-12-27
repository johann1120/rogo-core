// `ask_about_runs` (_plans/cr-retro/run-analysis-service.md, 8.2): a step asks the Run Analysis
// Service a question about earlier runs, and gets the answer back as the tool result. A contract
// opts in by stating `asksAboutRuns`; the engine adds the tool to that contract's server when it
// was handed `RunQuestions` (registered only with `RUN_ASK_TOOL=on`). The answer is never
// waited on: with no analysis slot free it says "unavailable now" at once.

import { z } from 'zod';
import type { SessionToolDefinition } from '../../../agent-execution/core/ports/session-tools.js';
import type {
  RunQuestions,
  StepRunAnswer,
} from '../../../run-insights/core/ports/RunQuestions.port.js';
import type { ComposedContractSession } from './build-config.js';
import { type StructuredContract, toolWireName } from './contract.js';

export const ASK_ABOUT_RUNS_TOOL = 'ask_about_runs';

const ABOUT_RUNS = [
  'Ask a question about how change requests ran: which steps failed or were sent back and why, what a review asked for, what an earlier attempt tried.',
  'An analyst reads the run records and answers with citations; it can take a few minutes.',
  'When no analyst is free it answers "unavailable now" at once: carry on without the answer.',
].join(' ');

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
    description: ABOUT_RUNS,
    inputSchema,
    handler: async (raw) => {
      const { question, scope } = parse.parse(raw);
      return answered(await questions.ask({ ...run, question, scope }));
    },
  };
}

// A feature's run has no change request: its question is over its customer's finished runs.
export function askAboutEarlierRunsTool(
  questions: RunQuestions,
  run: { feature: string; customerId: string },
): SessionToolDefinition {
  const shape = { question: inputSchema.question };
  const parse = z.object(shape);
  return {
    name: ASK_ABOUT_RUNS_TOOL,
    description: `${ABOUT_RUNS} It reads the newest finished change requests of this customer.`,
    inputSchema: shape,
    handler: async (raw) =>
      answered(await questions.ask({ ...run, question: parse.parse(raw).question })),
  };
}

function answered(answer: StepRunAnswer): Record<string, unknown> {
  if (answer.state === 'answered') return { answer: answer.answer, citations: answer.citations };
  return {
    unavailable: true,
    reason: answer.state === 'unavailable' ? `unavailable now: ${answer.reason}` : answer.reason,
  };
}

// The composed session with `ask_about_runs` on the contract's own server, for a contract that
// asks about runs, when the questions are wired; the session as it was otherwise.
export function withRunQuestions<TPayload, TToolsInput>(
  session: ComposedContractSession<TPayload, TToolsInput>,
  contract: Pick<StructuredContract, 'serverName' | 'asksAboutRuns'>,
  questions: RunQuestions | undefined,
  run:
    | { changeRequestId: string; activityRecordId: string }
    | { feature: string; customerId: string },
): ComposedContractSession<TPayload, TToolsInput> {
  if (contract.asksAboutRuns !== true || questions === undefined) return session;
  const tool =
    'feature' in run ? askAboutEarlierRunsTool(questions, run) : askAboutRunsTool(questions, run);
  return {
    ...session,
    sessionTools: {
      ...session.sessionTools,
      tools: [...session.sessionTools.tools, tool],
    },
    allowedTools: [...session.allowedTools, toolWireName(contract.serverName, ASK_ABOUT_RUNS_TOOL)],
  };
}
