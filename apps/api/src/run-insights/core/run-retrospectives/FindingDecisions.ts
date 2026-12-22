// Proposals and decisions on a retrospective's findings (_plans/cr-retro/run-retrospective-service.md,
// Phase 6). A bot proposes a work item for a finding, refused on a fingerprint whose latest decision
// in its scope is "not now". A person accepts (the one accept of a finding, even when two arrive at
// once; Tech debt filed, or the item already accepted for the fingerprint linked), says not now,
// or reconsiders a "not now" — never an accept — or says it was fixed, naming the commit or CR
// (`fixedIn`; once per finding, and the one decision allowed after an accept: the accept filed the
// work, the fix closes it — _plans/retro-findings-tool.md, 2.3). An accept whose filing did not
// finish is shown, and filed again only when a person asks.
//
// A person may decide through a bot (_plans/cr-retro/improvement-bot.md, 3.3;
// rule.bot-files-only-on-approval): the System that proposed on the finding records the decision it
// was told, with who approved it; an accept links the work item the System filed in the finding's
// customer. `TechDebtFiler` is never called for a System, and a System never tells `fixed`.

import { randomUUID } from 'node:crypto';

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import type { ChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import type { IEventPublisher } from '../../../shared/core/ports/EventPublisher.port.js';
import type { OwnedFinding } from '../run-analysis/RunAnalysisService.js';
import {
  type Decision,
  type DecisionKind,
  type FindingProposalView,
  type FingerprintHistory,
  type ProposalDraft,
  type Retrospective,
  raisedAfterFix,
  scopeOf,
} from './domain.js';
import type { RunRetrospectiveStore } from './ports/RunRetrospectiveStore.port.js';
import {
  RetrospectiveRefusedError,
  type RunsAnalysis,
  serviceAsker,
} from './RunRetrospectiveService.js';
import type { TechDebtFiler } from './TechDebtFiler.js';
import type { RetrospectiveTypeRegistry } from './types/type.js';

const ROGO = Viewer.rogo('run insights read the runs they analyse');

export interface FindingDecisionsDeps {
  analysis: Pick<RunsAnalysis, 'finding' | 'rogoShasOf'>;
  store: RunRetrospectiveStore;
  filer: TechDebtFiler;
  types: RetrospectiveTypeRegistry;
  crs: Pick<ChangeRequestGateway, 'summaries'>;
  // A work item of a customer, by id; null when the customer has none with it.
  workItemOf?: (
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ) => Promise<{ id: string; displayNumber: string } | null>;
  events: IEventPublisher;
  logger: Logger;
  now?: () => Date;
  newId?: () => string;
}

export interface Decided {
  decision: Decision;
  workItemId: string | null;
  workItemRef: string | null;
  // True when this accept filed the item, false when it linked one; null for "not now" or a
  // filing that did not finish.
  filed: boolean | null;
  // Why the filing did not finish, when it did not.
  filingError: string | null;
}

interface Located {
  finding: OwnedFinding;
  retrospective: Retrospective;
}

export class FindingDecisions {
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(private readonly deps: FindingDecisionsDeps) {
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  // The customer a finding belongs to, read on the server: what a guard on a finding-keyed route
  // checks. Null for a finding of no retrospective.
  async customerOf(findingId: string): Promise<string | null> {
    const owner = await this.ownerOf(findingId);
    return owner?.customerId ?? null;
  }

  async ownerOf(
    findingId: string,
  ): Promise<Pick<Retrospective, 'customerId' | 'changeRequestId'> | null> {
    // A failed read answers "no customer" as before (the guard then refuses); the failure is logged.
    const located = await this.locate(findingId).catch((error: unknown) => {
      this.deps.logger.warn({ findingId, err: error }, 'run_retrospective.finding.unlocated');
      return null;
    });
    return located?.retrospective ?? null;
  }

  // The change request whose retrospective found it: what an approval request about it names.
  async changeRequestOf(findingId: string): Promise<string> {
    const { retrospective } = await this.locateOrThrow(findingId);
    return retrospective.changeRequestId;
  }

  // A person's or a System's proposal. Refused on a fingerprint decided "not now" in its scope, and
  // on one decided `fixed` unless this finding's run started after the fix.
  async propose(
    findingId: string,
    caller: ToolCaller,
    rationale: string,
    draft: ProposalDraft,
  ): Promise<FindingProposalView> {
    const { finding, retrospective } = await this.locateOrThrow(findingId);
    if (caller.kind === 'system' && retrospective.customerId !== caller.customerId) {
      throw new RetrospectiveRefusedError('OUTSIDE_CUSTOMER', 'the finding is another customer’s');
    }
    const history = await this.deps.store.history(this.scope(finding, retrospective));
    if (history?.latestDecision === 'not_now') {
      throw new RetrospectiveRefusedError(
        'DECIDED_NOT_NOW',
        `a person decided "not now" on this finding on ${history.latestDecisionAt?.toISOString() ?? 'an earlier run'}`,
      );
    }
    if (
      history?.latestDecision === 'fixed' &&
      !raisedAfterFix(await this.firstAttemptOf(retrospective), history.fixedAt)
    ) {
      throw new RetrospectiveRefusedError(
        'DECIDED_FIXED',
        `a person marked this finding fixed in ${history.fixedIn ?? 'an earlier change'}, and this run started before that`,
      );
    }
    const proposal = await this.deps.store.addProposal({
      id: this.newId(),
      findingId,
      retrospectiveId: retrospective.id,
      customerId: retrospective.customerId,
      proposer:
        caller.kind === 'system'
          ? { kind: 'system', id: caller.systemId }
          : { kind: 'person', sub: caller.sub },
      rationale,
      draft,
    });
    return {
      ...proposal,
      proposer:
        caller.kind === 'system'
          ? { kind: 'system', id: caller.systemId, name: caller.name }
          : { kind: 'person', sub: caller.sub },
    };
  }

  // A person's decision. An accept is final but for one `fixed` (finalityOf); `fixed` names where.
  async decide(
    findingId: string,
    by: { sub: string },
    decision: DecisionKind,
    note?: string,
    fixedIn?: string,
  ): Promise<Decided> {
    const located = await this.locateOrThrow(findingId);
    const { finding, retrospective } = located;
    finalityOf(await this.deps.store.decisionsOf(findingId), decision);
    const where = fixedIn?.trim() ?? '';
    if (decision === 'fixed' && where === '') {
      throw new RetrospectiveRefusedError(
        'FIXED_IN_REQUIRED',
        'say where it was fixed: a commit SHA or a change request (CR-23)',
      );
    }
    const scope = this.scope(finding, retrospective);
    // Read before this accept is written, so the item it links is an earlier one.
    const history = await this.deps.store.history(scope);
    if (
      decision === 'accepted' &&
      history?.acceptedWorkItemId == null &&
      (await this.deps.filer.destinationOf(finding, retrospective)) === null
    ) {
      throw new RetrospectiveRefusedError(
        'NO_ROGO_REPOSITORY',
        'Rogo’s own repository is not registered here: copy the draft to where Rogo is developed',
      );
    }
    const decided = await this.deps.store.decide({
      id: this.newId(),
      findingId,
      retrospectiveId: retrospective.id,
      ...scope,
      decision,
      decidedBy: by.sub,
      note: note?.trim() === '' ? null : (note ?? null),
      fixedIn: decision === 'fixed' ? where : null,
    });
    if (decided === null) throw refusedTwice(decision);
    const result =
      decision === 'accepted'
        ? await this.fileFor(decided, located, history)
        : {
            decision: decided,
            workItemId: null,
            workItemRef: null,
            filed: null,
            filingError: null,
          };
    await this.announce(retrospective, decided, result.workItemId);
    return result;
  }

  // A person's decision a System was told: only on a finding the System proposed on, with who
  // approved it (`<approvedBy> via <system>`); an accept links the work item the System filed, which
  // must be in the finding's customer — its destination, Rogo's own for a `rogo_*` finding.
  async decideFor(
    system: { systemId: string; name: string; customerId: string },
    findingId: string,
    input: { decision: DecisionKind; approvedBy: string; workItemId?: string; note?: string },
  ): Promise<Decided> {
    if (input.decision === 'fixed') {
      throw new RetrospectiveRefusedError(
        'PERSON_ONLY',
        'a person says a finding was fixed, in Rogo, the editor or a full-access Ask',
      );
    }
    const located = await this.locateOrThrow(findingId);
    const { finding, retrospective } = located;
    if (retrospective.customerId !== system.customerId) {
      throw new RetrospectiveRefusedError('OUTSIDE_CUSTOMER', 'the finding is another customer’s');
    }
    const proposals = await this.deps.store.proposalsOf(retrospective.id);
    if (
      !proposals.some(
        (p) =>
          p.findingId === findingId &&
          p.proposer.kind === 'system' &&
          p.proposer.id === system.systemId,
      )
    ) {
      throw new RetrospectiveRefusedError(
        'NOT_PROPOSED',
        'a System records a decision only on a finding it proposed on',
      );
    }
    finalityOf(await this.deps.store.decisionsOf(findingId), input.decision);
    const workItem =
      input.decision === 'accepted' ? await this.filedWorkItem(located, input.workItemId) : null;
    const decided = await this.deps.store.decide({
      id: this.newId(),
      findingId,
      retrospectiveId: retrospective.id,
      ...this.scope(finding, retrospective),
      decision: input.decision,
      decidedBy: `${input.approvedBy} via ${system.name}`,
      note: input.note?.trim() === '' ? null : (input.note ?? null),
    });
    if (decided === null) throw refusedTwice(input.decision);
    if (workItem !== null) {
      await this.deps.store.linkWorkItem(
        decided.id,
        { id: workItem.id, ref: workItem.displayNumber },
        true,
      );
    }
    this.deps.logger.info(
      { findingId, decision: input.decision, systemId: system.systemId, workItemId: workItem?.id },
      'run_retrospective.decided_through_system',
    );
    await this.announce(retrospective, decided, workItem?.id ?? null);
    return {
      decision: decided,
      workItemId: workItem?.id ?? null,
      workItemRef: workItem?.displayNumber ?? null,
      filed: workItem === null ? null : true,
      filingError: null,
    };
  }

  // The work item a System filed for an accept, in the finding's destination customer.
  private async filedWorkItem(
    { finding, retrospective }: Located,
    workItemId: string | undefined,
  ): Promise<{ id: string; displayNumber: string }> {
    const destination = await this.deps.filer.destinationOf(finding, retrospective);
    const found =
      workItemId === undefined || destination === null || this.deps.workItemOf === undefined
        ? null
        : await this.deps.workItemOf(destination.customerId, workItemId, ROGO);
    if (found === null) {
      throw new RetrospectiveRefusedError(
        'WORK_ITEM_NOT_FOUND',
        destination === null
          ? 'the finding has no customer to file in here'
          : 'an accept names the work item filed for it, in the finding’s customer',
      );
    }
    return found;
  }

  // "File it": an accept whose filing did not finish, filed when a person asks. Never on its own.
  async fileAccepted(findingId: string): Promise<Decided> {
    const located = await this.locateOrThrow(findingId);
    const decisions = await this.deps.store.decisionsOf(findingId);
    const accepted = decisions.find((d) => d.decision === 'accepted');
    if (accepted === undefined) {
      throw new RetrospectiveRefusedError('NOT_FOUND', 'the finding has no accept to file');
    }
    const link = await this.deps.store.linkOf(accepted.id);
    if (link !== null) {
      return {
        decision: accepted,
        workItemId: link.workItemId,
        workItemRef: link.workItemRef,
        filed: link.filed,
        filingError: null,
      };
    }
    const history = await this.deps.store.history(
      this.scope(located.finding, located.retrospective),
    );
    const result = await this.fileFor(accepted, located, history);
    if (result.workItemId !== null)
      await this.announce(located.retrospective, accepted, result.workItemId);
    return result;
  }

  // Files or links the accept's work item. A failure leaves the accept with no item and the
  // reason on it: the page says the filing did not finish, and nothing files it again on its own.
  private async fileFor(
    decision: Decision,
    { finding, retrospective }: Located,
    history: FingerprintHistory | null,
  ): Promise<Decided> {
    try {
      const proposals = await this.deps.store.proposalsOf(retrospective.id);
      const filed = await this.deps.filer.file({
        finding,
        retrospective,
        foundIn: await this.foundIn(retrospective),
        draft: proposals.findLast((p) => p.findingId === finding.id)?.draft ?? null,
        history,
        decidedBy: decision.decidedBy,
      });
      await this.deps.store.linkWorkItem(
        decision.id,
        { id: filed.workItemId, ref: filed.workItemRef },
        filed.filed,
      );
      return {
        decision,
        workItemId: filed.workItemId,
        workItemRef: filed.workItemRef,
        filed: filed.filed,
        filingError: null,
      };
    } catch (error) {
      this.deps.logger.warn(
        { findingId: finding.id, decisionId: decision.id, err: error },
        'run_retrospective.filing_failed',
      );
      const message = errorMessage(error);
      // Kept on the decision, so the page says it after a refresh too
      // (failures-always-visible 1.4); linking the work item clears it.
      await this.deps.store.setFilingError(decision.id, message);
      return {
        decision: { ...decision, filingError: message },
        workItemId: null,
        workItemRef: null,
        filed: null,
        filingError: message,
      };
    }
  }

  private async foundIn(retrospective: Retrospective): Promise<string> {
    const [summary] = await this.deps.crs.summaries([retrospective.changeRequestId], ROGO);
    const title = this.deps.types.get(retrospective.typeId)?.title ?? retrospective.typeId;
    return `${summary?.displayNumber ?? 'A change request'} · ${title}`;
  }

  // When the retrospective's run started, read through the Run Analysis Service as its customer.
  private async firstAttemptOf(retrospective: Retrospective): Promise<Date | null> {
    const builds = await this.deps.analysis.rogoShasOf(
      retrospective.recordId,
      serviceAsker(retrospective.customerId),
    );
    return builds?.firstAttemptAt ?? null;
  }

  private scope(finding: OwnedFinding, retrospective: Retrospective) {
    return scopeOf(
      finding.target,
      retrospective.customerId,
      retrospective.repositoryId,
      finding.fingerprint,
    );
  }

  private async locate(findingId: string): Promise<Located | null> {
    const finding = await this.deps.analysis.finding(findingId);
    if (finding === null) return null;
    const retrospective = await this.deps.store.byAnalysis(finding.analysisId);
    return retrospective === null ? null : { finding, retrospective };
  }

  private async locateOrThrow(findingId: string): Promise<Located> {
    const located = await this.locate(findingId);
    if (located === null) {
      throw new RetrospectiveRefusedError('NOT_FOUND', `no retrospective finding ${findingId}`);
    }
    return located;
  }

  private async announce(
    retrospective: Retrospective,
    decision: Decision,
    workItemId: string | null,
  ): Promise<void> {
    await this.deps.events
      .publish({
        type: 'cr.finding.decided',
        correlationId: `run-retrospectives:${retrospective.changeRequestId}`,
        changeRequestId: retrospective.changeRequestId,
        occurredAt: this.now().toISOString(),
        // One event per decision and the item it ended with: a filing finished later is news.
        eventId: `finding-decided:${decision.id}:${workItemId ?? 'none'}`,
        data: {
          retrospectiveId: retrospective.id,
          findingId: decision.findingId,
          decision: decision.decision,
          workItemId,
        },
      })
      .catch((error: unknown) => {
        this.deps.logger.warn(
          { decisionId: decision.id, err: error },
          'run_retrospective.decided.unannounced',
        );
      });
  }
}

// The one finality rule (_plans/retro-findings-tool.md, 2.3): once a finding has an accept — any
// of its decisions, not only the latest — every decision but `fixed` is refused. A second `fixed`
// is the store's to refuse (`decisions_one_fixed`), as a second accept is.
function finalityOf(decisions: readonly Decision[], next: DecisionKind): void {
  if (next !== 'fixed' && decisions.some((d) => d.decision === 'accepted')) {
    throw new RetrospectiveRefusedError(
      'ALREADY_ACCEPTED',
      'the finding was accepted; an accept is final, and only a fix closes it',
    );
  }
}

// What the store's refusal of a second accept or a second `fixed` says.
function refusedTwice(decision: DecisionKind): RetrospectiveRefusedError {
  return decision === 'fixed'
    ? new RetrospectiveRefusedError('DECIDED_FIXED', 'the finding was already marked fixed')
    : new RetrospectiveRefusedError(
        'ALREADY_ACCEPTED',
        'the finding was accepted; an accept is final, and only a fix closes it',
      );
}

let _decisions: FindingDecisions | undefined;

export function registerFindingDecisions(decisions: FindingDecisions): void {
  _decisions = decisions;
}

export function getFindingDecisions(): FindingDecisions {
  if (!_decisions) throw new Error('FindingDecisions not wired. Call wireApiPorts() first.');
  return _decisions;
}

export function resetFindingDecisions(): void {
  _decisions = undefined;
}
