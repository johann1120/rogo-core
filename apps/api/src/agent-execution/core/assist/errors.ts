// What opening or re-opening an Ask refuses, with the status its route answers.

export type AskRefusal =
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'NO_AGENT'
  | 'NO_CUSTOMER'
  | 'PICK_CUSTOMER'
  | 'BAD_START'
  | 'UNAVAILABLE'
  | 'CLOSED';

const STATUS: ReadonlyMap<AskRefusal, number> = new Map<AskRefusal, number>([
  ['NOT_FOUND', 404],
  ['FORBIDDEN', 403],
  ['NO_AGENT', 422],
  // Plain Ask for a person with no customer to run under (decision 3).
  ['NO_CUSTOMER', 422],
  // Plain Ask for a person with several customers and none picked: `details.customers` lists them.
  ['PICK_CUSTOMER', 409],
  // A start its kind does not take (a CR Ask with no CR).
  ['BAD_START', 400],
  ['UNAVAILABLE', 503],
  ['CLOSED', 409],
]);

export class AskRefusedError extends Error {
  readonly status: number;

  constructor(
    readonly code: AskRefusal,
    message: string,
    // What the refusal offers the person (PICK_CUSTOMER: the customers to pick from).
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AskRefusedError';
    this.status = STATUS.get(code) ?? 500;
  }
}
