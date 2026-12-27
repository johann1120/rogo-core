import {
  type NeedsWriter,
  type NeedsWriterScope,
  type NeedsWriterUnavailable,
  NeedsWriterUnavailableError,
} from '../NeedsWriter.port.js';

type Reply = (prompt: string, scope: NeedsWriterScope) => string;

export class FakeNeedsWriter implements NeedsWriter {
  readonly calls: { prompt: string; scope: NeedsWriterScope }[] = [];
  private unavailable: { reason: NeedsWriterUnavailable; detail: string } | null = null;

  constructor(private reply: Reply) {}

  setReply(reply: Reply): void {
    this.reply = reply;
    this.unavailable = null;
  }

  setUnavailable(reason: NeedsWriterUnavailable, detail: string): void {
    this.unavailable = { reason, detail };
  }

  write(prompt: string, scope: NeedsWriterScope): Promise<string> {
    this.calls.push({ prompt, scope });
    if (this.unavailable !== null) {
      return Promise.reject(
        new NeedsWriterUnavailableError(this.unavailable.reason, this.unavailable.detail),
      );
    }
    return Promise.resolve(this.reply(prompt, scope));
  }
}
