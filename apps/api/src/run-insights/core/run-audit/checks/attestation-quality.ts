// `attestation.quality@1` (`audit@6`, in-session-doer-validation 10.3): how every reviewer
// attested, and where a panel's consolidator confirmed what one of its members disputed. Read off
// the attempt records, panel members included — never off `run.obligation_ledger@1`, which leaves
// members out (a member's attestation lands nowhere there). Two kinds of row:
//
//   reviewer    one per reviewer record × producer it attested: who it is (its activity type, a
//               member's key after it — `design_review_l3~m2`; a member is a reviewer of its own),
//               its role (`reviewer`, `consolidator`, `panel_member`), the panel instance it ran in
//               (its consolidator's record), its gate step and cycle, how many obligations it
//               attested, confirmed, confirmed with no reason, disputed, and its confirm rate
//   divergence  one per panel instance × producer × obligation a member disputed and the
//               consolidator confirmed: the members that disputed it, the consolidator's reason (if
//               any) and the first disputing member's
//
// A panel instance is one consolidator record and the members its `inputData.panel.memberRecordIds`
// names; its cycle is its step key's (`<gate>--<type>/cycle-<n>`). A reviewer's verdict given
// before its questions were answered is provisional: the re-run that was given the answers names
// it (`inputData.parameters.supersedesRecordId`, design-review-convergence 8.4). It is counted
// here all the same — what it confirmed was confirmed — and marked `superseded`.
//
// Advisory: one finding per divergence, on the consolidator's step, keyed by the producer and the
// obligation. A record with no panel has no divergence. Grafana counts confirms with no reason and
// confirm rates per reviewer, and divergences per consolidator, across runs from the rows
// (`run_insights.v_attestation_quality`, `v_attestation_reviewer_stats`).

import { panelMemberKey } from '../../../../change-requests/core/domain/activity-panel.js';
import type { RecordView } from '../../run-analysis/checks/record-view.js';
import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import {
  byPerson,
  type ObligationAttestation,
  obligationAttestationsOf,
} from './obligation-reads.js';
import {
  type ActivityRun,
  activityRuns,
  allowed,
  attemptEvidence,
  childOf,
  type Row,
  tailOf,
  textOf,
} from './reads.js';

type Role = 'reviewer' | 'consolidator' | 'panel_member';

interface Reviewer {
  run: ActivityRun;
  role: Role;
  memberKey: string | null;
  // `<activityType>`, or `<activityType>~<memberKey>` for a member.
  identity: string;
  stepId: string | null;
  cycle: number | null;
  superseded: boolean;
  person: boolean;
  // By `<producer>\n<obligation>`: the last row for an obligation wins, a list attests each once.
  attestations: Map<string, ObligationAttestation>;
}

const STEP_KEY = /^([^/]+)\/cycle-(\d{1,6})$/;
const MEMBER_SUFFIX = /~(m\d{1,6})$/;

// `<gate>--<type>[~m<k>]/cycle-<n>` → the gate step and the cycle; a step key of another shape
// keeps its step part and no cycle.
function stepOf(
  stepKey: string | null,
  activityType: string,
): {
  stepId: string | null;
  cycle: number | null;
} {
  if (stepKey === null) return { stepId: null, cycle: null };
  const match = STEP_KEY.exec(stepKey);
  let step = (match?.[1] ?? stepKey).replace(MEMBER_SUFFIX, '');
  const suffix = `--${activityType}`;
  if (step.endsWith(suffix)) step = step.slice(0, -suffix.length);
  const cycle = match?.[2];
  return { stepId: step, cycle: cycle === undefined ? null : Number(cycle) };
}

// A member's key from its step key (`…--design_review_l3~m2/cycle-1` → `m2`); null for any other.
function stepMemberKeyOf(stepKey: string | null): string | null {
  const step = stepKey === null ? null : (STEP_KEY.exec(stepKey)?.[1] ?? stepKey);
  return step === null ? null : (MEMBER_SUFFIX.exec(step)?.[1] ?? null);
}

function stringsIn(row: Row | null, key: string): string[] {
  const value = row === null ? undefined : new Map(Object.entries(row)).get(key);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

// Every record a later re-run names as the provisional verdict it replaced.
function supersededIds(runs: readonly ActivityRun[]): Set<string> {
  const ids = new Set<string>();
  for (const run of runs) {
    const id = textOf(childOf(run.last.inputData, 'parameters'), 'supersedesRecordId');
    if (id !== null && id !== '') ids.add(id);
  }
  return ids;
}

function attestationKey(row: { producer: string; key: string }): string {
  return `${row.producer}\n${row.key}`;
}

function reviewerOf(run: ActivityRun, superseded: ReadonlySet<string>): Reviewer | null {
  if (!allowed(run.last)) return null;
  const rows = obligationAttestationsOf(run.last);
  if (rows === null || rows.length === 0) return null;
  const panel = childOf(run.last.inputData, 'panel');
  const panelRole = textOf(panel, 'role');
  let role: Role = 'reviewer';
  if (panelRole === 'member') role = 'panel_member';
  else if (panelRole === 'consolidator') role = 'consolidator';
  const memberKey =
    role === 'panel_member' ? (textOf(panel, 'key') ?? stepMemberKeyOf(run.last.stepKey)) : null;
  return {
    run,
    role,
    memberKey,
    identity: memberKey === null ? run.activityType : `${run.activityType}~${memberKey}`,
    ...stepOf(run.last.stepKey, run.activityType),
    superseded: superseded.has(run.activityRecordId),
    person: byPerson(run.last),
    attestations: new Map(rows.map((row) => [attestationKey(row), row])),
  };
}

function hasReason(row: ObligationAttestation): boolean {
  return row.reason !== null && row.reason.trim() !== '';
}

const EMPTY: CheckRow = {
  memberKey: null,
  panelRecordId: null,
  stepId: null,
  cycle: null,
  obligationId: null,
  attested: null,
  confirmed: null,
  confirmedNoReason: null,
  disputed: null,
  confirmRate: null,
  membersDisputing: null,
  disputedBy: null,
  reason: null,
  memberReason: null,
};

function reviewerRows(reviewer: Reviewer, panelRecordId: string | null): CheckRow[] {
  const byProducer = new Map<string, ObligationAttestation[]>();
  for (const row of reviewer.attestations.values()) {
    const list = byProducer.get(row.producer) ?? [];
    list.push(row);
    byProducer.set(row.producer, list);
  }
  return [...byProducer.entries()].map(([producer, rows]): CheckRow => {
    const confirmed = rows.filter((row) => row.assessment === 'confirmed');
    return {
      ...EMPTY,
      kind: 'reviewer',
      key: `${reviewer.run.last.key}/${producer}`,
      attemptId: reviewer.run.last.key,
      activityType: reviewer.run.activityType,
      reviewer: reviewer.identity,
      role: reviewer.role,
      memberKey: reviewer.memberKey,
      panelRecordId,
      stepId: reviewer.stepId,
      cycle: reviewer.cycle,
      producer,
      superseded: reviewer.superseded,
      person: reviewer.person,
      attested: rows.length,
      confirmed: confirmed.length,
      confirmedNoReason: confirmed.filter((row) => !hasReason(row)).length,
      disputed: rows.filter((row) => row.assessment === 'disputed').length,
      confirmRate: confirmed.length / rows.length,
    };
  });
}

interface PanelInstance {
  consolidator: Reviewer;
  // In the panel's order, with each member's key; a member that delivered no attestation is left
  // out (it never reached the consolidator).
  members: { reviewer: Reviewer; key: string }[];
}

function memberKeyOf(member: Reviewer, keys: readonly string[], index: number): string {
  return member.memberKey ?? keys.at(index) ?? panelMemberKey(index);
}

function panelOf(consolidator: Reviewer, byRecord: ReadonlyMap<string, Reviewer>): PanelInstance {
  const panel = childOf(consolidator.run.last.inputData, 'panel');
  const keys = stringsIn(panel, 'keys');
  const members = stringsIn(panel, 'memberRecordIds').flatMap((id, index) => {
    const member = byRecord.get(id);
    return member === undefined
      ? []
      : [{ reviewer: member, key: memberKeyOf(member, keys, index) }];
  });
  return { consolidator, members };
}

interface Divergence {
  panel: PanelInstance;
  row: ObligationAttestation;
  disputing: { reviewer: Reviewer; key: string; row: ObligationAttestation }[];
}

function divergencesOf(panel: PanelInstance): Divergence[] {
  return [...panel.consolidator.attestations.entries()].flatMap(([key, row]): Divergence[] => {
    if (row.assessment !== 'confirmed') return [];
    const disputing = panel.members.flatMap((member) => {
      const own = member.reviewer.attestations.get(key);
      return own?.assessment === 'disputed' ? [{ ...member, row: own }] : [];
    });
    return disputing.length === 0 ? [] : [{ panel, row, disputing }];
  });
}

function divergenceRow(divergence: Divergence): CheckRow {
  const { consolidator } = divergence.panel;
  const { row, disputing } = divergence;
  return {
    ...EMPTY,
    kind: 'divergence',
    key: `${consolidator.run.last.key}/${row.producer}/${row.key}`,
    attemptId: consolidator.run.last.key,
    activityType: consolidator.run.activityType,
    reviewer: consolidator.identity,
    role: consolidator.role,
    panelRecordId: consolidator.run.activityRecordId,
    stepId: consolidator.stepId,
    cycle: consolidator.cycle,
    producer: row.producer,
    obligationId: row.key,
    superseded: consolidator.superseded,
    person: consolidator.person,
    membersDisputing: disputing.length,
    disputedBy: disputing.map((d) => d.key).join(','),
    reason: hasReason(row) ? row.reason : null,
    memberReason: disputing.find((d) => hasReason(d.row))?.row.reason ?? null,
  };
}

function findingFor(divergence: Divergence): FindingDraft {
  const { consolidator } = divergence.panel;
  const { row, disputing } = divergence;
  const step = consolidator.run.activityType;
  const cycle = consolidator.cycle === null ? '' : ` in cycle ${String(consolidator.cycle)}`;
  const provisional = consolidator.superseded ? ' (a provisional verdict, later re-run)' : '';
  const memberReason = disputing.find((d) => hasReason(d.row))?.row.reason ?? null;
  return findingOf('advisory', {
    category: 'panel_divergence',
    target: 'rogo_contract',
    title: `${step}'s consolidator confirmed ${row.producer}'s answer to ${row.key}${cycle}${provisional}, which ${disputing.map((d) => d.key).join(', ')} disputed${tailOf(': ', memberReason)}`,
    step,
    key: `${row.producer}:${row.key}`,
    evidence: [
      attemptEvidence(
        consolidator.run.last,
        hasReason(row)
          ? `consolidator, confirmed: ${row.reason ?? ''}`
          : 'consolidator, confirmed with no reason',
      ),
      ...disputing.map((d) => attemptEvidence(d.reviewer.run.last, `${d.key}, disputed`)),
    ],
  });
}

export const attestationQuality: AuditCheck = {
  id: 'attestation.quality@1',
  title: 'How each reviewer attested, and no consolidator confirmed what its member disputed',
  severity: 'advisory',
  run(view: RecordView) {
    const runs = activityRuns(view);
    const superseded = supersededIds(runs);
    const reviewers = runs.flatMap((run) => {
      const reviewer = reviewerOf(run, superseded);
      return reviewer === null ? [] : [reviewer];
    });
    const byRecord = new Map(reviewers.map((r) => [r.run.activityRecordId, r]));
    const panels = reviewers
      .filter((r) => r.role === 'consolidator')
      .map((consolidator) => panelOf(consolidator, byRecord));
    // A member's panel instance: the consolidator whose record names it.
    const panelOfMember = new Map<string, string>();
    for (const panel of panels) {
      for (const member of panel.members) {
        panelOfMember.set(
          member.reviewer.run.activityRecordId,
          panel.consolidator.run.activityRecordId,
        );
      }
    }
    const panelRecordOf = (reviewer: Reviewer): string | null => {
      if (reviewer.role === 'consolidator') return reviewer.run.activityRecordId;
      if (reviewer.role === 'panel_member') {
        return panelOfMember.get(reviewer.run.activityRecordId) ?? null;
      }
      return null;
    };
    const divergences = panels.flatMap((panel) => divergencesOf(panel));
    const rows: CheckRow[] = [
      ...reviewers.flatMap((reviewer) => reviewerRows(reviewer, panelRecordOf(reviewer))),
      ...divergences.map((divergence) => divergenceRow(divergence)),
    ];
    const attested = reviewers.flatMap((reviewer) => [...reviewer.attestations.values()]);
    const confirmed = attested.filter((row) => row.assessment === 'confirmed');
    const result = resultOf(
      reviewers.length > 0,
      divergences.map((divergence) => findingFor(divergence)),
      {
        rows: rows.length,
        reviewers: new Set(reviewers.map((r) => r.identity)).size,
        verdicts: reviewers.length,
        attested: attested.length,
        confirmed: confirmed.length,
        confirmedNoReason: confirmed.filter((row) => !hasReason(row)).length,
        disputed: attested.filter((row) => row.assessment === 'disputed').length,
        panels: panels.length,
        divergences: divergences.length,
        divergencesSuperseded: divergences.filter((d) => d.panel.consolidator.superseded).length,
      },
    );
    return { ...result, rows };
  },
};
