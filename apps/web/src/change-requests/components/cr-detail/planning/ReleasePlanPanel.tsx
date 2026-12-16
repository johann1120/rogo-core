'use client';

// `release_planner`, rendered for the person who has to say "yes, build it
// that way".
//
// This step used to be prose: the plan was whatever the agent's last message
// said, so the panel could only dump the transcript, and the owner approved a
// wall of text. Now it is a payload, and the panel shows the three things a
// plan is actually judged on:
//   1. What ships, in what order, touching what  — phases, one line each,
//      expanding for the files/ordering/beyond-code detail a reviewer only
//      needs on demand — five phases must stay five lines, not five screens.
//   2. Why it is split where it is, and what each phase owes — each phase's
//      `splitReason` and `noTestReason`, its risks and conditions, and any file
//      off the detailed design's list with its reason (_plans/mvp-rework/06,
//      08: `plan.yaml` carries none of it, so this is where it shows). A plan
//      from before the planner sliced still shows its deviations from the
//      triage, loudest when present.
//   3. The one-line intent                       — summary

import { type ReleasePlanPhase, storedReleasePlanSchema } from '@rogo/api-schemas';

import { Banner } from '@/shared/components/ui/banner';
import { Brief } from '@/shared/components/ui/brief';
import { Pill } from '@/shared/components/ui/pill';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { RequirementRefs } from '../kit/RequirementRefs';
import { DoerObligationLedger } from '../ObligationLedger';
import { RevisedSection } from '../RevisedParts';
import {
  AgentNote,
  CountPill,
  Fold,
  Highlights,
  isUnfinalized,
  parsePayload,
  RowDetails,
  Section,
} from '../stepPanelKit';
import { ValidationTimeline } from '../ValidationTimeline';

// This panel's own vocabulary — not `status.ts` (edited elsewhere in
// parallel right now), and the tag family means nothing outside its own
// field.
const FILE_STATUS_TONE = new Map<string, string>([
  ['new', 'bg-info/15 text-info'],
  ['existing', 'bg-muted text-muted-foreground'],
]);

export function ReleasePlanPanel({
  record,
  snapshot,
  crId,
  apiUrl,
  accessToken,
}: {
  readonly record: ActivityRecordRow | null;
  readonly snapshot?: CrSnapshot | undefined;
  readonly crId?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly accessToken?: string | undefined;
}) {
  const payload = parsePayload(record, storedReleasePlanSchema);
  if (payload === null) {
    // Git-derived done-ness: no committed payload means the step is not done —
    // the card's derived state already says waiting / invalid / ended.
    return (
      <p className="text-sm text-muted-foreground">
        No plan yet — this step hasn&apos;t produced one.
      </p>
    );
  }
  const unfinalized = isUnfinalized(record);
  const fileCount = payload.phases.reduce((n, phase) => n + phase.files.length, 0);
  const beyondCodeCount = payload.phases.reduce((n, phase) => n + phase.beyondCode.length, 0);

  return (
    <div className="space-y-4 text-sm" data-testid="release-plan-panel">
      <AgentNote items={payload.summary} />

      <Highlights>
        <CountPill n={payload.phases.length} noun="phase" />
        {/* A plan from before the planner sliced (08) names every place it left the triage's
            slicing; a plan since has no triage to follow. */}
        {payload.deviations.length > 0 && (
          <Pill className="bg-warning/15 text-warning">
            ⚠ {payload.deviations.length}{' '}
            {payload.deviations.length === 1 ? 'deviation' : 'deviations'}
          </Pill>
        )}
        <CountPill n={fileCount} noun="file" />
        <CountPill n={beyondCodeCount} noun="beyond-code item" />
      </Highlights>

      {unfinalized && (
        <Banner tone="warning">
          Plan accepted but not finalized — `plan.yaml` was never rendered, so plan review, the
          phase planner and the developer cannot read it.
        </Banner>
      )}

      {/* Shown before the phases when present: a departure from the triage is
          the one thing a reviewer must weigh, and it explains why the phase
          list below does not match the slicing they already approved. */}
      {payload.deviations.length > 0 && (
        <Section
          title={`Deviations from the planning triage (${String(payload.deviations.length)})`}
          hint="The triage's slicing was changed. Each change names what it consumed and why."
        >
          <ul className="space-y-2">
            {payload.deviations.map((d, i) => (
              <li
                key={`${d.fromTriage.join(',')}-${String(i)}`}
                className="rounded border border-warning/30 bg-warning/10 p-2"
              >
                <div className="font-medium text-foreground">
                  {d.fromTriage.join(', ')} → {d.to.length > 0 ? d.to.join(', ') : 'dropped'}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">{d.why}</div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {payload.phases.length > 0 && (
        <Fold
          title={`Phases (${String(payload.phases.length)})`}
          hint="Each phase becomes a phase on the board, in this order."
        >
          <ul className="space-y-1.5">
            {payload.phases.map((phase) => (
              <li key={phase.id} className="rounded border bg-card p-2">
                <RowDetails
                  summary={
                    <span className="font-medium text-foreground">
                      {phase.id} — {phase.title}
                    </span>
                  }
                >
                  <PhaseDetails phase={phase} snapshot={snapshot} />
                </RowDetails>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {/* The plan's obligation list — every item answered, each reviewer's word beside it
          (design-review-convergence 7.8); a plan stored before the ledger shows its
          per-document rows. */}
      {/* What the run went through before it delivered: refused submits, the ready check, the
          independent judge's rounds (in-session-doer-validation 11.4). Nothing when it went
          through none. */}
      {/* What a revise changed: each part, the failed entries it fixes, and any part outside
          the failed list (obligation-list-review-and-scoped-revision 3.4). Nothing for any
          other run. */}
      <RevisedSection record={record} />

      <ValidationTimeline record={record} folded />

      <DoerObligationLedger
        record={record}
        snapshot={snapshot}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
        collapsed
      />

      {/* The strip pinned at the top of this same page already tracks each
          phase through the board — this line is a pointer to it, not a second
          copy of it. */}
      <p className="text-xs text-muted-foreground">
        Progress against this plan is tracked in the strip above.
      </p>
    </div>
  );
}

// A phase's expanded detail — what it declared and nothing else. An
// attribute with nothing in it renders nothing, so a phase reads as what it
// IS rather than as a form with blanks.
function PhaseDetails({
  phase,
  snapshot,
}: {
  readonly phase: ReleasePlanPhase;
  readonly snapshot?: CrSnapshot | undefined;
}) {
  return (
    <div className="space-y-1.5 pt-1.5 pl-1 text-xs">
      <div>
        <div className="font-medium text-muted-foreground">delivers</div>
        <Brief items={phase.delivers} className="mt-0.5" />
      </div>
      {phase.files.length > 0 && (
        <div>
          <div className="font-medium text-muted-foreground">files</div>
          <ul className="mt-0.5 space-y-0.5">
            {phase.files.map((f) => (
              <li key={f.path} className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 break-all font-mono">{f.path}</code>
                <Pill
                  className={FILE_STATUS_TONE.get(f.status) ?? 'bg-muted text-muted-foreground'}
                >
                  {f.status}
                </Pill>
                {f.notInDesignReason !== undefined && (
                  <span className="basis-full text-muted-foreground">
                    not in the detailed design: {f.notInDesignReason}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {phase.splitReason !== undefined && (
        <div className="flex gap-2" data-testid="phase-split-reason">
          <span className="shrink-0 font-medium text-muted-foreground">split</span>
          <span className="min-w-0 text-foreground">
            <Pill className="bg-muted text-muted-foreground">{phase.splitReason.kind}</Pill>{' '}
            {phase.splitReason.why}
          </span>
        </div>
      )}
      {phase.noTestReason !== undefined && phase.noTestReason.trim() !== '' && (
        <div className="flex gap-2" data-testid="phase-no-test-reason">
          <span className="shrink-0 font-medium text-muted-foreground">no test</span>
          <span className="min-w-0 text-foreground">{phase.noTestReason}</span>
        </div>
      )}
      {phase.riskiestPart !== undefined && phase.riskiestPart.trim() !== '' && (
        <div className="flex gap-2">
          <span className="shrink-0 font-medium text-muted-foreground">riskiest part</span>
          <span className="min-w-0 text-foreground">{phase.riskiestPart}</span>
        </div>
      )}
      {(phase.revisitsRisks ?? []).length > 0 && (
        <div className="flex gap-2">
          <span className="shrink-0 font-medium text-muted-foreground">risks</span>
          <span className="min-w-0 text-foreground">{(phase.revisitsRisks ?? []).join(', ')}</span>
        </div>
      )}
      {(phase.addressesConditions ?? []).length > 0 && (
        <div className="flex gap-2">
          <span className="shrink-0 font-medium text-muted-foreground">conditions</span>
          <span className="min-w-0 text-foreground">
            {(phase.addressesConditions ?? []).join(', ')}
          </span>
        </div>
      )}
      {phase.satisfies.length > 0 && (
        <div className="flex gap-2">
          <span className="shrink-0 font-medium text-muted-foreground">satisfies</span>
          <RequirementRefs ids={phase.satisfies} snapshot={snapshot} className="min-w-0" />
        </div>
      )}
      {phase.after.length > 0 && (
        <div>
          <div className="font-medium text-muted-foreground">after</div>
          <ul className="mt-0.5 space-y-0.5">
            {phase.after.map((a) => (
              <li key={a.phaseId} className="text-foreground">
                {a.phaseId} ({a.why})
              </li>
            ))}
          </ul>
        </div>
      )}
      {phase.createsFunctionalAreas.length > 0 && (
        <div className="flex gap-2" data-testid="phase-creates-functional-areas">
          <span className="shrink-0 font-medium text-muted-foreground">creates</span>
          <span className="min-w-0 font-mono text-foreground">
            {phase.createsFunctionalAreas.join(', ')}
          </span>
        </div>
      )}
      <VerifiedBySpecs phase={phase} />
      {phase.beyondCode.length > 0 && (
        <div className="flex gap-2">
          <span className="shrink-0 font-medium text-muted-foreground">beyond code</span>
          <span className="min-w-0 text-foreground">{phase.beyondCode.join(', ')}</span>
        </div>
      )}
    </div>
  );
}

// The spec files a phase's steps write that only local verification runs
// (developer-loop-speed-and-judge-convergence 5.3), by step. Nothing for a
// phase whose steps name none — every plan stored before the field.
function VerifiedBySpecs({ phase }: { readonly phase: ReleasePlanPhase }) {
  const steps = phase.steps.filter((step) => (step.verifiedBy?.specs ?? []).length > 0);
  if (steps.length === 0) return null;
  return (
    <div data-testid="phase-verified-by">
      <div className="font-medium text-muted-foreground">verified by local verification</div>
      <ul className="mt-0.5 space-y-0.5">
        {steps.map((step) => (
          <li key={step.id} className="flex flex-wrap items-baseline gap-2">
            <span className="shrink-0 text-muted-foreground">{step.id}</span>
            {(step.verifiedBy?.specs ?? []).map((spec) => (
              <code key={spec} className="min-w-0 break-all font-mono">
                {spec}
              </code>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
