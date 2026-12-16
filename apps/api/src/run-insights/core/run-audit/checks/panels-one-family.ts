// `panels.one_family@1` (`audit@2`, _plans/review-panels.md 5.3 and Decisions): a panel whose
// members and consolidator all ran on one model family. A member whose subscription fails over
// onto another member's family carries on, so a panel configured across families can still run on
// one; each record keeps the family it actually ran on (`inputData.execution.family`). Advisory:
// the panel's output stands, it just was not the independent read it was configured to be.
//
// One finding per such consolidator record, on its step, keyed by the panel's member keys and the
// family. A panel with a record missing from the view or a family the record does not name is
// counted, never judged. Metrics: `panels` (consolidator records), `oneFamily` (those flagged).

import { panelMemberKey } from '../../../../change-requests/core/domain/activity-panel.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import {
  type ActivityRun,
  activityRuns,
  attemptEvidence,
  childOf,
  type Row,
  textOf,
} from './reads.js';

interface ConsolidatedPanel {
  consolidator: ActivityRun;
  keys: string[];
  // In the panel's order: `memberRecordIds[i]` ran `keys[i]`.
  memberRecordIds: string[];
}

function stringsIn(row: Row | null, key: string): string[] {
  const value = row === null ? undefined : new Map(Object.entries(row)).get(key);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

// The panel a consolidator's record names under `inputData.panel`; null for any other record.
function panelOf(run: ActivityRun): ConsolidatedPanel | null {
  const panel = childOf(run.last.inputData, 'panel');
  if (textOf(panel, 'role') !== 'consolidator') return null;
  return {
    consolidator: run,
    keys: stringsIn(panel, 'keys'),
    memberRecordIds: stringsIn(panel, 'memberRecordIds'),
  };
}

// The family a record's last attempt ran on; null when it names none.
function familyOf(run: ActivityRun): string | null {
  return textOf(childOf(run.last.inputData, 'execution'), 'family');
}

// The member's own key (`inputData.panel.key`), else its place on the consolidator's list.
function keyOf(member: ActivityRun, panel: ConsolidatedPanel, index: number): string {
  return (
    textOf(childOf(member.last.inputData, 'panel'), 'key') ??
    panel.keys.at(index) ??
    panelMemberKey(index)
  );
}

// The one family every record of the panel ran on; null when they differ, one names none, or a
// member's record is not in the view.
function oneFamilyOf(
  panel: ConsolidatedPanel,
  members: readonly (ActivityRun | undefined)[],
): string | null {
  if (members.length === 0) return null;
  const family = familyOf(panel.consolidator);
  if (family === null) return null;
  return members.every((member) => member !== undefined && familyOf(member) === family)
    ? family
    : null;
}

function findingFor(
  panel: ConsolidatedPanel,
  members: readonly ActivityRun[],
  family: string,
): FindingDraft {
  const keys = members.map((member, index) => keyOf(member, panel, index));
  const step = panel.consolidator.activityType;
  return findingOf('advisory', {
    category: 'panel_one_family',
    target: 'rogo_harness',
    title: `${step}'s panel (${keys.join(', ')} and its consolidator) all ran on one family: ${family}`,
    step,
    key: `${keys.join(',')}:${family}`,
    evidence: [
      attemptEvidence(panel.consolidator.last, `consolidator, ran on ${family}`),
      ...members.map((member, index) =>
        attemptEvidence(member.last, `${keys.at(index) ?? 'member'}, ran on ${family}`),
      ),
    ],
  });
}

export const panelsOneFamily: AuditCheck = {
  id: 'panels.one_family@1',
  title: 'No panel ran all its agents on one model family',
  severity: 'advisory',
  run(view) {
    const runs = activityRuns(view);
    const byId = new Map(runs.map((run) => [run.activityRecordId, run]));
    const panels = runs.flatMap((run) => {
      const panel = panelOf(run);
      return panel === null ? [] : [panel];
    });
    const findings: FindingDraft[] = [];
    for (const panel of panels) {
      const members = panel.memberRecordIds.map((id) => byId.get(id));
      const family = oneFamilyOf(panel, members);
      if (family === null) continue;
      findings.push(
        findingFor(
          panel,
          members.filter((member): member is ActivityRun => member !== undefined),
          family,
        ),
      );
    }
    return resultOf(panels.length > 0, findings, {
      panels: panels.length,
      oneFamily: findings.length,
    });
  },
};
