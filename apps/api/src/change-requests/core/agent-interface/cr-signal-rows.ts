// The change request interface's view of the shared signal outbox
// (platform/core/agent-signals/SignalOutbox.port.ts; _plans/change-request-agent-interface.md,
// 5.3): its rows are the `cr.signal.*` ones, about a change request, typed with `CrSignalType`
// and `CrSignalData`. The relay, the watch and `recent_signals` read only these; the outbox's
// `work.signal.*` rows belong to the work tracking interface.

import type { CrSignalType } from '@rogo/api-schemas';

import type {
  NewSignal,
  SignalRow,
  SignalSubject,
} from '../../../platform/core/agent-signals/SignalOutbox.port.js';
import type { CrSignalData } from '../domain/workflow.js';

// What this interface relays and lists of the outbox.
export const CR_SIGNAL_PREFIX = 'cr.signal.';

export interface CrSignalRow extends Omit<SignalRow, 'type' | 'changeRequestId' | 'data'> {
  type: CrSignalType;
  changeRequestId: string;
  data: CrSignalData;
}

export interface NewCrSignal {
  id: string;
  type: CrSignalType;
  changeRequestId: string;
  customerId: string;
  causeKey: string;
  data: CrSignalData;
  at: Date;
}

export function crSubject(changeRequestId: string): SignalSubject {
  return { kind: 'change_request', id: changeRequestId };
}

// The outbox row of a change request's signal: its subject is the change request.
export function newCrSignal(signal: NewCrSignal): NewSignal {
  return {
    id: signal.id,
    type: signal.type,
    subject: crSubject(signal.changeRequestId),
    changeRequestId: signal.changeRequestId,
    customerId: signal.customerId,
    causeKey: signal.causeKey,
    data: { ...signal.data },
    at: signal.at,
  };
}

// A row read with the `cr.signal.` prefix, typed. Throws on a row that is not a change request's
// signal: the caller filtered by prefix, so one would be a write that broke the table's CHECKs.
export function crSignalRow(row: SignalRow): CrSignalRow {
  if (!row.type.startsWith(CR_SIGNAL_PREFIX) || row.changeRequestId === null) {
    throw new Error(`signal ${row.id} (${row.type}) is not a change request's signal`);
  }
  return {
    ...row,
    type: row.type as CrSignalType,
    changeRequestId: row.changeRequestId,
    data: row.data as unknown as CrSignalData,
  };
}
