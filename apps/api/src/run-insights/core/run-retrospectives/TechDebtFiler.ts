import { randomUUID } from 'node:crypto';
// The work item a person's accept files (_plans/cr-retro/run-retrospective-service.md, "Deciding on
// findings"): the one place in this area that creates a work item
// (rule.retrospectives-never-file-work), called only from a person's accept. A finding whose
// fingerprint already has an accepted work item in its scope links that item and files nothing
// (R25); otherwise Tech debt is filed, as that person, routed by target — a `target_*` finding in
// the CR's customer, a `rogo_*` one in Rogo's own repository's customer (R27).

import type { WorkItemInput } from '@rogo/api-schemas';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { person } from '../../../shared/core/domain/actor.js';
import type { WorkItemCreator } from '../../../work-tracking/core/ports/WorkItemCreator.port.js';
import type { OwnedFinding } from '../run-analysis/RunAnalysisService.js';
import type { FingerprintHistory, ProposalDraft, Retrospective } from './domain.js';

const ROGO = Viewer.rogo('run insights read the runs they analyse');

export interface TechDebtFilerDeps {
  workItems: Pick<WorkItemCreator, 'create'>;
  // A customer's client; null for a customer it does not know.
  clientOf: (customerId: string) => Promise<string | null>;
  // The project a customer's repository is in; null for one it does not know.
  projectOf: (customerId: string, repositoryId: string) => Promise<string | null>;
  // Rogo's own repository and its customer, where it is registered; null elsewhere.
  rogoRepository: () => Promise<{ repositoryId: string; customerId: string } | null>;
}

export interface FilingInput {
  finding: OwnedFinding;
  retrospective: Retrospective;
  // `CR-12 · Cost`.
  foundIn: string;
  // The latest bot proposal's draft, when there is one.
  draft: ProposalDraft | null;
  // The fingerprint's history in its scope, before this accept.
  history: FingerprintHistory | null;
  decidedBy: string;
}

export interface Filed {
  workItemId: string;
  // Its display number (`TD-12`).
  workItemRef: string;
  // True: filed now; false: the item already accepted for the fingerprint was linked.
  filed: boolean;
}

export class FilingRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FilingRefusedError';
  }
}

const TITLE_MAX = 255;

export class TechDebtFiler {
  constructor(private readonly deps: TechDebtFilerDeps) {}

  // Where a finding's work item goes: its customer and the repository a functional area is in.
  async destinationOf(
    finding: Pick<OwnedFinding, 'target'>,
    retrospective: Pick<Retrospective, 'customerId' | 'repositoryId'>,
  ): Promise<{ customerId: string; repositoryId: string | null } | null> {
    if (finding.target.startsWith('rogo_')) {
      const rogo = await this.deps.rogoRepository();
      return rogo === null
        ? null
        : { customerId: rogo.customerId, repositoryId: rogo.repositoryId };
    }
    return retrospective.customerId === null
      ? null
      : { customerId: retrospective.customerId, repositoryId: retrospective.repositoryId };
  }

  async file(input: FilingInput): Promise<Filed> {
    const existing = input.history?.acceptedWorkItemId ?? null;
    if (existing !== null) {
      return {
        workItemId: existing,
        workItemRef: input.history?.acceptedWorkItemRef ?? existing,
        filed: false,
      };
    }
    const destination = await this.destinationOf(input.finding, input.retrospective);
    if (destination === null) {
      throw new FilingRefusedError(
        input.finding.target.startsWith('rogo_')
          ? 'Rogo’s own repository is not registered here: copy the draft to where Rogo is developed'
          : 'the change request belongs to no customer',
      );
    }
    const clientId = await this.deps.clientOf(destination.customerId);
    if (clientId === null) throw new FilingRefusedError(`no customer ${destination.customerId}`);
    const projectId =
      destination.repositoryId === null
        ? null
        : await this.deps.projectOf(destination.customerId, destination.repositoryId);
    const created = await this.deps.workItems.create(
      inputOf(input, destination, clientId, projectId),
      person(input.decidedBy),
      randomUUID(),
      ROGO,
    );
    return { workItemId: created.id, workItemRef: created.displayNumber, filed: true };
  }
}

function inputOf(
  input: FilingInput,
  destination: { customerId: string; repositoryId: string | null },
  clientId: string,
  projectId: string | null,
): WorkItemInput {
  const { finding, retrospective, draft, history } = input;
  const crPage = `/change-requests/${retrospective.changeRequestId}`;
  const evidence = finding.evidence.map((e) => {
    const where = [
      e.attempt,
      e.session,
      e.role,
      e.path === undefined ? undefined : `${e.path}@${e.commit ?? ''}`,
    ]
      .filter((part): part is string => part !== undefined && part !== '')
      .join(' · ');
    const link =
      e.attempt === undefined ? crPage : `${crPage}?step=${encodeURIComponent(e.attempt)}`;
    const note = e.note === undefined ? '' : ` — ${e.note}`;
    return `- [${where === '' ? 'the run' : where}](${link})${note}`;
  });
  const seen = history?.crCount ?? 1;
  const description = [
    draft?.description ?? finding.suggestion ?? finding.title,
    '',
    'Evidence:',
    ...evidence,
    '',
    `From the retrospective: ${crPage}/retrospectives`,
  ].join('\n');
  const area =
    draft?.functionalArea === undefined || destination.repositoryId === null
      ? []
      : [{ repositoryId: destination.repositoryId, functionalAreaId: draft.functionalArea }];
  return {
    kind: 'tech_debt',
    customerId: destination.customerId,
    clientId,
    title: (draft?.title ?? finding.title).slice(0, TITLE_MAX),
    description,
    cost:
      draft?.cost ??
      `${finding.severity} — seen in ${String(seen)} run${seen === 1 ? '' : 's'} (${finding.category}, ${finding.step ?? 'no one step'})`,
    proposedFix: draft?.proposedFix ?? finding.suggestion ?? null,
    foundIn: input.foundIn.slice(0, 255),
    status: 'todo',
    projectIds: projectId === null ? [] : [projectId],
    functionalAreas: area,
  };
}
