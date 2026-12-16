// A delivery's POST (_plans/cr-retro/improvement-bot.md, 2.4): the body and headers exactly as the
// dispatcher signed them, no redirect followed (a redirect is an answer, not a delivery), cut off
// at the timeout. Any status is returned; a network error or the timeout throws. A refusal's body
// is read up to `ANSWER_BODY_MAX_BYTES`, for the failure's line (run-logging 12.2); a 2xx
// answer's is not read.

import { getLogger } from '../../../../logger.js';
import type {
  HookAnswer,
  HookRequest,
  HookSender,
} from '../../../core/bot-hooks/ports/HookSender.port.js';

// Enough for an error page's message; the dispatcher's line bounds it again (failureEvidence).
const ANSWER_BODY_MAX_BYTES = 8 * 1024;

export class HttpHookSender implements HookSender {
  async send(request: HookRequest): Promise<HookAnswer> {
    const response = await fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(request.timeoutMs),
    });
    if (response.status >= 200 && response.status < 300) {
      await response.body?.cancel().catch((error: unknown) => {
        getLogger().debug({ err: error }, 'bot_hooks.answer.cancel_failed');
      });
      return { status: response.status };
    }
    const body = await readBounded(response);
    return { status: response.status, ...(body !== undefined && { body }) };
  }
}

// The answer's first bytes as text, the rest left unread. A body that cannot be read is no body:
// the status is the answer, and the read's failure is logged.
// The reader's two calls this needs, named here: the api's lib has no DOM stream types.
interface BodyReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
}

async function readBounded(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader() as BodyReader | undefined;
  if (reader === undefined) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < ANSWER_BODY_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done || value === undefined) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch (error) {
    getLogger().debug({ err: error }, 'bot_hooks.answer.unread');
  } finally {
    await reader.cancel().catch((error: unknown) => {
      getLogger().debug({ err: error }, 'bot_hooks.answer.cancel_failed');
    });
  }
  if (chunks.length === 0) return undefined;
  return Buffer.concat(chunks).subarray(0, ANSWER_BODY_MAX_BYTES).toString('utf8');
}
