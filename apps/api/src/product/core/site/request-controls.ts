import type { SiteControlName, SiteControlResult, SiteRequestControls } from '@rogo/site-api';
import {
  IntakeActionError,
  type IntakeActions,
} from '../../../change-requests/core/ports/IntakeActions.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { RecordedAuthors } from '../../../work-tracking/core/ports/RecordedAuthors.port.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import type { RequestHolds } from '../ports/RequestHolds.port.js';
import type {
  ChangeActOutcome,
  ChangeControls,
  MemberChanges,
  MemberCompletion,
} from '../ports/RequestWork.port.js';
import { ProductRequests } from '../requests/ProductRequests.js';
import {
  controlsVersion,
  type MemberFacts,
  type MemberStage,
  memberCancel,
  memberClose,
  memberRelease,
  memberStart,
  offersOf,
  previewOf,
  type RequestFacts,
  stageOf,
} from './request-control-rules.js';
import { type SiteWriter, siteOpId } from './site-writes.js';

export interface RequestControlPlace {
  readonly customerId: string;
  readonly productId: string;
}

export interface WithdrawInput {
  readonly customerId: string;
  readonly productId: string;
  readonly targets: readonly { id: string; updatedAt: string }[];
  readonly by: string;
  readonly resuming: boolean;
  readonly endedDelivery: boolean;
}

export interface RequestControlsDeps {
  readonly links: Pick<IFeatureLinkStore, 'ofProduct'>;
  readonly reader: () => Pick<WorkItemReader, 'get'>;
  readonly intake: () => Pick<IntakeActions, 'latestFor' | 'start' | 'approve'>;
  readonly changes: MemberChanges & MemberCompletion & ChangeControls;
  readonly holds: RequestHolds;
  readonly authors: () => RecordedAuthors;
  readonly receipts: IProductReceipts;
  readonly withdraw: (input: WithdrawInput, viewer: Viewer) => Promise<void>;
  readonly now?: () => Date;
}

export interface ControlBody {
  readonly opId: string;
  readonly version: string;
}

export class ControlRefused extends Error {
  constructor(
    readonly reason: 'not_found' | 'not_offered' | 'stale_version',
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'ControlRefused';
  }
}

const NOT_NOW = 'It cannot be done right now.';

interface Act {
  readonly place: RequestControlPlace;
  readonly facts: RequestFacts;
  readonly name: SiteControlName;
  readonly by: string;
  readonly opId: string;
  readonly resuming: boolean;
}

interface Performed {
  readonly done: string[];
  readonly refused: string | null;
}

const DONE: ChangeActOutcome = { done: true };

async function inOrder(
  ids: readonly string[],
  run: (id: string) => Promise<ChangeActOutcome>,
): Promise<ChangeActOutcome> {
  for (const id of ids) {
    const outcome = await run(id);
    if (!outcome.done) return outcome;
  }
  return DONE;
}

async function intakeOutcome(run: () => Promise<unknown>): Promise<ChangeActOutcome> {
  try {
    await run();
    return DONE;
  } catch (error) {
    if (error instanceof IntakeActionError && error.status < 500)
      return { done: false, reason: NOT_NOW };
    throw error;
  }
}

function stale(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'STALE';
}

export class RequestControls {
  constructor(private readonly deps: RequestControlsDeps) {}

  async facts(
    place: RequestControlPlace,
    requestId: string,
    viewer: Viewer,
  ): Promise<RequestFacts | null> {
    const index = await new ProductRequests(this.deps.links).membership(
      place.customerId,
      place.productId,
      viewer,
    );
    const root = index.root(requestId);
    const links = index.members(root);
    if (links.length === 0) return null;
    const members = await Promise.all(
      links.map((link) => this.member(place.customerId, link.workItemId, viewer)),
    );
    if (members.includes(null)) return null;
    const hold = await this.deps.holds.of(place.customerId, root);
    return {
      requestId: root,
      members: members.filter((member): member is MemberFacts => member !== null),
      hold,
    };
  }

  async of(
    place: RequestControlPlace,
    requestId: string,
    viewer: Viewer,
  ): Promise<SiteRequestControls | null> {
    const facts = await this.facts(place, requestId, viewer);
    return facts === null ? null : this.present(facts);
  }

  async present(facts: RequestFacts): Promise<SiteRequestControls> {
    const offers = offersOf(facts);
    let held: SiteRequestControls['held'] = null;
    if (facts.hold !== null) {
      const name = await this.deps.authors().resolve([facts.hold.heldBy], null);
      held = { by: name(facts.hold.heldBy).name, at: facts.hold.heldAt.toISOString() };
    }
    return { version: controlsVersion(facts), ...offers, held, preview: previewOf(facts) };
  }

  async act(
    place: RequestControlPlace,
    writer: SiteWriter,
    requestId: string,
    name: SiteControlName,
    body: ControlBody,
    viewer: Viewer,
  ): Promise<SiteControlResult> {
    const { customerId } = place;
    const opId = siteOpId(writer, body.opId);
    const by = writer.actor.sub;
    const receipt = {
      customerId,
      opId,
      by,
      context: { act: name, productId: place.productId, requestId, version: body.version },
    };
    const { receipts } = this.deps;
    if ((await receipts.get(customerId, opId)) !== null) {
      const answer = (await receipts.remember(receipt, null)) as { done: string[] };
      return {
        act: name,
        done: answer.done,
        controls: await this.current(place, requestId, viewer),
      };
    }
    const intent = { ...receipt, opId: `${opId}:intent` };
    const resuming = (await receipts.get(customerId, intent.opId)) !== null;
    const facts = await this.facts(place, requestId, viewer);
    if (facts === null) throw new ControlRefused('not_found');
    if (!resuming) {
      if (controlsVersion(facts) !== body.version) throw new ControlRefused('stale_version');
      const offer = new Map(Object.entries(offersOf(facts))).get(name);
      if (offer !== undefined && !offer.offered)
        throw new ControlRefused('not_offered', offer.reason);
    }
    await receipts.remember(intent, true);
    const performed = await this.perform({ place, facts, name, by, opId, resuming }, viewer);
    if (performed.refused !== null && performed.done.length === 0)
      throw new ControlRefused('not_offered', performed.refused);
    if (performed.refused === null) await receipts.remember(receipt, { done: performed.done });
    return {
      act: name,
      done: performed.done,
      controls: await this.current(place, requestId, viewer),
    };
  }

  private async current(place: RequestControlPlace, requestId: string, viewer: Viewer) {
    const controls = await this.of(place, requestId, viewer);
    if (controls === null) throw new ControlRefused('not_found');
    return controls;
  }

  private perform(act: Act, viewer: Viewer): Promise<Performed> {
    switch (act.name) {
      case 'start': {
        return this.eachMember(act, memberStart, (member, stage) =>
          this.start(act, member, stage, viewer),
        );
      }
      case 'release': {
        return this.eachMember(act, memberRelease, (_member, stage) =>
          stage.kind === 'review'
            ? this.deps.changes.release(stage.change.id, stage.ticketId, act.by)
            : Promise.resolve(DONE),
        );
      }
      case 'close': {
        return this.eachMember(
          act,
          (_stage, member) => memberClose(member),
          (member) => this.deps.changes.complete(act.place.customerId, member.workItemId, viewer),
        );
      }
      case 'cancel': {
        return this.cancel(act, viewer);
      }
      case 'hold': {
        return this.hold(act);
      }
      case 'resume': {
        return this.resume(act);
      }
    }
  }

  private async eachMember(
    act: Act,
    offered: (stage: MemberStage, member: MemberFacts) => { offered: boolean },
    run: (member: MemberFacts, stage: MemberStage) => Promise<ChangeActOutcome>,
  ): Promise<Performed> {
    const { customerId } = act.place;
    const done: string[] = [];
    for (const member of act.facts.members) {
      const key = {
        customerId,
        opId: `${act.opId}:${member.workItemId}`,
        by: act.by,
        context: { act: act.name, workItemId: member.workItemId },
      };
      if ((await this.deps.receipts.get(customerId, key.opId)) !== null) {
        done.push(member.workItemId);
        continue;
      }
      const stage = stageOf(member);
      if (!offered(stage, member).offered) continue;
      const outcome = await run(member, stage);
      if (!outcome.done) return { done, refused: outcome.reason };
      await this.deps.receipts.remember(key, true);
      done.push(member.workItemId);
    }
    return { done, refused: null };
  }

  private start(
    act: Act,
    member: MemberFacts,
    stage: MemberStage,
    viewer: Viewer,
  ): Promise<ChangeActOutcome> {
    const { customerId } = act.place;
    switch (stage.kind) {
      case 'no_intake': {
        return intakeOutcome(() => this.deps.intake().start(customerId, member.workItemId, act.by));
      }
      case 'intake_submitted': {
        return intakeOutcome(() =>
          this.deps
            .intake()
            .approve(stage.intakeId, customerId, { version: stage.version }, act.by),
        );
      }
      case 'drafts': {
        return inOrder(stage.drafts, (id) => this.deps.changes.start(id, act.by, viewer));
      }
      default: {
        return Promise.resolve(DONE);
      }
    }
  }

  private async cancel(act: Act, viewer: Viewer): Promise<Performed> {
    const performed = await this.eachMember(act, memberCancel, async (member, stage) => {
      const drafts = member.changes
        .filter((change) => change.lifecycle === 'draft')
        .map((change) => change.id);
      const dropped = await inOrder(drafts, (id) => this.deps.changes.cancelDraft(id, act.by));
      if (!dropped.done) return dropped;
      if (stage.kind === 'running')
        return inOrder(
          stage.changes.map((change) => change.id),
          (id) => this.deps.changes.cancel(id, act.by),
        );
      return this.withdraw(act, member.workItemId, viewer);
    });
    if (performed.refused === null && act.facts.hold !== null) await this.lift(act);
    return performed;
  }

  private async withdraw(act: Act, workItemId: string, viewer: Viewer): Promise<ChangeActOutcome> {
    const { customerId, productId } = act.place;
    const item = await this.deps.reader().get(customerId, workItemId, viewer);
    if (item === null || item.status === 'canceled') return DONE;
    try {
      await this.deps.withdraw(
        {
          customerId,
          productId,
          targets: [{ id: workItemId, updatedAt: item.updatedAt }],
          by: act.by,
          resuming: act.resuming,
          endedDelivery: true,
        },
        viewer,
      );
      return DONE;
    } catch (error) {
      if (stale(error)) return { done: false, reason: NOT_NOW };
      throw error;
    }
  }

  private async hold(act: Act): Promise<Performed> {
    const { customerId } = act.place;
    const { facts } = act;
    await this.deps.holds.hold({
      customerId,
      requestId: facts.requestId,
      opId: act.opId,
      heldBy: act.by,
      heldAt: (this.deps.now ?? (() => new Date()))(),
      note: null,
    });
    const paused: string[] = [];
    for (const member of facts.members) {
      const stage = stageOf(member);
      if (stage.kind !== 'running') continue;
      for (const change of stage.changes) {
        if (change.lifecycle !== 'running') continue;
        const outcome = await this.deps.changes.pause(change.id, act.by);
        if (outcome.done) paused.push(change.id);
      }
    }
    if (paused.length > 0) await this.deps.holds.notePaused(customerId, facts.requestId, paused);
    return { done: this.live(facts), refused: null };
  }

  private async resume(act: Act): Promise<Performed> {
    const { facts } = act;
    const paused = new Set(facts.hold?.paused);
    const stillPaused = facts.members.flatMap((member) =>
      member.changes.filter((change) => change.lifecycle === 'paused' && paused.has(change.id)),
    );
    const resumed = await inOrder(
      stillPaused.map((change) => change.id),
      (id) => this.deps.changes.resume(id, act.by),
    );
    if (!resumed.done) return { done: [], refused: resumed.reason };
    await this.lift(act);
    return { done: this.live(facts), refused: null };
  }

  private async lift(act: Act): Promise<void> {
    await this.deps.holds.release(act.place.customerId, act.facts.requestId, {
      opId: act.opId,
      by: act.by,
      at: (this.deps.now ?? (() => new Date()))(),
    });
  }

  private live(facts: RequestFacts): string[] {
    return facts.members
      .filter((member) => stageOf(member).kind !== 'ended')
      .map((member) => member.workItemId);
  }

  private async member(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<MemberFacts | null> {
    const [item, intake, changes] = await Promise.all([
      this.deps.reader().get(customerId, workItemId, viewer),
      this.deps.intake().latestFor(customerId, workItemId),
      this.deps.changes.ofWorkItem(customerId, workItemId, viewer),
    ]);
    if (item === null) return null;
    return {
      workItemId,
      state: item.status,
      intake:
        intake === null
          ? null
          : {
              id: intake.id,
              status: intake.status,
              verdict: intake.verdict,
              submittedVersion: intake.submittedVersion,
            },
      changes,
    };
  }
}

let implementation: RequestControls | undefined;

export function registerRequestControls(service: RequestControls): void {
  implementation = service;
}

export function getRequestControls(): RequestControls {
  if (!implementation) throw new Error('RequestControls not wired');
  return implementation;
}

export function resetRequestControls(): void {
  implementation = undefined;
}
