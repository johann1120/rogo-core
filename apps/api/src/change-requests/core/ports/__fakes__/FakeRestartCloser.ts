// An in-memory `IRestartCloser` for specs: it holds the open run conversations a spec gives it,
// and records each close it is asked for, in order.

import type { ClosedRuns, CloseEarlierRuns, IRestartCloser } from '../RestartCloser.port.js';

export class FakeRestartCloser implements IRestartCloser {
  readonly closes: CloseEarlierRuns[] = [];
  // The open run conversations a spec says an earlier run left, by change request.
  readonly open = new Map<string, string[]>();
  // What a close answers it closed.
  conversationIds: string[] = [];

  openRunConversations(changeRequestId: string): Promise<string[]> {
    return Promise.resolve([...(this.open.get(changeRequestId) ?? [])]);
  }

  closeEarlierRuns(input: CloseEarlierRuns): Promise<ClosedRuns> {
    this.closes.push(input);
    return Promise.resolve({ closed: {}, conversationIds: [...this.conversationIds] });
  }
}
