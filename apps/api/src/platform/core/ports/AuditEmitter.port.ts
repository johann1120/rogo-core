// The audit channel — Layer 1 of the audit pipeline (audit-pipeline plan).
// Core hands a fact to `emit`; the adapter stamps the envelope and writes one
// log line with `kind: 'audit'`. Nothing in the pipeline reads it back: the
// admin system consumes the line downstream, and the pipeline never depends
// on it having arrived.
//
// Synchronous and it NEVER throws — an emitter that could fail a step would
// make the record part of the work instead of a witness to it.

import type { AuditEventInput } from '@rogo/audit-events';

import { getLogger } from '../../../logger.js';

export interface IAuditEmitter {
  emit(event: AuditEventInput): void;
}

let _impl: IAuditEmitter | undefined;

export function registerAuditEmitter(impl: IAuditEmitter): void {
  _impl = impl;
}

export function getAuditEmitter(): IAuditEmitter {
  if (!_impl) {
    throw new Error('IAuditEmitter not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetAuditEmitter(): void {
  _impl = undefined;
}

/**
 * Emit a fact, and never fail the caller (_plans/cr-retro/detailed-design.md §4): an
 * emitter that is not wired (a script, a partly wired test) or that throws despite its
 * contract is swallowed here. Every emitter the CR retrospective added goes through this
 * — the record is a witness to the work, never part of it.
 */
export function emitAudit(event: AuditEventInput): void {
  if (_impl === undefined) {
    // Unwired: said once per process, never per fact (run-logging 14.3).
    if (!unwiredSaid) {
      unwiredSaid = true;
      getLogger().warn({ type: event.type }, 'audit.emitter_unavailable');
    }
    return;
  }
  try {
    _impl.emit(event);
    if (failedEmits > 0) {
      getLogger().info({ failedEmits }, 'audit.emit.recovered');
      failedEmits = 0;
    }
  } catch (error: unknown) {
    // Nothing about the record may fail the work. Logged on the change, with the count: the
    // first failure, then the recovery ("Repeats").
    failedEmits += 1;
    if (failedEmits === 1) getLogger().warn({ err: error, type: event.type }, 'audit.emit.failed');
  }
}

let unwiredSaid = false;
let failedEmits = 0;
