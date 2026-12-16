// One schema validator and one shape-only repair, on the prepared execution and question deadline.
import { z } from 'zod';
import { EVIDENCE_SUPPORT_POLICY } from '../../../agent-execution/core/domain/execution-budget.js';
import { getLogger } from '../../../logger.js';
import { type JsonReplyOptions, readJsonReply } from '../../../shared/core/domain/model-reply.js';
import { withTimeout } from '../../../shared/core/domain/timeout.js';
import { systemMessage } from './ask-messages.js';
import {
  EvidenceDeadlineExceededError,
  type PreparedEvidenceExecution,
  UnsupportedEvidenceReplyError,
} from './evidence-execution.js';
import type { AskSchemaError } from './ports/AskLog.port.js';
import type { PreparedCompletion } from './ports/CompletionResolver.port.js';
import type {
  CompletionMessage,
  CompletionReply,
  CompletionRequest,
} from './ports/completion-types.js';
import { askPurpose } from './purposes.js';
import type { AskOutcome, AskQuestion } from './types.js';

export interface Attempts {
  replies: CompletionReply[];
  schemaErrors: AskSchemaError[];
  outcome: AskOutcome;
  value?: unknown;
}
export class ConverseFailure extends Error {
  constructor(
    readonly replies: CompletionReply[],
    readonly schemaErrors: AskSchemaError[],
    cause: unknown,
  ) {
    super(
      `the model call failed after ${String(replies.length)} ${replies.length === 1 ? 'reply' : 'replies'}`,
      { cause },
    );
    this.name = 'ConverseFailure';
  }
}
// A reply's JSON: the whole of it, or the one fenced block a model wrapped it in against
// instructions — any JSON value, arrays and scalars included. A misfit's issues are told back one
// per line, every one of them.
const ASK_REPLY: JsonReplyOptions = {
  mode: 'whole_value',
  issues: { separator: '\n', prefix: '- ', root: '(the value)' },
};

type Checked<T> = { ok: true; value: T } | { ok: false; errors: string };

function check<T>(schema: z.ZodType<T>, content: string): Checked<T> {
  const read = readJsonReply(content, schema, ASK_REPLY);
  if (read.ok) return { ok: true, value: read.value };
  // `whole_value` fails on the schema (its issues) or as `not_json` (`not JSON: <the parser's
  // message>`), never `empty` or `no_json`.
  return {
    ok: false,
    errors: read.kind === 'schema' ? read.detail : `The reply is ${read.detail}`,
  };
}

function requestFor<T>(
  question: AskQuestion<T>,
  messages: CompletionMessage[],
  jsonSchema: Record<string, unknown>,
  signal: AbortSignal,
  prepared: PreparedEvidenceExecution | undefined,
  attempt: number,
): Omit<CompletionRequest, 'route' | 'model'> {
  const request = {
    messages,
    jsonSchema: { name: question.purpose, schema: jsonSchema },
    maxOutputTokens: askPurpose(question.purpose).maxOutputTokens,
    signal,
  };
  if (prepared === undefined) return request;
  const stage = attempt === 0 ? 'substantive' : 'repair';
  messages[2] = { role: 'system', content: prepared.instructions(0, stage) };
  return {
    ...request,
    sessionTools: prepared.session.server,
    maxTurns:
      stage === 'substantive' ? prepared.budget.substantiveLimit : prepared.budget.repairLimit,
    executionBudget: { stage, links: prepared.budget.links },
    executionInstructions: {
      messageIndex: 2,
      links: prepared.budget.links.map((link) => ({
        index: link.index,
        content: prepared.instructions(link.index, stage),
      })),
    },
    ...(stage === 'substantive'
      ? {
          onExecutionRestart: () => {
            prepared.session.restartSubstantive();
          },
        }
      : {}),
  };
}
function prepareRepair(prepared: PreparedEvidenceExecution | undefined, errors: string): boolean {
  if (prepared === undefined) return true;
  if (prepared.session.unreadRequired().length > 0) return false;
  if (Buffer.byteLength(errors, 'utf8') > EVIDENCE_SUPPORT_POLICY.instructionBytes)
    throw new UnsupportedEvidenceReplyError();
  prepared.session.enterShapeRepair();
  return true;
}
function noteUnfit(purpose: string, reply: number, errors: string): void {
  getLogger().debug(
    { purpose, reply, ...(askPurpose(purpose).classifiedFailures ? {} : { errors }) },
    'ask.reply.unfit',
  );
}
function repairMessage(errors: string, hasEvidence: boolean): CompletionMessage {
  return {
    role: 'user',
    content: `That answer does not fit the schema:\n${errors}\n\nAnswer again, with JSON only.${hasEvidence ? ' Fix the shape of your previous answer only; the evidence and its read log have not changed.' : ''}`,
  };
}
function assertDeadline(signal: AbortSignal, deadlineAt?: number): void {
  if (deadlineAt !== undefined && Date.now() >= deadlineAt)
    throw new EvidenceDeadlineExceededError();
  signal.throwIfAborted();
}
function checkedReply<T>(
  question: AskQuestion<T>,
  reply: CompletionReply,
  signal: AbortSignal,
  prepared: PreparedEvidenceExecution | undefined,
  deadlineAt?: number,
): Checked<T> {
  if (prepared !== undefined) {
    assertDeadline(signal, deadlineAt);
    if (Buffer.byteLength(reply.content, 'utf8') > prepared.budget.maxReplyBytes)
      throw new UnsupportedEvidenceReplyError();
  }
  const checked = check(question.output.schema, reply.content);
  if (prepared !== undefined) assertDeadline(signal, deadlineAt);
  return checked;
}

export async function converse<T>(
  question: AskQuestion<T>,
  execution: PreparedCompletion,
  signal: AbortSignal,
  prepared?: PreparedEvidenceExecution,
  preparedSchema?: Record<string, unknown>,
  deadlineAt?: number,
): Promise<Attempts> {
  const jsonSchema = preparedSchema ?? z.toJSONSchema(question.output.schema);
  const messages: CompletionMessage[] = [
    { role: 'system', content: systemMessage(question, jsonSchema) },
    { role: 'user', content: question.prompt },
  ];
  if (prepared !== undefined) messages.push({ role: 'system', content: prepared.instructions() });
  const replies: CompletionReply[] = [];
  const schemaErrors: AskSchemaError[] = [];
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assertDeadline(signal, deadlineAt);
      const completing = execution.complete(
        requestFor(question, messages, jsonSchema, signal, prepared, attempt),
      );
      // Preserve no-evidence late-reply accounting; evidence sessions have a bounded wait even
      // when a transport ignores cancellation. A late reply cannot become a judgement.
      const reply =
        prepared === undefined ? await completing : await withTimeout(completing, null, { signal });
      replies.push(reply);
      const checked = checkedReply(question, reply, signal, prepared, deadlineAt);
      if (checked.ok) return { replies, schemaErrors, outcome: 'ok', value: checked.value };
      schemaErrors.push({ reply: replies.length, errors: checked.errors });
      noteUnfit(question.purpose, replies.length, checked.errors);
      if (!prepareRepair(prepared, checked.errors)) break;
      messages.push(
        { role: 'assistant', content: reply.content },
        repairMessage(checked.errors, prepared !== undefined),
      );
    }
  } catch (error) {
    throw new ConverseFailure(replies, schemaErrors, error);
  }
  return { replies, schemaErrors, outcome: 'invalid' };
}
