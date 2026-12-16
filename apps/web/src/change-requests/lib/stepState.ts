// The DERIVED state of a step (git-derived done-ness §6) — from the shared
// `deriveOutcome` primitive (`recordOutcome.ts`), never from `record.status`
// verbatim. Every card renders this; nothing on screen prints the raw status.
//
//   pending           no run yet
//   running           the agent / system step is executing
//   waiting           announced, owed by a person — "waiting for you"
//   delivered-invalid files are there but fail the step's validator (reasons)
//   done              valid deliverable in git (receipt: sha, who, when)
//   ended             the step ended without a result (abandoned / timed out)
//   blocked           parked: a delivery failure, a spent session cap (reasons)
//   stepped_in        a person stepped into the run and it stopped for them; it waits on
//                     their carry-on (04-join-any-session)
//   failed            the run failed
//   queued            `preview_deploy` in line for a preview slot; continues by
//                     itself (`queuedStepState`, from the snapshot's `previewWait`)

import { levelRecordOf } from './delivery';
import { deriveOutcome } from './recordOutcome';
import type { ActivityRecordRow } from './snapshotTypes';

export type StepStateKind =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'delivered-invalid'
  | 'done'
  | 'ended'
  | 'blocked'
  | 'stepped_in'
  | 'failed'
  | 'queued';

export interface StepReceipt {
  sha: string | null;
  by: string | null;
  at: string | null;
}

export interface StepState {
  kind: StepStateKind;
  label: string;
  // Validator reasons (delivered-invalid) or the marker reason (ended).
  reasons: string[];
  receipt: StepReceipt | null;
}

const LABEL: Record<StepStateKind, string> = {
  pending: 'not started',
  running: 'running',
  waiting: 'waiting for you',
  'delivered-invalid': 'delivered, needs fixing',
  done: 'done',
  ended: 'ended',
  blocked: 'blocked',
  stepped_in: 'stepped in',
  failed: 'failed',
  queued: 'waiting for a preview slot',
};

// `preview_deploy` while the CR waits for a preview lease
// (_plans/rogo-preview-cap-and-build.md, 4.5) — there is no record to derive
// from yet, so the snapshot's `previewWait` says it. The card's chip, the rail
// and the graph (`crStepState` → `queued`) agree.
export function queuedStepState(): StepState {
  return { kind: 'queued', label: LABEL.queued, reasons: [], receipt: null };
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export function deriveStepState(record: ActivityRecordRow | null, ticketOpen: boolean): StepState {
  const detail = deriveOutcome(record, ticketOpen);
  switch (detail.outcome) {
    case 'none': {
      return { kind: 'pending', label: LABEL.pending, reasons: [], receipt: null };
    }
    case 'waiting': {
      return { kind: 'waiting', label: LABEL.waiting, reasons: [], receipt: null };
    }
    case 'delivered-invalid': {
      return {
        kind: 'delivered-invalid',
        label: LABEL['delivered-invalid'],
        reasons: detail.reasons,
        receipt: null,
      };
    }
    case 'ended': {
      const status = detail.marker?.status ?? null;
      return {
        kind: 'ended',
        label: status === null ? LABEL.ended : status.replaceAll('-', ' '),
        reasons: detail.reasons,
        receipt: {
          sha: detail.sha,
          by: detail.marker?.by ?? null,
          at: detail.marker?.at ?? null,
        },
      };
    }
    case 'failed': {
      return { kind: 'failed', label: LABEL.failed, reasons: detail.reasons, receipt: null };
    }
    // Parked — never "running" (failures-always-visible 3.1): the reasons say why.
    case 'blocked': {
      return { kind: 'blocked', label: LABEL.blocked, reasons: detail.reasons, receipt: null };
    }
    case 'stepped_in': {
      return { kind: 'stepped_in', label: LABEL.stepped_in, reasons: [], receipt: null };
    }
    case 'running': {
      return { kind: 'running', label: LABEL.running, reasons: [], receipt: null };
    }
    case 'delivered-valid': {
      // The person's verdict keys, the record's own: the delivery reader passes them through.
      const own = levelRecordOf(record)?.record;
      return {
        kind: 'done',
        label: LABEL.done,
        reasons: [],
        receipt: {
          sha: detail.sha,
          by: strOrNull(own?.['resolvedByUserId']),
          at: strOrNull(own?.['resolvedAt']) ?? record?.completedAt ?? null,
        },
      };
    }
  }
}

// Short sha for a receipt line.
export function shortSha(sha: string | null): string | null {
  return sha === null ? null : sha.slice(0, 7);
}
