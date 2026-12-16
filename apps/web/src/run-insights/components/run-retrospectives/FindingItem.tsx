'use client';

// One finding of a retrospective (_plans/cr-retro/run-retrospective-service.md, 7.2): its
// severity, where a fix goes, its evidence linked to the step it points at, how many runs it was
// seen in, the bots' proposals, and the person's decision — Accept, Not now, Reconsider, Mark fixed
// (in a commit or CR, _plans/retro-findings-tool.md 2.7) — with the work item it filed or linked.
// An accepted finding marked fixed keeps its work item. A filing that did not finish offers File
// it; a `rogo_*` finding where Rogo has no repository offers the draft to copy instead of Accept.

import type { FindingDecidedWire, RunFindingWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useId, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Input } from '@/shared/components/ui/input';
import { Label } from '@/shared/components/ui/label';
import { LocalTime } from '@/shared/components/ui/local-time';
import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE, severityChip } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export interface FindingActions {
  readonly decide: (
    findingId: string,
    decision: 'accepted' | 'not_now' | 'fixed',
    fixedIn?: string,
  ) => Promise<FindingDecidedWire>;
  readonly file: (findingId: string) => Promise<FindingDecidedWire>;
}

interface EvidenceWire {
  attempt?: string;
  session?: string;
  role?: string;
  path?: string;
  commit?: string;
  note?: string;
}

const words = (value: string): string => value.replaceAll('_', ' ');

function evidenceLabel(e: EvidenceWire): string {
  const code = e.path === undefined ? undefined : `${e.path}@${(e.commit ?? '').slice(0, 8)}`;
  return e.note ?? code ?? e.attempt ?? e.session ?? e.role ?? 'the run';
}

// The draft a person copies where Rogo is developed, when it cannot be filed here.
function draftText(finding: RunFindingWire): string {
  const proposal = finding.proposals.at(-1)?.draft;
  const seen = `${finding.severity}, seen in ${String(finding.seenInCrs)} run(s)`;
  return [
    `Title: ${proposal?.title ?? finding.title}`,
    `Cost: ${proposal?.cost ?? seen}`,
    `Proposed fix: ${proposal?.proposedFix ?? finding.suggestion ?? ''}`,
  ].join('\n');
}

function WorkItemLink({ itemRef }: { readonly itemRef: string }) {
  return (
    <Link
      href={`/work-items?item=${encodeURIComponent(itemRef)}`}
      className="text-info hover:underline"
    >
      {itemRef}
    </Link>
  );
}

export function FindingItem({
  crId,
  finding,
  steps,
  actions,
  onChanged,
}: {
  readonly crId: string;
  readonly finding: RunFindingWire;
  // An attempt's activity record id → its step, for `?step=`.
  readonly steps: ReadonlyMap<string, string>;
  readonly actions: FindingActions;
  readonly onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The "Mark fixed" field: null while closed.
  const [fixedIn, setFixedIn] = useState<string | null>(null);
  const fixedInId = useId();

  const act = async (run: () => Promise<FindingDecidedWire>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const decided = await run();
      if (decided.filingError !== null) setError(`Filing did not finish: ${decided.filingError}`);
      onChanged();
    } catch (error_) {
      setError(errorMessage(error_, 'That did not go through'));
    } finally {
      setBusy(false);
    }
  };

  // From the row's accept, never from its latest decision: an accept marked fixed is still one.
  const accepted = finding.accepted;
  const fixedHere = finding.decision === 'fixed';
  const notNowHere = finding.decision === 'not_now';
  const notNowElsewhere = !notNowHere && finding.scopeDecision === 'not_now';
  const fixedElsewhere = !fixedHere && !finding.raisedAfterFix && finding.scopeFixedIn !== null;
  const where = fixedIn?.trim() ?? '';

  const markFixed = async (): Promise<void> => {
    await act(() => actions.decide(finding.id, 'fixed', where));
    setFixedIn(null);
  };

  return (
    <li className="flex flex-col gap-2 border-t pt-3" data-testid="run-finding">
      <div className="flex flex-wrap items-center gap-2">
        <Pill className={severityChip(finding.severity)}>{finding.severity}</Pill>
        <span className="font-medium">{finding.title}</span>
        {finding.seenInCrs > 1 && (
          <span className="text-xs text-muted-foreground">seen in {finding.seenInCrs} runs</span>
        )}
      </div>
      <div className="text-xs text-muted-foreground">
        {words(finding.category)} · {words(finding.target)}
        {finding.step === null ? '' : ` · ${finding.step}`}
      </div>
      {finding.suggestion !== null && (
        <p className={cn('text-sm', AGENT_VOICE)}>{finding.suggestion}</p>
      )}
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {(finding.evidence as EvidenceWire[]).map((e, i) => {
          const step =
            e.attempt === undefined ? undefined : steps.get(e.attempt.split('#')[0] ?? '');
          const label = evidenceLabel(e);
          return (
            <li key={`${finding.id}-${String(i)}`}>
              {step === undefined ? (
                <span className="text-muted-foreground">{label}</span>
              ) : (
                <Link
                  href={`/change-requests/${crId}?step=${encodeURIComponent(step)}`}
                  className="text-info hover:underline"
                >
                  {label}
                </Link>
              )}
            </li>
          );
        })}
      </ul>

      {finding.proposals.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md bg-muted p-2 text-xs" aria-label="Proposals">
          {finding.proposals.map((p) => (
            <li key={p.id}>
              {p.proposer.kind === 'system' ? p.proposer.name : p.proposer.sub} proposes
              {p.draft.title === undefined ? '' : ` “${p.draft.title}”`}: {p.rationale}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {fixedHere && (
          <span className="text-success" data-testid="finding-fixed">
            Fixed in <code>{finding.fixedIn}</code>, by {finding.decidedBy}
            {finding.decidedAt !== null && (
              <>
                {', '}
                <LocalTime iso={finding.decidedAt} style="stamp" />
              </>
            )}
          </span>
        )}
        {fixedElsewhere && (
          <span className="text-muted-foreground" data-testid="finding-fixed-earlier">
            Fixed in an earlier run, in <code>{finding.scopeFixedIn}</code>
            {finding.scopeFixedAt !== null && (
              <>
                {', '}
                <LocalTime iso={finding.scopeFixedAt} style="stamp" />
              </>
            )}
          </span>
        )}
        {finding.raisedAfterFix && (
          <span className="text-warning" data-testid="finding-raised-after-fix">
            Raised again after a fix
            {finding.scopeFixedIn === null ? '' : ` (in ${finding.scopeFixedIn})`}
          </span>
        )}
        {accepted && (
          <span data-testid="finding-decision">
            Accepted{fixedHere ? '' : ` by ${finding.decidedBy ?? ''}`}
            {!fixedHere && finding.decidedAt !== null && (
              <>
                {' '}
                on <LocalTime iso={finding.decidedAt} style="stamp" />
              </>
            )}
            {finding.workItemRef !== null && (
              <>
                {' — '}
                {finding.filing === 'linked' ? 'linked to ' : 'filed as '}
                <WorkItemLink itemRef={finding.workItemRef} />
              </>
            )}
          </span>
        )}
        {accepted && finding.filing === 'pending' && (
          <span className="text-muted-foreground">filing…</span>
        )}
        {accepted && finding.filing === 'did_not_finish' && (
          <>
            <span className="text-warning" data-testid="finding-filing-error">
              Filing did not finish
              {finding.filingError === null ? '.' : `: ${finding.filingError}.`}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void act(() => actions.file(finding.id))}
            >
              File it
            </Button>
          </>
        )}
        {notNowHere && (
          <span data-testid="finding-decision">
            Not now, by {finding.decidedBy}
            {finding.decidedAt !== null && (
              <>
                {', '}
                <LocalTime iso={finding.decidedAt} style="stamp" />
              </>
            )}
          </span>
        )}
        {notNowElsewhere && (
          <span className="text-muted-foreground">
            Not now in an earlier run
            {finding.scopeDecisionAt !== null && (
              <>
                {', '}
                <LocalTime iso={finding.scopeDecisionAt} style="stamp" />
              </>
            )}
          </span>
        )}
        {!accepted && finding.scopeWorkItemRef !== null && (
          <span className="text-muted-foreground">
            Already filed for an earlier run as <WorkItemLink itemRef={finding.scopeWorkItemRef} />
          </span>
        )}
        {!accepted && !fixedHere && finding.canAccept && (
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void act(() => actions.decide(finding.id, 'accepted'))}
          >
            {finding.scopeWorkItemRef === null ? 'Accept' : 'Accept and link'}
          </Button>
        )}
        {!accepted && !fixedHere && !notNowHere && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void act(() => actions.decide(finding.id, 'not_now'))}
          >
            Not now
          </Button>
        )}
        {notNowHere && finding.canAccept && (
          <span className="text-xs text-muted-foreground">(Accept reconsiders it.)</span>
        )}
        {!fixedHere && fixedIn === null && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setFixedIn('');
            }}
          >
            Mark fixed
          </Button>
        )}
      </div>
      {!fixedHere && fixedIn !== null && (
        <form
          className="flex flex-wrap items-end gap-2 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void markFixed();
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={fixedInId}>Fixed in (a commit or a change request)</Label>
            <Input
              id={fixedInId}
              value={fixedIn}
              placeholder="abc1234 or CR-23"
              maxLength={80}
              onChange={(event) => {
                setFixedIn(event.target.value);
              }}
            />
          </div>
          <Button type="submit" size="sm" disabled={busy || where.length < 4}>
            Save
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setFixedIn(null);
            }}
          >
            Cancel
          </Button>
        </form>
      )}
      {!accepted && !fixedHere && !finding.canAccept && (
        <div className="flex flex-col gap-1 text-xs" data-testid="finding-draft">
          <span className="text-muted-foreground">
            A fix to Rogo itself: Rogo’s repository is not registered here. Copy this to where Rogo
            is developed.
          </span>
          <pre className="whitespace-pre-wrap rounded-md bg-muted p-2">{draftText(finding)}</pre>
        </div>
      )}
      {error !== null && <p className="text-xs text-destructive">{error}</p>}
    </li>
  );
}
