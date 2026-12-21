import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { TicketBoardConnection } from '../ports/TicketBoardConnections.port.js';
import type { TicketProposer, TicketWork } from '../ports/TicketWork.port.js';

export type ScopeProblemCode =
  | 'reconnect_needed'
  | 'unknown_customer'
  | 'project_outside_customer'
  | 'repository_outside_customer'
  | 'system_unknown'
  | 'system_inactive'
  | 'system_other_customer';

export interface ScopeProblem {
  readonly code: ScopeProblemCode;
  readonly id: string;
}

export type ConnectionScope = Pick<
  TicketBoardConnection,
  'customerId' | 'reconnectNeeded' | 'modules' | 'systemId'
>;

export interface ScopeFacts {
  readonly customerKnown: boolean;
  readonly projectIds: ReadonlySet<string>;
  readonly repositoryIds: ReadonlySet<string>;
  readonly proposer: TicketProposer | null;
}

export function scopeProblems(connection: ConnectionScope, facts: ScopeFacts): ScopeProblem[] {
  if (connection.reconnectNeeded) return [{ code: 'reconnect_needed', id: connection.customerId }];
  if (!facts.customerKnown) return [{ code: 'unknown_customer', id: connection.customerId }];
  const problems: ScopeProblem[] = [];
  for (const module of connection.modules) {
    if (module.projectId !== null && !facts.projectIds.has(module.projectId))
      problems.push({ code: 'project_outside_customer', id: module.projectId });
    if (module.repositoryId !== null && !facts.repositoryIds.has(module.repositoryId))
      problems.push({ code: 'repository_outside_customer', id: module.repositoryId });
  }
  if (facts.proposer === null) problems.push({ code: 'system_unknown', id: connection.systemId });
  else if (!facts.proposer.active)
    problems.push({ code: 'system_inactive', id: connection.systemId });
  else if (facts.proposer.proposalsCustomerId !== connection.customerId)
    problems.push({ code: 'system_other_customer', id: connection.systemId });
  return problems;
}

export interface ScopeSources {
  readonly directory: Pick<IOrgDirectory, 'customer' | 'products' | 'repositoriesOfCustomer'>;
  readonly work: Pick<TicketWork, 'proposer'>;
}

export async function connectionScopeProblems(
  connection: ConnectionScope,
  sources: ScopeSources,
): Promise<ScopeProblem[]> {
  const customer = await sources.directory.customer(connection.customerId);
  if (customer === null) return scopeProblems(connection, UNKNOWN_CUSTOMER);
  const [products, repositories, proposer] = await Promise.all([
    sources.directory.products(connection.customerId),
    sources.directory.repositoriesOfCustomer(connection.customerId),
    sources.work.proposer(connection.systemId),
  ]);
  return scopeProblems(connection, {
    customerKnown: true,
    projectIds: new Set(
      products.flatMap((product) => product.projects.map((project) => project.id)),
    ),
    repositoryIds: new Set(repositories.map((repository) => repository.id)),
    proposer,
  });
}

const UNKNOWN_CUSTOMER: ScopeFacts = {
  customerKnown: false,
  projectIds: new Set(),
  repositoryIds: new Set(),
  proposer: null,
};

const WORDS: Record<ScopeProblemCode, string> = {
  reconnect_needed: 'needs to reconnect the ticket boards',
  unknown_customer: 'is not a customer Rogo knows',
  project_outside_customer: 'is not a project of this customer',
  repository_outside_customer: 'is not a repository of this customer',
  system_unknown: 'is not a System Rogo knows',
  system_inactive: 'is a deactivated System',
  system_other_customer: 'is a System whose proposals do not go to this customer',
};

export function scopeProblemText(problems: readonly ScopeProblem[]): string {
  return problems.map((problem) => `${problem.id} ${WORDS[problem.code]}`).join('; ');
}
