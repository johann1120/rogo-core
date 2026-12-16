export interface CustomerRelease {
  id: string;
  repositoryId: string;
  commit: string;
  source: string;
  by: string;
  at: Date;
}

export interface CustomerReleaseInput {
  repositoryId: string;
  commit: string;
  source: string;
  by: string;
  at: Date;
}

export interface CustomerReleaseRecorded {
  release: CustomerRelease;
  repeated: boolean;
}

export interface ICustomerReleaseStore {
  record(input: CustomerReleaseInput): Promise<CustomerReleaseRecorded>;
  ofRepositories(repositoryIds: readonly string[]): Promise<CustomerRelease[]>;
}

let implementation: ICustomerReleaseStore | undefined;

export function registerCustomerReleaseStore(store: ICustomerReleaseStore): void {
  implementation = store;
}

export function getCustomerReleaseStore(): ICustomerReleaseStore {
  if (!implementation) throw new Error('CustomerReleaseStore not wired');
  return implementation;
}

export function resetCustomerReleaseStore(): void {
  implementation = undefined;
}
