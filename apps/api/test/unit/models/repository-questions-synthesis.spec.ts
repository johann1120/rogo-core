import { afterEach, beforeEach, expect, it } from 'vitest';
import { configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import { synthesize } from '../../../src/models/core/repository-questions/synthesis.js';

let model: FakeModelCompletion;
beforeEach(() => {
  model = new FakeModelCompletion(new Map([['agent', { billed: false, tools: true }]]));
  registerModelCompletion(model);
  registerAskLog(new FakeAskLog());
  configureAsk({ defaultModel: null, timeoutMs: 20_000, captureContent: false });
});
afterEach(() => {
  resetModelCompletion();
  resetAskLog();
});
const request = {
  questionId: 'question',
  customerId: 'person',
  question: 'Where is language stored?',
  context: '',
  repositories: [],
  authorize: () => Promise.resolve(true),
  deadlineMs: Date.now() + 300_000,
};
const findings = ['profile', 'browser'].map((repositoryId, i) => ({
  repositoryId,
  revision: 'a',
  aliases: [],
  responsibilities: '',
  sessionId: 's',
  status: 'supported' as const,
  finding: i ? 'local' : 'remote',
  uncertainty: '',
  evidence: [{ path: 'index.ts', fromLine: 1, toLine: 1 }],
}));
it('preserves both sources of disagreement in a single answer', async () => {
  model.reply(
    JSON.stringify({
      claims: [{ kind: 'conflict', text: 'Local or remote depends on login.', sources: [1, 2] }],
    }),
  );
  expect(await synthesize(request, findings)).toContain('conflict [profile, browser]');
  expect(model.requests).toHaveLength(1);
});
it('refuses unsupported sources, omitted repositories and oversized input', async () => {
  model.reply(JSON.stringify({ claims: [{ kind: 'confirmed', text: 'Local', sources: [1, 3] }] }));
  await expect(synthesize(request, findings)).rejects.toThrow();
  await expect(synthesize({ ...request, context: 'x'.repeat(110_000) }, findings)).rejects.toThrow(
    /capacity/,
  );
  expect(model.requests).toHaveLength(1);
});

it('attributes uncertainty to the only repository without inventing a second source', async () => {
  model.reply(
    JSON.stringify({
      claims: [{ kind: 'missing', text: 'No evidence of a default.', sources: [1] }],
    }),
  );
  expect(await synthesize(request, findings.slice(0, 1))).toContain('missing [profile]');
  expect(model.requests).toHaveLength(1);
});
