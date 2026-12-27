// The one mapping from a proposed change request to what the CR side records
// for an intake result (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "`toIntakeResult`"; decision 3): the `request_intake` record every
// step after intake reads, so a CR made by intake is read exactly as one whose
// intake ran inside it. Pure.
//
// For an Epic's change request it also carries the Epic's plan down
// (`high-level-design.md`: lower levels inherit decisions as constraints): the
// design decisions that concern it, as decisions with source 'carried', and
// each contract it honours, as a constraint. The components it implements go
// in its brief (`brief.ts`).

import type {
  EpicPlan,
  Proposal,
  RecordDecisionInput,
  RequestKind,
  SubmitAssessmentInput,
} from '@rogo/api-schemas';

import type { WorkItemForIntake } from '../../../work-tracking/core/ports/WorkItemReader.port.js';

import { intakeKindFor } from './kinds/registry.js';

type Constraint = SubmitAssessmentInput['constraints'][number];

// Only reached when neither the form nor the change request says: the gate
// asks every change request of a kind whose form does not settle it to say.
const UNSTATED_KIND: RequestKind = 'change';
const AREA_REASON = 'Where intake expects the work. The design decides.';

// Kept out of `primitives`' `truncate` on purpose (_plans/one-citation-reader-and-shared-helpers.md
// 5.1): it writes the stored decision fields below, whose bytes a Phase 0 row pins
// (`byte-identity-stored-text`), and `truncate` differs from it at `max <= 0` and at a surrogate pair.
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// The first decision with an id wins: the analyst's own over one carried.
function byIdOnce(decisions: RecordDecisionInput[]): RecordDecisionInput[] {
  const seen = new Set<string>();
  return decisions.filter((decision) => {
    if (seen.has(decision.id)) return false;
    seen.add(decision.id);
    return true;
  });
}

function repositoryNamesOf(workItem: WorkItemForIntake): ReadonlyMap<string, string> {
  return new Map(
    [...workItem.repositories, ...workItem.otherRepositories].map((r) => [r.id, r.name]),
  );
}

// The Epic's design decisions that bind this change request.
function inheritedDecisions(
  plan: EpicPlan | undefined,
  key: string,
  epicRef: string,
): RecordDecisionInput[] {
  return (plan?.designDecisions ?? [])
    .filter((decision) => decision.concerns.includes(key))
    .map((decision) => {
      const weighed = decision.alternatives
        .map((alternative) => `${alternative.option} (${alternative.whyNot})`)
        .join(', ');
      return {
        id: decision.key,
        decision: clip(decision.decision, 200),
        chosen: clip(decision.chosen, 200),
        reason: clip(`Decided in the plan of ${epicRef}, over: ${weighed}.`, 400),
        source: 'carried',
        derivedFrom: clip(`${epicRef}/${decision.key}`, 200),
      };
    });
}

// Each contract across a repository line this change request honours: "Honours
// T1 with rogo-admin: …", the other side's repository named.
function honouredContracts(
  plan: EpicPlan | undefined,
  key: string,
  epicRef: string,
  repositoryNames: ReadonlyMap<string, string>,
): Constraint[] {
  if (plan === undefined) return [];
  const components = new Map(plan.components.map((component) => [component.key, component]));
  return plan.contracts
    .filter((contract) => contract.honouredBy.includes(key))
    .map((contract) => {
      const sides = contract.between
        .map((componentKey) => components.get(componentKey))
        .filter((component) => component !== undefined);
      const own = sides.find((component) => component.implementedBy.includes(key));
      const other = sides.find((component) => component !== own) ?? sides[0];
      const otherRepository =
        other === undefined
          ? 'the other side'
          : (repositoryNames.get(other.repositoryId) ?? other.repositoryId);
      const sideNames = sides.map((component) => component.name).join(' and ');
      return {
        constraint: clip(`Honours ${contract.key} with ${otherRepository}: ${contract.what}`, 300),
        why: [
          clip(
            `${contract.key} is a contract in the plan of ${epicRef}, between ${sideNames}.`,
            600,
          ),
          clip(
            own === undefined
              ? 'The plan names this change request among those that honour it.'
              : `This change request builds ${own.name}, so it holds that side of it.`,
            600,
          ),
          clip(`The contract: ${contract.what}`, 600),
        ],
      };
    });
}

export function toIntakeResult(input: {
  proposal: Proposal;
  key: string;
  workItem: WorkItemForIntake;
  // For the verdict's reason: "Shaped by intake 1 of RQ-22".
  intake: { number: number; workItemRef: string };
  ownerDecisions?: RecordDecisionInput[];
}): SubmitAssessmentInput {
  const { proposal, key, workItem, intake } = input;
  const cr = proposal.changeRequests.find((candidate) => candidate.key === key);
  if (cr === undefined) throw new Error(`The proposal has no change request ${key}.`);
  const kind = intakeKindFor(workItem.kind);
  if (kind === null) {
    throw new Error(`${workItem.displayNumber} is not a work item intake shapes.`);
  }
  const plan = proposal.epicPlan;
  const epicRef = workItem.displayNumber;
  const { needs } = proposal;
  if (needs !== undefined) {
    return {
      request: {
        restated: [workItem.title],
        kind: kind.crKind(workItem) ?? cr.kind ?? UNSTATED_KIND,
      },
      verdict: {
        outcome: 'proceed',
        reason: [`Shaped by intake ${String(intake.number)} of ${intake.workItemRef}.`],
      },
      requirements: needs,
      smells: [],
      decisions: input.ownerDecisions ?? [],
      scope: { in: needs.map((need) => clip(need.title, 200)), out: [] },
      areas: cr.areas.map((area) => ({ ...area, reason: AREA_REASON })),
      constraints: [],
      openQuestions: [],
      handover: 'needs',
    };
  }
  return {
    // The kind the form settled wins over the change request's own reading.
    request: {
      restated: proposal.understood,
      kind: kind.crKind(workItem) ?? cr.kind ?? UNSTATED_KIND,
    },
    verdict: {
      outcome: 'proceed',
      reason: [
        `Shaped by intake ${String(intake.number)} of ${intake.workItemRef}.`,
        ...proposal.verdict.reason,
      ].slice(0, 6),
    },
    requirements: cr.requirements,
    smells: cr.smells,
    decisions: byIdOnce([
      ...proposal.decisions,
      ...kind.carried(workItem),
      ...inheritedDecisions(plan, key, epicRef),
    ]),
    scope: cr.scope,
    areas: cr.areas,
    constraints: [
      ...cr.constraints,
      ...honouredContracts(plan, key, epicRef, repositoryNamesOf(workItem)),
    ],
    openQuestions: cr.openQuestions,
  };
}
