// The Dispatcher's pause and resume in memory: every signal it is asked to send, by whom, in
// order; `refuse` makes the checks refuse (nothing sent), `fail` makes the signal itself fail.

import type {
  ControlSent,
  DesignRedoStep,
  IDispatcherControl,
  ReleaseControlOptions,
  ResumeRefusal,
} from '../../../../dispatch/core/ports/DispatcherControl.port.js';

export interface DispatcherControlCall {
  readonly signal: 'pause' | 'resume';
  readonly changeRequestId: string;
  readonly by: string;
}

export interface ReleaseCall {
  readonly changeRequestId: string;
  readonly by: string;
  readonly options: ReleaseControlOptions;
}

export interface DesignRedoCall {
  readonly changeRequestId: string;
  readonly step: DesignRedoStep;
  readonly by: string;
  readonly note: string | null;
}

export class FakeDispatcherControl implements IDispatcherControl {
  readonly sent: DispatcherControlCall[] = [];
  // The releases and design redos it was asked for (_plans/mvp-rework/10-cr-orchestration.md), in
  // order; `refuseRelease` / `refuseRedo` refuse them (nothing recorded as sent).
  readonly releases: ReleaseCall[] = [];
  readonly redos: DesignRedoCall[] = [];
  refuseRelease: string | null = null;
  // With `refuseRelease`: the refusal's detail, as the release admission gives it.
  refuseReleaseDetail: Readonly<Record<string, unknown>> | undefined = undefined;
  refuseRedo: string | null = null;
  refuse: string | null = null;
  // With `refuse`: the refusal says the run is not paused (a resume's).
  notPaused = false;
  fail: Error | null = null;

  pause(changeRequestId: string, by: string): Promise<ControlSent> {
    return this.send({ signal: 'pause', changeRequestId, by });
  }

  resume(changeRequestId: string, by: string): Promise<ControlSent> {
    return this.send({ signal: 'resume', changeRequestId, by });
  }

  // What a resume would meet: `refuse` (with `notPaused`), never `fail` — nothing is sent.
  resumable(_changeRequestId: string): Promise<ResumeRefusal> {
    if (this.refuse === null) return Promise.resolve(null);
    return Promise.resolve(
      this.notPaused ? { refused: this.refuse, notPaused: true } : { refused: this.refuse },
    );
  }

  release(
    changeRequestId: string,
    by: string,
    options: ReleaseControlOptions,
  ): Promise<ControlSent> {
    if (this.fail !== null) return Promise.reject(this.fail);
    if (this.refuseRelease !== null) {
      return Promise.resolve({
        sent: false,
        refused: this.refuseRelease,
        ...(this.refuseReleaseDetail === undefined ? {} : { detail: this.refuseReleaseDetail }),
      });
    }
    this.releases.push({ changeRequestId, by, options });
    return Promise.resolve({ sent: true });
  }

  redoDesign(
    changeRequestId: string,
    step: DesignRedoStep,
    by: string,
    note: string | null,
  ): Promise<ControlSent> {
    if (this.fail !== null) return Promise.reject(this.fail);
    if (this.refuseRedo !== null) return Promise.resolve({ sent: false, refused: this.refuseRedo });
    this.redos.push({ changeRequestId, step, by, note });
    return Promise.resolve({ sent: true });
  }

  private send(call: DispatcherControlCall): Promise<ControlSent> {
    if (this.fail !== null) return Promise.reject(this.fail);
    if (this.refuse !== null) {
      return Promise.resolve(
        this.notPaused
          ? { sent: false, refused: this.refuse, notPaused: true }
          : { sent: false, refused: this.refuse },
      );
    }
    this.sent.push(call);
    return Promise.resolve({ sent: true });
  }
}
