// A customer's capabilities, as the Dashboard and the Dispatcher read them
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 10). Published by the capabilities
// feature; a member counts with everything under it, as a functional area does (R28).

export interface CapabilityMapEntry {
  id: string;
  name: string;
  members: { repositoryId: string; functionalAreaId: string }[];
}

export interface CapabilityMap {
  of(customerId: string): Promise<CapabilityMapEntry[]>;
}

let _impl: CapabilityMap | undefined;

export function registerCapabilityMap(impl: CapabilityMap): void {
  _impl = impl;
}

export function getCapabilityMap(): CapabilityMap {
  if (!_impl) throw new Error('CapabilityMap not wired. Call wireApiPorts() first.');
  return _impl;
}

export function resetCapabilityMap(): void {
  _impl = undefined;
}
