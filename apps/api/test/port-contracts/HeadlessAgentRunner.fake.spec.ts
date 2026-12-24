import { FakeClaudeCodeRunner } from '../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';

import { describeHeadlessAgentRunnerContract } from './HeadlessAgentRunner.contract.js';

describeHeadlessAgentRunnerContract('FakeClaudeCodeRunner', () => {
  const runner = new FakeClaudeCodeRunner();
  return Promise.resolve({
    runner,
    forget: (providerSessionId) => {
      runner.forget(providerSessionId);
      return Promise.resolve();
    },
    params: (over = {}) => ({
      prompt: 'go',
      cwd: '/wt',
      model: 'claude-sonnet-5-5',
      authMode: 'none',
      ...over,
    }),
  });
});
