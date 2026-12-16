// H1 — a DECORATOR IHeadlessAgentRunner that records every headless run. Wraps the
// real ClaudeAgentSdkRunner, runs it for real, and tees the resulting RunResult
// to a keyed cassette on disk so a real (possibly failing) run becomes a
// deterministic, credential-free replay fixture. Transparent: the result is
// returned unchanged. Opt-in (CLAUDE_RUN_RECORD_DIR, resolved in wiring and
// INJECTED here — never read from env in this class). Mirrors C4's
// RecordingAgentSessionRunner.

import type { Logger } from '../../../../../logger.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../../../../core/ports/HeadlessAgentRunner.port.js';

import { cassetteKey, writeCassette } from './runCassette.js';

export class RecordingClaudeCodeRunner implements IHeadlessAgentRunner {
  constructor(
    private readonly inner: IHeadlessAgentRunner,
    private readonly dir: string,
    private readonly logger: Logger,
    // Injected so the class stays clock-free under test.
    private readonly now: () => string,
  ) {}

  async run(params: RunParams): Promise<RunResult> {
    const result = await this.inner.run(params);
    const key = cassetteKey(params);
    try {
      const file = writeCassette(this.dir, {
        version: 1,
        key,
        correlationId: params.correlationId,
        result,
        recordedAt: this.now(),
      });
      this.logger.info(
        { correlationId: params.correlationId, key, file, turns: result.turns.length },
        'claude.run.cassette.recorded',
      );
    } catch (error) {
      this.logger.warn(
        { correlationId: params.correlationId, key, error },
        'claude.run.cassette.record_failed',
      );
    }
    return result;
  }
}
