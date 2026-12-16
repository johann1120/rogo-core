// Starts an intake that runs headless (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The headless path"): a short workflow of its own that runs the
// contract `cr_intake@1` once and ends `submitted` or `failed`. Implemented
// in `infrastructure/temporal/cr-intake/`, after the readiness check every
// start of new work makes.

import type { HeadlessIntakeInput } from '../headless-run.js';

export interface HeadlessIntakeLauncher {
  // One workflow per intake: launching an intake whose workflow runs is a
  // no-op.
  launch(input: HeadlessIntakeInput): Promise<void>;
}

let _impl: HeadlessIntakeLauncher | undefined;

export function registerHeadlessIntakeLauncher(impl: HeadlessIntakeLauncher): void {
  _impl = impl;
}

export function getHeadlessIntakeLauncher(): HeadlessIntakeLauncher {
  if (!_impl) {
    throw new Error('HeadlessIntakeLauncher not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetHeadlessIntakeLauncher(): void {
  _impl = undefined;
}
