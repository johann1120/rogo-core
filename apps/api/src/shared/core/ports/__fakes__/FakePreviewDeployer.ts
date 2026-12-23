// Deterministic, in-memory IPreviewDeployer. Keeps the default test suite
// hermetic — no subprocess, no ssh, no docker. Tests supply a handler
// returning a Partial<PreviewDeployResult> per call; `calls` records every
// invocation so a test can assert which worktree/slot was deployed. Mirrors
// FakeVerificationRunner.

import type {
  AfterMergeResult,
  IPreviewDeployer,
  PreviewDeployOptions,
  PreviewDeployResult,
  PreviewStopResult,
} from '../../../../change-requests/core/ports/PreviewDeployer.port.js';

export type FakeDeployHandler = (
  worktreePath: string,
  opts: PreviewDeployOptions,
) => Partial<PreviewDeployResult>;

export class FakePreviewDeployer implements IPreviewDeployer {
  public readonly calls: { worktreePath: string; opts: PreviewDeployOptions }[] = [];
  public readonly stops: { worktreePath: string; opts: PreviewDeployOptions }[] = [];
  // What a `stop` reports; a test makes it throw to prove cleanup goes on.
  public stopResult: (opts: PreviewDeployOptions) => PreviewStopResult = (opts) => ({
    command: opts.command.join(' '),
    exitCode: 0,
    outputTail: '',
  });
  public readonly afterMerges: { worktreePath: string; opts: PreviewDeployOptions }[] = [];
  public afterMergeResult: (opts: PreviewDeployOptions) => AfterMergeResult = (opts) => ({
    command: opts.command.join(' '),
    exitCode: 0,
    outputTail: '',
  });
  private handler: FakeDeployHandler;

  constructor(handler?: FakeDeployHandler) {
    // Default: a clean deploy at the resolved slot's port.
    this.handler =
      handler ??
      ((_worktreePath, opts) => ({
        previewUrl: `http://preview.test:${String(opts.slot.port)}`,
      }));
  }

  setHandler(handler: FakeDeployHandler): void {
    this.handler = handler;
  }

  deploy(worktreePath: string, opts: PreviewDeployOptions): Promise<PreviewDeployResult> {
    this.calls.push({ worktreePath, opts });
    const partial = this.handler(worktreePath, opts);
    return Promise.resolve({
      previewUrl: partial.previewUrl ?? null,
      command: partial.command ?? opts.command.join(' '),
      exitCode: partial.exitCode ?? 0,
      outputTail: partial.outputTail ?? '',
      ...(partial.skipped !== undefined && { skipped: partial.skipped }),
    });
  }

  stop(worktreePath: string, opts: PreviewDeployOptions): Promise<PreviewStopResult> {
    this.stops.push({ worktreePath, opts });
    return Promise.resolve(this.stopResult(opts));
  }

  afterMerge(worktreePath: string, opts: PreviewDeployOptions): Promise<AfterMergeResult> {
    this.afterMerges.push({ worktreePath, opts });
    return Promise.resolve(this.afterMergeResult(opts));
  }
}
