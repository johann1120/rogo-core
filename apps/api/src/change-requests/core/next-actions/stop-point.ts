import type { StopPointExplanation, StopPointSource } from '@rogo/api-schemas';
import type { StopPointRow } from '../domain/stop-point.js';
import type { CrStateView } from '../state/view.js';
import { parkPolicy } from './park.js';

export interface StopPointFacts {
  source?: StopPointSource;
  arrivedAt: string | null;
  releasedAt: string | null;
  releaseClaimed: boolean;
  dispatcherActs: boolean | null;
  paused: boolean;
  // Supplied by the existing park policy/catalog, never a new permission rule.
  personReleaseOffered: boolean;
  // null means existing admission facts found no hold; undefined means not evaluated.
  admissionHold?: string | null;
}
const HOLD_TEXT: ReadonlyMap<string, string> = new Map([
  ['no_score', 'It waits for a current overlap score.'],
  ['overlap_degree', 'Its overlap degree exceeds the current allowance.'],
  ['predecessor_wait', 'It waits for its predecessors to land.'],
  ['predecessor_ended', 'A predecessor ended; a person must decide how to continue.'],
  ['overlap', 'It overlaps implementing work.'],
  ['code_map_invalid', 'Its code map must be corrected before automatic release.'],
  ['implementation_cap', 'Its repository is at its implementation limit.'],
  ['design_pending', 'Changes since its design are still being checked.'],
  ['design_redo', 'Its design must be redone before release.'],
  ['person', 'It waits for a person’s decision.'],
  ['no_new_work', 'The system currently permits no new work.'],
]);

function sourceText(source: StopPointSource): string {
  if (source.kind === 'repository_policy') return 'Repository policy selected this stop.';
  if (source.kind === 'person') return 'A person selected this stop.';
  return 'The saved stop does not record who selected it.';
}
function automationText(automation: StopPointExplanation['automation']): string {
  if (automation === 'off') return 'The Dispatcher is off and will not release it automatically.';
  if (automation === 'on')
    return 'The Dispatcher is on; automatic release still depends on admission.';
  return 'The Dispatcher’s current state is unavailable.';
}

function automationOf(acts: boolean | null): StopPointExplanation['automation'] {
  if (acts === null) return 'unknown';
  return acts ? 'on' : 'off';
}

function releaseOf(facts: StopPointFacts): {
  release: StopPointExplanation['release'];
  current: string;
} {
  if (facts.releasedAt !== null && !facts.releaseClaimed) {
    return { release: 'released', current: 'The run has been released from this stop.' };
  }
  if (facts.arrivedAt === null) {
    return { release: 'not_arrived', current: 'The run has not arrived at this stop.' };
  }
  if (facts.releaseClaimed) {
    return { release: 'claimed', current: 'A release is already being delivered to the run.' };
  }
  if (facts.paused) {
    return {
      release: 'paused',
      current: 'The run is also paused; releasing its stop does not remove that pause.',
    };
  }
  if (facts.admissionHold === null) {
    return {
      release: 'available',
      current: 'No hold was found in the latest admission facts; release rechecks them.',
    };
  }
  if (facts.admissionHold !== undefined) {
    return {
      release: 'pending_checks',
      current: HOLD_TEXT.get(facts.admissionHold) ?? 'It waits for the current admission checks.',
    };
  }
  return {
    release: 'pending_checks',
    current: 'Release still needs the current admission checks.',
  };
}

function nextOf(facts: StopPointFacts): string {
  if (facts.personReleaseOffered && !facts.releaseClaimed) {
    return 'Use Release into implementation on its page. Admission is checked again; overlapping work may pause it after release.';
  }
  if (facts.releaseClaimed) return 'Wait for the pending release to reach the run.';
  return 'Read the current offered actions before acting.';
}

// Presentation only. Admission and next-actions remain the command authorities.
export function stopPointExplanation(facts: StopPointFacts): StopPointExplanation {
  const source = facts.source ?? { kind: 'unknown' as const };
  const automation = automationOf(facts.dispatcherActs);
  const { release, current } = releaseOf(facts);
  return {
    source,
    arrivedAt: facts.arrivedAt,
    automation,
    release,
    personReleaseOffered: facts.personReleaseOffered,
    explanation: `${sourceText(source)} ${current} ${automationText(automation)}`,
    next: nextOf(facts),
  };
}

// Reuses the existing park policy to describe the currently offered release.
export function stopExplanationOfView(
  view: Pick<CrStateView, 'state' | 'stopRelease'>,
  stop: StopPointRow,
  dispatcherActs: boolean | null,
): StopPointExplanation {
  const park = view.state.park;
  const offered =
    park === null
      ? []
      : parkPolicy({
          changeRequestId: view.state.crId,
          generation: view.state.generation,
          park,
          gate: null,
          redo: null,
          stepInId: null,
          paused: view.state.control.paused,
        });
  return stopPointExplanation({
    source: stop.source ?? { kind: 'unknown' },
    arrivedAt: stop.stoppedAt?.toISOString() ?? null,
    releasedAt: view.stopRelease?.at ?? stop.releasedAt?.toISOString() ?? null,
    releaseClaimed: stop.releasedAt !== null && view.stopRelease === null,
    dispatcherActs,
    paused: view.state.control.paused,
    personReleaseOffered: offered.includes('stop_release'),
  });
}
