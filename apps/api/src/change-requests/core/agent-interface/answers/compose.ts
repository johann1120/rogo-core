// The `answer_*` assembly (model-step-tools 10.1, extracted from the editor bridge's
// `answers/compose.ts`): which of Rogo's read tools each answer makes, each result parsed by its
// schema in `@rogo/api-schemas`, then the renderer. Transport-neutral: the reads come through
// `AnswerReads` — the editor bridge's HTTP client of the api, or a conversation's own catalog rows
// in the api — and the Git facts and the context (environment, read time, the api's commit, the
// web's URL) are handed in. The editor bridge, Ask, step-in and run copy call these same functions.
//
// A tool the reads do not offer, or a result that fails its schema, names the tool and the api's
// commit; there is no fallback. Pure apart from the reads it is handed.

import {
  CR_ANSWER_TOOL_INPUTS,
  CR_READ_TOOL_RESULTS,
  type CrAnswerToolName,
  type CrReadToolName,
  type FindCrMatch,
  OPS_TOOL_RESULTS,
} from '@rogo/api-schemas';
import { z } from 'zod';

import { type AnswerContext, foundBlock } from './block.js';
import {
  crNowReadsLogs,
  renderCrChanges,
  renderCrErrors,
  renderCrNow,
  renderCrReviews,
  renderCrTiming,
} from './cr.js';
import { type GitFacts, renderEnv, renderWaiting } from './env.js';

// The skill each answer serves, by tool name: `rogo-mcp ask <skill>` and `lint:skills` read it.
export const ANSWER_SKILLS = {
  answer_cr_now: 'cr-now',
  answer_cr_reviews: 'cr-reviews',
  answer_cr_timing: 'cr-timing',
  answer_cr_changes: 'cr-changes',
  answer_cr_errors: 'cr-errors',
  answer_env: 'env-now',
  answer_waiting: 'waiting-now',
} as const satisfies Record<CrAnswerToolName, string>;
export type AnswerToolName = keyof typeof ANSWER_SKILLS;
export const ANSWER_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(ANSWER_SKILLS));

type OpsResultName = keyof typeof OPS_TOOL_RESULTS;
type Results = typeof CR_READ_TOOL_RESULTS & typeof OPS_TOOL_RESULTS;
const RESULTS: Results = { ...CR_READ_TOOL_RESULTS, ...OPS_TOOL_RESULTS };
type AnswerReadName = CrReadToolName | OpsResultName;

// Every read an answer may make: what a host offers its reads over (the conversation's catalog
// reads check each against the person's grants).
export const ANSWER_READS: readonly AnswerReadName[] = [
  'find_cr',
  'explain_cr',
  'cr_logs',
  'cr_transcript',
  'cr_documents',
  'cr_timing',
  'cr_audit',
  'cr_changes',
  'whats_waiting',
  'list_crs',
  'deployed',
  'deployment',
  'system_status',
  'subscriptions_list',
];

// What an answer reads through: Rogo's read tools by name, each answer the tool's JSON.
export interface AnswerReads {
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  // The tools these reads may make for the caller.
  readonly offered: ReadonlySet<string>;
}

// A refused answer: the code a host's errors carry (`NOT_OFFERED`, `SCHEMA_MISMATCH`,
// `VALIDATION_FAILED`) and the sentence.
export class AnswerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AnswerError';
  }
}

// What a host hands every answer besides its reads.
export interface AnswerSources {
  readonly context: () => Promise<AnswerContext>;
  // The edit clone's branches against a deployed commit; absent where there is no clone.
  readonly git?: (deploySha: string | null) => Promise<GitFacts>;
}

// One answer: its name, the skill it serves, its description and its run.
export interface AnswerSpec {
  readonly name: AnswerToolName;
  readonly skill: string;
  readonly description: string;
  run(args: Record<string, unknown>, reads: AnswerReads, sources: AnswerSources): Promise<string>;
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

// A read, parsed by its schema; a refusal or a mismatch names the tool and the api's commit.
async function read<N extends AnswerReadName>(
  reads: AnswerReads,
  tool: N,
  args: Record<string, unknown>,
  sha: string,
): Promise<ReturnType<Results[N]['parse']>> {
  let raw: unknown;
  try {
    raw = await reads.call(tool, args);
  } catch (error) {
    if (codeOf(error) === 'NOT_OFFERED') {
      throw new AnswerError('NOT_OFFERED', `${(error as Error).message} (api ${sha})`);
    }
    throw error;
  }
  // eslint-disable-next-line security/detect-object-injection -- `tool` is one of the map's own keys.
  const parsed = RESULTS[tool].safeParse(raw);
  if (!parsed.success) {
    throw new AnswerError(
      'SCHEMA_MISMATCH',
      `${tool} answered in a shape this bridge does not read (api ${sha}); update the edit clone or the api`,
    );
  }
  return parsed.data as ReturnType<Results[N]['parse']>;
}

// An optional read: null when the caller is not offered the tool.
async function maybe<N extends AnswerReadName>(
  reads: AnswerReads,
  tool: N,
  args: Record<string, unknown>,
  sha: string,
): Promise<ReturnType<Results[N]['parse']> | null> {
  if (!reads.offered.has(tool)) return null;
  return read(reads, tool, args, sha);
}

function numberOf(args: Record<string, unknown>): { number: number; repository: string | null } {
  const given = new Map(Object.entries(args));
  const number = Number(given.get('number'));
  if (!Number.isInteger(number) || number < 1) {
    throw new AnswerError('VALIDATION_FAILED', '`number` is a change request number (≥ 1)');
  }
  const repository = given.get('repository');
  return {
    number,
    repository:
      typeof repository === 'string' && repository.trim() !== '' ? repository.trim() : null,
  };
}

const LEAD =
  'Print the text this returns first, verbatim, in a code block; write nothing inside it.';

// A change request answer: the number found, then `body` for exactly one match; otherwise the
// block that says none or which.
function crAnswer(
  name: AnswerToolName,
  description: string,
  body: (reads: AnswerReads, match: FindCrMatch, ctx: AnswerContext) => Promise<string>,
): AnswerSpec {
  // eslint-disable-next-line security/detect-object-injection -- `name` is one of the table's own keys.
  const skill = ANSWER_SKILLS[name];
  return {
    name,
    skill,
    description,
    run: async (args, reads, sources) => {
      const { number, repository } = numberOf(args);
      const ctx = await sources.context();
      const found = await read(
        reads,
        'find_cr',
        { number, ...(repository !== null && { repository }) },
        ctx.apiSha,
      );
      const [only, ...more] = found.matches;
      if (only === undefined || more.length > 0) {
        return foundBlock(skill, ctx, number, repository, found);
      }
      return body(reads, only, ctx);
    },
  };
}

// Every answer, in the order the skills list them.
export const ANSWERS: readonly AnswerSpec[] = [
  crAnswer(
    'answer_cr_now',
    `How change request N is doing in this environment: state, step, what it waits on, next, PR, recent errors. ${LEAD}`,
    async (reads, match, ctx) => {
      const id = { changeRequestId: match.changeRequestId };
      const explained = await read(reads, 'explain_cr', id, ctx.apiSha);
      const logs = crNowReadsLogs(explained)
        ? await read(reads, 'cr_logs', { ...id, limit: 5 }, ctx.apiSha)
        : null;
      const transcript = await maybe(reads, 'cr_transcript', id, ctx.apiSha);
      return renderCrNow({ match, explained, logs, transcript }, ctx);
    },
  ),
  crAnswer(
    'answer_cr_reviews',
    `Why change request N's reviews pass or fail: what failed or parked it, each review step's documents and attempts. ${LEAD}`,
    async (reads, match, ctx) => {
      const id = { changeRequestId: match.changeRequestId };
      const explained = await read(reads, 'explain_cr', id, ctx.apiSha);
      const documents = await read(reads, 'cr_documents', id, ctx.apiSha);
      const timing = await maybe(reads, 'cr_timing', id, ctx.apiSha);
      return renderCrReviews({ match, explained, documents, timing }, ctx);
    },
  ),
  crAnswer(
    'answer_cr_timing',
    `Where change request N's time, tokens and money went, per activity. ${LEAD}`,
    async (reads, match, ctx) => {
      const id = { changeRequestId: match.changeRequestId };
      const timing = await read(reads, 'cr_timing', id, ctx.apiSha);
      const audit = await maybe(reads, 'cr_audit', id, ctx.apiSha);
      const transcript = await maybe(reads, 'cr_transcript', id, ctx.apiSha);
      return renderCrTiming({ match, timing, audit, transcript }, ctx);
    },
  ),
  crAnswer(
    'answer_cr_changes',
    `What change request N changed: its files and its pull request. ${LEAD}`,
    async (reads, match, ctx) => {
      const id = { changeRequestId: match.changeRequestId };
      const changes = await read(reads, 'cr_changes', id, ctx.apiSha);
      const explained = await maybe(reads, 'explain_cr', id, ctx.apiSha);
      return renderCrChanges({ match, changes, explained }, ctx);
    },
  ),
  crAnswer(
    'answer_cr_errors',
    `Change request N's warn and error log lines, grouped by service, message and error, each failed attempt once. ${LEAD}`,
    async (reads, match, ctx) => {
      const logs = await read(
        reads,
        'cr_logs',
        { changeRequestId: match.changeRequestId },
        ctx.apiSha,
      );
      return renderCrErrors({ match, logs }, ctx);
    },
  ),
  {
    name: 'answer_env',
    skill: ANSWER_SKILLS.answer_env,
    description: `What this environment runs and whether it can work: the deployed commit (its build date and description) against develop and main, the system status, the subscription slots. ${LEAD}`,
    run: async (_args, reads, sources) => {
      const ctx = await sources.context();
      const deployed = await maybe(reads, 'deployed', {}, ctx.apiSha);
      // One row a page: the running build is listed whatever the page (`runningOffPage`).
      const deployment =
        deployed === null ? null : await maybe(reads, 'deployment', { size: 1 }, ctx.apiSha);
      const status = await maybe(reads, 'system_status', {}, ctx.apiSha);
      const subscriptions = await maybe(reads, 'subscriptions_list', {}, ctx.apiSha);
      const git = sources.git === undefined ? null : await sources.git(deployed?.deploySha ?? null);
      return renderEnv({ deployed, deployment, status, subscriptions, git }, ctx);
    },
  },
  {
    name: 'answer_waiting',
    skill: ANSWER_SKILLS.answer_waiting,
    description: `What waits for a person in this environment, and what else is in flight. ${LEAD}`,
    run: async (args, reads, sources) => {
      const ctx = await sources.context();
      const customerId = new Map(Object.entries(args)).get('customerId');
      const scope = typeof customerId === 'string' && customerId !== '' ? { customerId } : {};
      const waiting = await read(reads, 'whats_waiting', scope, ctx.apiSha);
      const inFlight = await read(reads, 'list_crs', scope, ctx.apiSha);
      return renderWaiting({ waiting, inFlight }, ctx);
    },
  },
];

const BY_NAME = new Map<string, AnswerSpec>(ANSWERS.map((answer) => [answer.name, answer]));

/** One answer by its tool name. */
export function answerNamed(name: AnswerToolName): AnswerSpec {
  const found = BY_NAME.get(name);
  if (found === undefined) throw new Error(`no answer ${name}`);
  return found;
}

/** An answer's input as JSON Schema: what the editor bridge lists, from the catalog's own input. */
export function answerInputJsonSchema(name: AnswerToolName): {
  type: 'object';
  [key: string]: unknown;
} {
  // eslint-disable-next-line security/detect-object-injection -- `name` is one of the map's own keys.
  const schema = new Map(Object.entries(z.toJSONSchema(CR_ANSWER_TOOL_INPUTS[name])));
  schema.delete('$schema');
  return { ...Object.fromEntries(schema), type: 'object' };
}
