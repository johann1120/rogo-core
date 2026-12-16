// The audit emitter (audit-pipeline Phase 2, Layer 1): stamps the envelope
// around a fact and writes it as ONE pino line with `kind: 'audit'`. Alloy
// routes on that label; the admin service parses the line with the same
// `@rogo/audit-events` schema this file builds against.
//
// What the emitter stamps and where it comes from:
//   eventId        minted here — the admin's global dedup key
//   occurredAt     the injected clock (wall clock in production)
//   correlationId  the caller's, else the ALS correlation frame's, else absent
//   traceId/spanId the active OTel span, when there is one (OTel off → none)
//   source         `service` + `process` from the constructor — both
//                  processes log `service: "rogo-api"`, so the process can
//                  never be inferred from the line — plus the deploy SHA and
//                  the stack (`ROGO_STACK`, the compose project)
//
// Synchronous, and it never throws: a failure to write the record is logged
// as a warning and the step goes on. The record is a witness to the work,
// not part of it.

import { randomUUID } from 'node:crypto';

import { isSpanContextValid, type SpanContext, trace } from '@opentelemetry/api';
import { type AuditEventInput, SCHEMA_VERSION } from '@rogo/audit-events';
import { correlationStore, getAuditLogger, type Logger } from '../../../logger.js';
import type { IAuditEmitter } from '../../core/ports/AuditEmitter.port.js';

export interface PinoAuditEmitterOptions {
  process: 'api' | 'worker';
  // `DEPLOY_SHA` — absent when the process does not know it.
  deploySha?: string;
  // `ROGO_STACK` — the compose project; absent when the process was not told.
  stack?: string;
  service?: string;
  // Seams for the unit test; production takes the defaults.
  logger?: Pick<Logger, 'info' | 'warn'>;
  now?: () => Date;
  activeSpanContext?: () => SpanContext | undefined;
  correlationId?: () => string | undefined;
}

export class PinoAuditEmitter implements IAuditEmitter {
  private readonly process: 'api' | 'worker';
  private readonly deploySha: string | undefined;
  private readonly stack: string | undefined;
  private readonly service: string;
  private readonly logger: Pick<Logger, 'info' | 'warn'>;
  private readonly now: () => Date;
  private readonly activeSpanContext: () => SpanContext | undefined;
  private readonly ambientCorrelationId: () => string | undefined;

  constructor(options: PinoAuditEmitterOptions) {
    this.process = options.process;
    this.deploySha = options.deploySha;
    this.stack = options.stack;
    this.service = options.service ?? 'rogo-api';
    this.logger = options.logger ?? getAuditLogger();
    this.now = options.now ?? (() => new Date());
    this.activeSpanContext =
      options.activeSpanContext ?? (() => trace.getActiveSpan()?.spanContext());
    this.ambientCorrelationId =
      options.correlationId ?? (() => correlationStore.getStore()?.correlationId);
  }

  emit(event: AuditEventInput): void {
    try {
      this.logger.info(this.envelope(event), `audit ${event.type}`);
    } catch (error) {
      try {
        this.logger.warn({ err: error, type: event.type }, 'audit.emit_failed');
      } catch {
        // silent-catch-ok: the logger itself is down; there is nothing left to tell
      }
    }
  }

  private envelope(event: AuditEventInput): Record<string, unknown> {
    const span = this.activeSpanContext();
    const correlationId = event.correlationId ?? this.ambientCorrelationId();
    return {
      schemaVersion: SCHEMA_VERSION,
      eventId: randomUUID(),
      type: event.type,
      occurredAt: this.now().toISOString(),
      subject: event.subject,
      ...(span !== undefined &&
        isSpanContextValid(span) && { traceId: span.traceId, spanId: span.spanId }),
      ...(correlationId !== undefined && { correlationId }),
      source: {
        service: this.service,
        process: this.process,
        ...(this.deploySha !== undefined && { deploySha: this.deploySha }),
        ...(this.stack !== undefined && { stack: this.stack }),
      },
      payload: event.payload,
    };
  }
}
