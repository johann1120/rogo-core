// Records every emitted fact, in order, so a test can assert what the step
// told the record — and that it told it before the model saw the prompt.

import type { AuditEventInput } from '@rogo/audit-events';

import type { IAuditEmitter } from '../../../../platform/core/ports/AuditEmitter.port.js';

export class FakeAuditEmitter implements IAuditEmitter {
  readonly events: AuditEventInput[] = [];

  emit(event: AuditEventInput): void {
    this.events.push(event);
  }

  ofType<T extends AuditEventInput['type']>(type: T): Extract<AuditEventInput, { type: T }>[] {
    return this.events.filter(
      (event): event is Extract<AuditEventInput, { type: T }> => event.type === type,
    );
  }

  clear(): void {
    this.events.length = 0;
  }
}
