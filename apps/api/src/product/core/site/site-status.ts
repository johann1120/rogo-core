import { countOf } from '@rogo/api-schemas/primitives';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkStatus } from '../../../work-tracking/core/ports/WorkStatus.port.js';
import type { SiteRequestGroup, SiteRequests, SiteWorkPlace } from './site-requests.js';

export const STALE_DAYS = 7;

export interface SiteStatusRequest {
  id: string;
  number: string | null;
  title: string;
}

export interface SiteBlocked {
  says: string;
  requests: (SiteStatusRequest & { why: string[] })[];
}

export interface SiteStale {
  says: string;
  days: number;
  requests: (SiteStatusRequest & { lastMovedAt: string })[];
}

export interface SiteReadyToClose {
  says: string;
  requests: (SiteStatusRequest & { notCovered: string[] })[];
}

export interface SiteStatusDeps {
  requests: () => Pick<SiteRequests, 'groups'>;
  status: () => WorkStatus;
}

const CLOSED = new Set(['done', 'canceled']);

function labelOf(group: SiteRequestGroup): string {
  return group.number === null
    ? `Request ${group.title}`
    : `Request ${group.number} ${group.title}`;
}

function shown(group: SiteRequestGroup): SiteStatusRequest {
  return { id: group.id, number: group.number, title: group.title };
}

class Visible {
  private readonly byMember = new Map<string, SiteRequestGroup>();

  constructor(readonly groups: readonly SiteRequestGroup[]) {
    for (const group of groups)
      for (const member of group.members) this.byMember.set(member.id, group);
  }

  get memberIds(): string[] {
    return [...this.byMember.keys()];
  }

  of(workItemId: string): SiteRequestGroup | undefined {
    return this.byMember.get(workItemId);
  }

  named(workItemId: string | undefined, fallback: string): string {
    const group = workItemId === undefined ? undefined : this.of(workItemId);
    return group === undefined ? fallback : labelOf(group);
  }
}

export class SiteStatus {
  constructor(private readonly deps: SiteStatusDeps) {}

  private async visible(place: SiteWorkPlace, me: string, viewer: Viewer): Promise<Visible> {
    const groups = await this.deps.requests().groups(place, me, viewer);
    const { projectIds } = place;
    return new Visible(
      projectIds === null
        ? groups
        : groups.filter((group) => group.projectIds.some((id) => projectIds.includes(id))),
    );
  }

  async blocked(place: SiteWorkPlace, me: string, viewer: Viewer): Promise<SiteBlocked> {
    const visible = await this.visible(place, me, viewer);
    const ids = visible.memberIds;
    const facts =
      ids.length === 0 ? null : await this.deps.status().blocked(place.customerId, viewer, ids);
    const why = new Map<string, Set<string>>();
    const add = (workItemId: string, reason: string): void => {
      const group = visible.of(workItemId);
      if (group === undefined) return;
      why.set(group.id, (why.get(group.id) ?? new Set()).add(reason));
    };
    for (const entry of facts?.ended ?? [])
      for (const ended of entry.endedBy) {
        const canceled = ended.predecessor.kind === 'work_item';
        const name = visible.named(ended.workItem?.id, 'earlier work');
        add(entry.workItem.id, `Waits on ${name}, which was ${canceled ? 'canceled' : 'stopped'}.`);
      }
    for (const entry of facts?.waitsOnEmptyWorkItem ?? [])
      for (const source of entry.waitsOn)
        add(
          entry.workItem.id,
          `Waits on ${visible.named(source.id, 'earlier work')}, which has not started yet.`,
        );
    const requests = visible.groups.flatMap((group) => {
      const reasons = why.get(group.id);
      return reasons === undefined ? [] : [{ ...shown(group), why: [...reasons] }];
    });
    return {
      says:
        requests.length === 0
          ? 'Nothing is stuck: every request either moves or waits for work still under way.'
          : `${countOf(requests.length, 'request')} cannot move until someone decides.`,
      requests,
    };
  }

  async stale(
    place: SiteWorkPlace,
    me: string,
    viewer: Viewer,
    days = STALE_DAYS,
  ): Promise<SiteStale> {
    const visible = await this.visible(place, me, viewer);
    const ids = visible.memberIds;
    const facts =
      ids.length === 0 ? null : await this.deps.status().stale(place.customerId, days, viewer, ids);
    const moved = new Set(
      (facts?.moved ?? []).flatMap((entry) => visible.of(entry.workItemId)?.id ?? []),
    );
    const last = new Map<string, string>();
    for (const entry of facts?.stale ?? []) {
      const group = visible.of(entry.workItem.id);
      if (group === undefined || moved.has(group.id)) continue;
      const seen = last.get(group.id);
      if (seen === undefined || seen < entry.lastMovedAt) last.set(group.id, entry.lastMovedAt);
    }
    const requests = visible.groups.flatMap((group) => {
      const lastMovedAt = last.get(group.id);
      return lastMovedAt === undefined ? [] : [{ ...shown(group), lastMovedAt }];
    });
    return {
      says:
        requests.length === 0
          ? `Every request under way moved in the last ${countOf(days, 'day')}.`
          : `${countOf(requests.length, 'request')} under way did not move in ${countOf(days, 'day')}.`,
      days,
      requests,
    };
  }

  async readyToClose(place: SiteWorkPlace, me: string, viewer: Viewer): Promise<SiteReadyToClose> {
    const visible = await this.visible(place, me, viewer);
    const ids = visible.memberIds;
    const facts =
      ids.length === 0
        ? null
        : await this.deps.status().readyToClose(place.customerId, viewer, ids);
    const ready = new Map((facts?.ready ?? []).map((entry) => [entry.workItem.id, entry]));
    const requests = visible.groups.flatMap((group) => {
      const open = group.members.filter((member) => !CLOSED.has(member.state ?? ''));
      if (open.length === 0 || open.some((member) => !ready.has(member.id))) return [];
      const notCovered = open.flatMap(
        (member) => ready.get(member.id)?.uncovered.map((line) => line.text) ?? [],
      );
      return [{ ...shown(group), notCovered }];
    });
    return {
      says:
        requests.length === 0
          ? 'No request is ready to close yet.'
          : `${countOf(requests.length, 'request')} delivered and ready to close.`,
      requests,
    };
  }
}

let implementation: SiteStatus | undefined;

export function registerSiteStatus(service: SiteStatus): void {
  implementation = service;
}

export function getSiteStatus(): SiteStatus {
  if (!implementation) throw new Error('SiteStatus not wired');
  return implementation;
}

export function resetSiteStatus(): void {
  implementation = undefined;
}
