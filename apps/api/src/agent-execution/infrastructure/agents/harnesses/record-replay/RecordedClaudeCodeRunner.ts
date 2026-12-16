// H1 — a REPLAY IHeadlessAgentRunner: looks up the cassette whose key matches the
// run's behaviour-determining inputs and returns its recorded RunResult, with
// NO SDK and NO credentials. The deterministic, $0 repro of a real run.
//
// Explicit, no silent fallback (the rule): a cassette MISS throws rather than
// quietly calling a live model — the whole point of replay is determinism, so a
// missing recording is a loud error, not a degrade-to-live. Selected by
// CLAUDE_RUN_REPLAY_DIR (resolved in wiring; mutually exclusive with record).

import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../../../../core/ports/HeadlessAgentRunner.port.js';

import { cassetteKey, readCassette } from './runCassette.js';

export class RecordedClaudeCodeRunner implements IHeadlessAgentRunner {
  constructor(private readonly dir: string) {}

  // async so a cassette miss surfaces as a rejected promise (the caller awaits),
  // not a synchronous throw.
  run(params: RunParams): Promise<RunResult> {
    const key = cassetteKey(params);
    const cassette = readCassette(this.dir, key);
    if (cassette === null) {
      return Promise.reject(
        new Error(
          `CLAUDE_RUN_REPLAY: no cassette for key ${key} in ${this.dir} ` +
            `(activityType prompt/model/options changed, or it was never recorded). ` +
            `Replay does not fall back to a live model.`,
        ),
      );
    }
    return Promise.resolve(cassette.result);
  }
}
