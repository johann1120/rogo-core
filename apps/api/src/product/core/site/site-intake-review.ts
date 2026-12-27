import {
  changedForReview,
  ownerApproves,
  type PartState,
  PROGRESS_STEPS,
  type ProposalDraft,
  partState,
  progressStep,
  proposalDraftSchema,
  proposalSchema,
} from '@rogo/api-schemas';
import type {
  SiteIntakeReview as SiteIntakeReviewView,
  SiteReviewChange,
  SiteReviewChangeRequest,
  SiteReviewDecision,
  SiteReviewIntakeState,
  SiteReviewPlan,
  SiteReviewRequirement,
  SiteReviewVerdict,
} from '@rogo/site-api';
import type {
  IntakeActions,
  IntakeCommentFacts,
  IntakeDecisionFacts,
  IntakeFacts,
  IntakeProposalVersion,
  IntakeQuestionFacts,
} from '../../../change-requests/core/ports/IntakeActions.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { SiteFunctionalAreas } from './site-functional-areas.js';
import type { SiteRequests, SiteWorkPlace } from './site-requests.js';
import { SiteWriteRefused } from './site-writes.js';

export interface SiteIntakeReviewDeps {
  requests: () => Pick<SiteRequests, 'one' | 'memberIds'>;
  intake: () => Pick<
    IntakeActions,
    'latestFor' | 'proposal' | 'questions' | 'comments' | 'decisions'
  >;
  areas: () => Pick<SiteFunctionalAreas, 'projectNames' | 'components'>;
}

type DraftChangeRequest = NonNullable<ProposalDraft['changeRequests']>[number];
type DraftDecision = NonNullable<ProposalDraft['decisions']>[number];

interface Member {
  id: string;
  title: string;
}

interface Read {
  facts: IntakeFacts;
  version: IntakeProposalVersion | null;
  questions: IntakeQuestionFacts[];
  comments: IntakeCommentFacts[];
  decisions: IntakeDecisionFacts[];
}

const SOURCES = {
  owner: 'you',
  code: 'code',
  default: 'assumed',
  carried: 'carried',
} as const satisfies Record<IntakeDecisionFacts['source'], SiteReviewDecision['source']>;

const SHAPE_DECISION_ID = 'D-shape';
const SHAPES = new Map([
  ['one', 'One change request'],
  ['epic', 'It goes on as an Epic'],
]);

const DONE_WHEN = /^DW\d+$/;
const CR_PARTS = ['title', 'requirements', 'scope', 'areas', 'constraints'] as const;
const PLAN_PARTS = ['goals', 'nonGoals', 'risks', 'waves'] as const;

function stateOf(facts: IntakeFacts): SiteReviewIntakeState | null {
  switch (facts.status) {
    case 'cancelled': {
      return null;
    }
    case 'asking': {
      return 'questions';
    }
    case 'drafting': {
      return facts.submittedVersion === null ? 'drafting' : 'revising';
    }
    default: {
      return facts.status;
    }
  }
}

function draftOf(version: IntakeProposalVersion | null): ProposalDraft | null {
  if (version === null) return null;
  if (version.submitted) {
    const whole = proposalSchema.safeParse(version.proposal);
    if (whole.success) return whole.data;
  }
  const draft = proposalDraftSchema.safeParse(version.proposal);
  return draft.success ? draft.data : null;
}

function verdictOf(draft: ProposalDraft): SiteReviewVerdict | null {
  const outcome = draft.verdict?.outcome;
  if (outcome === undefined) return null;
  const duplicateOf = draft.verdict?.duplicateOf?.workItem;
  return {
    outcome,
    reason: [...(draft.verdict?.reason ?? [])],
    ...(duplicateOf !== undefined && { duplicateOf }),
  };
}

function requirementOf(
  requirement: NonNullable<DraftChangeRequest['requirements']>[number],
  decisionIds: ReadonlySet<string>,
): SiteReviewRequirement {
  const from = requirement.derivedFrom;
  const shown = from !== undefined && (DONE_WHEN.test(from) || decisionIds.has(from));
  return {
    id: requirement.id,
    title: requirement.title,
    statement: [...requirement.statement],
    acceptanceCriteria: requirement.acceptanceCriteria.map(({ id, criterion }) => ({
      id,
      criterion,
    })),
    ...(shown && { from }),
  };
}

function decisionOf(decision: IntakeDecisionFacts | DraftDecision): SiteReviewDecision {
  const chosen =
    decision.id === SHAPE_DECISION_ID
      ? (SHAPES.get(decision.chosen) ?? decision.chosen)
      : decision.chosen;
  return {
    decision: decision.decision,
    chosen,
    reason: decision.reason,
    source: SOURCES[decision.source],
  };
}

function decisionsOf(
  stored: readonly IntakeDecisionFacts[],
  draft: ProposalDraft | null,
): { ids: Set<string>; decisions: SiteReviewDecision[] } {
  const ids = new Set(stored.map((decision) => decision.id));
  const drafted = (draft?.decisions ?? []).filter((decision) => !ids.has(decision.id));
  for (const decision of drafted) ids.add(decision.id);
  return { ids, decisions: [...stored, ...drafted].map((decision) => decisionOf(decision)) };
}

function planOf(draft: ProposalDraft): SiteReviewPlan | undefined {
  const plan = draft.epicPlan;
  if (plan === undefined) return undefined;
  return {
    goals: [...(plan.goals ?? [])],
    nonGoals: [...(plan.nonGoals ?? [])],
    risks: (plan.risks ?? []).map(({ risk, mitigation }) => ({ risk, mitigation })),
    waves: (plan.waves ?? []).map((wave) => [...wave.changeRequests]),
  };
}

function sitePart(part: string): string {
  return part.replace(/\.areas$/, '.components');
}

function partsOf(draft: ProposalDraft | null): string[] {
  const keys = (draft?.changeRequests ?? []).map((cr) => cr.key);
  return [
    'understood',
    'verdict',
    'decisions',
    ...keys.flatMap((key) => [key, ...CR_PARTS.map((part) => `${key}.${part}`)]),
    ...PLAN_PARTS.map((part) => `plan.${part}`),
  ];
}

function shownBatches(questions: readonly IntakeQuestionFacts[]): Set<number> {
  const technical = new Set(
    questions.filter((question) => question.level !== 'product').map((question) => question.batch),
  );
  return new Set(
    questions.map((question) => question.batch).filter((batch) => !technical.has(batch)),
  );
}

function changeOf(
  state: Exclude<PartState, null>,
  questions: readonly IntakeQuestionFacts[],
  answers: boolean,
): SiteReviewChange {
  const shown = answers ? shownBatches(questions) : new Set<number>();
  if (state.kind === 'needs') {
    const waiting = questions.filter((question) => question.waiting);
    const yours = waiting.length > 0 && waiting.every((question) => shown.has(question.batch));
    return { by: yours ? 'needs' : 'delivery' };
  }
  if (state.by.type !== 'answer') return { by: state.by.type };
  const { questionId } = state.by;
  const asked = questions.find((question) => question.id === questionId);
  const visible = asked !== undefined && shown.has(asked.batch);
  return { by: 'answer', ...(visible && { question: questionId }) };
}

function changesOf(read: Read, draft: ProposalDraft | null, answers: boolean) {
  const ctx = {
    waiting: read.questions.filter((question) => question.waiting),
    changed: changedForReview(read.version?.changed ?? [], draft ?? {}),
    questions: read.questions,
    comments: read.comments,
  };
  const changes: [string, SiteReviewChange][] = [];
  for (const part of partsOf(draft)) {
    const state = partState(part, ctx);
    if (state !== null) changes.push([sitePart(part), changeOf(state, read.questions, answers)]);
  }
  return Object.fromEntries(changes);
}

export class SiteIntakeReview {
  constructor(private readonly deps: SiteIntakeReviewDeps) {}

  private async members(
    place: SiteWorkPlace,
    by: { personId: string },
    requestId: string,
    viewer: Viewer,
  ): Promise<{ members: Member[]; projectIds: string[] }> {
    const found = await this.deps.requests().one(place, by.personId, requestId, viewer);
    if (!found) throw new SiteWriteRefused('NOT_FOUND');
    if (found.kind === 'idea') return { members: [], projectIds: [] };
    const ids = await this.deps.requests().memberIds(place, found.id, viewer);
    const titles = new Map((found.status.parts ?? []).map((part) => [part.id, part.title]));
    return {
      members: ids.map((id) => ({ id, title: titles.get(id) ?? found.title })),
      projectIds: found.projectIds,
    };
  }

  private async read(customerId: string, memberId: string): Promise<Read | null> {
    const intake = this.deps.intake();
    const facts = await intake.latestFor(customerId, memberId);
    if (facts === null) return null;
    const [version, questions, comments, decisions] = await Promise.all([
      intake.proposal(facts.id, customerId),
      intake.questions(facts.id, customerId),
      intake.comments(facts.id, customerId),
      intake.decisions(facts.id, customerId),
    ]);
    return { facts, version, questions, comments, decisions };
  }

  private async changeRequest(
    cr: DraftChangeRequest,
    projects: ReadonlyMap<string, string>,
    decisionIds: ReadonlySet<string>,
    needs: ProposalDraft['needs'],
  ): Promise<SiteReviewChangeRequest> {
    const { repositoryId } = cr;
    const inProduct = repositoryId !== undefined && projects.has(repositoryId);
    return {
      key: cr.key,
      project: repositoryId === undefined ? null : (projects.get(repositoryId) ?? null),
      title: cr.title ?? null,
      requirements: ownerApproves({ needs }, cr).map((requirement) =>
        requirementOf(requirement, decisionIds),
      ),
      scope: { in: [...(cr.scope?.in ?? [])], out: [...(cr.scope?.out ?? [])] },
      components: inProduct ? await this.deps.areas().components(repositoryId, cr.areas ?? []) : [],
      constraints: (cr.constraints ?? []).map(({ constraint, why }) => ({
        constraint,
        why: [...why],
      })),
    };
  }

  private async review(
    member: Member,
    read: Read,
    projects: ReadonlyMap<string, string>,
    answers: boolean,
  ): Promise<SiteIntakeReviewView | null> {
    const state = stateOf(read.facts);
    if (state === null) return null;
    const draft = draftOf(read.version);
    const { ids, decisions } = decisionsOf(read.decisions, draft);
    const plan = draft === null ? undefined : planOf(draft);
    return {
      member: { id: member.id, title: member.title, number: read.facts.workItemRef },
      stage: { steps: [...PROGRESS_STEPS], current: progressStep(read.facts, read.questions) },
      intake: { state },
      version:
        read.version === null
          ? null
          : {
              number: read.version.version,
              state: read.version.submitted ? 'submitted' : 'draft',
            },
      verdict: draft === null ? null : verdictOf(draft),
      understood: [...(draft?.understood ?? [])],
      changeRequests: await Promise.all(
        (draft?.changeRequests ?? []).map((cr) =>
          this.changeRequest(cr, projects, ids, draft?.needs),
        ),
      ),
      decisions,
      changes: changesOf(read, draft, answers),
      ...(plan !== undefined && { plan }),
    };
  }

  private async answers(place: SiteWorkPlace, projectIds: readonly string[]): Promise<boolean> {
    const { canAnswer } = place;
    if (canAnswer === undefined) return false;
    const allowed = await Promise.all(projectIds.map((id) => canAnswer(id)));
    return allowed.some(Boolean);
  }

  async of(
    place: SiteWorkPlace,
    by: { personId: string },
    requestId: string,
    viewer: Viewer,
  ): Promise<SiteIntakeReviewView[]> {
    const { members, projectIds } = await this.members(place, by, requestId, viewer);
    if (members.length === 0) return [];
    const reads = await Promise.all(
      members.map(async (member) => ({
        member,
        read: await this.read(place.customerId, member.id),
      })),
    );
    const found = reads.flatMap(({ member, read }) => (read === null ? [] : [{ member, read }]));
    if (found.length === 0) return [];
    const [projects, answers] = await Promise.all([
      this.deps.areas().projectNames(place),
      this.answers(place, projectIds),
    ]);
    const reviews = await Promise.all(
      found.map(({ member, read }) => this.review(member, read, projects, answers)),
    );
    return reviews.filter((review) => review !== null);
  }
}

let implementation: SiteIntakeReview | undefined;

export function registerSiteIntakeReview(service: SiteIntakeReview): void {
  implementation = service;
}

export function getSiteIntakeReview(): SiteIntakeReview {
  if (!implementation) throw new Error('SiteIntakeReview not wired');
  return implementation;
}

export function resetSiteIntakeReview(): void {
  implementation = undefined;
}
