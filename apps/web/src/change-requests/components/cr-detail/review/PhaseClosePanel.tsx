'use client';

// The `phase_closer` system step: a thin finalizer (asserts a commit exists,
// surfaces completion metadata). Deliberately minimal: the progress strip is
// the real view of a phase's completion, this card is just the receipt.

import { shortSha } from '@/change-requests/lib/stepState';
import { diffCount } from '@/shared/lib/status';

import { type NumberItem, Numbers } from '../kit/Numbers';
import { Verdict } from '../kit/Verdict';
import type { PanelFileProps } from '../panelFileProps';

interface PhaseCloseWire {
  readonly summary: string;
  readonly phaseNumber: number;
  readonly commitSha: string | null;
}

function phaseCloseOf(record: PanelFileProps['record']): PhaseCloseWire | null {
  const output = record?.outputData;
  if (output === null || output === undefined) return null;
  const summary = output['summary'];
  const phaseNumber = output['phaseNumber'];
  const commitSha = output['commitSha'];
  if (typeof summary !== 'string') return null;
  if (typeof phaseNumber !== 'number') return null;
  if (commitSha !== null && typeof commitSha !== 'string') return null;
  return { summary, phaseNumber, commitSha: commitSha ?? null };
}

export function PhaseClosePanel({ record, changes }: PanelFileProps) {
  const data = phaseCloseOf(record);
  if (data === null) return null;

  const totals = [...(changes?.values() ?? [])].reduce(
    (sum, f) => ({
      additions: sum.additions + f.additions,
      deletions: sum.deletions + f.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
  const counts = diffCount(totals.additions, totals.deletions);
  const items: NumberItem[] =
    changes === undefined || changes.size === 0
      ? []
      : [
          {
            value: (
              <>
                <span className="text-success">{counts.additions}</span>{' '}
                <span className="text-destructive">{counts.deletions}</span>
              </>
            ),
            label: 'lines',
          },
        ];

  return (
    <div className="space-y-1.5" data-testid="phase-close-panel">
      <Verdict
        tone={data.commitSha === null ? 'muted' : 'success'}
        verdict={`Phase ${String(data.phaseNumber)} closed`}
        qualifier={
          data.commitSha === null ? '' : ` at ${shortSha(data.commitSha) ?? data.commitSha}`
        }
      />
      <Numbers items={items} />
    </div>
  );
}
