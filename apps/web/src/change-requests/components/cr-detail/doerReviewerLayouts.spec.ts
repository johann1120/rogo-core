// Every web reader of a level record's parts, on a legacy record and on a delivery-layout one
// (plan-review-on-the-shared-doer-reviewer-base 2.6): each reader reads through the delivery reader
// (`lib/delivery.ts`, `@rogo/api-schemas`), so a real record of every level and side, captured from
// the copy of prod, gives the same answer as captured and moved into the layout the writer writes
// (`__fixtures__/deliveryLayout.ts`). The legacy answers are the ones the baseline pins
// (`doerReviewerBaseline.spec.ts`), so the delivery layout's answers are the pinned ones too.

import { isDeliveryLayout } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { derivePlanProgress } from '../../features/plan-progress/derive';
import { gateLevelFor, gateValidatorsFor } from '../../lib/gateValidators';
import { panelIsDoer, panelRunFor, runDocuments, runVerdictOf, stepRecords } from '../../lib/panel';
import { deriveGateVerdict, deriveRecordOutcomeDetail } from '../../lib/recordOutcome';
import { carriedAnswersOf, carriedConfirmsOf, revisedPartsOf } from '../../lib/reviseStamps';
import type { ActivityRecordRow, CrSnapshot, WorkflowStepRow } from '../../lib/snapshotTypes';
import { deriveStepState } from '../../lib/stepState';
import {
  deliveredValidationOf,
  readyCheckAnswersOf,
  validationRecordOf,
} from '../../lib/validationRecord';
import { deriveStepStatus } from '../WorkflowDiagram/deriveStepStatus';
import { summaryFor } from '../WorkflowGraph/stepMeta';
import {
  type CapturedCrInBothLayouts,
  capturedWebCrsInBothLayouts,
} from './__fixtures__/deliveryLayout';
import type { CapturedWebCr } from './__fixtures__/doerReviewerRecords';
import { deliverablePreview } from './DeliverablePreview';
import { deriveGateSummary } from './deriveGateSummary';
import {
  deriveGateCycle,
  gatesWithCycles,
  roundFailedListFor,
  stampedFailedListOf,
} from './gateCycleModel';
import { deriveMapChange } from './mapChange';
import {
  doerOf,
  doerRecordsByType,
  ledgerCounts,
  ledgerRows,
  producerRecordFor,
  producersAttestedBy,
  reviewersFor,
  supersededInSnapshot,
} from './obligationLedgerModel';
import { ledgerObligationsOf, snapshotObligationTitles } from './obligationTitles';
import { panelItemCount } from './PanelSection';
import { stepHeadline } from './stepHeadline';
import { contractPayload, isUnfinalized } from './stepPanelKit';
import { digestOf } from './summary/digest';
import {
  decisionOf,
  fileChangesOf,
  ledgerOf,
  payload,
  renderedDocumentsOf,
  shapeOf,
  stepViewOf,
  summaryOf,
} from './summary/model';

// A record inside an answer as its id: the two layouts hold different objects for one record.
function compact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => compact(item));
  if (value instanceof Map) {
    return [...value.entries()].map(([key, item]) => [compact(key), compact(item)]);
  }
  if (value instanceof Set) return [...value].map((item) => compact(item));
  if (value === null || typeof value !== 'object') return value;
  const fields = value as Record<string, unknown>;
  if (
    typeof fields['id'] === 'string' &&
    typeof fields['activityType'] === 'string' &&
    'outputData' in fields &&
    'inputData' in fields
  ) {
    return { record: fields['id'] };
  }
  return Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, compact(item)]));
}

const label = (activityType: string) => activityType;

function allRecords(snapshot: CrSnapshot): ActivityRecordRow[] {
  return [...snapshot.crActivityRecords, ...snapshot.phases.flatMap((p) => p.activityRecords)];
}

// What one record's readers answer, in its CR's snapshot.
function recordReaders(record: ActivityRecordRow, snapshot: CrSnapshot): unknown {
  const all = allRecords(snapshot);
  const doer = doerOf(record);
  const reviewers = doer === null ? [] : reviewersFor(record, snapshot, label);
  const rows = doer === null ? [] : ledgerRows(doer, reviewers);
  const run = panelRunFor(record, all);
  return compact({
    // cr-detail models
    stepHeadline: stepHeadline(record),
    contractPayload: contractPayload(record),
    isUnfinalized: isUnfinalized(record),
    panelItemCount: panelItemCount(record),
    ledgerObligations: ledgerObligationsOf(record),
    doer,
    producersAttestedBy: producersAttestedBy(record),
    producerRecords: producersAttestedBy(record).map((producer) =>
      producerRecordFor(record, producer, snapshot),
    ),
    reviewers,
    rows,
    counts: doer === null ? null : ledgerCounts(rows),
    roundFailedList: roundFailedListFor(record, snapshot),
    stampedFailedList: stampedFailedListOf(record),
    gateSummary: deriveGateSummary(snapshot, record),
    mapChange: deriveMapChange(snapshot, record),
    deliverablePreview: deliverablePreview(record),
    // lib readers
    runVerdict: runVerdictOf(record),
    runDocuments: runDocuments(record),
    panelIsDoer: run === null ? null : panelIsDoer(run),
    outcome: deriveRecordOutcomeDetail(record),
    gateVerdict: deriveGateVerdict(record),
    stepState: deriveStepState(record, false),
    carriedConfirms: carriedConfirmsOf(record),
    carriedAnswers: carriedAnswersOf(record),
    revisedParts: revisedPartsOf(record),
    validationRecord: validationRecordOf(record),
    deliveredValidation: deliveredValidationOf(record),
    readyCheckAnswers: readyCheckAnswersOf(record),
    // the summary's readers
    summaryPayload: payload(record),
    decision: decisionOf(record),
    summary: summaryOf(record),
    shape: shapeOf(record),
    renderedDocuments: renderedDocumentsOf(record),
    ledger: ledgerOf(record),
    fileChanges: fileChangesOf(record),
  });
}

// Every workflow step and the activity types it runs (a gate: its producer and its validators).
function stepsOf(snapshot: CrSnapshot): { step: WorkflowStepRow; phaseIds: (string | null)[] }[] {
  const phaseIds = snapshot.phases.map((p) => p.phase.id);
  return [
    ...snapshot.workflowDefinition.steps.map((step) => ({ step, phaseIds: [null] })),
    ...snapshot.phaseWorkflowDefinition.steps.map((step) => ({ step, phaseIds })),
  ];
}

function typesOf(step: WorkflowStepRow): string[] {
  if (step.kind === 'gate_cycle') {
    return [step.config.producerActivityType, ...step.config.validatorActivityTypes];
  }
  return step.kind === 'activity' ? [step.activityType] : [];
}

// The summary digest of each record of one step, in one scope.
function digestsOf(
  snapshot: CrSnapshot,
  step: WorkflowStepRow,
  activityType: string,
  phaseId: string | null,
): unknown[] {
  const view = stepViewOf(snapshot, { step, activityType, phaseId });
  return view.records.map((record) => digestOf({ snapshot, step: view, record }));
}

// What the snapshot-wide readers answer: the gates and their cycles, the ledgers, the step states
// and validators, the plan's progress, and each step's summary digest of each of its records.
function snapshotReaders(snapshot: CrSnapshot): unknown {
  const all = allRecords(snapshot);
  const gates = gatesWithCycles(snapshot);
  const steps = stepsOf(snapshot);
  const definitionSteps = snapshot.workflowDefinition.steps;
  return compact({
    gates,
    cycles: gates.flatMap((gate) =>
      Array.from({ length: gate.cycles }, (_, index) => deriveGateCycle(snapshot, gate, index + 1)),
    ),
    superseded: supersededInSnapshot(snapshot),
    doerRecordsByType: doerRecordsByType(snapshot),
    titles: snapshotObligationTitles(snapshot),
    stepRecords: stepRecords(all),
    planProgress: derivePlanProgress(snapshot),
    steps: steps.map(({ step, phaseIds }) => ({
      step: step.stepIndex,
      status: deriveStepStatus(
        step,
        all,
        snapshot.phases.map((p) => p.phase),
      ),
      level: gateLevelFor(step, definitionSteps, all),
      validators: gateValidatorsFor(step, all),
      byType: typesOf(step).map((activityType) => ({
        activityType,
        summary: summaryFor(activityType, all),
        digests: phaseIds.map((phaseId) => digestsOf(snapshot, step, activityType, phaseId)),
      })),
    })),
  });
}

function levelRecordCount(cr: CapturedWebCr): number {
  return cr.records.filter(({ record }) => isDeliveryLayout(record.outputData)).length;
}

const crs: CapturedCrInBothLayouts[] = capturedWebCrsInBothLayouts();

describe('the captured records in the delivery layout', () => {
  it('moves every delivered level record, and no other', () => {
    for (const { legacy, delivery } of crs) {
      expect(levelRecordCount(legacy), `cr-${String(legacy.crNumber)} as captured`).toBe(0);
      const levels = legacy.records.filter(({ record }) => {
        const contractId = record.outputData?.['contractId'];
        return (
          record.outputData?.['shape'] === 'structured' &&
          typeof contractId === 'string' &&
          !/^(design_triage|planning_triage|request_intake|cr_intake|merge_resolution)@/.test(
            contractId,
          )
        );
      });
      expect(levels.length).toBeGreaterThan(0);
      expect(levelRecordCount(delivery), `cr-${String(delivery.crNumber)}`).toBe(levels.length);
      // The structuredVerdict copy, the top-level ledger and attestations are gone from them.
      for (const { record } of delivery.records) {
        if (!isDeliveryLayout(record.outputData)) continue;
        expect(record.outputData).not.toHaveProperty('structuredVerdict');
        expect(record.outputData).not.toHaveProperty('obligationLedger');
        expect(record.outputData).not.toHaveProperty('upstreamConformance');
        expect(record.outputData).not.toHaveProperty('documents');
      }
    }
  });
});

for (const { crNumber, legacy, delivery } of crs) {
  describe(`web readers on cr-${String(crNumber)}: a legacy record and a delivery-layout one`, () => {
    it('every record reader answers the same in both layouts', () => {
      for (const [index, { name, record }] of legacy.records.entries()) {
        const moved = delivery.records.at(index)?.record;
        if (moved === undefined) throw new Error(`no delivery-layout twin of ${name}`);
        expect(recordReaders(moved, delivery.snapshot), name).toEqual(
          recordReaders(record, legacy.snapshot),
        );
      }
    });

    it('every snapshot reader answers the same in both layouts', () => {
      expect(snapshotReaders(delivery.snapshot)).toEqual(snapshotReaders(legacy.snapshot));
    });
  });
}
