import { AgentCannotWorkActivityError } from '../../../../shared/core/domain/errors.js';

export class FlowRefusedError extends AgentCannotWorkActivityError {
  constructor(activityType: string, reason: string) {
    super(activityType, reason);
    this.name = 'FlowRefusedError';
  }
}
