// The phase gate's "Now" block (_plans/gate-cycle-history.md, Phase 2): every
// file this phase has changed and not yet committed, read from the worktree —
// never from what an agent reported. Pure: the reader hands over the rows of
// `GitService.changedFiles(<branch head>, null)`, the same rule `/changes`
// uses for the running phase.

import { andMore } from '@rogo/api-schemas/primitives';
import type { ChangedFile } from '../../../shared/core/ports/GitService.port.js';
import { PLAN_FILE_YAML, STEPS_DIR } from '../deliverables/layout.js';
import { isPipelineRecord } from '../domain/pipelineRecords.js';
import type { GeneratedPathProvenance } from '../domain/worktree-path-policy.js';

export interface GateNow {
  // Every non-pipeline file, in path order.
  files: ChangedFile[];
  // Pipeline records that differ from the branch head. Rogo commits its own
  // records at every step, so one of these was edited by an agent.
  agentEditedRecords: string[];
  // What the files are measured from (model-step-tools 2.5): the phase's head — its uncommitted
  // work, at a phase gate — or the change request's base — the whole change, at the final gate,
  // where every phase is committed. Absent: the phase's.
  scope?: 'phase' | 'cr';
}

// Rogo's own writes are not an agent's edit, so they are left out:
//   - the step in flight's brief and trace, under the CR's `steps/` folder,
//     committed when the step delivers;
//   - `plan.yaml`, which Rogo's `report_step` and `submit_file_changes`
//     handlers write as the developer settles its steps, and the phase commit
//     carries (_plans/pipeline-efficiency.md #10/#17).
export function gateNowOf(
  rows: readonly ChangedFile[],
  crDocsDirRel: string,
  provenance?: GeneratedPathProvenance,
  scope: 'phase' | 'cr' = 'phase',
): GateNow {
  const stepsDirRel = `${crDocsDirRel}/${STEPS_DIR}`;
  const planRel = `${crDocsDirRel}/${PLAN_FILE_YAML}`;
  const files: ChangedFile[] = [];
  const agentEditedRecords: string[] = [];
  for (const row of rows) {
    if (!isPipelineRecord(row.path, provenance)) files.push(row);
    else if (provenance?.exportedPaths.includes(row.path) === true) continue;
    else if (!row.path.startsWith(`${stepsDirRel}/`) && row.path !== planRel) {
      agentEditedRecords.push(row.path);
    }
  }
  return {
    files: files.toSorted((a, b) => byteOrder(a.path, b.path)),
    agentEditedRecords: agentEditedRecords.toSorted(byteOrder),
    ...(scope === 'cr' && { scope }),
  };
}

// Git's own path order, so the block reads like `git status`.
export function byteOrder(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const RECORDS_LISTED = 3;

export function renderGateNow(now: GateNow): string {
  const whole = now.scope === 'cr';
  const lines = [
    whole
      ? '### Now — this change against its base, every phase (from git, not from any report)'
      : '### Now — uncommitted in this phase (from git, not from any report)',
  ];
  if (now.files.length === 0)
    lines.push(whole ? '  (no code changes)' : '  (no uncommitted code changes)');
  const width = Math.max(0, ...now.files.map((f) => f.path.length));
  for (const f of now.files) {
    lines.push(
      `  ${f.op} ${f.path.padEnd(width)}  +${String(f.additions)} −${String(f.deletions)}`,
    );
  }
  if (now.agentEditedRecords.length > 0) {
    const shown = andMore(now.agentEditedRecords, RECORDS_LISTED).join(', ');
    lines.push(
      `  Pipeline records edited by an agent: ${String(now.agentEditedRecords.length)} (${shown})`,
    );
  }
  return lines.join('\n');
}
