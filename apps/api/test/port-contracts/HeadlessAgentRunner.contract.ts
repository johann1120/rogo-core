import { describe, expect, it } from 'vitest';

import {
  freshOf,
  type IHeadlessAgentRunner,
  ResumeRefusedError,
  type RunParams,
  type RunSessionStarted,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';

export interface HeadlessAgentRunnerContractHarness {
  runner: IHeadlessAgentRunner;
  forget(providerSessionId: string): Promise<void>;
  params(over?: Partial<RunParams>): RunParams;
}

function recorder() {
  const started: RunSessionStarted[] = [];
  return {
    started,
    onSessionStarted: (session: RunSessionStarted) => {
      started.push(session);
      return Promise.resolve();
    },
  };
}

export function describeHeadlessAgentRunnerContract(
  name: string,
  factory: () => Promise<HeadlessAgentRunnerContractHarness>,
): void {
  describe(`HeadlessAgentRunner contract, resumed — ${name}`, () => {
    it('names its session to onSessionStarted, and a resume names the one it resumed', async () => {
      const h = await factory();
      const first = recorder();
      const ran = await h.runner.run(h.params({ onSessionStarted: first.onSessionStarted }));
      expect(first.started).toHaveLength(1);
      expect(first.started[0]?.providerSessionId).toBe(ran.sessionId);

      const second = recorder();
      await h.runner.run(
        h.params({ resume: ran.sessionId, onSessionStarted: second.onSessionStarted }),
      );
      expect(second.started.map((s) => s.providerSessionId)).toEqual([ran.sessionId]);
    });

    it('refuses a resume it cannot open before any session starts', async () => {
      const h = await factory();
      const ran = await h.runner.run(h.params());
      await h.forget(ran.sessionId);
      const seen = recorder();
      const refused = h.runner.run(
        h.params({ resume: ran.sessionId, onSessionStarted: seen.onSessionStarted }),
      );
      await expect(refused).rejects.toBeInstanceOf(ResumeRefusedError);
      await expect(refused).rejects.toMatchObject({ providerSessionId: ran.sessionId });
      expect(seen.started).toEqual([]);
    });

    it('runs the same params fresh after a refusal, on the fresh brief', async () => {
      const h = await factory();
      const ran = await h.runner.run(h.params());
      await h.forget(ran.sessionId);
      const resumed = h.params({
        resume: ran.sessionId,
        prompt: 'next round',
        freshPrompt: 'the whole brief',
      });
      await expect(h.runner.run(resumed)).rejects.toBeInstanceOf(ResumeRefusedError);
      const fresh = freshOf(resumed);
      expect(fresh).toMatchObject({ prompt: 'the whole brief' });
      expect(fresh.resume).toBeUndefined();
      expect(fresh.freshPrompt).toBeUndefined();
      const seen = recorder();
      const again = await h.runner.run({ ...fresh, onSessionStarted: seen.onSessionStarted });
      expect(seen.started).toHaveLength(1);
      expect(again.stopReason).toBe('end_turn');
    });
  });
}
