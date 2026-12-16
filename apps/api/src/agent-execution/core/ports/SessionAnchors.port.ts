// What clears a change request's headless session anchors (_plans/mvp-rework/01-session-resume.md,
// Decision 3, "Redo while parked"): a Redo starts every seat over, so each anchor of the CR is
// taken under its own session lease (a background acquire), cleared fenced, and let go. A key
// another driver still holds after the wait fails the redo's preparation closed
// (`SessionBusyError`); its retry tries again.
//
// The api and the worker register the one implementation; nothing wired is an error.

export interface ISessionAnchors {
  clearSteps(
    changeRequestId: string,
    stepPrefixes: readonly string[],
    beforeClear?: () => Promise<void>,
  ): Promise<number>;
  // Clears every session anchor of the change request; resolves with how many it cleared.
  clearChangeRequest(changeRequestId: string): Promise<number>;
}

let _impl: ISessionAnchors | undefined;

export function registerSessionAnchors(impl: ISessionAnchors): void {
  _impl = impl;
}

export function getSessionAnchors(): ISessionAnchors {
  if (_impl === undefined) {
    throw new Error(
      'No session anchors are wired (registerSessionAnchors): the api and the worker register the headless session driver.',
    );
  }
  return _impl;
}

export function resetSessionAnchors(): void {
  _impl = undefined;
}
