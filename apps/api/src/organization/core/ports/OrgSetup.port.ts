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
export interface IOrgSetup {
  ensureClient(input: ClientEnsure): Promise<OrgNode>;
  ensureCustomer(input: CustomerEnsure): Promise<OrgNode>;
  ensureProduct(input: ProductEnsure): Promise<OrgNode>;
}
export function orgSetupNotFound(what: 'Client' | 'Customer'): OrgWriteError {
  return new OrgWriteError('NOT_FOUND', `${what} not found`);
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
