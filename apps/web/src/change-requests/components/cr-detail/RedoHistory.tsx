'use client';

// The redo requests of a change request, in its page's history
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "Screens"; the prototype's
// `redoEntry`, screen 4): who asked and when, which step, the instructions, what it reset, and
// whether the update from main merged — or, for a redo from the first step, that the branch
// started over on the target branch's head, with no update from main to say
// (_plans/conversation-windows-and-detail-level.md Phase 6). A conflict names its files and leads
// to the merge conflict tool, where a person decides every conflict and the merge completes the
// redo (_plans/merge-conflict-with-main.md 4.3), beside Redo… again, without the update.

import type { RedoRequestView } from '@rogo/api-schemas';
import { countOf, listOf } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useState } from 'react';

import { midSentence } from '@/change-requests/components/RedoDialog';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { formatStamp } from '@/shared/lib/formatDuration';
import { cn } from '@/shared/lib/utils';

import { mergeConflictHref } from './base-conflict/BaseConflictPanel';
import { RESOLVE_LABEL } from './base-conflict/baseConflictWords';
import { useRedo } from './RedoHost';

function Sha({ sha }: { readonly sha: string }) {
  return <code className="font-mono text-xs text-foreground">{sha.slice(0, 7)}</code>;
}

export function whoWords(by: RedoRequestView['requestedBy']): string {
  return by.kind === 'system' ? `the ${by.name}` : by.name;
}

// What it cleared, from the preview the person confirmed.
function clearedWords(replaces: NonNullable<RedoRequestView['replaces']>): string | null {
  const parts: string[] = [];
  if (replaces.phases.length > 0) {
    parts.push(
      `superseded ${replaces.phases.length === 1 ? 'phase' : 'phases'} ${listOf(replaces.phases.map((p) => String(p.phaseNumber)))}`,
    );
  }
  if (replaces.tickets.length > 0) {
    parts.push(
      `cancelled ${countOf(replaces.tickets.length, 'ticket')}: ${listOf([...new Set(replaces.tickets.map((t) => t.step))])}`,
    );
  }
  if (replaces.verdicts.length > 0)
    parts.push(`cleared ${countOf(replaces.verdicts.length, 'verdict')}`);
  if (parts.length === 0) return null;
  const sentence = parts.join('; ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

// How the update from main went, once the redo is under way.
function updatedWords(r: RedoRequestView, ahead: number | null): string {
  // Its update conflicted and a person merged it in the merge conflict tool.
  if (r.conflict !== null && r.conflict.length > 0) {
    return `Updated from main: the conflicts in ${listOf(r.conflict)} were decided by hand and merged; `;
  }
  return ahead === null || ahead === 0
    ? 'Updated from main; '
    : `Updated from main: ${countOf(ahead, 'commit')} merged cleanly; `;
}

// A live request (waiting, failed, conflicted) opens by default; resolved history folds.
function opensByDefault(r: RedoRequestView): boolean {
  return r.outcome === null || r.outcome === 'failed' || r.outcome === 'update_conflicted';
}

function RedoEntry({
  request,
  crId,
  crNumber,
  fresh,
}: {
  readonly request: RedoRequestView;
  readonly crId: string | null;
  readonly crNumber: number;
  readonly fresh: boolean;
}) {
  const redo = useRedo();
  const r = request;
  const [choice, setChoice] = useState<{
    open: boolean;
    outcome: RedoRequestView['outcome'];
  } | null>(null);
  const open = choice !== null && choice.outcome === r.outcome ? choice.open : opensByDefault(r);
  const ref = `refs/rogo/redo/cr-${String(crNumber)}/${String(r.number)}`;
  const ahead = r.replaces?.branch.base.ahead ?? null;
  const dropped = r.replaces?.branch.dropped.count ?? null;
  const cleared = r.replaces === null ? null : clearedWords(r.replaces);
  const conflict = r.outcome === 'update_conflicted' ? (r.conflict ?? []) : null;
  const stepIndex = r.replaces?.target.stepIndex ?? null;
  // The preview the person confirmed says whether it started over (a request before it was said
  // reads as not).
  const startedOver = r.replaces?.branch.startsOver === true;
  const base = r.replaces?.branch.base.branch ?? 'its target branch';

  return (
    <li
      className="border-t py-2 first:border-t-0"
      data-testid="redo-entry"
      data-outcome={r.outcome ?? 'waiting'}
    >
      <Disclosure
        open={open}
        onClick={(event) => {
          if (
            !(event.target instanceof Element) ||
            event.target.closest('summary')?.parentElement !== event.currentTarget
          )
            return;
          // Bind the choice to the outcome at click time. React writes `open`;
          // its later native toggle events only restate the prop and are ignored.
          event.preventDefault();
          setChoice({ open: !open, outcome: r.outcome });
        }}
        onToggle={(next) => {
          setChoice({ open: next, outcome: r.outcome });
        }}
        className={cn(
          'min-w-0 rounded-md border bg-muted/25 px-3 py-2.5',
          fresh && 'motion-safe:animate-[rogo-fade-in_350ms_ease-out]',
        )}
        summaryClassName="text-[13px] font-semibold"
        summary={
          <>
            Redo {r.number}: {r.label} · {formatStamp(r.requestedAt)} ·{' '}
            <span
              className={cn(
                'text-muted-foreground',
                r.outcome === null && 'text-info',
                (r.outcome === 'failed' || r.outcome === 'update_conflicted') && 'text-destructive',
              )}
            >
              {r.outcome ?? 'waiting'}
            </span>
          </>
        }
      >
        <div className="flex min-w-0 flex-col gap-1.5 pt-1.5">
          <p className="text-xs text-muted-foreground">requested by {whoWords(r.requestedBy)}</p>
          {r.instructions === null ? (
            <p className="text-xs text-muted-foreground">No instructions.</p>
          ) : (
            <p className="whitespace-pre-line border-l-2 pl-2.5 text-[13px]">{r.instructions}</p>
          )}
          <ul className="flex list-disc flex-col gap-0.5 pl-4 text-xs text-muted-foreground marker:text-muted-foreground/60">
            {r.headBefore !== null && r.resetTo !== null && !startedOver && (
              <li>
                Reset the branch from <Sha sha={r.headBefore} /> to <Sha sha={r.resetTo} />, where{' '}
                {midSentence(r.label)} started
                {dropped === null || dropped === 0
                  ? '.'
                  : `; ${countOf(dropped, 'commit')} kept under ${ref}.`}
              </li>
            )}
            {r.headBefore !== null && r.resetTo !== null && startedOver && (
              <li>
                Started the branch over from <Sha sha={r.headBefore} /> on {base}’s head{' '}
                <Sha sha={r.resetTo} />, its brief and intake documents carried onto it
                {dropped === null || dropped === 0
                  ? '.'
                  : `; ${countOf(dropped, 'commit')} kept under ${ref}.`}
              </li>
            )}
            {r.appliedAt !== null && r.resetTo === null && (
              <li>The branch was not reset: {midSentence(r.label)} ran on top of it.</li>
            )}
            {cleared !== null && <li>{cleared}</li>}
            {r.updateBase && r.baseAfter !== null && !startedOver && (
              <li>
                {updatedWords(r, ahead)}
                the base is now <Sha sha={r.baseAfter} />.
              </li>
            )}
            {!r.updateBase && !startedOver && (
              <li>
                {ahead === null || ahead === 0
                  ? 'Not updated from main.'
                  : `Not updated from main: the base stays ${countOf(ahead, 'commit')} behind.`}
              </li>
            )}
            {r.outcome === 'applied' && r.appliedAt !== null && (
              <li>
                Applied {formatStamp(r.appliedAt)}; {midSentence(r.label)} runs again.
              </li>
            )}
            {r.outcome === null && (
              <li>Waiting for the run to reach its next wait, where the branch is reset.</li>
            )}
            {r.outcome === 'superseded' && (
              <li>Superseded by a later redo before it was applied.</li>
            )}
            {r.outcome === 'failed' && (
              <li className="text-destructive">
                Failed{r.reason === null ? '.' : `: ${r.reason}`}
              </li>
            )}
          </ul>
          {conflict !== null && (
            <div
              className="flex flex-col gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-[13px]"
              role="note"
            >
              <p>
                <b className="font-semibold text-destructive">Update from main conflicted</b> in the
                files below. The branch stays at{' '}
                {r.resetTo === null ? 'the reset point' : <Sha sha={r.resetTo} />}, and every step
                fails with these files named until the conflicts are decided and merged, or someone
                redoes again without the update.
              </p>
              <p className="flex flex-wrap gap-1">
                {conflict.map((file) => (
                  <code
                    key={file}
                    className="rounded-sm border bg-card px-1.5 font-mono text-[11px] leading-5"
                  >
                    {file}
                  </code>
                ))}
              </p>
              <span className="flex flex-wrap gap-2">
                {crId !== null && (
                  <Button asChild size="sm">
                    <Link href={mergeConflictHref(crId)} data-testid="redo-resolve-conflicts">
                      {RESOLVE_LABEL}
                    </Link>
                  </Button>
                )}
                {redo !== null && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      redo.open({
                        at: stepIndex === null ? null : { stepIndex, phaseId: r.phaseId },
                        instructions: r.instructions ?? '',
                        updateBase: false,
                      });
                    }}
                  >
                    Redo…
                  </Button>
                )}
              </span>
            </div>
          )}
        </div>
      </Disclosure>
    </li>
  );
}

/** The change request's redo requests, newest first; nothing when it was never redone. */
// The page shows the current run (_plans/activity-data-model.md 5.3). A restart keeps every earlier
// run and its redo requests (Phase 6), so with the snapshot's run tree the history keeps only the
// requests of the current run: one applied, or filed, at or after the run started. The start-over
// that opened the run (`run.redoRequestId`) is the moment the page starts from: its row stays on the
// record — the first step reads its instructions from it, and an act filed under an execution id is
// found by it — and the history leaves it out, as it leaves out any applied start-over. Waiting,
// failed or conflicted, a start-over shows like any redo. Without a current run in a tree (an api
// from before it, a CR never started or reset to a draft) every request shows but the applied
// start-overs.
export function shownRedoRequests(
  requests: readonly RedoRequestView[],
  runTree?: Pick<CrSnapshot, 'runs' | 'currentRunId'> | null,
): readonly RedoRequestView[] {
  const kept = requests.filter(
    (r) => !(r.outcome === 'applied' && r.replaces?.branch.startsOver === true),
  );
  const run = runTree?.runs?.find((candidate) => candidate.id === runTree.currentRunId);
  if (run === undefined) return kept;
  const startedMs = Date.parse(run.startedAt);
  return kept.filter(
    (r) => r.id !== run.redoRequestId && Date.parse(r.appliedAt ?? r.requestedAt) >= startedMs,
  );
}

export function RedoHistory({
  requests: all,
  runTree = null,
  crId = null,
  crNumber,
  freshNumber = null,
}: {
  readonly requests: readonly RedoRequestView[];
  // The snapshot's runs and current run: the history shows the current run's requests only.
  readonly runTree?: Pick<CrSnapshot, 'runs' | 'currentRunId'> | null;
  // The change request, for a conflicted redo's way to the merge conflict tool; without it the
  // box offers Redo… alone.
  readonly crId?: string | null;
  readonly crNumber: number;
  // The request just made on this page, shown arriving.
  readonly freshNumber?: number | null;
}) {
  const requests = shownRedoRequests(all, runTree);
  // Open while any request is live or was just made here; resolved history folds
  // (_plans/cr-focus-view-declutter.md 2.2). `Disclosure` has no `defaultOpen`, so it is
  // controlled like `RedoEntry`: the person's choice once they toggle it, the computed default
  // otherwise. The default latches open: a request resolving or a second redo arriving never
  // closes the section on someone reading it.
  const opens =
    requests.some((r) => opensByDefault(r)) ||
    (freshNumber !== null && requests.some((r) => r.number === freshNumber));
  const [choice, setChoice] = useState<boolean | null>(null);
  const [opened, setOpened] = useState(opens);
  if (opens && !opened) setOpened(true);
  const open = choice ?? opened;
  if (requests.length === 0) return null;
  return (
    <section
      aria-labelledby="redo-history-title"
      className="rounded-lg border p-4"
      data-testid="redo-history"
    >
      <Disclosure
        open={open}
        onClick={(event) => {
          if (
            !(event.target instanceof Element) ||
            event.target.closest('summary')?.parentElement !== event.currentTarget
          )
            return;
          // React writes `open`; its later native toggle events only restate the prop.
          event.preventDefault();
          setChoice(!open);
        }}
        onToggle={setChoice}
        summary={
          <h2 id="redo-history-title" className="inline text-sm font-semibold">
            Redo requests ({requests.length})
          </h2>
        }
      >
        <ol className="mt-2 flex flex-col">
          {requests.map((request) => (
            <RedoEntry
              key={request.id}
              request={request}
              crId={crId}
              crNumber={crNumber}
              fresh={request.number === freshNumber}
            />
          ))}
        </ol>
      </Disclosure>
    </section>
  );
}
