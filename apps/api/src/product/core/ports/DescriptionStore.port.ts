import type { ProductSubjectRef } from '@rogo/api-schemas';
import type { Description, DescriptionRevision, ProductWrite } from '../domain/types.js';

export interface DescriptionWrite extends ProductWrite {
  subject: ProductSubjectRef;
  body: string;
  baseRevision: number;
  source: 'person' | 'ask';
  sourceNoteIds: string[];
}
export interface DescriptionRestore extends ProductWrite {
  subject: ProductSubjectRef;
  revision: number;
  baseRevision: number;
}
export interface IDescriptionStore {
  revisionOwner(id: string): Promise<Pick<Description, 'customerId' | 'subject'> | null>;
  get(customerId: string, subject: ProductSubjectRef): Promise<Description | null>;
  revisions(customerId: string, subject: ProductSubjectRef): Promise<DescriptionRevision[]>;
  write(input: DescriptionWrite): Promise<Description>;
  restore(input: DescriptionRestore): Promise<Description>;
}

let implementation: IDescriptionStore | undefined;
export function registerDescriptionStore(port: IDescriptionStore): void {
  implementation = port;
}
export function getDescriptionStore(): IDescriptionStore {
  if (implementation === undefined)
    throw new Error('DescriptionStore not wired. Call wireInfrastructurePorts() first.');
  return implementation;
}
export function resetDescriptionStore(): void {
  implementation = undefined;
}
