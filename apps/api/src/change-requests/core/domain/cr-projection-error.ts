export class CrProjectionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrProjectionConflictError';
  }
}
