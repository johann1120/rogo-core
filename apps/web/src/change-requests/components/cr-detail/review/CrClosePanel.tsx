'use client';

// The `cr_closer` system step: lands the feature branch on the target branch
// and persists the PR link (see `closeCrHandler` in
// `apps/api/src/change-requests/infrastructure/agents/system/close-cr.ts`). A merge conflict
// is a `failed` record with no output — the generic step-failure notice
// elsewhere on the card covers that; this panel only renders the
// success/completed shape.

import { shortSha } from '@/change-requests/lib/stepState';
import { Button } from '@/shared/components/ui/button';
import { Pill } from '@/shared/components/ui/pill';

import type { ActivityRecordRow } from '../../../lib/snapshotTypes';
import { Highlights, Summary } from '../stepPanelKit';

interface CrCloseWire {
  readonly summary: string;
  readonly merged: boolean;
  // preview-deploy plan, Phase 3 — absent on a record from before this
  // shipped; every such record took today's path, so absent reads as `true`
  // rather than as "unknown declined".
  readonly integrated: boolean;
  readonly prUrl: string | null;
  readonly mergeSha: string | null;
  readonly note: string | null;
}

// Untyped JSON out of `outputData` — a shape this panel does not recognise
// renders nothing rather than throwing in the middle of the CR detail page.
function crCloseOf(record: ActivityRecordRow | null): CrCloseWire | null {
  const output = record?.outputData;
  if (output === null || output === undefined) return null;
  const summary = output['summary'];
  const merged = output['merged'];
  const integrated = output['integrated'];
  const prUrl = output['prUrl'];
  const mergeSha = output['mergeSha'];
  const note = output['note'];
  if (typeof summary !== 'string') return null;
  if (typeof merged !== 'boolean') return null;
  if (integrated !== undefined && typeof integrated !== 'boolean') return null;
  if (prUrl !== null && typeof prUrl !== 'string') return null;
  if (mergeSha !== null && typeof mergeSha !== 'string') return null;
  if (note !== undefined && typeof note !== 'string') return null;
  return {
    summary,
    merged,
    integrated: integrated ?? true,
    prUrl: prUrl ?? null,
    mergeSha: mergeSha ?? null,
    note: typeof note === 'string' ? note : null,
  };
}

function mergedLabel(data: CrCloseWire): string {
  if (!data.integrated) return 'declined';
  if (!data.merged) return 'not merged';
  if (data.mergeSha === null) return 'merged';
  return `merged ${shortSha(data.mergeSha) ?? data.mergeSha}`;
}

// A decline is a terminal, no-more-cycles outcome — the same destructive
// family the status tokens use for `reject`/`kill` verdicts elsewhere
// (`@/lib/status`), never the neutral "not merged" muted the pipeline can
// still revisit.
function mergedPillClass(data: CrCloseWire): string {
  if (!data.integrated) return 'bg-destructive/15 text-destructive';
  if (data.merged) return 'bg-success/15 text-success';
  return 'bg-muted text-muted-foreground';
}

export function CrClosePanel({ record }: { readonly record: ActivityRecordRow | null }) {
  const data = crCloseOf(record);
  if (data === null) return null;

  return (
    <div className="space-y-1.5" data-testid="cr-close-panel">
      <Highlights>
        <Pill data-testid="cr-close-merged" className={mergedPillClass(data)}>
          {mergedLabel(data)}
        </Pill>
        {data.prUrl !== null && (
          <Button asChild size="sm" variant="outline">
            <a href={data.prUrl} target="_blank" rel="noreferrer" data-testid="cr-close-pr-link">
              Open PR
            </a>
          </Button>
        )}
      </Highlights>
      <Summary>
        {data.summary}
        {data.note === null ? '' : ` — ${data.note}`}
      </Summary>
    </div>
  );
}
