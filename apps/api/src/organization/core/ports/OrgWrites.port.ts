import { DomainError } from '../../../shared/core/domain/errors.js';

export interface WrittenProject {
  id: string;
  customerId: string;
  productId: string;
  name: string;
  version: number;
}
export interface ProjectCreate {
  customerId: string;
  productId: string;
  name: string;
  opId: string;
}
export interface ProjectRename {
  customerId: string;
  projectId: string;
  name: string;
  baseVersion: number;
  opId: string;
}
export interface IOrgWrites {
  createProject(input: ProjectCreate): Promise<WrittenProject>;
  renameProject(input: ProjectRename): Promise<WrittenProject>;
}
export class OrgWriteError extends DomainError {
  constructor(
    readonly code: 'NOT_FOUND' | 'OP_MISMATCH' | 'STALE' | 'NAME_TAKEN',
    message: string,
  ) {
    super(message);
  }
}
let implementation: IOrgWrites | undefined;
export function registerOrgWrites(port: IOrgWrites) {
  implementation = port;
}
export function getOrgWrites(): IOrgWrites {
  if (!implementation) throw new Error('OrgWrites not wired');
  return implementation;
}
export function resetOrgWrites() {
  implementation = undefined;
}
