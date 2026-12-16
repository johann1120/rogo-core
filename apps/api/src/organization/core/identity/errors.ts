// What the Systems page's writes refuse, as DomainErrors the routes turn into HTTP
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 11).

import { DomainError } from '../../../shared/core/domain/errors.js';

export class SystemNotFoundError extends DomainError {
  constructor(readonly id: string) {
    super(`System ${id} not found`);
    this.name = 'SystemNotFoundError';
  }
}

// Another system is registered with this Auth0 client id: one token names one system.
export class ClientIdTakenError extends DomainError {
  constructor(readonly clientId: string) {
    super(`Another system is registered for client ${clientId}`);
    this.name = 'ClientIdTakenError';
  }
}

// Rogo's own system is not edited or deactivated from the page.
export class BuiltInSystemError extends DomainError {
  constructor(readonly systemName: string) {
    super(`${systemName} is Rogo's own system; it is not edited here`);
    this.name = 'BuiltInSystemError';
  }
}

// The customer it would file for is not one Rogo knows, or is inactive.
export class UnknownCustomerError extends DomainError {
  constructor(readonly customerId: string) {
    super(`No customer ${customerId}`);
    this.name = 'UnknownCustomerError';
  }
}

// A System of a customer proposes into its own customer; only an operations System names where
// its proposals go (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.2).
export class ProposalsCustomerError extends DomainError {
  constructor(readonly systemName: string) {
    super(`${systemName} files for a customer, so its proposals go to that customer`);
    this.name = 'ProposalsCustomerError';
  }
}
