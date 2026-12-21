import type { TicketBoardConnectInput } from '@rogo/api-schemas';

export type TicketBoardColumns = Readonly<TicketBoardConnectInput['columns']>;

export interface TicketBoardModule {
  readonly itemId: string;
  readonly name: string;
  readonly description: string;
  readonly used: boolean;
  readonly builtByRogo: boolean;
  readonly ownerId: string | null;
  readonly productItemId: string | null;
  readonly parentItemId: string | null;
  readonly projectId: string | null;
  readonly repositoryId: string | null;
}

export interface TicketBoardConnection {
  readonly id: string;
  readonly customerId: string;
  readonly provider: 'monday';
  readonly ticketsBoardId: string;
  readonly developmentBoardId: string;
  readonly columns: TicketBoardColumns;
  readonly triageLabels: TicketBoardConnectInput['triageLabels'];
  readonly statusLabels: TicketBoardConnectInput['statusLabels'];
  readonly closedLabels: readonly string[];
  readonly newWorkGroupId: string;
  readonly severityLabels: readonly string[];
  readonly reconnectNeeded: boolean;
  readonly ticketTypeLabels: readonly string[];
  readonly devTypeLabels: readonly string[];
  readonly modules: readonly TicketBoardModule[];
  readonly catchAllItemId: string | null;
  readonly catchAllOwnerId: string | null;
  readonly mirrorWorkFrom: Date | null;
  readonly tokenSealed: string | null;
  readonly systemId: string;
  readonly triageFrom: Date;
  readonly enabled: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type TicketBoardConnectionWrite = Pick<
  TicketBoardConnection,
  | 'customerId'
  | 'ticketsBoardId'
  | 'developmentBoardId'
  | 'columns'
  | 'triageLabels'
  | 'statusLabels'
  | 'closedLabels'
  | 'newWorkGroupId'
  | 'severityLabels'
  | 'ticketTypeLabels'
  | 'devTypeLabels'
  | 'modules'
  | 'catchAllItemId'
  | 'catchAllOwnerId'
  | 'mirrorWorkFrom'
  | 'systemId'
  | 'enabled'
> & {
  readonly tokenSealed?: string;
  readonly triageFrom: Date;
};

export type TicketBoardMap = Pick<
  TicketBoardConnection,
  'modules' | 'catchAllItemId' | 'catchAllOwnerId'
>;

export interface TicketBoardConnections {
  get(id: string): Promise<TicketBoardConnection | null>;
  ofCustomer(customerId: string): Promise<TicketBoardConnection[]>;
  enabled(): Promise<TicketBoardConnection[]>;
  connect(write: TicketBoardConnectionWrite): Promise<TicketBoardConnection>;
  setMap(id: string, map: TicketBoardMap): Promise<TicketBoardConnection | null>;
}

let implementation: TicketBoardConnections | undefined;
export function registerTicketBoardConnections(port: TicketBoardConnections): void {
  implementation = port;
}
export function getTicketBoardConnections(): TicketBoardConnections {
  if (!implementation) throw new Error('TicketBoardConnections not wired');
  return implementation;
}
export function resetTicketBoardConnections(): void {
  implementation = undefined;
}
