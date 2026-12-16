// Deterministic, in-memory IVerificationRunner. Keeps the default test suite
// hermetic — no subprocess, no toolchain. Tests supply a handler returning a
// Partial<VerificationResult> per call; `calls` records every invocation so a
// test can assert which worktree was verified. Mirrors FakeClaudeCodeRunner.

import type {
  IVerificationRunner,
  VerificationResult,
  VerifyOptions,
} from '../../../../change-requests/core/ports/VerificationRunner.port.js';

export type FakeVerifyHandler = (
  worktreePath: string,
  options: VerifyOptions | undefined,
) => Partial<VerificationResult>;

export class FakeVerificationRunner implements IVerificationRunner {
  public readonly calls: { worktreePath: string; options: VerifyOptions | undefined }[] = [];
  private handler: FakeVerifyHandler;

  constructor(handler?: FakeVerifyHandler) {
    // Default: nothing to run, said by a named skip — zero checks without one is never a pass
    // (run-logging 7.1), as the real runner's contract now reads.
    this.handler =
      handler ?? (() => ({ packageManager: null, checks: [], skipped: 'no checks detected' }));
  }

  setHandler(handler: FakeVerifyHandler): void {
    this.handler = handler;
  }

  verify(worktreePath: string, options?: VerifyOptions): Promise<VerificationResult> {
    this.calls.push({ worktreePath, options });
    const partial = this.handler(worktreePath, options);
    return Promise.resolve({
      packageManager: partial.packageManager ?? null,
      checks: partial.checks ?? [],
      ...(partial.skipped !== undefined && { skipped: partial.skipped }),
      // What a guarded run wrote and put back — only when the handler says so.
      ...(partial.writes !== undefined && { writes: partial.writes }),
    });
  }
}
