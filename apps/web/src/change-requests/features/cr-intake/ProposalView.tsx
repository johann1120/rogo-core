'use client';

// The proposal pane (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f "The intake"): "Draft 3" or "Submitted"; the verdict; **What we
// understood**; on an Epic its plan; the **coverage** of each "Done when"
// line; one card per proposed change request; the **decisions**, an assumed
// one with **Challenge**; and **What you asked**, folded. Every part carries
// its state and **Comment**.

import type {
  Experiment,
  IntakeCommentView,
  IntakeDecisionView,
  IntakeQuestionView,
  ProposalDraft,
  ProposalVersionView,
} from '@rogo/api-schemas';
import type { ReactNode } from 'react';

import { ExperimentList } from '@/change-requests/components/cr-detail/design/ExperimentList';
import { Brief } from '@/shared/components/ui/brief';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Pill } from '@/shared/components/ui/pill';
import { RelativeTime } from '@/shared/components/ui/relative-time';
import { AGENT_VOICE, DECISION_SOURCE_CHIP } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

import { EpicPlanView } from './EpicPlanView';
import type { AreaLabelOf } from './intake-areas';
import {
  changedForReview,
  coverage,
  ownerShapeOf,
  partState,
  SHAPE_DECISION_ID,
  shapeWords,
} from './intake-words';
import { ProposalPart } from './ProposalPart';
import {
  ProposedChangeRequestCard,
  ProposedChangeRequestDetails,
} from './ProposedChangeRequestCard';

export interface ProposalViewProps {
  readonly version: ProposalVersionView;
  readonly workItemRef: string;
  readonly workItemText: readonly { label: string; text: string }[];
  readonly doneWhen: readonly { id: string; text: string }[];
  readonly questions: readonly IntakeQuestionView[];
  readonly waiting: readonly IntakeQuestionView[];
  readonly decisions: readonly IntakeDecisionView[];
  readonly comments: readonly IntakeCommentView[];
  readonly tried?: readonly Experiment[] | undefined;
  readonly readOnly: boolean;
  // The parts lit by the question the person is on.
  readonly lit: ReadonlySet<string>;
  readonly titles: Readonly<Record<string, string>>;
  readonly onTitle: (key: string, title: string) => void;
  readonly repositoryName: (id: string) => string;
  // A functional area by name, from its repository's code map.
  readonly areaLabel: AreaLabelOf;
  readonly onComment: (anchor: string, text: string) => Promise<void>;
  readonly onDrop: (key: string) => Promise<void>;
}

const SOURCE_WORD = new Map([
  ['owner', 'You'],
  ['code', 'From the code'],
  ['default', 'Assumed'],
  ['carried', 'Carried'],
]);

function sourceChip(source: string): string {
  return (
    new Map(Object.entries(DECISION_SOURCE_CHIP)).get(source) ?? 'bg-muted text-muted-foreground'
  );
}

// The analyst's list: its summary — the first entry — as the line, the rest
// folded (`Brief`).
function List({ items }: { readonly items: readonly string[] | undefined }) {
  if (items === undefined || items.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing yet.</p>;
  }
  return <Brief items={items} className={cn('block text-sm', AGENT_VOICE)} />;
}

const TRIED_LABEL = 'Everything this intake tried';

function crsHeading(count: number): string {
  if (count > 1) return `${String(count)} change requests to create`;
  if (count === 1) return 'The change request to create';
  return 'Change requests to create';
}

function deliveredBy(line: { by: string | null; out: string | null }): string {
  if (line.by !== null) return `by ${line.by}`;
  if (line.out !== null) return `out of scope: ${line.out}`;
  return 'no requirement yet';
}

// A decision's choice in words; the shape's (`one`, `epic`) as the person reads it.
function chosenWords(decision: IntakeDecisionView): string {
  if (decision.id !== SHAPE_DECISION_ID) return decision.chosen;
  if (decision.chosen === 'one') return 'one change request';
  if (decision.chosen === 'epic') return 'an Epic';
  return decision.chosen;
}

function fromOwner(decision: IntakeDecisionView): boolean {
  return decision.source === 'owner' || decision.source === 'carried';
}

function Decisions({
  items,
  onChallenge,
}: {
  readonly items: readonly IntakeDecisionView[];
  readonly onChallenge: ((decision: IntakeDecisionView) => void) | undefined;
}) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">None yet.</p>;
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {items.map((decision) => (
        <li
          key={decision.id}
          className="grid grid-cols-[7rem_minmax(0,1fr)_auto] items-start gap-2"
        >
          <Pill className={sourceChip(decision.source)}>
            {SOURCE_WORD.get(decision.source) ?? decision.source}
          </Pill>
          <span className="flex flex-col">
            <b>
              {decision.decision}: {chosenWords(decision)}
            </b>
            <span className="text-muted-foreground">{decision.reason}</span>
          </span>
          {decision.source === 'default' && onChallenge !== undefined ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                onChallenge(decision);
              }}
            >
              Challenge
            </Button>
          ) : (
            <span />
          )}
        </li>
      ))}
    </ul>
  );
}

export function ProposalView(props: ProposalViewProps) {
  const { version, readOnly, lit } = props;
  const proposal: ProposalDraft = version.proposal;
  const ctx = {
    waiting: props.waiting,
    changed: changedForReview(version.changed, proposal),
    questions: props.questions,
    comments: props.comments,
  };
  const part = (anchor: string, title: string, body: ReactNode) => (
    <ProposalPart
      key={anchor}
      anchor={anchor}
      title={title}
      state={partState(anchor, ctx)}
      lit={lit.has(anchor)}
      {...(!readOnly && { onComment: props.onComment })}
    >
      {body}
    </ProposalPart>
  );
  const crs = proposal.changeRequests ?? [];
  const lines = coverage(props.doneWhen, proposal);
  // A shape the person decided shows as theirs; the verdict only suggested one (3.6).
  const owner = ownerShapeOf(props.decisions);
  const { needs } = proposal;
  const understood = part('understood', 'What we understood', <List items={proposal.understood} />);
  const notePart = (anchor: string, title: string, body: ReactNode) => (
    <section key={anchor} aria-label={`Intake's ${title}`} className="px-3 py-2">
      <h4 className="text-sm font-medium">{title}</h4>
      {body}
    </section>
  );
  const passed =
    needs === undefined
      ? props.decisions
      : props.decisions.filter((decision) => fromOwner(decision));
  const own = props.decisions.filter((decision) => !fromOwner(decision));
  const tried = props.tried ?? [];
  const triedTitle = `${TRIED_LABEL} (${String(tried.length)})`;
  const challenge = readOnly
    ? undefined
    : (decision: IntakeDecisionView) => {
        void props.onComment(
          'decisions',
          `About ${decision.id} (${decision.decision}), which you assumed: `,
        );
      };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 border-b px-3 py-2 text-sm">
        <b>{version.submitted ? 'Submitted' : `Draft ${String(version.version)}`}</b>
        <span className="text-muted-foreground">
          {version.submitted ? 'ready for your review' : 'updated '}
          {!version.submitted && <RelativeTime iso={version.createdAt} />}
        </span>
        <span className="flex-1" />
        {owner !== null && (
          <Pill className={sourceChip(owner.carried ? 'carried' : 'owner')}>
            You decided {shapeWords(owner.shape)}
          </Pill>
        )}
        <span className="text-xs text-muted-foreground">
          What intake will create, as the analyst proposes it
        </span>
      </div>

      {needs === undefined && understood}

      {proposal.epicPlan !== undefined && (
        <EpicPlanView
          plan={proposal.epicPlan}
          workItemRef={props.workItemRef}
          part={part}
          repositoryName={props.repositoryName}
          areaLabel={props.areaLabel}
          titleOf={(key) =>
            new Map(Object.entries(props.titles)).get(key) ??
            crs.find((cr) => cr.key === key)?.title ??
            key
          }
        />
      )}

      <section aria-label="Change requests to create" className="flex flex-col gap-3 px-3">
        <h3 className="text-sm font-semibold">{crsHeading(crs.length)}</h3>
        {lines.length > 0 && (
          <ul
            aria-label="Done when, and what delivers each line"
            className="flex flex-col gap-1 text-sm"
          >
            {lines.map((line) => (
              <li key={line.id} className="flex gap-2">
                <Pill
                  className={cn(
                    line.by !== null || line.out !== null
                      ? 'bg-success/15 text-success'
                      : 'bg-warning/15 text-warning',
                  )}
                >
                  {line.id}
                </Pill>
                <span className="flex-1">{line.text}</span>
                <span className="text-muted-foreground">{deliveredBy(line)}</span>
              </li>
            ))}
          </ul>
        )}
        {crs.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            None:{' '}
            {proposal.verdict?.outcome === 'proceed'
              ? 'the analyst has not proposed one yet.'
              : 'the verdict above says why.'}
          </p>
        ) : (
          crs.map((cr) => (
            <ProposedChangeRequestCard
              key={cr.key}
              cr={cr}
              several={crs.length > 1}
              title={props.titles[cr.key] ?? cr.title ?? ''}
              editableTitle={version.submitted && !readOnly}
              onTitle={props.onTitle}
              repositoryName={props.repositoryName}
              areaLabel={props.areaLabel}
              part={part}
              plan={proposal.epicPlan}
              needs={needs}
              {...(!readOnly && crs.length > 1 && { onDrop: props.onDrop })}
            />
          ))
        )}
      </section>

      {part('decisions', 'Decisions', <Decisions items={passed} onChallenge={challenge} />)}

      {needs !== undefined && (
        <div className="px-3">
          <Disclosure summary="Intake's notes">
            <div className="flex flex-col gap-1">
              {understood}
              {crs.map((cr) => (
                <ProposedChangeRequestDetails
                  key={cr.key}
                  cr={cr}
                  needs={needs}
                  part={notePart}
                  areaLabel={props.areaLabel}
                />
              ))}
              {notePart(
                'decisions',
                'What the analyst decided',
                <Decisions items={own} onChallenge={challenge} />,
              )}
              {tried.length > 0 &&
                notePart(
                  'tried',
                  triedTitle,
                  <ExperimentList experiments={tried} label={TRIED_LABEL} />,
                )}
            </div>
          </Disclosure>
        </div>
      )}

      {needs === undefined && tried.length > 0 && (
        <div className="px-3">
          <Disclosure summary={triedTitle}>
            <div className="pt-2">
              <ExperimentList experiments={tried} label={TRIED_LABEL} />
            </div>
          </Disclosure>
        </div>
      )}

      <div className="px-3 pb-3">
        <Disclosure summary={`What you asked — ${props.workItemRef}, as the analyst read it`}>
          <div className="flex flex-col gap-2 text-sm">
            {props.workItemText.map((section) => (
              <div key={section.label}>
                <h4 className="font-medium">{section.label}</h4>
                <p className="whitespace-pre-wrap text-muted-foreground">{section.text}</p>
              </div>
            ))}
          </div>
        </Disclosure>
      </div>
    </div>
  );
}
