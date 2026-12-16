import {
  type TakeTargetDeps,
  type TakeTargetInput,
  takeTarget,
} from '../../../core/pipeline/take-target.js';
import { withActivity } from './_correlation.js';

export interface TakeTargetFnInput extends TakeTargetInput {
  correlationId: string;
}

// Before a CR-level activity row: the doers that declare `takesTargetFirst` take the latest target
// branch in (`core/pipeline/take-target.ts`); every other type answers `not_asked`.
export function makeTakeTargetFn(ports: TakeTargetDeps) {
  return function takeTargetFn(input: TakeTargetFnInput) {
    return withActivity(input.correlationId, () => takeTarget(input, ports));
  };
}
