import type { OrgDeleteLevel, OrgGoesWith, OrgLevel } from '@rogo/api-schemas';
import { OrgWriteError } from './OrgWrites.port.js';

export interface OrgNode {
  id: string;
  name: string;
  created: boolean;
}
export interface ClientEnsure {
  name: string;
}
export interface CustomerEnsure {
  clientId: string;
  name: string;
}
export interface ProductEnsure {
  customerId: string;
  name: string;
}
export interface OrgEdit {
  level: OrgLevel;
  id: string;
  name?: string | undefined;
  description?: string | null | undefined;
  isActive?: boolean | undefined;
}
export interface OrgEdited {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
}
export interface OrgDeletePreview {
  name: string;
  goesWith: OrgGoesWith;
}
export interface OrgRemoval extends OrgDeletePreview {
  level: OrgDeleteLevel;
  id: string;
}
export interface IOrgSetup {
  ensureClient(input: ClientEnsure): Promise<OrgNode>;
  ensureCustomer(input: CustomerEnsure): Promise<OrgNode>;
  ensureProduct(input: ProductEnsure): Promise<OrgNode>;
  edit(input: OrgEdit): Promise<OrgEdited>;
  previewDelete(level: OrgDeleteLevel, id: string): Promise<OrgDeletePreview>;
  remove(input: OrgRemoval): Promise<void>;
}
export function orgSetupNotFound(what: string): OrgWriteError {
  return new OrgWriteError('NOT_FOUND', `${what} not found`);
}
export function orgNameTaken(level: OrgLevel, name: string): OrgWriteError {
  return new OrgWriteError('NAME_TAKEN', `Another ${level} there is named ${name}.`);
}
export function assertAsPreviewed(now: OrgDeletePreview, approved: OrgDeletePreview): void {
  const counted = new Map(Object.entries(approved.goesWith));
  if (
    now.name !== approved.name ||
    Object.entries(now.goesWith).some(([kind, count]) => counted.get(kind) !== count)
  )
    throw new OrgWriteError(
      'STALE',
      'What goes with it changed, or was not read: read org_delete_preview and ask again.',
    );
}
let implementation: IOrgSetup | undefined;
export function registerOrgSetup(port: IOrgSetup) {
  implementation = port;
}
export function getOrgSetup(): IOrgSetup {
  if (!implementation) throw new Error('OrgSetup not wired');
  return implementation;
}
export function resetOrgSetup() {
  implementation = undefined;
}
