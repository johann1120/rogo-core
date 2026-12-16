// ITextCompletion over the Claude Agent SDK's `query()`, reached through
// `./sdk.js` like every other Claude adapter.
//
// Deliberately minimal and read-only: `bypassPermissions` with every action
// tool disallowed, so the model can only answer in text. The prompt carries
// everything it needs.
//
// Credentials: a caller must declare the subscription (llm-provider-design
// D13); anything else is refused. The live `harnesses.claudeCode.useApiKey`
// switch may put the call on `ANTHROPIC_API_KEY` instead (`claudeCredential`),
// only for a use (`options.apiKeyUse`) `harnesses.claudeCode.apiKeyFor` lists.
// `buildSubprocessEnv` injects that one credential and strips the rest, so
// nothing else on the box reaches the subprocess. It throws when that
// credential is unset — no fallback. A call on the key refused for its credit
// balance turns the switch off and fails, so the next call is on the
// subscription. Any run the model ended as failed throws, on either credential:
// its text is evidence, never an answer (run-logging 2.7).

import { getLogger } from '../../../../../logger.js';
import {
  type ITextCompletion,
  TextCompletionFailedError,
  type TextCompletionOptions,
} from '../../../../../models/core/ports/TextCompletion.port.js';
import { type RunIds, withRunContext } from '../../../../../run-context.js';
import {
  assertClaudeSubscription,
  buildSubprocessEnv,
  claudeCredential,
  isCreditBalanceLow,
  loadSdk,
  logClaudeCredential,
  type SdkMessage,
  subagentCaps,
  turnOffClaudeApiKey,
} from './sdk.js';

// A text-only run has nothing to do with the filesystem, the network or the
// shell, so it loads NO built-in tools at all. `tools: []` is the option that
// actually removes them — `disallowedTools` would only have hidden the ones
// named, leaving every unnamed (and every future) tool loaded.
const NO_TOOLS: string[] = [];

// How a call ended, on its `text_completion.done` line.
type CompletionOutcome = 'ok' | 'failed' | 'refused_credit' | 'threw';

export class ClaudeTextCompletion implements ITextCompletion {
  // In the caller's run frame, with the ids it names laid over it (run-logging 2.7).
  complete(prompt: string, options: TextCompletionOptions): Promise<string> {
    const ids: RunIds = {
      ...(options.changeRequestId !== undefined && { changeRequestId: options.changeRequestId }),
      ...(options.activityRecordId !== undefined && { activityRecordId: options.activityRecordId }),
    };
    return withRunContext(ids, () => this.completed(prompt, options));
  }

  // One `text_completion.done` line per call (info): purpose, model, credential, duration,
  // outcome, and the run's tokens and cost when it reported them (run-logging 2.7).
  private async completed(prompt: string, options: TextCompletionOptions): Promise<string> {
    assertClaudeSubscription(options.authMode);
    const started = Date.now();
    const call: CallState = { credential: null, outcome: 'threw', folded: null };
    try {
      return await this.run(prompt, options, call);
    } finally {
      const { folded } = call;
      getLogger().info(
        {
          purpose: options.purpose ?? null,
          model: options.model,
          credential: call.credential,
          outcome: call.outcome,
          durationMs: Date.now() - started,
          ...(folded !== null && {
            replyBytes: Buffer.byteLength(folded.text),
            subtype: folded.subtype,
            inputTokens: folded.inputTokens,
            outputTokens: folded.outputTokens,
            costUsd: folded.costUsd,
          }),
        },
        'text_completion.done',
      );
    }
  }

  // The run, recording on `call` how far it got. A failed run's text is never the answer: it
  // throws `TextCompletionFailedError` with the text as `evidence`, on either credential.
  private async run(
    prompt: string,
    options: TextCompletionOptions,
    call: CallState,
  ): Promise<string> {
    const sdk = await loadSdk();
    const caps = await subagentCaps();
    const credential = await claudeCredential(options.apiKeyUse);
    call.credential = credential;
    logClaudeCredential(getLogger(), {
      surface: 'completion',
      use: options.apiKeyUse,
      credential,
    });
    const stream = sdk.query({
      prompt,
      options: {
        model: options.model,
        permissionMode: 'bypassPermissions',
        tools: NO_TOOLS,
        env: buildSubprocessEnv(caps, credential),
      },
    });

    let folded: Folded;
    try {
      folded = await foldText(stream);
    } catch (error) {
      if (credential === 'api_key' && isCreditBalanceLow(String(error))) {
        await turnOffClaudeApiKey();
      }
      throw error;
    }
    call.folded = folded;
    if (!folded.failed) {
      call.outcome = 'ok';
      return folded.text;
    }
    const refusedCredit = credential === 'api_key' && isCreditBalanceLow(folded.text);
    if (refusedCredit) await turnOffClaudeApiKey();
    call.outcome = refusedCredit ? 'refused_credit' : 'failed';
    throw new TextCompletionFailedError(failureMessage(refusedCredit, folded.subtype), {
      model: options.model,
      subtype: folded.subtype,
      text: failureText(folded),
    });
  }
}

interface CallState {
  credential: Awaited<ReturnType<typeof claudeCredential>> | null;
  outcome: CompletionOutcome;
  folded: Folded | null;
}

function failureMessage(refusedCredit: boolean, subtype: string | null): string {
  if (refusedCredit) return 'Claude text completion refused on the API key for its credit balance';
  if (subtype === null) return 'Claude text completion failed';
  return `Claude text completion failed (${subtype})`;
}

interface Folded {
  text: string;
  failed: boolean;
  // The result frame's subtype, and the failure messages an error result carries.
  subtype: string | null;
  errors: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

// What a failed run is judged on: its text, else the result's own failure messages.
function failureText(folded: Folded): string {
  return folded.text === '' ? folded.errors.join('\n') : folded.text;
}

// The result frame's text wins when present; otherwise the last assistant turn's text. Same fold
// both previous call sites did by hand. `failed`: an assistant turn flagged `error`, or a result
// flagged `is_error`.
async function foldText(stream: AsyncIterable<SdkMessage>): Promise<Folded> {
  const folded: Folded = {
    text: '',
    failed: false,
    subtype: null,
    errors: [],
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
  };
  for await (const message of stream) {
    const read = readMessage(message);
    if (read.text) folded.text = read.text;
    if (read.failed) folded.failed = true;
    if (message.type === 'result') {
      folded.subtype = message.subtype ?? null;
      folded.errors = message.errors ?? [];
      folded.inputTokens = message.usage?.input_tokens ?? null;
      folded.outputTokens = message.usage?.output_tokens ?? null;
      folded.costUsd = message.total_cost_usd ?? null;
    }
  }
  return folded;
}

function readMessage(message: SdkMessage): { text: string; failed: boolean } {
  if (message.type === 'assistant') {
    const text = (message.message?.content ?? [])
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('\n');
    return { text, failed: message.error !== undefined };
  }
  if (message.type === 'result') {
    return { text: message.result ?? '', failed: message.is_error === true };
  }
  return { text: '', failed: false };
}
