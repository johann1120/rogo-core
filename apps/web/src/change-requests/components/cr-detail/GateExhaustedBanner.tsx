// Phase 10 — a gate that ran out of review cycles and let the work through
// anyway (a pass-on-exhaustion policy, only ever the minimal-depth override).
// The reviewers said no; the pipeline went on. That has to be visible where
// the work is read — on the timeline and on the producer's own card — with
// the rejections verbatim, because they are the list of what was not fixed.

import { activityLabel, activityLabels } from '@/change-requests/lib/activityLabel';
import type { CrSnapshot, GateExhaustion } from '@/change-requests/lib/snapshotTypes';
import { Banner } from '@/shared/components/ui/banner';
import { Facts } from '@/shared/components/ui/facts';
import { AGENT_VOICE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

// The latest passed exhaustion per producer, in first-seen order. A
// `passed: false` exhaustion is a park: the blocker banner owns that one.
export function passedGateExhaustions(
  snapshot: Pick<CrSnapshot, 'gateExhaustions'>,
): GateExhaustion[] {
  const latest = new Map<string, GateExhaustion>();
  for (const g of snapshot.gateExhaustions) {
    if (g.passed) latest.set(g.producer, g);
  }
  return [...latest.values()];
}

export function passedGateExhaustionFor(
  snapshot: Pick<CrSnapshot, 'gateExhaustions'>,
  producer: string,
  // The phase whose gate it is, `null` for a change-request gate; `undefined`
  // takes the producer's gate in any phase.
  phaseId?: string | null,
): GateExhaustion | null {
  return (
    snapshot.gateExhaustions.findLast(
      (g) =>
        g.passed && g.producer === producer && (phaseId === undefined || g.phaseId === phaseId),
    ) ?? null
  );
}

// The gate's authored label from whichever definition hosts it; the producer's
// display name when the gate has none. `phaseId` says which definition the gate is in when the
// caller knows: one producer can own a gate at both levels (`developer` owns a phase's code
// review and the merge gate), and the CR definition first named a phase's code-review park
// "Final review (merge gate)" (prod nexus-pipeline CR-6).
export function gateLabelFor(
  snapshot: Pick<CrSnapshot, 'workflowDefinition' | 'phaseWorkflowDefinition' | 'activities'>,
  producer: string,
  phaseId?: string | null,
): string {
  const definitions =
    phaseId === undefined || phaseId === null
      ? [snapshot.workflowDefinition, snapshot.phaseWorkflowDefinition]
      : [snapshot.phaseWorkflowDefinition, snapshot.workflowDefinition];
  for (const definition of definitions) {
    for (const step of definition.steps) {
      if (step.kind !== 'gate_cycle' || step.config.producerActivityType !== producer) continue;
      if (step.config.label !== undefined && step.config.label !== '') return step.config.label;
    }
  }
  return activityLabel(activityLabels(snapshot), producer);
}

export function GateExhaustedBanner({
  snapshot,
  exhaustion,
}: {
  readonly snapshot: Pick<
    CrSnapshot,
    'workflowDefinition' | 'phaseWorkflowDefinition' | 'activities'
  >;
  readonly exhaustion: GateExhaustion;
}) {
  return (
    <Banner tone="warning" data-testid="gate-exhausted-banner">
      <div className="font-medium">
        {gateLabelFor(snapshot, exhaustion.producer, exhaustion.phaseId)} did not approve —
        proceeding under minimal-depth policy
      </div>
      <Facts
        items={exhaustion.accumulated}
        className={cn('mt-1 block whitespace-pre-wrap', AGENT_VOICE)}
      />
    </Banner>
  );
}
