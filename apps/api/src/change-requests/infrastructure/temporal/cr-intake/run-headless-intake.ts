// The headless intake's one activity (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): the run is change request intake's own (`runHeadlessIntake`),
// over its ports; the worker registers them in `wiring.ts` as the api does.

import {
  type HeadlessIntakeInput,
  type HeadlessIntakeResult,
  runHeadlessIntake,
} from '../../../core/cr-intake/headless-run.js';

export function runHeadlessIntakeFn(input: HeadlessIntakeInput): Promise<HeadlessIntakeResult> {
  return runHeadlessIntake(input);
}

export type {
  HeadlessIntakeInput,
  HeadlessIntakeResult,
} from '../../../core/cr-intake/headless-run.js';
