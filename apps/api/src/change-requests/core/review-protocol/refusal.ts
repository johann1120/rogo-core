// Shared refusal identity, independent of delivery composition and contract registries.
export class DesignCorrectionRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`Design correction unavailable: ${reason}`);
    this.name = 'DesignCorrectionRefusedError';
  }
}
export class UpstreamRefusedError extends DesignCorrectionRefusedError {
  constructor(reason: string) {
    super(reason);
    this.name = 'UpstreamRefusedError';
    this.message = `Upstream unavailable: ${reason}`;
  }
}
