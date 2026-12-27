'use client';

// One gate cycle, from the doer's run to the gate's decision (in-session-doer-validation 11.3;
// the design is the plan's Notes → "UI design (11.1)"). The bottom panel's `Gate cycles` tab: a
// picker for the gate (hidden when one gate ran) and the cycle (hidden when one cycle ran), then
// the cycle as a vertical spine, in the order things happened — 1 Doer run, 2 Validators,
// 3 Answer round, 4 Re-runs, 5 Decision. A stage that did not happen is one muted line, so the
// numbering never jumps: the sequence is the information.
//
// It points into the cards, never duplicates one: each stage's first line is a button calling
// the page's `onSelect(nodeId, activityType)` — or `onSelectMember` for a panel member — and only
// what no card shows in sequence (a refusal's codes, a judge round's calls) opens in a dialog.
// The stage that decided the cycle is the one thing highlighted. A reviewer's refused submits
// list under the stage it ran in, as the doer's do, and the header counts every record's.
//
// The data is `gateCycleModel.ts`'s; this file only draws it.
//
// Below the spine, a rejected cycle's failed list (obligation-list-review-and-scoped-revision
// 2.2): every rejection the round handed the next doer, each entry drawn as the doer's obligation
// ledger draws it (`FailedEntry.tsx`). A cycle from before the failed list shows none. The next
// cycle's doer stage lists what its revise changed (3.4) — each part, the failed entries it
// fixes, any part outside the failed list — drawn as the doer's card draws it (`RevisedParts.tsx`).

import { countOf } from '@rogo/api-schemas/primitives';
import { createContext, type ReactNode, useContext, useState } from 'react';

import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import { gateBudgetLabel } from '@/change-requests/lib/gateBudget';
import type { PanelMemberSelection } from '@/change-requests/lib/panel';
import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Markdown } from '@/shared/components/ui/markdown';
import { Pill } from '@/shared/components/ui/pill';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import {
  AGENT_VOICE,
  DEFAULT_STATUS_CHIP,
  gateDecisionChip,
  gateStageDot,
  gateVerdictChip,
  judgeCallChip,
  obligationLevelChip,
} from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import type { RevisedParts } from '../../lib/reviseStamps';
import type { CrSnapshot } from '../../lib/snapshotTypes';
import { CarriedFromPill, shortRecordId } from './CarriedFromPill';
import { FailedEntryBody, FailedSource, keyedEntries } from './FailedEntry';
import {
  type AgentName,
  type AnswerStage,
  type DecisionStage,
  type DoerStage,
  decisionLabel,
  deriveGateCycle,
  type GateCycleModel,
  type GateCyclePick,
  type GateRef,
  type JudgeCallView,
  type JudgeCarriedView,
  type JudgeRoundView,
  type PanelLine,
  type RefusedSubmit,
  type ReviewerEntry,
  type ReviewersStage,
  type RoundFailedList,
  resolvePick,
  type StageKey,
  type StageOutcome,
} from './gateCycleModel';
import { foldedBody } from './obligationTitles';
import { RevisedPartLine } from './RevisedParts';
import { stepStateTone } from './stepPanelKit';
import { submitTallyLine } from './validationTimelineModel';

/** The bottom panel's tab id (`bottom-tab-gate-cycles`). */
export const GATE_CYCLES_TAB = 'gate-cycles';

/**
 * What a gate card's "Show cycle N" reaches: the page's gate cycles tab, at the gate of the step
 * on screen. Null where the page offers no such tab (no gate has run, or no page around it).
 */
export interface GateCycleLink {
  readonly canShow: (cycle: number) => boolean;
  readonly show: (cycle: number) => void;
}

export const GateCycleLinkContext = createContext<GateCycleLink | null>(null);

export function useGateCycleLink(): GateCycleLink | null {
  return useContext(GateCycleLinkContext);
}

type OnSelect = (nodeId: string, activityType: string) => void;
type OnSelectMember = (nodeId: string, member: PanelMemberSelection) => void;

interface Handlers {
  readonly onSelect: OnSelect;
  readonly onSelectMember: OnSelectMember;
}

// ── The frame ────────────────────────────────────────────────────────────────

export function GateCycleView({
  snapshot,
  gates,
  agents = [],
  pick,
  onPick,
  onSelect,
  onSelectMember,
}: {
  readonly snapshot: CrSnapshot;
  // `gatesWithCycles(snapshot)`, which the page also uses to decide whether the tab exists.
  readonly gates: readonly GateRef[];
  readonly agents?: readonly AgentName[] | undefined;
  readonly pick: GateCyclePick | null;
  readonly onPick: (pick: GateCyclePick) => void;
  readonly onSelect: OnSelect;
  readonly onSelectMember: OnSelectMember;
}) {
  const shown = resolvePick(gates, pick);
  if (shown === null) return null;
  const { gate, cycle } = shown;
  const model = deriveGateCycle(snapshot, gate, cycle, agents);
  const cycles = Array.from({ length: gate.cycles }, (_, i) => String(i + 1));
  return (
    <section className="flex flex-col gap-3 text-sm" data-testid="gate-cycle-view">
      {(gates.length > 1 || gate.cycles > 1) && (
        <div className="flex flex-wrap items-center gap-2">
          {gates.length > 1 && (
            <SegmentedControl
              aria-label="Gate"
              size="sm"
              data-testid="gate-cycle-gate-picker"
              options={gates.map((g) => ({ value: g.key, label: g.label }))}
              value={gate.key}
              onValueChange={(key) => {
                onPick({ gateKey: key, cycle: gates.find((g) => g.key === key)?.cycles ?? 1 });
              }}
            />
          )}
          {gate.cycles > 1 && (
            <SegmentedControl
              aria-label="Cycle"
              size="sm"
              data-testid="gate-cycle-cycle-picker"
              options={cycles.map((c) => ({ value: c, label: `cycle ${c}` }))}
              value={String(cycle)}
              onValueChange={(c) => {
                onPick({ gateKey: gate.key, cycle: Number(c) });
              }}
            />
          )}
        </div>
      )}
      {model === null ? (
        <p className="text-muted-foreground">This gate&apos;s records are not in the snapshot.</p>
      ) : (
        <GateCycle
          model={model}
          labelOf={(type) => activityLabel(activityLabels(snapshot), type)}
          onSelect={onSelect}
          onSelectMember={onSelectMember}
          onPickCycle={(next) => {
            onPick({ gateKey: gate.key, cycle: next });
          }}
        />
      )}
    </section>
  );
}

function GateCycle({
  model,
  labelOf,
  onSelect,
  onSelectMember,
  onPickCycle,
}: Handlers & {
  readonly model: GateCycleModel;
  readonly labelOf: (activityType: string) => string;
  readonly onPickCycle: (cycle: number) => void;
}) {
  const handlers = { onSelect, onSelectMember };
  const highlight = (stage: StageKey): string | null => {
    if (model.deciding?.stage !== stage) return null;
    return model.deciding.tone === 'destructive' ? 'bg-destructive/10' : 'bg-warning/10';
  };
  return (
    <div className="flex flex-col gap-3" data-testid="gate-cycle">
      <CycleHeader model={model} />
      <ol className="ml-1.5 flex flex-col gap-1 border-border border-l" data-testid="gate-spine">
        <DoerBlock stage={model.doer} highlight={highlight('doer')} {...handlers} />
        <ReviewersBlock
          stageKey="validators"
          n={2}
          name="Validators"
          stage={model.validators}
          empty="No validator has run this cycle"
          highlight={highlight('validators')}
          {...handlers}
        />
        <AnswerBlock stage={model.answers} highlight={highlight('answers')} {...handlers} />
        <ReviewersBlock
          stageKey="reruns"
          n={4}
          name="Re-runs"
          stage={model.reruns}
          empty="No re-runs this cycle"
          highlight={highlight('reruns')}
          {...handlers}
        />
        <DecisionBlock
          stage={model.decision}
          cycle={model.cycle}
          cyclesRun={model.gate.cycles}
          highlight={highlight('decision')}
          onPickCycle={onPickCycle}
        />
      </ol>
      {(model.decision.decision === 'revise' || model.decision.decision === 'exhausted') &&
        model.failedList !== null &&
        model.failedList.entries.length > 0 && (
          <FailedListSection
            list={model.failedList}
            labelOf={labelOf}
            obligationTitles={model.obligationTitles}
          />
        )}
    </div>
  );
}

// ── The round's failed list ────────────────────────────────────────────────

function FailedListSection({
  list,
  labelOf,
  obligationTitles,
}: {
  readonly list: RoundFailedList;
  readonly labelOf: (activityType: string) => string;
  readonly obligationTitles: ReadonlyMap<string, string>;
}) {
  return (
    <section
      className="flex flex-col gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs"
      data-testid="gate-failed-list"
      data-from={list.from}
    >
      <h4 className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium text-foreground">Failed list</span>
        <span className="text-muted-foreground" data-testid="gate-failed-list-count">
          {countOf(list.entries.length, 'entry', 'entries')} handed to the next doer
        </span>
      </h4>
      {list.from === 'reviewers' && (
        <p className="text-muted-foreground">
          The reviewers&apos; own disputes — the next run&apos;s record carries the round&apos;s
          whole list.
        </p>
      )}
      <ul className="flex flex-col gap-1.5">
        {keyedEntries(list.entries).map(({ key, entry }) => (
          <li
            key={key}
            className="flex flex-col gap-0.5 border-t pt-1.5 first:border-t-0 first:pt-0"
            data-testid="gate-failed-entry"
            data-source={entry.source}
          >
            <FailedSource entry={entry} labelOf={labelOf} />
            <div className="pl-1">
              <FailedEntryBody
                entry={entry}
                labelOf={labelOf}
                obligationTitles={obligationTitles}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// "3 refused submits (1 by a reviewer)": every record of the cycle, and how many of those were
// a reviewer's — the doer's share is the rest.
function refusedLine(counts: GateCycleModel['counts']): string {
  const total = countOf(counts.refusedSubmits, 'refused submit');
  const byReviewers = counts.reviewerRefusedSubmits;
  if (byReviewers === 0) return total;
  return `${total} (${String(byReviewers)} by ${byReviewers === 1 ? 'a reviewer' : 'reviewers'})`;
}

function CycleHeader({ model }: { readonly model: GateCycleModel }) {
  const { counts } = model;
  const judged = [
    `${String(counts.judged)} judged`,
    ...(counts.fixed > 0 ? [`${String(counts.fixed)} fixed`] : []),
    ...(counts.answered > 0 ? [`${String(counts.answered)} answered`] : []),
    ...(counts.carried > 0 ? [`${String(counts.carried)} carried`] : []),
  ].join(', ');
  return (
    <header className="flex flex-col gap-1" data-testid="gate-cycle-header">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold" data-testid="gate-cycle-title">
          {model.gate.label} · {gateBudgetLabel(model.cycle, model.budget)}
        </h3>
        <Pill
          className={gateDecisionChip(model.decision.decision)}
          data-testid="gate-cycle-decision"
        >
          {decisionLabel(model.decision.decision)}
        </Pill>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="gate-cycle-counts">
        <span data-testid="gate-count-refused">{refusedLine(counts)}</span>
        {' · '}
        <span data-testid="gate-count-judged">{judged}</span>
        {' · '}
        <span data-testid="gate-count-disputes">{countOf(counts.disputes, 'dispute')}</span>
        {counts.reasonlessConfirms > 0 && (
          <>
            {' · '}
            <span className="text-warning" data-testid="gate-count-reasonless">
              {countOf(counts.reasonlessConfirms, 'confirm', 'confirms')} with no reason
            </span>
          </>
        )}
      </p>
    </header>
  );
}

// ── One stage on the spine ─────────────────────────────────────────────────

function Stage({
  stageKey,
  outcome,
  highlight,
  glyph = '●',
  children,
}: {
  readonly stageKey: StageKey;
  readonly outcome: StageOutcome;
  readonly highlight: string | null;
  readonly glyph?: string;
  readonly children: ReactNode;
}) {
  return (
    <li
      className={cn('relative flex flex-col gap-1 rounded-r-md py-1.5 pr-2 pl-4', highlight)}
      data-testid={`gate-stage-${stageKey}`}
      data-outcome={outcome}
      data-deciding={highlight === null ? undefined : 'true'}
    >
      <span
        aria-hidden="true"
        className={cn('absolute top-2 -left-[5px] text-[10px] leading-none', gateStageDot(outcome))}
      >
        {glyph}
      </span>
      {children}
    </li>
  );
}

function StageName({ n, name }: { readonly n: number; readonly name: string }) {
  return (
    <span className="flex items-baseline gap-1.5">
      <span className="text-xs text-muted-foreground tabular-nums">{n}</span>
      <span className="font-medium text-foreground">{name}</span>
    </span>
  );
}

// The stage's first line as a way into its card.
function StageLink({
  n,
  name,
  detail,
  onClick,
  testId,
}: {
  readonly n: number;
  readonly name: string;
  readonly detail: string | null;
  readonly onClick: () => void;
  readonly testId: string;
}) {
  return (
    <Button
      variant="ghost"
      className="h-auto justify-start gap-2 whitespace-normal p-0 text-left font-normal"
      data-testid={testId}
      onClick={onClick}
    >
      <StageName n={n} name={name} />
      {detail !== null && detail !== '' && (
        <span className="text-xs text-muted-foreground">{detail}</span>
      )}
    </Button>
  );
}

// A stage that did not happen this cycle: its number and name, and what did not happen.
function MutedStage({
  stageKey,
  n,
  name,
  note,
  highlight,
}: {
  readonly stageKey: StageKey;
  readonly n: number;
  readonly name: string;
  readonly note: string;
  readonly highlight: string | null;
}) {
  return (
    <Stage stageKey={stageKey} outcome="none" highlight={highlight}>
      <div className="flex flex-wrap items-baseline gap-2">
        <StageName n={n} name={name} />
        <span className="text-xs text-muted-foreground" data-testid="gate-stage-empty">
          {note}
        </span>
      </div>
    </Stage>
  );
}

// A muted inline "› …" opener for a dialog.
function More({
  label,
  onClick,
  testId,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly testId: string;
}) {
  return (
    <Button
      variant="ghost"
      className="h-auto p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
      data-testid={testId}
      onClick={onClick}
    >
      › {label}
    </Button>
  );
}

// ── 1 Doer run ─────────────────────────────────────────────────────────────

function DoerBlock({
  stage,
  highlight,
  onSelect,
  onSelectMember,
}: Handlers & { readonly stage: DoerStage; readonly highlight: string | null }) {
  if (stage.producerReviews) {
    return (
      <MutedStage
        stageKey="doer"
        n={1}
        name="Doer run"
        note="This gate's reviewer is its producer; there is no separate doer run"
        highlight={highlight}
      />
    );
  }
  if (stage.record === null || stage.state === null) {
    return (
      <MutedStage
        stageKey="doer"
        n={1}
        name="Doer run"
        note="No doer run recorded for this cycle"
        highlight={highlight}
      />
    );
  }
  const meta = [stage.title, stage.agent, stage.model, stage.duration]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
  const stateLabel = stage.state.kind === 'done' ? 'accepted' : stage.state.label;
  const tally = submitTallyLine(stage.submits);
  return (
    <Stage stageKey="doer" outcome={stage.outcome} highlight={highlight}>
      <div className="flex flex-wrap items-center gap-2">
        <StageLink
          n={1}
          name="Doer run"
          detail={meta}
          testId="gate-stage-doer-open"
          onClick={() => {
            onSelect(stage.nodeId, stage.activityType);
          }}
        />
        <Pill
          className={gateVerdictChip(stepStateTone(stage.state.kind))}
          data-testid="gate-doer-state"
        >
          {stateLabel}
        </Pill>
      </div>
      <ul className="flex flex-col gap-0.5 text-xs" data-testid="gate-doer-checks">
        {stage.refusals.map((refusal) => (
          <RefusalLine key={refusal.n} refusal={refusal} testId="gate-doer-refusal" />
        ))}
        {stage.readyChecks.map((check) => (
          <li key={check.issuedAt} data-testid="gate-doer-ready-check">
            ready check — {check.asked} asked ({check.must} must)
            {check.changed !== null && `, ${String(check.changed)} changed`}
          </li>
        ))}
        {stage.judgeCarried.map((carried) => (
          <JudgeCarriedLine key={carried.from} carried={carried} />
        ))}
        {stage.judgeRounds.map((round) => (
          <JudgeRoundLine key={round.round} round={round} />
        ))}
        {stage.revised !== null && <RevisedLine revised={stage.revised} />}
        <li data-testid="gate-doer-accepted">{acceptedLine(stage)}</li>
        {tally !== null && (
          <li className="text-muted-foreground" data-testid="gate-doer-submits">
            {tally}
          </li>
        )}
      </ul>
      {stage.panel !== null && (
        <PanelRow
          label={stage.title}
          panel={stage.panel}
          activityType={stage.activityType}
          onSelect={onSelect}
          onSelectMember={onSelectMember}
        />
      )}
    </Stage>
  );
}

// What the revise changed: a line naming its base, then each part as the card lists it.
function RevisedLine({ revised }: { readonly revised: RevisedParts }) {
  return (
    <li className="flex flex-col gap-0.5" data-testid="gate-doer-revised">
      <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
        <span>revised — {countOf(revised.parts.length, 'part')} changed</span>
        {revised.base !== null && (
          <span className="text-muted-foreground">on top of {shortRecordId(revised.base)}</span>
        )}
      </span>
      <ul className="flex flex-col gap-1 pl-2">
        {revised.parts.map((part, i) => (
          <RevisedPartLine key={`${part.part}-${String(i)}`} part={part} />
        ))}
      </ul>
    </li>
  );
}

// "submit 3 accepted" — the run's last attempt; with its number unknown, "submit accepted".
function acceptedLine(stage: DoerStage): string {
  if (!stage.accepted) return `no accepted submit — ${stage.state?.label ?? 'not run'}`;
  return stage.acceptedSubmit === null
    ? 'submit accepted'
    : `submit ${String(stage.acceptedSubmit)} accepted`;
}

function RefusalLine({
  refusal,
  who,
  testId,
}: {
  readonly refusal: RefusedSubmit;
  // Whose submit, on a line under a stage that lists several runs ("L1", "m2"); none for the doer.
  readonly who?: string | undefined;
  readonly testId: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-wrap items-baseline gap-x-2" data-testid={testId}>
      <span>
        {who !== undefined && <span className="text-muted-foreground">{who}: </span>}
        submit {refusal.n} refused
        {refusal.codes.length > 0 && (
          <span className="text-muted-foreground"> — {refusal.codes.join(', ')}</span>
        )}
      </span>
      <More
        label="reason"
        testId="gate-refusal-reason"
        onClick={() => {
          setOpen(true);
        }}
      />
      {open && (
        <Dialog
          open={open}
          onClose={() => {
            setOpen(false);
          }}
          title={
            who === undefined
              ? `Submit ${String(refusal.n)} refused`
              : `${who} · submit ${String(refusal.n)} refused`
          }
        >
          <div className="flex max-w-xl flex-col gap-3 text-sm" data-testid="gate-refusal-dialog">
            <p className="text-muted-foreground">
              {refusal.kind === 'schema'
                ? 'The submit did not match the schema.'
                : 'The gate refused the submit.'}
            </p>
            {refusal.codes.length > 0 && (
              <ul className="flex flex-wrap gap-1">
                {refusal.codes.map((code) => (
                  <li key={code}>
                    <Pill className={cn(DEFAULT_STATUS_CHIP, 'font-mono')}>{code}</Pill>
                  </li>
                ))}
              </ul>
            )}
            {refusal.issues.length > 0 && (
              <ul className="flex flex-col gap-0.5 font-mono text-xs">
                {refusal.issues.map((issue) => (
                  <li key={`${issue.path}:${issue.code}`}>
                    {issue.path === '' ? '(payload)' : issue.path}: {issue.code}
                  </li>
                ))}
              </ul>
            )}
            {refusal.text === null ? (
              <p className="text-xs text-muted-foreground">
                Only the last refusal&apos;s text is kept.
              </p>
            ) : (
              <p className="whitespace-pre-wrap" data-testid="gate-refusal-text">
                {refusal.text}
              </p>
            )}
          </div>
        </Dialog>
      )}
    </li>
  );
}

const RESOLUTION_WORD = new Map<string, string>([
  ['fixed', 'fixed'],
  ['answered', 'answered'],
  ['dropped', 'dropped at a bound'],
  ['open', 'not answered'],
]);

function JudgeRoundLine({ round }: { readonly round: JudgeRoundView }) {
  const [open, setOpen] = useState(false);
  const problems = round.results.filter((r) => r.resolution !== null);
  return (
    <li className="flex flex-wrap items-baseline gap-x-2" data-testid="gate-doer-judge-round">
      <span>
        judge round {round.round} — {countOf(round.calls, 'call')}
        {problems.map((call) => (
          <span key={call.obligationId} className="text-muted-foreground">
            {' · '}
            <span className="font-mono">{call.obligationId}</span> {call.call ?? call.result} →{' '}
            {RESOLUTION_WORD.get(call.resolution ?? '') ?? call.resolution}
          </span>
        ))}
      </span>
      <More
        label="round"
        testId="gate-judge-round-open"
        onClick={() => {
          setOpen(true);
        }}
      />
      {open && (
        <Dialog
          open={open}
          onClose={() => {
            setOpen(false);
          }}
          title={`Judge round ${String(round.round)}`}
          size="wide"
        >
          {round.results.length === 0 ? (
            <p className="text-sm text-muted-foreground">This round recorded no results.</p>
          ) : (
            <ul className="flex flex-col gap-3 text-sm" data-testid="gate-judge-round-dialog">
              {round.results.map((call) => (
                <JudgeCallItem key={call.obligationId} call={call} />
              ))}
            </ul>
          )}
        </Dialog>
      )}
    </li>
  );
}

// The calls a revise carried from its base (3.3): judged in that record's run, kept for the
// answers this run delivered unchanged — shown as carried, never as a round of this run.
function JudgeCarriedLine({ carried }: { readonly carried: JudgeCarriedView }) {
  const [open, setOpen] = useState(false);
  const problems = carried.results.filter((r) => r.resolution !== null);
  return (
    <li className="flex flex-wrap items-baseline gap-x-2" data-testid="gate-doer-judge-carried">
      <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
        <CarriedFromPill from={carried.from} />
        <span>
          judge — {countOf(carried.results.length, 'call')} kept, not judged again
          {problems.map((call) => (
            <span key={call.obligationId} className="text-muted-foreground">
              {' · '}
              <span className="font-mono">{call.obligationId}</span> {call.call ?? call.result} →{' '}
              {RESOLUTION_WORD.get(call.resolution ?? '') ?? call.resolution}
            </span>
          ))}
        </span>
      </span>
      <More
        label="calls"
        testId="gate-judge-carried-open"
        onClick={() => {
          setOpen(true);
        }}
      />
      {open && (
        <Dialog
          open={open}
          onClose={() => {
            setOpen(false);
          }}
          title={`Judge calls carried from ${shortRecordId(carried.from)}`}
          size="wide"
        >
          <ul className="flex flex-col gap-3 text-sm" data-testid="gate-judge-carried-dialog">
            {carried.results.map((call) => (
              <JudgeCallItem key={call.obligationId} call={call} />
            ))}
          </ul>
        </Dialog>
      )}
    </li>
  );
}

function JudgeCallItem({ call }: { readonly call: JudgeCallView }) {
  const body = foldedBody(call.title, call.body);
  return (
    <li className="flex flex-col gap-1 border-border border-b pb-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs">{call.obligationId}</span>
        <Pill className={obligationLevelChip(call.level)}>{call.level}</Pill>
        <Pill className={judgeCallChip(call.result)}>{call.result.replaceAll('_', ' ')}</Pill>
        {call.carriedFrom !== null && <CarriedFromPill from={call.carriedFrom} />}
        {call.result === 'dropped' && call.call !== null && (
          <span className="text-xs text-muted-foreground">the call was {call.call}</span>
        )}
      </div>
      {call.title !== null && <p data-testid="judge-call-title">{call.title}</p>}
      {body !== null && (
        <Disclosure
          summary="Rule"
          summaryClassName="text-xs text-muted-foreground"
          data-testid="judge-call-body"
        >
          <Markdown source={body} className="mt-1 text-sm" />
        </Disclosure>
      )}
      {call.sentence !== null && (
        <p className={cn(AGENT_VOICE, 'text-muted-foreground')}>{call.sentence}</p>
      )}
      {call.quote !== null && (
        <blockquote className="border-border border-l-2 pl-2 font-mono text-xs whitespace-pre-wrap">
          {call.quote}
        </blockquote>
      )}
      {call.reason !== null && (
        <p className="text-xs text-muted-foreground">reason: {call.reason.replaceAll('_', ' ')}</p>
      )}
      {call.model !== null && (
        <p className="text-xs text-muted-foreground">judged by {call.model}</p>
      )}
      {call.reply !== null && (
        <p className={cn(AGENT_VOICE, 'text-xs')}>
          <span className="text-muted-foreground">The doer replied: </span>
          {call.reply}
        </p>
      )}
    </li>
  );
}

// ── 2 Validators, 4 Re-runs ────────────────────────────────────────────────

function ReviewersBlock({
  stageKey,
  n,
  name,
  stage,
  empty,
  highlight,
  onSelect,
  onSelectMember,
}: Handlers & {
  readonly stageKey: StageKey;
  readonly n: number;
  readonly name: string;
  readonly stage: ReviewersStage;
  readonly empty: string;
  readonly highlight: string | null;
}) {
  if (stage.entries.length === 0) {
    return <MutedStage stageKey={stageKey} n={n} name={name} note={empty} highlight={highlight} />;
  }
  return (
    <Stage stageKey={stageKey} outcome={stage.outcome} highlight={highlight}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StageName n={n} name={name} />
        {stage.entries.map((entry) => (
          <span key={entry.activityType} className="inline-flex items-center gap-1.5">
            <Button
              variant="ghost"
              className="h-auto p-0 text-xs font-normal"
              data-testid={`gate-reviewer-open-${entry.activityType}`}
              onClick={() => {
                onSelect(entry.nodeId, entry.activityType);
              }}
            >
              {entry.label}
            </Button>
            <Pill className={entry.verdict.chip} data-testid="gate-reviewer-verdict">
              {entry.verdict.label}
            </Pill>
          </span>
        ))}
      </div>
      {stage.entries.map(
        (entry) =>
          entry.panel !== null && (
            <PanelRow
              key={entry.activityType}
              label={entry.label}
              panel={entry.panel}
              activityType={entry.activityType}
              onSelect={onSelect}
              onSelectMember={onSelectMember}
            />
          ),
      )}
      <ReviewerRefusals entries={stage.entries} />
    </Stage>
  );
}

// Each reviewer's refused submits, then each panel member's, as the doer stage lists its own:
// whose, the codes, "› reason", then the submit that was accepted. Nothing when no reviewer of
// the stage was refused.
function ReviewerRefusals({ entries }: { readonly entries: readonly ReviewerEntry[] }) {
  const runs = entries.flatMap((entry) => [
    {
      key: entry.activityType,
      who: entry.label,
      refusals: entry.refusals,
      submits: entry.submits,
    },
    ...(entry.panel?.members ?? []).map((member) => ({
      key: member.record.id,
      who: `${entry.label} ${member.key}`,
      refusals: member.refusals,
      submits: member.submits,
    })),
  ]);
  const refused = runs.filter((run) => run.refusals.length > 0);
  if (refused.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs" data-testid="gate-reviewer-checks">
      {refused.flatMap((run) => [
        ...run.refusals.map((refusal) => (
          <RefusalLine
            key={`${run.key}:${String(refusal.n)}`}
            refusal={refusal}
            who={run.who}
            testId="gate-reviewer-refusal"
          />
        )),
        ...(run.submits.delivered
          ? [
              <li key={`${run.key}:accepted`} data-testid="gate-reviewer-accepted">
                <span className="text-muted-foreground">{run.who}: </span>
                {run.submits.accepted === null
                  ? 'submit accepted'
                  : `submit ${String(run.submits.accepted)} accepted`}
              </li>,
            ]
          : []),
      ])}
    </ul>
  );
}

// A panel's members and the consolidator that delivered, each a way to its own run.
function PanelRow({
  label,
  panel,
  activityType,
  onSelect,
  onSelectMember,
}: Handlers & {
  readonly label: string;
  readonly panel: PanelLine;
  readonly activityType: string;
}) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
      data-testid="gate-panel-row"
    >
      <span className="text-muted-foreground">{label}:</span>
      {panel.members.map((member) => (
        <span key={member.record.id} className="inline-flex items-center gap-1">
          <Button
            variant="ghost"
            className="h-auto p-0 text-xs font-normal"
            aria-label={`panel member ${member.key}`}
            data-testid="gate-panel-member"
            onClick={() => {
              onSelectMember(member.nodeId, member.selection);
            }}
          >
            {member.key}
          </Button>
          <Pill className={member.verdict.chip}>{member.verdict.label}</Pill>
        </span>
      ))}
      <span aria-hidden="true" className="text-muted-foreground">
        →
      </span>
      {panel.consolidator === null ? (
        <span className="text-muted-foreground">no consolidator yet</span>
      ) : (
        <span className="inline-flex items-center gap-1">
          <Button
            variant="ghost"
            className="h-auto p-0 text-xs font-normal"
            data-testid="gate-panel-consolidator"
            onClick={() => {
              if (panel.consolidator !== null) onSelect(panel.consolidator.nodeId, activityType);
            }}
          >
            consolidator
          </Button>
          <Pill className={panel.consolidator.verdict.chip}>
            {panel.consolidator.verdict.label}
          </Pill>
        </span>
      )}
      <span className="text-muted-foreground" data-testid="gate-panel-overruled">
        {countOf(panel.overruledDisputes, 'member dispute')} confirmed
      </span>
    </div>
  );
}

// ── 3 Answer round ─────────────────────────────────────────────────────────

function AnswerBlock({
  stage,
  highlight,
  onSelect,
}: Handlers & { readonly stage: AnswerStage; readonly highlight: string | null }) {
  const record = stage.record;
  if (record === null) {
    return (
      <MutedStage
        stageKey="answers"
        n={3}
        name="Answer round"
        note="No answer round this cycle"
        highlight={highlight}
      />
    );
  }
  const from = stage.askers.length === 0 ? '' : ` from ${stage.askers.join(', ')}`;
  let answered = `${String(stage.answered)} answered`;
  if (stage.questions > 0 && stage.answered >= stage.questions) {
    answered = stage.questions === 1 ? 'answered' : 'all answered';
  }
  return (
    <Stage stageKey="answers" outcome={stage.outcome} highlight={highlight}>
      <StageLink
        n={3}
        name="Answer round"
        detail={`${countOf(stage.questions, 'question')}${from}, ${answered}`}
        testId="gate-stage-answers-open"
        onClick={() => {
          onSelect(stage.nodeId, record.activityType);
        }}
      />
    </Stage>
  );
}

// ── 5 Decision ─────────────────────────────────────────────────────────────

function DecisionBlock({
  stage,
  cycle,
  cyclesRun,
  highlight,
  onPickCycle,
}: {
  readonly stage: DecisionStage;
  readonly cycle: number;
  // The next cycle opens here only once it has run.
  readonly cyclesRun: number;
  readonly highlight: string | null;
  readonly onPickCycle: (cycle: number) => void;
}) {
  const disputes =
    stage.disputes === 0
      ? null
      : `${countOf(stage.disputes, 'dispute')} on ${countOf(stage.disputedObligations, 'obligation')}`;
  const words = [
    stage.decision === 'exhausted' ? `exhausted after ${countOf(cycle, 'cycle')}` : null,
    stage.passedOnExhaustion ? 'passed under its policy' : null,
    stage.override === null ? null : `passed by ${stage.override.by}: ${stage.override.reason}`,
    stage.decision === 'approved' ? 'approved' : null,
    stage.decision === 'in_progress' ? 'in progress' : null,
    stage.decision === 'corrected' ? 'the reviewer fixed it, a fresh review follows' : null,
    disputes,
  ].filter((w): w is string => w !== null);
  const next = stage.nextCycle;
  const onward = `${stage.decision === 'corrected' ? 'fixed by the reviewer' : 'revise'} → cycle ${String(next)}`;
  return (
    <Stage stageKey="decision" outcome={stage.outcome} highlight={highlight} glyph="◆">
      <div className="flex flex-wrap items-baseline gap-2">
        {next === null || next > cyclesRun ? (
          <>
            <StageName n={5} name="Decision" />
            {next !== null && <span className="text-xs text-muted-foreground">{onward}</span>}
          </>
        ) : (
          <StageLink
            n={5}
            name="Decision"
            detail={onward}
            testId="gate-stage-decision-next"
            onClick={() => {
              onPickCycle(next);
            }}
          />
        )}
        {words.length > 0 && (
          <span className="text-xs text-muted-foreground" data-testid="gate-decision-words">
            {words.join(' · ')}
          </span>
        )}
      </div>
    </Stage>
  );
}
