// Deterministic, in-memory ITextCompletion. Keeps the default test suite
// hermetic — no SDK, no credentials, no network, no cost. Tests supply a
// handler that returns the completion text (or throws, to exercise a caller's
// fallback path); `calls` records every invocation so a test can assert the
// prompt carried the evidence it was supposed to.

import type {
  ITextCompletion,
  TextCompletionOptions,
} from '../../../../models/core/ports/TextCompletion.port.js';

export interface FakeCompletionCall {
  prompt: string;
  options: TextCompletionOptions;
}

export type FakeCompletionHandler = (call: FakeCompletionCall) => string | Promise<string>;

export class FakeTextCompletion implements ITextCompletion {
  public readonly calls: FakeCompletionCall[] = [];

  constructor(private handler: FakeCompletionHandler = () => '') {}

  setHandler(handler: FakeCompletionHandler): void {
    this.handler = handler;
  }

  async complete(prompt: string, options: TextCompletionOptions): Promise<string> {
    const call: FakeCompletionCall = { prompt, options };
    this.calls.push(call);
    return await this.handler(call);
  }
}
