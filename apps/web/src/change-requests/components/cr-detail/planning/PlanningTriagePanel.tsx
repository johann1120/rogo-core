'use client';

// `planning_triage`, rendered for the person who has to say "yes, ship it in
// that order".
//
// Same failure the design triage had: the step parked a "mark done" ticket in
// front of an owner while its payload — the phase slicing, the thinnest
// end-to-end slice and why, what each phase satisfies, what is still
// uncovered — sat unread inside Technical details. Nothing to evaluate, and a
// button asking for a verdict on it.
//
// Order follows what an owner needs to decide, loudest first:
//   1. How the work is sliced, and what ships first  — phases + thinnest slice
//   2. Is it waiting on ME                           — blocking carried questions
//   3. Does anything fall through the cracks         — coverage
//   4. The rest                                      — folded

import { isRecord } from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Brief } from '@/shared/components/ui/brief';
import { Pill } from '@/shared/components/ui/pill';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { RequirementRefs } from '../kit/RequirementRefs';
import { contractPayload, Fold, isUnfinalized, Section, str, strList } from '../stepPanelKit';

export function PlanningTriagePanel({
  record,
  snapshot,
}: {
  readonly record: ActivityRecordRow | null;
  readonly snapshot?: CrSnapshot | undefined;
}) {
  const payload = contractPayload(record);
  if (payload === null) {
    // Git-derived done-ness: no committed payload means the step is not done —
    // the card's derived state already says waiting / invalid / ended.
    return (
      <p className="text-sm text-muted-foreground">
        No phase breakdown yet — this step hasn&apos;t produced one.
      </p>
    );
  }
  const unfinalized = isUnfinalized(record);

  const phases = list(payload['phases']);
  const thinnest = rec(payload['thinnestSlice']);
  const thinnestId = str(thinnest?.['phaseId']);
  const restated = strList(rec(payload['request'])?.['restated']);
  const thinnestWhy = strList(thinnest?.['why']);
  const carried = list(payload['carriedQuestions']);
  const blocking = carried.filter((q) => q['blocking'] === true);
  const designWasSkipped = payload['designWasSkipped'] === true;
  // Computed by the contract from the requirement universe, never by the
  // model — so it lives beside the payload, not in it.
  const uncovered = strList(record?.outputData?.['uncoveredRequirementIds']);

  return (
    <div className="space-y-4 text-sm" data-testid="planning-triage-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Pill className="bg-info/15 text-info">
          {phases.length === 1 ? '1 phase' : `${String(phases.length)} phases`}
        </Pill>
        {thinnestId !== '' && (
          <Pill className="bg-success/15 text-success">{thinnestId} ships first</Pill>
        )}
        {blocking.length > 0 && (
          <Pill className="bg-warning/15 text-warning">
            {`⚠ ${String(blocking.length)} blocking ${blocking.length === 1 ? 'question' : 'questions'}`}
          </Pill>
        )}
        {uncovered.length > 0 && (
          <Pill className="bg-warning/15 text-warning">
            {`⚠ ${String(uncovered.length)} requirement${uncovered.length === 1 ? '' : 's'} uncovered`}
          </Pill>
        )}
        {designWasSkipped && <Pill className="bg-muted text-muted-foreground">no design ran</Pill>}
      </div>
      {unfinalized && (
        <Banner tone="warning">
          Breakdown accepted but not finalized — the planning document was never rendered, so later
          steps cannot read it.
        </Banner>
      )}
      {thinnestWhy.length > 0 && (
        <div className={cn('text-foreground', AGENT_VOICE)}>
          <span className="font-medium">{thinnestId} is the thinnest end-to-end slice</span>
          {thinnestWhy.length === 1 ? ' — ' : ''}
          <Brief items={thinnestWhy} className="mt-0.5" />
        </div>
      )}
      {designWasSkipped && (
        <p className="text-xs text-muted-foreground">
          No design ran for this request — the phases are sliced from the requirements alone.
        </p>
      )}

      {/* The only thing here that can stop the pipeline. */}
      {blocking.length > 0 && (
        <Section
          title={`Blocking questions for you (${String(blocking.length)})`}
          hint="Planning cannot proceed until these are answered."
        >
          <ul className="space-y-2">
            {blocking.map((q, i) => (
              <li
                key={`${str(q['question'])}-${String(i)}`}
                className="rounded border border-warning/30 bg-warning/10 p-2"
              >
                <div className="text-foreground">{str(q['question'])}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  owner: {str(q['owner'], 'requester')}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {phases.length > 0 && (
        <Section
          title={`Phases (${String(phases.length)})`}
          hint="Each phase is a shippable step, in the order it will be built."
        >
          <ol className="space-y-2">
            {phases.map((phase, i) => (
              <li key={str(phase['id'], String(i))} className="rounded border p-2">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">{str(phase['id'])}</span>
                  <span className="min-w-0">{str(phase['goal'])}</span>
                  {str(phase['id']) === thinnestId && (
                    <Pill className="bg-success/15 text-success">first</Pill>
                  )}
                </div>
                <PhaseFacts phase={phase} snapshot={snapshot} />
              </li>
            ))}
          </ol>
        </Section>
      )}

      <Section
        title="Coverage"
        hint={
          uncovered.length === 0
            ? 'Every requirement lands in a phase.'
            : 'Plan review will demand coverage for these.'
        }
      >
        {uncovered.length === 0 ? (
          <p className="text-success">Nothing left over.</p>
        ) : (
          <RequirementRefs ids={uncovered} snapshot={snapshot} />
        )}
      </Section>

      {restated.length > 0 && (
        <Fold title="What it understood the request to be">
          <Brief items={restated} className={cn('block', AGENT_VOICE)} />
        </Fold>
      )}

      {carried.length > blocking.length && (
        <Fold
          title={`Other carried questions (${String(carried.length - blocking.length)})`}
          hint="Open from the design boundary, but nothing waits on them."
        >
          <ul className="space-y-1">
            {carried
              .filter((q) => q['blocking'] !== true)
              .map((q, i) => (
                <li key={`${str(q['question'])}-${String(i)}`}>
                  <div>{str(q['question'])}</div>
                  <div className="text-xs text-muted-foreground">
                    owner: {str(q['owner'], 'requester')}
                  </div>
                </li>
              ))}
          </ul>
        </Fold>
      )}
    </div>
  );
}

// A phase renders what it declared and nothing else — an attribute with
// nothing in it renders nothing, so a phase reads as what it IS rather than
// as a form with blanks.
function PhaseFacts({
  phase,
  snapshot,
}: {
  readonly phase: Record<string, unknown>;
  readonly snapshot?: CrSnapshot | undefined;
}) {
  const satisfies = strList(phase['satisfies']);
  const after = list(phase['after']);
  const beyondCode = strList(phase['beyondCode']);
  const revisitsRisks = strList(phase['revisitsRisks']);
  const conditions = strList(phase['addressesConditions']);
  const riskiest = str(phase['riskiestPart']);

  return (
    <dl className="mt-1 space-y-0.5 text-xs text-muted-foreground">
      <Fact label="satisfies" value={<RequirementRefs ids={satisfies} snapshot={snapshot} />} />
      <Fact
        label="after"
        value={after.map((a) => `${str(a['phaseId'])} (${str(a['why'])})`).join(', ')}
      />
      <Fact label="riskiest part" value={riskiest} />
      <Fact label="beyond code" value={beyondCode.join(', ')} />
      <Fact label="revisits risks" value={revisitsRisks.join(', ')} />
      <Fact label="addresses conditions" value={conditions.join(', ')} />
    </dl>
  );
}

function Fact({ label, value }: { readonly label: string; readonly value: ReactNode }) {
  if (value === '' || value === null || value === undefined) return null;
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 font-medium">{label}</dt>
      <dd className="min-w-0 text-foreground">{value}</dd>
    </div>
  );
}

function rec(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((v): v is Record<string, unknown> => rec(v) !== null)
    : [];
}
