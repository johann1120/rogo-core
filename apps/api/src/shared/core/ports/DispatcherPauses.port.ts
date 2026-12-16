// Which change requests the Dispatcher paused itself, and what each waits for
// (_plans/dispatcher-keeps-work-moving.md 5.3): so a read tool says "paused by the Dispatcher:
// <reason>" with the action that clears it, and "paused by a person" only for a person's pause.
// Dispatch owns the record (`dispatch.pauses`); change-requests and work-tracking read it here.

export interface DispatcherPauseFact {
  readonly changeRequestId: string;
  // The change requests it waits for; empty when only what landed since its basis holds it (it
  // waits for its design's redo).
  readonly waitsFor: readonly string[];
  readonly pausedAt: Date;
}

export interface IDispatcherPauses {
  // The live (not resumed) Dispatcher pauses among these change requests, by id.
  liveOf(changeRequestIds: readonly string[]): Promise<ReadonlyMap<string, DispatcherPauseFact>>;
}

let _impl: IDispatcherPauses | undefined;

export function registerDispatcherPauses(impl: IDispatcherPauses): void {
  _impl = impl;
}

// Unwired (a test, a script): no Dispatcher pause is known, and a pause reads as a person's.
export function getDispatcherPauses(): IDispatcherPauses {
  return _impl ?? { liveOf: () => Promise.resolve(new Map()) };
}

export function resetDispatcherPauses(): void {
  _impl = undefined;
}

// Why the Dispatcher holds it, in words, with what clears it.
export function dispatcherPauseWords(waitsFor: readonly string[]): {
  readonly reason: string;
  readonly clears: string;
} {
  if (waitsFor.length === 0) {
    return {
      reason: 'what landed since its basis waits for its design to be redone with main taken in',
      clears:
        '`next_to_run` redoes its design by itself at the design stage; once its code is committed a person approves that redo (`next_to_run`, or Redo… on its page)',
    };
  }
  return {
    reason: `it overlaps ${waitsFor.join(', ')}, which ${waitsFor.length === 1 ? 'runs' : 'run'} first`,
    clears:
      'It resumes once that work merges or ends, or a person lets them run together (`allow_together`), or a person resumes it (Resume on its page) to run it beside that work anyway',
  };
}
