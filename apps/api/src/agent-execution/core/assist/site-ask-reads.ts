import type { ZodRawShape } from 'zod';

export interface SiteAskSeen {
  readonly place: SiteAskPlace & { readonly named: boolean };
  readonly personId: string;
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

export interface SiteAskReads {
  tools(): readonly SiteAskRead[];
  startOf(
    place: SiteAskPlace,
    personId: string,
    subject: SiteAskSubject,
  ): Promise<SiteAskStart | null>;
  labelOf(place: SiteAskPlace, personId: string, subject: SiteAskSubject): Promise<string | null>;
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
