import type { SiteWorkActivity } from '@rogo/site-api';
import type { ZodRawShape } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

export interface SiteAskSeen {
  readonly place: SiteAskPlace & { readonly named: boolean };
  readonly personId: string;
  readonly canControl: () => Promise<boolean>;
  readonly viewer: Viewer;
}

export interface SiteAskReader {
  seen(productId: string): Promise<SiteAskSeen>;
}

export interface SiteAskRead {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ZodRawShape;
  run(reader: SiteAskReader, input: Record<string, unknown>): Promise<unknown>;
}

export interface SiteAskPlace {
  readonly customerId: string;
  readonly productId: string;
  readonly projectIds: readonly string[] | null;
}

export type SiteAskSubject =
  | { readonly kind: 'product' }
  | { readonly kind: 'area'; readonly id: string }
  | { readonly kind: 'request'; readonly id: string };

export interface SiteAskStart {
  readonly kind: 'product' | 'area' | 'work_item' | 'idea';
  readonly subjectId: string;
}

export interface SiteAskProjectChoice {
  readonly projectId: string;
  readonly functionalAreas: { repositoryId: string; functionalAreaId: string }[];
}

export type SiteAskActivity = Omit<SiteWorkActivity, 'title'>;

export interface SiteAskReads {
  tools(): readonly SiteAskRead[];
  activity(
    place: SiteAskPlace,
    personId: string,
    window: { since: string; until?: string },
    viewer: Viewer,
  ): Promise<SiteAskActivity>;
  projectsFor(
    place: SiteAskPlace,
    draft: { kind: 'request' | 'bug'; title: string; description: string },
    viewer: Viewer,
  ): Promise<readonly SiteAskProjectChoice[]>;
  startOf(
    place: SiteAskPlace,
    personId: string,
    subject: SiteAskSubject,
    viewer: Viewer,
  ): Promise<SiteAskStart | null>;
  labelOf(
    place: SiteAskPlace,
    personId: string,
    subject: SiteAskSubject,
    viewer: Viewer,
  ): Promise<string | null>;
  controlsVersion(place: SiteAskPlace, requestId: string, viewer: Viewer): Promise<string | null>;
  proposalLabel(place: SiteAskPlace, proposalId: string, viewer: Viewer): Promise<string | null>;
}

export class SiteAskNotFound extends Error {
  constructor() {
    super('Not found.');
    this.name = 'SiteAskNotFound';
  }
}

let implementation: SiteAskReads | undefined;

export function registerSiteAskReads(port: SiteAskReads): void {
  implementation = port;
}

export function findSiteAskReads(): SiteAskReads | undefined {
  return implementation;
}

export function resetSiteAskReads(): void {
  implementation = undefined;
}
