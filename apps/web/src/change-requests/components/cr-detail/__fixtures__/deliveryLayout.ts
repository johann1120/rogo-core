// The captured records in the delivery layout (plan-review-on-the-shared-doer-reviewer-base 2.6):
// every level record of a captured CR moved into the layout the writer writes — by the package's
// own `deliveryLayoutOf`, the inverse of `flattenDeliveryLayout` — so a web reader's answer on a
// legacy record and on its delivery-layout twin can be set side by side. A record no level contract
// declares (a triage, an intake, a system step) keeps its flat step-output shape, as it does in
// the api; a draft is never a delivery.

import { deliveryExtensionOf, deliveryLayoutOf } from '@rogo/api-schemas';

import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { type CapturedWebCr, capturedWebCrs } from './doerReviewerRecords';

type Json = Record<string, unknown>;

/** A stored output in the delivery layout, when it is a delivered level record; else as it is. */
function outputInDeliveryLayout(output: Json | null): Json | null {
  if (output?.['shape'] !== 'structured') return output;
  const extension = deliveryExtensionOf(output['contractId']);
  if (extension === undefined) return output;
  return deliveryLayoutOf(output, { extension, side: extension.side }).layout;
}

/** A record with its output in the delivery layout (`outputInDeliveryLayout`). */
function recordInDeliveryLayout(record: ActivityRecordRow): ActivityRecordRow {
  return { ...record, outputData: outputInDeliveryLayout(record.outputData) };
}

/** A snapshot with every record's output in the delivery layout. */
function snapshotInDeliveryLayout(snapshot: CrSnapshot): CrSnapshot {
  return {
    ...snapshot,
    crActivityRecords: snapshot.crActivityRecords.map((record) => recordInDeliveryLayout(record)),
    phases: snapshot.phases.map((entry) => ({
      ...entry,
      activityRecords: entry.activityRecords.map((record) => recordInDeliveryLayout(record)),
    })),
  };
}

/** One captured CR, in both layouts: its records (by name) and its snapshot. */
export interface CapturedCrInBothLayouts {
  readonly crNumber: number;
  readonly legacy: CapturedWebCr;
  readonly delivery: CapturedWebCr;
}

/** Every captured CR, as captured (legacy) and with its level records in the delivery layout. */
export function capturedWebCrsInBothLayouts(): CapturedCrInBothLayouts[] {
  return capturedWebCrs().map((legacy) => {
    const snapshot = snapshotInDeliveryLayout(legacy.snapshot);
    const all = [
      ...snapshot.crActivityRecords,
      ...snapshot.phases.flatMap((entry) => entry.activityRecords),
    ];
    const byId = new Map(all.map((record) => [record.id, record]));
    return {
      crNumber: legacy.crNumber,
      legacy,
      delivery: {
        crNumber: legacy.crNumber,
        snapshot,
        records: legacy.records.map(({ name, record }) => ({
          name,
          record: byId.get(record.id) ?? recordInDeliveryLayout(record),
        })),
      },
    };
  });
}
