import {
  type EarlyUpdateDeps,
  type EarlyUpdateInput,
  earlyUpdate,
} from '../../../core/pipeline/early-update.js';
import { withActivity } from './_correlation.js';

export interface EarlyUpdateFnInput extends EarlyUpdateInput {
  correlationId: string;
}

export function makeEarlyUpdateFn(ports: EarlyUpdateDeps) {
  return function earlyUpdateFn(input: EarlyUpdateFnInput) {
    return withActivity(input.correlationId, () => earlyUpdate(input, ports));
  };
}
