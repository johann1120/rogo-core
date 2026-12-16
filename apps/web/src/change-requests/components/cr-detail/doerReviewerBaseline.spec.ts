// The doer/reviewer behaviour baseline, the web's pure readers (plan-review-on-the-shared-doer-
// reviewer-base 0.4): what every model the CR page reads a level record's parts through answers
// over real records of every level and side, captured from the copy of prod
// (`apps/api/test/fixtures/behaviour-baseline/doer-reviewer/`, read from disk). Pinned under
// `doer-reviewer/pinned/web/models/`; re-recorded with UPDATE_BEHAVIOUR_BASELINE=1, and every file
// that moves is listed in the phase of the plan that moves it. The panels that render a record
// are pinned beside it, in `doerReviewerBaseline.panels.spec.tsx`.

import { describe, it } from 'vitest';

import {
  consolidatorPendingNote,
  isPanelMember,
  isPanelStandIn,
  panelIsDoer,
  panelMemberKey,
  panelOf,
  panelRunFor,
  panelShapeLabel,
  panelViewFor,
  ranAsAgentId,
  ranOnFamily,
  runDocuments,
  runVerdictOf,
  stepRecords,
} from '../../lib/panel';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { capturedWebCrs, pinnedWebJson, plain } from './__fixtures__/doerReviewerRecords';
import {
  deriveGateCycle,
  failedListIn,
  gatesWithCycles,
  roundFailedListFor,
} from './gateCycleModel';
import {
  doerOf,
  doerRecordsByType,
  ledgerCounts,
  ledgerLines,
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

// A record inside a model's answer as its id: the record itself is the captured fixture.
function compact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => compact(item));
  if (value instanceof Map) {
    return new Map([...value.entries()].map(([key, item]) => [key, compact(item)]));
  }
  if (value instanceof Set) return new Set([...value].map((item) => compact(item)));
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

function pin(file: string, value: unknown): void {
  pinnedWebJson(file, plain(compact(value)));
}

const label = (activityType: string) => activityType;

for (const cr of capturedWebCrs()) {
  const { snapshot } = cr;
  const at = `models/cr-${String(cr.crNumber)}`;
  const named = (record: ActivityRecordRow) =>
    cr.records.find((entry) => entry.record.id === record.id)?.name ?? record.id;

  describe(`doer/reviewer baseline (0.4), web models: cr-${String(cr.crNumber)}`, () => {
    it('gateCycleModel: the gates, every cycle of each, the failed list of each doer record', () => {
      const gates = gatesWithCycles(snapshot);
      pin(`${at}/gate-cycle.json`, {
        gates,
        cycles: gates.flatMap((gate) =>
          Array.from({ length: gate.cycles }, (_, index) => ({
            gate: gate.key,
            cycle: index + 1,
            model: deriveGateCycle(snapshot, gate, index + 1),
          })),
        ),
        records: Object.fromEntries(
          cr.records.map(({ name, record }) => [
            name,
            {
              roundFailedList: roundFailedListFor(record, snapshot),
              failedListInInput: failedListIn(record.inputData),
              failedListInOutput: failedListIn(record.outputData),
            },
          ]),
        ),
      });
    });

    it('obligationLedgerModel: each doer, its reviewers, its rows, counts and lines', () => {
      const superseded = supersededInSnapshot(snapshot);
      pin(`${at}/obligation-ledger.json`, {
        superseded,
        doerRecordsByType: doerRecordsByType(snapshot),
        records: Object.fromEntries(
          cr.records.map(({ name, record }) => {
            const doer = doerOf(record);
            const attested = producersAttestedBy(record);
            const reviewers = doer === null ? [] : reviewersFor(record, snapshot, label);
            const rows = doer === null ? [] : ledgerRows(doer, reviewers);
            return [
              name,
              {
                doer,
                producersAttestedBy: attested,
                producerRecords: Object.fromEntries(
                  attested.map((producer) => {
                    const found = producerRecordFor(record, producer, snapshot);
                    return [producer, found === null ? null : named(found)];
                  }),
                ),
                reviewers,
                // Each row's obligation by its id: the doer's ledger above holds it.
                rows: rows.map((row) => ({ ...row, obligation: row.obligation?.id ?? null })),
                counts: doer === null ? null : ledgerCounts(rows),
                // Each line's rows by their ids: the rows above hold them.
                lines:
                  doer === null
                    ? null
                    : ledgerLines(rows, new Set()).map((line) =>
                        line.kind === 'row'
                          ? { kind: 'row', row: line.row.id }
                          : { ...line, rows: line.rows.map((row) => row.id) },
                      ),
              },
            ];
          }),
        ),
      });
    });

    it('obligationTitles, stepHeadline, stepPanelKit and the panel item count, per record', () => {
      pin(`${at}/record-readers.json`, {
        snapshotObligationTitles: snapshotObligationTitles(snapshot),
        records: Object.fromEntries(
          cr.records.map(({ name, record }) => [
            name,
            {
              ledgerObligations: ledgerObligationsOf(record).map((obligation) => obligation.id),
              stepHeadline: stepHeadline(record),
              contractPayloadKeys: Object.keys(contractPayload(record) ?? {}).toSorted((a, b) =>
                a.localeCompare(b),
              ),
              isUnfinalized: isUnfinalized(record),
              panelItemCount: panelItemCount(record),
            },
          ]),
        ),
      });
    });

    it('lib/panel: each record’s seat, the step records, each consolidator’s panel run', () => {
      const all = [
        ...snapshot.crActivityRecords,
        ...snapshot.phases.flatMap((phase) => phase.activityRecords),
      ];
      pin(`${at}/panel.json`, {
        stepRecords: stepRecords(all).map((record) => named(record)),
        records: Object.fromEntries(
          cr.records.map(({ name, record }) => {
            const run = panelRunFor(record, all);
            const view = panelViewFor(record, all);
            return [
              name,
              {
                panelOf: panelOf(record),
                isPanelMember: isPanelMember(record),
                isPanelStandIn: isPanelStandIn(record),
                panelMemberKey: panelMemberKey(record),
                ranOnFamily: ranOnFamily(record),
                ranAsAgentId: ranAsAgentId(record),
                runVerdictOf: runVerdictOf(record),
                runDocuments: runDocuments(record),
                panelRun:
                  run === null
                    ? null
                    : {
                        consolidator: run.consolidator === null ? null : named(run.consolidator),
                        members: run.members.map((member) => named(member)),
                        disposition: run.disposition,
                        overruledDisputes: run.overruledDisputes,
                        shape: panelShapeLabel(run),
                        pendingNote: consolidatorPendingNote(run),
                        isDoer: panelIsDoer(run),
                      },
                panelView:
                  view === null
                    ? null
                    : {
                        consolidator:
                          view.run.consolidator === null ? null : named(view.run.consolidator),
                        members: view.run.members.map((member) => named(member)),
                        revisedBy: view.revisedBy === null ? null : named(view.revisedBy),
                      },
              },
            ];
          }),
        ),
      });
    });
  });
}
