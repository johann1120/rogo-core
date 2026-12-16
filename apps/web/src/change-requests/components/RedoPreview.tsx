// What a redo replaces (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "What a redo
// replaces: the preview"; the prototype's redo dialog, screen 3): the steps that run again, the
// documents rewritten, the verdicts and tickets cleared, the phases superseded, the branch — the
// commit it returns to, the commits dropped, and main's commits and whether they merge cleanly —
// and what was spent. Each section is folded but for its count, so the dialog reads as a list of
// numbers until the person opens the one they want to check. A redo from the first step starts
// the branch over on the target branch's head (_plans/conversation-windows-and-detail-level.md
// 6.4), and its branch section says that instead.

import type { RedoPreview as RedoPreviewData } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';

import { Disclosure } from '@/shared/components/ui/disclosure';
import { ChevronRightIcon } from '@/shared/components/ui/icons';
import { formatUsageOrLegacy } from '@/shared/lib/formatUsage';
import { cn } from '@/shared/lib/utils';

function shortSha(sha: string | null): string {
  return sha === null ? 'unknown' : sha.slice(0, 7);
}

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** "they merge cleanly" / "they conflict in a.ts and b.ts" / the base unknown. */
export function mergeWords(base: RedoPreviewData['branch']['base']): string {
  if (base.clean === null)
    return `whether they merge cleanly is not known: ${base.branch} could not be read`;
  if (base.clean) return 'they merge cleanly';
  // The branch as it is merges cleanly; the redo drops what settled it (_plans/next-actions.md 4.7).
  if (base.headClean === true)
    return `the branch as it is merges cleanly, but from where the redo starts they conflict in ${base.conflicts.join(', ')}`;
  return `they conflict in ${base.conflicts.join(', ')}`;
}

/** "main is 4 commits ahead" / "main is not ahead". */
export function aheadWords(base: RedoPreviewData['branch']['base']): string {
  return base.ahead === 0
    ? `${base.branch} has nothing new`
    : `${base.branch} is ${countOf(base.ahead, 'commit')} ahead`;
}

function Row({ children, aside }: { readonly children: ReactNode; readonly aside?: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3">
      <span className="min-w-0 truncate">{children}</span>
      {aside === undefined ? (
        <span />
      ) : (
        <span className="whitespace-nowrap text-right text-xs text-muted-foreground">{aside}</span>
      )}
    </div>
  );
}

function Note({ children }: { readonly children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

function Sha({ sha }: { readonly sha: string | null }) {
  return <code className="font-mono text-xs">{shortSha(sha)}</code>;
}

// What the replaced steps spent, with the tokens and the ~ of an estimate beside it
// (tokens-and-cost-everywhere 5.2); a request filed before they were carried reads "tokens not
// recorded".
function Spent({ preview }: { readonly preview: RedoPreviewData }) {
  const { text, tooltip } = formatUsageOrLegacy(preview.usage, preview.spentUsd);
  return (
    <span data-testid="redo-spent" title={tooltip}>
      {text}
    </span>
  );
}

function Section({
  title,
  count,
  warn = false,
  children,
}: {
  readonly title: string;
  readonly count: ReactNode;
  readonly warn?: boolean;
  readonly children?: ReactNode;
}) {
  const head = (
    <>
      <span className="min-w-0">{title}</span>
      <span
        className={cn(
          'text-right text-xs tabular-nums text-muted-foreground max-sm:col-start-2 max-sm:text-left',
          warn && 'text-destructive',
        )}
      >
        {count}
      </span>
    </>
  );
  if (children === undefined) {
    return (
      <div className="grid min-h-9.5 grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1.5 text-[13px] max-sm:grid-cols-[0.875rem_minmax(0,1fr)]">
        <span aria-hidden="true" />
        {head}
      </div>
    );
  }
  return (
    <Disclosure
      className="group"
      summaryClassName="grid min-h-9.5 list-none grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center gap-2 px-3 py-1.5 text-[13px] outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 max-sm:grid-cols-[0.875rem_minmax(0,1fr)] [&::-webkit-details-marker]:hidden"
      summary={
        <>
          <ChevronRightIcon className="size-3 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none" />
          {head}
        </>
      }
    >
      <div className="flex flex-col gap-1.5 bg-muted/20 py-2 pr-3 pl-8.5 text-[13px]">
        {children}
      </div>
    </Disclosure>
  );
}

type Preview = RedoPreviewData;

function RunsAgain({ preview }: { readonly preview: Preview }) {
  return (
    <Section title="Runs again" count={countOf(preview.runsAgain.length, 'step')}>
      {preview.runsAgain.map((step) => (
        <div key={step.label} className="flex flex-col gap-0.5">
          <span>{step.label}</span>
          {step.phases.length > 0 && (
            <span className="text-xs text-muted-foreground">
              Every phase, planned again: {step.phases.join('; ')}
            </span>
          )}
        </div>
      ))}
    </Section>
  );
}

function Documents({ preview }: { readonly preview: Preview }) {
  const none = preview.documents.length === 0;
  return (
    <Section title="Documents rewritten" count={none ? 'none' : String(preview.documents.length)}>
      {none ? (
        <Note>None of the steps it replaces wrote a document.</Note>
      ) : (
        <>
          {preview.documents.map((doc) => (
            <Row key={doc.path} aside={`${doc.step}, ${when(doc.writtenAt)}`}>
              <code className="font-mono text-xs">{doc.path}</code>
            </Row>
          ))}
          <Note>Their earlier versions stay in git, under the kept head.</Note>
        </>
      )}
    </Section>
  );
}

function Cleared({ preview }: { readonly preview: Preview }) {
  const judged =
    preview.verdicts.length === 0 ? 'no verdict' : countOf(preview.verdicts.length, 'verdict');
  const none = preview.verdicts.length === 0 && preview.tickets.length === 0;
  return (
    <Section
      title="Verdicts cleared, tickets cancelled"
      count={`${judged}, ${countOf(preview.tickets.length, 'ticket')}`}
    >
      {none ? (
        <Note>No verdict is given and no ticket is open in the steps it replaces.</Note>
      ) : (
        <>
          {preview.verdicts.map((v) => (
            <Row key={`${v.step}:${v.activityType}`} aside={`${v.verdict}, cleared`}>
              {v.step}
            </Row>
          ))}
          {preview.tickets.map((t) => (
            <Row key={t.id} aside="open, cancelled">
              {t.step}
            </Row>
          ))}
        </>
      )}
    </Section>
  );
}

function Phases({ preview }: { readonly preview: Preview }) {
  const files = preview.phases.reduce((sum, p) => sum + p.files.length, 0);
  const none = preview.phases.length === 0;
  const count = none
    ? 'none'
    : `${countOf(preview.phases.length, 'phase')}, ${countOf(files, 'file')}`;
  const nothing =
    preview.target.scope === 'phase'
      ? 'A phase’s own redo supersedes nothing.'
      : 'No phase has run yet.';
  return (
    <Section title="Phases superseded" count={count}>
      {none ? (
        <Note>{nothing}</Note>
      ) : (
        <>
          {preview.phases.map((p) => (
            <Row
              key={p.phaseNumber}
              aside={
                <>
                  {p.commitSha !== null && (
                    <>
                      <Sha sha={p.commitSha} />{' '}
                    </>
                  )}
                  {`${countOf(p.files.length, 'file')}, ${p.status.replaceAll('_', ' ')}`}
                </>
              }
            >
              {`Phase ${String(p.phaseNumber)}: ${p.name}`}
            </Row>
          ))}
          <Note>The next generation of phases is planned again from the new release plan.</Note>
        </>
      )}
    </Section>
  );
}

// "returns to 4b2d8e1, drops 2 commits, then merges main", "starts over on main at e2f81c4,
// drops 5 commits", or "not reset".
function branchCount(branch: Preview['branch'], updateBase: boolean): string {
  if (branch.resetTo === null) return 'not reset';
  const drops = `drops ${countOf(branch.dropped.count, 'commit')}`;
  if (branch.startsOver) {
    return `starts over on ${branch.base.branch} at ${shortSha(branch.resetTo)}, ${drops}`;
  }
  const then = updateBase ? `, then merges ${branch.base.branch}` : '';
  return `returns to ${shortSha(branch.resetTo)}, ${drops}${then}`;
}

// Why it is not reset, in words.
function notResetWords(branch: Preview['branch']): string {
  switch (branch.notReset ?? 'no_head_at_start') {
    case 'no_worktree': {
      return 'It has no worktree to read, so the branch is not reset: the step runs on top of it, as before.';
    }
    case 'no_head_at_start': {
      return 'Its steps ran before Rogo recorded where each started, so the branch is not reset: the step runs on top of it, as before.';
    }
    case 'no_base': {
      return `Origin has no ${branch.base.branch} to start over on: the redo stops, saying so, and its first step does not run.`;
    }
  }
}

// What the target branch has that the branch does not: merged by an update, or — starting over —
// what the new run starts on.
function baseWords(branch: Preview['branch']): string {
  const { base } = branch;
  if (branch.startsOver) {
    return base.ahead === 0
      ? `${base.branch} has nothing new since its run started; its brief and intake documents are carried onto its head.`
      : `${aheadWords(base)} of where its run started: the new run starts on them, its brief and intake documents carried over.`;
  }
  return base.ahead === 0
    ? `${aheadWords(base)} since its base.`
    : `${aheadWords(base)} of its base: ${mergeWords(base)}.`;
}

function Dropped({
  dropped,
  keptRef,
}: {
  readonly dropped: Preview['branch']['dropped'];
  readonly keptRef: string | null;
}) {
  if (dropped.count === 0) return null;
  const more = dropped.count - dropped.commits.length;
  return (
    <>
      <Note>The commits dropped, kept under {keptRef ?? 'the old head'}:</Note>
      {dropped.commits.map((c) => (
        <Row key={c.sha}>
          <Sha sha={c.sha} /> {c.subject}
        </Row>
      ))}
      {more > 0 && <Note>and {countOf(more, 'more')}.</Note>}
    </>
  );
}

function Branch({
  preview,
  updateBase,
  keptRef,
}: {
  readonly preview: Preview;
  readonly updateBase: boolean;
  readonly keptRef: string | null;
}) {
  const { branch } = preview;
  return (
    <Section
      title="The branch"
      count={branchCount(branch, updateBase)}
      warn={updateBase && !branch.startsOver && branch.base.clean === false}
    >
      {branch.resetTo === null ? (
        <Note>{notResetWords(branch)}</Note>
      ) : (
        <>
          <Row aside={<Sha sha={branch.head} />}>Head now</Row>
          <Row aside={<Sha sha={branch.resetTo} />}>
            {branch.startsOver
              ? `Starts over at, the latest ${branch.base.branch}’s head`
              : `Returns to, where ${preview.target.label}’s latest run started`}
          </Row>
          <Dropped dropped={branch.dropped} keptRef={keptRef} />
        </>
      )}
      <Note>{baseWords(branch)}</Note>
    </Section>
  );
}

export function RedoPreview({
  preview,
  updateBase,
  keptRef,
  labelledBy,
}: {
  readonly preview: Preview;
  // Whether the person asked to update from main first: the branch's count says so.
  readonly updateBase: boolean;
  // Where the head it replaces is kept (`refs/rogo/redo/cr-<n>/<number>`); null when unknown.
  readonly keptRef: string | null;
  // The id of what names it on screen ("What this replaces").
  readonly labelledBy?: string;
}) {
  return (
    <section
      aria-labelledby={labelledBy}
      className="flex flex-col divide-y overflow-hidden rounded-md border"
      data-testid="redo-preview"
    >
      <RunsAgain preview={preview} />
      <Documents preview={preview} />
      <Cleared preview={preview} />
      <Phases preview={preview} />
      <Branch preview={preview} updateBase={updateBase} keptRef={keptRef} />
      <Section title="Spent on what it replaces" count={<Spent preview={preview} />} />
    </section>
  );
}
